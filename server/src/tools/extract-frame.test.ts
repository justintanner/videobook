import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm, stat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import type { Engine } from "videobook-engine";
import { createEngineForTest } from "../engine.js";
import { createTestClient } from "../test-client.js";
import { queue, waitForJob } from "../queue.js";
import type { Client } from "@modelcontextprotocol/client";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const FFMPEG: string = require("ffmpeg-static");

type TextContent = Array<{ type: string; text: string }>;

async function generateTestVideo(outputPath: string): Promise<void> {
  await execFileAsync(FFMPEG, [
    "-y",
    "-f", "lavfi", "-i", "testsrc=duration=3:size=320x240:rate=10",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-shortest",
    outputPath,
  ]);
}

// Video stream is 2.0s (20 frames @ 10fps); audio is 2.5s. The container
// duration reports 2.5s, so naive `format.duration - 0.1` would seek past
// the last decodable video frame and ffmpeg-static silently exits 0 with
// no output. Used to regression-test the stream-duration probe.
async function generateAudioLongerThanVideo(outputPath: string): Promise<void> {
  await execFileAsync(FFMPEG, [
    "-y",
    "-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=10",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2.5",
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-c:a", "aac",
    outputPath,
  ]);
}

async function uploadVideo(
  client: Client,
  bookId: string,
  videoPath: string,
  filename = "original.mp4",
): Promise<{ assetId: string; path: string }> {
  const data = (await readFile(videoPath)).toString("base64");
  const result = await client.callTool({
    name: "upload_file",
    arguments: { book_id: bookId, filename, data },
  });
  return JSON.parse((result.content as TextContent)[0].text);
}

