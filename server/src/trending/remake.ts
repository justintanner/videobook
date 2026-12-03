import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { FalError } from "@apicity/fal";
import { BOOK_AUTOMATION_PAUSED_KEY, findPrimaryMediaFile, type Engine, type NotebookCell, type NotebookDocument } from "videobook-engine";
import { MEDIA_TASK_TYPES } from "../media/adapters/types.js";
import { getApiKey } from "../api-key.js";
import type { BookManager } from "../book-manager.js";
import { withBookContext } from "../book-context.js";
import { appendDiagnostic } from "../diagnostics.js";
import { probeVideo } from "../ffmpeg.js";
import { sourceCredit } from "../graphics/credit.js";
import { bookWatermarkProfile } from "../graphics/service.js";
import { describeFalError, falContentRefusal } from "../jobs/_fal-shared.js";
import { runGenerateMedia, type GenerateMediaJob } from "../jobs/generate-media.js";
import { processVideoFiles } from "../jobs/process-video.js";
import { trimRangeExact } from "../jobs/trim-video.js";
import { providerResultUrls } from "../media/complete.js";
import { estimateGeneration } from "../media/cost.js";
import { resolveModel } from "../media/descriptor.js";
import { providerEndpoints } from "../media/endpoints.js";
import { applyPromptDialect } from "../media/prompt-dialects.js";
import { copyLibraryAsset } from "../media-library.js";
import { mutateNotebook } from "../notebook-mutations.js";
import { createPost } from "../posts/post-store.js";
import { settleFinishedUsage, withProviderDispatch, withQuotedEstimate } from "../provider-usage.js";
import { queue, type JobHandlerContext, type LeaseToken } from "../queue.js";
import { createFal } from "../usage-providers.js";
import { normalizeHandle } from "../watermark-config.js";
import { syncDayBookDownloads } from "./day-book.js";
import { readRuns, readSchedule, updateRun } from "./ledger.js";
import { hasUnsettledDownloads } from "./scheduler.js";
import { generationReceipt, pricedEstimate, remakeSpend } from "./remake-spend.js";
import {
  analyzeRemakeCandidate,
  estimateUnderstandingPass,
  sampleClipFrames,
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
  HEYGEN_R2V_NAMESPACE,
  HEYGEN_R2V_OPTIONS,
  isPaidAutomaticCut,
  isRemakeTerminal,
  MAX_REMAKE_CANDIDATES_CHECKED,
  resolveRemakeConfig,
} from "./remake-config.js";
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
const FAL_RETRYABLE_STATUSES = new Set([408, 429, 499]);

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

class RemakeCompletionError extends Error {}
class RemakeDownloadUnavailable extends Error {}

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

function isFinalFalPollError(error: unknown): boolean {
  const status = errorStatus(error);
  if (status === null) return error instanceof FalError;
  return status >= 400 && status < 500 && !FAL_RETRYABLE_STATUSES.has(status);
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

  const scratch = await mkdtemp(join(tmpdir(), "videobook-remake-trim-"));
  try {
    const trimmedPath = join(scratch, "trimmed.mp4");
    await trimRangeExact(sourcePath, trimmedPath, start, durationSec);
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

async function downloadVideoBytes(url: string, signal: AbortSignal): Promise<Buffer> {
  const timeout = AbortSignal.timeout(120_000);
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.any([signal, timeout]) });
  } catch (error) {
    signal.throwIfAborted();
    throw new RemakeDownloadUnavailable(errorMessage(error), { cause: error });
  }
  if (!response.ok) {
    await response.body?.cancel();
    const message = `Failed to download HeyGen output: ${response.status} ${response.statusText}`;
    if (response.status >= 500 || response.status === 404 || FAL_RETRYABLE_STATUSES.has(response.status)) throw new RemakeDownloadUnavailable(message);
    throw new Error(message);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) throw new Error("HeyGen output download was empty");
  return bytes;
}

