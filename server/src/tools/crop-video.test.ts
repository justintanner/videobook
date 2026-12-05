import { describe, it, expect, afterEach, beforeEach, beforeAll, afterAll } from "vitest";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createTestClient } from "../test-client.js";
import { createEngineForTest } from "../engine.js";
import { waitForBookQueuesIdleForTests } from "../queue.js";
import { FFPROBE } from "../ffmpeg.js";
import { COMMON_VIDEO_FIXTURES, materializeVideoFixture } from "../test-media-fixtures.js";
import { seedUploadedVideoBook } from "../fixtures/uploaded-video.js";
import type { Client } from "@modelcontextprotocol/client";
import { testBudget } from "../test-budget.js";

const execFileAsync = promisify(execFile);

type TextContent = Array<{ type: string; text: string }>;

async function probeDims(filePath: string): Promise<{ width: number; height: number; duration: number }> {
  const { stdout } = await execFileAsync(FFPROBE, [
    "-v", "error",
    "-select_streams", "v:0",
    "-show_entries", "stream=width,height",
    "-show_entries", "format=duration",
    "-of", "json",
    filePath,
  ]);
  const data = JSON.parse(stdout) as {
    streams: Array<{ width: number; height: number }>;
    format: { duration: string };
  };
  return {
    width: data.streams[0].width,
    height: data.streams[0].height,
    duration: Number(data.format.duration),
  };
}

