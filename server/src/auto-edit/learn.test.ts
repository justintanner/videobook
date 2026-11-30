import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { probeVideo, runFfmpeg } from "../ffmpeg.js";
import { testBudget } from "../test-budget.js";
import { materializeVideoFixture } from "../test-media-fixtures.js";
import { learnAutoEditStyle, type AutoEditLearnResult, type LearnMedia } from "./learn.js";
import { segmentOutputFrames, segmentOutputStartFrames, type PlanSegment, type SegmentPlan } from "./plan.js";
import { renderSegmentPlan } from "./render.js";

const WIDTH = 180;
const HEIGHT = 320;
const FPS = 30;
const SOURCE_SECONDS = 22;

function frame(seconds: number): number {
  return Math.round(seconds * FPS);
}

function segment(id: string, role: PlanSegment["role"], start: number, end: number, extra: Partial<PlanSegment> = {}): PlanSegment {
  return { id, role, startFrame: frame(start), endFrame: frame(end), speed: 1, motion: "repeat", audio: "source", look: "none", ...extra };
}

const EIGHT_SEGMENTS: PlanSegment[] = [
  segment("cold-open", "cold_open", 1.718, 4.288),
  segment("body-1", "body", 1.018, 8.258),
  segment("replay-1", "replay", 7.017, 7.484),
  segment("replay-2", "replay", 7.017, 7.484, {
    zoom: { from: { scale: 1.93, x: 0.45, y: 0.5 }, to: { scale: 1.93, x: 0.45, y: 0.5 }, ease: "hold", rampFraction: 1 },
  }),
  segment("push-in", "push_in", 7.017, 8.3, {
    zoom: { from: { scale: 1, x: 0.5, y: 0.5 }, to: { scale: 1.97, x: 0.36, y: 0.53 }, ease: "linear", rampFraction: 1 },
  }),
  segment("crash", "crash", 7.484, 8.252, {
    speed: 0.5,
    motion: "flow",
    audio: "pitch",
    look: "crash",
    zoom: { from: { scale: 1, x: 0.63, y: 0.62 }, to: { scale: 2.7, x: 0.63, y: 0.62 }, ease: "smooth", rampFraction: 0.55 },
  }),
  segment("body-2", "body", 8.292, 13.096),
  segment("body-3", "body", 16.333, 21.188),
];

function media(artifactId: string, path: string, probe: Awaited<ReturnType<typeof probeVideo>>): LearnMedia {
  return {
    artifactId,
    sourceHash: artifactId.repeat(64).slice(0, 64),
    path,
    fps: FPS,
    frames: Math.round(probe.videoDuration * FPS),
    width: probe.width,
    height: probe.height,
    durationSeconds: probe.videoDuration,
  };
}

function expectRecovered(result: AutoEditLearnResult, plan: SegmentPlan): void {
  const starts = segmentOutputStartFrames(plan);
  expect(result.segments).toHaveLength(plan.segments.length);
  plan.segments.forEach((expected, index) => {
    const found = result.segments[index]!;
    const label = `${expected.id}: ${JSON.stringify(found)}`;
    expect(Math.abs(found.output.start_frame - starts[index]!), label).toBeLessThanOrEqual(1);
    expect(Math.abs(found.output.end_frame - (starts[index]! + segmentOutputFrames(expected))), label).toBeLessThanOrEqual(1);
    expect(Math.abs(found.source.start_frame - expected.startFrame), label).toBeLessThanOrEqual(1);
    expect(Math.abs(found.source.end_frame - expected.endFrame), label).toBeLessThanOrEqual(1);
    expect(Math.abs(found.speed - expected.speed) / expected.speed, label).toBeLessThanOrEqual(0.05);
    expect(found.has_look, label).toBe((expected.look ?? "none") !== "none");
    expect(found.look, label).toBe(expected.look ?? "none");
    if (!expected.zoom) {
      expect(found.zoom, label).toBeNull();
      return;
    }
    expect(found.zoom, label).not.toBeNull();
    expect(found.zoom!.ease, label).toBe(expected.zoom.ease);
    expect(Math.abs(found.zoom!.from.scale - expected.zoom.from.scale), label).toBeLessThanOrEqual(0.1);
    expect(Math.abs(found.zoom!.to.scale - expected.zoom.to.scale), label).toBeLessThanOrEqual(0.1);
    if (expected.zoom.to.scale > 1) {
      expect(Math.abs(found.zoom!.to.x - expected.zoom.to.x), label).toBeLessThanOrEqual(0.05);
      expect(Math.abs(found.zoom!.to.y - expected.zoom.to.y), label).toBeLessThanOrEqual(0.05);
    }
  });
  expect(result.segments.map((entry) => entry.kind)).toEqual(["cold_open", "body", "beat", "beat", "beat", "beat", "body", "body"]);
  expect(result.unmatched).toEqual([]);
  expect(result.style.beats.map((beat) => [beat.id, beat.from, beat.to])).toEqual([
    ["replay-1", "start", "peak"],
    ["replay-2", "start", "peak"],
    ["push-in-1", "start", "end"],
    ["crash-1", "peak", "end"],
  ]);
  expect(result.style).toMatchObject({ coldOpen: true, bodyBreak: "end", bodyResume: "end" });
}

