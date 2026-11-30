import type { FrameLook, FrameMatch } from "./learn-match.js";
import type { SegmentZoom } from "./plan.js";

export interface LearnedSegment {
  outputStart: number;
  outputEnd: number;
  sourceStart: number;
  sourceEnd: number;
  speed: number;
  zoom: SegmentZoom | null;
  look: FrameLook;
  score: number;
}

export interface LearnedGap {
  outputStart: number;
  outputEnd: number;
}

export interface SegmentationResult {
  segments: LearnedSegment[];
  unmatched: LearnedGap[];
}

interface Timing {
  referenceFps: number;
  sourceFps: number;
  sourceFrames: number;
}

const MIN_MATCH_SCORE = 0.7;
const MIN_SEGMENT_FRAMES = 2;
const LOOK_WINDOW = 2;
const ZOOM_JUMP = 0.2;
const WINDOW_JUMP = 0.08;
const ZOOMED = 1.1;
const LINE_FIT_FRAMES = 3;
const BOUNDARY_SHIFT = 2;
const NICE_SPEEDS = [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4];
const NICE_SPEED_TOLERANCE = 0.04;
const MIN_SPEED = 0.25;
const MAX_SPEED = 4;
const NO_ZOOM_SCALE = 1.06;
const SNAP_TO_UNZOOMED = 0.05;
const HOLD_RMS = 0.03;
const RAMP_FRACTIONS = Array.from({ length: 17 }, (_, index) => 0.2 + index * 0.05);
const SAME_FOCUS = 0.04;

function lineFit(points: ReadonlyArray<{ x: number; y: number }>): { intercept: number; slope: number } {
  const count = points.length;
  if (count === 1) return { intercept: points[0]!.y, slope: 0 };
  let sumX = 0;
  let sumY = 0;
  for (const point of points) {
    sumX += point.x;
    sumY += point.y;
  }
  const meanX = sumX / count;
  const meanY = sumY / count;
  let covariance = 0;
  let variance = 0;
  for (const point of points) {
    covariance += (point.x - meanX) * (point.y - meanY);
    variance += (point.x - meanX) ** 2;
  }
  const slope = variance > 0 ? covariance / variance : 0;
  return { intercept: meanY - slope * meanX, slope };
}

function lineError(frames: readonly FrameMatch[]): number {
  if (frames.length < 2) return 0;
  const first = frames[0]!.frame;
  const fit = lineFit(frames.map((entry) => ({ x: entry.frame - first, y: entry.sourceFrame })));
  return frames.reduce((total, entry) => total + (entry.sourceFrame - fit.intercept - fit.slope * (entry.frame - first)) ** 2, 0);
}

function smoothedLooks(frames: readonly FrameMatch[], matched: readonly boolean[]): FrameLook[] {
  return frames.map((_, index) => {
    const counts = new Map<FrameLook, number>();
    for (let near = index - LOOK_WINDOW; near <= index + LOOK_WINDOW; near += 1) {
      if (near < 0 || near >= frames.length || !matched[near]) continue;
      const look = frames[near]!.look;
      counts.set(look, (counts.get(look) ?? 0) + 1);
    }
    let best: FrameLook = frames[index]!.look;
    let bestCount = 0;
    for (const [look, count] of counts) {
      if (count > bestCount) {
        best = look;
        bestCount = count;
      }
    }
    return best;
  });
}

function windowJump(left: FrameMatch, right: FrameMatch): boolean {
  if (Math.abs(left.window.scale - right.window.scale) > ZOOM_JUMP) return true;
  if (Math.max(left.window.scale, right.window.scale) < ZOOMED) return false;
  if (Math.min(left.window.scale, right.window.scale) < ZOOMED) return false;
  return Math.abs(left.window.left - right.window.left) > WINDOW_JUMP
    || Math.abs(left.window.top - right.window.top) > WINDOW_JUMP;
}

function continuesRun(run: readonly FrameMatch[], next: FrameMatch, timing: Timing): boolean {
  const last = run.at(-1)!;
  const step = timing.sourceFps / timing.referenceFps;
  const tolerance = 1.25 + 0.25 * step;
  if (run.length >= LINE_FIT_FRAMES) {
    const first = run[0]!.frame;
    const fit = lineFit(run.map((entry) => ({ x: entry.frame - first, y: entry.sourceFrame })));
    const predicted = fit.intercept + fit.slope * (next.frame - first);
    return Math.abs(next.sourceFrame - predicted) <= tolerance;
  }
  const delta = next.sourceFrame - last.sourceFrame;
  return delta >= -0.75 && delta <= MAX_SPEED * step + 0.75;
}