describe("crop_video tool", () => {
  let client: Client;
  let tempDir: string;
  let fixtureDir: string;
  let assetId: string;
  let bookId: string;
  let assetPath: string;

  beforeAll(async () => {
    fixtureDir = await mkdtemp(join(tmpdir(), "videocity-crop-fixture-"));
    const video = await materializeVideoFixture(COMMON_VIDEO_FIXTURES.cropHd);
    ({ assetId, bookId } = await seedUploadedVideoBook(fixtureDir, video));
  }, testBudget(60_000));

  afterAll(async () => {
    await rm(fixtureDir, { recursive: true, force: true, maxRetries: 3 });
  }, testBudget(30_000));

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videocity-crop-test-"));
    await cp(fixtureDir, tempDir, { recursive: true });
    client = await createTestClient(tempDir);
    const artifact = createEngineForTest(tempDir).artifacts.get(assetId);
    if (!artifact.ok) throw new Error(artifact.error.message);
    assetPath = artifact.value.path;
  });

  afterEach(async () => {
    await client?.close();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("crops to 9:16 and produces 1080x1920 output", async () => {
    // Centred 9:16 strip on a 1920x1080 source: width = 1080 * 9/16 ≈ 607.5 → fraction ≈ 0.3164
    // Use 0.3164 * 1920 = 607.5 → rounded to even = 608. 608/1080 ≈ 0.5630. Aspect 608/1080 ≈ 0.5630, target 0.5625 → ok.
    const w = 0.3167;
    const h = 1.0;
    const x = (1 - w) / 2;
    const y = 0;

    const result = await client.callTool({
      name: "crop_asset",
      arguments: { asset_id: assetId, book_id: bookId, ratio: "9:16", x, y, w, h },
    });

    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse((result.content as TextContent)[0].text);
    expect(parsed.status).toBe("completed");
    expect(parsed.ratio).toBe("9:16");

    const dims = await probeDims(join(assetPath, "original.mp4"));
    expect(dims.width).toBe(1080);
    expect(dims.height).toBe(1920);
    expect(dims.duration).toBeGreaterThan(1.5);
  }, testBudget(60_000));

  it("crops to 1:1 and produces 1080x1080 output", async () => {
    // 1080x1080 from a 1920x1080 source: w/h fractions 1080/1920 and 1080/1080.
    const w = 0.5625;
    const h = 1.0;
    const x = (1 - w) / 2;
    const y = 0;

    const result = await client.callTool({
      name: "crop_asset",
      arguments: { asset_id: assetId, book_id: bookId, ratio: "1:1", x, y, w, h },
    });

    expect(result.isError).toBeFalsy();
    const dims = await probeDims(join(assetPath, "original.mp4"));
    expect(dims.width).toBe(1080);
    expect(dims.height).toBe(1080);
  }, testBudget(60_000));

  it("crops to 16:9 and produces 1920x1080 output", async () => {
    // Inset crop that preserves 16:9 — drop 10% off each side.
    const w = 0.8;
    const h = 0.8;
    const x = 0.1;
    const y = 0.1;

    const result = await client.callTool({
      name: "crop_asset",
      arguments: { asset_id: assetId, book_id: bookId, ratio: "16:9", x, y, w, h },
    });

    expect(result.isError).toBeFalsy();
    const dims = await probeDims(join(assetPath, "original.mp4"));
    expect(dims.width).toBe(1920);
    expect(dims.height).toBe(1080);
  }, testBudget(60_000));

  it("keeps the download source of a cropped video, so its graphics credit survives", async () => {
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(60_000) });
    const engine = createEngineForTest(tempDir);
    const source = {
      source_url: "https://www.tiktok.com/@pomkondeena/video/7432100000000000000",
      webpage_url: "https://www.tiktok.com/@pomkondeena/video/7432100000000000000",
      platform: "TikTok",
      uploader: "pomkondeena",
      title: "red light",
      downloaded_at: "2026-11-10T00:00:00.000Z",
    };
    const before = await engine.metadata.artifacts.read<Record<string, unknown>>(assetId, "original");
    if (!before.ok) throw new Error(before.error.message);
    const written = await engine.metadata.artifacts.write(assetId, "original", { ...before.value, origin: "download", ...source });
    if (!written.ok) throw new Error(written.error.message);

    const result = await client.callTool({
      name: "crop_asset",
      arguments: { asset_id: assetId, book_id: bookId, ratio: "1:1", x: 0.21875, y: 0, w: 0.5625, h: 1.0 },
    });
    expect(result.isError).toBeFalsy();
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(60_000) });

    const after = await engine.metadata.artifacts.read<Record<string, unknown>>(assetId, "original");
    if (!after.ok) throw new Error(after.error.message);
    expect(after.value).toMatchObject({ ...source, origin: "crop", ratio: "1:1", width: 1080, height: 1080 });
    expect(after.value?.cropped_at).toEqual(expect.any(String));
    const graphics = await client.callTool({ name: "video_graphics", arguments: { book_id: bookId, asset_id: assetId } });
    expect(graphics.isError).toBeFalsy();
    expect(JSON.parse((graphics.content as TextContent)[0].text)).toMatchObject({ fill: { credit: "TikTok/@pomkondeena" } });
  }, testBudget(60_000));

  it("returns error for out-of-bounds rect", async () => {
    const result = await client.callTool({
      name: "crop_asset",
      arguments: { asset_id: assetId, book_id: bookId, ratio: "1:1", x: 0.5, y: 0, w: 0.7, h: 1.0 },
    });

    expect(result.isError).toBe(true);
    const content = result.content as TextContent;
    expect(content[0].text).toMatch(/x \+ w/);
  });

  it("returns error when rect aspect mismatches ratio", async () => {
    // Source is 1920x1080 (16:9), so equal-fraction rects are also 16:9.
    // Use a non-16:9 fraction (0.3 x 0.5 → 576x540 ≈ 1.067) against ratio "16:9".
    const result = await client.callTool({
      name: "crop_asset",
      arguments: { asset_id: assetId, book_id: bookId, ratio: "16:9", x: 0.1, y: 0.1, w: 0.3, h: 0.5 },
    });

    expect(result.isError).toBe(true);
    const content = result.content as TextContent;
    expect(content[0].text).toMatch(/aspect/i);
  }, testBudget(60_000));

  it("returns error for nonexistent asset", async () => {
    const result = await client.callTool({
      name: "crop_asset",
      arguments: { asset_id: "vid-does-not-exist", book_id: bookId, ratio: "1:1", x: 0, y: 0, w: 0.5, h: 0.5 },
    });

    expect(result.isError).toBe(true);
  });

  it("crops image assets through the image path", async () => {
    const data = Buffer.from("fake-png-data").toString("base64");
    const uploadResult = await client.callTool({
      name: "upload_file",
      arguments: { book_id: bookId, filename: "photo.png", data },
    });
    const uploaded = JSON.parse((uploadResult.content as TextContent)[0].text);

    const result = await client.callTool({
      name: "crop_asset",
      arguments: { asset_id: uploaded.assetId, book_id: bookId, ratio: "1:1", x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
    });

    expect(result.isError).toBe(true);
    const content = result.content as TextContent;
    expect(content[0].text).not.toContain("No video file");
    expect(content[0].text).toMatch(/unsupported image format/u);
  });
});
