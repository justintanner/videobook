import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import sharp from "sharp";
import type { Engine } from "videobook-engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEngineForTest } from "../engine.js";
import { runFfmpeg } from "../ffmpeg.js";
import { toolSpendsMoney } from "../paid-tools.js";
import { waitForBookQueuesIdleForTests } from "../queue.js";
import { createTestClient } from "../test-client.js";
import { testBudget } from "../test-budget.js";

const WIDTH = 160;
const HEIGHT = 100;
const FPS = 10;
const SECONDS = 4;
const TILE_GAP = 4;

type SheetFrame = { seconds: number; row: number; column: number };

type SheetAnswer = {
  asset_id: string;
  start_seconds: number;
  interval_seconds: number;
  frames: SheetFrame[];
  sheet: { columns: number; rows: number; tile_width: number; tile_height: number; width: number; height: number; reading: string };
};

function text(result: { content?: unknown }): string {
  return (result.content as Array<{ text: string }>)[0]!.text;
}

function answerOf(result: { content?: unknown }): SheetAnswer {
  return JSON.parse(text(result)) as SheetAnswer;
}

function pictureOf(result: { content?: unknown }): Buffer {
  const block = (result.content as Array<{ type: string; data?: string; mimeType?: string }>).find((entry) => entry.type === "image");
  if (!block?.data || block.mimeType !== "image/jpeg") throw new Error("The result carries no JPEG picture");
  return Buffer.from(block.data, "base64");
}

async function meanGrey(image: Buffer | string, region?: { left: number; top: number; width: number; height: number }): Promise<number> {
  const picture = region ? sharp(image).extract(region) : sharp(image);
  const data = await picture.greyscale().raw().toBuffer();
  return data.reduce((total, value) => total + value, 0) / data.length;
}

function lowerHalf(answer: SheetAnswer, frame: SheetFrame): { left: number; top: number; width: number; height: number } {
  const half = Math.floor(answer.sheet.tile_height / 2);
  return {
    left: TILE_GAP + (frame.column - 1) * (answer.sheet.tile_width + TILE_GAP),
    top: TILE_GAP + (frame.row - 1) * (answer.sheet.tile_height + TILE_GAP) + half,
    width: answer.sheet.tile_width,
    height: answer.sheet.tile_height - half,
  };
}

