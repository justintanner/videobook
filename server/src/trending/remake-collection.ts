import { FalError } from "@apicity/fal";
import { KieError } from "@apicity/kie";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Engine } from "videobook-engine";
import { getApiKey } from "../api-key.js";
import { withBookContext } from "../book-context.js";
import { probeVideo } from "../ffmpeg.js";
import { probeImage } from "../image.js";
import { deriveImageVariants } from "../jobs/process-image.js";
import { processVideoFiles } from "../jobs/process-video.js";
import { describeFalError, falErrorDetail } from "../jobs/_fal-shared.js";
import { withLocalLease } from "../jobs/_lease.js";
import { runGenerateMedia, type GenerateMediaJob } from "../jobs/generate-media.js";
import type { JobHandlerContext } from "../queue.js";
import { FLOW2API_DEFAULT_IMAGE_MODEL, FLOW2API_DEFAULT_VIDEO_MODEL } from "../media/flow2api-config.js";
import { MEDIA_TASK_TYPES, type ProviderOutput } from "../media/adapters/types.js";
import { providerResultUrls } from "../media/complete.js";
import { providerEndpoints } from "../media/endpoints.js";
import { settleFinishedUsage } from "../provider-usage.js";
import { createFal, createKie } from "../usage-providers.js";
import {
  audioProvenanceFields,
  clearStaleAudioArtifacts,
  ensureTakeArtifactSourceAudio,
  parseTrendingRemakeAudioRecord,
  primaryVideoFilePath,
  replaceTakeAudioWithSource,
} from "./remake-audio.js";
import { HEYGEN_R2V_MODEL, NANO_BANANA_3_MODEL, remakeModelSpec, type RemakeModelSpec } from "./remake-config.js";
import type { TrendingRemakeAudioRecord, TrendingRemakeModelId, TrendingRemakeTakeRecord } from "./types.js";

const LOOKUP_HORIZON_MS = 2 * 3_600_000;
const COLLECTION_HORIZON_MS = 48 * 3_600_000;
const MAX_POLL_DELAY_MS = 15 * 60_000;
const COLLECTION_LEASE_MS = 2 * MAX_POLL_DELAY_MS;

export class FinalRemakeResult extends Error {}

export interface CollectionTimingSubject {
  startedAt?: string;
  generationStartedAt?: string;
  providerRequestId?: string;
  pollAttempts?: number;
}

export function takeDeadline(
  subject: CollectionTimingSubject,
  reservedAt?: string,
  requestId?: string,
): number {
  const origin = reservedAt ?? subject.generationStartedAt ?? subject.startedAt;
  const startMs = origin ? Date.parse(origin) : Date.now();
  return startMs + (requestId || subject.providerRequestId ? COLLECTION_HORIZON_MS : LOOKUP_HORIZON_MS);
}

export function collectionFailure(
  subject: CollectionTimingSubject,
  at: Date,
  reason: string,
  reservedAt?: string,
  requestId?: string,
  label = "HeyGen",
): Pick<TrendingRemakeTakeRecord, "stage" | "reason" | "completedAt" | "pollAttempts" | "nextPollAt"> {
  const deadline = takeDeadline(subject, reservedAt, requestId);
  if (at.getTime() >= deadline) {
    const horizon = requestId || subject.providerRequestId ? `48h ${label} collection` : `2h ${label} request lookup`;
    return {
      stage: "failed",
      reason: `${horizon} deadline expired. ${reason}`,
      completedAt: at.toISOString(),
      nextPollAt: undefined,
    };
  }
  const pollAttempts = (subject.pollAttempts ?? 0) + 1;
  const delayMs = Math.min(MAX_POLL_DELAY_MS, 60_000 * 2 ** (pollAttempts - 1));
  return {
    stage: "waiting",
    reason,
    pollAttempts,
    nextPollAt: new Date(Math.min(deadline, at.getTime() + delayMs)).toISOString(),
  };
}

