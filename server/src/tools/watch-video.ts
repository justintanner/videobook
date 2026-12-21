import type { Engine } from "videobook-engine";
import { z } from "zod";
import { cachedSidecarAnalysis, sidecarJobKey } from "../analysis-sidecars.js";
import { getApiKey } from "../api-key.js";
import { probeVideo } from "../ffmpeg.js";
import { readLiveReview, watchedVideoFile } from "../jobs/watch-video.js";
import type { LiveReviewDocument } from "../jobs/watch-video.js";
import {
  DEFAULT_LIVE_REVIEW_QUESTION,
  LIVE_REVIEW_MAX_QUESTION_CHARS,
  LIVE_REVIEW_MAX_SECONDS,
  LIVE_REVIEW_MODEL,
  liveReviewQuotedSeconds,
} from "../live-video-review.js";
import { liveSessionCostUsd } from "../provider-usage.js";
import { queue } from "../queue.js";
import { isAnalyzableVideo } from "../video-analysis-projection.js";
import { LIVE_REVIEW, liveReviewRecord } from "../vision-components.js";
import type { ToolDef, ToolResult } from "./tool-def.js";
import { parseVideoTimestamp, videoTimestampSchema } from "./video-time-input.js";

const MIN_WATCH_SECONDS = 1;
const ANSWER_WAIT_SECONDS = 240;
const READING = "answer is the transcript of what GPT-Live said after watching the clip once, in real time, with its sound, and heard is what it transcribed from the clip's own audio. It samples and resizes frames and keeps time loosely: it can miss a brief movement or small text, and the times it names can be seconds off. It does not verify lip sync or frame timing: in a check on 2026-12-20 it called a clip whose vocal ran 2 s late in sync. Treat such a verdict as an opinion to check against the frames.";

type WatchVideoArgs = {
  asset_id: string;
  book_id: string;
  question?: string;
  start?: string | number;
  end?: string | number;
  force?: boolean;
};

type WatchedRange = {
  startSeconds: number;
  durationSeconds: number;
};

