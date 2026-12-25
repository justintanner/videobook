import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "videobook-engine";
import { closeEngineForTest, createEngineForTest } from "../engine.js";
import { queue, setEngineRoot, waitForBookJob } from "../queue.js";
import { testBudget } from "../test-budget.js";
import { registerDescribeImageJob } from "./describe-image.js";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

async function createUploadedImage(engine: Engine): Promise<string> {
  const created = await engine.artifacts.create("image", "upload");
  if (!created.ok) throw new Error(created.error.message);
  const assetId = created.value.artifactId;
  const written = await engine.files.write(assetId, "original.png", ONE_PIXEL_PNG);
  if (!written.ok) throw new Error(written.error.message);
  return assetId;
}

async function assetStatus(engine: Engine, assetId: string): Promise<string> {
  const status = await engine.status.get(assetId);
  if (!status.ok) throw new Error(status.error.message);
  return status.value;
}

describe("describe_image job", () => {
  let rootDir: string;
  let engine: Engine;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "videobook-describe-image-job-"));
    engine = createEngineForTest(rootDir);
    await setEngineRoot(rootDir, engine);
    registerDescribeImageJob(engine);
  });

  afterEach(async () => {
    await queue.stop();
    closeEngineForTest(rootDir, engine);
    await rm(rootDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("fails the job but leaves an uploaded image ready when its automatic description fails", async () => {
    const bookId = engine.book.get().bookId;
    const assetId = await createUploadedImage(engine);
    expect(await assetStatus(engine, assetId)).toBe("ready");

    const job = await queue.enqueue(`describe-failure-${assetId}`, {
      type: "describe_image",
      sourceAssetId: assetId,
      sourceImageFilename: "original.jpeg",
      bookId,
    });

    await expect(waitForBookJob(bookId, job.id, testBudget(30_000)))
      .rejects.toThrow(/original\.jpeg .*the file is missing/);

    expect(await assetStatus(engine, assetId)).toBe("ready");
    const failure = await engine.jobs.failures.read(assetId);
    expect(failure.ok).toBe(true);
    if (failure.ok) expect(failure.value).toBeNull();

    const retry = await engine.jobs.artifactWork.begin(assetId, {
      kind: "describe",
      ownerKind: "job",
      durationMs: 60_000,
    });
    expect(retry).not.toBeNull();
    if (retry) await engine.jobs.artifactWork.complete(assetId, retry.ownerId);
  });
});