function splitRuns(frames: readonly FrameMatch[], timing: Timing): { runs: FrameMatch[][]; unmatched: LearnedGap[] } {
  const matched = frames.map((entry) => entry.score >= MIN_MATCH_SCORE);
  const looks = smoothedLooks(frames, matched);
  const runs: FrameMatch[][] = [];
  const unmatched: LearnedGap[] = [];
  let run: FrameMatch[] = [];
  let runLook: FrameLook | null = null;
  const close = () => {
    if (run.length > 0) runs.push(run);
    run = [];
    runLook = null;
  };
  frames.forEach((entry, index) => {
    if (!matched[index]) {
      close();
      const gap = unmatched.at(-1);
      if (gap && gap.outputEnd === index) gap.outputEnd = index + 1;
      else unmatched.push({ outputStart: index, outputEnd: index + 1 });
      return;
    }
    const look = looks[index]!;
    if (run.length > 0) {
      const last = run.at(-1)!;
      if (look !== runLook || windowJump(last, entry) || !continuesRun(run, entry, timing)) close();
    }
    if (run.length === 0) runLook = look;
    run.push(entry);
  });
  close();
  return { runs, unmatched };
}

function refineBoundaries(runs: FrameMatch[][]): FrameMatch[][] {
  const out = runs.map((run) => [...run]);
  for (let index = 1; index < out.length; index += 1) {
    const left = out[index - 1]!;
    const right = out[index]!;
    if (left.at(-1)!.frame + 1 !== right[0]!.frame) continue;
    if (left.length < LINE_FIT_FRAMES + BOUNDARY_SHIFT || right.length < LINE_FIT_FRAMES + BOUNDARY_SHIFT) continue;
    const joined = [...left, ...right];
    let bestSplit = left.length;
    let bestError = lineError(left) + lineError(right);
    for (let shift = -BOUNDARY_SHIFT; shift <= BOUNDARY_SHIFT; shift += 1) {
      if (shift === 0) continue;
      const split = left.length + shift;
      const error = lineError(joined.slice(0, split)) + lineError(joined.slice(split));
      if (error < bestError - 1e-9) {
        bestError = error;
        bestSplit = split;
      }
    }
    out[index - 1] = joined.slice(0, bestSplit);
    out[index] = joined.slice(bestSplit);
  }
  return out;
}

function niceSpeed(speed: number): number {
  for (const candidate of NICE_SPEEDS) {
    if (Math.abs(speed - candidate) / candidate <= NICE_SPEED_TOLERANCE) return candidate;
  }
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.round(speed * 100) / 100));
}

function easeWeight(ease: "linear" | "smooth", progress: number): number {
  return ease === "smooth" ? progress * progress * (3 - 2 * progress) : progress;
}

function solveTwo(rows: ReadonlyArray<{ a: number; b: number; y: number }>): { first: number; second: number } | null {
  let aa = 0;
  let ab = 0;
  let bb = 0;
  let ay = 0;
  let by = 0;
  for (const row of rows) {
    aa += row.a * row.a;
    ab += row.a * row.b;
    bb += row.b * row.b;
    ay += row.a * row.y;
    by += row.b * row.y;
  }
  const determinant = aa * bb - ab * ab;
  if (Math.abs(determinant) <= 1e-9 * Math.max(1, aa * bb)) return null;
  return { first: (ay * bb - by * ab) / determinant, second: (aa * by - ab * ay) / determinant };
}

interface ScaleModel {
  ease: SegmentZoom["ease"];
  rampFraction: number;
  from: number;
  to: number;
  weights: number[];
}

function fitScale(scales: readonly number[]): ScaleModel {
  const count = scales.length;
  const mean = scales.reduce((total, value) => total + value, 0) / count;
  const holdError = scales.reduce((total, value) => total + (value - mean) ** 2, 0);
  const hold: ScaleModel = { ease: "hold", rampFraction: 1, from: mean, to: mean, weights: scales.map(() => 1) };
  if (count < 3 || Math.sqrt(holdError / count) <= HOLD_RMS) return hold;
  let best = hold;
  let bestError = holdError;
  for (const ease of ["linear", "smooth"] as const) {
    for (const rampFraction of RAMP_FRACTIONS) {
      const span = (count - 1) * rampFraction;
      const weights = scales.map((_, index) => easeWeight(ease, Math.min(1, Math.max(0, index / span))));
      const solved = solveTwo(scales.map((value, index) => ({ a: 1 - weights[index]!, b: weights[index]!, y: value })));
      if (!solved) continue;
      const error = scales.reduce((total, value, index) => {
        const modelled = solved.first + (solved.second - solved.first) * weights[index]!;
        return total + (value - modelled) ** 2;
      }, 0);
      if (error < bestError * 0.98) {
        bestError = error;
        best = { ease, rampFraction, from: solved.first, to: solved.second, weights };
      }
    }
  }
  return best;
}

