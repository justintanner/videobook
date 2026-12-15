import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createTestClient } from "../test-client.js";
import { createEngineForTest } from "../engine.js";
import { writeTimeline } from "../timeline-helpers.js";
import type { Client } from "@modelcontextprotocol/client";
import type { Sequence } from "videobook-engine";

describe("delete_asset tool", () => {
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

  it("deletes an existing asset", async () => {
    const data = Buffer.from("fake-png-data").toString("base64");
    const uploadResult = await client.callTool({
      name: "upload_file",
      arguments: { book_id: "test-proj", filename: "photo.png", data },
    });
    const uploaded = JSON.parse(
      (uploadResult.content as Array<{ type: string; text: string }>)[0].text
    );

    const result = await client.callTool({
      name: "delete_asset",
      arguments: { asset_id: uploaded.assetId, book_id: "test-proj" },
    });

    const parsed = JSON.parse(
      (result.content as Array<{ type: string; text: string }>)[0].text
    );
    expect(parsed.status).toBe("deleted");
    expect(parsed.artifact_id).toBe(uploaded.artifactId);
    expect(parsed.label).toBe("photo");
    expect(parsed.deleted_at).toBeDefined();

    // Verify asset is gone via manifest
    const manifestResult = await client.callTool({
      name: "asset_manifest",
      arguments: { asset_id: uploaded.assetId, book_id: "test-proj" },
    });
    expect(manifestResult.isError).toBe(true);
  });

  it("returns the revision that undoes the delete", async () => {
    const data = Buffer.from("fake-png-data").toString("base64");
    const uploadResult = await client.callTool({
      name: "upload_file",
      arguments: { book_id: "test-proj", filename: "photo.png", data },
    });
    const uploaded = JSON.parse((uploadResult.content as Array<{ type: string; text: string }>)[0].text);
    const result = await client.callTool({
      name: "delete_asset",
      arguments: { asset_id: uploaded.assetId, book_id: "test-proj" },
    });
    const deleted = JSON.parse((result.content as Array<{ type: string; text: string }>)[0].text);
    expect(deleted.restore_revision).toEqual(expect.any(String));

    const restored = await client.callTool({
      name: "restore_asset_version",
      arguments: { book_id: "test-proj", asset_id: deleted.artifact_id, commit_hash: deleted.restore_revision },
    });
    expect(restored.isError).toBeFalsy();
    const manifest = await client.callTool({
      name: "asset_manifest",
      arguments: { asset_id: deleted.artifact_id, book_id: "test-proj" },
    });
    expect(manifest.isError).toBeFalsy();
  });

  it("clears timeline slots referencing the deleted asset", async () => {
    const data = Buffer.from("fake-png-data").toString("base64");
    const uploadResult = await client.callTool({
      name: "upload_file",
      arguments: { book_id: "test-proj", filename: "photo.png", data },
    });
    const uploaded = JSON.parse(
      (uploadResult.content as Array<{ type: string; text: string }>)[0].text
    ) as { assetId: string };

    const assigned = await writeTimeline(createEngineForTest(tempDir), {
      render: "landscape",
      slots: [{ artifactId: uploaded.assetId }],
    });
    expect(assigned.ok).toBe(true);

    const result = await client.callTool({
      name: "delete_asset",
      arguments: { asset_id: uploaded.assetId, book_id: "test-proj" },
    });

    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse(
      (result.content as Array<{ type: string; text: string }>)[0].text
    );
    expect(parsed.timeline).toEqual({ updated: true });

    const sequenceResult = await client.callTool({
      name: "get_primary_sequence",
      arguments: { book_id: "test-proj" },
    });
    const sequence = JSON.parse(
      (sequenceResult.content as Array<{ type: string; text: string }>)[0].text
    ) as Sequence;
    expect(sequence.clips).toEqual([]);
  });

  it("rejects clear_references without forget and keeps the asset", async () => {
    const data = Buffer.from("fake-png-data").toString("base64");
    const uploadResult = await client.callTool({
      name: "upload_file",
      arguments: { book_id: "test-proj", filename: "photo.png", data },
    });
    const uploaded = JSON.parse(
      (uploadResult.content as Array<{ type: string; text: string }>)[0].text
    ) as { assetId: string };

    const result = await client.callTool({
      name: "delete_asset",
      arguments: { asset_id: uploaded.assetId, book_id: "test-proj", clear_references: true },
    });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ type: string; text: string }>)[0].text).toBe("clear_references applies only with forget");

    const manifestResult = await client.callTool({
      name: "asset_manifest",
      arguments: { asset_id: uploaded.assetId, book_id: "test-proj" },
    });
    expect(manifestResult.isError).toBeFalsy();
  });

  it("returns error for nonexistent asset", async () => {
    const result = await client.callTool({
      name: "delete_asset",
      arguments: { asset_id: "img-no-such-asset", book_id: "test-proj" },
    });
    expect(result.isError).toBe(true);
  });
});
