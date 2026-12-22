import { sweepHarCaptures } from "./har-retention.js";
import { appendDiagnostic, registerDiagnosticName } from "./diagnostics.js";
import {
  type ArtifactWorkKind,
  type Engine,
  type Job,
  type JobHandler,
  type JobState,
  QueueRunner,
  createEngine,
} from "videobook-engine";
import { activeBookEngine, currentBookContext, withBookContext } from "./book-context.js";
import { engineHasActiveWork, hasOpenChainsValue } from "./book-probe.js";
import { bookManager } from "./engine.js";
import { ensureJobHandlersLoaded } from "./jobs/index.js";
import { runWithJobDeadline } from "./job-deadline.js";
import { logger } from "./logger.js";
import { currentQueuePollIntervalMs } from "./poll-intervals.js";
import { testQueueCleanup } from "./test-queue-cleanup.js";
import { preserveProviderTask } from "./provider-task-record.js";

type JobPayload = Record<string, unknown>;

export type LeaseToken =
  | { kind: "owner"; ownerId: string }
  | { kind: "task"; taskId: string };

export interface JobHandlerContext {
  jobId: number;
  signal: AbortSignal;
  setLease(token: LeaseToken): void;
  getOwnerId(): string;
  markAssetFailureHandled(): void;
}

type ServerJobHandler = (
  payload: Record<string, unknown>,
  context: JobHandlerContext,
) => Promise<unknown>;