function snapScale(scale: number): number {
  const clamped = Math.min(3, Math.max(1, scale));
  if (clamped - 1 < SNAP_TO_UNZOOMED) return 1;
  return Math.round(clamped * 100) / 100;
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));
}

function fitFocus(
  frames: readonly FrameMatch[],
  model: ScaleModel,
  axis: "left" | "top",
): { from: number; to: number } {
  const rows = frames.map((entry, index) => {
    const modelled = model.from + (model.to - model.from) * model.weights[index]!;
    const coverage = 1 - 1 / Math.max(1, modelled);
    const weight = model.weights[index]!;
    return { a: coverage * (1 - weight), b: coverage * weight, y: entry.window[axis] };
  });
  const solved = model.ease === "hold" ? null : solveTwo(rows);
  if (solved) return { from: clampUnit(solved.first), to: clampUnit(solved.second) };
  let numerator = 0;
  let denominator = 0;
  for (const row of rows) {
    const coverage = row.a + row.b;
    numerator += coverage * row.y;
    denominator += coverage * coverage;
  }
  const value = denominator > 0 ? clampUnit(numerator / denominator) : 0.5;
  return { from: value, to: value };
}

function fitZoom(frames: readonly FrameMatch[]): SegmentZoom | null {
  const scales = frames.map((entry) => entry.window.scale);
  if (Math.max(...scales) < NO_ZOOM_SCALE) return null;
  const model = fitScale(scales);
  const x = fitFocus(frames, model, "left");
  const y = fitFocus(frames, model, "top");
  const fromScale = snapScale(model.from);
  const toScale = snapScale(model.to);
  if (fromScale === 1 && toScale === 1) return null;
  const sameFocus = Math.abs(x.from - x.to) <= SAME_FOCUS && Math.abs(y.from - y.to) <= SAME_FOCUS;
  const ease = model.ease !== "hold" && fromScale === toScale && sameFocus ? "hold" : model.ease;
  if (ease === "hold") {
    return {
      from: { scale: toScale, x: x.to, y: y.to },
      to: { scale: toScale, x: x.to, y: y.to },
      ease,
      rampFraction: 1,
    };
  }
  return {
    from: { scale: fromScale, x: x.from, y: y.from },
    to: { scale: toScale, x: x.to, y: y.to },
    ease,
    rampFraction: Math.round(model.rampFraction * 100) / 100,
  };
}

function segmentLook(frames: readonly FrameMatch[]): FrameLook {
  const counts = new Map<FrameLook, number>();
  for (const entry of frames) counts.set(entry.look, (counts.get(entry.look) ?? 0) + 1);
  let best: FrameLook = "none";
  let bestCount = 0;
  for (const [look, count] of counts) {
    if (count > bestCount) {
      best = look;
      bestCount = count;
    }
  }
  return best;
}

function fitSegment(frames: readonly FrameMatch[], timing: Timing): LearnedSegment {
  const first = frames[0]!.frame;
  const step = timing.sourceFps / timing.referenceFps;
  const fit = lineFit(frames.map((entry) => ({ x: entry.frame - first, y: entry.sourceFrame })));
  const speed = frames.length < LINE_FIT_FRAMES ? 1 : niceSpeed(fit.slope / step);
  const slope = speed * step;
  const offset = frames.reduce((total, entry) => total + entry.sourceFrame - slope * (entry.frame - first), 0) / frames.length;
  const sourceStart = Math.min(timing.sourceFrames - 1, Math.max(0, Math.round(offset)));
  const sourceEnd = Math.min(timing.sourceFrames, Math.max(sourceStart + 1, sourceStart + Math.round(frames.length * slope)));
  return {
    outputStart: first,
    outputEnd: frames.at(-1)!.frame + 1,
    sourceStart,
    sourceEnd,
    speed,
    zoom: fitZoom(frames),
    look: segmentLook(frames),
    score: frames.reduce((total, entry) => total + entry.score, 0) / frames.length,
  };
}

export function segmentFrameMatches(frames: readonly FrameMatch[], timing: Timing): SegmentationResult {
  const split = splitRuns(frames, timing);
  const runs = refineBoundaries(split.runs);
  const unmatched = [...split.unmatched];
  const segments: LearnedSegment[] = [];
  for (const run of runs) {
    if (run.length < MIN_SEGMENT_FRAMES) {
      unmatched.push({ outputStart: run[0]!.frame, outputEnd: run.at(-1)!.frame + 1 });
      continue;
    }
    segments.push(fitSegment(run, timing));
  }
  unmatched.sort((left, right) => left.outputStart - right.outputStart);
  return { segments, unmatched };
}
