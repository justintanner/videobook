import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FFMPEG, FFPROBE, probeVideo } from "../ffmpeg.js";
import { spliceVideoChain, spliceVideoFiles } from "./splice-video.js";
import { testBudget } from "../test-budget.js";

const execFileAsync = promisify(execFile);

describe("splice video files", () => {
  let tempDir: string;
  let firstPath: string;
  let secondPath: string;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videocity-splice-video-"));
    firstPath = join(tempDir, "first.mp4");
    secondPath = join(tempDir, "second.mp4");
    await execFileAsync(FFMPEG, [
      "-y",
      "-f", "lavfi", "-i", "color=c=blue:s=160x90:r=10:d=1",
      "-f", "lavfi", "-i", "color=c=red:s=160x90:r=10:d=1",
      "-f", "lavfi", "-i", "color=c=blue:s=160x90:r=10:d=1",
      "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
      "-map", "[v]",
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      firstPath,
    ]);
    await execFileAsync(FFMPEG, [
      "-y",
      "-f", "lavfi", "-i", "color=c=blue:s=160x90:r=10:d=1",
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      secondPath,
    ]);
  }, testBudget(30_000));

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("concatenates both complete clips when overlap is zero", async () => {
    const first = await probeVideo(firstPath);
    const second = await probeVideo(secondPath);
    const outputPath = join(tempDir, "concat.mp4");

    const result = await spliceVideoFiles({
      firstPath,
      secondPath,
      outputPath,
      width: first.width,
      height: first.height,
      fps: first.fps,
      firstDuration: first.videoDuration,
      secondDuration: second.videoDuration,
      withAudio: false,
      overlap: 0,
    });

    const output = await probeVideo(outputPath);
    expect(result).toEqual({
      timestamp: first.videoDuration,
      frameIndex: null,
      score: null,
    });
    expect(output.videoDuration).toBeCloseTo(first.videoDuration + second.videoDuration, 1);
  }, testBudget(30_000));

  it("only searches for a match inside the requested tail overlap", async () => {
    const first = await probeVideo(firstPath);
    const second = await probeVideo(secondPath);
    const outputPath = join(tempDir, "overlap.mp4");

    const result = await spliceVideoFiles({
      firstPath,
      secondPath,
      outputPath,
      width: first.width,
      height: first.height,
      fps: first.fps,
      firstDuration: first.videoDuration,
      secondDuration: second.videoDuration,
      withAudio: false,
      overlap: 1,
    });

    const output = await probeVideo(outputPath);
    expect(result.timestamp).toBeGreaterThanOrEqual(first.videoDuration - 1.1);
    expect(result.timestamp).toBeLessThan(first.videoDuration);
    expect(result.frameIndex).not.toBeNull();
    expect(result.score).not.toBeNull();
    expect(output.videoDuration).toBeCloseTo(result.timestamp + second.videoDuration, 1);
  }, testBudget(30_000));

  it("concatenates three complete clips in order", async () => {
    const first = await probeVideo(firstPath);
    const second = await probeVideo(secondPath);
    const thirdPath = join(tempDir, "third.mp4");
    await execFileAsync(FFMPEG, [
      "-y",
      "-f", "lavfi", "-i", "color=c=green:s=160x90:r=10:d=1",
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      thirdPath,
    ]);
    const third = await probeVideo(thirdPath);
    const outputPath = join(tempDir, "concat-three.mp4");

    const result = await spliceVideoChain({
      clips: [
        { path: firstPath, duration: first.videoDuration, hasAudio: false },
        { path: secondPath, duration: second.videoDuration, hasAudio: false },
        { path: thirdPath, duration: third.videoDuration, hasAudio: false },
      ],
      outputPath,
      workDir: tempDir,
      width: first.width,
      height: first.height,
      fps: first.fps,
      overlap: 0,
    });

    const output = await probeVideo(outputPath);
    expect(result.frameIndex).toBeNull();
    expect(output.videoDuration).toBeCloseTo(
      first.videoDuration + second.videoDuration + third.videoDuration,
      1,
    );
  }, testBudget(30_000));

  it("rejects a completed file whose duration is shorter than both clips", async () => {
    const first = await probeVideo(firstPath);
    const second = await probeVideo(secondPath);
    await expect(spliceVideoFiles({
      firstPath,
      secondPath,
      outputPath: join(tempDir, "truncated.mp4"),
      width: first.width,
      height: first.height,
      fps: first.fps,
      firstDuration: first.videoDuration,
      secondDuration: second.videoDuration + 2,
      withAudio: false,
      overlap: 0,
    })).rejects.toThrow("does not match expected");
  }, testBudget(30_000));

  it("rejects negative overlap", async () => {
    const first = await probeVideo(firstPath);
    const second = await probeVideo(secondPath);
    await expect(spliceVideoFiles({
      firstPath,
      secondPath,
      outputPath: join(tempDir, "invalid.mp4"),
      width: first.width,
      height: first.height,
      fps: first.fps,
      firstDuration: first.videoDuration,
      secondDuration: second.videoDuration,
      withAudio: false,
      overlap: -1,
    })).rejects.toThrow("non-negative");
  });
});

