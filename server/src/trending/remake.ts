import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { v7 as uuidv7 } from "uuid";
import { BOOK_AUTOMATION_PAUSED_KEY, findPrimaryMediaFile, type Engine } from "videobook-engine";
import type { BookManager } from "../book-manager.js";
import { appendDiagnostic } from "../diagnostics.js";
import { probeVideo, runFfmpeg } from "../ffmpeg.js";
import { sourceCredit } from "../graphics/credit.js";
import { bookWatermarkProfile } from "../graphics/service.js";
import { deriveImageVariants } from "../jobs/process-image.js";
import { processVideoFiles } from "../jobs/process-video.js";
import { resolveModel } from "../media/descriptor.js";
import { applyPromptDialect } from "../media/prompt-dialects.js";
import { copyLibraryAsset } from "../media-library.js";
import { createPost } from "../posts/post-store.js";
import { providerRefusal } from "../provider-refusal.js";
import { queue } from "../queue.js";
import { normalizeHandle } from "../watermark-config.js";
import { syncDayBookDownloads } from "./day-book.js";
import { readRemakePool, readRuns, readSchedule, remadeVideoIds, updateRun } from "./ledger.js";
import { primaryVideoFilePath } from "./remake-audio.js";
import {
  ensureCharacterCell,
  hasRemakeRow,
  NotebookFullError,
  setRemakeCellModel,
  setRemakeCellState,
  writeClipCells,
  type ClipCellText,
} from "./remake-cells.js";
import {
  checkRemakeCharacter,
  flowConfigured,
  isAutomaticRemakeCut,
  isLegacyRemake,
  isRemakeTerminal,
  resolveRemakeConfig,
} from "./remake-config.js";
import { generateRemakeEdit, generateRemakeFrame, readStepReceipt } from "./remake-generate.js";
import { buildRemakeGraphicsDocument, renderRemakeGraphics } from "./remake-graphics.js";
import { kieConfigured, remakeModel, stepModel, type RemakeModel, type RemakeStepKind } from "./remake-models.js";
import { DEFAULT_REMAKE_CHARACTER_DESCRIPTION, planRemakeClip, remakeTrimArgs, trimWithinPlan, type RemakeTrimInput } from "./remake-plan.js";
import { checkRemakeAspectRatio } from "./remake-preflight.js";
import { hasUnsettledDownloads } from "./scheduler.js";
import type {
  RankedVideo,
  TrendingRemakeCandidateRecord,
  TrendingRemakeCandidateSource,
  TrendingRemakeClipRecord,
  TrendingRemakeConfig,
  TrendingRemakeEditRecord,
  TrendingRemakePlan,
  TrendingRemakeRecord,
  TrendingRemakeStepRecord,
  TrendingRunRecord,
  TrendingSchedule,
} from "./types.js";

const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const OUTAGE_RETRY_MS = 30 * 60_000;
const MAX_OUTAGE_WAITS = 16;
const MAX_STEP_ATTEMPTS = 4;
const FLOW_ATTEMPTS_BEFORE_FALLBACK = 2;
const MAX_FALLBACK_ATTEMPTS = 2;
const MAX_REMAKE_VIDEOS = 3;
const MAX_FINISH_ATTEMPTS = 3;
const MAX_FREE_STEP_FAILURES = 3;
const FLOW_OUTAGE = /Flow2API \S+ failed \((?:401|403|429|502|503|504)\)|code=40[13]\b|HTTP Error 40[13]\b|User is not authenticated|登录认证失败|未返回已登录账号|No available token|没有可用的Token|fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket hang up/iu;

const remakes = new WeakMap<Engine, Promise<unknown>>();

export type RunnerUpDownloader = (input: {
  day: Engine;
  dayBookId: string;
  schedule: TrendingSchedule;
  run: TrendingRunRecord;
  video: RankedVideo;
  artifactId: string;
  signal: AbortSignal;
}) => Promise<void>;

export interface RemakeTrendingOptions {
  automatic?: boolean;
  now?: () => Date;
  downloadRunnerUp?: RunnerUpDownloader;
}

interface RemakeCandidate {
  video: RankedVideo;
  source: TrendingRemakeCandidateSource;
  artifactId?: string;
}

interface RemakeSession {
  books: BookManager;
  config: TrendingRemakeConfig;
  day: Engine;
  dayBookId: string;
  notebookId: string;
  signal: AbortSignal;
  now: () => Date;
  character: string;
  record: TrendingRemakeRecord;
  notebookFull: boolean;
  fallback: boolean;
  videoBlocked?: string;
  tag: string;
  postRequestId: string;
  handleBooks: readonly Engine[];
  save: (record: TrendingRemakeRecord) => Promise<void>;
  guard: () => void;
  sourceUrl: (videoId: string) => string;
}

interface NightlySession extends RemakeSession {
  control: Engine;
  schedule: TrendingSchedule;
  run: TrendingRunRecord;
  downloadRunnerUp: RunnerUpDownloader;
}

type StepKind = RemakeStepKind;

type CheckedCandidate = { ok: true; artifactId: string; plan: TrendingRemakePlan } | { ok: false; entry: TrendingRemakeCandidateRecord };

class FlowUnavailableError extends Error {}
class AutomationPausedError extends Error {}

function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error && error.cause.message !== error.message ? `: ${error.cause.message}` : "";
  return `${error.message}${cause}`;
}

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof Error && error.name === "AbortError");
}

function isFlowOutage(error: unknown): boolean {
  return !providerRefusal(error) && FLOW_OUTAGE.test(errorMessage(error));
}

function freshRecord(now: Date): TrendingRemakeRecord {
  const at = now.toISOString();
  return { stage: "selecting", startedAt: at, updatedAt: at, candidates: [], clips: [] };
}

function candidateEntry(
  candidate: RemakeCandidate,
  outcome: TrendingRemakeCandidateRecord["outcome"],
  reason: string,
  now: Date,
): TrendingRemakeCandidateRecord {
  return {
    videoId: candidate.video.videoId,
    rank: candidate.video.rank,
    handle: candidate.video.author.handle,
    source: candidate.source,
    outcome,
    reason,
    checkedAt: now.toISOString(),
  };
}

async function saveRecord(control: Engine, date: string, record: TrendingRemakeRecord): Promise<void> {
  await updateRun(control, date, (current) => {
    if (!current) throw new Error("Research date removed during remake");
    return { ...current, remake: record };
  });
}

