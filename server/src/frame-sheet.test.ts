import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runFfmpeg } from "./ffmpeg.js";
import { composeFrameSheet, extractFrameAt, extractFrameSeries, sheetSize } from "./frame-sheet.js";
import { testBudget } from "./test-budget.js";

const TILE_WIDTH = 320;
const TILE_HEIGHT = 200;
const GAP = 4;
const FPS = 10;
const LAYOUT = { columns: 2, tileWidth: TILE_WIDTH, tileHeight: TILE_HEIGHT };

type Pixel = { red: number; green: number; blue: number };

async function pixelAt(image: Buffer, x: number, y: number): Promise<Pixel> {
  const data = await sharp(image).extract({ left: Math.round(x), top: Math.round(y), width: 1, height: 1 }).raw().toBuffer();
  return { red: data[0]!, green: data[1]!, blue: data[2]! };
}

async function meanGrey(image: Buffer | string): Promise<number> {
  const data = await sharp(image).greyscale().raw().toBuffer();
  return data.reduce((total, value) => total + value, 0) / data.length;
}

async function brightPixels(image: Buffer, region: { left: number; top: number; width: number; height: number }): Promise<number> {
  const data = await sharp(image).extract(region).greyscale().raw().toBuffer();
  return data.filter((value) => value > 190).length;
}

