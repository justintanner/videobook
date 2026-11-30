import { describe, expect, it } from "vitest";
import type { LearnedSegment } from "./learn-segments.js";
import { learnStyleFromSegments } from "./learn-style.js";
import { planOutputFrames, type SegmentSource } from "./plan.js";
import { autoEditStyleSchema, buildAutoEditPlan, DEFAULT_AUTO_EDIT_SECTIONS } from "./style.js";

const SOURCE_FPS = 59.94;
const TIMING = { sourceFps: SOURCE_FPS, sourceFrames: 1780, referenceFps: 30 };

function plain(outputStart: number, outputEnd: number, sourceStart: number, sourceEnd: number): LearnedSegment {
  return { outputStart, outputEnd, sourceStart, sourceEnd, speed: 1, zoom: null, look: "none", score: 0.99 };
}

const LIZARD_EDIT: LearnedSegment[] = [
  plain(0, 78, 103, 257),
  plain(78, 296, 61, 495),
  plain(296, 310, 421, 449),
  {
    ...plain(310, 324, 421, 449),
    zoom: { from: { scale: 1.93, x: 0.45, y: 0.5 }, to: { scale: 1.93, x: 0.45, y: 0.5 }, ease: "hold", rampFraction: 1 },
  },
  {
    ...plain(324, 364, 421, 498),
    zoom: { from: { scale: 1, x: 0.5, y: 0.5 }, to: { scale: 1.97, x: 0.36, y: 0.53 }, ease: "linear", rampFraction: 1 },
  },
  {
    ...plain(364, 407, 449, 495),
    speed: 0.5,
    zoom: { from: { scale: 1, x: 0.63, y: 0.62 }, to: { scale: 2.7, x: 0.63, y: 0.62 }, ease: "smooth", rampFraction: 0.55 },
    look: "crash",
  },
  plain(407, 552, 497, 785),
  plain(552, 699, 979, 1270),
];

function sourceOf(fps: number, frames: number): SegmentSource {
  return { artifactId: "other-clip", sourceHash: "b".repeat(64), fps, frames, width: 1080, height: 1920, hasAudio: true };
}