async function persist(session: RemakeSession, patch: Partial<TrendingRemakeRecord>): Promise<TrendingRemakeRecord> {
  session.record = { ...session.record, ...patch, updatedAt: session.now().toISOString() };
  await session.save(session.record);
  return session.record;
}

function nightlySave(control: Engine, day: Engine, schedule: TrendingSchedule, date: string): RemakeSession["save"] {
  return async (record) => {
    await saveRecord(control, date, record);
    const latest = readRuns(control).find((entry) => entry.date === date);
    if (latest) await syncDayBookDownloads(day, schedule, latest);
  };
}

async function persistClip(session: RemakeSession, clip: TrendingRemakeClipRecord, patch: Partial<TrendingRemakeRecord> = {}): Promise<TrendingRemakeClipRecord> {
  const clips = session.record.clips ?? [];
  const next = clips.some((entry) => entry.videoId === clip.videoId)
    ? clips.map((entry) => entry.videoId === clip.videoId ? clip : entry)
    : [...clips, clip];
  await persist(session, { ...patch, clips: next });
  return clip;
}

function remakeAutomationOn(control: Engine, day?: Engine): boolean {
  const schedule = readSchedule(control);
  return Boolean(schedule?.enabled && schedule.remake?.enabled)
    && control.settings.get(BOOK_AUTOMATION_PAUSED_KEY) !== true
    && day?.settings.get(BOOK_AUTOMATION_PAUSED_KEY) !== true;
}

function nightlyGuard(control: Engine, day: Engine): RemakeSession["guard"] {
  return () => {
    if (!remakeAutomationOn(control, day)) {
      throw new AutomationPausedError("Waiting for remake automation to be enabled and unpaused");
    }
  };
}

function buildCandidates(
  run: TrendingRunRecord,
  day: Engine,
  pool: readonly RankedVideo[],
  remade: ReadonlySet<string>,
): RemakeCandidate[] {
  const seen = new Set<string>(remade);
  const candidates: RemakeCandidate[] = [];
  const add = (video: RankedVideo, source: TrendingRemakeCandidateSource, artifactId?: string) => {
    if (seen.has(video.videoId)) return;
    seen.add(video.videoId);
    candidates.push({ video, source, ...(artifactId ? { artifactId } : {}) });
  };
  for (const video of [...run.videos].sort((a, b) => a.rank - b.rank)) {
    const download = run.downloads.find((entry) => entry.videoId === video.videoId);
    if (download?.status !== "completed" || !download.artifactId || !day.artifacts.get(download.artifactId).ok) continue;
    add(video, "delivered", download.artifactId);
  }
  for (const video of [...(run.runnersUp ?? [])].sort((a, b) => a.rank - b.rank)) add(video, "runner-up");
  for (const video of [...pool].sort((a, b) => a.rank - b.rank)) add(video, "ranked");
  return candidates;
}

async function existingDownload(day: Engine, videoId: string): Promise<string | null> {
  for (const artifact of day.artifacts.list()) {
    if (artifact.kind !== "video") continue;
    const meta = await day.metadata.artifacts.read<{ research?: { videoId?: unknown } }>(artifact.artifactId, "original");
    if (!meta.ok || meta.value?.research?.videoId !== videoId) continue;
    const manifest = await day.files.manifest(artifact.artifactId);
    if (manifest.ok && findPrimaryMediaFile(manifest.value.files, "video")) return artifact.artifactId;
  }
  return null;
}

const defaultDownloadRunnerUp: RunnerUpDownloader = async ({ day, dayBookId, schedule, run, video, artifactId }) => {
  const artifact = day.artifacts.get(artifactId);
  if (!artifact.ok) throw new Error(artifact.error.message);
  await queue.enqueueAndWait(`trending-remake-download:${schedule.scheduleId}:${run.date}:${video.videoId}`, {
    type: "download_video",
    remakeCandidate: true,
    bookId: dayBookId,
    assetId: artifactId,
    assetDir: artifact.value.path,
    url: video.url,
    exportVideos: false,
    full: true,
    sourcePrefix: "tiktok",
    research: {
      rank: video.rank,
      videoId: video.videoId,
      metrics: video.metrics,
      sources: video.sources,
      window: schedule.window,
      windowHours: schedule.windowHours,
      country: schedule.country,
      scheduleId: schedule.scheduleId,
      date: run.date,
      cutAt: run.cutAt,
      fallback: video.fallback,
      downstream: { transcribe: false },
      ...(video.authentic ? { authentic: video.authentic } : {}),
    },
  }, DOWNLOAD_TIMEOUT_MS);
};

async function downloadCandidate(session: NightlySession, candidate: RemakeCandidate): Promise<string> {
  const { day, run, schedule } = session;
  const created = await day.artifacts.create("video", `#${candidate.video.rank} ${candidate.video.author.handle}`);
  if (!created.ok) throw new Error(created.error.message);
  const artifactId = created.value.artifactId;
  const meta = await day.metadata.artifacts.write(artifactId, "original", {
    origin: "download",
    source_url: candidate.video.url,
    webpage_url: candidate.video.url,
    platform: "TikTok",
    uploader: candidate.video.author.handle,
    transcribe: false,
    research: {
      rank: candidate.video.rank,
      videoId: candidate.video.videoId,
      date: run.date,
      scheduleId: schedule.scheduleId,
      downstream: { transcribe: false },
    },
  });
  if (!meta.ok) throw new Error(meta.error.message);
  try {
    await session.downloadRunnerUp({ day, dayBookId: session.dayBookId, schedule, run, video: candidate.video, artifactId, signal: session.signal });
  } catch (error) {
    await day.artifacts.delete(artifactId, { deleteOwnedMedia: true });
    throw error;
  }
  return artifactId;
}

async function candidateArtifact(session: NightlySession, candidate: RemakeCandidate): Promise<string> {
  if (candidate.artifactId) return candidate.artifactId;
  return await existingDownload(session.day, candidate.video.videoId) ?? downloadCandidate(session, candidate);
}

async function inspectCandidate(session: RemakeSession, candidate: RemakeCandidate, artifactId: string): Promise<CheckedCandidate> {
  const now = session.now();
  const path = await primaryVideoFilePath(session.day, artifactId);
  if (!path) return { ok: false, entry: candidateEntry(candidate, "download-failed", "Downloaded video file missing from artifact", now) };
  const probe = await probeVideo(path, { signal: session.signal });
  if (!probe.videoCodec || probe.width <= 0 || probe.height <= 0 || probe.duration <= 0) {
    return { ok: false, entry: candidateEntry(candidate, "rejected", "Video has no playable stream", now) };
  }
  const aspect = checkRemakeAspectRatio(probe);
  if (!aspect.ok) return { ok: false, entry: candidateEntry(candidate, "rejected", aspect.reason, now) };
  const planned = planRemakeClip(candidate.video, probe.duration);
  if (!planned.ok) return { ok: false, entry: candidateEntry(candidate, "rejected", planned.reason, now) };
  return { ok: true, artifactId, plan: planned.plan };
}