interface RunnerInfo {
  bookId: string;
  engine: Engine;
  runner: QueueRunner;
  searchRunner: QueueRunner;
  reaper: { stop: () => void };
  providerPollTimer: ReturnType<typeof setInterval> | null;
  providerPollInFlight: boolean;
  pollAbort: AbortController;
  inFlightJobs: number;
  lastActivityAt: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

export type BookEnginePurpose =
  | "all"
  | "scheduled-posts"
  | "scheduled-posts-all"
  | "post-metrics"
  | "trending-scheduler";

interface QueueIndexEntry {
  bookId: string;
  internalId: number;
}

interface Queue {
  waitForStartup(ready: Promise<void>): void;
  maintenance<T>(work: () => Promise<T>): Promise<T>;
  enqueue(jobId: string, payload: JobPayload): Promise<Job>;
  enqueueAndWait<T = unknown>(
    jobId: string,
    payload: JobPayload,
    timeoutMs?: number,
  ): Promise<T>;
  getStatus(jobId: string): Promise<{
    state: "queued" | "running" | "completed" | "failed";
    error?: { message: string };
  } | null>;
  start(): Promise<void>;
  startBook(bookId: string): Promise<void>;
  startBookIfPending(bookId: string): Promise<boolean>;
  stop(): Promise<void>;
}

const handlers = new Map<string, ServerJobHandler>();
const runnerByBook = new Map<string, RunnerInfo>();
const startingRunnerByBook = new Map<string, Promise<RunnerInfo>>();
const stoppingRunnerByBook = new Map<string, Promise<void>>();
const idleStoppingByBook = new Map<string, Promise<void>>();
let stoppingQueue: Promise<void> | null = null;
let maintenanceWork: Promise<unknown> = Promise.resolve();
let maintenanceStartup: Promise<void> = Promise.resolve();
const jobIdIndex = new Map<string, QueueIndexEntry>();
const testEngines = new Map<string, Engine>();
let activeTestRoot: string | null = null;
let activeTestBookId: string | null = null;

if (process.env.VITEST) {
  testQueueCleanup.waitForIdle = waitForBookQueuesIdleForTests;
  testQueueCleanup.drain = drainBookQueuesForTests;
}

const JOB_INDEX_MAX = 2_000;
const ASSET_REAPER_INTERVAL_MS = 30_000;
const DEFAULT_PROVIDER_POLL_INTERVAL_MS = 10_000;
const DEFAULT_RUNNER_IDLE_STOP_MS = 60_000;
const SEARCH_REFERENCE_JOB_TYPES = ["prepare_search_reference", "prepare_temporal_search"] as const;

let providerPollIntervalMs = DEFAULT_PROVIDER_POLL_INTERVAL_MS;
let providerPollTimeoutOverrideMs: number | undefined;
let providerPollTickHook: ((bookId: string) => void) | null = null;
let providerPollWorkHook: ((signal: AbortSignal) => Promise<void>) | null = null;
let runnerIdleStopMs = DEFAULT_RUNNER_IDLE_STOP_MS;

export function configureRunnerIdleStopForTests(options: {
  idleMs?: number;
}): void {
  if (options.idleMs !== undefined) {
    runnerIdleStopMs = options.idleMs;
  }
}

export function resetRunnerIdleStopForTests(): void {
  runnerIdleStopMs = DEFAULT_RUNNER_IDLE_STOP_MS;
}

export function isBookRunnerActive(bookId: string): boolean {
  return runnerByBook.has(bookId);
}

export function activeBookRunnerIds(): string[] {
  return [...runnerByBook.keys()].sort();
}

function clearIdleTimer(info: RunnerInfo): void {
  if (info.idleTimer) {
    clearTimeout(info.idleTimer);
    info.idleTimer = null;
  }
}

function isRunnerBusy(info: RunnerInfo): boolean {
  if (info.inFlightJobs > 0 || info.providerPollInFlight) return true;
  try {
    return engineHasActiveWork(info.engine);
  } catch (error) {
    if (isClosedDatabaseError(error)) return false;
    throw error;
  }
}

function scheduleIdleCheck(info: RunnerInfo): void {
  clearIdleTimer(info);
  if (runnerIdleStopMs <= 0) return;
  const elapsed = Date.now() - info.lastActivityAt;
  const delayMs = Math.max(10, runnerIdleStopMs - elapsed);
  info.idleTimer = setTimeout(() => {
    info.idleTimer = null;
    void maybeStopIdleRunner(info.bookId, info);
  }, delayMs);
  info.idleTimer.unref?.();
}

function touchRunner(info: RunnerInfo): void {
  info.lastActivityAt = Date.now();
  scheduleIdleCheck(info);
}

async function maybeStopIdleRunner(bookId: string, info: RunnerInfo): Promise<void> {
  if (
    runnerByBook.get(bookId) !== info
    || stoppingQueue
    || stoppingRunnerByBook.has(bookId)
    || idleStoppingByBook.has(bookId)
  ) {
    return;
  }
  if (Date.now() - info.lastActivityAt < runnerIdleStopMs) {
    scheduleIdleCheck(info);
    return;
  }
  if (isRunnerBusy(info)) {
    touchRunner(info);
    return;
  }
  runnerByBook.delete(bookId);
  clearIdleTimer(info);
  stopProviderPollDriver(info);
  info.reaper.stop();
  const pendingStop = Promise.all([
    info.runner.stop(),
    info.searchRunner.stop(),
    awaitProviderPollIdle(info),
  ]).then(() => undefined);
  idleStoppingByBook.set(bookId, pendingStop);
  try {
    await pendingStop;
  } finally {
    if (idleStoppingByBook.get(bookId) === pendingStop) {
      idleStoppingByBook.delete(bookId);
    }
  }
  if (stoppingQueue || stoppingRunnerByBook.has(bookId) || runnerByBook.has(bookId)) {
    return;
  }
  try {
    if (engineHasActiveWork(info.engine)) {
      await ensureRunner(bookId);
    }
  } catch (error) {
    if (!isClosedDatabaseError(error)) {
      logger.warn("provider-poll-failed", { bookId, error });
    }
  }
}

/** Test-only: shorten poll interval / inject age-out timeout for the driver. */
export function configureProviderPollDriverForTests(options: {
  intervalMs?: number;
  timeoutMs?: number | undefined;
}): void {
  if (options.intervalMs !== undefined) {
    providerPollIntervalMs = options.intervalMs;
  }
  if ("timeoutMs" in options) {
    providerPollTimeoutOverrideMs = options.timeoutMs;
  }
}

export function resetProviderPollDriverForTests(): void {
  providerPollIntervalMs = DEFAULT_PROVIDER_POLL_INTERVAL_MS;
  providerPollTimeoutOverrideMs = undefined;
  providerPollTickHook = null;
  providerPollWorkHook = null;
}

export function setProviderPollTickHookForTests(
  hook: ((bookId: string) => void) | null,
): void {
  providerPollTickHook = hook;
}

export function setProviderPollWorkHookForTests(
  hook: ((signal: AbortSignal) => Promise<void>) | null,
): void {
  providerPollWorkHook = hook;
}

export function isProviderPollDriverActive(bookId: string): boolean {
  const info = runnerByBook.get(bookId);
  return info?.providerPollTimer != null;
}

let harRetentionTimer: ReturnType<typeof setInterval> | null = null;

async function tickProviderPoll(info: RunnerInfo): Promise<void> {
  if (info.providerPollInFlight || info.pollAbort.signal.aborted) return;
  info.providerPollInFlight = true;
  try {
    await sweepHarCaptures();
    if (providerPollWorkHook) {
      await providerPollWorkHook(info.pollAbort.signal);
    }
    if (info.pollAbort.signal.aborted) return;
    const { reconcileImageSubjectJobFailures } = await import(
      "./jobs/image-subjects.js"
    );
    await reconcileImageSubjectJobFailures(info.engine, info.bookId);
    const { settleFinishedUsage } = await import("./provider-usage.js");
    await settleFinishedUsage(info.engine);
    if (info.pollAbort.signal.aborted) return;
    const pending = info.engine.jobs.pending.findAll();
    if (!pending.ok || pending.value.length === 0) return;
    touchRunner(info);
    providerPollTickHook?.(info.bookId);
    const { pollPendingProviderTasks } = await import("./tools/reconcile-project-work.js");
    await pollPendingProviderTasks(
      info.engine,
      info.bookId,
      {
        signal: info.pollAbort.signal,
        ...(providerPollTimeoutOverrideMs !== undefined
          ? { timeoutMs: providerPollTimeoutOverrideMs }
          : {}),
      },
    );
  } catch (error) {
    if (info.pollAbort.signal.aborted) return;
    logger.warn("provider-poll-failed", { bookId: info.bookId, error });
  } finally {
    info.providerPollInFlight = false;
  }
}

function startProviderPollDriver(info: RunnerInfo): void {
  if (info.providerPollTimer) return;
  info.providerPollTimer = setInterval(() => {
    void tickProviderPoll(info);
  }, providerPollIntervalMs);
  info.providerPollTimer.unref?.();
}

function stopProviderPollDriver(info: RunnerInfo): void {
  if (info.providerPollTimer) {
    clearInterval(info.providerPollTimer);
    info.providerPollTimer = null;
  }
  if (!info.pollAbort.signal.aborted) info.pollAbort.abort();
}

async function awaitProviderPollIdle(
  info: RunnerInfo,
  graceMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + graceMs;
  while (info.providerPollInFlight && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

export function registerJobHandler(
  type: string,
  handler: ServerJobHandler,
): void {
  registerDiagnosticName("jobType", type);
  handlers.set(type, handler);
}

export function extractAssetId(payload: Record<string, unknown>): string | null {
  for (const key of [
    "imgAssetId",
    "vidAssetId",
    "assetId",
    "imageAssetId",
    "audioAssetId",
    "audAssetId",
  ]) {
    const value = payload[key];
    if (typeof value === "string") return value;
  }
  return null;
}

function extractBookId(payload: JobPayload): string {
  const value = payload.bookId;
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("queue payload requires bookId");
  }
  return value;
}

function extractType(payload: JobPayload): string {
  const value = payload.type;
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("queue payload requires type");
  }
  return value;
}

type Orientation = "portrait" | "landscape" | "square";
type ClassifiedJob = { kind: ArtifactWorkKind; orientation?: Orientation };

function jobTypeToAssetWorkKind(
  jobType: string,
  payload: JobPayload,
): ClassifiedJob | null {
  if (
    jobType === "render_project"
    || jobType === "render_qr_outro"
  ) {
    const orientation = payload.orientation;
    const normalized = orientation === "portrait" || orientation === "landscape" || orientation === "square"
      ? orientation
      : undefined;
    return normalized ? { kind: "render", orientation: normalized } : { kind: "render" };
  }
  switch (jobType) {
    case "process_video":
    case "process_image":
    case "inject_first_frame":
    case "burn_watermark":
      return { kind: "process" };
    case "analyze_video":
    case "analyze_keyword_placement":
    case "analyze_alive_captions":
    case "suggest_cuts":
    case "suggest_sfx":
    case "detect_scenes":
      return { kind: "analyze" };
    case "transcribe":
    case "transcribe_video_audio":
      return { kind: "transcribe" };
    case "trim_video":
    case "cut_video_ranges":
      return { kind: "trim" };
    case "crop_video":
    case "crop_image":
    case "zoom_video":
      return { kind: "crop" };
    case "render_captions":
    case "render_graphics":
    case "render_lyric_video":
      return { kind: "render" };
    case "splice_video":
    case "smooth_scene_concat":
      return { kind: "splice" };
    case "reverse_video":
      return { kind: "reverse" };
    case "change_video_speed":
    case "sync_video_to_audio":
      return { kind: "change_speed" };
    case "replace_video_audio":
    case "clean_video_audio":
    case "remove_sound":
    case "audio_mix":
      return { kind: "replace_audio" };
    case "apply_cuts":
      return { kind: "apply_cuts" };
    case "apply_builtin_sfx":
    case "apply_sfx":
      return { kind: "apply_sfx" };
    case "extract_frame":
    case "extract_notebook_frame":
    case "extract_notebook_audio":
    case "extract_audio":
      return { kind: "extract" };
    case "describe_image":
      return { kind: "describe" };
    case "rewrite_script":
      return { kind: "rewrite_script" };
    case "archive_clip":
      return { kind: "archive" };
    case "restore_archive_clip":
      return { kind: "download" };
    case "download_video":
      return { kind: "download" };
    case "complete_kie_task":
      return { kind: "generate" };
    case "isolate_vocals":
      return { kind: "isolate" };
    case "post_to_x":
      return null;
    default:
      return jobType.startsWith("generate_")
        || jobType.startsWith("extend_")
        || jobType.startsWith("upscale_")
        ? { kind: "generate" }
        : null;
  }
}

function providerHandoffKindFor(jobType: string): ArtifactWorkKind | null {
  if (jobType === "isolate_vocals") return "isolate";
  return jobType.startsWith("generate_")
    || jobType.startsWith("extend_")
    || jobType.startsWith("upscale_")
    ? "generate"
    : null;
}

export async function resolveBookEngine(bookId: string): Promise<Engine> {
  const testEngine = testEngines.get(bookId);
  if (testEngine) return testEngine;
  const book = await bookManager.ensure(bookId);
  if (!book.ok) throw new Error(book.error.message);
  return book.value.engine;
}

export async function listBookEngines(
  options: { purpose?: BookEnginePurpose } = {},
): Promise<Engine[]> {
  if (activeTestBookId) {
    const engine = testEngines.get(activeTestBookId);
    return engine ? [engine] : [];
  }
  const purpose = options.purpose ?? "all";
  if (purpose === "scheduled-posts") {
    return (await bookManager.ensureMatching((flags) => flags.hasPendingScheduledPosts))
      .map((book) => book.engine);
  }
  if (purpose === "scheduled-posts-all") {
    return (await bookManager.ensureMatching((flags) => flags.hasScheduledPosts))
      .map((book) => book.engine);
  }
  if (purpose === "post-metrics") {
    return (await bookManager.ensureMatching((flags) => flags.hasPostMetrics))
      .map((book) => book.engine);
  }
  if (purpose === "trending-scheduler") {
    return (await bookManager.ensureMatching((flags) => flags.hasTrendingSchedule))
      .map((book) => book.engine);
  }
  await bookManager.ready();
  return bookManager.openBooks().map((book) => book.engine);
}

function makeWrappedResolver(
  bookId: string,
  engine: Engine,
): (type: string) => JobHandler | null {
  return (type) => {
    const handler = handlers.get(type);
    if (!handler) return null;
    return async (job: Job, queueSignal?: AbortSignal) => withBookContext(
      { bookId, engine, operation: type, jobId: job.operationId,
        ...(job.artifactId ? { artifactId: job.artifactId } : {}),
        ...(typeof job.payload.runId === "string" ? { runId: job.payload.runId } : {}),
        ...(typeof job.payload.generationId === "string" ? { attemptId: job.payload.generationId } : {}),
        ...(typeof job.payload.analysisModel === "string" ? { analysisModel: job.payload.analysisModel } : {}),
        ...(typeof job.payload.model === "string" ? { model: job.payload.model } : {}),
        ...(typeof job.payload.notebookId === "string" ? { notebookId: job.payload.notebookId } : {}),
        ...(typeof job.payload.cellId === "string" ? { cellId: job.payload.cellId }
          : typeof job.payload.producerCellId === "string" ? { cellId: job.payload.producerCellId } : {}) },
      () => runWithJobDeadline(type, async (signal) => {
        const jobSignal = queueSignal
          ? AbortSignal.any([signal, queueSignal])
          : signal;
        const lease: { current: LeaseToken | null } = { current: null };
        let assetFailureHandled = false;
        let heartbeat: ReturnType<typeof setInterval> | null = null;
        const context: JobHandlerContext = {
          jobId: job.id,
          signal: jobSignal,
          setLease(next) {
            const current = lease.current;
            if (!current) {
              lease.current = next;
              return;
            }
            if (current.kind === next.kind) {
              const currentId = current.kind === "owner" ? current.ownerId : current.taskId;
              const nextId = next.kind === "owner" ? next.ownerId : next.taskId;
              if (currentId !== nextId) throw new Error("Cannot replace an active lease");
              return;
            }
            if (current.kind === "owner" && next.kind === "task") {
              lease.current = next;
              return;
            }
            throw new Error("Invalid lease transition");
          },
          getOwnerId() {
            if (lease.current?.kind !== "owner") throw new Error("No active owner lease");
            return lease.current.ownerId;
          },
          markAssetFailureHandled() {
            assetFailureHandled = true;
          },
        };
        const assetId = extractAssetId(job.payload);
        const runnerInfo = runnerByBook.get(bookId);
        if (runnerInfo) {
          runnerInfo.inFlightJobs += 1;
          touchRunner(runnerInfo);
        }
        try {
          const providerKind = providerHandoffKindFor(type);
          if (providerKind && assetId) {
            if (type === "generate_image_subject_edit" && job.attempts > 1) {
              await recoverInterruptedSubjectEditArtifact(engine, assetId);
            }
            const claimed = engine.jobs.artifactWork.begin(assetId, {
              kind: providerKind,
              ownerKind: "job",
              durationMs: 15 * 60_000,
            });
            if (!claimed) throw new Error(`Could not claim local lease for ${assetId}`);
            context.setLease({ kind: "owner", ownerId: claimed.ownerId });
            heartbeat = setInterval(() => {
              if (lease.current?.kind === "owner") {
                engine.jobs.artifactWork.renew(assetId, claimed.ownerId, 60_000);
              }
            }, 20_000);
          }
          const result = await handler(job.payload, context);
          if (assetId && lease.current?.kind === "task") {
            const pending = engine.jobs.pending.read(assetId);
            if (pending.ok && pending.value) {
              await preserveProviderTask(engine, pending.value).catch((error: unknown) => {
                logger.warn("provider-task-record-failed", { bookId, assetId, error });
              });
            }
          }
          if (assetId && lease.current?.kind === "owner") {
            engine.jobs.artifactWork.complete(assetId, lease.current.ownerId);
          }
          return result;
        } catch (cause) {
          const detached = isArtifactDetachedJob(type, job.payload);
          if (assetId && !assetFailureHandled && !detached) {
            await dispatchFailure(engine, assetId, lease.current, cause, job);
          } else {
            // A job that rolled itself back, or one detached from its
            // artifact, owns the artifact's status — it stays clean rather
            // than showing a spurious error. The attempt still belongs in the
            // append-only log, or a failed-then-restored job would leave no
            // record anywhere that it ran.
            await appendDiagnostic(engine, "job-error", {
              jobType: type,
              operationId: job.operationId,
              error: cause,
              jobId: job.id,
              ...(assetId
                ? { assetId, ...(detached ? { detached: true } : { rolledBack: true }) }
                : {}),
              ...(typeof job.payload.bookId === "string"
                ? { bookId: job.payload.bookId }
                : {}),
              ...(typeof job.payload.notebookId === "string"
                ? { notebookId: job.payload.notebookId }
                : {}),
              ...(typeof job.payload.cellId === "string"
                ? { cellId: job.payload.cellId }
                : {}),
              ...(typeof job.payload.runId === "string"
                ? { runId: job.payload.runId }
                : {}),
            });
          }
          throw cause;
        } finally {
          if (heartbeat) clearInterval(heartbeat);
          if (runnerInfo) {
            runnerInfo.inFlightJobs = Math.max(0, runnerInfo.inFlightJobs - 1);
            if (runnerByBook.get(bookId) === runnerInfo) touchRunner(runnerInfo);
          }
        }
      }),
    );
  };
}

export async function recoverInterruptedSubjectEditArtifact(
  engine: Engine,
  artifactId: string,
): Promise<void> {
  const view = engine.jobs.artifactWork.read(artifactId);
  if (!view.ok) throw new Error(view.error.message);
  if (view.value?.status === "working" && view.value.ownerId) {
    const failed = await engine.jobs.artifactWork.fail(
      artifactId,
      view.value.ownerId,
      { message: "Recovering interrupted image subject edit" },
    );
    if (!failed) throw new Error(`Could not release interrupted work for ${artifactId}`);
  }
  const refreshed = engine.jobs.artifactWork.read(artifactId);
  if (!refreshed.ok) throw new Error(refreshed.error.message);
  if (refreshed.value?.status !== "error") return;
  const cleared = await engine.jobs.failures.clear(artifactId);
  if (!cleared.ok) throw new Error(cleared.error.message);
  if (!cleared.value) throw new Error(`Could not clear interrupted work for ${artifactId}`);
}

async function dispatchFailure(
  engine: Engine,
  assetId: string,
  lease: LeaseToken | null,
  cause: unknown,
  job?: Job,
): Promise<void> {
  const model = job?.payload.model ?? job?.payload.modelId;
  const { recordProviderRefusal } = await import("./provider-refusal.js");
  const refusal = await recordProviderRefusal(engine, assetId, cause, typeof model === "string" ? model : undefined);
  const info = refusal ?? { message: cause instanceof Error ? cause.message : String(cause) };
  if (lease?.kind === "owner") {
    await engine.jobs.artifactWork.fail(assetId, lease.ownerId, {
      message: info.message, ...(refusal ? { code: refusal.failCode } : {}),
    });
  } else if (lease?.kind === "task") {
    await engine.jobs.pending.fail(assetId, lease.taskId, info);
  } else {
    await engine.jobs.pending.forceFail(assetId, info);
  }
  await appendDiagnostic(engine, "job-error", {
    assetId,
    error: cause,
    ...(job ? { jobId: job.id, jobType: job.type, operationId: job.operationId } : {}),
  });
}

async function ensureRunner(bookId: string): Promise<RunnerInfo> {
  await ensureJobHandlersLoaded();
  for (;;) {
    assertQueueAcceptingWork(bookId);
    const idleStopping = idleStoppingByBook.get(bookId);
    if (idleStopping) {
      await idleStopping;
      continue;
    }
    const existing = runnerByBook.get(bookId);
    if (existing) {
      touchRunner(existing);
      return existing;
    }
    const starting = startingRunnerByBook.get(bookId);
    if (starting) {
      const info = await starting;
      if (runnerByBook.get(bookId) === info) {
        touchRunner(info);
        return info;
      }
      continue;
    }
    const engine = await resolveBookEngine(bookId);
    await engine.ready;
    assertQueueAcceptingWork(bookId);
    const raced = runnerByBook.get(bookId);
    if (raced) {
      touchRunner(raced);
      return raced;
    }
    const racedStarting = startingRunnerByBook.get(bookId);
    if (racedStarting) {
      const info = await racedStarting;
      if (runnerByBook.get(bookId) === info) {
        touchRunner(info);
        return info;
      }
      continue;
    }
    const pending = createBookRunner(bookId, engine);
    startingRunnerByBook.set(bookId, pending);
    try {
      const info = await pending;
      if (runnerByBook.get(bookId) === info) return info;
    } finally {
      if (startingRunnerByBook.get(bookId) === pending) {
        startingRunnerByBook.delete(bookId);
      }
    }
  }
}

function assertQueueAcceptingWork(bookId: string, runner?: QueueRunner): void {
  if (
    stoppingQueue
    || stoppingRunnerByBook.has(bookId)
    || (runner && runnerByBook.get(bookId)?.runner !== runner)
  ) {
    throw new Error(`Book queue is stopping: ${bookId}`);
  }
}

async function createBookRunner(bookId: string, engine: Engine): Promise<RunnerInfo> {
  await engine.jobs.queue.reap();
  assertQueueAcceptingWork(bookId);
  const runner = engine.jobs.queue.createRunner({
    concurrency: 5,
    pollIntervalMs: currentQueuePollIntervalMs(),
    leaseMs: 10 * 60_000,
    preferredJobTypes: SEARCH_REFERENCE_JOB_TYPES,
    resolveHandler: makeWrappedResolver(bookId, engine),
  });
  const searchRunner = engine.jobs.queue.createRunner({
    concurrency: 1,
    pollIntervalMs: currentQueuePollIntervalMs(),
    jobTypes: SEARCH_REFERENCE_JOB_TYPES,
    resolveHandler: makeWrappedResolver(bookId, engine),
  });
  runner.start();
  searchRunner.start();
  const reaper = engine.jobs.startReaper({ intervalMs: ASSET_REAPER_INTERVAL_MS });
  const info: RunnerInfo = {
    bookId,
    engine,
    runner,
    searchRunner,
    reaper,
    providerPollTimer: null,
    providerPollInFlight: false,
    pollAbort: new AbortController(),
    inFlightJobs: 0,
    lastActivityAt: Date.now(),
    idleTimer: null,
  };
  startProviderPollDriver(info);
  runnerByBook.set(bookId, info);
  scheduleIdleCheck(info);
  return info;
}

async function ensureBookReady(
  payload: JobPayload,
): Promise<RunnerInfo> {
  const bookId = extractBookId(payload);
  for (;;) {
    const info = await ensureRunner(bookId);
    if (runnerByBook.get(bookId) === info) {
      touchRunner(info);
      return info;
    }
    assertQueueAcceptingWork(bookId);
  }
}

/**
 * Jobs that reference an asset without producing or transforming its media.
 * The engine queue marks a job's artifact ready when it completes and errored
 * when it fails, so these stay detached from the artifact row and skip the
 * wrapper's failure dispatch: a post that cannot reach X, or an index run that
 * times out, must never flip a healthy asset into "media failed".
 */
const ARTIFACT_DETACHED_JOB_TYPES: ReadonlySet<string> = new Set([
  "post_to_x",
  "post_deliver",
  "post_prepare_x",
  "post_update",
  "post_link",
  "post_metrics",
  "post_copy",
  "suggest_graphics",
  "graphics_regions",
  "semantic_index",
  "tag_asset",
  "backfill_asset_tags",
  ...SEARCH_REFERENCE_JOB_TYPES,
]);

function isArtifactDetachedJob(type: string, payload: JobPayload): boolean {
  return ARTIFACT_DETACHED_JOB_TYPES.has(type)
    || (type === "extract_audio" && payload.destination != null);
}

const ANALYSIS_JOBS = new Set([
  "analyze_video", "describe_image", "suggest_cuts", "suggest_sfx", "archive_clip", "rewrite_script",
  "translate_transcript", "caption_translation", "caption_line_translation", "caption_regions", "analyze_keyword_placement", "osg_placement", "run_notebook",
  "relayout_notebook", "tag_asset", "graphics_regions", "post_copy", "suggest_graphics",
]);

export function enqueueOptions(jobId: string, payload: JobPayload) {
  const type = extractType(payload);
  const assetId = extractAssetId(payload);
  const classified = assetId ? jobTypeToAssetWorkKind(type, payload) : null;
  const analysisModel = currentBookContext()?.analysisModel;
  const maxAttempts = type === "generate_image_subject_edit"
    ? 2
    : 1;
  return {
    type,
    artifactId: isArtifactDetachedJob(type, payload) ? null : assetId,
    payload: analysisModel && ANALYSIS_JOBS.has(type) ? { ...payload, analysisModel } : payload,
    dedupeKey: jobId,
    maxAttempts,
    artifactWorkKind: classified?.kind ?? null,
    artifactWorkOrientation: classified?.orientation ?? null,
  };
}

export function jobIdForKey(jobKey: string, bookId: string): number | null {
  const entry = jobIdIndex.get(jobKey);
  return entry && entry.bookId === bookId ? entry.internalId : null;
}

function rememberJob(jobId: string, entry: QueueIndexEntry): void {
  jobIdIndex.set(jobId, entry);
  while (jobIdIndex.size > JOB_INDEX_MAX) {
    const oldest = jobIdIndex.keys().next().value;
    if (typeof oldest !== "string") return;
    jobIdIndex.delete(oldest);
  }
}

function mapState(state: JobState): "queued" | "running" | "completed" | "failed" {
  switch (state) {
    case "queued":
      return "queued";
    case "running":
    case "completing":
      return "running";
    case "done":
      return "completed";
    case "failed":
    case "aborted":
      return "failed";
  }
}

export const queue: Queue = {
  waitForStartup(ready: Promise<void>): void {
    maintenanceStartup = ready;
  },
  maintenance<T>(work: () => Promise<T>): Promise<T> {
    if (stoppingQueue) return Promise.reject(new Error("Queue is stopping"));
    const result = maintenanceWork.then(() => maintenanceStartup).then(work);
    maintenanceWork = result.catch(() => undefined);
    return result;
  },
  async enqueue(jobId: string, payload: JobPayload) {
    const info = await ensureBookReady(payload);
    assertQueueAcceptingWork(info.bookId, info.runner);
    const result = info.engine.jobs.queue.enqueue(enqueueOptions(jobId, payload));
    touchRunner(info);
    rememberJob(jobId, { bookId: info.bookId, internalId: result.job.id });
    return result.job;
  },
  async enqueueAndWait<T = unknown>(
    jobId: string,
    payload: JobPayload,
    timeoutMs = 300_000,
  ): Promise<T> {
    const info = await ensureBookReady(payload);
    assertQueueAcceptingWork(info.bookId, info.runner);
    const result = info.engine.jobs.queue.enqueue(enqueueOptions(jobId, payload));
    touchRunner(info);
    rememberJob(jobId, { bookId: info.bookId, internalId: result.job.id });
    return await info.runner.waitFor(result.job.id, timeoutMs) as T;
  },
  async getStatus(jobId: string) {
    const entry = jobIdIndex.get(jobId);
    if (!entry) return null;
    const engine = await resolveBookEngine(entry.bookId);
    const job = engine.jobs.queue.get(entry.internalId);
    if (!job) return null;
    const state = mapState(job.state);
    if (state === "completed" || state === "failed") jobIdIndex.delete(jobId);
    return {
      state,
      ...(job.error ? { error: { message: job.error.message } } : {}),
    };
  },
  async start() {
    await sweepHarCaptures(true);
    harRetentionTimer ??= setInterval(() => { void sweepHarCaptures(); }, 60_000).unref();
    await reconcileQueueOnStartup();
  },
  async startBook(bookId: string) {
    await ensureRunner(bookId);
  },
  async startBookIfPending(bookId: string) {
    return resumeBookPendingWork(bookId);
  },
  async stop() {
    if (harRetentionTimer) clearInterval(harRetentionTimer);
    harRetentionTimer = null;
    if (stoppingQueue) return stoppingQueue;
    const pending = stopQueueRunners();
    stoppingQueue = pending;
    try {
      await pending;
    } finally {
      stoppingQueue = null;
      maintenanceStartup = Promise.resolve();
    }
  },
};

async function stopQueueRunners(): Promise<void> {
  await maintenanceWork;
  await Promise.all([...startingRunnerByBook.values()].map((starting) =>
    starting.catch(() => undefined)));
  await Promise.all([
    ...stoppingRunnerByBook.values(),
    ...idleStoppingByBook.values(),
  ]);
  const infos = [...runnerByBook.values()];
  runnerByBook.clear();
  jobIdIndex.clear();
  for (const info of infos) {
    clearIdleTimer(info);
    stopProviderPollDriver(info);
    info.reaper.stop();
  }
  await Promise.all(infos.map((info) => abortActiveJobs(info, "Queue stopped")));
  await Promise.all([
    ...infos.map((info) => info.runner.stop()),
    ...infos.map((info) => info.searchRunner.stop()),
    ...infos.map((info) => awaitProviderPollIdle(info)),
  ]);
}

async function resumeBookPendingWork(bookId: string): Promise<boolean> {
  const engine = await resolveBookEngine(bookId);
  if (hasOpenChainsValue(engine.settings.get("application.chain-runs.v1"))) {
    const { getAllToolDefs } = await import("./tools/index.js");
    const { resumeOpenChains } = await import("./chain-executor.js");
    const defs = getAllToolDefs(engine);
    resumeOpenChains(
      engine,
      (name) => defs.find((definition) => definition.name === name),
    );
  }
  if (!engineHasActiveWork(engine)) return false;
  await ensureRunner(bookId);
  return true;
}

async function reconcileQueueOnStartup(): Promise<void> {
  await bookManager.prepare();
  const candidateIds = await bookManager.bookIdsWithPendingWork();
  await Promise.all(candidateIds.map((bookId) => resumeBookPendingWork(bookId)));
}

type ActiveBookJob = {
  bookId: string;
  type: string;
  state: string;
};

function isClosedDatabaseError(error: unknown): boolean {
  return error instanceof Error && /database is closed/i.test(error.message);
}

export function listActiveBookJobsForTests(): ActiveBookJob[] {
  const jobs: ActiveBookJob[] = [];
  for (const info of runnerByBook.values()) {
    try {
      const active = info.engine.jobs.queue.list({
        states: ["queued", "running", "completing"],
      });
      for (const job of active) {
        jobs.push({
          bookId: info.bookId,
          type: job.type,
          state: job.state,
        });
      }
    } catch (error) {
      if (isClosedDatabaseError(error)) continue;
      throw error;
    }
  }
  return jobs;
}

export async function abortActiveBookJobsForTests(
  reason = "test cleanup",
): Promise<void> {
  await Promise.all(
    [...runnerByBook.values()].map((info) => abortActiveJobs(info, reason)),
  );
}

export async function pauseBookQueueForTests(bookId: string): Promise<void> {
  if (!testEngines.has(bookId)) throw new Error("Only test book queues may be paused");
  const info = await ensureRunner(bookId);
  clearIdleTimer(info);
  stopProviderPollDriver(info);
  info.reaper.stop();
  await Promise.all([
    info.runner.stop(),
    info.searchRunner.stop(),
    awaitProviderPollIdle(info),
  ]);
}

export async function resumeBookQueueForTests(bookId: string): Promise<void> {
  if (!testEngines.has(bookId)) throw new Error("Only test book queues may be resumed");
  const info = await ensureRunner(bookId);
  info.runner.start();
}

export async function waitForBookQueuesIdleForTests(options: {
  budgetMs?: number;
  fileLabel?: string;
} = {}): Promise<void> {
  const budgetMs = options.budgetMs ?? 12_000;
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (listActiveBookJobsForTests().length === 0) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
  const leftover = listActiveBookJobsForTests();
  if (leftover.length === 0) return;
  const types = leftover.map((job) => job.type).join(", ");
  throw new Error(
    `[test drain] ${options.fileLabel ?? "unknown-file"} still running after ${budgetMs}ms: ${types}`,
  );
}

export async function drainBookQueuesForTests(options: {
  budgetMs?: number;
  fileLabel?: string;
} = {}): Promise<void> {
  try {
    await waitForBookQueuesIdleForTests(options);
  } finally {
    const bookIds = [...new Set([...runnerByBook.keys(), ...testEngines.keys()])];
    await Promise.all(bookIds.map((bookId) => stopBookQueue(bookId)));
    testEngines.clear();
    activeTestBookId = null;
    activeTestRoot = null;
  }
}

async function abortActiveJobs(info: RunnerInfo, reason: string): Promise<void> {
  let active: ReturnType<Engine["jobs"]["queue"]["list"]>;
  try {
    active = info.engine.jobs.queue.list({
      states: ["queued", "running", "completing"],
    });
  } catch (error) {
    if (isClosedDatabaseError(error)) return;
    throw error;
  }
  await Promise.all(active.map(async (job) => {
    try {
      await info.engine.jobs.queue.abort(job.id, reason);
    } catch (error) {
      if (!isClosedDatabaseError(error)) throw error;
    }
  }));
}

export async function stopBookQueue(bookId: string): Promise<void> {
  const stopping = stoppingRunnerByBook.get(bookId);
  if (stopping) return stopping;
  const pending = stopBookRunner(bookId);
  stoppingRunnerByBook.set(bookId, pending);
  try {
    await pending;
  } finally {
    stoppingRunnerByBook.delete(bookId);
  }
}

async function stopBookRunner(bookId: string): Promise<void> {
  await startingRunnerByBook.get(bookId)?.catch(() => undefined);
  await idleStoppingByBook.get(bookId)?.catch(() => undefined);
  const info = runnerByBook.get(bookId);
  if (!info) return;
  runnerByBook.delete(bookId);
  clearIdleTimer(info);
  stopProviderPollDriver(info);
  info.reaper.stop();
  await abortActiveJobs(info, "Book deleted");
  await Promise.all([
    info.runner.stop(),
    info.searchRunner.stop(),
    awaitProviderPollIdle(info),
  ]);
  const pending = info.engine.jobs.pending.findAll();
  if (pending.ok) {
    await Promise.all(pending.value.map((task) => (
      info.engine.jobs.pending.forceFail(task.artifactId, {
        message: "Book deleted",
        failCode: "book_deleted",
      })
    )));
  }
}

export async function waitForBookJob<T = unknown>(
  bookId: string,
  jobId: number,
  timeoutMs = 300_000,
): Promise<T> {
  const { runner } = await ensureBookReady({ bookId });
  return await runner.waitFor(jobId, timeoutMs) as T;
}

export async function waitForJob(
  jobId: string,
  timeoutMs = 300_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let entry = jobIdIndex.get(jobId);
  while (!entry) {
    if (Date.now() >= deadline) {
      throw new Error(`Job ${jobId} timed out after ${timeoutMs}ms`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    entry = jobIdIndex.get(jobId);
  }
  const info = runnerByBook.get(entry.bookId);
  if (info) {
    try {
      await info.runner.waitFor(entry.internalId, Math.max(1, deadline - Date.now()));
    } catch (error) {
      const failed = await queue.getStatus(jobId);
      if (failed?.state === "failed") {
        throw new Error(`Job ${jobId} failed: ${failed.error?.message ?? "unknown"}`);
      }
      throw error;
    }
  }
  const status = await queue.getStatus(jobId);
  if (status?.state === "completed") return;
  if (status?.state === "failed") {
    throw new Error(`Job ${jobId} failed: ${status.error?.message ?? "unknown"}`);
  }
  throw new Error(`Job ${jobId} timed out after ${timeoutMs}ms`);
}

export async function setEngineRoot(
  rootDir: string,
  engine?: Engine,
): Promise<void> {
  const previousRoot = activeTestRoot;
  if (previousRoot && previousRoot !== rootDir) {
    if (activeTestBookId) {
      await stopBookQueue(activeTestBookId);
      testEngines.delete(activeTestBookId);
      activeTestBookId = null;
    }
  }
  const next = engine ?? createEngine({ rootDir, initialBookName: "test-book" });
  await next.ready;
  const bookId = next.book.get().bookId;
  testEngines.set(bookId, next);
  activeTestRoot = rootDir;
  activeTestBookId = bookId;
  await ensureRunner(bookId);
}

export function getEngineRoot(): string {
  if (!activeTestRoot) return bookManager.rootDir;
  return activeTestRoot;
}

export function getActiveEngine(): Engine {
  return activeBookEngine();
}
