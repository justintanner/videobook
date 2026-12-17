import { join } from "node:path";
import type { Engine } from "videobook-engine";
import { findAudioFile, findVideoFile } from "videobook-engine";
import { z } from "zod";
import type { AddedSpan, LevelWindow } from "../audio-levels.js";
import { probeVideo } from "../ffmpeg.js";
import type { AudioLevelsResult, EarlierVersion } from "../jobs/audio-levels.js";
import { queue } from "../queue.js";
import type { ToolDef, ToolResult } from "./tool-def.js";
import { parseVideoTimestamp, videoTimestampSchema } from "./video-time-input.js";

const LEVELS_TIMEOUT_MS = 600_000;
const DEFAULT_WINDOW_SECONDS = 0.5;
const READING = "Levels are in dBFS: 0 is full scale and -120 is silence. rms_db is the average level of a window and peak_db its highest sample.";
const COMPARISON_READING = " Each added span is a stretch where this version differs from the earlier one, after lining the two up, by more than a quarter of the earlier audio's level: a sound that was mixed in, or a loud moment a mix's limiter turned down. against_bed_db and against_bed_ratio compare the difference with the earlier audio at the same moment (ratio 1 is as loud as it, 0.5 half as loud); they are null where the earlier audio is silent.";

type AudioLevelsArgs = {
  asset_id: string;
  book_id: string;
  start?: string | number;
  end?: string | number;
  window_seconds?: number;
  before_commit?: string;
  before_asset_id?: string;
};

type MediaFile = {
  artifactId: string;
  filename: string;
  path: string;
};

type MeasuredRange = {
  startSeconds?: number;
  durationSeconds?: number;
};

