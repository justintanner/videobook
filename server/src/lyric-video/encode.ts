import { execFile } from "node:child_process";
import { readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { FFPROBE, runFfmpeg } from "../ffmpeg.js";
import { lyricFrameName } from "./frames.js";

const execFileAsync = promisify(execFile);

const MASTER_FILTER = [
  "format=rgb24",
  "scale=flags=accurate_rnd+full_chroma_int+full_chroma_inp:out_color_matrix=bt709:out_range=tv",
  "format=yuv420p",
  "setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709:range=tv",
].join(",");
const COLOUR_TAGS = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "iec61966-2-1", "-color_range", "tv"];
const VIDEO_CODEC = ["-c:v", "libx264", "-preset", "slow", "-crf", "16", "-pix_fmt", "yuv420p"];
const AUDIO_CODEC = ["-c:a", "aac", "-b:a", "256k"];
const FRAME_EPSILON = 1e-6;
const DURATION_SLACK = 1e-3;
const ENCODE_TIMEOUT_MS = 100 * 60_000;
const PROBE_TIMEOUT_MS = 5 * 60_000;
const PROBE_MAX_BUFFER = 8 * 1024 * 1024;

const EXPECTED_STREAM = {
  codec_name: "h264",
  pix_fmt: "yuv420p",
  color_space: "bt709",
  color_primaries: "bt709",
  color_transfer: "iec61966-2-1",
  color_range: "tv",
} as const;

type StreamField = keyof typeof EXPECTED_STREAM;

export interface MasterOptions {
  outPath: string;
  fps: number;
  duration: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface MasterExpectation {
  frames: number;
  fps: number;
  width: number;
  height: number;
}

export interface EncodedMaster {
  path: string;
  expected: MasterExpectation;
}

export interface MasterCheck {
  ok: boolean;
  problems: string[];
  stream: Record<StreamField, string | null>;
  width: number | null;
  height: number | null;
  frames: number;
  frameRate: string | null;
  videoDuration: number;
  duration: number;
  audio: string | null;
  audioDuration: number | null;
  bytes: number;
}

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  color_space?: string;
  color_primaries?: string;
  color_transfer?: string;
  color_range?: string;
  width?: number;
  height?: number;
  nb_frames?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
}

interface ProbeOutput {
  streams?: ProbeStream[];
  format?: { duration?: string; size?: string };
}

export function masterFrameCount(duration: number, fps: number): number {
  return Math.ceil(duration * fps - FRAME_EPSILON);
}

function onePaddedFrame(fps: number): string {
  return `apad=pad_dur=${(1 / fps).toFixed(6)}`;
}

function masterArgs(framesDir: string, song: string, fps: number, frames: number, out: string): string[] {
  return [
    "-y",
    "-framerate", String(fps),
    "-start_number", "0",
    "-i", join(framesDir, "f%05d.jpg"),
    "-i", song,
    "-map", "0:v:0",
    "-map", "1:a:0",
    ...AUDIO_CODEC,
    "-af", onePaddedFrame(fps),
    "-shortest",
    "-vf", MASTER_FILTER,
    ...COLOUR_TAGS,
    ...VIDEO_CODEC,
    "-frames:v", String(frames),
    "-movflags", "+faststart",
    out,
  ];
}

async function missingFrames(framesDir: string, frames: number): Promise<number[]> {
  const present = new Set(await readdir(framesDir));
  return Array.from({ length: frames }, (_, index) => index).filter((index) => !present.has(lyricFrameName(index)));
}

