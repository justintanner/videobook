import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "videobook-engine";
import { createTestClient } from "../test-client.js";
import type { Client } from "@modelcontextprotocol/client";
import { currentStream } from "../current-media-streams.js";
import { createEngineForTest } from "../engine.js";
import { probeVideo, runFfmpeg } from "../ffmpeg.js";
import { registerMediaStreams } from "../jobs/process-video.js";
import { testBudget } from "../test-budget.js";

function payload<T>(result: { content?: unknown; isError?: unknown }): T {
  const text = (result.content as Array<{ text: string }>)[0]!.text;
  if (result.isError) throw new Error(text);
  return JSON.parse(text) as T;
}

describe("restore_asset_version tool", () => {
  let client: Client;
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videocity-test-"));
    client = await createTestClient(tempDir);
    await client.callTool({
      name: "create_project",
      arguments: { book_id: "test-proj" },
    });
  });

  afterEach(async () => {
    await client?.close();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("restores an asset to a previous version", async () => {
    // Upload initial version
    const data1 = Buffer.from("version-one").toString("base64");
    const uploadResult = await client.callTool({
      name: "upload_file",
      arguments: { book_id: "test-proj", filename: "photo.png", data: data1 },
    });
    const uploaded = JSON.parse(
      (uploadResult.content as Array<{ type: string; text: string }>)[0].text
    );
    const stableArtifactId = uploaded.artifactId as string;

    // Get the commit hash for the initial version
    const historyResult = await client.callTool({
      name: "asset_history",
      arguments: { asset_id: uploaded.assetId, book_id: "test-proj" },
    });
    const commits = JSON.parse(
      (historyResult.content as Array<{ type: string; text: string }>)[0].text
    );
    const firstCommit = commits[commits.length - 1].hash;

    // Delete the asset to create a different state
    await client.callTool({
      name: "delete_asset",
      arguments: { asset_id: uploaded.assetId, book_id: "test-proj" },
    });

    // Restore to the first version
    const result = await client.callTool({
      name: "restore_asset_version",
      arguments: {
        asset_id: stableArtifactId,
        commit_hash: firstCommit,
        book_id: "test-proj",
      },
    });

    const parsed = JSON.parse(
      (result.content as Array<{ type: string; text: string }>)[0].text
    );
    expect(parsed.status).toBe("restored");
    expect(parsed.asset_id).toBe(stableArtifactId);
    expect(parsed.from_commit).toBe(firstCommit);
    expect(parsed.new_commit).toBeDefined();

    const repeatResult = await client.callTool({
      name: "restore_asset_version",
      arguments: {
        asset_id: stableArtifactId,
        commit_hash: firstCommit,
        book_id: "test-proj",
      },
    });
    expect(repeatResult.isError).toBeFalsy();
    const repeatParsed = JSON.parse(
      (repeatResult.content as Array<{ type: string; text: string }>)[0].text
    );
    expect(repeatParsed.status).toBe("restored");
    expect(repeatParsed.asset_id).toBe(stableArtifactId);
    expect(repeatParsed.from_commit).toBe(firstCommit);
    expect(repeatParsed.new_commit).toBeDefined();
  });

  it("returns error for invalid commit hash", async () => {
    const result = await client.callTool({
      name: "restore_asset_version",
      arguments: {
        asset_id: "img-nonexistent",
        commit_hash: "0000000000000000000000000000000000000000",
        book_id: "test-proj",
      },
    });
    expect(result.isError).toBe(true);
  });
});

