import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine } from "videobook-engine";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AutoEditGetResponse } from "../auto-edit/drafts.js";
import type { AutoEditLearnResponse } from "../auto-edit/learn-request.js";
import { planOutputFrames, type PlanSegment, type SegmentPlan } from "../auto-edit/plan.js";
import { renderSegmentPlan } from "../auto-edit/render.js";
import { CRASH_REPLAY } from "../auto-edit/style.js";
import { readAutoEditStyles } from "../auto-edit/styles.js";
import { closeEngineForTest, createEngineForTest } from "../engine.js";
import { probeVideo } from "../ffmpeg.js";
import { forgetAsset } from "../forget-asset.js";
import { registerAllJobHandlers } from "../jobs/index.js";
import { registerMediaProbe } from "../notebook-media-ops.js";
import { queue, setEngineRoot } from "../queue.js";
import { testBudget } from "../test-budget.js";
import { materializeVideoFixture } from "../test-media-fixtures.js";
import { autoEditDef } from "./auto-edit.js";
import type { ToolResult } from "./tool-def.js";

const WIDTH = 180;
const HEIGHT = 320;
const FPS = 30;

function parseResult<T>(result: ToolResult): T {
  if (result.isError) throw new Error(result.content[0]!.text);
  return JSON.parse(result.content[0]!.text) as T;
}

function segment(id: string, role: PlanSegment["role"], start: number, end: number, extra: Partial<PlanSegment> = {}): PlanSegment {
  return { id, role, startFrame: start, endFrame: end, speed: 1, motion: "repeat", audio: "source", look: "none", ...extra };
}

const REFERENCE_SEGMENTS: PlanSegment[] = [
  segment("cold-open", "cold_open", 30, 78),
  segment("body-1", "body", 15, 156),
  segment("replay-1", "replay", 120, 135, {
    zoom: { from: { scale: 1.8, x: 0.5, y: 0.45 }, to: { scale: 1.8, x: 0.5, y: 0.45 }, ease: "hold", rampFraction: 1 },
  }),
  segment("crash", "crash", 135, 156, {
    speed: 0.5,
    motion: "flow",
    audio: "pitch",
    look: "crash",
    zoom: { from: { scale: 1, x: 0.6, y: 0.55 }, to: { scale: 2.4, x: 0.6, y: 0.55 }, ease: "smooth", rampFraction: 0.6 },
  }),
  segment("body-2", "body", 156, 255),
];