async function downloadVideoBytes(url: string, label: string, signal: AbortSignal): Promise<Buffer> {
  const timeout = AbortSignal.timeout(120_000);
  const response = await fetch(url, { signal: AbortSignal.any([signal, timeout]) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Failed to download ${label} output: ${response.status} ${response.statusText}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) throw new Error(`${label} output download was empty`);
  return bytes;
}

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp"]);

function imageExtensionFor(url: string, contentType: string | null): string {
  try {
    const match = /\.([a-z0-9]{2,5})$/iu.exec(new URL(url).pathname);
    const ext = match?.[1]?.toLowerCase();
    if (ext && IMAGE_EXTENSIONS.has(ext)) return ext === "jpeg" ? ".jpg" : `.${ext}`;
  } catch {
    void 0;
  }
  const subtype = contentType?.split(";")[0]?.split("/")[1]?.toLowerCase();
  if (subtype && IMAGE_EXTENSIONS.has(subtype)) return subtype === "jpeg" ? ".jpg" : `.${subtype}`;
  return ".png";
}

async function downloadImageBytes(url: string, label: string, signal: AbortSignal): Promise<{ bytes: Buffer; extension: string }> {
  const timeout = AbortSignal.timeout(120_000);
  const response = await fetch(url, { signal: AbortSignal.any([signal, timeout]) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Failed to download ${label} output: ${response.status} ${response.statusText}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) throw new Error(`${label} output download was empty`);
  return { bytes, extension: imageExtensionFor(url, response.headers.get("content-type")) };
}

interface TakeInput {
  dayEngine: Engine;
  dayBookId: string;
  model: TrendingRemakeModelId;
  artifactId: string;
  taskId: string;
  workingArtifactId: string;
  characterArtifactId: string;
  sourceImageIds?: readonly string[];
  prompt: string;
  signal: AbortSignal;
}

interface KeyframeInput {
  dayEngine: Engine;
  dayBookId: string;
  artifactId: string;
  taskId: string;
  workingArtifactId: string;
  sourceFrameArtifactId: string;
  characterArtifactId: string;
  prompt: string;
  signal: AbortSignal;
}

async function finishCollectionLease(day: Engine, artifactId: string, taskId: string, label: string): Promise<void> {
  const owner = day.jobs.pending.getOwner(artifactId, taskId);
  if (!owner || !day.jobs.artifactWork.complete(artifactId, owner)) {
    throw new Error(`Could not complete the ${label} work lease`);
  }
  const removed = await day.jobs.pending.delete(artifactId, taskId);
  if (!removed.ok) throw new Error(removed.error.message);
  await settleFinishedUsage(day);
}

async function completeRemakeArtifact(input: TakeInput & { output: ProviderOutput; spec: RemakeModelSpec }): Promise<TrendingRemakeAudioRecord> {
  const { dayEngine, dayBookId, model, artifactId, taskId, output, workingArtifactId, characterArtifactId, sourceImageIds, prompt, signal, spec } = input;
  const bytes = "bytes" in output ? output.bytes : await downloadVideoBytes(output.url, spec.label, signal);
  signal.throwIfAborted();
  const sourceWindowPath = await primaryVideoFilePath(dayEngine, workingArtifactId);
  if (!sourceWindowPath) {
    throw new Error(`Remake source window video missing for ${workingArtifactId}`);
  }
  const scratch = await mkdtemp(join(tmpdir(), "videobook-remake-take-"));
  let audioRecord: TrendingRemakeAudioRecord;
  try {
    const downloadedPath = join(scratch, "provider.mp4");
    const finalPath = join(scratch, "final.mp4");
    await writeFile(downloadedPath, bytes);
    const providerProbe = await probeVideo(downloadedPath, { signal });
    if (!providerProbe.videoCodec || providerProbe.width <= 0 || providerProbe.height <= 0 || providerProbe.duration <= 0) {
      throw new Error(`${spec.label} output video is unusable`);
    }
    const replaced = await replaceTakeAudioWithSource({
      takeVideoPath: downloadedPath,
      sourceWindowPath,
      outputPath: finalPath,
      signal,
    });
    signal.throwIfAborted();
    const written = await dayEngine.files.writeFromPath(artifactId, "original.mp4", finalPath);
    if (!written.ok) throw new Error(written.error.message);
    audioRecord = {
      source: "source-window",
      sourceArtifactId: workingArtifactId,
      hasAudio: replaced.hasAudio,
      fit: replaced.fit,
      takeDurationSeconds: replaced.takeDurationSeconds,
      sourceAudioDurationSeconds: replaced.sourceAudioDurationSeconds,
      replacedAt: new Date().toISOString(),
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  await clearStaleAudioArtifacts(dayEngine, artifactId);
  const manifest = await dayEngine.files.manifest(artifactId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  const videoPath = join(manifest.value.path, "original.mp4");
  await processVideoFiles(dayEngine, {
    type: "process_video",
    videoPath,
    assetId: artifactId,
    assetDir: manifest.value.path,
    bookId: dayBookId,
    provenance: {
      model,
      prompt,
      source_videos: [workingArtifactId],
      source_images: sourceImageIds ? [...sourceImageIds] : [characterArtifactId],
      ...audioProvenanceFields(audioRecord),
      ...(output.url ? { download_url: output.url } : {}),
      generated_at: new Date().toISOString(),
      transcribe: false,
    },
    skipDownstreamJobs: true,
    skipAssetTagging: true,
  }, signal);
  const receipt = await dayEngine.metadata.artifacts.write(artifactId, "trending-remake-completed", {
    taskId,
    audio: audioRecord,
  });
  if (!receipt.ok) throw new Error(receipt.error.message);
  return audioRecord;
}

export async function failPendingTake(
  dayEngine: Engine,
  artifactId: string,
  taskId: string | undefined,
  message: string,
): Promise<void> {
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

async function ensureCollectionLease(
  day: Engine,
  artifactId: string,
  taskId: string,
  spec: RemakeModelSpec,
): Promise<void> {
  const work = day.jobs.artifactWork.read(artifactId);
  if (!work.ok) throw new Error(work.error.message);
  const pending = day.jobs.pending.read(artifactId);
  if (!pending.ok) throw new Error(pending.error.message);
  if (pending.value && pending.value.taskId !== taskId) {
    throw new Error(`Another task owns the ${spec.label} artifact`);
  }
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
    kind: "generate",
    ownerKind: "job",
    durationMs: COLLECTION_LEASE_MS,
  })?.ownerId;
  if (!ownerId || !day.jobs.artifactWork.renew(artifactId, ownerId, COLLECTION_LEASE_MS)) {
    throw new Error("Cannot recover the generation lease");
  }
  if (pending.value?.ownerId === ownerId) return;
  if (pending.value) {
    const removed = await day.jobs.pending.delete(artifactId, taskId);
    if (!removed.ok) throw new Error(removed.error.message);
  }
  const taskType = spec.provider === "kie" ? MEDIA_TASK_TYPES.kie : MEDIA_TASK_TYPES.fal;
  const restored = await day.jobs.pending.write({
    artifactId,
    taskId,
    taskType,
    meta: pending.value?.meta ?? {
      trendingRemake: true,
      model: spec.id,
      ...(spec.provider === "fal" ? { falEndpointId: spec.apiId } : {}),
    },
  }, ownerId);
  if (!restored.ok || !restored.value) throw new Error(`Cannot restore the pending ${spec.label} take`);
}

async function readCollectionReceipt(
  day: Engine,
  artifactId: string,
  taskId: string,
): Promise<{ taskId: string; audio: TrendingRemakeAudioRecord | null } | null> {
  const receipt = await day.metadata.artifacts.read<{ taskId?: unknown; audio?: unknown }>(artifactId, "trending-remake-completed");
  if (!receipt.ok || receipt.value?.taskId !== taskId) return null;
  return { taskId, audio: parseTrendingRemakeAudioRecord(receipt.value.audio) };
}

export async function collectionRecorded(day: Engine, artifactId: string, taskId: string): Promise<boolean> {
  return (await readCollectionReceipt(day, artifactId, taskId)) !== null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function extractKieVideoUrl(resultJson: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(resultJson);
  } catch {
    return undefined;
  }
  const root = asRecord(parsed);
  if (!root) return undefined;
  const nested = [root, asRecord(root.resultObject), asRecord(root.result)].filter((entry): entry is Record<string, unknown> => entry !== null);
  for (const container of nested) {
    const urls = providerResultUrls([], {
      video: container.video,
      videos: container.videos,
      video_url: container.video_url,
      resultUrls: container.resultUrls ?? container.result_urls,
    });
    const valid = urls.find((url) => URL.canParse(url) && /^https?:\/\//iu.test(url));
    if (valid) return valid;
  }
  return undefined;
}

function extractKieImageUrl(resultJson: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(resultJson);
  } catch {
    return undefined;
  }
  const root = asRecord(parsed);
  if (!root) return undefined;
  const nested = [root, asRecord(root.resultObject), asRecord(root.result)].filter((entry): entry is Record<string, unknown> => entry !== null);
  for (const container of nested) {
    const urls = providerResultUrls([], {
      image: container.image,
      images: container.images,
      image_url: container.image_url,
      resultUrls: container.resultUrls ?? container.result_urls,
    });
    const valid = urls.find((url) => URL.canParse(url) && /^https?:\/\//iu.test(url));
    if (valid) return valid;
  }
  return undefined;
}

async function ensureKeyframeCollectionLease(
  day: Engine,
  artifactId: string,
  taskId: string,
): Promise<void> {
  const work = day.jobs.artifactWork.read(artifactId);
  if (!work.ok) throw new Error(work.error.message);
  const pending = day.jobs.pending.read(artifactId);
  if (!pending.ok) throw new Error(pending.error.message);
  if (pending.value && pending.value.taskId !== taskId) {
    throw new Error("Another task owns the Nano Banana 3 keyframe artifact");
  }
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
    kind: "generate",
    ownerKind: "job",
    durationMs: COLLECTION_LEASE_MS,
  })?.ownerId;
  if (!ownerId || !day.jobs.artifactWork.renew(artifactId, ownerId, COLLECTION_LEASE_MS)) {
    throw new Error("Cannot recover the keyframe generation lease");
  }
  if (pending.value?.ownerId === ownerId) return;
  if (pending.value) {
    const removed = await day.jobs.pending.delete(artifactId, taskId);
    if (!removed.ok) throw new Error(removed.error.message);
  }
  const restored = await day.jobs.pending.write({
    artifactId,
    taskId,
    taskType: MEDIA_TASK_TYPES.kie,
    meta: pending.value?.meta ?? {
      trendingRemake: true,
      media: "image",
      model: NANO_BANANA_3_MODEL,
    },
  }, ownerId);
  if (!restored.ok || !restored.value) throw new Error("Cannot restore the pending Nano Banana 3 keyframe");
}

async function pollKieKeyframe(
  input: KeyframeInput & { pollIntervalMs: number; pollTimeoutMs: number },
): Promise<string> {
  const { dayEngine, dayBookId, artifactId, taskId, signal } = input;
  const apiKey = getApiKey("KIE_API_KEY");
  if (!apiKey) throw new Error("KIE_API_KEY is not set");
  const baseURL = providerEndpoints().kieBaseURL;
  const provider = createKie({ apiKey, timeout: 30_000, ...(baseURL ? { baseURL } : {}) });
  const ctx = { bookId: dayBookId, engine: dayEngine, operation: "generate_media", artifactId, model: NANO_BANANA_3_MODEL };
  const deadline = Date.now() + input.pollTimeoutMs;
  let interval = input.pollIntervalMs;
  while (true) {
    signal.throwIfAborted();
    const info = await withBookContext(ctx, () => provider.get.api.v1.jobs.recordInfo(taskId)).catch((error: unknown) => {
      if (error instanceof KieError && error.status === 422) throw new FinalRemakeResult(error.message);
      throw error;
    });
    const state = info.data?.state?.toLowerCase();
    if (state === "success") {
      const imageUrl = info.data?.resultJson ? extractKieImageUrl(info.data.resultJson) : undefined;
      if (!imageUrl) {
        throw new FinalRemakeResult("Nano Banana 3 completed without a usable output image URL");
      }
      return imageUrl;
    }
    if (state === "fail" || state === "failed") {
      const detail = info.data?.failMsg || info.data?.failCode || "Nano Banana 3 generation failed";
      throw new FinalRemakeResult(detail);
    }
    if (Date.now() + interval >= deadline) throw new Error("Waiting for the submitted Nano Banana 3 generation");
    await delay(interval, undefined, { signal });
    interval = Math.min(MAX_POLL_DELAY_MS, interval * 2);
    await ensureKeyframeCollectionLease(dayEngine, artifactId, taskId);
  }
}

async function completeRemakeKeyframeArtifact(input: KeyframeInput & {
  output: ProviderOutput;
  model: typeof NANO_BANANA_3_MODEL | typeof FLOW2API_DEFAULT_IMAGE_MODEL;
}): Promise<void> {
  const { dayEngine, dayBookId, artifactId, taskId, output, workingArtifactId, sourceFrameArtifactId, characterArtifactId, prompt, signal } = input;
  const downloaded = "bytes" in output
    ? { bytes: output.bytes, extension: imageExtensionFor("", `image/${output.extension}`) }
    : await downloadImageBytes(output.url, "Nano Banana 3", signal);
  signal.throwIfAborted();
  let dims: { width: number; height: number };
  try {
    dims = await probeImage(downloaded.bytes);
  } catch {
    throw new Error("Nano Banana 3 output image is unusable");
  }
  if (dims.width <= 0 || dims.height <= 0) {
    throw new Error("Nano Banana 3 output image is unusable");
  }
  const written = await dayEngine.files.write(artifactId, `original${downloaded.extension}`, downloaded.bytes);
  if (!written.ok) throw new Error(written.error.message);
  await deriveImageVariants(dayEngine, {
    assetId: artifactId,
    bookId: dayBookId,
    extension: downloaded.extension,
    provenance: {
      model: input.model,
      prompt,
      source_images: [sourceFrameArtifactId, characterArtifactId],
      source_videos: [workingArtifactId],
      ...(output.url ? { download_url: output.url } : {}),
      generated_at: new Date().toISOString(),
    },
    skipDownstreamJobs: true,
  });
  const receipt = await dayEngine.metadata.artifacts.write(artifactId, "trending-remake-completed", { taskId });
  if (!receipt.ok) throw new Error(receipt.error.message);
}

export async function pollAndCompleteKeyframe(input: KeyframeInput & {
  pollIntervalMs: number;
  pollTimeoutMs: number;
}): Promise<void> {
  const { dayEngine, artifactId, taskId } = input;
  const pending = dayEngine.jobs.pending.read(artifactId);
  if (!pending.ok) throw new Error(pending.error.message);
  if (pending.value?.completing && dayEngine.jobs.queue.list({
    type: "complete_kie_task",
    states: ["queued", "running", "completing"],
    artifactId,
  }).some((job) => job.payload.taskId === taskId)) {
    throw new Error("Collecting the submitted keyframe");
  }

  await ensureKeyframeCollectionLease(dayEngine, artifactId, taskId);
  const recorded = await readCollectionReceipt(dayEngine, artifactId, taskId);
  if (recorded) {
    await finishCollectionLease(dayEngine, artifactId, taskId, "Nano Banana 3");
    return;
  }

  const imageUrl = await pollKieKeyframe(input);
  await completeRemakeKeyframeArtifact({ ...input, output: { url: imageUrl }, model: NANO_BANANA_3_MODEL });
  await finishCollectionLease(dayEngine, artifactId, taskId, "Nano Banana 3");
}

async function pollFalTake(
  input: TakeInput & { spec: RemakeModelSpec; pollIntervalMs: number; pollTimeoutMs: number },
): Promise<string> {
  const { dayEngine, dayBookId, artifactId, taskId, signal, spec } = input;
  const apiKey = getApiKey("FAL_API_KEY");
  if (!apiKey) throw new Error("FAL_API_KEY is not set");
  const queueBaseURL = providerEndpoints().falQueueBaseURL;
  const provider = createFal({ apiKey, timeout: 30_000, ...(queueBaseURL ? { queueBaseURL } : {}) });
  const request = { endpoint_id: spec.namespace ?? spec.apiId, request_id: taskId };
  const ctx = { bookId: dayBookId, engine: dayEngine, operation: "generate_media", artifactId, model: spec.id };
  const deadline = Date.now() + input.pollTimeoutMs;
  let interval = input.pollIntervalMs;
  while (true) {
    signal.throwIfAborted();
    const status = await withBookContext(ctx, () => provider.v1.queue.status(request, signal));
    if (status.status === "COMPLETED") {
      if (status.error) throw new FinalRemakeResult(status.error);
      const result = await withBookContext(ctx, () => provider.v1.queue.result(request, signal)).catch((error: unknown) => {
        if (error instanceof FalError && error.status === 422) throw new FinalRemakeResult(describeFalError(error));
        throw error;
      });
      const videoUrl = providerResultUrls([], {
        video: result?.video,
        videos: result?.videos,
        video_url: result?.video_url,
        resultUrls: result?.resultUrls,
      }).find((url) => URL.canParse(url) && /^https?:\/\//iu.test(url));
      if (!videoUrl) {
        const detail = typeof result?.error === "string" ? result.error : falErrorDetail(result);
        throw new FinalRemakeResult(detail || `${spec.label} completed without a usable output video URL`);
      }
      return videoUrl;
    }
    if (Date.now() + interval >= deadline) throw new Error(`Waiting for the submitted ${spec.label} generation`);
    await delay(interval, undefined, { signal });
    interval = Math.min(MAX_POLL_DELAY_MS, interval * 2);
    await ensureCollectionLease(dayEngine, artifactId, taskId, spec);
  }
}

async function pollKieTake(
  input: TakeInput & { spec: RemakeModelSpec; pollIntervalMs: number; pollTimeoutMs: number },
): Promise<string> {
  const { dayEngine, dayBookId, artifactId, taskId, signal, spec } = input;
  const apiKey = getApiKey("KIE_API_KEY");
  if (!apiKey) throw new Error("KIE_API_KEY is not set");
  const baseURL = providerEndpoints().kieBaseURL;
  const provider = createKie({ apiKey, timeout: 30_000, ...(baseURL ? { baseURL } : {}) });
  const ctx = { bookId: dayBookId, engine: dayEngine, operation: "generate_media", artifactId, model: spec.id };
  const deadline = Date.now() + input.pollTimeoutMs;
  let interval = input.pollIntervalMs;
  while (true) {
    signal.throwIfAborted();
    const info = await withBookContext(ctx, () => provider.get.api.v1.jobs.recordInfo(taskId)).catch((error: unknown) => {
      if (error instanceof KieError && error.status === 422) throw new FinalRemakeResult(error.message);
      throw error;
    });
    const state = info.data?.state?.toLowerCase();
    if (state === "success") {
      const videoUrl = info.data?.resultJson ? extractKieVideoUrl(info.data.resultJson) : undefined;
      if (!videoUrl) {
        throw new FinalRemakeResult(`${spec.label} completed without a usable output video URL`);
      }
      return videoUrl;
    }
    if (state === "fail" || state === "failed") {
      const detail = info.data?.failMsg || info.data?.failCode || `${spec.label} generation failed`;
      throw new FinalRemakeResult(detail);
    }
    if (Date.now() + interval >= deadline) throw new Error(`Waiting for the submitted ${spec.label} generation`);
    await delay(interval, undefined, { signal });
    interval = Math.min(MAX_POLL_DELAY_MS, interval * 2);
    await ensureCollectionLease(dayEngine, artifactId, taskId, spec);
  }
}

export async function pollAndCompleteTake(input: TakeInput & {
  pollIntervalMs: number;
  pollTimeoutMs: number;
}): Promise<TrendingRemakeAudioRecord> {
  const { dayEngine, artifactId, taskId } = input;
  const spec = remakeModelSpec(input.model ?? HEYGEN_R2V_MODEL);
  const pending = dayEngine.jobs.pending.read(artifactId);
  if (!pending.ok) throw new Error(pending.error.message);
  if (pending.value?.completing && dayEngine.jobs.queue.list({
    type: "complete_kie_task",
    states: ["queued", "running", "completing"],
    artifactId,
  }).some((job) => job.payload.taskId === taskId)) {
    throw new Error("Collecting the submitted take");
  }

  if (spec.provider === "flow2api") {
    const receipt = await readCollectionReceipt(dayEngine, artifactId, taskId);
    if (!receipt?.audio) throw new FinalRemakeResult("Flow2API did not finish saving this take. The attempt will not be repeated.");
    return receipt.audio;
  }
  await ensureCollectionLease(dayEngine, artifactId, taskId, spec);
  const recorded = await readCollectionReceipt(dayEngine, artifactId, taskId);
  if (recorded) {
    let audio = recorded.audio;
    if (!audio) {
      audio = await ensureTakeArtifactSourceAudio({
        dayEngine,
        dayBookId: input.dayBookId,
        artifactId,
        workingArtifactId: input.workingArtifactId,
        signal: input.signal,
      });
      const updated = await dayEngine.metadata.artifacts.write(artifactId, "trending-remake-completed", { taskId, audio });
      if (!updated.ok) throw new Error(updated.error.message);
    }
    await finishCollectionLease(dayEngine, artifactId, taskId, spec.label);
    return audio;
  }

  const videoUrl = spec.provider === "kie"
    ? await pollKieTake({ ...input, spec })
    : await pollFalTake({ ...input, spec });
  const audio = await completeRemakeArtifact({ ...input, spec, output: { url: videoUrl } });
  await finishCollectionLease(dayEngine, artifactId, taskId, spec.label);
  return audio;
}

export async function generateFlowRemake(
  dayEngine: Engine,
  job: GenerateMediaJob,
  ctx: JobHandlerContext,
  workingArtifactId: string,
  prompt: string,
  accepted: (taskId: string) => void,
): Promise<Record<string, unknown>> {
  const { model, bookId: dayBookId, assetId: artifactId } = job;
  const [reference, characterArtifactId] = job.refs.image ?? [];
  if (!reference || !characterArtifactId || (model !== FLOW2API_DEFAULT_IMAGE_MODEL && model !== FLOW2API_DEFAULT_VIDEO_MODEL)) {
    throw new Error("Expected a Flow2API remake with a scene and character reference");
  }
  return withLocalLease(dayEngine, artifactId, ctx, "generate", () =>
    runGenerateMedia(dayEngine, job, ctx, async (taskId, output) => {
      accepted(taskId);
      const common = { dayEngine, dayBookId, artifactId, taskId, output, workingArtifactId, characterArtifactId, prompt, signal: ctx.signal };
      if (model === FLOW2API_DEFAULT_IMAGE_MODEL) {
        return completeRemakeKeyframeArtifact({ ...common, model, sourceFrameArtifactId: reference });
      }
      await completeRemakeArtifact({ ...common, model, spec: remakeModelSpec(model), sourceImageIds: job.refs.image });
    }),
  );
}