describe("contact_sheet tool", () => {
  let dir = "";
  let ramp = "";
  let client: Client;
  let engine: Engine;
  let bookId = "";
  let assetId = "";

  async function frameBrightness(seconds: number): Promise<number> {
    const path = join(dir, `frame-${Math.round(seconds * 1000)}.png`);
    await runFfmpeg(["-y", "-ss", String(seconds), "-i", ramp, "-frames:v", "1", path]);
    return meanGrey(path);
  }

  async function fileNames(): Promise<string[]> {
    const manifest = await engine.files.manifest(assetId);
    if (!manifest.ok) throw new Error(manifest.error.message);
    return manifest.value.files.map((file) => file.name).sort();
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "videobook-contact-sheet-tool-"));
    ramp = join(dir, "ramp.mp4");
    await runFfmpeg([
      "-y", "-f", "lavfi", "-i", `color=c=black:s=${WIDTH}x${HEIGHT}:r=${FPS}:d=${SECONDS},geq=lum='clip(40+N*5,0,255)':cb=128:cr=128`,
      "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv420p", "-g", "20", ramp,
    ]);
    engine = createEngineForTest(dir);
    bookId = engine.book.get().bookId;
    const asset = await engine.artifacts.create("video", "Ramp");
    if (!asset.ok) throw new Error(asset.error.message);
    assetId = asset.value.artifactId;
    const written = await engine.files.write(assetId, "original.mp4", await readFile(ramp));
    if (!written.ok) throw new Error(written.error.message);
    client = await createTestClient(dir);
    await waitForBookQueuesIdleForTests();
  }, testBudget(60_000));

  afterAll(async () => {
    await client?.close();
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("is free and listed as read-only", async () => {
    expect(toolSpendsMoney("contact_sheet")).toBe(false);
    const listed = await client.listTools();
    const tool = listed.tools.find((entry) => entry.name === "contact_sheet");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it("returns 24 frames across the clip by default, each tile the frame at its time", async () => {
    const result = await client.callTool({ name: "contact_sheet", arguments: { book_id: bookId, asset_id: assetId } });
    expect(result.isError, text(result)).toBeFalsy();
    const answer = answerOf(result);
    expect(answer).toMatchObject({ asset_id: assetId, start_seconds: 0 });
    expect(answer.frames).toHaveLength(24);
    expect(answer.frames[0]).toEqual({ seconds: 0, row: 1, column: 1 });
    expect(answer.frames.at(-1)!.seconds).toBe(3.9);
    expect(answer.sheet).toMatchObject({ columns: 5, rows: 5 });
    expect(answer.sheet.reading).toContain("time in seconds");

    const picture = pictureOf(result);
    const meta = await sharp(picture).metadata();
    expect([meta.width, meta.height]).toEqual([answer.sheet.width, answer.sheet.height]);
    for (const frame of [answer.frames[0]!, answer.frames[7]!, answer.frames[16]!, answer.frames[23]!]) {
      const [tile, source] = await Promise.all([meanGrey(picture, lowerHalf(answer, frame)), frameBrightness(frame.seconds)]);
      expect(Math.abs(tile - source), `frame at ${frame.seconds} s`).toBeLessThan(3);
    }
  }, testBudget(120_000));

  it("steps through a range by interval and draws the grid when asked", async () => {
    const result = await client.callTool({
      name: "contact_sheet",
      arguments: { book_id: bookId, asset_id: `@${assetId}`, start: "1s", end: 2, interval: 0.2, columns: 3, tile_width: 320, grid: true },
    });
    expect(result.isError, text(result)).toBeFalsy();
    const answer = answerOf(result);
    expect(answer.frames.map((frame) => frame.seconds)).toEqual([1, 1.2, 1.4, 1.6, 1.8, 2]);
    expect(answer.frames.map((frame) => [frame.row, frame.column])).toEqual([[1, 1], [1, 2], [1, 3], [2, 1], [2, 2], [2, 3]]);
    expect(answer.sheet).toMatchObject({ columns: 3, rows: 2, tile_width: 320, tile_height: 200 });
    expect(answer.sheet.reading).toContain("focus_x and focus_y");
    const picture = pictureOf(result);
    const line = await sharp(picture).extract({ left: TILE_GAP + 96, top: TILE_GAP + 150, width: 1, height: 1 }).raw().toBuffer();
    const beside = await sharp(picture).extract({ left: TILE_GAP + 110, top: TILE_GAP + 150, width: 1, height: 1 }).raw().toBuffer();
    expect(line[2]! - line[0]!).toBeGreaterThan(beside[2]! - beside[0]! + 20);
  }, testBudget(120_000));

  it("finds a video by its notebook address", async () => {
    const notebook = await engine.notebooks.create("Sheets");
    if (!notebook.ok) throw new Error(notebook.error.message);
    const cell = engine.notebooks.createCell({ type: "video", slot: { row: 0, column: 0 }, outputArtifactId: assetId });
    const written = await engine.notebooks.write({ ...notebook.value, cells: [cell] });
    if (!written.ok) throw new Error(written.error.message);
    const result = await client.callTool({ name: "contact_sheet", arguments: { book_id: bookId, asset_id: "@a1", count: 2 } });
    expect(result.isError, text(result)).toBeFalsy();
    expect(answerOf(result)).toMatchObject({ asset_id: assetId, frames: [{ seconds: 0 }, { seconds: 3.9 }] });
  }, testBudget(120_000));

  it("saves nothing in the book", async () => {
    const names = await fileNames();
    const versions = engine.history.artifact(assetId, 1_000).length;
    const assets = engine.artifacts.list().length;
    const result = await client.callTool({ name: "contact_sheet", arguments: { book_id: bookId, asset_id: assetId, count: 4 } });
    expect(result.isError, text(result)).toBeFalsy();
    await waitForBookQueuesIdleForTests();
    expect(await fileNames()).toEqual(names);
    expect(engine.history.artifact(assetId, 1_000)).toHaveLength(versions);
    expect(engine.artifacts.list()).toHaveLength(assets);
  }, testBudget(120_000));

  it.each([
    [{ interval: 0.5, count: 4 }, "Give interval or count, not both"],
    [{ start: 9 }, "the clip's last frame is at 3.9 s"],
    [{ start: 3, end: 2 }, "end (2 s) must be after start (3 s)"],
    [{ start: "soon" }, "start must be seconds or a timestamp such as 15s or 1:30"],
  ])("answers %j with what to change", async (request, message) => {
    const result = await client.callTool({ name: "contact_sheet", arguments: { book_id: bookId, asset_id: assetId, ...request } });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain(message);
    expect(result.content).toHaveLength(1);
  });

  it("says when the asset has no video", async () => {
    const image = await engine.artifacts.create("image", "Still");
    if (!image.ok) throw new Error(image.error.message);
    const written = await engine.files.write(image.value.artifactId, "original.png", await sharp({ create: { width: 8, height: 8, channels: 3, background: "#000000" } }).png().toBuffer());
    if (!written.ok) throw new Error(written.error.message);
    const result = await client.callTool({ name: "contact_sheet", arguments: { book_id: bookId, asset_id: image.value.artifactId } });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("No video file found");
  });
});
