import { describe, it, expect, afterEach, beforeEach, beforeAll, afterAll } from "vitest";
import { cp, mkdtemp, rm, stat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import type { Engine } from "videobook-engine";
import { createEngineForTest } from "../engine.js";
import { createTestClient } from "../test-client.js";
import { waitForJob } from "../queue.js";
import { probeVideo } from "../ffmpeg.js";
import { COMMON_VIDEO_FIXTURES, materializeVideoFixture } from "../test-media-fixtures.js";
import { seedUploadedVideoBook } from "../fixtures/uploaded-video.js";
import { testBudget } from "../test-budget.js";
import type { Client } from "@modelcontextprotocol/client";

type TextContent = Array<{ type: string; text: string }>;

describe("extract_audio tool", () => {
  let client: Client;
  let tempDir: string;
  let fixtureDir: string;
  let assetId: string;
  let bookId: string;
  let fs: Engine;

  beforeAll(async () => {
    fixtureDir = await mkdtemp(join(tmpdir(), "videocity-extract-audio-fixture-"));
    const video = await materializeVideoFixture(COMMON_VIDEO_FIXTURES.extractAudio);
    ({ assetId, bookId } = await seedUploadedVideoBook(fixtureDir, video));
  }, testBudget(60_000));

  afterAll(async () => {
    await rm(fixtureDir, { recursive: true, force: true, maxRetries: 3 });
  });

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videocity-extract-audio-test-"));
    await cp(fixtureDir, tempDir, { recursive: true });
    fs = createEngineForTest(tempDir);
    client = await createTestClient(tempDir);
  });

  afterEach(async () => {
    await client?.close();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("extracts audio as a new audio asset", async () => {
    const result = await client.callTool({
      name: "extract_audio",
      arguments: {
        asset_id: assetId,
        book_id: bookId,
      },
    });

    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse((result.content as TextContent)[0].text);
    const audioArtifact = fs.artifacts.get(parsed.audio_asset_id);
    expect(audioArtifact.ok && audioArtifact.value.kind).toBe("audio");
    expect(parsed.source_video).toBe(assetId);
    expect(parsed.status).toBe("enqueued");

    await waitForJob(parsed.job_id);

    // Verify the audio file exists and is non-empty
    const manifest = await client.callTool({
      name: "asset_manifest",
      arguments: { asset_id: parsed.audio_asset_id, book_id: bookId },
    });
    const manifestData = JSON.parse((manifest.content as TextContent)[0].text);
    const mp3File = manifestData.files.find((f: { name: string }) => f.name === "original.mp3");
    expect(mp3File).toBeDefined();

    const mp3Stat = await stat(join(manifestData.path, "original.mp3"));
    expect(mp3Stat.size).toBeGreaterThan(0);

    const waveform = await fs.metadata.waveforms.read(parsed.audio_asset_id);
    expect(waveform.ok).toBe(true);
    if (waveform.ok) expect(waveform.value.peaks.length).toBeGreaterThan(0);
    const streams = fs.streams.list(parsed.audio_asset_id);
    expect(streams.ok && streams.value.some((stream) => stream.kind === "audio")).toBe(true);
  });

  it("extracts from asset_id when chat or chain context adds a notebook_id", async () => {
    const result = await client.callTool({
      name: "extract_audio",
      arguments: { asset_id: assetId, book_id: bookId, notebook_id: randomUUID() },
    });

    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse((result.content as TextContent)[0].text);
    expect(parsed.source_video).toBe(assetId);
    await waitForJob(parsed.job_id);
    const audioArtifact = fs.artifacts.get(parsed.audio_asset_id);
    expect(audioArtifact.ok && audioArtifact.value.kind).toBe("audio");
  });

  it.each([
    { args: { cell_id: randomUUID(), notebook_id: randomUUID(), useAsset: true }, error: "Pass asset_id or cell_id, not both" },
    { args: { cell_id: randomUUID() }, error: "cell_id requires notebook_id" },
    { args: {}, error: "Pass asset_id, or notebook_id with cell_id" },
    { args: { useAsset: true, label: "Soundtrack" }, error: "label and expected_revision require notebook_id with cell_id" },
    { args: { useAsset: true, expected_revision: "head" }, error: "label and expected_revision require notebook_id with cell_id" },
    {
      args: { cell_id: randomUUID(), notebook_id: randomUUID(), destination: { asset_id: "vid-any", filename: "s1.mp3" } },
      error: "destination applies only to asset_id, not cell_id",
    },
  ])("refuses an unclear source: $error", async ({ args: { useAsset, ...args }, error }) => {
    const result = await client.callTool({
      name: "extract_audio",
      arguments: { book_id: bookId, ...(useAsset ? { asset_id: assetId } : {}), ...args },
    });

    expect(result.isError).toBe(true);
    expect((result.content as TextContent)[0].text).toBe(error);
  });

  it("returns error for nonexistent asset", async () => {
    const result = await client.callTool({
      name: "extract_audio",
      arguments: {
        asset_id: "vid-does-not-exist",
        book_id: bookId,
      },
    });

    expect(result.isError).toBe(true);
  });

  it("returns error when no video file in asset", async () => {
    const data = Buffer.from("fake-png-data").toString("base64");
    const uploadResult = await client.callTool({
      name: "upload_file",
      arguments: { book_id: bookId, filename: "photo.png", data },
    });
    const uploaded = JSON.parse((uploadResult.content as TextContent)[0].text);

    const result = await client.callTool({
      name: "extract_audio",
      arguments: {
        asset_id: uploaded.assetId,
        book_id: bookId,
      },
    });

    expect(result.isError).toBe(true);
    const content = result.content as TextContent;
    expect(content[0].text).toContain("No video file");
  });

  it("returns error when video has no audio stream", async () => {
    const noAudioPath = await materializeVideoFixture(COMMON_VIDEO_FIXTURES.extractAudioSilent);
    const data = await readFile(noAudioPath, "base64");
    const uploadResult = await client.callTool({
      name: "upload_file",
      arguments: { book_id: bookId, filename: "original.mp4", data },
    });
    const uploaded = JSON.parse((uploadResult.content as TextContent)[0].text);

    const result = await client.callTool({
      name: "extract_audio",
      arguments: {
        asset_id: uploaded.assetId,
        book_id: bookId,
      },
    });

    expect(result.isError).toBe(true);
    const content = result.content as TextContent;
    expect(content[0].text).toContain("no audio stream");
  });

  it("writes native original metadata", async () => {
    const result = await client.callTool({
      name: "extract_audio",
      arguments: {
        asset_id: assetId,
        book_id: bookId,
      },
    });

    const parsed = JSON.parse((result.content as TextContent)[0].text);
    await waitForJob(parsed.job_id);

    const origin = await fs.metadata.artifacts.read<{
      origin: string;
      source_asset: string;
      duration: number;
    }>(parsed.audio_asset_id, "original");
    expect(origin.ok && origin.value.origin).toBe("extract_audio");
    expect(origin.ok && origin.value.source_asset).toBe(assetId);
    expect(origin.ok && typeof origin.value.duration).toBe("number");
    expect(origin.ok && origin.value.duration).toBeGreaterThan(0);
  });

  describe("destination mode", () => {
    it("preserves an existing destination lease when another extraction owns its lock", async () => {
      await expect.poll(() => fs.jobs.queue.list().every((job) => ["done", "failed", "aborted"].includes(job.state))).toBe(true);
      const manifest = await fs.files.manifest(assetId);
      expect(manifest.ok).toBe(true);
      if (!manifest.ok) return;
      const original = await fs.files.read(assetId, "original.mp4");
      const owner = fs.jobs.artifactWork.begin(assetId, { kind: "extract", ownerKind: "job", durationMs: 120_000 });
      expect(owner).toBeTruthy();
      if (!owner) return;
      expect((await fs.jobs.locks.acquire(manifest.value.path, { durationMs: 120_000 })).ok).toBe(true);
      const before = fs.jobs.artifactWork.read(assetId);
      try {
        const result = await client.callTool({ name: "extract_audio", arguments: {
          asset_id: assetId, book_id: bookId,
          destination: { asset_id: assetId, filename: "locked.mp3" },
        } });
        expect(result.isError).toBe(true);
        expect((result.content as TextContent)[0].text).toContain("locked");
        expect(fs.jobs.artifactWork.read(assetId)).toEqual(before);
        expect(await fs.files.read(assetId, "original.mp4")).toEqual(original);
      } finally {
        fs.jobs.locks.release(manifest.value.path);
        fs.jobs.artifactWork.complete(assetId, owner.ownerId);
      }
    });

    it("writes mp3 as a sibling file inside an existing asset", async () => {
      // Use the source asset itself as destination — `original.mp4` is a
      // pre-existing file; the new sibling `s1.mp3` won't collide.
      const result = await client.callTool({
        name: "extract_audio",
        arguments: {
          asset_id: assetId,
          book_id: bookId,
          destination: { asset_id: assetId, filename: "s1.mp3" },
        },
      });

      expect(result.isError).toBeFalsy();
      const parsed = JSON.parse((result.content as TextContent)[0].text);
      expect(parsed.status).toBe("completed");
      expect(parsed.destination.asset_id).toBe(assetId);
      expect(parsed.destination.filename).toBe("s1.mp3");
      expect(parsed.audio_asset_id).toBeUndefined();

      const manifest = await client.callTool({
        name: "asset_manifest",
        arguments: { asset_id: assetId, book_id: bookId },
      });
      const manifestData = JSON.parse((manifest.content as TextContent)[0].text);
      const mp3 = (manifestData.files as Array<{ name: string }>).find((f) => f.name === "s1.mp3");
      expect(mp3).toBeDefined();
      const mp3Stat = await stat(join(manifestData.path, "s1.mp3"));
      expect(mp3Stat.size).toBeGreaterThan(0);
    });

    it("rejects when destination filename already exists", async () => {
      const result = await client.callTool({
        name: "extract_audio",
        arguments: {
          asset_id: assetId,
          book_id: bookId,
          destination: { asset_id: assetId, filename: "original.mp4" },
        },
      });

      expect(result.isError).toBe(true);
      expect((result.content as TextContent)[0].text).toContain("Refusing silent overwrite");
    });

    it("rejects when destination asset does not exist", async () => {
      const result = await client.callTool({
        name: "extract_audio",
        arguments: {
          asset_id: assetId,
          book_id: bookId,
          destination: { asset_id: "vid-does-not-exist", filename: "s1.mp3" },
        },
      });

      expect(result.isError).toBe(true);
      expect((result.content as TextContent)[0].text).toContain("not found");
    });

    it("clips to range when provided so per-scene mp3s stay short", async () => {
      const result = await client.callTool({
        name: "extract_audio",
        arguments: {
          asset_id: assetId,
          book_id: bookId,
          destination: { asset_id: assetId, filename: "s1-range.mp3" },
          range: { start_s: 0.5, duration_s: 0.5 },
        },
      });

      expect(result.isError).toBeFalsy();

      const manifest = await client.callTool({
        name: "asset_manifest",
        arguments: { asset_id: assetId, book_id: bookId },
      });
      const manifestData = JSON.parse((manifest.content as TextContent)[0].text);
      const mp3Path = join(manifestData.path, "s1-range.mp3");

      const duration = (await probeVideo(mp3Path)).duration;
      // mp3 framing slop adds a hair; the range is 0.5s, full source is 2s.
      // Anything under 0.9s confirms the range clip took effect.
      expect(duration).toBeLessThan(0.9);
      expect(duration).toBeGreaterThan(0.3);
    });

    it("runs the range to the end of the source when duration_s is omitted", async () => {
      const result = await client.callTool({
        name: "extract_audio",
        arguments: {
          asset_id: assetId,
          book_id: bookId,
          destination: { asset_id: assetId, filename: "s1-tail.mp3" },
          range: { start_s: 1.5 },
        },
      });

      expect(result.isError).toBeFalsy();
      const manifest = await client.callTool({
        name: "asset_manifest",
        arguments: { asset_id: assetId, book_id: bookId },
      });
      const manifestData = JSON.parse((manifest.content as TextContent)[0].text);
      const duration = (await probeVideo(join(manifestData.path, "s1-tail.mp3"))).duration;
      expect(duration).toBeLessThan(0.9);
      expect(duration).toBeGreaterThan(0.3);
    });
  });
});
