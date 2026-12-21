import { join } from "node:path";
import type { Engine } from "videobook-engine";
import { findVideoFile } from "videobook-engine";
import { z } from "zod";
import { readArtifactJson, runSidecarAnalysis } from "../analysis-sidecars.js";
import type { SidecarInput } from "../analysis-sidecars.js";
import { requireApiKey } from "../api-key.js";
import { probeVideo } from "../ffmpeg.js";
import { LIVE_REVIEW_MODEL, liveReviewQuotedSeconds, reviewVideoLive } from "../live-video-review.js";
import type { LiveReviewBill } from "../live-video-review.js";
import { liveStreamFps } from "../live-video-stream.js";
import { recordLiveSessionUsage } from "../provider-usage.js";
import { registerJobHandler } from "../queue.js";
import { LIVE_REVIEW, liveReviewRecord } from "../vision-components.js";

type WatchVideoPayload = {
  type: "watch_video";
  bookId: string;
  sourceAssetId: string;
  question: string;
  startSeconds: number;
  durationSeconds: number;
  force?: boolean;
};

export interface WatchedVideoFile {
  artifactId: string;
  path: string;
  objectHash: string;
}

const liveReviewSchema = z.object({
  model: z.string(),
  question: z.string(),
  startSeconds: z.number(),
  durationSeconds: z.number(),
  answer: z.string(),
  saidDuringClip: z.string(),
  heard: z.string(),
  sessionId: z.string(),
  billedSeconds: z.number(),
  costUsd: z.number().nullable(),
  reviewedAt: z.string(),
});

export type LiveReviewDocument = z.infer<typeof liveReviewSchema>;

export async function watchedVideoFile(engine: Engine, artifactId: string): Promise<WatchedVideoFile> {
  const manifest = await engine.files.manifest(artifactId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  const file = findVideoFile(manifest.value.files);
  if (!file) throw new Error(`${artifactId} has no video file yet; wait for its generation or processing to finish before watching it`);
  return { artifactId, path: join(manifest.value.path, file.name), objectHash: file.objectHash };
}

export async function readLiveReview(engine: Engine, artifactId: string): Promise<LiveReviewDocument | null> {
  const parsed = liveReviewSchema.safeParse(await readArtifactJson(engine, artifactId, LIVE_REVIEW.sidecar));
  return parsed.success ? parsed.data : null;
}

async function currentRecord(engine: Engine, job: WatchVideoPayload): Promise<SidecarInput> {
  const file = await watchedVideoFile(engine, job.sourceAssetId);
  return liveReviewRecord(file.artifactId, file.objectHash, {
    model: LIVE_REVIEW_MODEL, question: job.question, startSeconds: job.startSeconds, durationSeconds: job.durationSeconds,
  });
}

async function review(engine: Engine, job: WatchVideoPayload, signal: AbortSignal): Promise<LiveReviewDocument> {
  const apiKey = requireApiKey("OPENAI_API_KEY");
  const file = await watchedVideoFile(engine, job.sourceAssetId);
  const probe = await probeVideo(file.path, { signal });
  let costUsd: number | null = null;
  const bill = (session: LiveReviewBill): void => {
    costUsd = recordLiveSessionUsage(engine, {
      model: LIVE_REVIEW_MODEL, sessionId: session.sessionId, billedSeconds: session.billedSeconds, videoSeconds: session.billedSeconds,
      quotedSeconds: liveReviewQuotedSeconds(job.durationSeconds), artifactId: file.artifactId,
    });
  };
  const result = await reviewVideoLive({
    apiKey, path: file.path, question: job.question, startSeconds: job.startSeconds, durationSeconds: job.durationSeconds,
    fps: liveStreamFps(probe.fps), hasAudio: probe.hasAudio, signal, onBilled: bill,
  });
  return {
    model: result.model, question: job.question, startSeconds: job.startSeconds, durationSeconds: job.durationSeconds,
    answer: result.answer, saidDuringClip: result.saidDuringClip, heard: result.heard,
    sessionId: result.sessionId, billedSeconds: result.billedSeconds, costUsd, reviewedAt: new Date().toISOString(),
  };
}

async function watchVideo(engine: Engine, job: WatchVideoPayload, signal: AbortSignal): Promise<LiveReviewDocument> {
  const outcome = await runSidecarAnalysis(engine, LIVE_REVIEW, {
    force: job.force === true,
    record: () => currentRecord(engine, job),
    compute: () => review(engine, job, signal),
    provenance: { analyzer: "live-review", provider: "openai", model: LIVE_REVIEW_MODEL },
  });
  if (!outcome.cached) return outcome.value;
  const stored = await readLiveReview(engine, job.sourceAssetId);
  if (!stored) throw new Error("The saved live review could not be read. Run watch_video again with force.");
  return stored;
}

export function registerWatchVideoJob(engine: Engine): void {
  registerJobHandler("watch_video", (payload, ctx) => watchVideo(engine, payload as unknown as WatchVideoPayload, ctx.signal));
}
