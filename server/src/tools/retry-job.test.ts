import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createEngineForTest } from "../engine.js";
import { failPendingTaskAndLog } from "../jobs/task-failure.js";
import { createTestClient } from "../test-client.js";
import { queue } from "../queue.js";
import { testBudget } from "../test-budget.js";
import { COMMON_VIDEO_FIXTURES, materializeVideoFixture } from "../test-media-fixtures.js";
import type { Client } from "@modelcontextprotocol/client";
import type { Engine } from "videobook-engine";

type TextContent = Array<{ type: string; text: string }>;

async function writePendingTask(fs: Engine, assetId: string, taskId: string): Promise<void> {
  const lease = await fs.jobs.artifactWork.begin(assetId, {
    kind: "generate",
    ownerKind: "job",
    durationMs: 60_000,
  });
  if (!lease) throw new Error(`assetWork.begin failed for ${assetId}`);
  const written = await fs.jobs.pending.write({ taskId, taskType: "alibaba_image", artifactId: assetId, meta: {} }, lease.ownerId);
  if (!written.ok || !written.value) throw new Error(`pendingTasks.write failed for ${assetId}`);
}

async function failAsset(fs: Engine, assetId: string, taskId: string): Promise<void> {
  await writePendingTask(fs, assetId, taskId);
  await failPendingTaskAndLog(fs, assetId, taskId, { message: "lease expired" });
}

function text(res: Awaited<ReturnType<Client["callTool"]>>): string {
  return (res.content as TextContent)[0].text;
}

