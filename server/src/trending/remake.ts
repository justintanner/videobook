import { KieError } from "@apicity/kie";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOOK_AUTOMATION_PAUSED_KEY, findPrimaryMediaFile, type Engine, type NotebookCell, type NotebookDocument } from "videobook-engine";
import { getApiKey } from "../api-key.js";
import type { BookManager } from "../book-manager.js";
import { appendDiagnostic } from "../diagnostics.js";
import { AUDIO_OPTS, h264VisuallyLossless, probeVideo, runFfmpeg, type ProbeResult } from "../ffmpeg.js";
import { sourceCredit } from "../graphics/credit.js";
import { bookWatermarkProfile } from "../graphics/service.js";
import { describeFalError, falResponseError } from "../jobs/_fal-shared.js";
import { runGenerateMedia, type GenerateMediaJob } from "../jobs/generate-media.js";
import { deriveImageVariants } from "../jobs/process-image.js";
import { processVideoFiles } from "../jobs/process-video.js";
import { FLOW2API_DEFAULT_IMAGE_MODEL, FLOW2API_DEFAULT_VIDEO_MODEL, flow2apiBaseURL } from "../media/flow2api-config.js";
import { MAX_FLOW_VIDEOS_PER_NIGHT, usesFlow, planFlowRemake } from "./remake-flow.js";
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
import { resolveCriteria } from "./authenticity.js";
import { screenFlowCandidate } from "./remake-flow-screen.js";
import { syncDayBookDownloads } from "./day-book.js";
import { readRemakePool, readRuns, readSchedule, remadeVideoIds, updateRun } from "./ledger.js";
import { hasUnsettledDownloads } from "./scheduler.js";
import {
  generationReceipts,
  hasGenerationReceipt,
  hasPaidRemakeWorkReceipt,
  keyframeReceipt,
  pricedEstimate,
  remakeSpend,
  remakeSpendUsd,
  type RemakeAttempt,
} from "./remake-spend.js";
import {
  analyzeRemakeCandidate,
  estimateUnderstandingPass,
  sampleClipFrames,
  TruncatedRemakeAnalysis,
  understandingPromptBytes,
  verdictClearlyUnsuitable,
} from "./remake-analysis.js";
import {
  checkRemakeAspectRatio,
  checkRemakeSceneCutsForClip,
  detectRemakeSceneCuts,
  estimateTranscriptionPass,
  MissingRemakeApiKeyError,
  readCachedCandidateTranscript,
  transcribeRemakeCandidate,
  type CandidateTranscript,
} from "./remake-preflight.js";
import {
  checkRemakeCharacter,
  DEFAULT_REMAKE_CHARACTER_DESCRIPTION,
  HEYGEN_R2V_ENDPOINT,
  HEYGEN_R2V_MAX_DURATION_SECONDS,
  HEYGEN_R2V_MIN_DURATION_SECONDS,
  HEYGEN_R2V_MODEL,
  isPaidAutomaticCut,
  isRemakeTakeCollected,
  isRemakeTakeTerminal,
  isRemakeTerminal,
  MAX_REMAKE_CANDIDATES_CHECKED,
  NANO_BANANA_3_API_ID,
  NANO_BANANA_3_MODEL,
  NANO_BANANA_3_OPTIONS,
  remakeModelLabel,
  remakeModelSpec,
  requiredRemakeEnvKeys,
  resolveRemakeConfig,
  resolveRemakeModels,
  type RemakeModelSpec,
} from "./remake-config.js";
import {
  collectionFailure,
  collectionRecorded,
  generateFlowRemake,
  failPendingTake,
  FinalRemakeResult,
  pollAndCompleteKeyframe,
  pollAndCompleteTake,
  takeDeadline,
} from "./remake-collection.js";
import { lookupRemakeHistory } from "./remake-history.js";
import { ensureTakeArtifactSourceAudio, primaryVideoFilePath, readTakeAudioRecord } from "./remake-audio.js";
import { buildRemakeGraphicsDocument, renderRemakeGraphics } from "./remake-graphics.js";
import type {
  RankedVideo,
  TrendingRemakeAudioRecord,
  TrendingRemakeCandidateRecord,
  TrendingRemakeKeyframeRecord,
  TrendingRemakeModelId,
  TrendingRemakePlan,
  TrendingRemakeRecord,
  TrendingRemakeTakeRecord,
  TrendingRunRecord,
  TrendingSchedule,
} from "./types.js";

const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_POLL_TIMEOUT_MS = 20 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const KIE_SUBMIT_LEASE_MS = 15 * 60_000;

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
  finishModel?: TrendingRemakeModelId;
  estimateTranscription?: typeof estimateTranscriptionPass;
  estimateUnderstanding?: typeof estimateUnderstandingPass;
  estimateGeneration?: typeof estimateGeneration;
  now?: () => Date;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  downloadRunnerUp?: RunnerUpDownloader;
}

interface RemakeCandidate {
  video: RankedVideo;
  source: TrendingRemakeCandidateRecord["source"];
  artifactId?: string;
}

function buildKeyframeSwapPrompt(swapTarget: string, characterDescription: string): string {
  return `Edit @image1: replace ${swapTarget} with ${characterDescription} from @image2. Keep the exact same pose, position, scale, clothing-to-scene lighting, camera angle, background, other subjects, and every other detail of @image1 unchanged. Natural candid photograph, no text or graphics added.`;
}

function buildVideoRemakePrompt(
  spec: RemakeModelSpec,
  plan: TrendingRemakePlan,
  characterDescription: string,
): string {
  if (!spec.requiresKeyframeSwap) return plan.prompt;
  return `Edit @video1 using @image1 as the swapped first-frame reference: replace ${plan.swapTarget} throughout @video1 with ${characterDescription} from @image2, matching the character appearance and placement in @image1 while keeping the exact camera, background, lighting, other subjects, action, and timing of @video1. No talking, no speech, no lip movement, no on-screen graphics.`;
}

function keyframeSettings(flow: boolean) {
  return flow
    ? { provider: "flow2api", model: FLOW2API_DEFAULT_IMAGE_MODEL, options: { aspect_ratio: "9:16", image_size: "2K" } } as const
    : { provider: "kie", model: NANO_BANANA_3_MODEL, options: NANO_BANANA_3_OPTIONS } as const;
}

function quoteKeyframe(
  estimate: typeof estimateGeneration,
  prompt: string,
  settings = keyframeSettings(false),
) {
  return estimate(resolveModel(settings.model), {
    prompt,
    refUrls: {
      image: ["https://example.invalid/source-frame.png", "https://example.invalid/character.png"],
    },
    options: { ...settings.options },
  });
}

function quoteModel(
  estimate: typeof estimateGeneration,
  modelId: TrendingRemakeModelId,
  duration: number,
  prompt: string,
) {
  const spec = remakeModelSpec(modelId);
  return estimate(resolveModel(modelId), {
    prompt,
    refUrls: {
      video: ["https://example.invalid/source.mp4"],
      image: spec.requiresKeyframeSwap
        ? ["https://example.invalid/keyframe.png", "https://example.invalid/character.png"]
        : ["https://example.invalid/character.png"],
    },
    options: spec.options(duration),
    ...(spec.mode ? { mode: spec.mode } : {}),
  }, { durationSeconds: duration, inputDurationSeconds: duration });
}