function errorResult(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function mediaFile(engine: Engine, reference: string): Promise<MediaFile> {
  const artifact = engine.artifacts.get(reference.replace(/^@/u, ""));
  if (!artifact.ok) throw new Error(artifact.error.message);
  const manifest = await engine.files.manifest(artifact.value.artifactId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  const file = findVideoFile(manifest.value.files) ?? findAudioFile(manifest.value.files, artifact.value.kind);
  if (!file) throw new Error(`No video or audio file found in asset ${artifact.value.artifactId}`);
  return { artifactId: artifact.value.artifactId, filename: file.name, path: join(manifest.value.path, file.name) };
}

function measuredRange(args: AudioLevelsArgs): MeasuredRange {
  const start = parseVideoTimestamp(args.start, "start");
  const end = parseVideoTimestamp(args.end, "end");
  if (start !== undefined && start < 0) throw new Error(`start must be 0 or more; got ${start}`);
  if (end !== undefined && end <= (start ?? 0)) throw new Error(`end (${end} s) must be after start (${start ?? 0} s)`);
  return {
    ...(start === undefined ? {} : { startSeconds: start }),
    ...(end === undefined ? {} : { durationSeconds: end - (start ?? 0) }),
  };
}

async function earlierVersion(engine: Engine, args: AudioLevelsArgs, media: MediaFile): Promise<EarlierVersion | null> {
  if (args.before_commit && args.before_asset_id) throw new Error("Give before_commit or before_asset_id, not both");
  if (args.before_commit) return { kind: "commit", artifactId: media.artifactId, filename: media.filename, commit: args.before_commit };
  if (args.before_asset_id) return { kind: "file", path: (await mediaFile(engine, args.before_asset_id)).path };
  return null;
}

function windowRow(window: LevelWindow, offset: number): Record<string, number> {
  return { start: Number((window.startSeconds + offset).toFixed(3)), rms_db: window.rmsDb, peak_db: window.peakDb };
}

function spanRow(span: AddedSpan, offset: number): Record<string, number | null> {
  return {
    start: Number((span.startSeconds + offset).toFixed(3)),
    end: Number((span.endSeconds + offset).toFixed(3)),
    rms_db: span.rmsDb,
    peak_db: span.peakDb,
    bed_rms_db: span.bedRmsDb,
    against_bed_db: span.againstBedDb,
    against_bed_ratio: span.againstBedRatio,
  };
}

function comparisonAnswer(result: AudioLevelsResult, args: AudioLevelsArgs, offset: number): Record<string, unknown> {
  const comparison = result.comparison;
  if (!comparison) return {};
  return {
    compared_with: {
      ...(args.before_commit ? { commit: args.before_commit } : { asset_id: args.before_asset_id }),
      lag_seconds: comparison.lagSeconds,
      compared_seconds: comparison.comparedSeconds,
      added_seconds: comparison.addedSeconds,
      added: comparison.spans.map((span) => spanRow(span, offset)),
      ...(comparison.moreSpans > 0 ? { more_added_spans: comparison.moreSpans } : {}),
    },
  };
}

function levelsAnswer(media: MediaFile, result: AudioLevelsResult, args: AudioLevelsArgs, offset: number): Record<string, unknown> {
  const loudest = result.windows.reduce((best, window) => window.rmsDb > best.rmsDb ? window : best);
  return {
    asset_id: media.artifactId,
    start_seconds: offset,
    duration_seconds: result.durationSeconds,
    overall: { rms_db: result.overall.rmsDb, peak_db: result.overall.peakDb },
    loudest_window: windowRow(loudest, offset),
    window_seconds: result.windowSeconds,
    windows: result.windows.map((window) => windowRow(window, offset)),
    ...comparisonAnswer(result, args, offset),
    reading: result.comparison ? READING + COMPARISON_READING : READING,
  };
}

async function audioLevels(engine: Engine, args: AudioLevelsArgs): Promise<ToolResult> {
  const media = await mediaFile(engine, args.asset_id);
  if (!(await probeVideo(media.path)).hasAudio) throw new Error("The asset has no sound to measure");
  const range = measuredRange(args);
  const earlier = await earlierVersion(engine, args, media);
  const result = await queue.enqueueAndWait<AudioLevelsResult>(`audio-levels-${media.artifactId}-${Date.now()}`, {
    type: "audio_levels",
    bookId: args.book_id,
    mediaPath: media.path,
    ...range,
    windowSeconds: args.window_seconds ?? DEFAULT_WINDOW_SECONDS,
    ...(earlier ? { earlier } : {}),
  }, LEVELS_TIMEOUT_MS);
  return { content: [{ type: "text", text: JSON.stringify(levelsAnswer(media, result, args, range.startSeconds ?? 0)) }] };
}

export function audioLevelsDef(engine: Engine): ToolDef {
  return {
    name: "audio_levels",
    description: "Measure how loud a video or audio asset is: its overall level, its peak and a level for each time window, in dBFS. Give before_commit (a hash from asset_history) or before_asset_id (for example the source of an output new edit) to line the two versions up and list the sounds that were added, each with its level against the audio that was already there. Read-only, local and free.",
    annotations: {
      title: "Audio levels",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    schema: {
      asset_id: z.string().describe("Video or audio asset ID"),
      book_id: z.string().describe("Book id"),
      start: videoTimestampSchema.optional().describe("Start of the part to measure (default 0)"),
      end: videoTimestampSchema.optional().describe("End of the part to measure (default the end)"),
      window_seconds: z.number().min(0.05).max(60).optional().describe("Length of each window in seconds (default 0.5; made longer when there would be more than 600 windows)"),
      before_commit: z.string().min(1).optional().describe("Commit hash of an earlier version of this asset to compare with"),
      before_asset_id: z.string().min(1).optional().describe("Another asset holding the earlier audio to compare with"),
    },
    handler: async (args) => {
      try {
        return await audioLevels(engine, args as AudioLevelsArgs);
      } catch (error) {
        return errorResult(`Audio levels failed: ${messageOf(error)}`);
      }
    },
  };
}