describe("learning a style from recovered segments", () => {
  it("reads the lizard edit as a cold open, a main pass and four beats around one moment", () => {
    const draft = learnStyleFromSegments(LIZARD_EDIT, TIMING);

    expect(draft.kinds).toEqual(["cold_open", "body", "beat", "beat", "beat", "beat", "body", "body"]);
    expect(draft.beatIds).toEqual([null, null, "replay-1", "replay-2", "push-in-1", "crash-1", null, null]);
    expect(draft.warnings).toEqual([]);
    expect(draft.style).toMatchObject({ coldOpen: true, bodyBreak: "end", bodyResume: "end", cues: [] });
    expect(draft.style.beats).toEqual([
      { id: "replay-1", role: "replay", from: "start", to: "peak", speed: 1, motion: "auto", audio: "source", zoom: null, look: "none" },
      {
        id: "replay-2", role: "replay", from: "start", to: "peak", speed: 1, motion: "auto", audio: "source",
        zoom: { from: { scale: 1.93, focus: "start" }, to: { scale: 1.93, focus: "start" }, ease: "hold", rampFraction: 1 },
        look: "none",
      },
      {
        id: "push-in-1", role: "push_in", from: "start", to: "end", speed: 1, motion: "auto", audio: "source",
        zoom: { from: { scale: 1, focus: "start" }, to: { scale: 1.97, focus: "end" }, ease: "linear", rampFraction: 1 },
        look: "none",
      },
      {
        id: "crash-1", role: "crash", from: "peak", to: "end", speed: 0.5, motion: "auto", audio: "pitch",
        zoom: { from: { scale: 1, focus: "peak" }, to: { scale: 2.7, focus: "peak" }, ease: "smooth", rampFraction: 0.55 },
        look: "crash",
      },
    ]);
    expect(draft.anchors).toEqual({
      hook: { start: 1.718, end: 4.288 },
      moment: { start: 7.024, peak: 7.491, end: 8.308 },
      focus: { start: { x: 0.45, y: 0.5 }, peak: { x: 0.63, y: 0.62 }, end: { x: 0.36, y: 0.53 } },
      keep: { start: 1.018, end: 21.188 },
      cuts: [{ start: 13.096, end: 16.333 }],
    });
    expect(draft.preferences).toEqual({
      coldOpenSeconds: 2.6,
      headTrimSeconds: 1.018,
      tailTrimSeconds: 8.509,
      jumpCutSeconds: [3.237],
    });
  });

  it("rebuilds the reference's beats in order on another clip", () => {
    const draft = learnStyleFromSegments(LIZARD_EDIT, TIMING);
    const style = autoEditStyleSchema.parse({ id: "learned", name: "Lizard", ...draft.style });
    const other = sourceOf(30, 600);
    const built = buildAutoEditPlan(other, {
      hook: { start: 0.5, end: 3 },
      moment: { start: 9, peak: 9.5, end: 10.6 },
      focus: { start: { x: 0.4, y: 0.4 }, peak: { x: 0.6, y: 0.5 }, end: { x: 0.5, y: 0.6 } },
      keep: { start: 0, end: 20 },
      cuts: [],
    }, DEFAULT_AUTO_EDIT_SECTIONS, style);

    expect(built.plan.segments.map((segment) => segment.id)).toEqual([
      "cold-open", "body-1", "replay-1", "replay-2", "push-in-1", "crash-1", "body-2",
    ]);
    const crash = built.plan.segments.find((segment) => segment.id === "crash-1")!;
    expect(crash).toMatchObject({ startFrame: 285, endFrame: 318, speed: 0.5, motion: "flow", audio: "pitch", look: "crash" });
    expect(crash.zoom).toEqual({
      from: { scale: 1, x: 0.6, y: 0.5 },
      to: { scale: 2.7, x: 0.6, y: 0.5 },
      ease: "smooth",
      rampFraction: 0.55,
    });
    expect(built.cues).toEqual([]);
    expect(planOutputFrames(built.plan)).toBeGreaterThan(0);
  });

  it("drops the beats a switch turns off", () => {
    const draft = learnStyleFromSegments(LIZARD_EDIT, TIMING);
    const style = autoEditStyleSchema.parse({ id: "learned", name: "Lizard", ...draft.style });
    const built = buildAutoEditPlan(sourceOf(59.94, 1780), draft.anchors!, {
      ...DEFAULT_AUTO_EDIT_SECTIONS,
      replays: false,
      crash: false,
    }, style);

    expect(built.plan.segments.map((segment) => segment.id)).toEqual(["cold-open", "body-1", "push-in-1", "body-2", "body-3"]);
  });

  it("learns a plain trim without beats and records the cut pattern", () => {
    const draft = learnStyleFromSegments([plain(0, 120, 30, 150), plain(120, 300, 400, 580)], { sourceFps: 30, sourceFrames: 900, referenceFps: 30 });

    expect(draft.kinds).toEqual(["body", "body"]);
    expect(draft.style).toMatchObject({ coldOpen: false, beats: [], bodyBreak: "end", bodyResume: "end" });
    expect(draft.anchors).toBeNull();
    expect(draft.preferences).toEqual({ coldOpenSeconds: null, headTrimSeconds: 1, tailTrimSeconds: 10.667, jumpCutSeconds: [8.333] });
  });

  it("keeps the largest group of repeats and plays an unknown colour change without a look", () => {
    const draft = learnStyleFromSegments([
      plain(0, 60, 0, 60),
      plain(60, 70, 40, 50),
      plain(70, 150, 60, 140),
      { ...plain(150, 160, 100, 110), look: "unknown" },
      { ...plain(160, 170, 100, 110), zoom: { from: { scale: 2, x: 0.5, y: 0.5 }, to: { scale: 2, x: 0.5, y: 0.5 }, ease: "hold", rampFraction: 1 } },
      plain(170, 250, 140, 220),
    ], { sourceFps: 30, sourceFrames: 300, referenceFps: 30 });

    expect(draft.kinds).toEqual(["body", "beat", "body", "beat", "beat", "body"]);
    expect(draft.beatIds).toEqual([null, null, null, "replay-1", "replay-2", null]);
    expect(draft.style.beats.map((beat) => beat.look)).toEqual(["none", "none"]);
    expect(draft.warnings).toEqual([
      "The reference repeats footage in 2 places; the style keeps the largest group of 2.",
      "A repeat changes the colour in a way no built-in look matches; the style plays it without a look.",
    ]);
  });

  it("refuses a reference that matched nothing", () => {
    expect(() => learnStyleFromSegments([], TIMING)).toThrow("No part of the reference matched its source.");
  });
});
