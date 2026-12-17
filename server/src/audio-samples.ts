import { spawn } from "node:child_process";
import { FFMPEG, withQuietFfmpegArgs } from "./ffmpeg.js";

const BYTES_PER_SAMPLE = 4;

type SampleRange = {
  startSeconds?: number;
  durationSeconds?: number;
};

type DecodeRequest = SampleRange & {
  sampleRate: number;
  maxSeconds: number;
  signal?: AbortSignal;
};

function decodeArgs(path: string, request: DecodeRequest): string[] {
  return withQuietFfmpegArgs([
    ...(request.startSeconds && request.startSeconds > 0 ? ["-ss", String(request.startSeconds)] : []),
    "-i", path,
    ...(request.durationSeconds === undefined ? [] : ["-t", String(request.durationSeconds)]),
    "-map", "0:a:0",
    "-vn",
    "-ac", "1",
    "-ar", String(request.sampleRate),
    "-f", "f32le",
    "pipe:1",
  ]);
}

function samplesFrom(chunks: readonly Buffer[]): Float32Array {
  const bytes = Buffer.concat(chunks);
  const count = Math.floor(bytes.length / BYTES_PER_SAMPLE);
  const samples = new Float32Array(count);
  for (let index = 0; index < count; index += 1) samples[index] = bytes.readFloatLE(index * BYTES_PER_SAMPLE);
  return samples;
}

export function decodeMonoSamples(path: string, request: DecodeRequest): Promise<Float32Array> {
  return new Promise<Float32Array>((resolve, reject) => {
    const limit = Math.round(request.maxSeconds * request.sampleRate) * BYTES_PER_SAMPLE;
    const chunks: Buffer[] = [];
    const errors: Buffer[] = [];
    let received = 0;
    let overflow = false;
    const child = spawn(FFMPEG, decodeArgs(path, request), { stdio: ["ignore", "pipe", "pipe"] });
    const abort = (): void => { child.kill("SIGKILL"); };
    request.signal?.addEventListener("abort", abort, { once: true });
    if (request.signal?.aborted) abort();
    child.stdout.on("data", (chunk: Buffer) => {
      received += chunk.length;
      if (received > limit) {
        overflow = true;
        child.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      request.signal?.removeEventListener("abort", abort);
      if (request.signal?.aborted) return reject(new Error("Reading the audio was cancelled"));
      if (overflow) return reject(new Error(`The audio is longer than ${Math.round(request.maxSeconds / 60)} minutes; give start and end to measure a part of it`));
      if (code !== 0 && chunks.length === 0) return reject(new Error(`The audio could not be read: ${Buffer.concat(errors).toString("utf8").trim().split("\n").at(-1) ?? `ffmpeg exited with ${code}`}`));
      resolve(samplesFrom(chunks));
    });
  });
}
