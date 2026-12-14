import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AUDIO_OPTS, FFMPEG, probeVideo, runFfmpeg, withQuietFfmpegArgs } from "../ffmpeg.js";
import { testBudget } from "../test-budget.js";
import { replaceTakeAudioWithSource } from "./remake-audio.js";

async function makeClip(path: string, durationSec: number, color: string, audioFilter: string | null): Promise<void> {
  const args = [
    "-y",
    "-f", "lavfi", "-i", `color=c=${color}:s=144x256:r=24:d=${durationSec}`,
    ...(audioFilter ? ["-f", "lavfi", "-i", audioFilter] : []),
    "-map", "0:v:0",
    ...(audioFilter ? ["-map", "1:a:0"] : []),
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    ...(audioFilter ? AUDIO_OPTS : ["-an"]),
    "-t", String(durationSec),
    "-movflags", "+faststart",
    path,
  ];
  await runFfmpeg(args);
}

async function measureAudioRms(videoPath: string, startSec: number, durationSec: number): Promise<number> {
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      FFMPEG,
      withQuietFfmpegArgs([
        "-ss", String(startSec),
        "-t", String(durationSec),
        "-i", videoPath,
        "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1",
      ]),
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.resume();
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg rms decode exited ${code}`));
    });
  });
  const pcm = Buffer.concat(chunks);
  const sampleCount = Math.floor(pcm.length / 2);
  if (sampleCount === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < sampleCount * 2; i += 2) {
    const normalized = pcm.readInt16LE(i) / 32768;
    sumSq += normalized * normalized;
  }
  return Math.sqrt(sumSq / sampleCount);
}

describe("remake audio replacement", () => {
  let scratch = "";

  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), "videobook-remake-audio-test-"));
  });

  afterAll(async () => {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  });

  it("replaces generated audio on an equal-length take with the source window audio", async () => {
    const sourcePath = join(scratch, "eq-source.mp4");
    const takePath = join(scratch, "eq-take.mp4");
    const outPath = join(scratch, "eq-out.mp4");

    await makeClip(sourcePath, 3, "navy", "aevalsrc='if(lt(t,1.4),0.6*sin(2*PI*440*t),0)':s=44100:d=3");
    await makeClip(takePath, 3, "olive", "aevalsrc='if(gt(t,1.6),0.6*sin(2*PI*1000*t),0)':s=32000:d=3");

    const takeProbe = await probeVideo(takePath);
    const result = await replaceTakeAudioWithSource({ takeVideoPath: takePath, sourceWindowPath: sourcePath, outputPath: outPath });

    expect(result.hasAudio).toBe(true);
    expect(result.fit).toBe("exact");
    expect(result.outputProbe.width).toBe(takeProbe.width);
    expect(result.outputProbe.height).toBe(takeProbe.height);
    expect(result.outputProbe.videoDuration).toBeCloseTo(3, 1);
    expect(result.outputProbe.audioDuration).toBeCloseTo(3, 1);

    expect(await measureAudioRms(outPath, 0.2, 1.0)).toBeGreaterThan(0.25);
    expect(await measureAudioRms(outPath, 1.8, 1.0)).toBeLessThan(0.02);
  }, testBudget(30_000));

  it("cuts source audio at the end when the take is shorter than the source window without stretching", async () => {
    const sourcePath = join(scratch, "short-source.mp4");
    const takePath = join(scratch, "short-take.mp4");
    const outPath = join(scratch, "short-out.mp4");

    await makeClip(
      sourcePath,
      4,
      "navy",
      "aevalsrc='if(between(t,0.5,1.5)+between(t,2.5,3.9),0.6*sin(2*PI*440*t),0)':s=44100:d=4",
    );
    await makeClip(takePath, 2, "olive", "sine=frequency=1000:sample_rate=44100:duration=2");

    const result = await replaceTakeAudioWithSource({ takeVideoPath: takePath, sourceWindowPath: sourcePath, outputPath: outPath });

    expect(result.hasAudio).toBe(true);
    expect(result.fit).toBe("trimmed");
    expect(result.outputProbe.videoDuration).toBeCloseTo(2, 1);
    expect(result.outputProbe.audioDuration).toBeCloseTo(2, 1);

    expect(await measureAudioRms(outPath, 0.05, 0.3)).toBeLessThan(0.02);
    expect(await measureAudioRms(outPath, 0.65, 0.7)).toBeGreaterThan(0.25);
    expect(await measureAudioRms(outPath, 1.65, 0.3)).toBeLessThan(0.02);
  }, testBudget(30_000));

  it("pads silence at the end when the take is longer than the source window without stretching", async () => {
    const sourcePath = join(scratch, "long-source.mp4");
    const takePath = join(scratch, "long-take.mp4");
    const outPath = join(scratch, "long-out.mp4");

    await makeClip(sourcePath, 2, "navy", "aevalsrc='if(gt(t,0.5),0.6*sin(2*PI*440*t),0)':s=44100:d=2");
    await makeClip(takePath, 4, "olive", "sine=frequency=1000:sample_rate=44100:duration=4");

    const result = await replaceTakeAudioWithSource({ takeVideoPath: takePath, sourceWindowPath: sourcePath, outputPath: outPath });

    expect(result.hasAudio).toBe(true);
    expect(result.fit).toBe("padded-silence");
    expect(result.outputProbe.videoDuration).toBeCloseTo(4, 1);
    expect(result.outputProbe.audioDuration).toBeCloseTo(4, 1);

    expect(await measureAudioRms(outPath, 0.05, 0.3)).toBeLessThan(0.02);
    expect(await measureAudioRms(outPath, 0.65, 1.1)).toBeGreaterThan(0.25);
    expect(await measureAudioRms(outPath, 2.2, 1.6)).toBeLessThan(0.02);
  }, testBudget(30_000));

  it("ships silent when the source window has no audio track even if the take had generated audio", async () => {
    const sourcePath = join(scratch, "silent-source.mp4");
    const takePath = join(scratch, "noisy-take.mp4");
    const outPath = join(scratch, "silent-out.mp4");

    await makeClip(sourcePath, 3, "navy", null);
    await makeClip(takePath, 3, "olive", "sine=frequency=880:sample_rate=44100:duration=3");

    const result = await replaceTakeAudioWithSource({ takeVideoPath: takePath, sourceWindowPath: sourcePath, outputPath: outPath });

    expect(result.hasAudio).toBe(false);
    expect(result.fit).toBe("silent-source");
    expect(result.sourceAudioDurationSeconds).toBeNull();
    expect(result.outputProbe.hasAudio).toBe(false);
    expect(result.outputProbe.videoDuration).toBeCloseTo(3, 1);
  }, testBudget(30_000));
});
