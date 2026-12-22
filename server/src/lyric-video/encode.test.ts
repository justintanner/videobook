import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runFfmpeg } from "../ffmpeg.js";
import { testBudget } from "../test-budget.js";
import { encodeMaster, masterFrameCount, verifyMaster } from "./encode.js";
import { countFlashes } from "./flash.js";
import { lyricFrameName } from "./frames.js";

const FPS = 24;
const WIDTH = 320;
const HEIGHT = 180;
const SONG_SECONDS = 1.02;

let root = "";
let framesDir = "";
let song = "";

async function writeFrames(dir: string, count: number): Promise<void> {
  await mkdir(dir, { recursive: true });
  await Promise.all(Array.from({ length: count }, (_, i) => sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: { r: 40 + i * 6, g: 90, b: 200 - i * 4 } } })
    .jpeg({ quality: 95 })
    .toFile(join(dir, lyricFrameName(i)))));
}

function out(name: string): string {
  return join(root, name);
}

describe("encodeMaster and verifyMaster", () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-lyric-encode-"));
    framesDir = join(root, "frames");
    await writeFrames(framesDir, masterFrameCount(SONG_SECONDS, FPS));
    song = join(root, "song.wav");
    await runFfmpeg(["-y", "-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${SONG_SECONDS}`, "-ac", "2", song]);
  }, testBudget(60_000));

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("encodes frames and a sine tone into a master that verifyMaster accepts", async () => {
    const master = await encodeMaster(framesDir, song, { outPath: out("master.mp4"), fps: FPS, duration: 1 });
    const check = await verifyMaster(master.path, master.expected);

    expect(master.expected).toEqual({ frames: 24, fps: FPS, width: WIDTH, height: HEIGHT });
    expect(check.problems).toEqual([]);
    expect(check).toMatchObject({
      ok: true,
      stream: { codec_name: "h264", pix_fmt: "yuv420p", color_space: "bt709", color_primaries: "bt709", color_transfer: "iec61966-2-1", color_range: "tv" },
      width: WIDTH,
      height: HEIGHT,
      frames: 24,
      frameRate: "24/1",
      audio: "aac",
    });
    expect(check.videoDuration).toBeCloseTo(1, 6);
    expect(existsSync(`${master.path}.partial.mp4`)).toBe(false);
    expect((await countFlashes(master.path)).pass).toBe(true);
  }, testBudget(120_000));

  it("keeps every frame of a song that ends inside its last frame", async () => {
    const master = await encodeMaster(framesDir, song, { outPath: out("inside.mp4"), fps: FPS, duration: SONG_SECONDS });
    const check = await verifyMaster(master.path, master.expected);

    expect(master.expected.frames).toBe(Math.ceil(SONG_SECONDS * FPS));
    expect(check.problems).toEqual([]);
    expect(check.frames).toBe(25);
    expect(check.audioDuration).not.toBeNull();
    expect(check.audioDuration!).toBeGreaterThan(SONG_SECONDS - 0.03);
    expect(check.audioDuration!).toBeLessThanOrEqual(25 / FPS + 0.03);
  }, testBudget(120_000));

  it("rejects a file without the colour tags, with a missing frame or without audio, and says why", async () => {
    const expected = { frames: 24, fps: FPS, width: WIDTH, height: HEIGHT };
    const plain = out("plain.mp4");
    await runFfmpeg(["-y", "-framerate", String(FPS), "-i", join(framesDir, "f%05d.jpg"), "-i", song, "-frames:v", "24", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-colorspace", "unknown", "-c:a", "aac", "-shortest", plain]);
    const untagged = await verifyMaster(plain, expected);
    expect(untagged.ok).toBe(false);
    expect(untagged.problems).toEqual(expect.arrayContaining([
      "color_space is missing, want bt709",
      "color_primaries is missing, want bt709",
      "color_transfer is missing, want iec61966-2-1",
    ]));
    expect(untagged.problems.some((problem) => /frames|size|audio/.test(problem))).toBe(false);

    const short = await encodeMaster(framesDir, song, { outPath: out("short.mp4"), fps: FPS, duration: 23 / FPS });
    const missingFrame = await verifyMaster(short.path, expected);
    expect(missingFrame.ok).toBe(false);
    expect(missingFrame.problems).toEqual(["23 frames, expected 24 (is the song shorter than the film? -shortest cut it)"]);

    const master = await encodeMaster(framesDir, song, { outPath: out("silent-source.mp4"), fps: FPS, duration: 1 });
    const silent = out("silent.mp4");
    await runFfmpeg(["-y", "-i", master.path, "-map", "0:v:0", "-c", "copy", silent]);
    expect((await verifyMaster(silent, expected)).problems).toEqual(["no audio stream"]);

    expect((await verifyMaster(master.path, { ...expected, width: 640, height: 360 })).problems).toEqual(["size 320x180, want 640x360"]);
  }, testBudget(180_000));

  it("refuses frames with a hole, a song with no frame, and leaves no partial file when ffmpeg fails", async () => {
    const holed = join(root, "holed");
    await cp(framesDir, holed, { recursive: true });
    await rm(join(holed, lyricFrameName(10)));
    await expect(encodeMaster(holed, song, { outPath: out("holed.mp4"), fps: FPS, duration: 1 }))
      .rejects.toThrow(`1 of 24 frames are missing in ${holed} (first: f00010.jpg at 0.42 s)`);
    await expect(encodeMaster(framesDir, song, { outPath: out("empty.mp4"), fps: FPS, duration: 0 })).rejects.toThrow("has no frame at 24 fps");

    await expect(encodeMaster(framesDir, join(root, "no-song.wav"), { outPath: out("broken.mp4"), fps: FPS, duration: 1 })).rejects.toThrow("ffmpeg failed");
    expect((await readdir(root)).filter((name) => name.startsWith("broken"))).toEqual([]);
  }, testBudget(60_000));
});
