import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Engine } from "videobook-engine";
import { closeEngineForTest, createEngineForTest } from "../engine.js";
import { runFfmpeg } from "../ffmpeg.js";
import { queue, setEngineRoot, waitForBookJob } from "../queue.js";
import { testBudget } from "../test-budget.js";
import { registerTranscribeJob } from "./transcribe.js";

type FinishedTake = { assetId: string; assetDir: string };

async function writeSilentVideo(path: string): Promise<void> {
  await runFfmpeg([
    "-y",
    "-f", "lavfi", "-i", "color=c=black:s=16x16:d=0.5:r=10",
    "-pix_fmt", "yuv420p",
    "-c:v", "libx264", "-preset", "ultrafast",
    "-movflags", "+faststart",
    path,
  ]);
}

async function createFinishedTake(engine: Engine, scratchDir: string): Promise<FinishedTake> {
  const created = await engine.artifacts.create("video", "take");
  if (!created.ok) throw new Error(created.error.message);
  const assetId = created.value.artifactId;
  const videoPath = join(scratchDir, "take.mp4");
  await writeSilentVideo(videoPath);
  const written = await engine.files.writeFromPath(assetId, "original.mp4", videoPath);
  if (!written.ok) throw new Error(written.error.message);
  const original = await engine.metadata.artifacts.write(assetId, "original", { duration: 0.5, width: 16, height: 16 });
  if (!original.ok) throw new Error(original.error.message);
  const manifest = await engine.files.manifest(assetId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  return { assetId, assetDir: manifest.value.path };
}

async function assetStatus(engine: Engine, assetId: string): Promise<string> {
  const status = await engine.status.get(assetId);
  if (!status.ok) throw new Error(status.error.message);
  return status.value;
}

describe("transcribe job", () => {
  let rootDir: string;
  let engine: Engine;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "videobook-transcribe-job-"));
    engine = createEngineForTest(rootDir);
    await setEngineRoot(rootDir, engine);
    registerTranscribeJob(engine);
  });

  afterEach(async () => {
    await queue.stop();
    closeEngineForTest(rootDir, engine);
    await rm(rootDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("fails the job but leaves a finished take ready when transcription fails", async () => {
    const bookId = engine.book.get().bookId;
    const take = await createFinishedTake(engine, rootDir);
    expect(await assetStatus(engine, take.assetId)).toBe("ready");

    const job = await queue.enqueue(`transcribe-failure-${take.assetId}`, {
      type: "transcribe",
      audioPath: join(take.assetDir, "original.mp3"),
      audioFilename: "original.mp3",
      tagAudioEvents: true,
      diarize: true,
      assetId: take.assetId,
      assetDir: take.assetDir,
      bookId,
    });

    await expect(waitForBookJob(bookId, job.id, testBudget(30_000)))
      .rejects.toThrow(/original\.mp3 is missing/);

    expect(await assetStatus(engine, take.assetId)).toBe("ready");
    const failure = await engine.jobs.failures.read(take.assetId);
    expect(failure.ok).toBe(true);
    if (failure.ok) expect(failure.value).toBeNull();

    const retry = await engine.jobs.artifactWork.begin(take.assetId, {
      kind: "transcribe",
      ownerKind: "job",
      durationMs: 60_000,
    });
    expect(retry).not.toBeNull();
    if (retry) await engine.jobs.artifactWork.complete(take.assetId, retry.ownerId);
  });
});
