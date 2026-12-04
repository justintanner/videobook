import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOOK_AUTOMATION_PAUSED_KEY, findPrimaryMediaFile, type Engine, type NotebookCell, type NotebookDocument } from "videobook-engine";
import { getApiKey } from "../api-key.js";
import type { BookManager } from "../book-manager.js";
import { appendDiagnostic } from "../diagnostics.js";
import { AUDIO_OPTS, h264VisuallyLossless, probeVideo, runFfmpeg } from "../ffmpeg.js";
import { sourceCredit } from "../graphics/credit.js";
import { bookWatermarkProfile } from "../graphics/service.js";
import { describeFalError, falResponseError } from "../jobs/_fal-shared.js";
import { runGenerateMedia, type GenerateMediaJob } from "../jobs/generate-media.js";
import { processVideoFiles } from "../jobs/process-video.js";
import { estimateGeneration } from "../media/cost.js";
import { resolveModel } from "../media/descriptor.js";
import { providerEndpoints } from "../media/endpoints.js";
import { applyPromptDialect } from "../media/prompt-dialects.js";
import { copyLibraryAsset } from "../media-library.js";
import { mutateNotebook } from "../notebook-mutations.js";
import { createPost } from "../posts/post-store.js";
import { withProviderDispatch, withQuotedEstimate } from "../provider-usage.js";
import { queue, type JobHandlerContext, type LeaseToken } from "../queue.js";
import { normalizeHandle } from "../watermark-config.js";
import { syncDayBookDownloads } from "./day-book.js";
import { readRuns, readSchedule, updateRun } from "./ledger.js";
import { hasUnsettledDownloads } from "./scheduler.js";
import { generationReceipt, pricedEstimate, remakeSpend, remakeSpendUsd } from "./remake-spend.js";
import {
  analyzeRemakeCandidate,
  estimateUnderstandingPass,
  sampleClipFrames,
  TruncatedRemakeAnalysis,
  understandingPromptBytes,
  verdictClearlyUnsuitable,
} from "./remake-analysis.js";
import {
  checkRemakeCharacter,
  DEFAULT_REMAKE_CHARACTER_DESCRIPTION,
  HEYGEN_R2V_ENDPOINT,
  HEYGEN_R2V_MAX_DURATION_SECONDS,
  HEYGEN_R2V_MIN_DURATION_SECONDS,
  HEYGEN_R2V_MODEL,
  HEYGEN_R2V_OPTIONS,
  isPaidAutomaticCut,
  isRemakeTerminal,
  isRemakeTakeCollected,
  MAX_REMAKE_CANDIDATES_CHECKED,
  resolveRemakeConfig,
} from "./remake-config.js";
import { collectionFailure, collectionRecorded, failPendingHeygen, FinalRemakeResult, pollAndCompleteHeygen, takeDeadline } from "./remake-collection.js";
import { lookupRemakeHistory } from "./remake-history.js";
import { buildRemakeGraphicsDocument, renderRemakeGraphics } from "./remake-graphics.js";
import type {
  RankedVideo,
  TrendingRemakeCandidateRecord,
  TrendingRemakePlan,
  TrendingRemakeRecord,
  TrendingRunRecord,
  TrendingSchedule,
} from "./types.js";

const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_POLL_TIMEOUT_MS = 20 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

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
  estimateUnderstanding?: typeof estimateUnderstandingPass;
  estimateGeneration?: typeof estimateGeneration;
  now?: () => Date;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  downloadRunnerUp?: RunnerUpDownloader;
}

interface RemakeCandidate {
  video: RankedVideo;
  source: "delivered" | "runner-up";
  artifactId?: string;
}

function heygenOptions(duration: number) {
  return { ...HEYGEN_R2V_OPTIONS, duration, aspect_ratio: "9:16" };
}

function quoteHeygen(estimate: typeof estimateGeneration, duration: number, prompt: string) {
  return estimate(resolveModel(HEYGEN_R2V_MODEL), {
    prompt, refUrls: { video: ["https://example.invalid/source.mp4"], image: ["https://example.invalid/character.png"] },
    options: heygenOptions(duration), mode: "r2v",
  }, { durationSeconds: duration, inputDurationSeconds: duration });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorStatus(error: unknown): number | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if (typeof current === "object" && "status" in current) {
      const status = (current as { status?: unknown }).status;
      if (typeof status === "number" && Number.isFinite(status)) return status;
    }
    current = typeof current === "object" && "cause" in current
      ? (current as { cause?: unknown }).cause
      : null;
  }
  return null;
}

function isPaymentOrAuthError(error: unknown): boolean {
  const status = errorStatus(error);
  if (status === 402 || status === 403) return true;
  const message = errorMessage(error);
  return /\b(?:402|403)\b|payment required|insufficient (?:balance|credits|funds)|account (?:blocked|disabled|suspended)/iu.test(message);
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (error instanceof Error && error.name === "AbortError");
}

function buildCandidates(run: TrendingRunRecord, dayEngine: Engine): RemakeCandidate[] {
  const candidates: RemakeCandidate[] = [];
  const seen = new Set<string>();
  const delivered = [...run.videos].sort((a, b) => a.rank - b.rank);
  for (const video of delivered) {
    seen.add(video.videoId);
    const download = run.downloads.find((entry) => entry.videoId === video.videoId);
    if (download?.status !== "completed" || !download.artifactId) continue;
    if (!dayEngine.artifacts.get(download.artifactId).ok) continue;
    candidates.push({ video, source: "delivered", artifactId: download.artifactId });
  }
  const runnersUp = [...(run.runnersUp ?? [])].sort((a, b) => a.rank - b.rank);
  for (const video of runnersUp) {
    if (seen.has(video.videoId)) continue;
    seen.add(video.videoId);
    candidates.push({ video, source: "runner-up" });
  }
  return candidates;
}

async function existingRunnerUpArtifact(dayEngine: Engine, videoId: string): Promise<string | null> {
  const artifacts = dayEngine.artifacts.list();
  for (const artifact of artifacts) {
    if (artifact.kind !== "video") continue;
    const meta = await dayEngine.metadata.artifacts.read<{ research?: { videoId?: unknown } }>(artifact.artifactId, "original");
    if (meta.ok && meta.value?.research?.videoId === videoId) {
      const manifest = await dayEngine.files.manifest(artifact.artifactId);
      if (manifest.ok && findPrimaryMediaFile(manifest.value.files, "video")) {
        return artifact.artifactId;
      }
    }
  }
  return null;
}