// Single shared client/project/source video across the suite. Per-test
// `beforeEach` setup (mkdtemp + createTestClient + create_project) under
// parallel test load was timing out the 60s hook budget; pinning everything
// to `beforeAll` removes the per-test stamping of the queue's global
// projectsDir and the per-test MCP transport churn.
describe("extract_frame first and last frames", () => {
  let client: Client;
  let tempDir: string;
  let videoPath: string;
  let sharedUpload: { assetId: string; path: string };
  let fs: Engine;

  beforeAll(async () => {
    await queue.start();
    tempDir = await mkdtemp(join(tmpdir(), "videocity-extract-frame-test-"));
    fs = createEngineForTest(tempDir);
    client = await createTestClient(tempDir);
    await client.callTool({
      name: "create_project",
      arguments: { book_id: "frame-proj" },
    });
    videoPath = join(tempDir, "test-source.mp4");
    await generateTestVideo(videoPath);
    sharedUpload = await uploadVideo(client, "frame-proj", videoPath);
  });

  afterAll(async () => {
    await client?.close();
    await queue.stop();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("extracts first frame as a new image asset", async () => {
    const result = await client.callTool({
      name: "extract_frame",
      arguments: {
        frame: "first",
        asset_id: sharedUpload.assetId,
        book_id: "frame-proj",
      },
    });

    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse((result.content as TextContent)[0].text);
    const imageArtifact = fs.artifacts.get(parsed.image_asset_id);
    expect(imageArtifact.ok && imageArtifact.value.kind).toBe("image");
    expect(parsed.source_video).toBe(sharedUpload.assetId);
    expect(parsed.status).toBe("enqueued");

    await waitForJob(parsed.job_id);

    const manifest = await client.callTool({
      name: "asset_manifest",
      arguments: { asset_id: parsed.image_asset_id, book_id: "frame-proj" },
    });
    const manifestData = JSON.parse((manifest.content as TextContent)[0].text);
    const jpgFile = manifestData.files.find((f: { name: string }) => f.name === "original.jpg");
    expect(jpgFile).toBeDefined();

    const jpgStat = await stat(join(manifestData.path, "original.jpg"));
    expect(jpgStat.size).toBeGreaterThan(0);
  });

  it("extracts last frame as a new image asset", async () => {
    const result = await client.callTool({
      name: "extract_frame",
      arguments: {
        frame: "last",
        asset_id: sharedUpload.assetId,
        book_id: "frame-proj",
      },
    });

    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse((result.content as TextContent)[0].text);
    const imageArtifact = fs.artifacts.get(parsed.image_asset_id);
    expect(imageArtifact.ok && imageArtifact.value.kind).toBe("image");
    expect(parsed.source_video).toBe(sharedUpload.assetId);
    expect(parsed.status).toBe("enqueued");

    await waitForJob(parsed.job_id);

    const manifest = await client.callTool({
      name: "asset_manifest",
      arguments: { asset_id: parsed.image_asset_id, book_id: "frame-proj" },
    });
    const manifestData = JSON.parse((manifest.content as TextContent)[0].text);
    const jpgFile = manifestData.files.find((f: { name: string }) => f.name === "original.jpg");
    expect(jpgFile).toBeDefined();
  });

  it("requires a timestamp unless the first or last frame is requested", async () => {
    const result = await client.callTool({
      name: "extract_frame",
      arguments: { asset_id: sharedUpload.assetId, book_id: "frame-proj" },
    });

    expect(result.isError).toBe(true);
    expect((result.content as TextContent)[0].text).toBe("timestamp is required unless frame is first or last");
  });

  it("extracts from asset_id when chat or chain context adds a notebook_id", async () => {
    const result = await client.callTool({
      name: "extract_frame",
      arguments: { frame: "first", asset_id: sharedUpload.assetId, book_id: "frame-proj", notebook_id: randomUUID() },
    });

    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse((result.content as TextContent)[0].text);
    expect(parsed.source_video).toBe(sharedUpload.assetId);
    await waitForJob(parsed.job_id);
    const imageArtifact = fs.artifacts.get(parsed.image_asset_id);
    expect(imageArtifact.ok && imageArtifact.value.kind).toBe("image");
  });

  it.each([
    { args: { cell_id: randomUUID(), notebook_id: randomUUID(), useAsset: true }, error: "Pass asset_id or cell_id, not both" },
    { args: { cell_id: randomUUID() }, error: "cell_id requires notebook_id" },
    { args: {}, error: "Pass asset_id, or notebook_id with cell_id" },
    { args: { useAsset: true, label: "Opening" }, error: "label and expected_revision require notebook_id with cell_id" },
    { args: { useAsset: true, expected_revision: "head" }, error: "label and expected_revision require notebook_id with cell_id" },
  ])("refuses an unclear source: $error", async ({ args: { useAsset, ...args }, error }) => {
    const result = await client.callTool({
      name: "extract_frame",
      arguments: { frame: "first", book_id: "frame-proj", ...(useAsset ? { asset_id: sharedUpload.assetId } : {}), ...args },
    });

    expect(result.isError).toBe(true);
    expect((result.content as TextContent)[0].text).toBe(error);
  });

  it("returns error for nonexistent asset", async () => {
    const result = await client.callTool({
      name: "extract_frame",
      arguments: {
        frame: "first",
        asset_id: "vid-does-not-exist",
        book_id: "frame-proj",
      },
    });

    expect(result.isError).toBe(true);
  });

  it("returns error when no video file in asset", async () => {
    const data = Buffer.from("fake-png-data").toString("base64");
    const uploadResult = await client.callTool({
      name: "upload_file",
      arguments: { book_id: "frame-proj", filename: "photo.png", data },
    });
    const uploaded = JSON.parse((uploadResult.content as TextContent)[0].text);

    const result = await client.callTool({
      name: "extract_frame",
      arguments: {
        frame: "first",
        asset_id: uploaded.assetId,
        book_id: "frame-proj",
      },
    });

    expect(result.isError).toBe(true);
    const content = result.content as TextContent;
    expect(content[0].text).toContain("No video file");
  });

  it("extracts last frame when audio stream is longer than video stream", async () => {
    const skewedPath = join(tempDir, "audio-longer.mp4");
    await generateAudioLongerThanVideo(skewedPath);
    const uploaded = await uploadVideo(client, "frame-proj", skewedPath, "skewed.mp4");

    const result = await client.callTool({
      name: "extract_frame",
      arguments: {
        frame: "last",
        asset_id: uploaded.assetId,
        book_id: "frame-proj",
      },
    });

    const parsed = JSON.parse((result.content as TextContent)[0].text);
    await waitForJob(parsed.job_id);

    const manifest = await client.callTool({
      name: "asset_manifest",
      arguments: { asset_id: parsed.image_asset_id, book_id: "frame-proj" },
    });
    const manifestData = JSON.parse((manifest.content as TextContent)[0].text);
    const jpgFile = manifestData.files.find((f: { name: string }) => f.name === "original.jpg");
    expect(jpgFile).toBeDefined();
    const jpgStat = await stat(join(manifestData.path, "original.jpg"));
    expect(jpgStat.size).toBeGreaterThan(0);
  });

  it("records original.jpg in immutable revision history", async () => {
    const result = await client.callTool({
      name: "extract_frame",
      arguments: {
        frame: "first",
        asset_id: sharedUpload.assetId,
        book_id: "frame-proj",
      },
    });

    const parsed = JSON.parse((result.content as TextContent)[0].text);
    await waitForJob(parsed.job_id);

    const history = await client.callTool({
      name: "asset_history",
      arguments: {
        asset_id: parsed.image_asset_id,
        book_id: "frame-proj",
      },
    });
    const revisions = JSON.parse(
      (history.content as TextContent)[0].text,
    ) as Array<{ hash: string }>;
    expect(revisions[0]?.hash).toMatch(/^[a-f0-9]{40}$/);

    const historical = await client.callTool({
      name: "read_file_at_commit",
      arguments: {
        asset_id: parsed.image_asset_id,
        filename: "original.jpg",
        commit_hash: revisions[0]!.hash,
        book_id: "frame-proj",
      },
    });
    expect(historical.isError).toBeFalsy();
  });

  it("writes native original metadata", async () => {
    const result = await client.callTool({
      name: "extract_frame",
      arguments: {
        frame: "first",
        asset_id: sharedUpload.assetId,
        book_id: "frame-proj",
      },
    });

    const parsed = JSON.parse((result.content as TextContent)[0].text);
    await waitForJob(parsed.job_id);

    const origin = await fs.metadata.artifacts.read<{
      origin: string;
      source_asset: string;
      timestamp: number;
      width: number;
      height: number;
    }>(parsed.image_asset_id, "original");
    expect(origin.ok && origin.value.origin).toBe("first_frame");
    expect(origin.ok && origin.value.source_asset).toBe(sharedUpload.assetId);
    expect(origin.ok && origin.value.timestamp).toBe(0.1);
    expect(origin.ok && origin.value.width).toBe(320);
    expect(origin.ok && origin.value.height).toBe(240);
  });
});
