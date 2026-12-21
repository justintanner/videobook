import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runFfmpeg } from "../ffmpeg.js";
import { testBudget } from "../test-budget.js";
import { countFlashes, countLuminanceFlashes } from "./flash.js";

const WIDTH = 96;
const HEIGHT = 54;
const FPS = 24;

let root = "";

function flat(level: number): Float32Array {
  return new Float32Array(WIDTH * HEIGHT).fill(level);
}

function strobe(perSecond: number, seconds = 3, area = 1): Float32Array[] {
  const period = FPS / perSecond;
  const lit = Math.trunc(WIDTH * area);
  return Array.from({ length: Math.trunc(seconds * FPS) }, (_, i) => {
    const frame = flat(0.05);
    if (Math.trunc(i / (period / 2)) % 2 !== 1) return frame;
    for (let y = 0; y < HEIGHT; y += 1) frame.fill(0.7, y * WIDTH, y * WIDTH + lit);
    return frame;
  });
}

async function videoFromLevels(name: string, levels: readonly number[]): Promise<string> {
  const dir = join(root, name);
  await mkdir(dir);
  await Promise.all(levels.map((level, i) => sharp({ create: { width: 192, height: 108, channels: 3, background: { r: level, g: level, b: level } } })
    .png()
    .toFile(join(dir, `f${String(i).padStart(5, "0")}.png`))));
  const out = join(root, `${name}.mp4`);
  await runFfmpeg(["-y", "-framerate", String(FPS), "-i", join(dir, "f%05d.png"), "-c:v", "libx264", "-pix_fmt", "yuv420p", out]);
  return out;
}

describe("countLuminanceFlashes", () => {
  it("passes a strobe at 2 a second, fails one at 6 and allows a flicker in under a quarter of the frame", () => {
    const ok = countLuminanceFlashes(strobe(2));
    expect(ok.pass).toBe(true);
    expect(ok.worstPerSecond).toBeLessThanOrEqual(3);

    const bad = countLuminanceFlashes(strobe(6));
    expect(bad.pass).toBe(false);
    expect(bad.worstPerSecond).toBeGreaterThan(3);
    expect(bad.fails.length).toBeGreaterThan(0);
    expect(bad.worstPerSecond).toBe(6);
    expect(bad.fails[0]).toEqual({ t: 0, count: 5 });

    const small = countLuminanceFlashes(strobe(6, 3, 0.2));
    expect(small.pass).toBe(true);
    expect(small.flashes).toBe(0);
  });

  it("counts one dark, white, dark strobe once", () => {
    const frames = Array.from({ length: 48 }, (_, i) => flat(i === 10 || i === 11 ? 0.9 : 0.05));
    const report = countLuminanceFlashes(frames);

    expect(report).toMatchObject({ flashes: 1, worstPerSecond: 1, pass: true, flashTimes: [0.417], seconds: 2 });
  });

  it("counts a slow fade from dark to white as no flash", () => {
    const frames = Array.from({ length: 48 }, (_, i) => flat(0.05 + (0.85 * i) / 47));
    const report = countLuminanceFlashes(frames);

    expect(report).toMatchObject({ flashes: 0, worstPerSecond: 0, pass: true, fails: [], flashTimes: [] });
  });

  it("ignores changes where both states are bright", () => {
    const frames = Array.from({ length: 48 }, (_, i) => flat(i % 2 === 0 ? 0.82 : 0.98));
    expect(countLuminanceFlashes(frames).flashes).toBe(0);
  });
});

describe("countFlashes", () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-lyric-flash-"));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reads a video at 24 fps and fails a full-frame strobe at 6 a second", async () => {
    const path = await videoFromLevels("strobe", Array.from({ length: 72 }, (_, i) => (Math.trunc(i / 2) % 2 === 1 ? 235 : 20)));
    const report = await countFlashes(path);

    expect(report.seconds).toBe(3);
    expect(report.pass).toBe(false);
    expect(report.worstPerSecond).toBe(6);
    expect(report.flashTimes.slice(0, 3)).toEqual([0.083, 0.25, 0.417]);
  }, testBudget(60_000));

  it("passes a video that fades from black to white", async () => {
    const path = await videoFromLevels("fade", Array.from({ length: 48 }, (_, i) => Math.round(16 + (219 * i) / 47)));
    const report = await countFlashes(path);

    expect(report).toMatchObject({ seconds: 2, flashes: 0, worstPerSecond: 0, pass: true });
  }, testBudget(60_000));

  it("names a file it cannot read", async () => {
    await expect(countFlashes(join(root, "missing.mp4"))).rejects.toThrow("ffmpeg could not read");
  }, testBudget(30_000));
});
