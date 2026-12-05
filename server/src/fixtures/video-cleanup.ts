import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { afterAll, beforeAll, expect } from "vitest";
import { createEngineForTest } from "../engine.js";
import { FFMPEG } from "../ffmpeg.js";
import { waitForBookQueuesIdleForTests } from "../queue.js";
import { createTestClient } from "../test-client.js";
import { testBudget } from "../test-budget.js";
import type { CleanupRegion } from "../video-cleanup/model.js";

const exec = promisify(execFile);
export const REGION: CleanupRegion = { id: "title", x: 0.09, y: 0.4, width: 0.82, height: 0.25, start: 0.5, end: 1.5 };
export type Read = { source: { source_hash: string }; detection: { status: string; jobId: number | null; value: { regions: CleanupRegion[] } | null } };
export type Rendered = { request_id: string; job_id: number; status: string; output_asset_id: string; cell_id: string | null; error: string | null; progress: { completedFrames: number; totalFrames: number; elapsedSeconds: number } | null };

export async function ffmpeg(args: string[]): Promise<Buffer> {
  return (await exec(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], { encoding: "buffer", maxBuffer: 10_000_000, timeout: testBudget(60_000) })).stdout;
}

export async function whitePixels(video: string, time: number): Promise<number> {
  const frame = await ffmpeg(["-ss", String(time), "-i", video, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  let count = 0;
  for (let y = 128; y < 208; y++) for (let x = 40; x < 470; x++) {
    const at = (y * 512 + x) * 3;
    if (frame[at]! > 220 && frame[at + 1]! > 220 && frame[at + 2]! > 220) count++;
  }
  return count;
}

async function createCleanupFixture(root: string) {
  const fixture = join(root, "title.mp4");
  const overlay = join(root, "title.png");
  await sharp(Buffer.from('<svg width="512" height="320"><text x="60" y="180" font-family="Arial" font-size="42" fill="white">HELLO WORLD</text></svg>')).png().toFile(overlay);
  await ffmpeg(["-f", "lavfi", "-i", "color=c=0x5688a1:s=512x320:r=6:d=2", "-i", overlay,
    "-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.05:seed=9:duration=2:sample_rate=48000",
    "-filter_complex", "[0:v][1:v]overlay=0:0:enable='gte(t,0.5)*lt(t,1.5)'[v]", "-map", "[v]", "-map", "2:a", "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", fixture]);
  const engine = createEngineForTest(root);
  const bookId = engine.book.get().bookId;
  const created = await engine.artifacts.create("video", "Title fixture");
  if (!created.ok) throw new Error(created.error.message);
  const assetId = created.value.artifactId;
  await engine.files.writeFromPath(assetId, "original.mp4", fixture);
  const notebook = await engine.notebooks.create("Cleanup");
  if (!notebook.ok) throw new Error(notebook.error.message);
  const notebookId = notebook.value.id;
  await engine.notebooks.insertCell(notebookId, engine.notebooks.createCell({ type: "video", slot: { row: 0, column: 0 }, outputArtifactId: assetId }));
  const client = await createTestClient(root);
  async function call<T>(args: Record<string, unknown>): Promise<T> {
    const result = await client.callTool({ name: "remove_video_graphics", arguments: { book_id: bookId, asset_id: assetId, notebook_id: notebookId, ...args } });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    if (result.isError) throw new Error(text);
    return JSON.parse(text) as T;
  }
  async function path(id: string): Promise<string> {
    const result = await engine.files.manifest(id);
    if (!result.ok) throw new Error(result.error.message);
    return join(result.value.path, "original.mp4");
  }
  async function render(method: "fill" | "lama", regions = [REGION]): Promise<Rendered> {
    const read = await call<Read>({ op: "get" });
    const args = { op: "render", source_hash: read.source.source_hash, request_id: randomUUID(), method, regions };
    const queued = await call<Rendered>(args);
    expect(queued.output_asset_id).not.toBe(assetId);
    const repeated = await call<Rendered>(args);
    expect(repeated.job_id).toBe(queued.job_id);
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(180_000) });
    const done = await call<Rendered>({ op: "status", request_id: args.request_id });
    expect(done.status, done.error ?? "").toBe("completed");
    expect(done.progress).toMatchObject({ completedFrames: 12, totalFrames: 12 });
    return done;
  }
  return { root, fixture, engine, bookId, assetId, notebookId, client, call, path, render };
}

export function videoCleanupFixture() {
  let root: string;
  let data: Awaited<ReturnType<typeof createCleanupFixture>>;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-cleanup-test-"));
    data = await createCleanupFixture(root);
  }, testBudget(60_000));
  afterAll(async () => {
    await data?.client.close();
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return () => data;
}