async function quoteModelsHeadroom(
  estimate: typeof estimateGeneration,
  models: readonly TrendingRemakeModelId[],
): Promise<{ ok: true; totalUsd: number } | { ok: false; reason: string }> {
  let totalUsd = 0;
  if (models.some((modelId) => remakeModelSpec(modelId).requiresKeyframeSwap)) {
    const keyframeResult = await quoteKeyframe(estimate, "Replace a single adult person in reference image 1 with reference image 2");
    if (!keyframeResult.ok || !pricedEstimate(keyframeResult.estimate)) {
      return { ok: false, reason: "Nano Banana 3 cost estimate is unavailable or has warnings" };
    }
    totalUsd += keyframeResult.estimate.usd;
  }
  for (const modelId of models) {
    const spec = remakeModelSpec(modelId);
    const result = await quoteModel(estimate, modelId, spec.maxDurationSeconds, "Remake a single adult person");
    if (!result.ok || !pricedEstimate(result.estimate)) {
      return { ok: false, reason: `15s ${spec.label} cost estimate is unavailable or has warnings` };
    }
    totalUsd += result.estimate.usd;
  }
  return { ok: true, totalUsd };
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

function buildCandidates(
  run: TrendingRunRecord,
  dayEngine: Engine,
  remakePool: readonly RankedVideo[],
  remade: ReadonlySet<string>,
): RemakeCandidate[] {
  const candidates: RemakeCandidate[] = [];
  const seen = new Set<string>(remade);
  const delivered = [...run.videos].sort((a, b) => a.rank - b.rank);
  for (const video of delivered) {
    if (seen.has(video.videoId)) continue;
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
  const extraRanked = [...remakePool].sort((a, b) => a.rank - b.rank);
  for (const video of extraRanked) {
    if (seen.has(video.videoId)) continue;
    seen.add(video.videoId);
    candidates.push({ video, source: "ranked" });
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
  const sourcePath = await primaryVideoFilePath(dayEngine, sourceArtifactId);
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

async function ensureSourceFirstFrame(input: {
  dayEngine: Engine;
  dayBookId: string;
  notebookId: string;
  scheduleId: string;
  workingArtifactId: string;
  workingCellId: string;
  remakeRow: number;
  frameArtifactId: string;
  signal: AbortSignal;
}): Promise<{ artifactId: string; cellId: string }> {
  const { dayEngine, dayBookId, notebookId, scheduleId, workingArtifactId, workingCellId, remakeRow, frameArtifactId, signal } = input;
  const workingPath = await primaryVideoFilePath(dayEngine, workingArtifactId);
  if (!workingPath) throw new Error(`Working video bytes missing for ${workingArtifactId}`);

  const scratch = await mkdtemp(join(tmpdir(), "videobook-remake-firstframe-"));
  try {
    const framePath = join(scratch, "first-frame.png");
    await runFfmpeg([
      "-y",
      "-i", workingPath,
      "-frames:v", "1",
      framePath,
    ], { signal });
    const written = await dayEngine.files.writeFromPath(frameArtifactId, "original.png", framePath);
    if (!written.ok) throw new Error(written.error.message);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }

  await deriveImageVariants(dayEngine, {
    assetId: frameArtifactId,
    bookId: dayBookId,
    extension: ".png",
    provenance: {
      origin: "extract_frame",
      source_artifact_id: workingArtifactId,
      frame: "first",
      at_seconds: 0,
    },
    skipDownstreamJobs: true,
  });

  const cell = await ensureCell(
    dayEngine,
    notebookId,
    "trending-remake-source-frame",
    (notebook) => notebook.cells.find((candidate) =>
      candidate.inputs?.trendingRemakeScheduleId === scheduleId
      && candidate.inputs?.workflowRole === "trending-remake-source-frame"),
    (notebook) => {
      const createdCell = dayEngine.notebooks.createCell({
        type: "image",
        label: "Remake source first frame",
        slot: freeSlotOnRow(notebook, remakeRow, 3),
        outputArtifactId: frameArtifactId,
        inputs: {
          sourceCellId: workingCellId,
          sourceArtifactId: workingArtifactId,
          sourceOperation: "extract_frame",
          frameMode: "first",
          atSeconds: 0,
          state: "completed",
          trendingRemakeScheduleId: scheduleId,
          workflowRole: "trending-remake-source-frame",
        },
      });
      return {
        cell: createdCell,
        edges: [{ source: workingCellId, target: createdCell.id, targetInput: "segment" }],
      };
    },
  );
  return { artifactId: frameArtifactId, cellId: cell.id };
}

function initialKeyframe(
  remake: TrendingRemakeRecord,
  receipt: RemakeAttempt | undefined,
  flow = false,
): TrendingRemakeKeyframeRecord {
  if (remake.keyframe) {
    const current = { ...remake.keyframe };
    if (remake.nextPollAt !== undefined && current.stage === "waiting"
      && (!current.nextPollAt || Date.parse(remake.nextPollAt) < Date.parse(current.nextPollAt))) {
      current.nextPollAt = remake.nextPollAt;
    }
    if (receipt) {
      return {
        ...current,
        attempted: true,
        artifactId: current.artifactId ?? receipt.artifactId,
        providerRequestId: current.providerRequestId ?? receipt.requestId,
        startedAt: current.startedAt ?? receipt.at,
        ...(current.stage === "pending" ? { stage: "waiting" as const } : {}),
      };
    }
    return current;
  }
  const { model, provider } = keyframeSettings(receipt ? receipt.imageModel === FLOW2API_DEFAULT_IMAGE_MODEL : flow);
  if (receipt) {
    return {
      model,
      provider,
      stage: "waiting",
      attempted: true,
      artifactId: receipt.artifactId,
      ...(receipt.requestId ? { providerRequestId: receipt.requestId } : {}),
      providerEndpointId: NANO_BANANA_3_API_ID,
      startedAt: receipt.at,
    };
  }
  return {
    model,
    provider,
    stage: "pending",
    providerEndpointId: NANO_BANANA_3_API_ID,
  };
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
        if (lease?.kind === "owner") return lease.ownerId;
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

function takeGeneratorRole(model: TrendingRemakeModelId, singleLegacyHeygen: boolean): string {
  return singleLegacyHeygen && model === HEYGEN_R2V_MODEL
    ? "trending-remake-generator"
    : `trending-remake-generator:${model}`;
}

function takeVideoRole(model: TrendingRemakeModelId, singleLegacyHeygen: boolean): string {
  return singleLegacyHeygen && model === HEYGEN_R2V_MODEL
    ? "trending-remake-video"
    : `trending-remake-video:${model}`;
}

function initialTakes(
  remake: TrendingRemakeRecord,
  configuredModels: readonly TrendingRemakeModelId[],
  receipts: readonly RemakeAttempt[] = [],
): TrendingRemakeTakeRecord[] {
  let takes: TrendingRemakeTakeRecord[];
  if (remake.takes && remake.takes.length > 0) {
    takes = remake.takes.map((take) => ({ ...take }));
    if (takes.length === 1) {
      const only = takes[0]!;
      if (remake.nextPollAt !== undefined && (!only.nextPollAt || Date.parse(remake.nextPollAt) < Date.parse(only.nextPollAt))) {
        only.nextPollAt = remake.nextPollAt;
      }
      if (remake.generationStartedAt !== undefined && (!only.startedAt || Date.parse(remake.generationStartedAt) < Date.parse(only.startedAt))) {
        only.startedAt = remake.generationStartedAt;
      }
    }
  } else if (remake.generationAttempted || remake.generationArtifactId || remake.providerRequestId) {
    const stage: TrendingRemakeTakeRecord["stage"] = isRemakeTakeCollected(remake)
      ? "completed"
      : remake.stage === "waiting"
        ? "waiting"
        : remake.stage === "failed"
          ? "failed"
          : remake.stage === "stopped"
            ? "stopped"
            : "generating";
    takes = [{
      model: HEYGEN_R2V_MODEL,
      provider: "fal",
      stage,
      ...(remake.generatorCellId ? { generatorCellId: remake.generatorCellId } : {}),
      ...(remake.generationArtifactId ? { artifactId: remake.generationArtifactId } : {}),
      ...(remake.generationCellId ? { cellId: remake.generationCellId } : {}),
      ...(remake.providerRequestId ? { providerRequestId: remake.providerRequestId } : {}),
      providerEndpointId: remake.providerEndpointId ?? HEYGEN_R2V_ENDPOINT,
      ...(remake.generationStartedAt ? { startedAt: remake.generationStartedAt } : {}),
      ...(remake.completedAt && isRemakeTakeTerminal(stage) ? { completedAt: remake.completedAt } : {}),
      ...(remake.pollAttempts !== undefined ? { pollAttempts: remake.pollAttempts } : {}),
      ...(remake.nextPollAt ? { nextPollAt: remake.nextPollAt } : {}),
      ...(remake.generationAttempted ? { attempted: true } : {}),
      ...(remake.reason && stage !== "completed" ? { reason: remake.reason } : {}),
      ...(remake.audio ? { audio: remake.audio } : {}),
    }];
  } else {
    const models = configuredModels.includes(FLOW2API_DEFAULT_VIDEO_MODEL)
      ? Array.from({ length: MAX_FLOW_VIDEOS_PER_NIGHT }, (): TrendingRemakeModelId => FLOW2API_DEFAULT_VIDEO_MODEL)
      : configuredModels;
    takes = models.map((model, index) => ({
      ...(model === FLOW2API_DEFAULT_VIDEO_MODEL ? { ordinal: index + 1 } : {}),
      model,
      provider: remakeModelSpec(model).provider,
      stage: "pending",
    }));
  }
  for (const receipt of receipts) {
    const model = receipt.model ?? HEYGEN_R2V_MODEL;
    const index = takes.findIndex((entry) => entry.model === model && entry.ordinal === receipt.ordinal);
    if (index === -1) {
      takes.push({
        model,
        ordinal: receipt.ordinal,
        provider: remakeModelSpec(model).provider,
        stage: "waiting",
        attempted: true,
        artifactId: receipt.artifactId,
        ...(receipt.requestId ? { providerRequestId: receipt.requestId } : {}),
        startedAt: receipt.at,
      });
    } else if (takes[index]!.stage === "pending") {
      takes[index] = {
        ...takes[index]!,
        stage: "waiting",
        attempted: true,
        artifactId: takes[index]!.artifactId ?? receipt.artifactId,
        providerRequestId: takes[index]!.providerRequestId ?? receipt.requestId,
        startedAt: takes[index]!.startedAt ?? receipt.at,
      };
    }
  }
  return takes;
}

function mirrorSingleTakeFields(takes: readonly TrendingRemakeTakeRecord[]): Partial<TrendingRemakeRecord> {
  const attempted = takes.some((take) => take.attempted);
  const startedAt = takes.map((take) => take.startedAt).filter((v): v is string => Boolean(v)).sort()[0];
  const waitingPolls = takes
    .filter((take) => take.stage === "waiting" && take.nextPollAt)
    .map((take) => take.nextPollAt!)
    .sort();
  if (takes.length === 1) {
    const only = takes[0]!;
    return {
      takes: [...takes],
      generationAttempted: attempted,
      generatorCellId: only.generatorCellId,
      generationArtifactId: only.artifactId,
      generationCellId: only.cellId,
      providerRequestId: only.providerRequestId,
      providerEndpointId: only.providerEndpointId,
      generationStartedAt: only.startedAt ?? startedAt,
      pollAttempts: only.pollAttempts,
      nextPollAt: waitingPolls[0],
      ...(only.audio ? { audio: only.audio } : {}),
    };
  }
  return {
    takes: [...takes],
    generationAttempted: attempted,
    ...(startedAt ? { generationStartedAt: startedAt } : {}),
    nextPollAt: waitingPolls[0],
  };
}

function summarizeComparisonTakes(takes: readonly TrendingRemakeTakeRecord[]): string {
  const completed = takes.filter((take) => take.stage === "completed");
  const details = takes.map((take) => `${remakeModelLabel(take.model)}: ${take.stage}`).join(", ");
  if (completed.length > 0) {
    return `Comparison complete (${completed.length}/${takes.length} ready: ${details}); pick a winner to render graphics and draft Post`;
  }
  return `All remake models failed or stopped (${details})`;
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

  const configuredModels = resolveRemakeModels(config);
  const flow = usesFlow(config);
  const finishingWinner = options.finishModel !== undefined;
  const hasTakeWork = hasGenerationReceipt(control, schedule.scheduleId, date)
    || Boolean(run.remake?.generationAttempted)
    || Boolean(run.remake?.takes?.some((take) => take.attempted));
  const hasKeyframeWork = keyframeReceipt(control, schedule.scheduleId, date) !== undefined
    || Boolean(run.remake?.keyframe?.attempted);
  const collecting = hasTakeWork || hasKeyframeWork;

  const automationEnabled = (day?: Engine) => {
    const current = readSchedule(control);
    return current?.enabled && current.remake?.enabled && control.settings.get(BOOK_AUTOMATION_PAUSED_KEY) !== true
      && day?.settings.get(BOOK_AUTOMATION_PAUSED_KEY) !== true;
  };
  if (!collecting && !finishingWinner && !automationEnabled()) return undefined;
  if (!collecting && !finishingWinner && hasUnsettledDownloads(schedule, run, now())) return undefined;
  if (!collecting && !finishingWinner && options.automatic && !isPaidAutomaticCut(schedule, run, runs, now())) return run.remake;

  const save = async (record: TrendingRemakeRecord) => {
    await updateRun(control, date, (current) => {
      if (!current) throw new Error("Research date removed during remake");
      return { ...current, remake: record };
    });
  };

  if (run.remake && isRemakeTerminal(run.remake.stage)) {
    const canFinishComparison = finishingWinner && run.remake.stage === "completed" && !run.remake.postCellId;
    if (!canFinishComparison) return run.remake;
  }

  if (!finishingWinner && run.remake?.nextPollAt && Date.parse(run.remake.nextPollAt) > now().getTime()) {
    return run.remake;
  }

  const selectedDay = await books.ensure(run.dayBookId);
  if (!selectedDay.ok) {
    if (collecting || finishingWinner) throw new Error(`Day book unavailable: ${selectedDay.error.message}`);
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

  const outputId = async (
    field: "trimArtifactId" | "graphicsArtifactId" | "sourceFrameArtifactId",
    label: string,
    kind: "video" | "image" = "video",
  ) => {
    if (remake[field]) return remake[field];
    const created = await dayEngine.artifacts.create({ kind, label });
    if (!created.ok) throw new Error(created.error.message);
    await persist({ [field]: created.value.artifactId });
    return created.value.artifactId;
  };

  if (!notebookId) {
    const reason = `Day book ${dayBookId} has no notebook`;
    if (collecting || finishingWinner) throw new Error(reason);
    return persist({ stage: "failed", reason, completedAt: now().toISOString() });
  }

  const finishSelectedTake = async (winnerModel: TrendingRemakeModelId, artifactId: string, cellId?: string): Promise<TrendingRemakeRecord> => {
    if (!automationEnabled(dayEngine)) {
      const reason = "Take collected. Finishing waits until automation is enabled and unpaused";
      return remake.reason === reason ? remake : persist({ reason });
    }
    if (!remake.plan) throw new Error("Missing remake plan for finishing");
    const matchingTake = remake.takes?.find((take) => take.model === winnerModel && take.artifactId === artifactId);
    let audio = matchingTake?.audio ?? await readTakeAudioRecord(dayEngine, artifactId);
    if (!audio) {
      if (!remake.workingArtifactId) {
        throw new Error("Missing remake source window artifact for audio replacement");
      }
      audio = await ensureTakeArtifactSourceAudio({
        dayEngine,
        dayBookId,
        artifactId,
        workingArtifactId: remake.workingArtifactId,
        signal,
      });
    }
    const updatedTakes = remake.takes?.map((take) => (
      take.model === winnerModel && take.artifactId === artifactId && !take.audio
        ? { ...take, audio }
        : take
    ));
    const takesChanged = Boolean(updatedTakes?.some((take, index) => take !== remake.takes?.[index]));
    if (
      remake.selectedTakeModel !== winnerModel
      || remake.generationArtifactId !== artifactId
      || remake.audio?.sourceArtifactId !== audio.sourceArtifactId
      || remake.audio?.replacedAt !== audio.replacedAt
      || takesChanged
    ) {
      await persist({
        selectedTakeModel: winnerModel,
        generationArtifactId: artifactId,
        ...(cellId ? { generationCellId: cellId } : {}),
        audio,
        ...(takesChanged && updatedTakes ? { takes: updatedTakes } : {}),
      });
    }
    const labelPrefix = `${remakeModelLabel(winnerModel)} remake — ${remake.selectedHandle} — Graphics`;
    if (!remake.finishedArtifactId || !remake.finishedCellId) {
      await persist({ stage: "rendering", reason: undefined, graphicsRequestId: remake.graphicsRequestId ?? randomUUID() });
      const credit = await sourceCredit(dayEngine, artifactId);
      const ownHandle = await resolveOwnHandle(control, dayEngine, config.ownHandle);
      const sourceHandle = credit?.handle ?? null;
      const creditLine = ownHandle && sourceHandle
        ? `${ownHandle} + ${sourceHandle}`
        : (sourceHandle ?? ownHandle);
      const document = buildRemakeGraphicsDocument({
        plan: remake.plan,
        creditLine,
        ownHandle,
      });
      const rendered = await renderRemakeGraphics({
        engine: dayEngine,
        bookId: dayBookId,
        notebookId,
        scheduleId: schedule.scheduleId,
        sourceArtifactId: artifactId,
        label: labelPrefix,
        document,
        outputArtifactId: await outputId("graphicsArtifactId", labelPrefix),
        requestId: remake.graphicsRequestId!,
        audio,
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
        caption: remake.plan.captionTh,
      });
      return persist({
        stage: "completed",
        completedAt: now().toISOString(),
        reason: undefined,
        postCellId: post.id,
        postAddress: post.address,
      });
    }

    return persist({
      stage: "completed",
      completedAt: remake.completedAt ?? now().toISOString(),
    });
  };

  if (finishingWinner) {
    const takes = initialTakes(remake, configuredModels, spend.generations());
    const chosen = takes.find((take) => take.model === options.finishModel && take.stage === "completed")
      ?? takes.find((take) => take.model === options.finishModel);
    if (!chosen) {
      throw new Error(`No ${remakeModelLabel(options.finishModel!)} take exists for ${date}`);
    }
    if (chosen.stage !== "completed" || !chosen.artifactId) {
      throw new Error(`${remakeModelLabel(options.finishModel!)} take for ${date} is not completed (stage: ${chosen.stage})`);
    }
    return finishSelectedTake(chosen.model, chosen.artifactId, chosen.cellId);
  }

  const characterDescription = config.character?.description?.trim() || DEFAULT_REMAKE_CHARACTER_DESCRIPTION;

  const collectKeyframe = async (keyframe: TrendingRemakeKeyframeRecord): Promise<TrendingRemakeKeyframeRecord> => {
    if (isRemakeTakeTerminal(keyframe.stage) || keyframe.stage === "pending") return keyframe;
    if (keyframe.stage === "waiting" && keyframe.nextPollAt && Date.parse(keyframe.nextPollAt) > now().getTime()) {
      return keyframe;
    }
    const attempt = spend.keyframe();
    const artifactId = attempt?.artifactId ?? keyframe.artifactId;
    if (!artifactId) {
      return {
        ...keyframe,
        stage: "failed",
        completedAt: now().toISOString(),
        reason: "Missing generation artifact for Nano Banana 3",
      };
    }
    if (keyframe.provider === "flow2api") {
      const id = attempt?.requestId ?? keyframe.providerRequestId;
      const saved = id && await collectionRecorded(dayEngine, artifactId, id);
      const reason = saved ? undefined : "Flow2API did not finish saving the Nano Banana 3 keyframe";
      if (keyframe.cellId) await updateCellState(dayEngine, notebookId, keyframe.cellId, saved ? "completed" : "failed", reason);
      return { ...keyframe, stage: saved ? "completed" : "failed", attempted: Boolean(attempt), providerRequestId: id, completedAt: now().toISOString(), reason };
    }
    const previousUsage = attempt && dayEngine.usage.read(attempt.usageId);
    const pending = dayEngine.jobs.pending.read(artifactId);
    if (!pending.ok) throw new Error(pending.error.message);
    const id = attempt?.requestId ?? keyframe.providerRequestId ?? pending.value?.taskId ?? previousUsage?.externalId;
    if (id) spend.keyframeAccepted(id);
    const deadline = takeDeadline(keyframe, attempt?.at, id ?? undefined);
    if (now().getTime() >= deadline && !(id && await collectionRecorded(dayEngine, artifactId, id))) {
      const expired = collectionFailure(keyframe, now(), keyframe.reason ?? "Keyframe was not collected", attempt?.at, id ?? undefined, "Nano Banana 3");
      await failPendingTake(dayEngine, artifactId, id ?? undefined, expired.reason!);
      if (keyframe.cellId) await updateCellState(dayEngine, notebookId, keyframe.cellId, "failed", expired.reason);
      return { ...keyframe, ...expired };
    }
    if (!id) {
      const uncertainMsg = "Nano Banana 3 submit outcome uncertain (no task ID returned); not retried";
      await failPendingTake(dayEngine, artifactId, undefined, uncertainMsg);
      if (keyframe.cellId) await updateCellState(dayEngine, notebookId, keyframe.cellId, "failed", uncertainMsg);
      return { ...keyframe, stage: "failed", completedAt: now().toISOString(), nextPollAt: undefined, reason: uncertainMsg };
    }

    spend.keyframeAccepted(id);
    let updated: TrendingRemakeKeyframeRecord = {
      ...keyframe,
      attempted: true,
      artifactId,
      providerRequestId: id,
      providerEndpointId: NANO_BANANA_3_API_ID,
      startedAt: attempt?.at ?? keyframe.startedAt,
    };

    const sourceFrameArtifactId = keyframe.sourceFrameArtifactId ?? remake.sourceFrameArtifactId;
    if (!remake.plan || !remake.workingArtifactId || !remake.characterArtifactId || !sourceFrameArtifactId) {
      throw new Error("Missing inputs for paid Nano Banana 3 keyframe collection");
    }

    if (attempt && !previousUsage?.externalId) {
      const linked = dayEngine.usage.record({
        ...(previousUsage ?? {
          id: attempt.usageId,
          provider: "kie",
          model: NANO_BANANA_3_MODEL,
          activity: "images",
          artifactId: attempt.artifactId,
          estimateUsd: attempt.estimateUsd,
          basis: "estimated",
        }),
        externalId: id,
        status: "pending",
      });
      if (!linked.ok) throw new Error(linked.error.message);
    }

    const rawPrompt = buildKeyframeSwapPrompt(remake.plan.swapTarget, characterDescription);
    const resolvedPrompt = applyPromptDialect("natural_numbered", rawPrompt, {
      image: [sourceFrameArtifactId, remake.characterArtifactId],
    });
    try {
      await pollAndCompleteKeyframe({
        dayEngine,
        dayBookId,
        artifactId,
        taskId: id,
        workingArtifactId: remake.workingArtifactId,
        sourceFrameArtifactId,
        characterArtifactId: remake.characterArtifactId,
        prompt: resolvedPrompt,
        signal,
        pollIntervalMs: options.pollIntervalMs ?? providerEndpoints().pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
        pollTimeoutMs: keyframe.stage === "waiting"
          ? 0
          : Math.min(deadline - now().getTime(), options.pollTimeoutMs ?? providerEndpoints().timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS),
      });
    } catch (error) {
      if (isAbortError(error, signal)) throw error;
      if (error instanceof FinalRemakeResult) {
        await failPendingTake(dayEngine, artifactId, id, error.message);
        if (keyframe.cellId) await updateCellState(dayEngine, notebookId, keyframe.cellId, "failed", error.message);
        return {
          ...updated,
          stage: "failed",
          completedAt: now().toISOString(),
          nextPollAt: undefined,
          reason: error.message,
        };
      }
      const message = describeFalError(error);
      const failure = collectionFailure(updated, now(), message, attempt?.at, id, "Nano Banana 3");
      if (failure.stage === "failed") {
        await failPendingTake(dayEngine, artifactId, id, failure.reason!);
        if (keyframe.cellId) await updateCellState(dayEngine, notebookId, keyframe.cellId, "failed", failure.reason);
      }
      return { ...updated, ...failure };
    }

    if (keyframe.cellId) {
      await updateCellState(dayEngine, notebookId, keyframe.cellId, "completed");
    }
    const row = attempt && dayEngine.usage.read(attempt.usageId);
    if (attempt && row && row.status !== "completed") {
      const settled = dayEngine.usage.record({ ...row, externalId: id, status: "completed", costUsd: row.costUsd ?? attempt.estimateUsd });
      if (!settled.ok) throw new Error(settled.error.message);
    }
    updated = {
      ...updated,
      stage: "completed",
      completedAt: now().toISOString(),
      reason: undefined,
      nextPollAt: undefined,
      pollAttempts: undefined,
    };
    return updated;
  };

  const collectTake = async (take: TrendingRemakeTakeRecord): Promise<TrendingRemakeTakeRecord> => {
    if (isRemakeTakeTerminal(take.stage) || take.stage === "pending") return take;
    if (take.stage === "waiting" && take.nextPollAt && Date.parse(take.nextPollAt) > now().getTime()) {
      return take;
    }
    const spec = remakeModelSpec(take.model);
    const attempt = spend.generation(take.model, take.ordinal);
    const artifactId = attempt?.artifactId ?? take.artifactId;
    if (!artifactId) {
      return { ...take, stage: "failed", completedAt: now().toISOString(), reason: `Missing generation artifact for ${spec.label}` };
    }
    const previousUsage = attempt && dayEngine.usage.read(attempt.usageId);
    const pending = dayEngine.jobs.pending.read(artifactId);
    if (!pending.ok) throw new Error(pending.error.message);
    let id = attempt?.requestId ?? take.providerRequestId ?? pending.value?.taskId ?? previousUsage?.externalId;
    if (id) spend.accepted(id, take.model, take.ordinal);
    const deadline = takeDeadline(take, attempt?.at, id ?? undefined);
    if (now().getTime() >= deadline && !(id && await collectionRecorded(dayEngine, artifactId, id))) {
      const expired = collectionFailure(take, now(), take.reason ?? "Take was not collected", attempt?.at, id ?? undefined, spec.label);
      await failPendingTake(dayEngine, artifactId, id ?? undefined, expired.reason!);
      if (take.cellId) await updateCellState(dayEngine, notebookId, take.cellId, "failed", expired.reason);
      return { ...take, ...expired };
    }
    if (!id && attempt && spec.supportsHistoryLookup) {
      try {
        const timeout = AbortSignal.timeout(Math.max(1, deadline - now().getTime()));
        const lookup = await lookupRemakeHistory(dayEngine, artifactId, attempt.at, undefined, AbortSignal.any([signal, timeout]));
        if (lookup.error) throw new Error(lookup.error);
        if (lookup.matchCount !== null && lookup.matchCount > 1) {
          throw new Error(`Ambiguous ${spec.label} request history: multiple requests match the reserved payload`);
        }
        id = lookup.requestId ?? undefined;
      } catch (lookupError) {
        if (isAbortError(lookupError, signal)) throw lookupError;
        return {
          ...take,
          attempted: true,
          ...collectionFailure(take, now(), describeFalError(lookupError), attempt.at, undefined, spec.label),
        };
      }
    }
    if (!id) {
      const waitReason = spec.supportsHistoryLookup
        ? "Waiting for acknowledgement of the submitted take"
        : `${spec.label} submit outcome uncertain (no task ID returned); not retried`;
      if (!spec.supportsHistoryLookup) {
        await failPendingTake(dayEngine, artifactId, undefined, waitReason);
        if (take.cellId) await updateCellState(dayEngine, notebookId, take.cellId, "failed", waitReason);
        return { ...take, stage: "failed", completedAt: now().toISOString(), nextPollAt: undefined, reason: waitReason };
      }
      return {
        ...take,
        attempted: true,
        ...collectionFailure(take, now(), waitReason, attempt?.at, undefined, spec.label),
      };
    }

    spend.accepted(id, take.model, take.ordinal);
    let updated: TrendingRemakeTakeRecord = {
      ...take,
      attempted: true,
      artifactId,
      providerRequestId: id,
      providerEndpointId: spec.apiId,
      startedAt: attempt?.at ?? take.startedAt,
    };

    if (!remake.plan || !remake.workingArtifactId || !remake.characterArtifactId) {
      throw new Error("Missing inputs for paid take collection");
    }

    if (spec.provider !== "flow2api" && attempt && !previousUsage?.externalId) {
      const linked = dayEngine.usage.record({
        ...(previousUsage ?? {
          id: attempt.usageId,
          provider: spec.provider,
          model: spec.id,
          activity: "video",
          artifactId: attempt.artifactId,
          estimateUsd: attempt.estimateUsd,
          basis: "estimated",
        }),
        externalId: id,
        status: "pending",
      });
      if (!linked.ok) throw new Error(linked.error.message);
    }

    const keyframeArtifactId = spec.requiresKeyframeSwap
      ? (remake.keyframe?.artifactId ?? spend.keyframe()?.artifactId)
      : undefined;
    const takeRefs = spec.requiresKeyframeSwap && keyframeArtifactId
      ? { video: [remake.workingArtifactId], image: [keyframeArtifactId, remake.characterArtifactId] }
      : { video: [remake.workingArtifactId], image: [remake.characterArtifactId] };
    const takePrompt = buildVideoRemakePrompt(spec, remake.plan, characterDescription);
    const resolved = applyPromptDialect(spec.dialect, takePrompt, takeRefs);
    let audio: TrendingRemakeAudioRecord;
    try {
      audio = await pollAndCompleteTake({
        dayEngine,
        dayBookId,
        model: take.model,
        artifactId,
        taskId: id,
        workingArtifactId: remake.workingArtifactId,
        characterArtifactId: remake.characterArtifactId,
        sourceImageIds: takeRefs.image,
        prompt: resolved,
        signal,
        pollIntervalMs: options.pollIntervalMs ?? providerEndpoints().pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
        pollTimeoutMs: take.stage === "waiting"
          ? 0
          : Math.min(deadline - now().getTime(), options.pollTimeoutMs ?? providerEndpoints().timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS),
      });
    } catch (error) {
      if (isAbortError(error, signal)) throw error;
      if (error instanceof FinalRemakeResult) {
        await failPendingTake(dayEngine, artifactId, id, error.message);
        if (take.cellId) await updateCellState(dayEngine, notebookId, take.cellId, "failed", error.message);
        return {
          ...updated,
          stage: "failed",
          completedAt: now().toISOString(),
          nextPollAt: undefined,
          reason: error.message,
        };
      }
      const message = describeFalError(error);
      const failure = collectionFailure(updated, now(), message, attempt?.at, id, spec.label);
      if (failure.stage === "failed") {
        await failPendingTake(dayEngine, artifactId, id, failure.reason!);
        if (take.cellId) await updateCellState(dayEngine, notebookId, take.cellId, "failed", failure.reason);
      }
      return { ...updated, ...failure };
    }

    if (take.cellId) {
      await updateCellState(dayEngine, notebookId, take.cellId, "completed");
    }
    const row = attempt && dayEngine.usage.read(attempt.usageId);
    if (attempt && row && row.status !== "completed") {
      const settled = dayEngine.usage.record({ ...row, externalId: id, status: "completed", costUsd: row.costUsd ?? attempt.estimateUsd });
      if (!settled.ok) throw new Error(settled.error.message);
    }
    updated = {
      ...updated,
      stage: "completed",
      completedAt: now().toISOString(),
      audio,
      reason: undefined,
      nextPollAt: undefined,
      pollAttempts: undefined,
    };
    return updated;
  };

  const settleAndFinalizeTakes = async (takes: TrendingRemakeTakeRecord[]): Promise<TrendingRemakeRecord> => {
    const working = takes.map((take) => ({ ...take }));
    const activeIndexes = working
      .map((take, index) => ({ take, index }))
      .filter(({ take }) => take.stage === "generating" || take.stage === "waiting");

    if (activeIndexes.length > 0) {
      const collected = await Promise.all(activeIndexes.map(async ({ take, index }) => ({
        index,
        result: await collectTake(take),
      })));
      for (const { index, result } of collected) {
        working[index] = result;
      }
    }

    const mirrored = mirrorSingleTakeFields(working);
    const hasPending = working.some((take) => take.stage === "pending");
    const hasWaiting = working.some((take) => take.stage === "generating" || take.stage === "waiting");

    if (hasWaiting) {
      const reasons = working
        .filter((take) => (take.stage === "waiting" || take.stage === "failed" || take.stage === "stopped") && take.reason)
        .map((take) => working.length === 1 ? take.reason! : `${remakeModelLabel(take.model)}: ${take.reason}`);
      return persist({
        ...mirrored,
        stage: "waiting",
        reason: reasons.join("; ") || undefined,
      });
    }

    if (hasPending) {
      const reason = "Take collected. Remaining takes wait until automation is enabled and unpaused";
      return persist({
        ...mirrored,
        stage: "pending",
        reason,
      });
    }

    if (working.length === 1 || working.every((take) => take.provider === "flow2api")) {
      const winner = working.find((take) => take.stage === "completed") ?? working[0]!;
      if (winner.stage === "completed" && winner.artifactId) {
        await persist({
          ...mirrored,
          stage: "rendering",
          reason: undefined,
          nextPollAt: undefined,
          pollAttempts: undefined,
        });
        return finishSelectedTake(winner.model, winner.artifactId, winner.cellId);
      }
      return persist({
        ...mirrored,
        stage: winner.stage === "stopped" ? "stopped" : "failed",
        completedAt: winner.completedAt ?? now().toISOString(),
        nextPollAt: undefined,
        reason: winner.reason,
      });
    }

    const completed = working.filter((take) => take.stage === "completed");
    if (completed.length > 0) {
      return persist({
        ...mirrored,
        stage: "completed",
        completedAt: now().toISOString(),
        nextPollAt: undefined,
        reason: summarizeComparisonTakes(working),
      });
    }
    const allStopped = working.every((take) => take.stage === "stopped");
    const failureReasons = working
      .map((take) => `${remakeModelLabel(take.model)}: ${take.reason ?? take.stage}`)
      .join("; ");
    return persist({
      ...mirrored,
      stage: allStopped ? "stopped" : "failed",
      completedAt: now().toISOString(),
      nextPollAt: undefined,
      reason: failureReasons,
    });
  };

  const stopBeforeDispatch = (reason: string, patch: Partial<TrendingRemakeRecord> = {}) => {
    const current = readSchedule(control);
    const canRunOnDemand = options.automatic && current && !isPaidAutomaticCut(current, run, readRuns(control), now());
    return persist({ ...patch, stage: canRunOnDemand ? "pending" : "stopped", reason });
  };

  if (hasTakeWork) {
    const existingTakes = initialTakes(remake, configuredModels, spend.generations());
    const needsSubmit = existingTakes.some((take) => take.stage === "pending");
    if (!needsSubmit || !automationEnabled(dayEngine)) {
      return settleAndFinalizeTakes(existingTakes);
    }
  } else if (hasKeyframeWork) {
    const currentKeyframe = initialKeyframe(remake, spend.keyframe(), flow);
    if (currentKeyframe.stage === "generating" || currentKeyframe.stage === "waiting") {
      const settledKeyframe = await collectKeyframe(currentKeyframe);
      if (settledKeyframe.stage === "waiting") {
        return persist({
          keyframe: settledKeyframe,
          stage: "waiting",
          nextPollAt: settledKeyframe.nextPollAt,
          reason: settledKeyframe.reason,
        });
      }
      if (settledKeyframe.stage !== "completed") {
        return persist({
          keyframe: settledKeyframe,
          stage: settledKeyframe.stage === "stopped" ? "stopped" : "failed",
          completedAt: settledKeyframe.completedAt ?? now().toISOString(),
          nextPollAt: undefined,
          reason: settledKeyframe.reason,
        });
      }
      await persist({ keyframe: settledKeyframe, nextPollAt: undefined, reason: undefined });
    } else if (currentKeyframe.stage !== "completed") {
      return persist({
        keyframe: currentKeyframe,
        stage: currentKeyframe.stage === "stopped" ? "stopped" : "failed",
        completedAt: currentKeyframe.completedAt ?? now().toISOString(),
        nextPollAt: undefined,
        reason: currentKeyframe.reason,
      });
    }
    if (!automationEnabled(dayEngine)) {
      const reason = "Keyframe collected. Video generation waits until automation is enabled and unpaused";
      return remake.stage === "pending" && remake.reason === reason
        ? remake
        : persist({ stage: "pending", nextPollAt: undefined, reason });
    }
    if (options.automatic && !isPaidAutomaticCut(schedule, run, runs, now())) {
      const reason = "Keyframe collected. Older cuts require an on-demand remake for video generation";
      return remake.stage === "pending" && remake.reason === reason
        ? remake
        : persist({ stage: "pending", nextPollAt: undefined, reason });
    }
  }

  if (flow && (!flow2apiBaseURL() || !getApiKey("FLOW2API_API_KEY"))) {
    return persist({ stage: "stopped", completedAt: now().toISOString(), reason: "FLOW2API_BASE_URL and FLOW2API_API_KEY are required" });
  }
  if (!flow && !collecting && (!Number.isFinite(nightlyBudgetUsd) || nightlyBudgetUsd <= 0)) {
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
  const remakePool = readRemakePool(control, date);

  if (!remake.plan || !remake.sourceArtifactId) {
    for (const envKey of requiredRemakeEnvKeys(configuredModels)) {
      if (!getApiKey(envKey)) {
        return persist({ stage: "stopped", completedAt: now().toISOString(), reason: `${envKey} is not set` });
      }
    }
    await persist({ stage: "selecting" });
    const candidates = buildCandidates(run, dayEngine, remakePool, remadeVideoIds(control, date));

    for (const candidate of candidates) {
      signal.throwIfAborted();
      if (remake.candidates.some((entry) => entry.videoId === candidate.video.videoId)) continue;

      const checkedCount = remake.candidates.filter((entry) =>
        !entry.localCheck && (entry.outcome === "selected" || entry.outcome === "rejected" || entry.outcome === "error")).length;
      if (!flow && checkedCount >= MAX_REMAKE_CANDIDATES_CHECKED) break;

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

      const path = await primaryVideoFilePath(dayEngine, artifactId);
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

      let probe: ProbeResult;
      try {
        probe = await probeVideo(path, { signal });
        if (!probe.videoCodec || probe.width <= 0 || probe.height <= 0 || probe.duration <= 0) {
          throw new Error("Video has no playable stream");
        }
      } catch (probeErr) {
        if (isAbortError(probeErr, signal)) throw probeErr;
        const entry: TrendingRemakeCandidateRecord = {
          videoId: candidate.video.videoId,
          rank: candidate.video.rank,
          handle: candidate.video.author.handle,
          source: candidate.source,
          outcome: "rejected",
          localCheck: true,
          reason: errorMessage(probeErr),
          checkedAt: now().toISOString(),
        };
        await persist({ candidates: [...remake.candidates, entry] });
        continue;
      }

      const probeDuration = probe.duration;
      const aspectCheck = checkRemakeAspectRatio(probe);
      if (!aspectCheck.ok) {
        const entry: TrendingRemakeCandidateRecord = {
          videoId: candidate.video.videoId,
          rank: candidate.video.rank,
          handle: candidate.video.author.handle,
          source: candidate.source,
          outcome: "rejected",
          localCheck: true,
          reason: aspectCheck.reason,
          checkedAt: now().toISOString(),
        };
        await persist({ candidates: [...remake.candidates, entry] });
        continue;
      }

      let sceneCuts: number[] = [];
      try {
        sceneCuts = await detectRemakeSceneCuts(path, probeDuration, signal);
      } catch (sceneErr) {
        if (isAbortError(sceneErr, signal)) throw sceneErr;
        const entry: TrendingRemakeCandidateRecord = {
          videoId: candidate.video.videoId,
          rank: candidate.video.rank,
          handle: candidate.video.author.handle,
          source: candidate.source,
          outcome: "rejected",
          localCheck: true,
          reason: `Scene cut detection failed: ${errorMessage(sceneErr)}`,
          checkedAt: now().toISOString(),
        };
        await persist({ candidates: [...remake.candidates, entry] });
        continue;
      }

      const clipCutCheck = checkRemakeSceneCutsForClip(sceneCuts, probeDuration);
      if (!clipCutCheck.ok) {
        const entry: TrendingRemakeCandidateRecord = {
          videoId: candidate.video.videoId,
          rank: candidate.video.rank,
          handle: candidate.video.author.handle,
          source: candidate.source,
          outcome: "rejected",
          localCheck: true,
          reason: clipCutCheck.reason,
          checkedAt: now().toISOString(),
        };
        await persist({ candidates: [...remake.candidates, entry] });
        continue;
      }

      if (flow) {
        const window = planFlowRemake(candidate.video, probeDuration, clipCutCheck.continuousSpans);
        let eligible = false;
        if (window) {
          try {
            eligible = await screenFlowCandidate({
              engine: dayEngine, bookId: dayBookId, artifactId, videoId: candidate.video.videoId,
              path, plan: window, brief: resolveCriteria(schedule, { eventContext: run.eventContext }).brief, signal, spend,
            });
          } catch (error) {
            if (isAbortError(error, signal)) throw error;
            return stopBeforeDispatch(`Flow2API Nano Banana 3 screening failed: ${errorMessage(error)}`);
          }
        }
        const plan = eligible ? window : null;
        const entry: TrendingRemakeCandidateRecord = {
          videoId: candidate.video.videoId, rank: candidate.video.rank, handle: candidate.video.author.handle,
          source: candidate.source, localCheck: !window, checkedAt: now().toISOString(),
          outcome: plan ? "selected" : "rejected",
          reason: plan ? "Nano Banana 3 isolated a subject in a continuous portrait shot" : "No suitable adult swap window for Flow",
          ...(plan?.trimStartSeconds !== undefined && plan.trimEndSeconds !== undefined
            ? { trimWindow: { startSeconds: plan.trimStartSeconds, endSeconds: plan.trimEndSeconds } } : {}),
        };
        if (!plan) {
          await persist({ candidates: [...remake.candidates, entry] });
          continue;
        }
        await persist({
          stage: "trimming", candidates: [...remake.candidates, entry], selectedVideoId: entry.videoId,
          selectedRank: entry.rank, selectedHandle: entry.handle, selectedReason: entry.reason, sourceArtifactId: artifactId, plan,
        });
        break;
      }

      const frames = await sampleClipFrames(path, probeDuration, signal);
      if (frames.length === 0) {
        const entry: TrendingRemakeCandidateRecord = {
          videoId: candidate.video.videoId,
          rank: candidate.video.rank,
          handle: candidate.video.author.handle,
          source: candidate.source,
          outcome: "rejected",
          localCheck: true,
          reason: "Could not sample frames from candidate video",
          checkedAt: now().toISOString(),
        };
        await persist({ candidates: [...remake.candidates, entry] });
        continue;
      }

      const cachedTranscript = probe.hasAudio
        ? await readCachedCandidateTranscript(dayEngine, artifactId)
        : null;
      const needsTranscription = probe.hasAudio && cachedTranscript === null;
      const basePromptBytes = understandingPromptBytes(
        characterDescription,
        candidate.video,
        probeDuration,
        frames,
        cachedTranscript ?? (probe.hasAudio ? undefined : { kind: "no-audio", languageCode: null, text: "", segments: [], audioEvents: [] }),
        sceneCuts,
      );
      const baseUnderstandingQuote = (options.estimateUnderstanding ?? estimateUnderstandingPass)(frames.length, basePromptBytes);
      if (!pricedEstimate(baseUnderstandingQuote)) {
        return persist({ stage: "stopped", completedAt: now().toISOString(), reason: "Candidate cost estimate is unavailable or has warnings" });
      }
      const headroom = await quoteModelsHeadroom(options.estimateGeneration ?? estimateGeneration, configuredModels);
      if (!headroom.ok) {
        return persist({ stage: "stopped", completedAt: now().toISOString(), reason: headroom.reason });
      }
      const generationUsd = headroom.totalUsd;
      const audioDuration = probe.audioDuration ?? probeDuration;
      const transcribeQuote = needsTranscription
        ? (options.estimateTranscription ?? estimateTranscriptionPass)(audioDuration)
        : null;
      if (transcribeQuote && !pricedEstimate(transcribeQuote)) {
        return persist({ stage: "stopped", completedAt: now().toISOString(), reason: "Candidate transcription cost estimate is unavailable or has warnings" });
      }
      if (needsTranscription && !getApiKey("ELEVENLABS_API_KEY")) {
        return persist({ stage: "stopped", completedAt: now().toISOString(), reason: "ELEVENLABS_API_KEY is not set" });
      }
      if (!getApiKey("OPENAI_API_KEY")) {
        return persist({ stage: "stopped", completedAt: now().toISOString(), reason: "OPENAI_API_KEY is not set" });
      }

      const attempt: TrendingRemakeCandidateRecord = {
        videoId: candidate.video.videoId, rank: candidate.video.rank, handle: candidate.video.author.handle,
        source: candidate.source, outcome: "error", reason: "Candidate check interrupted", checkedAt: now().toISOString(),
      };
      await persist({ candidates: [...remake.candidates, attempt] });
      const otherCandidates = remake.candidates.filter((entry) => entry.videoId !== candidate.video.videoId);

      let transcript: CandidateTranscript;
      let transcriptStatus: TrendingRemakeCandidateRecord["transcriptStatus"];
      if (!probe.hasAudio) {
        transcript = { kind: "no-audio", languageCode: null, text: "", segments: [], audioEvents: [] };
        transcriptStatus = "no-audio";
      } else if (cachedTranscript) {
        transcript = cachedTranscript;
        transcriptStatus = "cached";
      } else {
        let transcribeStopReason: string | undefined;
        try {
          transcript = await withProviderDispatch({ reserve: (usageId) => {
            try {
              spend.reserve(
                "transcription",
                transcribeQuote!,
                usageId,
                artifactId,
                candidate.video.videoId,
                generationUsd + baseUnderstandingQuote.usd,
              );
            } catch (error) {
              transcribeStopReason = errorMessage(error);
              throw error;
            }
          } }, () => withQuotedEstimate(transcribeQuote!, () => transcribeRemakeCandidate({
            engine: dayEngine,
            bookId: dayBookId,
            artifactId,
            videoPath: path,
            durationSeconds: audioDuration,
            signal,
          })));
          transcriptStatus = "transcribed";
        } catch (transcribeError) {
          if (isAbortError(transcribeError, signal)) throw transcribeError;
          if (transcribeStopReason) return stopBeforeDispatch(transcribeStopReason, { candidates: otherCandidates });
          if (transcribeError instanceof MissingRemakeApiKeyError) {
            return persist({
              stage: "stopped",
              completedAt: now().toISOString(),
              reason: transcribeError.message,
              candidates: otherCandidates,
            });
          }
          const msg = errorMessage(transcribeError);
          const entry: TrendingRemakeCandidateRecord = {
            videoId: candidate.video.videoId,
            rank: candidate.video.rank,
            handle: candidate.video.author.handle,
            source: candidate.source,
            outcome: "error",
            transcriptStatus: "error",
            reason: `Candidate transcription failed: ${msg}`,
            checkedAt: now().toISOString(),
          };
          if (isPaymentOrAuthError(transcribeError)) {
            return persist({
              stage: "stopped",
              completedAt: now().toISOString(),
              reason: `Provider returned 402/403 during clip transcription: ${msg}`,
              candidates: [...otherCandidates, entry],
            });
          }
          await persist({ candidates: [...otherCandidates, entry] });
          continue;
        }
      }

      const promptBytes = understandingPromptBytes(
        characterDescription,
        candidate.video,
        probeDuration,
        frames,
        transcript,
        sceneCuts,
      );
      const quote = (options.estimateUnderstanding ?? estimateUnderstandingPass)(frames.length, promptBytes);
      if (!pricedEstimate(quote)) {
        return persist({
          stage: "stopped",
          completedAt: now().toISOString(),
          reason: "Candidate cost estimate is unavailable or has warnings",
          candidates: otherCandidates,
        });
      }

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
          transcript,
          sceneCuts,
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
            transcriptStatus,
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
          transcriptStatus,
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
          transcriptStatus,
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
        reason: remake.candidates.length > 0
          ? "No suitable clip found among checked candidates"
          : "No suitable clip available",
      });
    }
  }

  const plan = remake.plan;
  const selectedVideo = [...run.videos, ...(run.runnersUp ?? []), ...remakePool].find((video) => video.videoId === remake.selectedVideoId);
  if (!selectedVideo) {
    throw new Error(`Selected remake clip ${remake.selectedVideoId ?? "(unknown)"} not found in run or remake pool`);
  }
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

  const needsKeyframe = configuredModels.some((modelId) => remakeModelSpec(modelId).requiresKeyframeSwap);
  if (needsKeyframe) {
    if (!remake.sourceFrameArtifactId || !remake.sourceFrameCellId) {
      const frameArtifactId = await outputId(
        "sourceFrameArtifactId",
        `Remake first frame · #${selectedVideo.rank} ${selectedVideo.author.handle}`,
        "image",
      );
      const extracted = await ensureSourceFirstFrame({
        dayEngine,
        dayBookId,
        notebookId,
        scheduleId: schedule.scheduleId,
        workingArtifactId: remake.workingArtifactId!,
        workingCellId: remake.workingCellId!,
        remakeRow,
        frameArtifactId,
        signal,
      });
      await persist({
        sourceFrameArtifactId: extracted.artifactId,
        sourceFrameCellId: extracted.cellId,
      });
    }

    let keyframe = initialKeyframe(remake, spend.keyframe(), flow);
    keyframe = {
      ...keyframe,
      sourceFrameArtifactId: keyframe.sourceFrameArtifactId ?? remake.sourceFrameArtifactId,
      sourceFrameCellId: keyframe.sourceFrameCellId ?? remake.sourceFrameCellId,
    };

    if (keyframe.stage === "pending") {
      const image = keyframeSettings(flow);
      const keyframeEnv = flow ? "FLOW2API_API_KEY" : "KIE_API_KEY";
      const flowModel = flow ? FLOW2API_DEFAULT_IMAGE_MODEL : undefined;
      const keyframeRefs = { image: [remake.sourceFrameArtifactId!, remake.characterArtifactId!] };
      const keyframePrompt = buildKeyframeSwapPrompt(plan.swapTarget, characterDescription);
      const resolvedKeyframePrompt = applyPromptDialect(flow ? "natural" : "natural_numbered", keyframePrompt, keyframeRefs);

      if (!keyframe.generatorCellId) {
        const generatorCell = await ensureCell(
          dayEngine,
          notebookId,
          "trending-remake-keyframe-generator",
          (notebook) => notebook.cells.find((candidate) =>
            candidate.inputs?.trendingRemakeScheduleId === schedule.scheduleId
            && candidate.inputs?.workflowRole === "trending-remake-keyframe-generator"),
          (notebook) => {
            const cell = dayEngine.notebooks.createCell({
              type: "generate_image",
              label: `Nano Banana 3 · #${selectedVideo.rank} ${selectedVideo.author.handle}`,
              slot: freeSlotOnRow(notebook, remakeRow + 1, 0),
              prompt: keyframePrompt,
              provider: image.provider,
              model: image.model,
              operation: "edit_image",
              tool: "generate_image",
              inputs: {
                generationSettings: { ...image.options },
                resolvedPrompt: resolvedKeyframePrompt,
                trendingRemakeScheduleId: schedule.scheduleId,
                trendingRemakeModel: image.model,
                workflowRole: "trending-remake-keyframe-generator",
              },
            });
            return {
              cell,
              edges: [
                { source: remake.sourceFrameCellId!, target: cell.id, targetInput: "image" },
                { source: remake.characterCellId!, target: cell.id, targetInput: "image_2" },
              ],
            };
          },
        );
        keyframe = { ...keyframe, generatorCellId: generatorCell.id };
        await persist({ keyframe });
      }

      if (!getApiKey(keyframeEnv)) {
        keyframe = {
          ...keyframe,
          stage: "stopped",
          completedAt: now().toISOString(),
          reason: `${keyframeEnv} is not set`,
        };
        return persist({
          keyframe,
          stage: "stopped",
          completedAt: keyframe.completedAt,
          reason: keyframe.reason,
        });
      }

      const keyframeQuoted = await quoteKeyframe(options.estimateGeneration ?? estimateGeneration, resolvedKeyframePrompt, image);
      if (!keyframeQuoted.ok || (!flow && !pricedEstimate(keyframeQuoted.estimate))) {
        const reason = keyframeQuoted.ok ? "Nano Banana 3 cost estimate is unavailable" : keyframeQuoted.error;
        keyframe = {
          ...keyframe,
          stage: "stopped",
          completedAt: now().toISOString(),
          reason,
        };
        return persist({
          keyframe,
          stage: "stopped",
          completedAt: keyframe.completedAt,
          reason,
        });
      }

      let videoHeadroomUsd = 0;
      for (const modelId of flow ? [] : configuredModels) {
        if (spend.generation(modelId)) continue;
        const spec = remakeModelSpec(modelId);
        const duration = Math.max(
          spec.minDurationSeconds,
          Math.min(spec.maxDurationSeconds, Math.round(plan.durationSeconds)),
        );
        const videoQuoted = await quoteModel(
          options.estimateGeneration ?? estimateGeneration,
          modelId,
          duration,
          buildVideoRemakePrompt(spec, plan, characterDescription),
        );
        if (!videoQuoted.ok || !pricedEstimate(videoQuoted.estimate)) {
          const reason = videoQuoted.ok ? `${spec.label} cost estimate is unavailable` : videoQuoted.error;
          keyframe = { ...keyframe, stage: "stopped", completedAt: now().toISOString(), reason };
          return persist({ keyframe, stage: "stopped", completedAt: keyframe.completedAt, reason });
        }
        videoHeadroomUsd += videoQuoted.estimate.usd;
      }

      try {
        spend.check("keyframe", keyframeQuoted.estimate, undefined, videoHeadroomUsd, flowModel);
      } catch (error) {
        return stopBeforeDispatch(errorMessage(error), { keyframe });
      }

      let keyframeArtifactId = keyframe.artifactId;
      if (!keyframeArtifactId) {
        const created = await dayEngine.artifacts.create({
          kind: "image",
          label: `Nano Banana 3 keyframe · #${selectedVideo.rank} ${selectedVideo.author.handle}`,
        });
        if (!created.ok) throw new Error(created.error.message);
        keyframeArtifactId = created.value.artifactId;
        keyframe = { ...keyframe, artifactId: keyframeArtifactId };
        await persist({ keyframe });
      }
      const keyframeArtifact = dayEngine.artifacts.get(keyframeArtifactId);
      if (!keyframeArtifact.ok) throw new Error(keyframeArtifact.error.message);

      const keyframeCell = await ensureCell(
        dayEngine,
        notebookId,
        "trending-remake-keyframe",
        (notebook) => notebook.cells.find((candidate) =>
          candidate.inputs?.trendingRemakeScheduleId === schedule.scheduleId
          && candidate.inputs?.workflowRole === "trending-remake-keyframe"),
        (notebook) => {
          const generator = notebook.cells.find((candidate) => candidate.id === keyframe.generatorCellId);
          const cell = dayEngine.notebooks.createCell({
            type: "image",
            label: `Nano Banana 3 keyframe · #${selectedVideo.rank} ${selectedVideo.author.handle}`,
            slot: generator
              ? freeSlotOnRow(notebook, generator.slot.row, generator.slot.column + 1)
              : freeSlotOnRow(notebook, remakeRow + 1, 1),
            prompt: keyframePrompt,
            provider: image.provider,
            model: image.model,
            tool: "generate_image",
            outputArtifactId: keyframeArtifactId,
            inputs: {
              producerCellId: keyframe.generatorCellId!,
              mediaRole: "generate-image-output",
              runOrdinal: 1,
              runInputs: {
                image1: {
                  cellId: remake.sourceFrameCellId!,
                  artifactId: remake.sourceFrameArtifactId!,
                },
                image2: {
                  cellId: remake.characterCellId!,
                  artifactId: remake.characterArtifactId!,
                },
              },
              resolvedPrompt: resolvedKeyframePrompt,
              state: "generating",
              trendingRemakeScheduleId: schedule.scheduleId,
              trendingRemakeModel: image.model,
              workflowRole: "trending-remake-keyframe",
            },
          });
          return {
            cell,
            edges: [{ source: keyframe.generatorCellId!, target: cell.id, targetInput: "media" }],
          };
        },
      );

      keyframe = {
        ...keyframe,
        stage: "generating",
        artifactId: keyframeArtifactId,
        cellId: keyframeCell.id,
        startedAt: now().toISOString(),
      };
      await persist({ keyframe, stage: "generating" });

      const keyframeJob: GenerateMediaJob = {
        type: "generate_media",
        model: image.model,
        notebookId,
        cellId: keyframe.generatorCellId,
        bookId: dayBookId,
        assetId: keyframeArtifactId,
        assetDir: keyframeArtifact.value.path,
        prompt: keyframePrompt,
        refs: keyframeRefs,
        options: { ...image.options },
        transcribe: false,
        skipDownstreamJobs: true,
        skipAssetTagging: true,
        noProviderRetry: true,
        trendingRemake: true,
        quotedEstimate: keyframeQuoted.estimate,
      };

      const inline = createInlineJobContext(signal);
      if (!flow) {
        const claimed = await dayEngine.jobs.artifactWork.begin(keyframeArtifactId, {
          kind: "generate",
          ownerKind: "job",
          durationMs: KIE_SUBMIT_LEASE_MS,
        });
        if (!claimed) {
          const msg = "Could not claim local lease for Nano Banana 3 keyframe";
          await updateCellState(dayEngine, notebookId, keyframeCell.id, "failed", msg);
          keyframe = { ...keyframe, stage: "failed", completedAt: now().toISOString(), reason: msg };
          return persist({ keyframe, stage: "failed", completedAt: keyframe.completedAt, reason: msg });
        }
        inline.ctx.setLease({ kind: "owner", ownerId: claimed.ownerId });
      }

      let stopReason: string | undefined;
      try {
        const submitted = await withProviderDispatch({
          reserve: (usageId) => {
            try {
              spend.reserve("keyframe", keyframeQuoted.estimate, usageId, keyframeArtifactId, undefined, videoHeadroomUsd, flowModel);
            } catch (error) {
              stopReason = errorMessage(error);
              throw error;
            }
          },
          accepted: (requestId) => spend.keyframeAccepted(requestId),
        }, () => flow
          ? generateFlowRemake(dayEngine, keyframeJob, inline.ctx, remake.workingArtifactId!, resolvedKeyframePrompt, spend.keyframeAccepted)
          : runGenerateMedia(dayEngine, keyframeJob, inline.ctx));
        const taskId = typeof submitted.taskId === "string" ? submitted.taskId : undefined;
        if (taskId) {
          spend.keyframeAccepted(taskId);
          keyframe = {
            ...keyframe,
            attempted: true,
            providerRequestId: taskId,
            providerEndpointId: NANO_BANANA_3_API_ID,
          };
          await persist({ keyframe, stage: "generating" });
        }
      } catch (submitError) {
        if (isAbortError(submitError, signal)) throw submitError;
        if (stopReason) {
          const lease = inline.currentLease();
          if (lease?.kind === "owner") await dayEngine.jobs.artifactWork.fail(keyframeArtifactId, lease.ownerId, { message: stopReason });
          await updateCellState(dayEngine, notebookId, keyframeCell.id, "failed", stopReason);
          return stopBeforeDispatch(stopReason, { keyframe });
        }
        const reserved = spend.keyframe();
        const status = submitError instanceof KieError ? submitError.status : errorStatus(submitError);
        const refused = Boolean(reserved && !reserved.requestId && status !== null && status >= 400 && status < 500);
        if (!flow && reserved && !refused) {
          if (reserved.requestId) {
            keyframe = {
              ...keyframe,
              attempted: true,
              startedAt: reserved.at,
              providerRequestId: reserved.requestId,
              ...collectionFailure(keyframe, now(), describeFalError(submitError), reserved.at, reserved.requestId, "Nano Banana 3"),
            };
            return persist({
              keyframe,
              stage: keyframe.stage === "failed" ? "failed" : "waiting",
              nextPollAt: keyframe.nextPollAt,
              ...(keyframe.stage === "failed" ? { completedAt: keyframe.completedAt } : {}),
              reason: keyframe.reason,
            });
          }
          const lease = inline.currentLease();
          const uncertainMsg = `Nano Banana 3 submit outcome uncertain (no task ID returned); not retried: ${describeFalError(submitError)}`;
          if (lease?.kind === "owner") {
            await dayEngine.jobs.artifactWork.fail(keyframeArtifactId, lease.ownerId, { message: uncertainMsg });
          } else {
            await dayEngine.jobs.failures.write(keyframeArtifactId, { message: uncertainMsg });
          }
          await updateCellState(dayEngine, notebookId, keyframeCell.id, "failed", uncertainMsg);
          keyframe = {
            ...keyframe,
            stage: "failed",
            attempted: true,
            startedAt: reserved.at,
            completedAt: now().toISOString(),
            reason: uncertainMsg,
          };
          return persist({ keyframe, stage: "failed", completedAt: keyframe.completedAt, reason: uncertainMsg });
        }

        const lease = inline.currentLease();
        const msg = describeFalError(submitError);
        if (lease?.kind === "owner") {
          await dayEngine.jobs.artifactWork.fail(keyframeArtifactId, lease.ownerId, { message: msg });
        } else {
          await dayEngine.jobs.failures.write(keyframeArtifactId, { message: msg });
        }
        await updateCellState(dayEngine, notebookId, keyframeCell.id, "failed", msg);
        const stopped = refused || isPaymentOrAuthError(submitError);
        keyframe = {
          ...keyframe,
          stage: stopped ? "stopped" : "failed",
          attempted: Boolean(reserved),
          ...(reserved ? { startedAt: reserved.at } : {}),
          completedAt: now().toISOString(),
          reason: refused
            ? `Nano Banana 3 submit returned HTTP ${status}: ${msg}`
            : `Nano Banana 3 generation failed: ${msg}`,
        };
        return persist({
          keyframe,
          stage: keyframe.stage,
          completedAt: keyframe.completedAt,
          reason: keyframe.reason,
        });
      }
    }

    if (keyframe.stage === "generating" || keyframe.stage === "waiting") {
      const settledKeyframe = await collectKeyframe(keyframe);
      if (settledKeyframe.stage === "waiting") {
        return persist({
          keyframe: settledKeyframe,
          stage: "waiting",
          nextPollAt: settledKeyframe.nextPollAt,
          reason: settledKeyframe.reason,
        });
      }
      if (settledKeyframe.stage !== "completed") {
        return persist({
          keyframe: settledKeyframe,
          stage: settledKeyframe.stage === "stopped" ? "stopped" : "failed",
          completedAt: settledKeyframe.completedAt ?? now().toISOString(),
          nextPollAt: undefined,
          reason: settledKeyframe.reason,
        });
      }
      await persist({ keyframe: settledKeyframe, nextPollAt: undefined, reason: undefined });
      keyframe = settledKeyframe;
      if (!automationEnabled(dayEngine)) {
        return persist({
          stage: "pending",
          nextPollAt: undefined,
          reason: "Keyframe collected. Video generation waits until automation is enabled and unpaused",
        });
      }
    } else if (keyframe.stage !== "completed") {
      return persist({
        keyframe,
        stage: keyframe.stage === "stopped" ? "stopped" : "failed",
        completedAt: keyframe.completedAt ?? now().toISOString(),
        nextPollAt: undefined,
        reason: keyframe.reason,
      });
    }
  }

  const takes = initialTakes(remake, configuredModels, spend.generations());
  const singleLegacyHeygen = takes.length === 1 && takes[0]!.model === HEYGEN_R2V_MODEL;
  const refs = { video: [remake.workingArtifactId!], image: [remake.characterArtifactId!] };

  const persistTakes = async (stageOverride?: TrendingRemakeRecord["stage"]) => {
    const mirrored = mirrorSingleTakeFields(takes);
    await persist({
      ...mirrored,
      ...(stageOverride ? { stage: stageOverride } : {}),
    });
  };

  for (let index = 0; index < takes.length; index += 1) {
    const take = takes[index]!;
    if (take.stage !== "pending") continue;
    if (spend.generation(take.model, take.ordinal)) {
      const receipt = spend.generation(take.model, take.ordinal)!;
      takes[index] = {
        ...take,
        stage: "waiting",
        attempted: true,
        artifactId: receipt.artifactId,
        providerRequestId: receipt.requestId ?? take.providerRequestId,
        startedAt: receipt.at,
      };
      await persistTakes("waiting");
      continue;
    }

    const spec = remakeModelSpec(take.model);
    const duration = Math.max(
      spec.minDurationSeconds,
      Math.min(spec.maxDurationSeconds, Math.round(plan.durationSeconds)),
    );
    const generationOptions = spec.options(duration);
    const takeRefs = spec.requiresKeyframeSwap && remake.keyframe?.artifactId
      ? { video: [remake.workingArtifactId!], image: [remake.keyframe.artifactId, remake.characterArtifactId!] }
      : refs;
    const takePrompt = buildVideoRemakePrompt(spec, plan, characterDescription);
    const resolvedPrompt = applyPromptDialect(spec.dialect, takePrompt, takeRefs);
    const genRole = takeGeneratorRole(spec.id, singleLegacyHeygen);
    const vidRole = takeVideoRole(spec.id, singleLegacyHeygen) + (take.ordinal ? `:${take.ordinal}` : "");

    if (!take.generatorCellId) {
      const pairRow = remakeRow + (needsKeyframe ? 2 : 1) + Math.floor(index / 4);
      const preferredCol = takes.length === 1 ? undefined : (index % 4) * 2;
      const generatorCell = await ensureCell(
        dayEngine,
        notebookId,
        "trending-remake-generator",
        (notebook) => notebook.cells.find((candidate) =>
          candidate.inputs?.trendingRemakeScheduleId === schedule.scheduleId
          && candidate.inputs?.workflowRole === genRole),
        (notebook) => {
          const working = notebook.cells.find((candidate) => candidate.id === remake.workingCellId);
          const col = preferredCol ?? Math.min(working?.slot.column ?? 0, 6);
          const cell = dayEngine.notebooks.createCell({
            type: "generate_video",
            ...(takes.length > 1 ? { label: `${spec.label} · #${selectedVideo.rank} ${selectedVideo.author.handle}` } : {}),
            slot: freeSlotOnRow(notebook, pairRow, col),
            prompt: takePrompt,
            provider: spec.provider,
            model: spec.id,
            operation: spec.requiresKeyframeSwap ? "edit_video" : "reference_to_video",
            tool: "generate_video",
            inputs: {
              ...(spec.mode ? { generationMode: spec.mode } : {}),
              generationSettings: generationOptions,
              resolvedPrompt,
              trendingRemakeScheduleId: schedule.scheduleId,
              trendingRemakeModel: spec.id,
              workflowRole: genRole,
            },
          });
          const edges = [
            { source: remake.workingCellId!, target: cell.id, targetInput: "video" },
            ...(spec.requiresKeyframeSwap && remake.keyframe?.cellId
              ? [
                  { source: remake.keyframe.cellId, target: cell.id, targetInput: "image" },
                  { source: remake.characterCellId!, target: cell.id, targetInput: "image_2" },
                ]
              : [{ source: remake.characterCellId!, target: cell.id, targetInput: "image" }]),
          ];
          return { cell, edges };
        },
      );
      takes[index] = { ...takes[index]!, generatorCellId: generatorCell.id };
      await persistTakes();
    }

    if (!getApiKey(spec.envKey)) {
      takes[index] = {
        ...takes[index]!,
        stage: "stopped",
        completedAt: now().toISOString(),
        reason: `${spec.envKey} is not set`,
      };
      await persistTakes();
      continue;
    }

    const quoted = await quoteModel(options.estimateGeneration ?? estimateGeneration, spec.id, duration, resolvedPrompt);
    if (!quoted.ok || (spec.provider !== "flow2api" && !pricedEstimate(quoted.estimate))) {
      takes[index] = {
        ...takes[index]!,
        stage: "stopped",
        completedAt: now().toISOString(),
        reason: quoted.ok ? `${spec.label} cost estimate is unavailable` : quoted.error,
      };
      await persistTakes();
      continue;
    }

    try {
      spend.check("generation", quoted.estimate, undefined, undefined, spec.id, take.ordinal);
    } catch (error) {
      const reason = errorMessage(error);
      if (takes.length === 1) return stopBeforeDispatch(reason, mirrorSingleTakeFields(takes));
      if (!automationEnabled(dayEngine)) {
        break;
      }
      takes[index] = {
        ...takes[index]!,
        stage: "stopped",
        completedAt: now().toISOString(),
        reason,
      };
      await persistTakes();
      continue;
    }

    let takeArtifactId = takes[index]!.artifactId;
    if (!takeArtifactId) {
      const created = await dayEngine.artifacts.create({
        kind: "video",
        label: `${spec.label} remake${take.ordinal ? ` ${take.ordinal}` : ""} · #${selectedVideo.rank} ${selectedVideo.author.handle}`,
      });
      if (!created.ok) throw new Error(created.error.message);
      takeArtifactId = created.value.artifactId;
      takes[index] = { ...takes[index]!, artifactId: takeArtifactId };
      await persistTakes();
    }
    const outputArtifact = dayEngine.artifacts.get(takeArtifactId);
    if (!outputArtifact.ok) throw new Error(outputArtifact.error.message);

    const outputCell = await ensureCell(
      dayEngine,
      notebookId,
      "trending-remake-video",
      (notebook) => notebook.cells.find((candidate) =>
        candidate.inputs?.trendingRemakeScheduleId === schedule.scheduleId
        && candidate.inputs?.workflowRole === vidRole),
      (notebook) => {
        const generator = notebook.cells.find((candidate) => candidate.id === takes[index]!.generatorCellId);
        const cell = dayEngine.notebooks.createCell({
          type: "video",
          label: `${spec.label} remake${take.ordinal ? ` ${take.ordinal}` : ""} · #${selectedVideo.rank} ${selectedVideo.author.handle}`,
          slot: generator
            ? freeSlotOnRow(notebook, generator.slot.row, generator.slot.column + 1)
            : freeSlotOnRow(notebook, remakeRow + 2, 0),
          prompt: takePrompt,
          provider: spec.provider,
          model: spec.id,
          tool: "generate_video",
          outputArtifactId: takeArtifactId,
          inputs: {
            producerCellId: takes[index]!.generatorCellId!,
            mediaRole: "generate-video-output",
            runOrdinal: take.ordinal ?? 1,
            runInputs: {
              video1: {
                cellId: remake.workingCellId!,
                artifactId: remake.workingArtifactId!,
              },
              ...(spec.requiresKeyframeSwap && remake.keyframe?.cellId && remake.keyframe.artifactId
                ? {
                    image1: {
                      cellId: remake.keyframe.cellId,
                      artifactId: remake.keyframe.artifactId,
                    },
                    image2: {
                      cellId: remake.characterCellId!,
                      artifactId: remake.characterArtifactId!,
                    },
                  }
                : {
                    image1: {
                      cellId: remake.characterCellId!,
                      artifactId: remake.characterArtifactId!,
                    },
                  }),
            },
            resolvedPrompt,
            state: "generating",
            trendingRemakeScheduleId: schedule.scheduleId,
            trendingRemakeModel: spec.id,
            workflowRole: vidRole,
          },
        });
        return {
          cell,
          edges: [{ source: takes[index]!.generatorCellId!, target: cell.id, targetInput: "media" }],
        };
      },
    );

    takes[index] = {
      ...takes[index]!,
      stage: "generating",
      artifactId: takeArtifactId,
      cellId: outputCell.id,
      startedAt: now().toISOString(),
    };
    await persistTakes("generating");

    const job: GenerateMediaJob = {
      type: "generate_media",
      model: spec.id,
      notebookId,
      cellId: takes[index]!.generatorCellId,
      bookId: dayBookId,
      assetId: takeArtifactId,
      assetDir: outputArtifact.value.path,
      prompt: takePrompt,
      refs: takeRefs,
      options: generationOptions,
      ...(spec.mode ? { mode: spec.mode } : {}),
      transcribe: false,
      skipDownstreamJobs: true,
      skipAssetTagging: true,
      noProviderRetry: true,
      trendingRemake: true,
      quotedEstimate: quoted.estimate,
    };

    const inline = createInlineJobContext(signal);
    if (spec.provider === "kie") {
      const claimed = await dayEngine.jobs.artifactWork.begin(takeArtifactId, {
        kind: "generate",
        ownerKind: "job",
        durationMs: KIE_SUBMIT_LEASE_MS,
      });
      if (!claimed) {
        const msg = `Could not claim local lease for ${spec.label} take`;
        await updateCellState(dayEngine, notebookId, outputCell.id, "failed", msg);
        takes[index] = { ...takes[index]!, stage: "failed", completedAt: now().toISOString(), reason: msg };
        await persistTakes();
        continue;
      }
      inline.ctx.setLease({ kind: "owner", ownerId: claimed.ownerId });
    }

    let stopReason: string | undefined;
    try {
      const submitted = await withProviderDispatch({
        reserve: (usageId) => {
          try { spend.reserve("generation", quoted.estimate, usageId, takeArtifactId, undefined, undefined, spec.id, take.ordinal); }
          catch (error) { stopReason = errorMessage(error); throw error; }
        },
        accepted: (requestId) => spend.accepted(requestId, spec.id, take.ordinal),
      }, () => spec.provider === "flow2api"
        ? generateFlowRemake(dayEngine, job, inline.ctx, remake.workingArtifactId!, resolvedPrompt,
          (id) => spend.accepted(id, spec.id, take.ordinal))
        : runGenerateMedia(dayEngine, job, inline.ctx));
      const taskId = typeof submitted.taskId === "string" ? submitted.taskId : undefined;
      if (taskId) {
        spend.accepted(taskId, spec.id, take.ordinal);
        takes[index] = {
          ...takes[index]!,
          attempted: true,
          providerRequestId: taskId,
          providerEndpointId: spec.apiId,
        };
        await persistTakes("generating");
      }
    } catch (submitError) {
      if (isAbortError(submitError, signal)) throw submitError;
      if (stopReason) {
        const lease = inline.currentLease();
        if (lease?.kind === "owner") await dayEngine.jobs.artifactWork.fail(takeArtifactId, lease.ownerId, { message: stopReason });
        await updateCellState(dayEngine, notebookId, outputCell.id, "failed", stopReason);
        if (takes.length === 1) return stopBeforeDispatch(stopReason, mirrorSingleTakeFields(takes));
        takes[index] = { ...takes[index]!, stage: "stopped", completedAt: now().toISOString(), reason: stopReason };
        await persistTakes();
        if (!automationEnabled(dayEngine)) break;
        continue;
      }
      const reserved = spend.generation(spec.id, take.ordinal);
      const falResponse = spec.provider === "fal" ? falResponseError(submitError) : undefined;
      const status = falResponse?.status ?? (submitError instanceof KieError ? submitError.status : errorStatus(submitError));
      const refused = Boolean(reserved && !reserved.requestId && status !== null && status >= 400 && status < 500);
      if (spec.provider !== "flow2api" && reserved && !refused) {
        if (reserved.requestId || spec.supportsHistoryLookup) {
          takes[index] = {
            ...takes[index]!,
            attempted: true,
            startedAt: reserved.at,
            providerRequestId: reserved.requestId,
            ...collectionFailure(takes[index]!, now(), describeFalError(submitError), reserved.at, reserved.requestId, spec.label),
          };
          await persistTakes();
          continue;
        }
        const lease = inline.currentLease();
        const uncertainMsg = `${spec.label} submit outcome uncertain (no task ID returned); not retried: ${describeFalError(submitError)}`;
        if (lease?.kind === "owner") {
          await dayEngine.jobs.artifactWork.fail(takeArtifactId, lease.ownerId, { message: uncertainMsg });
        } else {
          await dayEngine.jobs.failures.write(takeArtifactId, { message: uncertainMsg });
        }
        await updateCellState(dayEngine, notebookId, outputCell.id, "failed", uncertainMsg);
        takes[index] = {
          ...takes[index]!,
          stage: "failed",
          attempted: true,
          startedAt: reserved.at,
          completedAt: now().toISOString(),
          reason: uncertainMsg,
        };
        await persistTakes();
        continue;
      }

      const lease = inline.currentLease();
      const msg = describeFalError(falResponse ?? submitError);
      if (lease?.kind === "owner") {
        await dayEngine.jobs.artifactWork.fail(takeArtifactId, lease.ownerId, { message: msg });
      } else {
        await dayEngine.jobs.failures.write(takeArtifactId, { message: msg });
      }
      await updateCellState(dayEngine, notebookId, outputCell.id, "failed", msg);
      const stopped = refused || isPaymentOrAuthError(submitError);
      takes[index] = {
        ...takes[index]!,
        stage: stopped ? "stopped" : "failed",
        attempted: Boolean(reserved),
        ...(reserved ? { startedAt: reserved.at } : {}),
        completedAt: now().toISOString(),
        reason: refused
          ? `${spec.label} submit returned HTTP ${status}: ${msg}`
          : `${spec.label} generation failed: ${msg}`,
      };
      await persistTakes();
    }
  }

  return settleAndFinalizeTakes(takes);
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
      const at = options.now?.() ?? new Date();
      const freeStepFailures = (run.remake.freeStepFailures ?? 0) + 1;
      const reason = describeFalError(error);
      const receipts = generationReceipts(control, schedule.scheduleId, date);
      const kfReceipt = keyframeReceipt(control, schedule.scheduleId, date);
      const soleReceipt = receipts.length === 1 ? receipts[0] : undefined;
      const hasTakeAttempt = receipts.length > 0 || Boolean(run.remake.generationAttempted);
      const hasPendingKeyframe = Boolean(kfReceipt || run.remake.keyframe?.attempted)
        && !isRemakeTakeTerminal(run.remake.keyframe?.stage ?? "pending");
      const patch: Partial<TrendingRemakeRecord> = hasPendingKeyframe && !hasTakeAttempt
        ? (() => {
            const kfBase = initialKeyframe(run.remake, kfReceipt);
            const kfFailure = collectionFailure(kfBase, at, reason, kfReceipt?.at, kfReceipt?.requestId, "Nano Banana 3");
            return {
              keyframe: { ...kfBase, attempted: true, ...kfFailure },
              stage: kfFailure.stage === "failed" ? "failed" : "waiting",
              reason: kfFailure.reason,
              nextPollAt: kfFailure.nextPollAt,
              ...(kfFailure.completedAt ? { completedAt: kfFailure.completedAt } : {}),
            };
          })()
        : hasPaidRemakeWorkReceipt(control, schedule.scheduleId, date) || Boolean(run.remake.generationAttempted)
          ? !isRemakeTakeCollected(run.remake)
            ? { generationAttempted: true, ...collectionFailure(run.remake, at, reason, soleReceipt?.at, soleReceipt?.requestId) }
            : { freeStepFailures, reason, ...(freeStepFailures >= 3 ? { stage: "failed", completedAt: at.toISOString() } : {}) }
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