describe("edit_video learn", () => {
  let fixtureRoot = "";
  let sourceFile = "";
  let referenceFile = "";
  let otherFile = "";
  let root = "";
  let engine: Engine;
  let bookId = "";
  let notebookId = "";
  const ids: string[] = [];

  const call = (args: Record<string, unknown>) =>
    autoEditDef(engine).handler({ book_id: bookId, notebook_id: notebookId, ...args });

  const learn = async (styleName?: string) => parseResult<AutoEditLearnResponse>(await call({
    op: "learn",
    asset_id: "@a2",
    source_id: "@a1",
    ...(styleName ? { style_name: styleName } : {}),
  }));

  async function addVideo(label: string, path: string, column: number): Promise<string> {
    const created = await engine.artifacts.create({ kind: "video", label });
    if (!created.ok) throw new Error(created.error.message);
    const artifactId = created.value.artifactId;
    await engine.files.writeFromPath(artifactId, "original.mp4", path);
    const manifest = await engine.files.manifest(artifactId);
    if (!manifest.ok) throw new Error(manifest.error.message);
    await registerMediaProbe(engine, artifactId, "original.mp4", await probeVideo(join(manifest.value.path, "original.mp4")));
    await engine.notebooks.insertCell(
      notebookId,
      engine.notebooks.createCell({ type: "video", slot: { row: 0, column }, outputArtifactId: artifactId }),
    );
    return artifactId;
  }

  beforeAll(async () => {
    fixtureRoot = await mkdtemp(join(tmpdir(), "auto-edit-learn-tool-"));
    sourceFile = await materializeVideoFixture({
      width: WIDTH, height: HEIGHT, durationSec: 9, fps: FPS, source: "plasma", audio: { frequency: 330 },
    });
    otherFile = await materializeVideoFixture({
      width: WIDTH, height: HEIGHT, durationSec: 6, fps: FPS, source: "testsrc", audio: { frequency: 550 },
    });
    const probe = await probeVideo(sourceFile);
    const plan: SegmentPlan = {
      version: 1,
      source: {
        artifactId: "fixture",
        sourceHash: "f".repeat(64),
        fps: FPS,
        frames: Math.round(probe.videoDuration * FPS),
        width: WIDTH,
        height: HEIGHT,
        hasAudio: true,
      },
      segments: REFERENCE_SEGMENTS,
    };
    referenceFile = join(fixtureRoot, "reference.mp4");
    await renderSegmentPlan(plan, sourceFile, referenceFile);
  }, testBudget(240_000));

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "auto-edit-learn-tool-test-"));
    engine = createEngineForTest(root);
    registerAllJobHandlers(engine);
    await setEngineRoot(root, engine);
    bookId = engine.book.get().bookId;
    const notebook = await engine.notebooks.create("Main");
    if (!notebook.ok) throw new Error(notebook.error.message);
    notebookId = notebook.value.id;
    ids.length = 0;
    ids.push(await addVideo("Raw", sourceFile, 0));
    ids.push(await addVideo("Edit", referenceFile, 1));
    ids.push(await addVideo("Other", otherFile, 2));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await queue.stop();
    closeEngineForTest(root, engine);
    await rm(root, { recursive: true, force: true });
  });

  afterAll(async () => {
    if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
  });

  it("returns the reference's segment list and saves a named style without a provider call", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const learned = await learn("Quick crash");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(learned.reference.artifact_id).toBe(ids[1]);
    expect(learned.source.artifact_id).toBe(ids[0]);
    expect(learned.segments.map((entry) => [entry.kind, entry.beat_id])).toEqual([
      ["cold_open", null],
      ["body", null],
      ["beat", "replay-1"],
      ["beat", "crash-1"],
      ["body", null],
    ]);
    const outputStarts = [0, 48, 189, 204, 246];
    learned.segments.forEach((entry, index) => {
      const expected = REFERENCE_SEGMENTS[index]!;
      expect(Math.abs(entry.output.start_frame - outputStarts[index]!)).toBeLessThanOrEqual(1);
      expect(Math.abs(entry.source.start_frame - expected.startFrame)).toBeLessThanOrEqual(1);
      expect(Math.abs(entry.source.end_frame - expected.endFrame)).toBeLessThanOrEqual(1);
      expect(Math.abs(entry.speed - expected.speed) / expected.speed).toBeLessThanOrEqual(0.05);
      expect(entry.has_look).toBe(expected.look === "crash");
    });
    expect(learned.segments[2]!.zoom).toMatchObject({ ease: "hold" });
    expect(Math.abs(learned.segments[2]!.zoom!.to.scale - 1.8)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(learned.segments[3]!.zoom!.to.scale - 2.4)).toBeLessThanOrEqual(0.1);
    expect(learned.saved_style).toMatchObject({ name: "Quick crash" });

    const saved = readAutoEditStyles(engine);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.style).toMatchObject({ id: learned.saved_style!.id, name: "Quick crash", coldOpen: true });
    expect(saved[0]!.learnedFrom).toMatchObject({ referenceArtifactId: ids[1], sourceArtifactId: ids[0] });
    expect(JSON.stringify(engine.settings.get("auto-edit.styles.v1"))).not.toContain("objectHash");

    const got = parseResult<AutoEditGetResponse>(await call({ asset_id: "@a3" }));
    expect(got.style).toEqual(CRASH_REPLAY);
    expect(got.styles.map((entry) => entry.name)).toEqual(["Crash replay", "Quick crash"]);
  }, testBudget(240_000));

  it("applies a learned style to another clip with the same beats in the same order", async () => {
    const learned = await learn("Replay and crash");
    const styleId = learned.saved_style!.id;

    const got = parseResult<AutoEditGetResponse>(await call({ asset_id: "@a3", style_id: styleId }));
    expect(got.style).toMatchObject({ id: styleId, name: "Replay and crash" });
    const beats = got.plan.segments.filter((entry) => entry.role !== "body" && entry.role !== "cold_open");
    expect(beats.map((entry) => [entry.id, entry.role, entry.speed, entry.look ?? "none", entry.zoom?.ease ?? null])).toEqual([
      ["replay-1", "replay", 1, "none", "hold"],
      ["crash-1", "crash", 0.5, "crash", "smooth"],
    ]);
    expect(got.plan.segments[0]!.role).toBe("cold_open");
    expect(got.cues).toEqual([]);

    const queued = parseResult<{ job_id: number; output_asset_id: string }>(await call({
      op: "render",
      asset_id: "@a3",
      style_id: styleId,
      source_hash: got.source.source_hash,
      request_id: randomUUID(),
    }));
    await expect.poll(() => engine.jobs.queue.get(queued.job_id)?.state, { timeout: testBudget(120_000) })
      .toMatch(/done|failed|aborted/);
    const job = engine.jobs.queue.get(queued.job_id)!;
    expect(job.error).toBeNull();
    expect((job.result as { frames: number }).frames).toBe(planOutputFrames(got.plan));

    const reopened = parseResult<AutoEditGetResponse>(await call({ asset_id: "@a3" }));
    expect(reopened.style.id).toBe(styleId);
    const otherClip = parseResult<AutoEditGetResponse>(await call({ asset_id: "@a1" }));
    expect(otherClip.style.id).toBe(CRASH_REPLAY.id);
  }, testBudget(300_000));

  it("refuses unknown styles, missing sources, one video twice and a taken name", async () => {
    const unknown = await call({ asset_id: "@a3", style_id: "not-a-style" });
    expect(unknown.isError).toBe(true);
    expect(JSON.parse(unknown.content[0]!.text)).toEqual({
      status: "not_found",
      message: "Edit preset not-a-style is not saved in this book.",
    });

    const missing = await call({ op: "learn", asset_id: "@a2" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toBe("source_id is required for edit_video learn.");

    const twice = await call({ op: "learn", asset_id: "@a2", source_id: "@a2" });
    expect(twice.isError).toBe(true);
    expect(JSON.parse(twice.content[0]!.text).message).toBe("Choose the reference edit and its raw source as two different videos.");

    const taken = await call({ op: "learn", asset_id: "@a2", source_id: "@a1", style_name: "crash REPLAY" });
    expect(taken.isError).toBe(true);
    expect(JSON.parse(taken.content[0]!.text).message).toBe("A preset named Crash replay already exists. Choose another name.");
  }, testBudget(240_000));

  it("keeps a learned style but forgets where it came from when the reference is forgotten", async () => {
    await learn("Kept");

    const forgotten = await forgetAsset(engine, { assetId: ids[1]!, clearReferences: true });

    expect(forgotten.status).toBe("forgotten");
    const saved = readAutoEditStyles(engine);
    expect(saved.map((entry) => entry.style.name)).toEqual(["Kept"]);
    expect(saved[0]!.learnedFrom).toEqual({
      referenceArtifactId: null,
      referenceHash: null,
      sourceArtifactId: ids[0],
      sourceHash: expect.any(String),
    });
  }, testBudget(240_000));
});
