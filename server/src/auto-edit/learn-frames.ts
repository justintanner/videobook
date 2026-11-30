import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { FFMPEG, withQuietFfmpegArgs } from "../ffmpeg.js";
import type { AnalysisClip } from "./learn-match.js";

const execFileAsync = promisify(execFile);
const GRID_LONG_SIDE = 96;
const DECODE_TIMEOUT_MS = 300_000;
export const MAX_LEARN_SECONDS = 180;

export function analysisGrid(width: number, height: number): { width: number; height: number } {
  const even = (value: number) => Math.max(8, Math.round(value / 2) * 2);
  if (width >= height) {
    return { width: GRID_LONG_SIDE, height: even(GRID_LONG_SIDE * height / width) };
  }
  return { width: even(GRID_LONG_SIDE * width / height), height: GRID_LONG_SIDE };
}

function filterNumber(value: number): string {
  return Number(value.toFixed(9)).toString();
}

export async function decodeAnalysisClip(
  path: string,
  options: { fps: number; frames: number; grid: { width: number; height: number }; signal?: AbortSignal },
): Promise<AnalysisClip> {
  const { width, height } = options.grid;
  const frameBytes = width * height * 3 / 2;
  const maxBuffer = Math.ceil((options.frames + 8) * frameBytes * 1.1) + 1024 * 1024;
  const { stdout } = await execFileAsync(FFMPEG, withQuietFfmpegArgs([
    "-i", path,
    "-map", "0:v:0",
    "-an",
    "-vf", `fps=${filterNumber(options.fps)},scale=${width}:${height}:flags=area,format=yuv420p`,
    "-f", "rawvideo",
    "-pix_fmt", "yuv420p",
    "pipe:1",
  ]), {
    encoding: "buffer",
    maxBuffer,
    signal: options.signal,
    timeout: DECODE_TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  const bytes = stdout as unknown as Buffer;
  const count = Math.floor(bytes.length / frameBytes);
  if (count < 2) throw new Error("The video has too few frames to learn from.");
  const lumaSize = width * height;
  const chromaSize = lumaSize / 4;
  const luma = new Uint8Array(count * lumaSize);
  const chromaU = new Uint8Array(count * chromaSize);
  const chromaV = new Uint8Array(count * chromaSize);
  for (let frame = 0; frame < count; frame += 1) {
    const base = frame * frameBytes;
    luma.set(bytes.subarray(base, base + lumaSize), frame * lumaSize);
    chromaU.set(bytes.subarray(base + lumaSize, base + lumaSize + chromaSize), frame * chromaSize);
    chromaV.set(bytes.subarray(base + lumaSize + chromaSize, base + frameBytes), frame * chromaSize);
  }
  return { fps: options.fps, width, height, count, luma, chromaU, chromaV };
}
