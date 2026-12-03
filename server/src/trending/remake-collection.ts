import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { Engine } from "videobook-engine";
import { getApiKey } from "../api-key.js";
import { withBookContext } from "../book-context.js";
import { probeVideo } from "../ffmpeg.js";
import { processVideoFiles } from "../jobs/process-video.js";
import { MEDIA_TASK_TYPES } from "../media/adapters/types.js";
import { providerResultUrls } from "../media/complete.js";
import { providerEndpoints } from "../media/endpoints.js";
import { settleFinishedUsage } from "../provider-usage.js";
import { createFal } from "../usage-providers.js";
import { HEYGEN_R2V_ENDPOINT, HEYGEN_R2V_MODEL, HEYGEN_R2V_NAMESPACE } from "./remake-config.js";
import type { TrendingRemakeRecord } from "./types.js";

const HISTORY_MARGIN_MS = 5 * 60_000;
const LOOKUP_HORIZON_MS = 2 * 3_600_000;
const COLLECTION_HORIZON_MS = 48 * 3_600_000;
const MAX_POLL_DELAY_MS = 15 * 60_000;
const COLLECTION_LEASE_MS = 2 * MAX_POLL_DELAY_MS;

export function takeDeadline(record: TrendingRemakeRecord, reservedAt?: string, requestId?: string): number {
  return Date.parse(reservedAt ?? record.generationStartedAt ?? record.startedAt)
    + (requestId || record.providerRequestId ? COLLECTION_HORIZON_MS : LOOKUP_HORIZON_MS);
}

export function collectionFailure(record: TrendingRemakeRecord, at: Date, reason: string, reservedAt?: string, requestId?: string): Partial<TrendingRemakeRecord> {
  const deadline = takeDeadline(record, reservedAt, requestId);
  if (at.getTime() >= deadline) {
    const horizon = requestId || record.providerRequestId ? "48h HeyGen collection" : "2h HeyGen request lookup";
    return { stage: "failed", reason: `${horizon} deadline expired. ${reason}`, completedAt: at.toISOString(), nextPollAt: undefined };
  }
  const pollAttempts = (record.pollAttempts ?? 0) + 1;
  const delayMs = Math.min(MAX_POLL_DELAY_MS, 60_000 * 2 ** (pollAttempts - 1));
  return { stage: "waiting", reason, freeStepFailures: undefined, pollAttempts,
    nextPollAt: new Date(Math.min(deadline, at.getTime() + delayMs)).toISOString() };
}

async function downloadVideoBytes(url: string, signal: AbortSignal): Promise<Buffer> {
  const timeout = AbortSignal.timeout(120_000);
  const response = await fetch(url, { signal: AbortSignal.any([signal, timeout]) });
  if (!response.ok) {
    await response.body?.cancel();
    const message = `Failed to download HeyGen output: ${response.status} ${response.statusText}`;
    throw new Error(message);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) throw new Error("HeyGen output download was empty");
  return bytes;
}

interface TakeInput {
  dayEngine: Engine;
  dayBookId: string;
  artifactId: string;
  taskId: string;
  workingArtifactId: string;
  characterArtifactId: string;
  prompt: string;
  signal: AbortSignal;
}

async function completeHeygenArtifact(input: TakeInput & { videoUrl: string }): Promise<void> {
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
  const receipt = await dayEngine.metadata.artifacts.write(artifactId, "trending-remake-completed", { taskId });
  if (!receipt.ok) throw new Error(receipt.error.message);
  await finishCollectionLease(dayEngine, artifactId, taskId);
}

async function finishCollectionLease(day: Engine, artifactId: string, taskId: string): Promise<void> {
  const owner = day.jobs.pending.getOwner(artifactId, taskId);
  if (!owner || !day.jobs.artifactWork.complete(artifactId, owner)) throw new Error("Could not complete the HeyGen work lease");
  const removed = await day.jobs.pending.delete(artifactId, taskId);
  if (!removed.ok) throw new Error(removed.error.message);
  await settleFinishedUsage(day);
}