type TimedClip = { frames: number; sampleRate: number; audioBitrate: string; gray: number };

const MADMEN_CUT_CLIPS: TimedClip[] = [
  { frames: 54, sampleRate: 48_000, audioBitrate: "128k", gray: 0x10 },
  { frames: 124, sampleRate: 44_100, audioBitrate: "192k", gray: 0x60 },
  { frames: 167, sampleRate: 48_000, audioBitrate: "128k", gray: 0xb0 },
  { frames: 174, sampleRate: 44_100, audioBitrate: "192k", gray: 0x38 },
  { frames: 167, sampleRate: 48_000, audioBitrate: "128k", gray: 0xe0 },
];

async function makeTimedClip(path: string, clip: TimedClip): Promise<void> {
  const seconds = clip.frames / 25;
  const color = clip.gray.toString(16).padStart(2, "0").repeat(3);
  await execFileAsync(FFMPEG, [
    "-y",
    "-f", "lavfi", "-i", `color=c=0x${color}:s=108x192:r=25`,
    "-f", "lavfi", "-i", `sine=frequency=440:sample_rate=${clip.sampleRate}:duration=${seconds}`,
    "-frames:v", String(clip.frames),
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", clip.audioBitrate, "-ac", "2", "-ar", String(clip.sampleRate),
    path,
  ]);
}

async function decodedAudioEnd(path: string): Promise<number> {
  const { stdout } = await execFileAsync(FFPROBE, [
    "-v", "error", "-select_streams", "a:0",
    "-show_entries", "packet=pts_time:stream=sample_rate",
    "-of", "json", path,
  ]);
  const probe = JSON.parse(stdout) as { packets: Array<{ pts_time: string }>; streams: Array<{ sample_rate: string }> };
  const last = probe.packets[probe.packets.length - 1]!;
  return Number(last.pts_time) + 1024 / Number(probe.streams[0]!.sample_rate);
}

async function frameGrays(path: string): Promise<number[]> {
  const { stdout } = await execFileAsync(FFMPEG, [
    "-v", "error", "-i", path,
    "-vf", "scale=1:1,format=gray", "-f", "rawvideo", "-",
  ], { encoding: "buffer", maxBuffer: 1 << 20 });
  return [...stdout];
}

function cutFrames(grays: number[]): number[] {
  return grays.flatMap((gray, index) => index > 0 && Math.abs(gray - grays[index - 1]!) > 24 ? [index] : []);
}

describe("splice video chain with overlap 0", () => {
  let tempDir: string;
  let paths: string[];

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videocity-splice-exact-"));
    paths = MADMEN_CUT_CLIPS.map((_, index) => join(tempDir, `clip${index + 1}.mp4`));
    await Promise.all(MADMEN_CUT_CLIPS.map((clip, index) => makeTimedClip(paths[index]!, clip)));
  }, testBudget(60_000));

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("keeps every frame of five clips whose audio decodes past their last frame, with each cut on the frames before it", async () => {
    const clips = await Promise.all(paths.map(async (path) => {
      const probed = await probeVideo(path);
      return { path, duration: probed.videoDuration, hasAudio: probed.hasAudio, audioEnd: await decodedAudioEnd(path) };
    }));
    clips.forEach((clip, index) => {
      expect(clip.duration).toBeCloseTo(MADMEN_CUT_CLIPS[index]!.frames / 25, 6);
      expect(clip.audioEnd).toBeGreaterThan(clip.duration);
    });
    const outputPath = join(tempDir, "spliced.mp4");

    const result = await spliceVideoChain({
      clips: clips.map(({ path, duration, hasAudio }) => ({ path, duration, hasAudio })),
      outputPath,
      workDir: tempDir,
      width: 108,
      height: 192,
      fps: 25,
      overlap: 0,
    });

    const grays = await frameGrays(outputPath);
    expect(grays).toHaveLength(686);
    expect(cutFrames(grays)).toEqual([54, 178, 345, 519]);
    expect(cutFrames(grays).map((frame) => frame / 25)).toEqual([2.16, 7.12, 13.8, 20.76]);
    expect(result).toEqual({ timestamp: 20.76, frameIndex: null, score: null });
    const output = await probeVideo(outputPath);
    expect(output.videoDuration).toBeCloseTo(27.44, 6);
    expect(output.audioDuration).toBeLessThan(27.44 + 1024 / 48_000);
  }, testBudget(90_000));
});