async function completeHeygenArtifact(input: {
  dayEngine: Engine;
  dayBookId: string;
  artifactId: string;
  taskId: string;
  videoUrl: string;
  workingArtifactId: string;
  characterArtifactId: string;
  prompt: string;
  signal: AbortSignal;
}): Promise<void> {
  const { dayEngine, dayBookId, artifactId, taskId, videoUrl, workingArtifactId, characterArtifactId, prompt, signal } = input;
  const bytes = await downloadVideoBytes(videoUrl, signal);
  signal.throwIfAborted();
  const written = await dayEngine.files.write(artifactId, "original.mp4", bytes);
  if (!written.ok) throw new Error(written.error.message);
  const manifest = await dayEngine.files.manifest(artifactId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  const videoPath = join(manifest.value.path, "original.mp4");
  const probe = await probeVideo(videoPath, { signal });
  if (!probe.videoCodec || probe.width <= 0 || probe.height <= 0 || probe.duration <= 0) {
    throw new Error("HeyGen output video is unusable");
  }
  await processVideoFiles(dayEngine, {
    type: "process_video",
    videoPath,
    assetId: artifactId,
    assetDir: manifest.value.path,
    bookId: dayBookId,
    provenance: {
      model: HEYGEN_R2V_MODEL,
      prompt,
      source_videos: [workingArtifactId],
      source_images: [characterArtifactId],
      download_url: videoUrl,
      generated_at: new Date().toISOString(),
      transcribe: false,
    },
    skipDownstreamJobs: true,
    skipAssetTagging: true,
  }, signal);
  const ownerId = dayEngine.jobs.pending.getOwner(artifactId, taskId);
  const receipt = await dayEngine.metadata.artifacts.write(artifactId, "trending-remake-completed", { taskId, ownerId });
  if (!receipt.ok) throw new Error(receipt.error.message);
  await dayEngine.jobs.pending.delete(artifactId, taskId);
  if (ownerId) {
    dayEngine.jobs.artifactWork.complete(artifactId, ownerId);
  }
  await settleFinishedUsage(dayEngine);
}

async function failPendingHeygen(dayEngine: Engine, artifactId: string, taskId: string | undefined, message: string): Promise<void> {
  const ownerId = taskId ? dayEngine.jobs.pending.getOwner(artifactId, taskId) : null;
  if (taskId) {
    await dayEngine.jobs.pending.delete(artifactId, taskId);
  }
  if (ownerId) {
    await dayEngine.jobs.artifactWork.fail(artifactId, ownerId, { message });
  } else {
    await dayEngine.jobs.failures.write(artifactId, { message });
  }
  await settleFinishedUsage(dayEngine);
}

async function recoverRequestId(day: Engine, artifactId: string, since: string, signal: AbortSignal): Promise<string | undefined> {
  const stored = await day.metadata.artifacts.read<{ input: Record<string, unknown> }>(artifactId, "generation-payload");
  if (!stored.ok || !stored.value?.input) return undefined;
  const apiKey = getApiKey("FAL_API_KEY");
  if (!apiKey) throw new Error("FAL_API_KEY is not set");
  const provider = createFal({ apiKey, baseURL: providerEndpoints().falBaseURL, timeout: 30_000 });
  let cursor: string | undefined;
  do {
    const result = await provider.get.v1.models.requests.byEndpoint({
      endpoint_id: HEYGEN_R2V_ENDPOINT, expand: ["payloads"], start: since, cursor,
    }, signal);
    const match = result.items.find((item) => isDeepStrictEqual(item.json_input, stored.value.input));
    if (match) return match.request_id;
    cursor = result.next_cursor ?? undefined;
  } while (cursor);
  return undefined;
}

async function pollAndCompleteHeygen(input: {
  dayEngine: Engine;
  dayBookId: string;
  artifactId: string;
  providerRequestId: string;
  workingArtifactId: string;
  characterArtifactId: string;
  prompt: string;
  pollIntervalMs: number;
  pollTimeoutMs: number;
  signal: AbortSignal;
}): Promise<{ ok: true } | { ok: false; stopped: boolean; waiting?: boolean; reason: string }> {
  const {
    dayEngine, dayBookId, artifactId, providerRequestId, workingArtifactId, characterArtifactId,
    prompt, pollIntervalMs, pollTimeoutMs, signal,
  } = input;

  const apiKey = getApiKey("FAL_API_KEY");
  if (!apiKey) return { ok: false, stopped: true, reason: "FAL_API_KEY is not set" };

  const queueBaseURL = providerEndpoints().falQueueBaseURL;
  const provider = createFal({ apiKey, timeout: 30_000, ...(queueBaseURL ? { queueBaseURL } : {}) });
  const deadline = Date.now() + pollTimeoutMs;

  while (true) {
    signal.throwIfAborted();

    const pending = dayEngine.jobs.pending.read(artifactId);
    if (!pending.ok) throw new Error(pending.error.message);
    if (pending.value?.completing && dayEngine.jobs.queue.list({
      type: "complete_kie_task", states: ["queued", "running", "completing"], artifactId,
    }).some((job) => job.payload.taskId === providerRequestId)) {
      return { ok: false, waiting: true, stopped: false, reason: "Collecting the submitted take" };
    }
    const completed = await dayEngine.metadata.artifacts.read<{ taskId: string; ownerId?: string }>(artifactId, "trending-remake-completed");
    if (completed.ok && completed.value?.taskId === providerRequestId) {
      const ownerId = completed.value.ownerId ?? dayEngine.jobs.pending.getOwner(artifactId, providerRequestId);
      await dayEngine.jobs.pending.delete(artifactId, providerRequestId);
      if (ownerId) await dayEngine.jobs.artifactWork.complete(artifactId, ownerId);
      await settleFinishedUsage(dayEngine);
      return { ok: true };
    }
    if (!pending.value) {
      const work = dayEngine.jobs.artifactWork.read(artifactId);
      if (!work.ok) throw new Error(work.error.message);
      const ownerId = work.value?.ownerId ?? dayEngine.jobs.artifactWork.begin(artifactId, {
        kind: "generate", ownerKind: "job", durationMs: DEFAULT_POLL_TIMEOUT_MS,
      })?.ownerId;
      if (!ownerId) throw new Error("Cannot recover the generation lease");
      const restored = await dayEngine.jobs.pending.write({
        artifactId, taskId: providerRequestId, taskType: MEDIA_TASK_TYPES.fal,
        meta: { trendingRemake: true, model: HEYGEN_R2V_MODEL, falEndpointId: HEYGEN_R2V_ENDPOINT },
      }, ownerId);
      if (!restored.ok || !restored.value) throw new Error("Cannot restore the pending HeyGen take");
    }
    try {
      const status = await withBookContext(
        { bookId: dayBookId, engine: dayEngine, operation: "generate_media", artifactId, model: HEYGEN_R2V_MODEL },
        () => provider.v1.queue.status({ endpoint_id: HEYGEN_R2V_NAMESPACE, request_id: providerRequestId }, signal),
      );
      if (status.status === "COMPLETED") {
        if (status.error) {
          const stopped = isPaymentOrAuthError(new Error(status.error));
          await failPendingHeygen(dayEngine, artifactId, providerRequestId, status.error);
          return { ok: false, stopped, reason: status.error };
        }
        const resultObject = await withBookContext(
          { bookId: dayBookId, engine: dayEngine, operation: "generate_media", artifactId, model: HEYGEN_R2V_MODEL },
          () => provider.v1.queue.result({ endpoint_id: HEYGEN_R2V_NAMESPACE, request_id: providerRequestId }, signal),
        );
        const urls = providerResultUrls([], resultObject);
        const videoUrl = urls[0];
        if (!videoUrl) {
          const reason = "HeyGen completed without an output video URL";
          await failPendingHeygen(dayEngine, artifactId, providerRequestId, reason);
          return { ok: false, stopped: false, reason };
        }
        try {
          await completeHeygenArtifact({
            dayEngine,
            dayBookId,
            artifactId,
            taskId: providerRequestId,
            videoUrl,
            workingArtifactId,
            characterArtifactId,
            prompt,
            signal,
          });
          return { ok: true };
        } catch (completionError) {
          if (isAbortError(completionError, signal)) throw completionError;
          if (completionError instanceof RemakeDownloadUnavailable) return { ok: false, waiting: true, stopped: false, reason: completionError.message };
          throw new RemakeCompletionError("Completing paid take: " + errorMessage(completionError), { cause: completionError });
        }
      }
    } catch (pollError) {
      if (isAbortError(pollError, signal) || pollError instanceof RemakeCompletionError) throw pollError;
      if (isPaymentOrAuthError(pollError)) {
        const reason = describeFalError(pollError);
        await failPendingHeygen(dayEngine, artifactId, providerRequestId, reason);
        return { ok: false, stopped: true, reason: `HeyGen provider returned 402/403: ${reason}` };
      }
      const refusal = falContentRefusal(pollError, HEYGEN_R2V_MODEL);
      if (refusal || isFinalFalPollError(pollError)) {
        const reason = refusal?.message ?? describeFalError(pollError);
        await failPendingHeygen(dayEngine, artifactId, providerRequestId, reason);
        return { ok: false, stopped: false, reason };
      }
    }

    if (Date.now() >= deadline) {
      return { ok: false, stopped: false, waiting: true, reason: "Waiting for the submitted HeyGen generation" };
    }
    await delay(pollIntervalMs, undefined, { signal });
  }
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
  const now = () => (options.now ?? (() => new Date()))();
  const schedule = readSchedule(control);
  const config = schedule ? resolveRemakeConfig(schedule) : { enabled: false };
  if (!schedule || !config.enabled) return undefined;
  if (control.settings.get(BOOK_AUTOMATION_PAUSED_KEY) === true) return undefined;

  const runs = readRuns(control);
  const run = runs.find((entry) => entry.date === date);
  if (!run?.completed) return undefined;
  const collecting = generationReceipt(control, schedule.scheduleId, date) || run.remake?.generationAttempted;
  if (!collecting && hasUnsettledDownloads(schedule, run, now())) return undefined;
  if (!collecting && options.automatic && !isPaidAutomaticCut(schedule, run, runs, now())) return run.remake;
  const save = async (record: TrendingRemakeRecord) => {
    await updateRun(control, date, (current) => {
      if (!current) throw new Error("Research date removed during remake");
      return { ...current, remake: record };
    });
  };
  if (run.remake && isRemakeTerminal(run.remake.stage)) return run.remake;

  const selectedDay = await books.ensure(run.dayBookId);
  if (!selectedDay.ok) {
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
  if (dayEngine.settings.get(BOOK_AUTOMATION_PAUSED_KEY) === true) return undefined;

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

  if (!notebookId) return persist({ stage: "failed", reason: `Day book ${dayBookId} has no notebook`, completedAt: now().toISOString() });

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
      if (!pricedEstimate(quote)) return persist({ stage: "stopped", reason: "Candidate cost estimate is unavailable or has warnings" });
      const attempt: TrendingRemakeCandidateRecord = {
        videoId: candidate.video.videoId, rank: candidate.video.rank, handle: candidate.video.author.handle,
        source: candidate.source, outcome: "error", reason: "Candidate check interrupted", checkedAt: now().toISOString(),
      };
      await persist({ candidates: [...remake.candidates, attempt] });
      const otherCandidates = remake.candidates.filter((entry) => entry.videoId !== candidate.video.videoId);
      let stopReason: string | undefined;
      try {
        const outcome = await withProviderDispatch({ reserve: (usageId) => {
          try { spend.reserve("understanding", quote, usageId, artifactId, candidate.video.videoId); }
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
  const heygenOptions: Record<string, unknown> = {
    duration: heygenDuration,
    prompt_enhancement: HEYGEN_R2V_OPTIONS.prompt_enhancement,
    enable_safety_checker: HEYGEN_R2V_OPTIONS.enable_safety_checker,
    resolution: HEYGEN_R2V_OPTIONS.resolution,
    aspect_ratio: "9:16",
  };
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
        const cell = dayEngine.notebooks.createCell({
          type: "generate_video",
          slot: freeSlotOnRow(notebook, remakeRow + 1, 0),
          prompt: plan.prompt,
          provider: "fal",
          model: HEYGEN_R2V_MODEL,
          operation: "reference_to_video",
          tool: "generate_video",
          inputs: {
            generationMode: "r2v",
            generationSettings: heygenOptions,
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

  const durable = spend.generation();
  if (durable && (!remake.generationAttempted || durable.requestId !== undefined && durable.requestId !== remake.providerRequestId)) {
    await persist({ generationAttempted: true, generationArtifactId: durable.artifactId, generationStartedAt: durable.at,
      ...(durable.requestId ? { providerRequestId: durable.requestId } : {}) });
  }
  const pendingGeneration = remake.generationArtifactId
    ? dayEngine.jobs.pending.read(remake.generationArtifactId)
    : null;
  const generationFinished = remake.generationArtifactId && (!pendingGeneration?.ok || !pendingGeneration.value)
    && (remake.stage === "rendering" || remake.stage === "drafting")
    && await videoFilePath(dayEngine, remake.generationArtifactId);

  if (!generationFinished) {
    if (!remake.generationAttempted) {
      if (!getApiKey("FAL_API_KEY")) {
        return persist({
          stage: "stopped",
          completedAt: now().toISOString(),
          reason: "FAL_API_KEY is not set",
        });
      }
      const model = resolveModel(HEYGEN_R2V_MODEL);
      const quoted = await (options.estimateGeneration ?? estimateGeneration)(
        model,
        {
          prompt: resolvedPrompt,
          refUrls: { video: ["https://example.invalid/source.mp4"], image: ["https://example.invalid/character.png"] },
          options: heygenOptions,
          mode: "r2v",
        },
        { durationSeconds: heygenDuration, inputDurationSeconds: heygenDuration },
      );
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
          const cell = dayEngine.notebooks.createCell({
            type: "video",
            label: `HeyGen remake · #${selectedVideo.rank} ${selectedVideo.author.handle}`,
            slot: freeSlotOnRow(notebook, remakeRow + 2, 0),
            prompt: resolvedPrompt,
            provider: "fal",
            model: HEYGEN_R2V_MODEL,
            tool: "generate_video",
            outputArtifactId: generationArtifactId,
            inputs: {
              producerCellId: remake.generatorCellId!,
              mediaRole: "generate-video-output",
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
        options: heygenOptions,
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
        const saved = spend.generation();
        const pending = dayEngine.jobs.pending.read(generationArtifactId);
        if (saved?.requestId || pending.ok && pending.value) {
          return persist({ stage: "waiting", generationAttempted: true, providerRequestId: saved?.requestId ?? (pending.ok ? pending.value?.taskId : undefined) });
        }
        if (saved && !isPaymentOrAuthError(submitError) && !isFinalFalPollError(submitError)) {
          return persist({ stage: "waiting", generationAttempted: true, reason: "Waiting for acknowledgement of the submitted take" });
        }
        const lease = inline.currentLease();
        const msg = errorMessage(submitError);
        if (lease?.kind === "owner") {
          await dayEngine.jobs.artifactWork.fail(generationArtifactId, lease.ownerId, { message: msg });
        } else {
          await dayEngine.jobs.failures.write(generationArtifactId, { message: msg });
        }
        await updateCellState(dayEngine, notebookId, outputCell.id, "failed", msg);
        const stopped = isPaymentOrAuthError(submitError);
        return persist({
          stage: stopped ? "stopped" : "failed",
          generationAttempted: Boolean(saved),
          completedAt: now().toISOString(),
          reason: stopped ? `HeyGen provider returned 402/403: ${msg}` : `HeyGen generation failed: ${msg}`,
        });
      }
    }

    if (!remake.providerRequestId && remake.generationArtifactId) {
      const pending = dayEngine.jobs.pending.read(remake.generationArtifactId);
      if (pending.ok && pending.value) {
        await persist({
          providerRequestId: pending.value.taskId,
          providerEndpointId: HEYGEN_R2V_ENDPOINT,
        });
      } else {
        const attempt = spend.generation();
        const usage = attempt && dayEngine.usage.read(attempt.usageId);
        let id = usage?.externalId;
        if (!id && attempt) {
          try { id = await recoverRequestId(dayEngine, attempt.artifactId, attempt.at, signal) ?? null; }
          catch (error) {
            signal.throwIfAborted();
            return persist({ stage: "waiting", reason: "Waiting for HeyGen request history: " + errorMessage(error) });
          }
        }
        if (!id) return persist({ stage: "waiting", generationAttempted: true, reason: "Waiting for acknowledgement of the submitted take" });
        spend.accepted(id);
        await persist({ providerRequestId: id, providerEndpointId: HEYGEN_R2V_ENDPOINT });
      }
    }

    const attempt = spend.generation();
    const previousUsage = attempt && dayEngine.usage.read(attempt.usageId);
    if (attempt && !previousUsage?.externalId) {
      const linked = dayEngine.usage.record({
        ...(previousUsage ?? { id: attempt.usageId, provider: "fal", model: HEYGEN_R2V_MODEL, activity: "video",
          artifactId: attempt.artifactId, estimateUsd: attempt.estimateUsd, basis: "estimated" }),
        externalId: remake.providerRequestId, status: "pending",
      });
      if (!linked.ok) throw new Error(linked.error.message);
    }
    const polled = await pollAndCompleteHeygen({
      dayEngine,
      dayBookId,
      artifactId: remake.generationArtifactId!,
      providerRequestId: remake.providerRequestId!,
      workingArtifactId: remake.workingArtifactId!,
      characterArtifactId: remake.characterArtifactId!,
      prompt: resolvedPrompt,
      pollIntervalMs: options.pollIntervalMs ?? providerEndpoints().pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
      pollTimeoutMs: remake.stage === "waiting" ? 0 : options.pollTimeoutMs ?? providerEndpoints().timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS,
      signal,
    });
    if (!polled.ok) {
      if (polled.waiting) return persist({ stage: "waiting", reason: polled.reason });
      if (remake.generationCellId) {
        await updateCellState(dayEngine, notebookId, remake.generationCellId, "failed", polled.reason);
      }
      return persist({
        stage: polled.stopped ? "stopped" : "failed",
        completedAt: now().toISOString(),
        reason: polled.reason,
      });
    }
    if (remake.generationCellId) {
      await updateCellState(dayEngine, notebookId, remake.generationCellId, "completed");
    }
    const row = attempt && dayEngine.usage.read(attempt.usageId);
    if (attempt && row && row.status !== "completed") {
      const settled = dayEngine.usage.record({ ...row, externalId: remake.providerRequestId, status: "completed", costUsd: row.costUsd ?? attempt.estimateUsd });
      if (!settled.ok) throw new Error(settled.error.message);
    }
    await persist({ stage: "rendering", reason: undefined });
  }

  if (!remake.finishedArtifactId || !remake.finishedCellId) {
    await persist({ stage: "rendering", graphicsRequestId: remake.graphicsRequestId ?? randomUUID() });
    const credit = await sourceCredit(dayEngine, remake.generationArtifactId!);
    const ownHandle = await resolveOwnHandle(control, dayEngine, config.ownHandle);
    const sourceHandle = credit?.handle ?? null;
    const creditLine = ownHandle && sourceHandle
      ? `${ownHandle} + ${sourceHandle}`
      : (sourceHandle ?? ownHandle);
    const document = buildRemakeGraphicsDocument({
      headlineTh: plan.headlineTh,
      creditLine,
      ownHandle,
    });
    const rendered = await renderRemakeGraphics({
      engine: dayEngine,
      bookId: dayBookId,
      notebookId,
      scheduleId: schedule.scheduleId,
      sourceArtifactId: remake.generationArtifactId!,
      label: `HeyGen remake — ${selectedVideo.author.handle} — Graphics`,
      document,
      outputArtifactId: await outputId("graphicsArtifactId", `HeyGen remake — ${selectedVideo.author.handle} — Graphics`),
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

  if (!remake.postCellId) {
    await persist({ stage: "drafting" });
    const post = await createPost(dayEngine, {
      requestId: `trending-remake:${schedule.scheduleId}:${date}`,
      notebookId,
      sourceCellId: remake.finishedCellId!,
      platform: "tiktok",
      caption: plan.captionTh,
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
      const freeStepFailures = (run.remake.freeStepFailures ?? 0) + 1;
      const at = (options.now?.() ?? new Date()).toISOString();
      const record: TrendingRemakeRecord = {
        ...run.remake, updatedAt: at, freeStepFailures, reason: errorMessage(error),
        ...(freeStepFailures >= 3 ? { stage: "failed", completedAt: at } : {}),
      };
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