export async function failPendingHeygen(dayEngine: Engine, artifactId: string, taskId: string | undefined, message: string): Promise<void> {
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

export async function recoverRequestId(day: Engine, artifactId: string, since: string, signal: AbortSignal): Promise<string | undefined> {
  const stored = await day.metadata.artifacts.read<{ input: Record<string, unknown> }>(artifactId, "generation-payload");
  if (!stored.ok || !stored.value?.input) throw new Error("Missing saved HeyGen request payload");
  const apiKey = getApiKey("FAL_API_KEY");
  if (!apiKey) throw new Error("FAL_API_KEY is not set");
  const provider = createFal({ apiKey, baseURL: providerEndpoints().falBaseURL, timeout: 30_000 });
  let cursor: string | undefined;
  const reservedAt = Date.parse(since);
  const start = new Date(reservedAt - HISTORY_MARGIN_MS).toISOString();
  const cursors = new Set<string>();
  const matches = new Set<string>();
  do {
    const result = await provider.get.v1.models.requests.byEndpoint({
      endpoint_id: HEYGEN_R2V_ENDPOINT, expand: ["payloads"], start, cursor,
    }, signal);
    for (const item of result.items) {
      const sentAt = Date.parse(item.sent_at);
      if (item.endpoint_id === HEYGEN_R2V_ENDPOINT && Math.abs(sentAt - reservedAt) <= HISTORY_MARGIN_MS
        && isDeepStrictEqual(item.json_input, stored.value.input)) {
        matches.add(item.request_id);
        if (matches.size > 1) throw new Error("Ambiguous HeyGen request history: multiple requests match the reserved payload");
      }
    }
    cursor = result.next_cursor ?? undefined;
    if (cursor && cursors.has(cursor)) throw new Error("Repeated cursor in HeyGen request history");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return matches.values().next().value;
}

async function ensureCollectionLease(day: Engine, artifactId: string, taskId: string): Promise<void> {
  const work = day.jobs.artifactWork.read(artifactId);
  if (!work.ok) throw new Error(work.error.message);
  const pending = day.jobs.pending.read(artifactId);
  if (!pending.ok) throw new Error(pending.error.message);
  if (pending.value && pending.value.taskId !== taskId) throw new Error("Another task owns the HeyGen artifact");
  if (work.value?.status === "error") {
    const error = work.value.meta.error;
    if (error?.code === "LEASE_EXPIRED") {
      const failure = await day.jobs.failures.write(artifactId, { message: error.message, failCode: error.code });
      if (!failure.ok) throw new Error(failure.error.message);
    }
    const cleared = await day.jobs.failures.clear(artifactId);
    if (!cleared.ok) throw new Error(cleared.error.message);
  }
  const ownerId = work.value?.ownerId ?? day.jobs.artifactWork.begin(artifactId, {
    kind: "generate", ownerKind: "job", durationMs: COLLECTION_LEASE_MS,
  })?.ownerId;
  if (!ownerId || !day.jobs.artifactWork.renew(artifactId, ownerId, COLLECTION_LEASE_MS)) throw new Error("Cannot recover the generation lease");
  if (pending.value?.ownerId === ownerId) return;
  if (pending.value) {
    const removed = await day.jobs.pending.delete(artifactId, taskId);
    if (!removed.ok) throw new Error(removed.error.message);
  }
  const restored = await day.jobs.pending.write({ artifactId, taskId, taskType: MEDIA_TASK_TYPES.fal,
    meta: pending.value?.meta ?? { trendingRemake: true, model: HEYGEN_R2V_MODEL, falEndpointId: HEYGEN_R2V_ENDPOINT },
  }, ownerId);
  if (!restored.ok || !restored.value) throw new Error("Cannot restore the pending HeyGen take");
}

export async function collectionRecorded(day: Engine, artifactId: string, taskId: string): Promise<boolean> {
  const receipt = await day.metadata.artifacts.read<{ taskId: string }>(artifactId, "trending-remake-completed");
  return receipt.ok && receipt.value?.taskId === taskId;
}

export async function pollAndCompleteHeygen(input: TakeInput & {
  pollIntervalMs: number;
  pollTimeoutMs: number;
}): Promise<void> {
  const { dayEngine, dayBookId, artifactId, taskId, signal } = input;
  const pending = dayEngine.jobs.pending.read(artifactId);
  if (!pending.ok) throw new Error(pending.error.message);
  if (pending.value?.completing && dayEngine.jobs.queue.list({
    type: "complete_kie_task", states: ["queued", "running", "completing"], artifactId,
  }).some((job) => job.payload.taskId === taskId)) throw new Error("Collecting the submitted take");

  await ensureCollectionLease(dayEngine, artifactId, taskId);
  if (await collectionRecorded(dayEngine, artifactId, taskId)) {
    await finishCollectionLease(dayEngine, artifactId, taskId);
    return;
  }
  const apiKey = getApiKey("FAL_API_KEY");
  if (!apiKey) throw new Error("FAL_API_KEY is not set");
  const queueBaseURL = providerEndpoints().falQueueBaseURL;
  const provider = createFal({ apiKey, timeout: 30_000, ...(queueBaseURL ? { queueBaseURL } : {}) });
  const request = { endpoint_id: HEYGEN_R2V_NAMESPACE, request_id: taskId };
  const ctx = { bookId: dayBookId, engine: dayEngine, operation: "generate_media", artifactId, model: HEYGEN_R2V_MODEL };
  const deadline = Date.now() + input.pollTimeoutMs;
  let interval = input.pollIntervalMs;
  while (true) {
    signal.throwIfAborted();
    const status = await withBookContext(ctx, () => provider.v1.queue.status(request, signal));
    if (status.status === "COMPLETED") {
      if (status.error) throw new Error(status.error);
      const result = await withBookContext(ctx, () => provider.v1.queue.result(request, signal));
      const [videoUrl] = providerResultUrls([], result);
      if (!videoUrl) throw new Error("HeyGen completed without an output video URL");
      await completeHeygenArtifact({ ...input, videoUrl });
      return;
    }
    if (Date.now() + interval >= deadline) throw new Error("Waiting for the submitted HeyGen generation");
    await delay(interval, undefined, { signal });
    interval = Math.min(MAX_POLL_DELAY_MS, interval * 2);
    await ensureCollectionLease(dayEngine, artifactId, taskId);
  }
}