export async function encodeMaster(framesDir: string, song: string, options: MasterOptions): Promise<EncodedMaster> {
  const frames = masterFrameCount(options.duration, options.fps);
  if (frames < 1) throw new Error(`a ${options.duration} s song has no frame at ${options.fps} fps`);
  const missing = await missingFrames(framesDir, frames);
  if (missing.length > 0) {
    const first = missing[0]!;
    throw new Error(`${missing.length} of ${frames} frames are missing in ${framesDir} (first: ${lyricFrameName(first)} at ${(first / options.fps).toFixed(2)} s): a master runs from frame 0 to the song's end`);
  }
  const meta = await sharp(join(framesDir, lyricFrameName(0))).metadata();
  const partial = `${options.outPath}.partial.mp4`;
  try {
    await runFfmpeg(masterArgs(framesDir, song, options.fps, frames, partial), {
      timeoutMs: options.timeoutMs ?? ENCODE_TIMEOUT_MS,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    await rename(partial, options.outPath);
  } finally {
    await rm(partial, { force: true });
  }
  return { path: options.outPath, expected: { frames, fps: options.fps, width: meta.width ?? 0, height: meta.height ?? 0 } };
}

function frameRate(value: string | undefined): number | null {
  const [numerator, denominator] = (value ?? "").split("/").map(Number);
  if (!numerator || !Number.isFinite(numerator)) return null;
  const rate = denominator ? numerator / denominator : numerator;
  return rate > 0 && Number.isFinite(rate) ? rate : null;
}

function streamProblems(stream: ProbeStream, expected: MasterExpectation): string[] {
  const problems = (Object.keys(EXPECTED_STREAM) as StreamField[])
    .filter((field) => stream[field] !== EXPECTED_STREAM[field])
    .map((field) => `${field} is ${stream[field] ?? "missing"}, want ${EXPECTED_STREAM[field]}`);
  if (stream.width !== expected.width || stream.height !== expected.height) {
    problems.push(`size ${stream.width ?? "?"}x${stream.height ?? "?"}, want ${expected.width}x${expected.height}`);
  }
  return problems;
}

function timingProblems(frames: number, videoDuration: number, expected: MasterExpectation, hasAudio: boolean): string[] {
  const problems: string[] = [];
  if (frames !== expected.frames) {
    problems.push(`${frames} frames, expected ${expected.frames}${hasAudio && frames < expected.frames ? " (is the song shorter than the film? -shortest cut it)" : ""}`);
  }
  const want = expected.frames / expected.fps;
  if (Math.abs(videoDuration - want) > 1 / expected.fps + DURATION_SLACK) {
    problems.push(`video is ${videoDuration.toFixed(3)} s, expected ${want.toFixed(3)} s (within one frame)`);
  }
  if (!hasAudio) problems.push("no audio stream");
  return problems;
}

async function probe(path: string, signal?: AbortSignal): Promise<ProbeOutput> {
  const { stdout } = await execFileAsync(FFPROBE, ["-v", "error", "-show_streams", "-show_format", "-of", "json", path], {
    timeout: PROBE_TIMEOUT_MS,
    maxBuffer: PROBE_MAX_BUFFER,
    killSignal: "SIGKILL",
    ...(signal ? { signal } : {}),
  });
  return JSON.parse(stdout) as ProbeOutput;
}

function emptyCheck(problems: string[]): MasterCheck {
  return {
    ok: false,
    problems,
    stream: { codec_name: null, pix_fmt: null, color_space: null, color_primaries: null, color_transfer: null, color_range: null },
    width: null,
    height: null,
    frames: 0,
    frameRate: null,
    videoDuration: 0,
    duration: 0,
    audio: null,
    audioDuration: null,
    bytes: 0,
  };
}

export async function verifyMaster(path: string, expected: MasterExpectation, signal?: AbortSignal): Promise<MasterCheck> {
  const info = await probe(path, signal);
  const streams = info.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  const audio = streams.find((stream) => stream.codec_type === "audio") ?? null;
  if (!video) return emptyCheck(["no video stream"]);
  const frames = Number(video.nb_frames ?? 0) || 0;
  const rate = frameRate(video.avg_frame_rate) ?? frameRate(video.r_frame_rate);
  const videoDuration = frames > 0 && rate ? frames / rate : Number(video.duration ?? 0) || 0;
  const problems = [...streamProblems(video, expected), ...timingProblems(frames, videoDuration, expected, audio !== null)];
  return {
    ok: problems.length === 0,
    problems,
    stream: Object.fromEntries((Object.keys(EXPECTED_STREAM) as StreamField[]).map((field) => [field, video[field] ?? null])) as Record<StreamField, string | null>,
    width: video.width ?? null,
    height: video.height ?? null,
    frames,
    frameRate: video.r_frame_rate ?? null,
    videoDuration,
    duration: Number(info.format?.duration ?? 0) || 0,
    audio: audio?.codec_name ?? null,
    audioDuration: audio ? Number(audio.duration ?? 0) || 0 : null,
    bytes: Number(info.format?.size ?? 0) || 0,
  };
}