async function checkCandidate(session: NightlySession, candidate: RemakeCandidate): Promise<CheckedCandidate> {
  let artifactId: string;
  try {
    artifactId = await candidateArtifact(session, candidate);
  } catch (error) {
    if (isAbortError(error, session.signal)) throw error;
    return { ok: false, entry: candidateEntry(candidate, "download-failed", errorMessage(error), session.now()) };
  }
  try {
    return await inspectCandidate(session, candidate, artifactId);
  } catch (error) {
    if (isAbortError(error, session.signal)) throw error;
    return { ok: false, entry: candidateEntry(candidate, "rejected", `Local check failed: ${errorMessage(error)}`, session.now()) };
  }
}

async function createArtifact(day: Engine, kind: "video" | "image", label: string): Promise<string> {
  const created = await day.artifacts.create({ kind, label });
  if (!created.ok) throw new Error(created.error.message);
  return created.value.artifactId;
}

function researchCellId(session: RemakeSession, artifactId: string): string | undefined {
  const notebook = session.day.notebooks.read(session.notebookId);
  if (!notebook.ok) throw new Error(notebook.error.message);
  return notebook.value.cells.find((cell) => cell.type === "video" && cell.outputArtifactId === artifactId)?.id;
}

async function stepRecord(day: Engine, label: string, kind: "video" | "image"): Promise<TrendingRemakeStepRecord> {
  return {
    stage: "pending",
    generatorCellId: uuidv7(),
    cellId: uuidv7(),
    artifactId: await createArtifact(day, kind, label),
    attempts: 0,
  };
}

async function planClip(session: RemakeSession, candidate: RemakeCandidate, checked: { artifactId: string; plan: TrendingRemakePlan }): Promise<TrendingRemakeClipRecord> {
  const { day } = session;
  const label = `#${candidate.video.rank} ${candidate.video.author.handle}`;
  const existingCell = researchCellId(session, checked.artifactId);
  const sourceCellId = existingCell ?? uuidv7();
  const clip: TrendingRemakeClipRecord = {
    videoId: candidate.video.videoId,
    rank: candidate.video.rank,
    handle: candidate.video.author.handle,
    source: candidate.source,
    plan: checked.plan,
    prepared: false,
    sourceArtifactId: checked.artifactId,
    sourceCellId,
    newSourceCell: existingCell === undefined,
    workingArtifactId: await createArtifact(day, "video", `Remake trim · ${label}`),
    workingCellId: uuidv7(),
    firstFrameArtifactId: await createArtifact(day, "image", `First frame · ${label}`),
    firstFrameCellId: uuidv7(),
    frame: await stepRecord(day, `Remake frame · ${label}`, "image"),
    edit: await stepRecord(day, `Remake edit · ${label}`, "video"),
  };
  const entry = candidateEntry(candidate, "selected", "Passed the local checks", session.now());
  return persistClip(session, clip, { candidates: [...session.record.candidates, entry] });
}

async function hasPrimaryFile(day: Engine, artifactId: string, kind: "video" | "image"): Promise<boolean> {
  const manifest = await day.files.manifest(artifactId);
  return manifest.ok && Boolean(findPrimaryMediaFile(manifest.value.files, kind));
}

// Flow and Kie get a silent clip no longer than the plan; an encode that still runs
// over (a variable frame rate) is cut again by the overshoot, then refused.
async function encodeTrim(input: RemakeTrimInput, signal: AbortSignal): Promise<void> {
  let durationSeconds = input.durationSeconds;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await runFfmpeg(remakeTrimArgs({ ...input, durationSeconds }), { signal });
    const trimmed = await probeVideo(input.outputPath, { signal });
    if (trimmed.hasAudio) throw new Error("The remake trim kept an audio track");
    if (trimWithinPlan(trimmed.duration, input.durationSeconds)) return;
    durationSeconds -= trimmed.duration - input.durationSeconds + 0.001;
  }
  throw new Error(`The remake trim runs past ${input.durationSeconds}s`);
}

