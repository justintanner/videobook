import type { LearnedSegment } from "./learn-segments.js";
import type { SegmentLook } from "./looks.js";
import {
  AUTO_EDIT_ANCHOR_NAMES,
  type AutoEditAnchorName,
  type AutoEditAnchors,
  type AutoEditBeat,
  type AutoEditBeatRole,
  type AutoEditStyle,
} from "./style.js";

export type LearnedSegmentKind = "cold_open" | "body" | "beat";

export interface LearnedStylePreferences {
  coldOpenSeconds: number | null;
  headTrimSeconds: number;
  tailTrimSeconds: number;
  jumpCutSeconds: number[];
}

export type LearnedStyleBody = Omit<AutoEditStyle, "id" | "name">;

export interface LearnedStyleDraft {
  style: LearnedStyleBody;
  kinds: LearnedSegmentKind[];
  beatIds: Array<string | null>;
  anchors: AutoEditAnchors | null;
  preferences: LearnedStylePreferences;
  warnings: string[];
}

export interface LearnTiming {
  sourceFps: number;
  sourceFrames: number;
  referenceFps: number;
}

type MomentFrames = Record<AutoEditAnchorName, number>;

const MAX_BEATS = 12;
const MAX_CUTS = 3;
const MIN_CUT_SECONDS = 0.3;
const CHAIN_TOLERANCE_SECONDS = 0.05;
const INTERIOR_SECONDS = 0.1;
const DEFAULT_PEAK_SHARE = 0.4;
const SAME_FOCUS = 0.05;
const FOCUS_SCALE = 1.05;
const DEFAULT_FOCUS = { x: 0.5, y: 0.45 };
const LEARNED_CUE_VOLUME = 70;
const FLOW_MAX_SOURCE_SECONDS = 2;
const ROLE_SLUGS: Record<AutoEditBeatRole, string> = { replay: "replay", push_in: "push-in", crash: "crash" };

function outputLength(segment: LearnedSegment): number {
  return segment.outputEnd - segment.outputStart;
}

function bodyChain(segments: readonly LearnedSegment[], tolerance: number): number[] {
  const best: number[] = [];
  const previous: number[] = [];
  segments.forEach((segment, index) => {
    best[index] = outputLength(segment);
    previous[index] = -1;
    for (let before = 0; before < index; before += 1) {
      if (segment.sourceStart < segments[before]!.sourceEnd - tolerance) continue;
      const total = best[before]! + outputLength(segment);
      if (total > best[index]!) {
        best[index] = total;
        previous[index] = before;
      }
    }
  });
  let last = 0;
  best.forEach((total, index) => {
    if (total > best[last]!) last = index;
  });
  const chain: number[] = [];
  for (let index = last; index >= 0; index = previous[index]!) chain.unshift(index);
  return chain;
}