function errorResult(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function seconds(value: number): number {
  return Number(value.toFixed(3));
}

function watchedRange(args: Pick<WatchVideoArgs, "start" | "end">, videoSeconds: number): WatchedRange {
  const start = parseVideoTimestamp(args.start, "start") ?? 0;
  const end = parseVideoTimestamp(args.end, "end") ?? videoSeconds;
  if (start < 0 || start >= videoSeconds) throw new Error(`start must be between 0 and the video's ${seconds(videoSeconds)} s; got ${start}`);
  if (end <= start) throw new Error(`end (${end} s) must be after start (${start} s)`);
  const durationSeconds = seconds(Math.min(end, videoSeconds) - start);
  if (durationSeconds < MIN_WATCH_SECONDS) throw new Error(`The part to watch must be at least ${MIN_WATCH_SECONDS} s long; got ${durationSeconds} s`);
  if (durationSeconds > LIVE_REVIEW_MAX_SECONDS) {
    throw new Error(`watch_video watches at most ${LIVE_REVIEW_MAX_SECONDS} s per call; this part is ${durationSeconds} s. Give start and end to pick a part.`);
  }
  return { startSeconds: seconds(start), durationSeconds };
}

function answerOf(assetId: string, review: LiveReviewDocument, status: "completed" | "cached"): ToolResult {
  const answer = {
    asset_id: assetId,
    status,
    model: review.model,
    question: review.question,
    start_seconds: review.startSeconds,
    duration_seconds: review.durationSeconds,
    answer: review.answer,
    ...(review.heard ? { heard: review.heard } : {}),
    ...(review.saidDuringClip ? { said_during_clip: review.saidDuringClip } : {}),
    billed_seconds: review.billedSeconds,
    cost_usd: review.costUsd,
    reviewed_at: review.reviewedAt,
    reading: READING,
  };
  return { content: [{ type: "text", text: JSON.stringify(answer) }] };
}

async function watchVideo(engine: Engine, args: WatchVideoArgs): Promise<ToolResult> {
  const artifact = engine.artifacts.get(args.asset_id.replace(/^@/u, ""));
  if (!artifact.ok) throw new Error(artifact.error.message);
  if (!isAnalyzableVideo(artifact.value.kind)) throw new Error(`watch_video only accepts video assets, got ${artifact.value.kind} asset ${artifact.value.artifactId}`);
  const file = await watchedVideoFile(engine, artifact.value.artifactId);
  const range = watchedRange(args, (await probeVideo(file.path)).duration);
  const question = args.question?.trim() || DEFAULT_LIVE_REVIEW_QUESTION;
  const record = liveReviewRecord(file.artifactId, file.objectHash, { model: LIVE_REVIEW_MODEL, question, ...range });
  const cached = args.force ? null : await cachedReview(engine, record, file.artifactId);
  if (cached) return answerOf(file.artifactId, cached, "cached");
  if (!getApiKey("OPENAI_API_KEY")) throw new Error("OPENAI_API_KEY is not set");
  const review = await queue.enqueueAndWait<LiveReviewDocument>(sidecarJobKey(LIVE_REVIEW, record.key), {
    type: "watch_video",
    bookId: args.book_id,
    sourceAssetId: file.artifactId,
    question,
    ...range,
    componentKey: record.key,
    force: args.force === true,
  }, (range.durationSeconds + ANSWER_WAIT_SECONDS) * 1000);
  return answerOf(file.artifactId, review, "completed");
}

async function cachedReview(engine: Engine, record: ReturnType<typeof liveReviewRecord>, artifactId: string): Promise<LiveReviewDocument | null> {
  if (!await cachedSidecarAnalysis(engine, LIVE_REVIEW, record)) return null;
  return readLiveReview(engine, artifactId);
}

function rateNote(): string {
  const perMinute = liveSessionCostUsd(LIVE_REVIEW_MODEL, 60, 60);
  const example = liveSessionCostUsd(LIVE_REVIEW_MODEL, liveReviewQuotedSeconds(30), liveReviewQuotedSeconds(30));
  if (perMinute === null || example === null) return "It is billed by OpenAI per second of session.";
  return `It is billed by OpenAI per second of session at ${perMinute.toFixed(2)} USD a minute, about ${example.toFixed(2)} USD for a 30 s clip.`;
}

export function watchVideoDef(engine: Engine): ToolDef {
  return {
    name: "watch_video",
    description: `Play a video with its sound to GPT-Live once, in real time, and return its spoken answer to a question about what it saw and heard: what happens in each shot, what the sound is, what looks or sounds wrong. analyze_video reads sampled frames and the transcript; this model takes picture and sound together, as a viewer would. It gives an impression, not a measurement: it does not verify lip sync or frame timing. The call takes the clip's length plus about ${liveReviewQuotedSeconds(0)} s. ${rateNote()} It watches at most ${LIVE_REVIEW_MAX_SECONDS} s per call: give start and end for a longer video. Returns status cached when this question was already answered for the current video and part; force asks again. Needs OPENAI_API_KEY.`,
    schema: {
      asset_id: z.string().describe("Video asset ID"),
      book_id: z.string().describe("Book id"),
      question: z.string().max(LIVE_REVIEW_MAX_QUESTION_CHARS).optional().describe("What to ask about the clip, in the language the answer should come in (default: describe it shot by shot and name anything that looks or sounds wrong)"),
      start: videoTimestampSchema.optional().describe("Start of the part to watch (default 0)"),
      end: videoTimestampSchema.optional().describe("End of the part to watch (default the end)"),
      force: z.boolean().optional().default(false).describe("Ask again even when this question was already answered for the current video and part"),
    },
    handler: async (args) => {
      try {
        return await watchVideo(engine, args as WatchVideoArgs);
      } catch (error) {
        return errorResult(`Watch video failed: ${messageOf(error)}`);
      }
    },
  };
}