describe("retry_job tool", () => {
  let client: Client;
  let tempDir: string;
  let fs: Engine;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videocity-retry-test-"));
    client = await createTestClient(tempDir);
    fs = createEngineForTest(tempDir);
    await client.callTool({ name: "create_project", arguments: { book_id: "retry-proj" } });
  });

  afterEach(async () => {
    await client?.close();
    await queue.stop();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  async function createFailedGeneration(name: string): Promise<{ assetId: string; payload: Record<string, unknown> }> {
    const assetResult = await fs.artifacts.create("vid", name);
    if (!assetResult.ok) throw new Error("createAsset failed");
    const assetId = assetResult.value.artifactId;
    await failAsset(fs, assetId, "task-original");
    const payload = {
      type: "generate_media",
      model: "kie:gemini-omni-video",
      assetId,
      assetDir: assetResult.value.path,
      bookId: fs.book.get().bookId,
      prompt: "a sunset",
      refs: {},
      options: {},
    };
    await fs.metadata.artifacts.write(assetId, "generation-request", payload);
    return { assetId, payload };
  }

  it("replays a failed generation request by asset and clears the error row", async () => {
    const { assetId } = await createFailedGeneration("failed-clip");
    const before = fs.jobs.failures.read(assetId);
    expect(before.ok && before.value).toBeTruthy();

    const res = await client.callTool({
      name: "retry_job",
      arguments: { asset_id: `@${assetId}`, book_id: "retry-proj" },
    });
    expect(res.isError).toBeFalsy();
    const parsed = JSON.parse(text(res)) as { status: string; retry_job_id: string; asset_id: string; source_job_id?: number };
    expect(parsed.status).toBe("enqueued");
    expect(parsed.asset_id).toBe(assetId);
    expect(parsed.retry_job_id).toMatch(/^retry-generate_media-/);
    expect(parsed.source_job_id).toBeUndefined();

    const after = fs.jobs.failures.read(assetId);
    expect(after.ok && after.value).toBeFalsy();
  });

  it("clears the asset error and retries the asset's latest failed job", async () => {
    const uploaded = await client.callTool({
      name: "upload_file",
      arguments: { book_id: "retry-proj", filename: "broken.mp4", data: Buffer.from("broken media").toString("base64") },
    });
    expect(uploaded.isError).toBeFalsy();
    const { assetId } = JSON.parse(text(uploaded)) as { assetId: string };
    const [original] = fs.jobs.queue.list({ artifactId: assetId, limit: 1 });
    expect(original?.state).toBe("failed");
    const repaired = await fs.files.write(assetId, "original.mp4", await readFile(await materializeVideoFixture(COMMON_VIDEO_FIXTURES.evenSplit(2))));
    if (!repaired.ok) throw new Error(repaired.error.message);
    const stale = await fs.jobs.failures.write(assetId, { message: "stale media failure" });
    if (!stale.ok) throw new Error(stale.error.message);

    const res = await client.callTool({
      name: "retry_job",
      arguments: { asset_id: assetId, book_id: "retry-proj" },
    });
    expect(res.isError).toBeFalsy();
    const parsed = JSON.parse(text(res)) as { retry_job_id: string; source_job_id: number; asset_id: string };
    expect(parsed.source_job_id).toBe(original!.id);
    expect(parsed.asset_id).toBe(assetId);
    expect(parsed.retry_job_id).toMatch(new RegExp(`^retry-${original!.type}-`));
    const cleared = fs.jobs.failures.read(assetId);
    expect(cleared.ok && cleared.value).toBeNull();
    await expect.poll(() => {
      const [latest] = fs.jobs.queue.list({ artifactId: assetId, limit: 1 });
      return latest && latest.id > original!.id ? latest.state : null;
    }, { timeout: testBudget(30_000) }).toBe("done");
  });

  it("requires exactly one of job_id or asset_id", async () => {
    const neither = await client.callTool({ name: "retry_job", arguments: { book_id: "retry-proj" } });
    expect(neither.isError).toBe(true);
    expect(text(neither)).toContain("exactly one of job_id or asset_id");
    const both = await client.callTool({
      name: "retry_job",
      arguments: { book_id: "retry-proj", job_id: 1, asset_id: "x" },
    });
    expect(both.isError).toBe(true);
    expect(text(both)).toContain("exactly one of job_id or asset_id");
  });

  it("refuses an asset with no failed job or failed generation", async () => {
    const assetResult = await fs.artifacts.create("vid", "healthy");
    if (!assetResult.ok) throw new Error("createAsset failed");

    const res = await client.callTool({
      name: "retry_job",
      arguments: { asset_id: assetResult.value.artifactId, book_id: "retry-proj" },
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("has no failed job or generation to retry");
  });

  it("returns an error when a failed asset has no generation-request metadata", async () => {
    const assetResult = await fs.artifacts.create("vid", "no-meta");
    if (!assetResult.ok) throw new Error("createAsset failed");
    await failAsset(fs, assetResult.value.artifactId, "task-no-meta");

    const res = await client.callTool({
      name: "retry_job",
      arguments: { asset_id: assetResult.value.artifactId, book_id: "retry-proj" },
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("generation-request metadata");
  });

  it("rejects a payload that targets a different asset", async () => {
    const a = await fs.artifacts.create("vid", "target");
    const b = await fs.artifacts.create("vid", "other");
    if (!a.ok || !b.ok) throw new Error("createAsset failed");
    await failAsset(fs, a.value.artifactId, "task-target");
    await fs.metadata.artifacts.write(a.value.artifactId, "generation-request", {
      type: "generate_media",
      model: "kie:nano-banana-2-1",
      assetId: b.value.artifactId,
      bookId: "retry-proj",
      prompt: "x",
      refs: {},
      options: {},
    });

    const res = await client.callTool({
      name: "retry_job",
      arguments: { asset_id: a.value.artifactId, book_id: "retry-proj" },
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("different asset");
  });

  it("refuses a request stored by a retired per-model generation tool", async () => {
    const assetResult = await fs.artifacts.create("vid", "legacy");
    if (!assetResult.ok) throw new Error("createAsset failed");
    await failAsset(fs, assetResult.value.artifactId, "task-legacy");
    await fs.metadata.artifacts.write(assetResult.value.artifactId, "generation-request", {
      type: "generate_kie_kling30_video",
      vidAssetId: assetResult.value.artifactId,
      prompt: "x",
    });
    const res = await client.callTool({
      name: "retry_job",
      arguments: { asset_id: assetResult.value.artifactId, book_id: "retry-proj" },
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("regenerate it with generate_image, generate_video or generate_audio");
  });

  it("refuses to replay a generation while its provider task is still pending", async () => {
    const assetResult = await fs.artifacts.create("vid", "in-flight");
    if (!assetResult.ok) throw new Error("createAsset failed");
    const assetId = assetResult.value.artifactId;
    await writePendingTask(fs, assetId, "task-in-flight");
    const failed = await fs.jobs.failures.write(assetId, { message: "stale error" });
    if (!failed.ok) throw new Error(failed.error.message);
    await fs.metadata.artifacts.write(assetId, "generation-request", {
      type: "generate_media",
      model: "kie:gemini-omni-video",
      assetId,
      bookId: fs.book.get().bookId,
      prompt: "x",
      refs: {},
      options: {},
    });

    const res = await client.callTool({
      name: "retry_job",
      arguments: { asset_id: assetId, book_id: "retry-proj" },
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("already has an active provider task in progress (task task-in-flight)");
  });
});
