import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { ffmpeg, REGION, videoCleanupFixture, whitePixels } from "../fixtures/video-cleanup.js";
import type { Read, Rendered } from "../fixtures/video-cleanup.js";
import { waitForBookQueuesIdleForTests } from "../queue.js";
import { testBudget } from "../test-budget.js";
import { cleanupModelStatus } from "../video-cleanup/models.js";

describe("remove_video_graphics with installed models", () => {
  const setup = videoCleanupFixture();

  it("detects real title frames with PaddleOCR and removes them with LaMa, entirely locally", async () => {
    const { fixture, assetId, call, path, render } = setup();
    expect(await cleanupModelStatus()).toMatchObject({ detector: true, lama: true });
    await call({ op: "detect", force: true });
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(120_000) });
    const read = await call<Read>({ op: "get" });
    expect(read.detection.status).toBe("ready");
    const regions = read.detection.value!.regions;
    expect(regions.length).toBeGreaterThan(0);
    expect(regions[0]!.start).toBe(0.5);
    expect(regions[0]!.end).toBe(1.5);
    const app = createApp({ ui: false });
    const server = app.app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server port");
    let running = true;
    const latencies: number[] = [];
    const health = (async () => {
      while (running) {
        const started = performance.now();
        const response = await fetch(`http://127.0.0.1:${address.port}/healthz`);
        expect(response.status).toBe(200);
        await response.arrayBuffer();
        latencies.push(performance.now() - started);
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    })();
    let done: Rendered;
    try {
      done = await render("lama", regions);
    } finally {
      running = false;
      await health;
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await app.mcpHandler.close();
    }
    expect(latencies.length).toBeGreaterThan(5);
    expect(Math.max(...latencies)).toBeLessThan(1000);
    expect(await whitePixels(await path(done.output_asset_id), 1)).toBeLessThan(30);
    const audio = (file: string) => ffmpeg(["-i", file, "-map", "0:a", "-c", "copy", "-f", "md5", "pipe:1"]);
    expect((await audio(await path(done.output_asset_id))).toString()).toBe((await audio(fixture)).toString());
    expect(await readFile(await path(assetId))).toEqual(await readFile(fixture));
  }, testBudget(240_000));

  it("cancels running model inference after reporting frame progress", async () => {
    const { fixture, client, engine, bookId, assetId, call, path } = setup();
    const read = await call<Read>({ op: "get" });
    const requestId = randomUUID();
    const queued = await call<Rendered>({ op: "render", method: "lama", source_hash: read.source.source_hash, request_id: requestId, regions: [{ ...REGION, end: 1.8 }] });
    await expect.poll(async () => (await call<Rendered>({ op: "status", request_id: requestId })).progress?.completedFrames ?? 0,
      { timeout: testBudget(120_000) }).toBeGreaterThan(3);
    const started = performance.now();
    await client.callTool({ name: "cancel_job", arguments: { book_id: bookId, job_id: queued.job_id } });
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(15_000) });
    expect(performance.now() - started).toBeLessThan(10_000);
    expect((await call<Rendered>({ op: "status", request_id: requestId })).status).toBe("failed");
    const manifest = await engine.files.manifest(queued.output_asset_id);
    expect(manifest.ok && manifest.value.files.some(file => file.name === "original.mp4")).toBe(false);
    expect(await readFile(await path(assetId))).toEqual(await readFile(fixture));
  }, testBudget(180_000));
});