describe("restore_asset_version on a deleted video", () => {
  let client: Client;
  let engine: Engine;
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "restore-video-streams-"));
    engine = createEngineForTest(dir);
    client = await createTestClient(dir);
  });

  afterEach(async () => {
    await client?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("registers its media streams again so the sequence accepts it", async () => {
    const fixture = join(dir, "source.mp4");
    await runFfmpeg([
      "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=24:d=3",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", fixture,
    ]);
    const bookId = engine.book.get().bookId;
    const created = await engine.artifacts.create("video", "Restored clip");
    if (!created.ok) throw new Error(created.error.message);
    const assetId = created.value.artifactId;
    const written = await engine.files.write(assetId, "original.mp4", await readFile(fixture));
    if (!written.ok) throw new Error(written.error.message);
    await registerMediaStreams(engine, assetId, "original.mp4", await probeVideo(fixture));
    const [revision] = payload<Array<{ hash: string }>>(await client.callTool({
      name: "asset_history", arguments: { book_id: bookId, asset_id: assetId },
    }));

    payload(await client.callTool({ name: "delete_asset", arguments: { book_id: bookId, asset_id: assetId } }));
    expect(await currentStream(engine, assetId, "video").catch(() => undefined)).toBeUndefined();
    expect(payload(await client.callTool({
      name: "restore_asset_version", arguments: { book_id: bookId, asset_id: assetId, commit_hash: revision!.hash },
    }))).toMatchObject({ status: "restored", asset_id: assetId });

    const manifest = await engine.files.manifest(assetId);
    if (!manifest.ok) throw new Error(manifest.error.message);
    const objectHash = manifest.value.files.find((file) => file.name === "original.mp4")?.objectHash;
    expect(await currentStream(engine, assetId, "video")).toMatchObject({ sourcePath: "original.mp4", objectHash });
    expect(await currentStream(engine, assetId, "audio")).toMatchObject({ sourcePath: "original.mp4", objectHash });

    const sequence = payload<{ revision: string; tracks: Array<{ trackId: string; kind: string }> }>(await client.callTool({
      name: "get_primary_sequence", arguments: { book_id: bookId },
    }));
    const track = sequence.tracks.find((entry) => entry.kind === "video")!;
    const planned = await client.callTool({
      name: "plan_sequence_edit",
      arguments: {
        book_id: bookId, source_surface: "ui", actor: "test", expected_revision: sequence.revision,
        edits: [{ kind: "append", track_id: track.trackId, artifact_id: assetId }],
      },
    });
    expect(planned.isError, JSON.stringify(planned.content)).toBeFalsy();
  }, testBudget(60_000));

  it("registers a restored audio asset's stream", async () => {
    const fixture = join(dir, "tone.m4a");
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "aac", fixture]);
    const bookId = engine.book.get().bookId;
    const created = await engine.artifacts.create("audio", "Restored tone");
    if (!created.ok) throw new Error(created.error.message);
    const assetId = created.value.artifactId;
    const written = await engine.files.write(assetId, "original.m4a", await readFile(fixture));
    if (!written.ok) throw new Error(written.error.message);
    await registerMediaStreams(engine, assetId, "original.m4a", await probeVideo(fixture));
    const [revision] = payload<Array<{ hash: string }>>(await client.callTool({
      name: "asset_history", arguments: { book_id: bookId, asset_id: assetId },
    }));

    payload(await client.callTool({ name: "delete_asset", arguments: { book_id: bookId, asset_id: assetId } }));
    payload(await client.callTool({
      name: "restore_asset_version", arguments: { book_id: bookId, asset_id: assetId, commit_hash: revision!.hash },
    }));

    expect(await currentStream(engine, assetId, "audio")).toMatchObject({ sourcePath: "original.m4a", kind: "audio" });
  }, testBudget(60_000));

  it("still restores a video whose file cannot be probed, with a warning", async () => {
    const bookId = engine.book.get().bookId;
    const created = await engine.artifacts.create("video", "Unreadable clip");
    if (!created.ok) throw new Error(created.error.message);
    const assetId = created.value.artifactId;
    const written = await engine.files.write(assetId, "original.mp4", Buffer.from("not a video"));
    if (!written.ok) throw new Error(written.error.message);
    const [revision] = payload<Array<{ hash: string }>>(await client.callTool({
      name: "asset_history", arguments: { book_id: bookId, asset_id: assetId },
    }));
    payload(await client.callTool({ name: "delete_asset", arguments: { book_id: bookId, asset_id: assetId } }));

    const restored = payload<{ status: string; warning?: string }>(await client.callTool({
      name: "restore_asset_version", arguments: { book_id: bookId, asset_id: assetId, commit_hash: revision!.hash },
    }));

    expect(restored).toMatchObject({ status: "restored", warning: expect.stringContaining("media streams could not be registered") });
    expect(engine.artifacts.get(assetId)).toMatchObject({ ok: true });
  });
});
