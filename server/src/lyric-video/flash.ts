import { spawn } from "node:child_process";
import { FFMPEG, withQuietFfmpegArgs } from "../ffmpeg.js";

const FLASH_FPS = 24;
const FLASH_WIDTH = 96;
const FLASH_HEIGHT = 54;
const FLASH_PIXELS = FLASH_WIDTH * FLASH_HEIGHT;
const FRAME_BYTES = FLASH_PIXELS * 3;
const FLASH_LIMIT = 3;
const FLASH_AREA = 0.25;
const FLASH_DELTA = 0.1;
const DARK_STATE = 0.8;
const FLASH_TIMEOUT_MS = 30 * 60_000;
const STDERR_TAIL = 600;

type FlashEvent = -1 | 0 | 1;

export interface FlashFail {
  t: number;
  count: number;
}

export interface FlashReport {
  seconds: number;
  flashes: number;
  worstPerSecond: number;
  limit: number;
  fails: FlashFail[];
  pass: boolean;
  flashTimes: number[];
}

export interface FlashCheckOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface FrameReader {
  previous: Float32Array | null;
  pending: Buffer;
  frames: number;
  events: FlashEvent[];
}

const LINEAR = Float32Array.from({ length: 256 }, (_, value) => {
  const x = value / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
});

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function frameLuminance(rgb: Buffer): Float32Array {
  const luminance = new Float32Array(FLASH_PIXELS);
  for (let pixel = 0; pixel < FLASH_PIXELS; pixel += 1) {
    const at = pixel * 3;
    luminance[pixel] = 0.2126 * LINEAR[rgb[at]!]! + 0.7152 * LINEAR[rgb[at + 1]!]! + 0.0722 * LINEAR[rgb[at + 2]!]!;
  }
  return luminance;
}

function transitionEvent(previous: Float32Array, next: Float32Array): FlashEvent {
  let up = 0;
  let down = 0;
  for (let pixel = 0; pixel < next.length; pixel += 1) {
    const before = previous[pixel]!;
    const after = next[pixel]!;
    if (Math.min(before, after) >= DARK_STATE) continue;
    const change = after - before;
    if (change >= FLASH_DELTA) up += 1;
    if (change <= -FLASH_DELTA) down += 1;
  }
  if (down / next.length >= FLASH_AREA) return -1;
  return up / next.length >= FLASH_AREA ? 1 : 0;
}

function alternatingTransitions(events: readonly FlashEvent[]): number[] {
  const kept: number[] = [];
  events.forEach((event, index) => {
    if (event === 0) return;
    const last = kept.length > 0 ? events[kept[kept.length - 1]!] : 0;
    if (last !== event) kept.push(index);
  });
  return kept;
}

function flashReport(events: readonly FlashEvent[], frames: number, fps: number): FlashReport {
  const seconds = round(frames / fps, 2);
  if (frames < 2) return { seconds, flashes: 0, worstPerSecond: 0, limit: FLASH_LIMIT, fails: [], pass: true, flashTimes: [] };
  const times = alternatingTransitions(events).map((index) => (index + 1) / fps);
  const flashTimes = times.filter((_, index) => index % 2 === 0);
  let worst = 0;
  const fails: FlashFail[] = [];
  let lastFail = -Infinity;
  for (let frame = 0; frame < frames; frame += 1) {
    const start = frame / fps;
    const count = Math.floor(times.filter((t) => t >= start && t < start + 1).length / 2);
    worst = Math.max(worst, count);
    if (count <= FLASH_LIMIT || start - lastFail < 1) continue;
    fails.push({ t: round(start, 2), count });
    lastFail = start;
  }
  return {
    seconds,
    flashes: flashTimes.length,
    worstPerSecond: worst,
    limit: FLASH_LIMIT,
    fails,
    pass: fails.length === 0,
    flashTimes: flashTimes.map((t) => round(t, 3)),
  };
}

export function countLuminanceFlashes(frames: readonly Float32Array[], fps: number = FLASH_FPS): FlashReport {
  const events = frames.slice(1).map((frame, index) => transitionEvent(frames[index]!, frame));
  return flashReport(events, frames.length, fps);
}

function readFrames(reader: FrameReader, chunk: Buffer): void {
  let data = reader.pending.length > 0 ? Buffer.concat([reader.pending, chunk]) : chunk;
  while (data.length >= FRAME_BYTES) {
    const luminance = frameLuminance(data.subarray(0, FRAME_BYTES));
    if (reader.previous) reader.events.push(transitionEvent(reader.previous, luminance));
    reader.previous = luminance;
    reader.frames += 1;
    data = data.subarray(FRAME_BYTES);
  }
  reader.pending = Buffer.from(data);
}

function flashArgs(path: string): string[] {
  return withQuietFfmpegArgs([
    "-i", path,
    "-an",
    "-vf", `fps=${FLASH_FPS},scale=${FLASH_WIDTH}:${FLASH_HEIGHT}`,
    "-f", "rawvideo",
    "-pix_fmt", "rgb24",
    "pipe:1",
  ]);
}

export function countFlashes(path: string, options: FlashCheckOptions = {}): Promise<FlashReport> {
  return new Promise<FlashReport>((resolve, reject) => {
    const reader: FrameReader = { previous: null, pending: Buffer.alloc(0), frames: 0, events: [] };
    const errors: Buffer[] = [];
    const child = spawn(FFMPEG, flashArgs(path), { stdio: ["ignore", "pipe", "pipe"] });
    let stopped = "";
    const stop = (why: string): void => {
      stopped = why;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop(`the flash check of ${path} took longer than ${Math.round((options.timeoutMs ?? FLASH_TIMEOUT_MS) / 1000)} s`), options.timeoutMs ?? FLASH_TIMEOUT_MS);
    const abort = (): void => stop("the flash check was cancelled");
    const settle = (): void => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    child.stdout.on("data", (chunk: Buffer) => readFrames(reader, chunk));
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    child.on("error", (error) => {
      settle();
      reject(error);
    });
    child.on("close", (code) => {
      settle();
      if (stopped) return reject(new Error(stopped));
      if (code !== 0) return reject(new Error(`ffmpeg could not read ${path} for the flash check: ${Buffer.concat(errors).toString("utf8").trim().slice(-STDERR_TAIL) || `exit ${code}`}`));
      resolve(flashReport(reader.events, reader.frames, FLASH_FPS));
    });
  });
}