describe("learning an auto-edit from a reference render and its source", () => {
  let dir = "";
  let source: LearnMedia;
  let plan: SegmentPlan;
  let reference = "";

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "auto-edit-learn-"));
    const sourcePath = await materializeVideoFixture({
      width: WIDTH,
      height: HEIGHT,
      durationSec: SOURCE_SECONDS,
      fps: FPS,
      source: "plasma",
      audio: { frequency: 440 },
    });
    const probe = await probeVideo(sourcePath);
    source = media("a", sourcePath, probe);
    plan = {
      version: 1,
      source: {
        artifactId: "a",
        sourceHash: source.sourceHash,
        fps: FPS,
        frames: source.frames,
        width: WIDTH,
        height: HEIGHT,
        hasAudio: true,
      },
      segments: EIGHT_SEGMENTS,
    };
    reference = join(dir, "reference.mp4");
    await renderSegmentPlan(plan, sourcePath, reference);
  }, testBudget(240_000));

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("recovers the epic's eight segments, their speeds, zooms and look", async () => {
    const result = await learnAutoEditStyle(media("b", reference, await probeVideo(reference)), source);

    expect(result.band).toEqual({ top: 0, bottom: 1 });
    expectRecovered(result, plan);
    expect(result.anchors?.moment).toEqual({ start: 7.033, peak: 7.5, end: 8.3 });
    expect(result.preferences.coldOpenSeconds).toBeCloseTo(2.567, 2);
    expect(result.preferences.jumpCutSeconds).toHaveLength(1);
    expect(result.warnings).toEqual([]);
  }, testBudget(180_000));

  it("measures only the band the reference's graphics leave clear", async () => {
    const decorated = join(dir, "decorated.mp4");
    await runFfmpeg([
      "-y",
      "-i", reference,
      "-f", "lavfi", "-i", `color=c=yellow:s=60x30:r=${FPS}`,
      "-f", "lavfi", "-i", `testsrc2=s=${WIDTH}x90:r=${FPS}`,
      "-filter_complex",
      "[0:v]drawbox=x=0:y=0:w=iw:h=ih*0.18:color=black@0.9:t=fill[a];[a][2:v]overlay=x=0:y=H*0.62:shortest=1[b];[b][1:v]overlay=x='mod(t*150\\,120)':y=H*0.9:shortest=1[v]",
      "-map", "[v]",
      "-map", "0:a",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
      "-c:a", "copy",
      decorated,
    ]);

    const result = await learnAutoEditStyle(media("c", decorated, await probeVideo(decorated)), source);

    expect(result.band.top).toBeGreaterThanOrEqual(0.18);
    expect(result.band.bottom).toBeLessThanOrEqual(0.62);
    expect(result.band.bottom - result.band.top).toBeGreaterThanOrEqual(0.25);
    expectRecovered(result, plan);
  }, testBudget(180_000));

  it("refuses a reference whose shape differs from the source", async () => {
    const wide = { ...source, artifactId: "d", width: 320, height: 180 };

    await expect(learnAutoEditStyle(wide, source)).rejects.toThrow("different shapes");
  });
});