async function writeTrim(session: RemakeSession, clip: TrendingRemakeClipRecord): Promise<void> {
  const { day, dayBookId, signal } = session;
  const sourcePath = await primaryVideoFilePath(day, clip.sourceArtifactId);
  if (!sourcePath) throw new Error(`Source video bytes missing for ${clip.sourceArtifactId}`);
  const probe = await probeVideo(sourcePath, { signal });
  const scratch = await mkdtemp(join(tmpdir(), "videobook-remake-trim-"));
  try {
    const trimmedPath = join(scratch, "trimmed.mp4");
    await encodeTrim({ sourcePath, outputPath: trimmedPath, startSeconds: clip.plan.trimStartSeconds ?? 0, durationSeconds: clip.plan.durationSeconds, probe }, signal);
    const written = await day.files.writeFromPath(clip.workingArtifactId, "original.mp4", trimmedPath);
    if (!written.ok) throw new Error(written.error.message);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  const manifest = await day.files.manifest(clip.workingArtifactId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  await processVideoFiles(day, {
    type: "process_video",
    videoPath: join(manifest.value.path, "original.mp4"),
    assetId: clip.workingArtifactId,
    assetDir: manifest.value.path,
    bookId: dayBookId,
    provenance: { origin: "trim", source_artifact_id: clip.sourceArtifactId, audio: "removed", transcribe: false },
    skipDownstreamJobs: true,
    cacheOnlyTagging: true,
  }, signal);
}

async function writeFirstFrame(session: RemakeSession, clip: TrendingRemakeClipRecord): Promise<void> {
  const { day, dayBookId, signal } = session;
  const workingPath = await primaryVideoFilePath(day, clip.workingArtifactId);
  if (!workingPath) throw new Error(`Working video bytes missing for ${clip.workingArtifactId}`);
  const scratch = await mkdtemp(join(tmpdir(), "videobook-remake-firstframe-"));
  try {
    const framePath = join(scratch, "first-frame.png");
    await runFfmpeg(["-y", "-i", workingPath, "-frames:v", "1", framePath], { signal });
    const written = await day.files.writeFromPath(clip.firstFrameArtifactId, "original.png", framePath);
    if (!written.ok) throw new Error(written.error.message);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  await deriveImageVariants(day, {
    assetId: clip.firstFrameArtifactId,
    bookId: dayBookId,
    extension: ".png",
    provenance: { origin: "extract_frame", source_artifact_id: clip.workingArtifactId, frame: "first", at_seconds: 0 },
    skipDownstreamJobs: true,
  });
}

function stepRefs(session: RemakeSession, clip: TrendingRemakeClipRecord, kind: StepKind): { image: string[]; video?: string[] } {
  return kind === "frame"
    ? { image: [clip.firstFrameArtifactId, session.record.characterArtifactId!] }
    : { video: [clip.workingArtifactId], image: [clip.frame.artifactId] };
}

function promptText(session: RemakeSession, clip: TrendingRemakeClipRecord, kind: StepKind, model: RemakeModel): { prompt: string; resolvedPrompt: string } {
  const prompt = model.prompt(session.character);
  return { prompt, resolvedPrompt: applyPromptDialect(resolveModel(model.model).entry.dialect, prompt, stepRefs(session, clip, kind)) };
}

function clipLabel(clip: TrendingRemakeClipRecord): string {
  return `#${clip.rank} ${clip.handle}`;
}

function cellText(session: RemakeSession, clip: TrendingRemakeClipRecord): ClipCellText {
  const frame = promptText(session, clip, "frame", stepModel("frame", clip.frame));
  const edit = promptText(session, clip, "edit", stepModel("edit", clip.edit));
  return {
    scheduleId: session.tag,
    label: clipLabel(clip),
    sourceUrl: session.sourceUrl(clip.videoId),
    characterCellId: session.record.characterCellId!,
    characterArtifactId: session.record.characterArtifactId!,
    framePrompt: frame.prompt,
    frameResolvedPrompt: frame.resolvedPrompt,
    editPrompt: edit.prompt,
    editResolvedPrompt: edit.resolvedPrompt,
  };
}

function nightlySourceUrl(control: Engine, run: TrendingRunRecord): RemakeSession["sourceUrl"] {
  return (videoId) => {
    const pool = readRemakePool(control, run.date);
    return [...run.videos, ...(run.runnersUp ?? []), ...pool].find((video) => video.videoId === videoId)?.url ?? "";
  };
}

async function prepareClip(session: RemakeSession, clip: TrendingRemakeClipRecord): Promise<TrendingRemakeClipRecord> {
  if (!await hasPrimaryFile(session.day, clip.workingArtifactId, "video")) await writeTrim(session, clip);
  if (!await hasPrimaryFile(session.day, clip.firstFrameArtifactId, "image")) await writeFirstFrame(session, clip);
  await writeClipCells(session.day, session.notebookId, clip, cellText(session, clip));
  return persistClip(session, { ...clip, prepared: true });
}

function withStep(clip: TrendingRemakeClipRecord, kind: StepKind, step: Partial<TrendingRemakeEditRecord>): TrendingRemakeClipRecord {
  return kind === "frame" ? { ...clip, frame: { ...clip.frame, ...step } } : { ...clip, edit: { ...clip.edit, ...step } };
}

async function settleStep(
  session: RemakeSession,
  clip: TrendingRemakeClipRecord,
  kind: StepKind,
  stage: "completed" | "failed" | "skipped",
  extra: Partial<TrendingRemakeEditRecord> = {},
): Promise<TrendingRemakeClipRecord> {
  const step = clip[kind];
  const cellState = stage === "completed" ? "completed" : "error";
  await setRemakeCellState(session.day, session.notebookId, step.cellId, cellState, stage === "completed" ? undefined : extra.reason);
  const next = withStep(clip, kind, { ...extra, stage, completedAt: session.now().toISOString(), ...(stage === "completed" ? { reason: undefined } : {}) });
  const flowAnswered = stage === "completed" && !onFallback(clip, kind);
  return persistClip(session, next, flowAnswered ? { outageWaits: undefined } : {});
}

async function interruptedStep(session: RemakeSession, clip: TrendingRemakeClipRecord, kind: StepKind): Promise<TrendingRemakeClipRecord> {
  const receipt = await readStepReceipt(session.day, clip[kind].artifactId);
  if (receipt) return settleStep(session, clip, kind, "completed", kind === "edit" && receipt.audio ? { audio: receipt.audio } : {});
  return withStep(clip, kind, { stage: "pending", reason: `Interrupted before ${stepModel(kind, clip[kind]).name} answered` });
}

function onFallback(clip: TrendingRemakeClipRecord, kind: StepKind): boolean {
  return clip[kind].provider === "kie";
}

async function switchToFallback(session: RemakeSession, clip: TrendingRemakeClipRecord, kind: StepKind, reason: string): Promise<TrendingRemakeClipRecord> {
  const model = remakeModel(kind, "kie");
  await setRemakeCellModel(session.day, session.notebookId, clip, { kind, model, label: clipLabel(clip), ...promptText(session, clip, kind, model) });
  await setRemakeCellState(session.day, session.notebookId, clip[kind].cellId, "pending");
  return persistClip(session, withStep(clip, kind, { stage: "pending", provider: "kie", fallbackAttempts: 0, startedAt: undefined, reason }));
}

function outageWaitsUsedUp(session: RemakeSession): boolean {
  return (session.record.outageWaits ?? 0) >= MAX_OUTAGE_WAITS;
}

async function flowUnavailable(session: RemakeSession, clip: TrendingRemakeClipRecord, kind: StepKind, message: string): Promise<TrendingRemakeClipRecord> {
  if (session.fallback && outageWaitsUsedUp(session)) return switchToFallback(session, clip, kind, message);
  await setRemakeCellState(session.day, session.notebookId, clip[kind].cellId, "pending");
  await persistClip(session, withStep(clip, kind, { stage: "pending", attempts: clip[kind].attempts - 1, startedAt: undefined, reason: message }));
  throw new FlowUnavailableError(message);
}

async function failedAttempt(session: RemakeSession, clip: TrendingRemakeClipRecord, kind: StepKind, error: unknown): Promise<TrendingRemakeClipRecord> {
  if (isAbortError(error, session.signal)) throw error;
  const message = errorMessage(error);
  if (!onFallback(clip, kind) && isFlowOutage(error)) return flowUnavailable(session, clip, kind, message);
  return persistClip(session, withStep(clip, kind, { stage: "pending", reason: providerRefusal(error)?.message ?? message }));
}

async function generateStep(session: RemakeSession, clip: TrendingRemakeClipRecord, kind: StepKind): Promise<Partial<TrendingRemakeEditRecord>> {
  const model = stepModel(kind, clip[kind]);
  const target = {
    engine: session.day,
    bookId: session.dayBookId,
    notebookId: session.notebookId,
    generatorCellId: clip[kind].generatorCellId,
    artifactId: clip[kind].artifactId,
    prompt: model.prompt(session.character),
    model,
    signal: session.signal,
  };
  if (kind === "frame") {
    await generateRemakeFrame({
      ...target,
      firstFrameArtifactId: clip.firstFrameArtifactId,
      characterArtifactId: session.record.characterArtifactId!,
    });
    return {};
  }
  const audio = await generateRemakeEdit({
    ...target,
    workingArtifactId: clip.workingArtifactId,
    frameArtifactId: clip.frame.artifactId,
    audioArtifactId: clip.sourceArtifactId,
    durationSeconds: clip.plan.durationSeconds,
  });
  return { audio };
}

function countedAttempt(clip: TrendingRemakeClipRecord, kind: StepKind): Partial<TrendingRemakeStepRecord> {
  return onFallback(clip, kind)
    ? { fallbackAttempts: (clip[kind].fallbackAttempts ?? 0) + 1 }
    : { attempts: clip[kind].attempts + 1 };
}

async function attemptStep(session: RemakeSession, clip: TrendingRemakeClipRecord, kind: StepKind): Promise<TrendingRemakeClipRecord> {
  session.guard();
  await setRemakeCellState(session.day, session.notebookId, clip[kind].cellId, "generating");
  const started = await persistClip(session, withStep(clip, kind, {
    stage: "generating", ...countedAttempt(clip, kind), startedAt: session.now().toISOString(), reason: undefined,
  }));
  let extra: Partial<TrendingRemakeEditRecord>;
  try {
    extra = await generateStep(session, started, kind);
  } catch (error) {
    return failedAttempt(session, started, kind, error);
  }
  return settleStep(session, started, kind, "completed", extra);
}

function isSettled(clip: TrendingRemakeClipRecord, kind: StepKind): boolean {
  const stage = clip[kind].stage;
  return stage === "completed" || stage === "failed" || stage === "skipped";
}

function gaveUpReason(clip: TrendingRemakeClipRecord, kind: StepKind): string {
  const step = clip[kind];
  const model = stepModel(kind, step);
  const reason = step.reason ?? `${model.name} did not finish this generation`;
  if (!onFallback(clip, kind)) return `${reason} (gave up after ${step.attempts} attempts)`;
  return `${reason} (gave up after ${step.attempts} Flow2API and ${step.fallbackAttempts ?? 0} ${model.name} attempts)`;
}

async function exhaustedStep(session: RemakeSession, clip: TrendingRemakeClipRecord, kind: StepKind): Promise<TrendingRemakeClipRecord | null> {
  const step = clip[kind];
  if (onFallback(clip, kind)) {
    if ((step.fallbackAttempts ?? 0) < MAX_FALLBACK_ATTEMPTS) return null;
    return settleStep(session, clip, kind, "failed", { reason: gaveUpReason(clip, kind) });
  }
  if (step.attempts < (session.fallback ? FLOW_ATTEMPTS_BEFORE_FALLBACK : MAX_STEP_ATTEMPTS)) return null;
  if (session.fallback) return switchToFallback(session, clip, kind, step.reason ?? "Flow2API did not finish this generation");
  return settleStep(session, clip, kind, "failed", { reason: gaveUpReason(clip, kind) });
}

async function runStep(session: RemakeSession, clip: TrendingRemakeClipRecord, kind: StepKind): Promise<TrendingRemakeClipRecord> {
  let current = clip[kind].stage === "generating" ? await interruptedStep(session, clip, kind) : clip;
  while (!isSettled(current, kind)) {
    current = await exhaustedStep(session, current, kind) ?? await attemptStep(session, current, kind);
  }
  return current;
}

async function resolveOwnHandle(session: RemakeSession): Promise<string | null> {
  const configured = session.config.ownHandle ? normalizeHandle(session.config.ownHandle) : null;
  if (configured) return configured;
  for (const book of session.handleBooks) {
    const handle = normalizeHandle((await bookWatermarkProfile(book, "tiktok")).handle);
    if (handle) return handle;
  }
  return null;
}

function finishedLabel(clip: TrendingRemakeClipRecord): string {
  return `${stepModel("edit", clip.edit).name} edit — ${clip.handle} — Graphics`;
}

async function renderFinishedGraphics(session: RemakeSession, clip: TrendingRemakeClipRecord, graphicsArtifactId: string, requestId: string) {
  const credit = await sourceCredit(session.day, clip.edit.artifactId);
  const ownHandle = await resolveOwnHandle(session);
  const sourceHandle = credit?.handle ?? null;
  const creditLine = ownHandle && sourceHandle ? `${ownHandle} + ${sourceHandle}` : (sourceHandle ?? ownHandle);
  return renderRemakeGraphics({
    engine: session.day,
    bookId: session.dayBookId,
    notebookId: session.notebookId,
    scheduleId: session.tag,
    sourceArtifactId: clip.edit.artifactId,
    label: finishedLabel(clip),
    document: buildRemakeGraphicsDocument({ creditLine, ownHandle }),
    outputArtifactId: graphicsArtifactId,
    requestId,
    ...(clip.edit.audio ? { audio: clip.edit.audio } : {}),
    signal: session.signal,
  });
}

async function finishSteps(session: RemakeSession, clip: TrendingRemakeClipRecord): Promise<void> {
  let finished = session.record.finished!;
  if (!finished.finishedCellId) {
    const graphicsArtifactId = finished.graphicsArtifactId
      ?? await createArtifact(session.day, "video", finishedLabel(clip));
    finished = { ...finished, graphicsArtifactId };
    await persist(session, { finished });
    const rendered = await renderFinishedGraphics(session, clip, graphicsArtifactId, finished.graphicsRequestId);
    finished = { ...finished, finishedArtifactId: rendered.outputArtifactId, finishedCellId: rendered.cellId };
    await persist(session, { finished });
  }
  if (finished.postCellId) return;
  const post = await createPost(session.day, {
    requestId: session.postRequestId,
    notebookId: session.notebookId,
    sourceCellId: finished.finishedCellId!,
    platform: "tiktok",
    caption: clip.plan.captionTh,
  });
  await persist(session, { finished: { ...finished, postCellId: post.id, postAddress: post.address ?? undefined, reason: undefined } });
}

async function finishFirstEdit(session: RemakeSession, clip: TrendingRemakeClipRecord): Promise<void> {
  const current = session.record.finished;
  if (clip.edit.stage !== "completed") return;
  if (current && (current.videoId !== clip.videoId || current.postCellId || current.attempts >= MAX_FINISH_ATTEMPTS)) return;
  session.guard();
  const finished = current ?? { videoId: clip.videoId, takeArtifactId: clip.edit.artifactId, graphicsRequestId: randomUUID(), attempts: 0 };
  await persist(session, { finished: { ...finished, attempts: finished.attempts + 1 } });
  try {
    await finishSteps(session, clip);
  } catch (error) {
    if (isAbortError(error, session.signal)) throw error;
    await persist(session, { finished: { ...session.record.finished!, reason: errorMessage(error) } });
  }
}

async function prepareOrFail(session: RemakeSession, clip: TrendingRemakeClipRecord): Promise<TrendingRemakeClipRecord> {
  if (clip.prepared) return clip;
  try {
    return await prepareClip(session, clip);
  } catch (error) {
    if (isAbortError(error, session.signal) || error instanceof NotebookFullError) throw error;
    const reason = `Could not prepare the clip: ${errorMessage(error)}`;
    return persistClip(session, {
      ...clip,
      frame: { ...clip.frame, stage: "failed", reason },
      edit: { ...clip.edit, stage: "skipped", reason },
    });
  }
}

async function processClip(session: RemakeSession, clip: TrendingRemakeClipRecord): Promise<void> {
  if (!clip.prepared && clip.frame.stage === "failed") return;
  const prepared = await prepareOrFail(session, clip);
  if (!prepared.prepared) return;
  const framed = await runStep(session, prepared, "frame");
  if (framed.frame.stage !== "completed") {
    if (framed.edit.stage === "pending") await settleStep(session, framed, "edit", "skipped", { reason: "No frame to edit from" });
    return;
  }
  const edited = await runEditUnlessBlocked(session, framed);
  if (edited) await finishFirstEdit(session, edited);
}

async function runEditUnlessBlocked(session: RemakeSession, clip: TrendingRemakeClipRecord): Promise<TrendingRemakeClipRecord | null> {
  if (session.videoBlocked && !isSettled(clip, "edit")) return null;
  try {
    return await runStep(session, clip, "edit");
  } catch (error) {
    if (!(error instanceof FlowUnavailableError)) throw error;
    session.videoBlocked = error.message;
    return null;
  }
}

async function ensureCharacter(session: RemakeSession): Promise<void> {
  if (session.record.characterArtifactId && session.record.characterCellId) return;
  const character = session.config.character!;
  const artifactId = character.bookId === session.dayBookId
    ? character.artifactId
    : await copiedCharacter(session, character.bookId, character.artifactId, character.description);
  const cellId = await ensureCharacterCell(session.day, session.notebookId, session.tag, artifactId,
    character.description?.trim() || "Remake character");
  await persist(session, { characterArtifactId: artifactId, characterCellId: cellId });
}

async function copiedCharacter(session: RemakeSession, bookId: string, artifactId: string, description: string | undefined): Promise<string> {
  for (const artifact of session.day.artifacts.list()) {
    if (artifact.kind !== "image") continue;
    const meta = await session.day.metadata.artifacts.read<{ source_book_id?: unknown; source_artifact_id?: unknown }>(artifact.artifactId, "original");
    if (meta.ok && meta.value?.source_book_id === bookId && meta.value?.source_artifact_id === artifactId) return artifact.artifactId;
  }
  const copied = await copyLibraryAsset(session.books, {
    sourceBookId: bookId,
    sourceArtifactId: artifactId,
    targetBookId: session.dayBookId,
    newName: description?.trim() || "Remake character",
  });
  return copied.targetArtifactId;
}

function notebookHasRow(session: RemakeSession): boolean {
  const notebook = session.day.notebooks.read(session.notebookId);
  if (!notebook.ok) throw new Error(notebook.error.message);
  return hasRemakeRow(notebook.value);
}

function countedVideos(session: RemakeSession): number {
  return (session.record.clips ?? [])
    .filter((clip) => clip.edit.stage === "completed" || (!isSettled(clip, "edit") && clip.frame.stage !== "failed")).length;
}

async function walkCandidates(session: NightlySession): Promise<void> {
  const pool = readRemakePool(session.control, session.run.date);
  const candidates = buildCandidates(session.run, session.day, pool, remadeVideoIds(session.control, session.run.date));
  for (const candidate of candidates) {
    session.signal.throwIfAborted();
    if (countedVideos(session) >= MAX_REMAKE_VIDEOS) return;
    if (session.record.candidates.some((entry) => entry.videoId === candidate.video.videoId)) continue;
    if (!notebookHasRow(session)) {
      session.notebookFull = true;
      return;
    }
    session.guard();
    const checked = await checkCandidate(session, candidate);
    if (!checked.ok) {
      await persist(session, { candidates: [...session.record.candidates, checked.entry] });
      continue;
    }
    await processClip(session, await planClip(session, candidate, checked));
  }
}

async function resumeClips(session: RemakeSession): Promise<void> {
  for (const clip of session.record.clips ?? []) {
    session.signal.throwIfAborted();
    await processClip(session, clip);
  }
}

function settledReason(session: RemakeSession): { stage: "completed" | "skipped" | "failed"; reason: string } {
  const clips = session.record.clips ?? [];
  const frames = clips.filter((clip) => clip.frame.stage === "completed").length;
  const edits = clips.filter((clip) => clip.edit.stage === "completed").length;
  const notes = [
    ...(session.record.finished?.reason ? [`Draft not finished: ${session.record.finished.reason}`] : []),
    ...(session.notebookFull ? ["The day book notebook is full"] : []),
  ];
  const suffix = notes.length > 0 ? `. ${notes.join(". ")}` : "";
  if (clips.length === 0) return { stage: "skipped", reason: `No clip passed the local checks${suffix}` };
  const summary = `${frames} of ${clips.length} frames and ${edits} edits finished`;
  return { stage: edits > 0 ? "completed" : "failed", reason: `${summary}${suffix}` };
}

async function waitForFlow(session: RemakeSession, message: string): Promise<TrendingRemakeRecord> {
  const waits = (session.record.outageWaits ?? 0) + 1;
  if (waits > MAX_OUTAGE_WAITS) {
    return persist(session, { stage: "stopped", completedAt: session.now().toISOString(), nextPollAt: undefined, reason: `Flow2API stayed unavailable: ${message}` });
  }
  const nextPollAt = new Date(session.now().getTime() + OUTAGE_RETRY_MS).toISOString();
  return persist(session, { stage: "waiting", outageWaits: waits, nextPollAt, reason: `Flow2API is unavailable; trying again at ${nextPollAt}: ${message}` });
}

async function driveRemake(session: NightlySession): Promise<TrendingRemakeRecord> {
  await persist(session, { stage: "generating", reason: undefined, nextPollAt: undefined, completedAt: undefined, clips: session.record.clips ?? [] });
  try {
    await ensureCharacter(session);
    await resumeClips(session);
    await walkCandidates(session);
  } catch (error) {
    if (error instanceof FlowUnavailableError) return waitForFlow(session, error.message);
    if (error instanceof AutomationPausedError) return persist(session, { stage: "waiting", nextPollAt: undefined, reason: error.message });
    if (!(error instanceof NotebookFullError)) throw error;
    session.notebookFull = true;
  }
  if (session.videoBlocked) return waitForFlow(session, session.videoBlocked);
  const settled = settledReason(session);
  return persist(session, { ...settled, completedAt: session.now().toISOString(), nextPollAt: undefined });
}

async function stopBeforeStart(
  control: Engine,
  date: string,
  record: TrendingRemakeRecord,
  now: Date,
  stage: "stopped" | "failed",
  reason: string,
): Promise<TrendingRemakeRecord> {
  const at = now.toISOString();
  const next = { ...record, stage, reason, completedAt: at, updatedAt: at, nextPollAt: undefined };
  await saveRecord(control, date, next);
  return next;
}

function startingRecord(existing: TrendingRemakeRecord | undefined, automatic: boolean): TrendingRemakeRecord | undefined {
  if (!existing || isLegacyRemake(existing)) return undefined;
  if (!automatic && existing.stage === "stopped") {
    return { ...existing, stage: "selecting", reason: undefined, completedAt: undefined, outageWaits: undefined, nextPollAt: undefined };
  }
  return existing;
}

async function openSession(
  control: Engine,
  books: BookManager,
  schedule: TrendingSchedule,
  run: TrendingRunRecord,
  existing: TrendingRemakeRecord | undefined,
  options: RemakeTrendingOptions,
  signal: AbortSignal,
): Promise<NightlySession | TrendingRemakeRecord | undefined> {
  const now = options.now ?? (() => new Date());
  const config = resolveRemakeConfig(schedule);
  const base = existing ?? freshRecord(now());
  const selected = await books.ensure(run.dayBookId);
  if (!selected.ok) return stopBeforeStart(control, run.date, base, now(), "failed", `Day book not found: ${run.dayBookId}`);
  const day = selected.value.engine;
  if (!remakeAutomationOn(control, day)) return existing;
  const notebookId = run.notebookId ?? day.notebooks.list()[0]?.id;
  if (!notebookId) return stopBeforeStart(control, run.date, base, now(), "failed", `Day book ${selected.value.bookId} has no notebook`);
  if (!flowConfigured()) return stopBeforeStart(control, run.date, base, now(), "stopped", "FLOW2API_BASE_URL and FLOW2API_API_KEY are required");
  if (!config.character) return stopBeforeStart(control, run.date, base, now(), "stopped", "No character reference configured on schedule.remake");
  const check = await checkRemakeCharacter(books, config.character);
  if (!check.ok) return stopBeforeStart(control, run.date, base, now(), "stopped", `Character reference unavailable: ${check.reason}`);
  return {
    control, books, schedule, run: { ...run, notebookId }, config, day, dayBookId: selected.value.bookId, notebookId, signal, now,
    downloadRunnerUp: options.downloadRunnerUp ?? defaultDownloadRunnerUp,
    character: config.character.description?.trim() || DEFAULT_REMAKE_CHARACTER_DESCRIPTION,
    record: base,
    notebookFull: false,
    fallback: kieConfigured(),
    tag: schedule.scheduleId,
    postRequestId: `trending-remake:${schedule.scheduleId}:${run.date}`,
    handleBooks: [control, day],
    save: nightlySave(control, day, schedule, run.date),
    guard: nightlyGuard(control, day),
    sourceUrl: nightlySourceUrl(control, run),
  };
}

export interface OneClipRemake {
  books: BookManager;
  day: Engine;
  bookId: string;
  notebookId: string;
  sourceArtifactId: string;
  sourceUrl: string;
  handle: string;
  caption: string;
  config: TrendingRemakeConfig;
  tag: string;
  existing?: TrendingRemakeRecord;
  retryFailed?: boolean;
  save: (record: TrendingRemakeRecord) => Promise<void>;
  signal: AbortSignal;
  now?: () => Date;
}

function oneClipCandidate(request: OneClipRemake, at: Date): RemakeCandidate {
  const seenAt = at.toISOString();
  return {
    source: "delivered",
    artifactId: request.sourceArtifactId,
    video: {
      platform: "tiktok",
      videoId: request.sourceArtifactId,
      url: request.sourceUrl,
      author: { handle: request.handle },
      caption: request.caption,
      createdAt: seenAt,
      metrics: { views: 0, likes: 0 },
      source: "link",
      sourceRank: 1,
      observedAt: seenAt,
      rank: 1,
      sources: ["link"],
      fallback: false,
    },
  };
}

function reopenedStep<Step extends TrendingRemakeStepRecord>(step: Step): Step {
  if (step.stage !== "failed" && step.stage !== "skipped") return step;
  return { ...step, stage: "pending", attempts: 0, fallbackAttempts: undefined, reason: undefined, startedAt: undefined, completedAt: undefined };
}

function reopenedRecord(record: TrendingRemakeRecord): TrendingRemakeRecord {
  const finished = record.finished && !record.finished.postCellId
    ? { ...record.finished, attempts: 0, reason: undefined }
    : record.finished;
  return {
    ...record,
    candidates: record.candidates.filter((entry) => entry.outcome === "selected"),
    clips: (record.clips ?? []).map((clip) => ({ ...clip, frame: reopenedStep(clip.frame), edit: reopenedStep(clip.edit) })),
    ...(finished ? { finished } : {}),
  };
}

async function selectOneClip(session: RemakeSession, request: OneClipRemake): Promise<TrendingRemakeClipRecord | null> {
  const [planned] = session.record.clips ?? [];
  if (planned) return planned;
  if (session.record.candidates.length > 0) return null;
  const candidate = oneClipCandidate(request, session.now());
  const checked = await inspectCandidate(session, candidate, request.sourceArtifactId);
  if (checked.ok) return planClip(session, candidate, checked);
  await persist(session, { candidates: [checked.entry] });
  return null;
}

function oneClipOutcome(session: RemakeSession): { stage: "completed" | "skipped" | "failed"; reason: string } {
  const [clip] = session.record.clips ?? [];
  if (!clip) return { stage: "skipped", reason: session.record.candidates[0]?.reason ?? "The clip did not pass the local checks" };
  if (clip.edit.stage !== "completed") {
    return { stage: "failed", reason: clip.frame.stage === "completed" ? clip.edit.reason ?? "The video edit did not finish" : clip.frame.reason ?? "The frame did not finish" };
  }
  const finished = session.record.finished;
  if (finished?.postCellId) return { stage: "completed", reason: "The remake is finished and its TikTok draft is saved" };
  if (session.notebookFull) return { stage: "completed", reason: "The video is made; the notebook has no free row for its graphics and draft" };
  return { stage: "completed", reason: `The video is made; its graphics and draft are not: ${finished?.reason ?? "not started"}` };
}

function oneClipSession(request: OneClipRemake, now: () => Date): RemakeSession {
  const base = request.existing ?? freshRecord(now());
  return {
    books: request.books,
    config: request.config,
    day: request.day,
    dayBookId: request.bookId,
    notebookId: request.notebookId,
    signal: request.signal,
    now,
    character: request.config.character?.description?.trim() || DEFAULT_REMAKE_CHARACTER_DESCRIPTION,
    record: request.retryFailed ? reopenedRecord(base) : base,
    notebookFull: false,
    fallback: false,
    tag: request.tag,
    postRequestId: `link-remake:${request.tag}`,
    handleBooks: [request.day],
    save: request.save,
    guard: () => undefined,
    sourceUrl: () => request.sourceUrl,
  };
}

async function waitingForFlow(session: RemakeSession, message: string): Promise<TrendingRemakeRecord> {
  return persist(session, { stage: "waiting", nextPollAt: undefined, reason: `Flow2API is unavailable; run the remake again to go on: ${message}` });
}

export async function remakeOneClip(request: OneClipRemake): Promise<TrendingRemakeRecord> {
  const now = request.now ?? (() => new Date());
  const session = oneClipSession(request, now);
  await persist(session, { stage: "generating", reason: undefined, nextPollAt: undefined, completedAt: undefined, clips: session.record.clips ?? [] });
  try {
    await ensureCharacter(session);
    const clip = await selectOneClip(session, request);
    if (clip) await processClip(session, clip);
  } catch (error) {
    if (error instanceof FlowUnavailableError) return waitingForFlow(session, error.message);
    if (!(error instanceof NotebookFullError)) throw error;
    session.notebookFull = true;
  }
  if (session.videoBlocked) return waitingForFlow(session, session.videoBlocked);
  return persist(session, { ...oneClipOutcome(session), completedAt: now().toISOString(), nextPollAt: undefined });
}

function newerCut(runs: readonly TrendingRunRecord[], date: string): boolean {
  return runs.some((other) => other.completed && other.date > date);
}

async function runRemake(
  control: Engine,
  books: BookManager,
  date: string,
  options: RemakeTrendingOptions,
  signal: AbortSignal,
): Promise<TrendingRemakeRecord | undefined> {
  const now = options.now ?? (() => new Date());
  const schedule = readSchedule(control);
  if (!schedule) return undefined;
  const runs = readRuns(control);
  const run = runs.find((entry) => entry.date === date);
  if (!run?.completed) return undefined;
  const automatic = options.automatic === true;
  if (run.remake && isLegacyRemake(run.remake) && automatic) {
    return isRemakeTerminal(run.remake.stage)
      ? run.remake
      : stopBeforeStart(control, date, run.remake, now(), "stopped", "This remake was started before nightly remakes moved to Flow2API only");
  }
  const existing = startingRecord(run.remake, automatic);
  if (existing && isRemakeTerminal(existing.stage)) return existing;
  if (existing?.nextPollAt && Date.parse(existing.nextPollAt) > now().getTime()) return existing;
  if (existing?.stage === "waiting" && existing.outageWaits && newerCut(runs, date)) {
    return stopBeforeStart(control, date, existing, now(), "stopped", `Flow2API was still unavailable when the next cut arrived. ${existing.reason ?? ""}`.trim());
  }
  if (!remakeAutomationOn(control)) return existing;
  if (!existing && hasUnsettledDownloads(schedule, run, now())) return undefined;
  if (!existing && automatic && !isAutomaticRemakeCut(schedule, run, runs, now())) return undefined;
  const opened = await openSession(control, books, schedule, run, existing, options, signal);
  if (!opened || !("signal" in opened)) return opened;
  return driveRemake(opened);
}

async function recordUnexpectedFailure(
  control: Engine,
  books: BookManager,
  date: string,
  error: unknown,
  at: Date,
): Promise<TrendingRemakeRecord> {
  const run = readRuns(control).find((entry) => entry.date === date);
  const schedule = readSchedule(control);
  if (!run?.remake || !schedule || isLegacyRemake(run.remake)) throw error;
  if (isRemakeTerminal(run.remake.stage)) return run.remake;
  const failures = (run.remake.freeStepFailures ?? 0) + 1;
  const record: TrendingRemakeRecord = {
    ...run.remake,
    updatedAt: at.toISOString(),
    freeStepFailures: failures,
    reason: errorMessage(error),
    ...(failures >= MAX_FREE_STEP_FAILURES ? { stage: "failed", completedAt: at.toISOString() } : {}),
  };
  await saveRecord(control, date, record);
  const day = await books.ensure(run.dayBookId);
  if (day.ok) await syncDayBookDownloads(day.value.engine, schedule, { ...run, remake: record });
  await appendDiagnostic(control, "trending-remake-failed", { error, scheduleId: schedule.scheduleId });
  return record;
}

export async function remakeTrending(
  control: Engine,
  books: BookManager,
  date: string,
  options: RemakeTrendingOptions = {},
  signal?: AbortSignal,
): Promise<TrendingRemakeRecord | undefined> {
  const effectiveSignal = signal ?? new AbortController().signal;
  const next = (remakes.get(control) ?? Promise.resolve()).then(async () => {
    try {
      return await runRemake(control, books, date, options, effectiveSignal);
    } catch (error) {
      if (isAbortError(error, effectiveSignal)) throw error;
      return recordUnexpectedFailure(control, books, date, error, options.now?.() ?? new Date());
    }
  });
  remakes.set(control, next.catch(() => {}));
  return next;
}