const defaultDownloadRunnerUp: RunnerUpDownloader = async ({ day, dayBookId, schedule, run, video, artifactId }) => {
  const artifact = day.artifacts.get(artifactId);
  if (!artifact.ok) throw new Error(artifact.error.message);
  const research = {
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
    downstream: { transcribe: false, translateTo: [], analyze: false },
    ...(video.authentic ? { authentic: video.authentic } : {}),
  };
  const key = `trending-remake-download:${schedule.scheduleId}:${run.date}:${video.videoId}`;
  await queue.enqueueAndWait(key, {
    type: "download_video",
    remakeCandidate: true,
    bookId: dayBookId,
    assetId: artifactId,
    assetDir: artifact.value.path,
    url: video.url,
    exportVideos: false,
    full: true,
    sourcePrefix: "tiktok",
    research,
  }, DOWNLOAD_TIMEOUT_MS);
};

async function videoFilePath(dayEngine: Engine, artifactId: string): Promise<string | null> {
  const manifest = await dayEngine.files.manifest(artifactId);
  if (!manifest.ok) return null;
  const primary = findPrimaryMediaFile(manifest.value.files, "video");
  return primary ? join(manifest.value.path, primary.name) : null;
}

function remakeBaseRow(notebook: NotebookDocument, scheduleId: string): number {
  const existingRemake = notebook.cells.filter((cell) => cell.inputs?.trendingRemakeScheduleId === scheduleId);
  if (existingRemake.length > 0) {
    return Math.min(...existingRemake.map((cell) => cell.slot.row));
  }
  const maxRow = notebook.cells.reduce((max, cell) => Math.max(max, cell.slot.row), 0);
  return maxRow + 1;
}

function freeSlotOnRow(notebook: NotebookDocument, startRow: number, preferredColumn: number): { row: number; column: number } {
  const occupied = new Set(notebook.cells.map((cell) => `${cell.slot.row}:${cell.slot.column}`));
  for (let row = startRow; row < 64; row += 1) {
    const startCol = row === startRow ? preferredColumn : 0;
    for (let column = startCol; column < 8; column += 1) {
      if (!occupied.has(`${row}:${column}`)) return { row, column };
    }
  }
  throw new Error("Notebook has no free slot for remake cells");
}

async function ensureCell(
  dayEngine: Engine,
  notebookId: string,
  operation: string,
  findExisting: (notebook: NotebookDocument) => NotebookCell | undefined,
  buildCell: (notebook: NotebookDocument) => {
    cell: NotebookCell;
    edges?: Array<{ source: string; target: string; targetInput: string }>;
  },
): Promise<NotebookCell> {
  let resolved: NotebookCell | undefined;
  const written = await mutateNotebook(dayEngine, notebookId, operation, (notebook) => {
    const existing = findExisting(notebook);
    if (existing) {
      resolved = existing;
      return notebook;
    }
    const created = buildCell(notebook);
    resolved = created.cell;
    const edges = [...notebook.edges];
    for (const edgeInput of created.edges ?? []) {
      const exists = edges.some((edge) =>
        edge.source === edgeInput.source
        && edge.target === edgeInput.target
        && edge.targetInput === edgeInput.targetInput);
      if (!exists) {
        edges.push(dayEngine.notebooks.createEdge(edgeInput));
      }
    }
    return { ...notebook, cells: [...notebook.cells, created.cell], edges };
  });
  if (!written.ok) throw new Error(written.error.message);
  if (!resolved) throw new Error(`Failed to ensure notebook cell for ${operation}`);
  return resolved;
}

async function updateCellState(
  dayEngine: Engine,
  notebookId: string,
  cellId: string,
  state: string,
  error?: string,
): Promise<void> {
  const written = await mutateNotebook(dayEngine, notebookId, "trending-remake-cell-state", (notebook) => ({
    ...notebook,
    cells: notebook.cells.map((cell) => {
      if (cell.id !== cellId) return cell;
      const { error: _prevError, ...rest } = cell.inputs ?? {};
      return {
        ...cell,
        inputs: {
          ...rest,
          state,
          ...(error ? { error } : {}),
        },
      };
    }),
  }));
  if (!written.ok) throw new Error(written.error.message);
}

