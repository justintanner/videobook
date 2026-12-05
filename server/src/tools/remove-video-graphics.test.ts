import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { probeVideo } from "../ffmpeg.js";
import { ffmpeg, REGION, videoCleanupFixture, whitePixels } from "../fixtures/video-cleanup.js";
import type { Read, Rendered } from "../fixtures/video-cleanup.js";
import { pauseBookQueueForTests, resumeBookQueueForTests, waitForBookQueuesIdleForTests } from "../queue.js";
import { testBudget } from "../test-budget.js";
import { cleanupSampleTimes, trackCleanupRegions, validateCleanupRegions } from "../video-cleanup/model.js";
import { getCanonicalCommands } from "./commands.js";

describe("remove_video_graphics", () => {
  const setup = videoCleanupFixture();

  it("offers the editor aliases and refuses stale or invalid regions before creating outputs", async () => {
    const { engine, call } = setup();
    expect(getCanonicalCommands().find((c) => c.command === "/remove-graphics")?.uiAction).toBe("open_video_cleanup");
    const before = engine.jobs.queue.list({ type: "remove_video_graphics" }).length;
    const read = await call<Read>({ op: "get" });
    await expect(call({ op: "render", method: "fill", source_hash: "stale", request_id: randomUUID(), regions: [REGION] })).rejects.toThrow("changed");
    await expect(call({ op: "render", method: "fill", source_hash: read.source.source_hash, request_id: randomUUID(), regions: [{ ...REGION, end: 20 }] })).rejects.toThrow("inside the video");
    await expect(call({ op: "render", method: "fill", source_hash: read.source.source_hash, request_id: randomUUID(), regions: [] })).rejects.toThrow("at least one");
    expect(engine.jobs.queue.list({ type: "remove_video_graphics" })).toHaveLength(before);
  });

  it("removes timed text locally, keeps audio packets and source bytes, and makes a playable notebook copy", async () => {
    const { fixture, engine, assetId, notebookId, path, render } = setup();
    const before = await engine.files.read(assetId, "original.mp4");
    const done = await render("fill");
    const output = await path(done.output_asset_id);
    expect(await whitePixels(fixture, 1)).toBeGreaterThan(500);
    expect(await whitePixels(output, 1)).toBeLessThan(30);
    const probe = await probeVideo(output);
    expect(probe).toMatchObject({ width: 512, height: 320, fps: 6, hasAudio: true });
    expect(probe.videoDuration).toBeCloseTo(2, 2);
    const hashAudio = (file: string) => ffmpeg(["-i", file, "-map", "0:a", "-c", "copy", "-f", "md5", "pipe:1"]);
    expect((await hashAudio(output)).toString()).toBe((await hashAudio(fixture)).toString());
    const after = await engine.files.read(assetId, "original.mp4");
    expect(after.ok && before.ok && after.value.equals(before.value)).toBe(true);
    const manifest = await engine.files.manifest(done.output_asset_id);
    expect(manifest.ok && manifest.value.files.map((f) => f.name)).toEqual(expect.arrayContaining(["original.mp4", "original.jpg", "proxy.mp4", "video-cleanup.json"]));
    const notebook = engine.notebooks.read(notebookId);
    expect(notebook.ok && notebook.value.cells.find((c) => c.id === done.cell_id)?.inputs?.sourceArtifactId).toBe(assetId);
  }, testBudget(60_000));

  it("reuses an equivalent reviewed recipe across request IDs and rejects a modified derivative", async () => {
    const { fixture, engine, call, render } = setup();
    const source = await call<Read>({ op: "get" });
    const original = await render("fill");
    const count = engine.jobs.queue.list({ type: "remove_video_graphics" }).length;
    const reused = await call<Rendered>({ op: "render", request_id: randomUUID(), notebook_id: undefined, source_hash: source.source.source_hash, method: "fill", regions: [{ ...REGION, id: "renamed-region" }] });
    expect(reused.status).toBe("completed");
    expect(reused.output_asset_id).toBe(original.output_asset_id);
    expect(reused.job_id).toBe(original.job_id);
    expect(reused.cell_id).toBe(original.cell_id);
    expect(engine.jobs.queue.list({ type: "remove_video_graphics" })).toHaveLength(count);
    await engine.files.writeFromPath(original.output_asset_id, "original.mp4", fixture);
    await expect(call({ op: "render", request_id: original.request_id, source_hash: source.source.source_hash, method: "fill", regions: [REGION] })).rejects.toThrow("changed after rendering");
    const fresh = await render("fill");
    expect(fresh.output_asset_id).not.toBe(original.output_asset_id);
  }, testBudget(60_000));

  it("leaves an overlay outside the reviewed time window", async () => {
    const { path, render } = setup();
    const done = await render("fill", [{ ...REGION, start: 0.9, end: 1.2 }]);
    expect(await whitePixels(await path(done.output_asset_id), 0.67)).toBeGreaterThan(500);
    expect(await whitePixels(await path(done.output_asset_id), 1)).toBeLessThan(30);
  }, testBudget(60_000));

  it("shares an in-flight render and places the copy in each request's notebook", async () => {
    const { engine, bookId, notebookId, call } = setup();
    const other = await engine.notebooks.create("Second cleanup");
    if (!other.ok) throw new Error(other.error.message);
    const read = await call<Read>({ op: "get" });
    const args = { op: "render", method: "fill", source_hash: read.source.source_hash, regions: [{ ...REGION, end: 1.4 }] };
    const implicit = randomUUID();
    const explicit = randomUUID();
    pauseBookQueueForTests(bookId);
    try {
      const first = await call<Rendered>({ ...args, request_id: implicit, notebook_id: undefined });
      const second = await call<Rendered>({ ...args, request_id: explicit, notebook_id: other.value.id });
      expect(second).toMatchObject({ job_id: first.job_id, output_asset_id: first.output_asset_id });
    } finally { resumeBookQueueForTests(bookId); }
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(60_000) });
    for (const [requestId, expectedNotebook] of [[implicit, notebookId], [explicit, other.value.id]] as const) {
      const status = await call<Rendered>({ op: "status", request_id: requestId });
      expect(status).toMatchObject({ status: "completed", cell_id: expect.any(String) });
      const notebook = engine.notebooks.read(expectedNotebook);
      expect(notebook.ok && notebook.value.cells.find(cell => cell.id === status.cell_id)?.outputArtifactId).toBe(status.output_asset_id);
    }
  }, testBudget(60_000));

  it("can cancel a queued removal without changing the original", async () => {
    const { fixture, client, bookId, assetId, call, path } = setup();
    pauseBookQueueForTests(bookId);
    try {
      const read = await call<Read>({ op: "get" });
      const requestId = randomUUID();
      const queued = await call<Rendered>({ op: "render", method: "fill", source_hash: read.source.source_hash, request_id: requestId, regions: [{ ...REGION, end: 1.6 }] });
      await client.callTool({ name: "cancel_job", arguments: { book_id: bookId, job_id: queued.job_id } });
      expect((await call<Rendered>({ op: "status", request_id: requestId })).status).toBe("failed");
      expect(await readFile(await path(assetId))).toEqual(await readFile(fixture));
    } finally { resumeBookQueueForTests(bookId); }
  });

  it("refuses a changed source at execution and leaves no rendered media", async () => {
    const { root, fixture, engine, bookId, assetId, call, path } = setup();
    const altered = join(root, "changed.mp4");
    await ffmpeg(["-f", "lavfi", "-i", "color=red:s=512x320:r=6:d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", altered]);
    pauseBookQueueForTests(bookId);
    const requestId = randomUUID();
    let outputId = "";
    try {
      const read = await call<Read>({ op: "get" });
      const queued = await call<Rendered>({ op: "render", method: "fill", source_hash: read.source.source_hash, request_id: requestId, regions: [{ ...REGION, end: 1.7 }] });
      outputId = queued.output_asset_id;
      await engine.files.writeFromPath(assetId, "original.mp4", altered);
    } finally { resumeBookQueueForTests(bookId); }
    try {
      await waitForBookQueuesIdleForTests({ budgetMs: testBudget(30_000) });
      const result = await call<Rendered>({ op: "status", request_id: requestId });
      expect(result.status).toBe("failed");
      expect(result.error).toContain("changed");
      const manifest = await engine.files.manifest(outputId);
      expect(manifest.ok && manifest.value.files.some((f) => f.name === "original.mp4")).toBe(false);
      expect(await readFile(await path(assetId))).toEqual(await readFile(altered));
    } finally { await engine.files.writeFromPath(assetId, "original.mp4", fixture); }
  }, testBudget(60_000));

  it("requires an explicit local model download and never silently uses a provider", async () => {
    const { root, call } = setup();
    const previous = process.env.VIDEOBOOK_CLEANUP_MODEL_DIR;
    process.env.VIDEOBOOK_CLEANUP_MODEL_DIR = join(root, "missing-models");
    try {
      await expect(call({ op: "detect" })).rejects.toThrow("Download the local models");
      const read = await call<Read>({ op: "get" });
      await expect(call({ op: "render", method: "lama", source_hash: read.source.source_hash, request_id: randomUUID(), regions: [REGION] })).rejects.toThrow("Download the local models");
    } finally {
      if (previous === undefined) delete process.env.VIDEOBOOK_CLEANUP_MODEL_DIR;
      else process.env.VIDEOBOOK_CLEANUP_MODEL_DIR = previous;
    }
  });
});

describe("timed removal regions", () => {
  it("separates appearances across gaps and bounds sampling", () => {
    const box = { x: 0.2, y: 0.5, width: 0.4, height: 0.1 };
    const tracked = trackCleanupRegions([{ time: 0.25, boxes: [box] }, { time: 0.75, boxes: [box] }, { time: 1.25, boxes: [] }, { time: 1.75, boxes: [box] }], 0.5, 2);
    expect(tracked.map((r) => [r.start, r.end])).toEqual([[0, 1], [1.5, 2]]);
    expect(cleanupSampleTimes(120).times).toHaveLength(240);
    expect(() => cleanupSampleTimes(1000, 0.25)).toThrow("600");
    expect(() => validateCleanupRegions([{ ...REGION, x: 0.9 }], 2)).toThrow();
    expect(() => validateCleanupRegions([REGION, REGION], 2)).toThrow();
  });
});