describe("frame sheet", () => {
  let dir = "";
  let black = "";
  let grey = "";
  let ramp = "";

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "videobook-frame-sheet-"));
    black = join(dir, "black.png");
    grey = join(dir, "grey.png");
    ramp = join(dir, "ramp.mp4");
    await sharp({ create: { width: 64, height: 40, channels: 3, background: "#000000" } }).png().toFile(black);
    await sharp({ create: { width: 64, height: 40, channels: 3, background: "#404040" } }).png().toFile(grey);
    await runFfmpeg([
      "-y", "-f", "lavfi", "-i", `color=c=black:s=160x100:r=${FPS}:d=4,geq=lum='clip(40+N*5,0,255)':cb=128:cr=128`,
      "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv420p", "-g", "20", ramp,
    ]);
  }, testBudget(60_000));

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("lays tiles out in rows with a gap, on the sheet size it reports", async () => {
    expect(sheetSize(3, LAYOUT)).toEqual({ width: 2 * (TILE_WIDTH + GAP) + GAP, height: 2 * (TILE_HEIGHT + GAP) + GAP, rows: 2 });
    const sheet = await composeFrameSheet([{ path: grey, label: "" }, { path: black, label: "" }, { path: grey, label: "" }], LAYOUT);
    const meta = await sharp(sheet.jpeg).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([sheet.width, sheet.height, "jpeg"]);
    expect(sheet).toMatchObject({ columns: 2, rows: 2 });
    const [first, second, third, empty] = await Promise.all([
      pixelAt(sheet.jpeg, GAP + 160, GAP + 100),
      pixelAt(sheet.jpeg, 2 * GAP + TILE_WIDTH + 160, GAP + 100),
      pixelAt(sheet.jpeg, GAP + 160, 2 * GAP + TILE_HEIGHT + 100),
      pixelAt(sheet.jpeg, 2 * GAP + TILE_WIDTH + 160, 2 * GAP + TILE_HEIGHT + 100),
    ]);
    expect(first.red).toBeGreaterThan(50);
    expect(second.red).toBeLessThan(12);
    expect(third.red).toBeGreaterThan(50);
    expect(empty.red).toBeLessThan(20);
  });

  it("writes each label in light digits on a dark backing, top left of its tile", async () => {
    const labelled = await composeFrameSheet([{ path: grey, label: "8.88" }, { path: grey, label: "" }], LAYOUT);
    const corner = { left: GAP, top: GAP, width: 80, height: 30 };
    expect(await brightPixels(labelled.jpeg, corner)).toBeGreaterThan(60);
    expect(await brightPixels(labelled.jpeg, { ...corner, left: 2 * GAP + TILE_WIDTH })).toBe(0);
    const fewer = await composeFrameSheet([{ path: grey, label: "1.11" }], { ...LAYOUT, columns: 1 });
    expect(await brightPixels(fewer.jpeg, corner)).toBeLessThan(await brightPixels(labelled.jpeg, corner));
    const backing = await pixelAt(labelled.jpeg, GAP + 4, GAP + 4);
    expect(backing.red).toBeLessThan(40);
  });

  it("writes a label with letters, such as a shot id and its time, in pixel type", async () => {
    const labelled = await composeFrameSheet([{ path: grey, label: "s001 1.50" }, { path: grey, label: "8.88" }], LAYOUT);
    const corner = { left: GAP, top: GAP, width: 120, height: 30 };
    expect(await brightPixels(labelled.jpeg, corner)).toBeGreaterThan(60);
    expect(await brightPixels(labelled.jpeg, { ...corner, left: 2 * GAP + TILE_WIDTH })).toBeGreaterThan(60);
  });

  it("draws the outline in amber and the grid in cyan at tenths of the tile", async () => {
    const outline = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
    const sheet = await composeFrameSheet([{ path: black, label: "", outline }, { path: black, label: "", grid: true }], LAYOUT);
    const edge = await pixelAt(sheet.jpeg, GAP + 0.25 * TILE_WIDTH, GAP + 0.5 * TILE_HEIGHT);
    expect(edge.red).toBeGreaterThan(150);
    expect(edge.red).toBeGreaterThan(edge.blue + 60);
    const inside = await pixelAt(sheet.jpeg, GAP + 0.5 * TILE_WIDTH + 7, GAP + 0.5 * TILE_HEIGHT + 7);
    expect(inside.red).toBeLessThan(30);
    const gridOrigin = 2 * GAP + TILE_WIDTH;
    const line = await pixelAt(sheet.jpeg, gridOrigin + 0.3 * TILE_WIDTH, GAP + 0.45 * TILE_HEIGHT);
    expect(line.blue).toBeGreaterThan(line.red + 30);
    expect(line.blue).toBeGreaterThan(70);
    const between = await pixelAt(sheet.jpeg, gridOrigin + 0.35 * TILE_WIDTH, GAP + 0.45 * TILE_HEIGHT);
    expect(between.blue).toBeLessThan(30);
  });

  it("refuses an empty sheet", async () => {
    await expect(composeFrameSheet([], LAYOUT)).rejects.toThrow("at least one frame");
  });

  it("pulls the frames asked for in one pass, each the frame showing at its time", async () => {
    const scratch = await mkdtemp(join(dir, "series-"));
    const frameOffsets = [0, 3, 6, 9, 12, 15];
    const paths = await extractFrameSeries(ramp, { startSeconds: 0.5, fps: FPS, frameOffsets, width: 80, height: 50 }, scratch);
    expect(paths).toHaveLength(6);
    const means = await Promise.all(paths.map((path) => meanGrey(path)));
    const steps = means.slice(1).map((mean, index) => mean - means[index]!);
    for (const step of steps) expect(step).toBeGreaterThan(12);
    for (const position of [0, 3, 5]) {
      const single = join(scratch, `single-${position}.jpg`);
      await extractFrameAt(ramp, { seconds: 0.5 + frameOffsets[position]! / FPS, width: 80, height: 50 }, single);
      expect(Math.abs((await meanGrey(single)) - means[position]!)).toBeLessThan(2.5);
    }
  }, testBudget(60_000));

  it("stops at the clip's end instead of inventing frames", async () => {
    const scratch = await mkdtemp(join(dir, "tail-"));
    const paths = await extractFrameSeries(ramp, { startSeconds: 3.5, fps: FPS, frameOffsets: [0, 2, 4, 6, 8, 10], width: 80, height: 50 }, scratch);
    expect(paths).toHaveLength(3);
  }, testBudget(60_000));

  it("crops a single frame to the part asked for", async () => {
    const scratch = await mkdtemp(join(dir, "crop-"));
    const split = join(dir, "split.mp4");
    await runFfmpeg([
      "-y", "-f", "lavfi", "-i", "color=c=white:s=160x100:r=10:d=1,drawbox=x=0:y=0:w=80:h=100:color=black:t=fill",
      "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv420p", split,
    ]);
    const left = join(scratch, "left.jpg");
    const right = join(scratch, "right.jpg");
    await extractFrameAt(split, { seconds: 0.2, width: 80, height: 100, crop: { x: 0, y: 0, width: 0.5, height: 1 } }, left);
    await extractFrameAt(split, { seconds: 0.2, width: 80, height: 100, crop: { x: 0.5, y: 0, width: 0.5, height: 1 } }, right);
    expect(await meanGrey(left)).toBeLessThan(20);
    expect(await meanGrey(right)).toBeGreaterThan(235);
  }, testBudget(60_000));
});