function beatGroups(segments: readonly LearnedSegment[], chain: readonly number[]): number[][] {
  const inChain = new Set(chain);
  const groups: number[][] = [];
  let current: number[] = [];
  for (let index = chain[0]! + 1; index < segments.length; index += 1) {
    if (inChain.has(index)) {
      if (current.length > 0) groups.push(current);
      current = [];
    } else {
      current.push(index);
    }
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function momentOf(beats: readonly LearnedSegment[], fps: number): MomentFrames {
  const points = beats.flatMap((segment) => [segment.sourceStart, segment.sourceEnd]);
  const start = Math.min(...points);
  const end = Math.max(...points);
  const margin = Math.max(1, Math.round(INTERIOR_SECONDS * fps));
  const interior = points.filter((point) => point > start + margin && point < end - margin);
  const peak = interior.length > 0
    ? Math.round(median(interior))
    : Math.round(start + (end - start) * DEFAULT_PEAK_SHARE);
  return { start, peak, end };
}

function nearestAnchor(moment: MomentFrames, frame: number): AutoEditAnchorName {
  let best: AutoEditAnchorName = "start";
  for (const name of AUTO_EDIT_ANCHOR_NAMES) {
    if (Math.abs(moment[name] - frame) < Math.abs(moment[best] - frame)) best = name;
  }
  return best;
}

function beatSpan(moment: MomentFrames, segment: LearnedSegment): { from: AutoEditAnchorName; to: AutoEditAnchorName } {
  let best = { from: "start" as AutoEditAnchorName, to: "end" as AutoEditAnchorName };
  let bestError = Number.POSITIVE_INFINITY;
  AUTO_EDIT_ANCHOR_NAMES.forEach((from, fromIndex) => {
    AUTO_EDIT_ANCHOR_NAMES.slice(fromIndex + 1).forEach((to) => {
      const error = Math.abs(moment[from] - segment.sourceStart) + Math.abs(moment[to] - segment.sourceEnd);
      if (error < bestError) {
        bestError = error;
        best = { from, to };
      }
    });
  });
  return best;
}

function beatLook(segment: LearnedSegment, warnings: string[]): SegmentLook {
  if (segment.look !== "unknown") return segment.look;
  warnings.push("A repeat changes the colour in a way no built-in look matches; the style plays it without a look.");
  return "none";
}

function beatRole(segment: LearnedSegment, look: SegmentLook): AutoEditBeatRole {
  if (look !== "none" || segment.speed < 1) return "crash";
  if (segment.zoom && segment.zoom.from.scale !== segment.zoom.to.scale) return "push_in";
  return "replay";
}

function beatZoom(segment: LearnedSegment, span: { from: AutoEditAnchorName; to: AutoEditAnchorName }): AutoEditBeat["zoom"] {
  const zoom = segment.zoom;
  if (!zoom) return null;
  const fixed = zoom.ease === "hold"
    || (Math.abs(zoom.from.x - zoom.to.x) <= SAME_FOCUS && Math.abs(zoom.from.y - zoom.to.y) <= SAME_FOCUS);
  return {
    from: { scale: zoom.from.scale, focus: span.from },
    to: { scale: zoom.to.scale, focus: fixed ? span.from : span.to },
    ease: zoom.ease,
    rampFraction: zoom.rampFraction ?? 1,
  };
}

function learnedFocus(beatsSource: readonly LearnedSegment[], beats: readonly AutoEditBeat[]): AutoEditAnchors["focus"] {
  const points: Record<AutoEditAnchorName, Array<{ x: number; y: number }>> = { start: [], peak: [], end: [] };
  beatsSource.forEach((segment, index) => {
    const measured = segment.zoom;
    const zoom = beats[index]?.zoom;
    if (!measured || !zoom) return;
    if (measured.from.scale >= FOCUS_SCALE) points[zoom.from.focus].push(measured.from);
    if (measured.to.scale >= FOCUS_SCALE) points[zoom.to.focus].push(measured.to);
  });
  const average = (list: Array<{ x: number; y: number }>) => list.length === 0
    ? { ...DEFAULT_FOCUS }
    : {
      x: Math.round(list.reduce((total, point) => total + point.x, 0) / list.length * 1000) / 1000,
      y: Math.round(list.reduce((total, point) => total + point.y, 0) / list.length * 1000) / 1000,
    };
  return { start: average(points.start), peak: average(points.peak), end: average(points.end) };
}

function chainGaps(segments: readonly LearnedSegment[], chain: readonly number[], minimum: number): Array<{ start: number; end: number }> {
  const gaps: Array<{ start: number; end: number }> = [];
  for (let index = 1; index < chain.length; index += 1) {
    const before = segments[chain[index - 1]!]!;
    const after = segments[chain[index]!]!;
    if (after.sourceStart - before.sourceEnd >= minimum) gaps.push({ start: before.sourceEnd, end: after.sourceStart });
  }
  return gaps;
}

function seconds(frames: number, fps: number): number {
  return Math.round(frames / fps * 1000) / 1000;
}

function largestGroup(groups: readonly number[][]): number[] {
  let best: number[] = [];
  for (const group of groups) {
    if (group.length > best.length) best = group;
  }
  return best;
}

export function learnStyleFromSegments(segments: readonly LearnedSegment[], timing: LearnTiming): LearnedStyleDraft {
  if (segments.length === 0) throw new Error("No part of the reference matched its source.");
  const fps = timing.sourceFps;
  const warnings: string[] = [];
  const chain = bodyChain(segments, Math.max(2, Math.round(CHAIN_TOLERANCE_SECONDS * fps)));
  const inChain = new Set(chain);
  const kinds: LearnedSegmentKind[] = segments.map((_, index) => {
    if (inChain.has(index)) return "body";
    return index < chain[0]! ? "cold_open" : "beat";
  });
  const coldOpen = segments.filter((_, index) => kinds[index] === "cold_open");
  const groups = beatGroups(segments, chain);
  const group = largestGroup(groups);
  if (groups.length > 1) {
    warnings.push(`The reference repeats footage in ${groups.length} places; the style keeps the largest group of ${group.length}.`);
  }
  let kept = group;
  if (kept.length > MAX_BEATS) {
    warnings.push(`The style keeps the first ${MAX_BEATS} of ${kept.length} repeats.`);
    kept = kept.slice(0, MAX_BEATS);
  }
  if (chain.some((index) => segments[index]!.speed !== 1 || segments[index]!.zoom || segments[index]!.look !== "none")) {
    warnings.push("Part of the reference's main pass is retimed, zoomed or recoloured; the style plays the main pass plainly.");
  }
  const beatsSource = kept.map((index) => segments[index]!);
  const moment = beatsSource.length > 0 ? momentOf(beatsSource, fps) : null;
  const beatIds: Array<string | null> = segments.map(() => null);
  const counters: Record<AutoEditBeatRole, number> = { replay: 0, push_in: 0, crash: 0 };
  const spans = moment ? beatsSource.map((segment) => beatSpan(moment, segment)) : [];
  const beats: AutoEditBeat[] = beatsSource.map((segment, index) => {
    const span = spans[index]!;
    const look = beatLook(segment, warnings);
    const role = beatRole(segment, look);
    counters[role] += 1;
    const id = `${ROLE_SLUGS[role]}-${counters[role]}`;
    beatIds[kept[index]!] = id;
    return {
      id,
      role,
      from: span.from,
      to: span.to,
      speed: segment.speed,
      motion: "auto",
      audio: segment.speed < 1 ? "pitch" : "source",
      zoom: beatZoom(segment, span),
      look,
    };
  });
  const groupStart = kept[0];
  const before = groupStart === undefined ? undefined : [...chain].reverse().find((index) => index < groupStart);
  const after = groupStart === undefined ? undefined : chain.find((index) => index > groupStart);
  const bodyBreak = moment && before !== undefined ? nearestAnchor(moment, segments[before]!.sourceEnd) : "end";
  const bodyResume = moment && after !== undefined ? nearestAnchor(moment, segments[after]!.sourceStart) : "end";
  const minimumCut = Math.max(1, Math.round(MIN_CUT_SECONDS * fps));
  const gaps = chainGaps(segments, chain, minimumCut);
  const first = segments[chain[0]!]!;
  const last = segments[chain.at(-1)!]!;
  const anchors: AutoEditAnchors | null = moment
    ? {
      hook: coldOpen.length > 0
        ? { start: seconds(coldOpen[0]!.sourceStart, fps), end: seconds(coldOpen[0]!.sourceEnd, fps) }
        : null,
      moment: { start: seconds(moment.start, fps), peak: seconds(moment.peak, fps), end: seconds(moment.end, fps) },
      focus: learnedFocus(beatsSource, beats),
      keep: { start: seconds(first.sourceStart, fps), end: seconds(last.sourceEnd, fps) },
      cuts: gaps
        .filter((gap) => gap.end <= moment.start || gap.start >= moment.end)
        .sort((left, right) => (right.end - right.start) - (left.end - left.start))
        .slice(0, MAX_CUTS)
        .sort((left, right) => left.start - right.start)
        .map((gap) => ({ start: seconds(gap.start, fps), end: seconds(gap.end, fps) })),
    }
    : null;
  return {
    style: {
      coldOpen: coldOpen.length > 0,
      bodyBreak,
      bodyResume,
      beats,
      cueVolume: LEARNED_CUE_VOLUME,
      cues: [],
      flowMaxSourceSeconds: FLOW_MAX_SOURCE_SECONDS,
    },
    kinds,
    beatIds,
    anchors,
    preferences: {
      coldOpenSeconds: coldOpen.length > 0
        ? seconds(coldOpen.reduce((total, segment) => total + outputLength(segment), 0), timing.referenceFps)
        : null,
      headTrimSeconds: seconds(first.sourceStart, fps),
      tailTrimSeconds: seconds(Math.max(0, timing.sourceFrames - last.sourceEnd), fps),
      jumpCutSeconds: gaps.map((gap) => seconds(gap.end - gap.start, fps)),
    },
    warnings,
  };
}