async function ensureTrimmedClip(input: {
  dayEngine: Engine;
  dayBookId: string;
  notebookId: string;
  scheduleId: string;
  sourceArtifactId: string;
  sourceCellId: string;
  plan: TrendingRemakePlan;
  remakeRow: number;
  trimmedArtifactId: string;
  signal: AbortSignal;
}): Promise<{ artifactId: string; cellId: string }> {
  const { dayEngine, dayBookId, notebookId, scheduleId, sourceArtifactId, sourceCellId, plan, remakeRow, signal } = input;
  const start = plan.trimStartSeconds!;
  const end = plan.trimEndSeconds!;
  const durationSec = Math.max(HEYGEN_R2V_MIN_DURATION_SECONDS, Math.min(HEYGEN_R2V_MAX_DURATION_SECONDS, plan.durationSeconds));
  const sourcePath = await videoFilePath(dayEngine, sourceArtifactId);
  if (!sourcePath) throw new Error(`Source video bytes missing for ${sourceArtifactId}`);

  const trimmedArtifactId = input.trimmedArtifactId;
  const sourceProbe = await probeVideo(sourcePath, { signal });

  const scratch = await mkdtemp(join(tmpdir(), "videobook-remake-trim-"));
  try {
    const trimmedPath = join(scratch, "trimmed.mp4");
    await runFfmpeg([
      "-y", "-ss", String(start), "-i", sourcePath, "-t", String(durationSec),
      "-map", "0:v:0", "-map", "0:a:0?", ...h264VisuallyLossless(sourceProbe), ...AUDIO_OPTS,
      "-movflags", "+faststart", trimmedPath,
    ], { signal });
    const written = await dayEngine.files.writeFromPath(trimmedArtifactId, "original.mp4", trimmedPath);
    if (!written.ok) throw new Error(written.error.message);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }

  const manifest = await dayEngine.files.manifest(trimmedArtifactId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  await processVideoFiles(dayEngine, {
    type: "process_video",
    videoPath: join(manifest.value.path, "original.mp4"),
    assetId: trimmedArtifactId,
    assetDir: manifest.value.path,
    bookId: dayBookId,
    provenance: {
      origin: "trim",
      source_artifact_id: sourceArtifactId,
      transcribe: false,
    },
    skipDownstreamJobs: true,
    cacheOnlyTagging: true,
  }, signal);

  const cell = await ensureCell(
    dayEngine,
    notebookId,
    "trending-remake-trim",
    (notebook) => notebook.cells.find((candidate) =>
      candidate.inputs?.trendingRemakeScheduleId === scheduleId
      && candidate.inputs?.workflowRole === "trending-remake-trim"),
    (notebook) => {
      const slot = freeSlotOnRow(notebook, remakeRow, 1);
      const createdCell = dayEngine.notebooks.createCell({
        type: "video",
        label: `Trim ${start}s-${end}s`,
        slot,
        outputArtifactId: trimmedArtifactId,
        inputs: {
          sourceCellId,
          sourceArtifactId,
          sourceOperation: "trim_video",
          keepRanges: [{ startSeconds: start, endSeconds: end }],
          state: "completed",
          trendingRemakeScheduleId: scheduleId,
          workflowRole: "trending-remake-trim",
        },
      });
      return {
        cell: createdCell,
        edges: [{ source: sourceCellId, target: createdCell.id, targetInput: "segment" }],
      };
    },
  );
  return { artifactId: trimmedArtifactId, cellId: cell.id };
}

async function ensureCharacterCopy(input: {
  books: BookManager;
  dayEngine: Engine;
  dayBookId: string;
  notebookId: string;
  scheduleId: string;
  character: { bookId: string; artifactId: string; description?: string };
  remakeRow: number;
}): Promise<{ artifactId: string; cellId: string }> {
  const { books, dayEngine, dayBookId, notebookId, scheduleId, character, remakeRow } = input;
  let targetArtifactId: string | null = null;
  if (character.bookId === dayBookId) {
    targetArtifactId = character.artifactId;
  } else {
    const existingArtifacts = dayEngine.artifacts.list();
    for (const artifact of existingArtifacts) {
      if (artifact.kind !== "image") continue;
      const meta = await dayEngine.metadata.artifacts.read<{
        source_book_id?: unknown;
        source_artifact_id?: unknown;
      }>(artifact.artifactId, "original");
      if (meta.ok && meta.value?.source_book_id === character.bookId && meta.value?.source_artifact_id === character.artifactId) {
        targetArtifactId = artifact.artifactId;
        break;
      }
    }
    if (!targetArtifactId) {
      const copied = await copyLibraryAsset(books, {
        sourceBookId: character.bookId,
        sourceArtifactId: character.artifactId,
        targetBookId: dayBookId,
        newName: character.description?.trim() || "Remake character",
      });
      targetArtifactId = copied.targetArtifactId;
    }
  }
  const artifactId = targetArtifactId;
  const cell = await ensureCell(
    dayEngine,
    notebookId,
    "trending-remake-character",
    (notebook) => notebook.cells.find((candidate) =>
      candidate.inputs?.trendingRemakeScheduleId === scheduleId
      && candidate.inputs?.workflowRole === "trending-remake-character"),
    (notebook) => ({
      cell: dayEngine.notebooks.createCell({
        type: "image",
        label: character.description?.trim() || "Remake character",
        slot: freeSlotOnRow(notebook, remakeRow, 2),
        outputArtifactId: artifactId,
        inputs: {
          state: "completed",
          trendingRemakeScheduleId: scheduleId,
          workflowRole: "trending-remake-character",
        },
      }),
    }),
  );
  return { artifactId, cellId: cell.id };
}

function createInlineJobContext(signal: AbortSignal): {
  ctx: JobHandlerContext;
  currentLease: () => LeaseToken | null;
} {
  let lease: LeaseToken | null = null;
  return {
    ctx: {
      jobId: 0,
      signal,
      setLease(token: LeaseToken) {
        lease = token;
      },
      getOwnerId(): string {
        throw new Error("No active owner lease");
      },
      markAssetFailureHandled() {},
    },
    currentLease: () => lease,
  };
}

async function resolveOwnHandle(control: Engine, dayEngine: Engine, configuredHandle: string | undefined): Promise<string | null> {
  if (configuredHandle) {
    const normalized = normalizeHandle(configuredHandle);
    if (normalized) return normalized;
  }
  const controlProfile = await bookWatermarkProfile(control, "tiktok");
  const controlHandle = normalizeHandle(controlProfile.handle);
  if (controlHandle) return controlHandle;
  const dayProfile = await bookWatermarkProfile(dayEngine, "tiktok");
  return normalizeHandle(dayProfile.handle);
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
  const config = schedule ? resolveRemakeConfig(schedule) : { enabled: false };
  if (!schedule) return undefined;

  const runs = readRuns(control);
  const run = runs.find((entry) => entry.date === date);
  if (!run?.completed) return undefined;
  const collecting = generationReceipt(control, schedule.scheduleId, date) || run.remake?.generationAttempted;
  const automationEnabled = (day?: Engine) => {
    const current = readSchedule(control);
    return current?.enabled && current.remake?.enabled && control.settings.get(BOOK_AUTOMATION_PAUSED_KEY) !== true
      && day?.settings.get(BOOK_AUTOMATION_PAUSED_KEY) !== true;
  };
  if (!collecting && !automationEnabled()) return undefined;
  if (!collecting && hasUnsettledDownloads(schedule, run, now())) return undefined;
  if (!collecting && options.automatic && !isPaidAutomaticCut(schedule, run, runs, now())) return run.remake;
  const save = async (record: TrendingRemakeRecord) => {
    await updateRun(control, date, (current) => {
      if (!current) throw new Error("Research date removed during remake");
      return { ...current, remake: record };
    });
  };
  if (run.remake && isRemakeTerminal(run.remake.stage)) return run.remake;

  if (run.remake?.nextPollAt && Date.parse(run.remake.nextPollAt) > now().getTime()) return run.remake;
  const selectedDay = await books.ensure(run.dayBookId);
  if (!selectedDay.ok) {
    if (collecting) throw new Error(`Day book unavailable: ${selectedDay.error.message}`);
    const nowIso = now().toISOString();
    run.remake = {
      ...(run.remake ?? {
        stage: "failed",
        startedAt: nowIso,
        updatedAt: nowIso,
        nightlyBudgetUsd: config.nightlyBudgetUsd ?? 0,
        spendUsd: 0,
        pendingEstimateUsd: 0,
        candidates: [],
      }),
      stage: "failed",
      updatedAt: nowIso,
      completedAt: nowIso,
      reason: `Day book not found: ${run.dayBookId}`,
    };
    await save(run.remake);
    return run.remake;
  }

  const dayEngine = selectedDay.value.engine;
  const dayBookId = selectedDay.value.bookId;
  if (!collecting && !automationEnabled(dayEngine)) return undefined;

  const notebookId = run.notebookId ?? dayEngine.notebooks.list()[0]?.id;
  run.notebookId = notebookId;

  const nightlyBudgetUsd = config.nightlyBudgetUsd ?? 0;
  const initNow = now().toISOString();
  let remake: TrendingRemakeRecord = run.remake ?? {
    stage: "selecting",
    startedAt: initNow,
    updatedAt: initNow,
    nightlyBudgetUsd,
    spendUsd: 0,
    pendingEstimateUsd: 0,
    candidates: [],
  };
  const spend = remakeSpend(control, dayEngine, schedule.scheduleId, run, now, options.automatic === true);

  const persist = async (patch: Partial<TrendingRemakeRecord> = {}): Promise<TrendingRemakeRecord> => {
    const totals = spend.totals();
    remake = {
      ...remake,
      ...(patch.stage && patch.stage !== remake.stage ? { freeStepFailures: undefined } : {}),
      ...patch,
      spendUsd: totals.recordedUsd,
      remakeSpendUsd: remakeSpendUsd(control, dayEngine, schedule.scheduleId, date),
      pendingEstimateUsd: totals.pendingUsd,
      updatedAt: now().toISOString(),
    };
    run.remake = remake;
    await save(remake);
    const latest = readRuns(control).find((entry) => entry.date === date);
    if (latest) await syncDayBookDownloads(dayEngine, schedule, latest);
    return remake;
  };

  const outputId = async (field: "trimArtifactId" | "graphicsArtifactId" | "generationArtifactId", label: string) => {
    if (remake[field]) return remake[field];
    const created = await dayEngine.artifacts.create({ kind: "video", label });
    if (!created.ok) throw new Error(created.error.message);
    await persist({ [field]: created.value.artifactId });
    return created.value.artifactId;
  };

  if (!notebookId) {
    const reason = `Day book ${dayBookId} has no notebook`;
    if (collecting) throw new Error(reason);
    return persist({ stage: "failed", reason, completedAt: now().toISOString() });
  }

  const resumeTake = async () => {
    if (!isRemakeTakeCollected(remake)) {
      const attempt = spend.generation();
      const artifactId = attempt?.artifactId ?? remake.generationArtifactId;
      if (!artifactId) throw new Error("Missing generation artifact for the submitted take");
      const previousUsage = attempt && dayEngine.usage.read(attempt.usageId);
      const pending = dayEngine.jobs.pending.read(artifactId);
      if (!pending.ok) throw new Error(pending.error.message);
      let id = attempt?.requestId ?? remake.providerRequestId ?? pending.value?.taskId ?? previousUsage?.externalId;
      if (id) spend.accepted(id);
      const deadline = takeDeadline(remake, attempt?.at, id ?? undefined);
      if (now().getTime() >= deadline && !(id && await collectionRecorded(dayEngine, artifactId, id))) {
        const expired = collectionFailure(remake, now(), remake.reason ?? "Take was not collected", attempt?.at, id ?? undefined);
        await failPendingHeygen(dayEngine, artifactId, id ?? undefined, expired.reason!);
        if (remake.generationCellId) await updateCellState(dayEngine, notebookId, remake.generationCellId, "failed", expired.reason);
        return persist(expired);
      }
      if (!id && attempt) {
        const timeout = AbortSignal.timeout(Math.max(1, deadline - now().getTime()));
        const lookup = await lookupRemakeHistory(dayEngine, artifactId, attempt.at, undefined, AbortSignal.any([signal, timeout]));
        if (lookup.error) throw new Error(lookup.error);
        if (lookup.matchCount !== null && lookup.matchCount > 1) throw new Error("Ambiguous HeyGen request history: multiple requests match the reserved payload");
        id = lookup.requestId ?? undefined;
      }
      if (!id) throw new Error("Waiting for acknowledgement of the submitted take");
      spend.accepted(id);
      if (!remake.generationAttempted || remake.providerRequestId !== id) {
        await persist({ generationAttempted: true, generationArtifactId: artifactId, providerRequestId: id,
          providerEndpointId: HEYGEN_R2V_ENDPOINT, generationStartedAt: attempt?.at ?? remake.generationStartedAt });
      }
      if (!remake.plan || !remake.workingArtifactId || !remake.characterArtifactId) throw new Error("Missing inputs for paid take collection");

      if (attempt && !previousUsage?.externalId) {
        const linked = dayEngine.usage.record({
          ...(previousUsage ?? { id: attempt.usageId, provider: "fal", model: HEYGEN_R2V_MODEL, activity: "video",
            artifactId: attempt.artifactId, estimateUsd: attempt.estimateUsd, basis: "estimated" }),
          externalId: id, status: "pending",
        });
        if (!linked.ok) throw new Error(linked.error.message);
      }
      const resolved = applyPromptDialect("natural", remake.plan.prompt, { video: [remake.workingArtifactId], image: [remake.characterArtifactId] });
      try {
        await pollAndCompleteHeygen({ dayEngine, dayBookId, artifactId, taskId: id, workingArtifactId: remake.workingArtifactId,
          characterArtifactId: remake.characterArtifactId, prompt: resolved, signal,
          pollIntervalMs: options.pollIntervalMs ?? providerEndpoints().pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
          pollTimeoutMs: remake.stage === "waiting" ? 0 : Math.min(deadline - now().getTime(), options.pollTimeoutMs ?? providerEndpoints().timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS),
        });
      } catch (error) {
        if (!(error instanceof FinalRemakeResult)) throw error;
        await failPendingHeygen(dayEngine, artifactId, id, error.message);
        if (remake.generationCellId) await updateCellState(dayEngine, notebookId, remake.generationCellId, "failed", error.message);
        return persist({ stage: "failed", completedAt: now().toISOString(), nextPollAt: undefined, reason: error.message });
      }
      if (remake.generationCellId) {
        await updateCellState(dayEngine, notebookId, remake.generationCellId, "completed");
      }
      const row = attempt && dayEngine.usage.read(attempt.usageId);
      if (attempt && row && row.status !== "completed") {
        const settled = dayEngine.usage.record({ ...row, externalId: id, status: "completed", costUsd: row.costUsd ?? attempt.estimateUsd });
        if (!settled.ok) throw new Error(settled.error.message);
      }
      await persist({ stage: "rendering", reason: undefined, nextPollAt: undefined, pollAttempts: undefined });
    }
    if (!automationEnabled(dayEngine)) {
      const reason = "Paid take collected. Finishing waits until automation is enabled and unpaused";
      return remake.reason === reason ? remake : persist({ reason });
    }
    if (!remake.finishedArtifactId || !remake.finishedCellId) {
      await persist({ stage: "rendering", reason: undefined, graphicsRequestId: remake.graphicsRequestId ?? randomUUID() });
      const credit = await sourceCredit(dayEngine, remake.generationArtifactId!);
      const ownHandle = await resolveOwnHandle(control, dayEngine, config.ownHandle);
      const sourceHandle = credit?.handle ?? null;
      const creditLine = ownHandle && sourceHandle
        ? `${ownHandle} + ${sourceHandle}`
        : (sourceHandle ?? ownHandle);
      const document = buildRemakeGraphicsDocument({
        plan: remake.plan!,
        creditLine,
        ownHandle,
      });
      const rendered = await renderRemakeGraphics({
        engine: dayEngine,
        bookId: dayBookId,
        notebookId,
        scheduleId: schedule.scheduleId,
        sourceArtifactId: remake.generationArtifactId!,
        label: `HeyGen remake — ${remake.selectedHandle} — Graphics`,
        document,
        outputArtifactId: await outputId("graphicsArtifactId", `HeyGen remake — ${remake.selectedHandle} — Graphics`),
        requestId: remake.graphicsRequestId!,
        signal,
      });
      await persist({
        stage: "drafting",
        graphicsRequestId: rendered.requestId,
        finishedArtifactId: rendered.outputArtifactId,
        finishedCellId: rendered.cellId,
      });
    }

    if (!automationEnabled(dayEngine)) return remake;
    if (!remake.postCellId) {
      await persist({ stage: "drafting", reason: undefined });
      const post = await createPost(dayEngine, {
        requestId: `trending-remake:${schedule.scheduleId}:${date}`,
        notebookId,
        sourceCellId: remake.finishedCellId!,
        platform: "tiktok",
        caption: remake.plan!.captionTh,
      });
      return persist({
        stage: "completed",
        completedAt: now().toISOString(),
        postCellId: post.id,
        postAddress: post.address,
      });
    }

    return persist({
      stage: "completed",
      completedAt: remake.completedAt ?? now().toISOString(),
    });
  };
  if (collecting) return resumeTake();

  const stopBeforeDispatch = (reason: string, patch: Partial<TrendingRemakeRecord> = {}) => {
    const current = readSchedule(control);
    const canRunOnDemand = options.automatic && current && !isPaidAutomaticCut(current, run, readRuns(control), now());
    return persist({ ...patch, stage: canRunOnDemand ? "pending" : "stopped", reason });
  };

  if (!Number.isFinite(nightlyBudgetUsd) || nightlyBudgetUsd <= 0) {
    return persist({
      stage: "stopped",
      completedAt: now().toISOString(),
      reason: "Nightly budget cap must be greater than $0",
    });
  }

  if (!remake.characterArtifactId) {
    if (!config.character) {
      return persist({
        stage: "stopped",
        completedAt: now().toISOString(),
        reason: "No character reference configured on schedule.remake",
      });
    }
    const charCheck = await checkRemakeCharacter(books, config.character);
    if (!charCheck.ok) {
      return persist({
        stage: "stopped",
        completedAt: now().toISOString(),
        reason: `Character reference unavailable: ${charCheck.reason}`,
      });
    }
  }

  const downloadRunnerUp = options.downloadRunnerUp ?? defaultDownloadRunnerUp;
  const characterDescription = config.character?.description?.trim() || DEFAULT_REMAKE_CHARACTER_DESCRIPTION;

  if (!remake.plan || !remake.sourceArtifactId) {
    if (!getApiKey("FAL_API_KEY")) return persist({ stage: "stopped", completedAt: now().toISOString(), reason: "FAL_API_KEY is not set" });
    await persist({ stage: "selecting" });
    const candidates = buildCandidates(run, dayEngine);

    for (const candidate of candidates) {
      signal.throwIfAborted();
      if (remake.candidates.some((entry) => entry.videoId === candidate.video.videoId)) continue;

      const checkedCount = remake.candidates.filter((entry) =>
        entry.outcome === "selected" || entry.outcome === "rejected" || entry.outcome === "error").length;
      if (checkedCount >= MAX_REMAKE_CANDIDATES_CHECKED) break;

      const verdictSkip = verdictClearlyUnsuitable(candidate.video.authentic?.verdict);
      if (verdictSkip) {
        const entry: TrendingRemakeCandidateRecord = {
          videoId: candidate.video.videoId,
          rank: candidate.video.rank,
          handle: candidate.video.author.handle,
          source: candidate.source,
          outcome: "skipped-verdict",
          reason: verdictSkip,
          checkedAt: now().toISOString(),
        };
        await persist({ candidates: [...remake.candidates, entry] });
        continue;
      }

      let artifactId = candidate.artifactId;
      if (!artifactId) {
        const reused = await existingRunnerUpArtifact(dayEngine, candidate.video.videoId);
        if (reused) {
          artifactId = reused;
        } else {
          const created = await dayEngine.artifacts.create("video", `#${candidate.video.rank} ${candidate.video.author.handle}`);
          if (!created.ok) throw new Error(created.error.message);
          artifactId = created.value.artifactId;
          const metaWritten = await dayEngine.metadata.artifacts.write(artifactId, "original", {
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
              downstream: { transcribe: false, translateTo: [], analyze: false },
            },
          });
          if (!metaWritten.ok) throw new Error(metaWritten.error.message);
          try {
            await downloadRunnerUp({
              day: dayEngine,
              dayBookId,
              schedule,
              run,
              video: candidate.video,
              artifactId,
              signal,
            });
          } catch (downloadErr) {
            if (isAbortError(downloadErr, signal)) throw downloadErr;
            await dayEngine.artifacts.delete(artifactId, { deleteOwnedMedia: true });
            const entry: TrendingRemakeCandidateRecord = {
              videoId: candidate.video.videoId,
              rank: candidate.video.rank,
              handle: candidate.video.author.handle,
              source: candidate.source,
              outcome: "download-failed",
              reason: errorMessage(downloadErr),
              checkedAt: now().toISOString(),
            };
            await persist({ candidates: [...remake.candidates, entry] });
            continue;
          }
        }
      }

      const path = await videoFilePath(dayEngine, artifactId);
      if (!path) {
        const entry: TrendingRemakeCandidateRecord = {
          videoId: candidate.video.videoId,
          rank: candidate.video.rank,
          handle: candidate.video.author.handle,
          source: candidate.source,
          outcome: "download-failed",
          reason: "Downloaded video file missing from artifact",
          checkedAt: now().toISOString(),
        };
        await persist({ candidates: [...remake.candidates, entry] });
        continue;
      }

      let probeDuration = 0;
      try {
        const probe = await probeVideo(path, { signal });
        if (!probe.videoCodec || probe.width <= 0 || probe.height <= 0 || probe.duration <= 0) {
          throw new Error("Video has no playable stream");
        }
        probeDuration = probe.duration;
      } catch (probeErr) {
        if (isAbortError(probeErr, signal)) throw probeErr;
        const entry: TrendingRemakeCandidateRecord = {
          videoId: candidate.video.videoId,
          rank: candidate.video.rank,
          handle: candidate.video.author.handle,
          source: candidate.source,
          outcome: "rejected",
          reason: errorMessage(probeErr),
          checkedAt: now().toISOString(),
        };
        await persist({ candidates: [...remake.candidates, entry] });
        continue;
      }

      const frames = await sampleClipFrames(path, probeDuration, signal);
      if (frames.length === 0) {
        const entry: TrendingRemakeCandidateRecord = {
          videoId: candidate.video.videoId,
          rank: candidate.video.rank,
          handle: candidate.video.author.handle,
          source: candidate.source,
          outcome: "rejected",
          reason: "Could not sample frames from candidate video",
          checkedAt: now().toISOString(),
        };
        await persist({ candidates: [...remake.candidates, entry] });
        continue;
      }

      const promptBytes = understandingPromptBytes(characterDescription, candidate.video, probeDuration, frames);
      const quote = (options.estimateUnderstanding ?? estimateUnderstandingPass)(frames.length, promptBytes);
      if (!pricedEstimate(quote)) return persist({ stage: "stopped", completedAt: now().toISOString(), reason: "Candidate cost estimate is unavailable or has warnings" });
      const headroom = await quoteHeygen(options.estimateGeneration ?? estimateGeneration, HEYGEN_R2V_MAX_DURATION_SECONDS, "Remake a single adult person");
      if (!headroom.ok || !pricedEstimate(headroom.estimate)) return persist({ stage: "stopped", completedAt: now().toISOString(), reason: "15s HeyGen cost estimate is unavailable or has warnings" });
      const generationUsd = headroom.estimate.usd;
      const attempt: TrendingRemakeCandidateRecord = {
        videoId: candidate.video.videoId, rank: candidate.video.rank, handle: candidate.video.author.handle,
        source: candidate.source, outcome: "error", reason: "Candidate check interrupted", checkedAt: now().toISOString(),
      };
      await persist({ candidates: [...remake.candidates, attempt] });
      const otherCandidates = remake.candidates.filter((entry) => entry.videoId !== candidate.video.videoId);
      let stopReason: string | undefined;
      try {
        const outcome = await withProviderDispatch({ reserve: (usageId) => {
          try { spend.reserve("understanding", quote, usageId, artifactId, candidate.video.videoId, generationUsd); }
          catch (error) { stopReason = errorMessage(error); throw error; }
        } }, () => withQuotedEstimate(quote, () => analyzeRemakeCandidate({
          engine: dayEngine,
          bookId: dayBookId,
          artifactId,
          video: candidate.video,
          durationSeconds: probeDuration,
          frames,
          characterDescription,
          signal,
        })));
        if (outcome.usable) {
          const entry: TrendingRemakeCandidateRecord = {
            videoId: candidate.video.videoId,
            rank: candidate.video.rank,
            handle: candidate.video.author.handle,
            source: candidate.source,
            outcome: "selected",
            reason: outcome.reason,
            checkedAt: now().toISOString(),
            ...(outcome.plan.trimStartSeconds !== undefined && outcome.plan.trimEndSeconds !== undefined
              ? { trimWindow: { startSeconds: outcome.plan.trimStartSeconds, endSeconds: outcome.plan.trimEndSeconds } }
              : {}),
          };
          await persist({
            stage: "trimming",
            candidates: [...otherCandidates, entry],
            selectedVideoId: candidate.video.videoId,
            selectedRank: candidate.video.rank,
            selectedHandle: candidate.video.author.handle,
            selectedReason: outcome.reason,
            sourceArtifactId: artifactId,
            plan: outcome.plan,
          });
          break;
        }
        const entry: TrendingRemakeCandidateRecord = {
          videoId: candidate.video.videoId,
          rank: candidate.video.rank,
          handle: candidate.video.author.handle,
          source: candidate.source,
          outcome: "rejected",
          reason: outcome.reason,
          checkedAt: now().toISOString(),
        };
        await persist({ candidates: [...otherCandidates, entry] });
      } catch (analysisError) {
        if (isAbortError(analysisError, signal)) throw analysisError;
        if (stopReason) return stopBeforeDispatch(stopReason, { candidates: otherCandidates });
        const msg = errorMessage(analysisError);
        const entry: TrendingRemakeCandidateRecord = {
          videoId: candidate.video.videoId,
          rank: candidate.video.rank,
          handle: candidate.video.author.handle,
          source: candidate.source,
          outcome: "error",
          reason: msg,
          checkedAt: now().toISOString(),
        };
        if (analysisError instanceof TruncatedRemakeAnalysis) {
          spend.truncated(candidate.video.videoId);
          return persist({ stage: "stopped", completedAt: now().toISOString(), reason: msg, candidates: [...otherCandidates, entry] });
        }
        if (isPaymentOrAuthError(analysisError)) {
          return persist({
            stage: "stopped",
            completedAt: now().toISOString(),
            reason: `Provider returned 402/403 during clip selection: ${msg}`,
            candidates: [...otherCandidates, entry],
          });
        }
        await persist({ candidates: [...otherCandidates, entry] });
      }
    }

    if (!remake.plan || !remake.sourceArtifactId) {
      return persist({
        stage: "skipped",
        completedAt: now().toISOString(),
        reason: "No usable adult person-swap clip found among checked candidates",
      });
    }
  }

  const plan = remake.plan;
  const selectedVideo = [...run.videos, ...(run.runnersUp ?? [])].find((video) => video.videoId === remake.selectedVideoId)!;
  const notebookRead = dayEngine.notebooks.read(notebookId);
  if (!notebookRead.ok) throw new Error(notebookRead.error.message);
  const remakeRow = remakeBaseRow(notebookRead.value, schedule.scheduleId);

  if (!remake.sourceCellId) {
    const existingResearchCell = notebookRead.value.cells.find((cell) =>
      cell.type === "video" && cell.outputArtifactId === remake.sourceArtifactId);
    if (existingResearchCell) {
      await persist({ sourceCellId: existingResearchCell.id });
    } else {
      const sourceCell = await ensureCell(
        dayEngine,
        notebookId,
        "trending-remake-source",
        (notebook) => notebook.cells.find((candidate) =>
          candidate.inputs?.trendingRemakeScheduleId === schedule.scheduleId
          && candidate.inputs?.workflowRole === "trending-remake-source"),
        (notebook) => ({
          cell: dayEngine.notebooks.createCell({
            type: "video",
            label: `Remake source · #${selectedVideo.rank} ${selectedVideo.author.handle}`,
            slot: freeSlotOnRow(notebook, remakeRow, 0),
            outputArtifactId: remake.sourceArtifactId,
            inputs: {
              sourceOperation: "download_video",
              sourceUrl: selectedVideo.url,
              state: "completed",
              trendingRemakeScheduleId: schedule.scheduleId,
              workflowRole: "trending-remake-source",
            },
          }),
        }),
      );
      await persist({ sourceCellId: sourceCell.id });
    }
  }

  if (!remake.workingArtifactId || !remake.workingCellId) {
    if (plan.trimStartSeconds !== undefined && plan.trimEndSeconds !== undefined) {
      const trimmed = await ensureTrimmedClip({
        trimmedArtifactId: await outputId("trimArtifactId", `Remake trim · #${selectedVideo.rank} ${selectedVideo.author.handle}`),
        dayEngine,
        dayBookId,
        notebookId,
        scheduleId: schedule.scheduleId,
        sourceArtifactId: remake.sourceArtifactId,
        sourceCellId: remake.sourceCellId!,
        plan,
        remakeRow,
        signal,
      });
      await persist({ workingArtifactId: trimmed.artifactId, workingCellId: trimmed.cellId });
    } else {
      await persist({ workingArtifactId: remake.sourceArtifactId, workingCellId: remake.sourceCellId });
    }
  }

  if (!remake.characterArtifactId || !remake.characterCellId) {
    const copied = await ensureCharacterCopy({
      books,
      dayEngine,
      dayBookId,
      notebookId,
      scheduleId: schedule.scheduleId,
      character: config.character!,
      remakeRow,
    });
    await persist({ characterArtifactId: copied.artifactId, characterCellId: copied.cellId });
  }

  const heygenDuration = Math.max(
    HEYGEN_R2V_MIN_DURATION_SECONDS,
    Math.min(HEYGEN_R2V_MAX_DURATION_SECONDS, Math.round(plan.durationSeconds)),
  );
  const generationOptions = heygenOptions(heygenDuration);
  const refs = { video: [remake.workingArtifactId!], image: [remake.characterArtifactId!] };
  const resolvedPrompt = applyPromptDialect("natural", plan.prompt, refs);

  if (!remake.generatorCellId) {
    const generatorCell = await ensureCell(
      dayEngine,
      notebookId,
      "trending-remake-generator",
      (notebook) => notebook.cells.find((candidate) =>
        candidate.inputs?.trendingRemakeScheduleId === schedule.scheduleId
        && candidate.inputs?.workflowRole === "trending-remake-generator"),
      (notebook) => {
        const working = notebook.cells.find((candidate) => candidate.id === remake.workingCellId);
        const cell = dayEngine.notebooks.createCell({
          type: "generate_video",
          slot: freeSlotOnRow(notebook, remakeRow + 1, Math.min(working?.slot.column ?? 0, 6)),
          prompt: plan.prompt,
          provider: "fal",
          model: HEYGEN_R2V_MODEL,
          operation: "reference_to_video",
          tool: "generate_video",
          inputs: {
            generationMode: "r2v",
            generationSettings: generationOptions,
            resolvedPrompt,
            trendingRemakeScheduleId: schedule.scheduleId,
            workflowRole: "trending-remake-generator",
          },
        });
        return {
          cell,
          edges: [
            { source: remake.workingCellId!, target: cell.id, targetInput: "video" },
            { source: remake.characterCellId!, target: cell.id, targetInput: "image" },
          ],
        };
      },
    );
    await persist({ generatorCellId: generatorCell.id });
  }

  if (!getApiKey("FAL_API_KEY")) {
    return persist({
      stage: "stopped",
      completedAt: now().toISOString(),
      reason: "FAL_API_KEY is not set",
    });
  }
  const quoted = await quoteHeygen(options.estimateGeneration ?? estimateGeneration, heygenDuration, resolvedPrompt);
  if (!quoted.ok || !pricedEstimate(quoted.estimate)) {
    return persist({
      stage: "stopped",
      completedAt: now().toISOString(),
      reason: quoted.ok ? "HeyGen cost estimate is unavailable" : quoted.error,
    });
  }
  try { spend.check("generation", quoted.estimate); }
  catch (error) { return stopBeforeDispatch(errorMessage(error)); }
  const generationArtifactId = await outputId("generationArtifactId", `HeyGen remake · #${selectedVideo.rank} ${selectedVideo.author.handle}`);
  const outputArtifact = dayEngine.artifacts.get(generationArtifactId);
  if (!outputArtifact.ok) throw new Error(outputArtifact.error.message);
  const outputCell = await ensureCell(
    dayEngine,
    notebookId,
    "trending-remake-video",
    (notebook) => notebook.cells.find((candidate) =>
      candidate.inputs?.trendingRemakeScheduleId === schedule.scheduleId
      && candidate.inputs?.workflowRole === "trending-remake-video"),
    (notebook) => {
      const generator = notebook.cells.find((candidate) => candidate.id === remake.generatorCellId);
      const cell = dayEngine.notebooks.createCell({
        type: "video",
        label: `HeyGen remake · #${selectedVideo.rank} ${selectedVideo.author.handle}`,
        slot: generator
          ? freeSlotOnRow(notebook, generator.slot.row, generator.slot.column + 1)
          : freeSlotOnRow(notebook, remakeRow + 2, 0),
        prompt: plan.prompt,
        provider: "fal",
        model: HEYGEN_R2V_MODEL,
        tool: "generate_video",
        outputArtifactId: generationArtifactId,
        inputs: {
          producerCellId: remake.generatorCellId!,
          mediaRole: "generate-video-output",
          runOrdinal: 1,
          runInputs: {
            video1: {
              cellId: remake.workingCellId!,
              artifactId: remake.workingArtifactId!,
            },
            image1: {
              cellId: remake.characterCellId!,
              artifactId: remake.characterArtifactId!,
            },
          },
          resolvedPrompt,
          state: "generating",
          trendingRemakeScheduleId: schedule.scheduleId,
          workflowRole: "trending-remake-video",
        },
      });
      return {
        cell,
        edges: [{ source: remake.generatorCellId!, target: cell.id, targetInput: "media" }],
      };
    },
  );

  await persist({
    stage: "generating",
    generationArtifactId,
    generationCellId: outputCell.id,
    generationStartedAt: now().toISOString(),
  });

  const job: GenerateMediaJob = {
    type: "generate_media",
    model: HEYGEN_R2V_MODEL,
    notebookId,
    cellId: remake.generatorCellId,
    bookId: dayBookId,
    assetId: generationArtifactId,
    assetDir: outputArtifact.value.path,
    prompt: plan.prompt,
    refs,
    options: generationOptions,
    mode: "r2v",
    transcribe: false,
    skipDownstreamJobs: true,
    skipAssetTagging: true,
    noProviderRetry: true,
    trendingRemake: true,
    quotedEstimate: quoted.estimate,
  };
  const inline = createInlineJobContext(signal);
  let stopReason: string | undefined;
  try {
    const submitted = await withProviderDispatch({
      reserve: (usageId) => {
        try { spend.reserve("generation", quoted.estimate, usageId, generationArtifactId); }
        catch (error) { stopReason = errorMessage(error); throw error; }
      },
      accepted: spend.accepted,
    }, () => runGenerateMedia(dayEngine, job, inline.ctx));
    const taskId = typeof submitted.taskId === "string" ? submitted.taskId : undefined;
    if (taskId) {
      spend.accepted(taskId);
      await persist({
        generationAttempted: true,
        providerRequestId: taskId,
        providerEndpointId: HEYGEN_R2V_ENDPOINT,
      });
    }
  } catch (submitError) {
    if (isAbortError(submitError, signal)) throw submitError;
    if (stopReason) {
      const lease = inline.currentLease();
      if (lease?.kind === "owner") await dayEngine.jobs.artifactWork.fail(generationArtifactId, lease.ownerId, { message: stopReason });
      await updateCellState(dayEngine, notebookId, outputCell.id, "failed", stopReason);
      return stopBeforeDispatch(stopReason);
    }
    const reserved = spend.generation();
    const response = falResponseError(submitError);
    const refused = reserved && !reserved.requestId && response && response.status >= 400 && response.status < 500;
    if (reserved && !refused) {
      return persist({ generationAttempted: true, generationStartedAt: reserved.at, providerRequestId: reserved.requestId,
        ...collectionFailure(remake, now(), describeFalError(submitError), reserved.at, reserved.requestId) });
    }
    const lease = inline.currentLease();
    const msg = describeFalError(response ?? submitError);
    if (lease?.kind === "owner") {
      await dayEngine.jobs.artifactWork.fail(generationArtifactId, lease.ownerId, { message: msg });
    } else {
      await dayEngine.jobs.failures.write(generationArtifactId, { message: msg });
    }
    await updateCellState(dayEngine, notebookId, outputCell.id, "failed", msg);
    const stopped = refused || isPaymentOrAuthError(submitError);
    return persist({
      stage: stopped ? "stopped" : "failed",
      generationAttempted: Boolean(reserved),
      ...(reserved && { generationStartedAt: reserved.at }),
      completedAt: now().toISOString(),
      reason: refused ? `HeyGen submit returned HTTP ${response.status}: ${msg}` : `HeyGen generation failed: ${msg}`,
    });
  }
  return resumeTake();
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
      const run = readRuns(control).find((entry) => entry.date === date);
      const schedule = readSchedule(control);
      if (!run?.remake || !schedule) throw error;
      if (isRemakeTerminal(run.remake.stage)) return run.remake;
      const attempt = generationReceipt(control, schedule.scheduleId, date);
      const at = options.now?.() ?? new Date();
      const freeStepFailures = (run.remake.freeStepFailures ?? 0) + 1;
      const reason = describeFalError(error);
      const patch: Partial<TrendingRemakeRecord> = (attempt || run.remake.generationAttempted) && !isRemakeTakeCollected(run.remake)
        ? { generationAttempted: true, ...collectionFailure(run.remake, at, reason, attempt?.at, attempt?.requestId) }
        : { freeStepFailures, reason, ...(freeStepFailures >= 3 ? { stage: "failed", completedAt: at.toISOString() } : {}) };
      const record = { ...run.remake, updatedAt: at.toISOString(), ...patch };
      await updateRun(control, date, (current) => {
        if (!current) throw error;
        return { ...current, remake: record };
      });
      const day = await books.ensure(run.dayBookId);
      if (day.ok) await syncDayBookDownloads(day.value.engine, schedule, { ...run, remake: record });
      await appendDiagnostic(control, "trending-remake-failed", { error, scheduleId: schedule.scheduleId });
      return record;
    }
  });
  remakes.set(control, next.catch(() => {}));
  return next;
}
