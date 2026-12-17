import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { Engine } from "videobook-engine";
import { compareVersions, COMPARE_SAMPLE_RATE, LEVEL_SAMPLE_RATE, overallLevel, windowLevels, type Level, type LevelWindow, type VersionComparison } from "../audio-levels.js";
import { decodeMonoSamples } from "../audio-samples.js";
import { probeVideo } from "../ffmpeg.js";
import { registerJobHandler } from "../queue.js";

const MAX_MINUTES = 30;
const MAX_COMPARED_MINUTES = 10;
const MAX_WINDOWS = 600;
const WINDOW_STEP_SECONDS = 0.05;

export type EarlierVersion =
  | { kind: "commit"; artifactId: string; filename: string; commit: string }
  | { kind: "file"; path: string };

type AudioLevelsPayload = {
  type: "audio_levels";
  bookId: string;
  mediaPath: string;
  startSeconds?: number;
  durationSeconds?: number;
  windowSeconds: number;
  earlier?: EarlierVersion;
};

export type AudioLevelsResult = {
  durationSeconds: number;
  windowSeconds: number;
  overall: Level;
  windows: LevelWindow[];
  comparison: VersionComparison | null;
};

type DecodeRange = {
  startSeconds?: number;
  durationSeconds?: number;
};

type Decoding = DecodeRange & {
  sampleRate: number;
  maxSeconds: number;
};

function decodingOf(job: AudioLevelsPayload): Decoding {
  return {
    ...(job.startSeconds === undefined ? {} : { startSeconds: job.startSeconds }),
    ...(job.durationSeconds === undefined ? {} : { durationSeconds: job.durationSeconds }),
    sampleRate: job.earlier ? COMPARE_SAMPLE_RATE : LEVEL_SAMPLE_RATE,
    maxSeconds: (job.earlier ? MAX_COMPARED_MINUTES : MAX_MINUTES) * 60,
  };
}

async function samplesOf(path: string, decoding: Decoding, signal: AbortSignal): Promise<Float32Array> {
  return decodeMonoSamples(path, { ...decoding, signal });
}

async function hasSound(path: string, signal: AbortSignal): Promise<boolean> {
  return (await probeVideo(path, { signal })).hasAudio;
}

async function earlierPath(engine: Engine, earlier: EarlierVersion, scratchDir: string): Promise<string> {
  if (earlier.kind === "file") return earlier.path;
  const bytes = await engine.files.readAtRevision(earlier.artifactId, earlier.filename, earlier.commit);
  if (!bytes.ok) throw new Error(`The earlier version could not be read: ${bytes.error.message}`);
  const path = join(scratchDir, `earlier${extname(earlier.filename) || ".mp4"}`);
  await writeFile(path, bytes.value);
  return path;
}

async function earlierSamples(engine: Engine, job: AudioLevelsPayload, signal: AbortSignal): Promise<Float32Array | null> {
  if (!job.earlier) return null;
  const scratchDir = await mkdtemp(join(tmpdir(), "videobook-audio-levels-"));
  try {
    const path = await earlierPath(engine, job.earlier, scratchDir);
    if (!await hasSound(path, signal)) return new Float32Array(0);
    return await samplesOf(path, decodingOf(job), signal);
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

function fittedWindow(requested: number, durationSeconds: number): number {
  const needed = durationSeconds / MAX_WINDOWS;
  if (requested >= needed) return requested;
  return Number((Math.ceil(needed / WINDOW_STEP_SECONDS) * WINDOW_STEP_SECONDS).toFixed(2));
}

async function audioLevels(engine: Engine, job: AudioLevelsPayload, signal: AbortSignal): Promise<AudioLevelsResult> {
  if (!await hasSound(job.mediaPath, signal)) throw new Error("The asset has no sound to measure");
  const decoding = decodingOf(job);
  const samples = await samplesOf(job.mediaPath, decoding, signal);
  if (samples.length === 0) throw new Error("No sound could be read in that range");
  const durationSeconds = samples.length / decoding.sampleRate;
  const windowSeconds = fittedWindow(job.windowSeconds, durationSeconds);
  const earlier = await earlierSamples(engine, job, signal);
  return {
    durationSeconds: Number(durationSeconds.toFixed(3)),
    windowSeconds,
    overall: overallLevel(samples),
    windows: windowLevels(samples, decoding.sampleRate, windowSeconds),
    comparison: earlier === null ? null : compareVersions(earlier, samples, decoding.sampleRate),
  };
}

export function registerAudioLevelsJob(engine: Engine): void {
  registerJobHandler("audio_levels", (payload, ctx) => audioLevels(engine, payload as unknown as AudioLevelsPayload, ctx.signal));
}
