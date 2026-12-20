import { roundTo, searchSorted } from "../song/dsp.js";
import type { BoardAnalysis, BoardDocument, BoardShot, BoardSize, TimedWord } from "./model.js";
import { DEFAULT_BOARD_FPS, DEFAULT_BOARD_SIZE, lineTexts, timedWords } from "./model.js";

export type PaceName = "quick" | "studio" | "director";

export type DraftSectionKind =
  | "intro"
  | "hook"
  | "verse"
  | "pre"
  | "chorus"
  | "post"
  | "bridge"
  | "break"
  | "drop"
  | "inst"
  | "outro"
  | "other";

type PaceKey = DraftSectionKind | "verse_late" | "chorus_mid" | "chorus_last";

type PaceTable = Record<PaceKey, number>;

type ChorusPosition = "first" | "mid" | "last";

export interface DraftOptions {
  songArtifactId: string;
  pace?: PaceName;
  fps?: number;
  size?: BoardSize;
}

export interface DraftSegment {
  name: string;
  kind: DraftSectionKind;
  ordinal: number;
  t0: number;
  t1: number;
}

interface CutPlan {
  cuts: number[];
  segments: DraftSegment[];
}

const DIRECTOR_PACE: PaceTable = {
  intro: 1.33,
  hook: 1.33,
  verse: 1.62,
  pre: 1.62,
  verse_late: 2.63,
  chorus: 2.69,
  chorus_mid: 1.67,
  chorus_last: 2.38,
  bridge: 2.25,
  drop: 1.58,
  outro: 4.4,
  break: 2.25,
  post: 2.0,
  inst: 2.0,
  other: 1.85,
};

const PACES: Record<PaceName, PaceTable> = {
  quick: {
    ...DIRECTOR_PACE,
    intro: 4, hook: 4, verse: 5, verse_late: 5, pre: 5, chorus: 6, chorus_mid: 6, chorus_last: 6,
    post: 5, bridge: 5, break: 5, drop: 4, inst: 5, outro: 7, other: 5,
  },
  studio: {
    ...DIRECTOR_PACE,
    intro: 2.5, hook: 2.5, verse: 2.5, verse_late: 3, pre: 2.5, chorus: 3.5, chorus_mid: 3.5, chorus_last: 3.5,
    post: 3, bridge: 3, break: 3, drop: 2.5, inst: 3, outro: 5, other: 3,
  },
  director: DIRECTOR_PACE,
};

const DEFAULT_PACE: PaceName = "studio";
const MIN_SHOT = 0.6;
const DOWNBEAT_BONUS = 0.35;
const LINE_BONUS = 0.3;
const WORD_NUDGE = 0.028;
const LINE_BEAT_SLACK = 0.03;

const TYPE_MODE: Record<DraftSectionKind, string> = {
  chorus: "subtitle",
  hook: "subtitle",
  drop: "subtitle",
  outro: "subtitle",
  intro: "subtitle",
  verse: "coverline",
  pre: "coverline",
  bridge: "coverline",
  break: "coverline",
  post: "coverline",
  inst: "subtitle",
  other: "subtitle",
};

const KIND_KEYS: ReadonlyArray<readonly [DraftSectionKind, readonly string[]]> = [
  ["chorus", ["chorus", "refrain"]],
  ["hook", ["hook"]],
  ["intro", ["intro"]],
  ["outro", ["outro", "ring", "end", "coda"]],
  ["verse", ["verse", "rap"]],
  ["bridge", ["bridge"]],
  ["drop", ["drop"]],
  ["break", ["break"]],
  ["inst", ["inst", "solo", "interlude"]],
  ["pre", ["pre"]],
  ["post", ["post"]],
];

export function sectionKind(name: string): DraftSectionKind {
  const n = name.toLowerCase();
  const chorusLike = n.includes("chorus") || n.includes("hook");
  if (n.includes("pre") && chorusLike) return "pre";
  if (n.includes("post") && chorusLike) return "post";
  return KIND_KEYS.find(([, keys]) => keys.some((key) => n.includes(key)))?.[0] ?? "other";
}

function segmentsWithKind(sections: BoardAnalysis["beats"]["sections"]): DraftSegment[] {
  const seen = new Map<DraftSectionKind, number>();
  return sections.map((section) => {
    const kind = sectionKind(section.name);
    seen.set(kind, (seen.get(kind) ?? 0) + 1);
    const digits = /(\d+)/.exec(section.name);
    return { name: section.name, kind, ordinal: digits ? Number(digits[1]) : seen.get(kind)!, t0: section.t0, t1: section.t1 };
  });
}

function nearestBeat(beats: readonly number[], t: number): number {
  const i = searchSorted(beats, t, "left");
  const candidates = [i - 1, i].filter((j) => j >= 0 && j < beats.length).map((j) => beats[j]!);
  return candidates.reduce((best, c) => (Math.abs(c - t) < Math.abs(best - t) ? c : best));
}

function beatPeriod(beats: readonly number[], t: number): number {
  const i = Math.min(Math.max(searchSorted(beats, t, "right"), 1), beats.length - 1);
  return Math.max(1e-3, beats[i]! - beats[i - 1]!);
}

function paceFor(segment: DraftSegment, opening: boolean, pace: PaceTable, position: ChorusPosition | undefined): number {
  const { kind } = segment;
  if (opening && (kind === "intro" || kind === "hook" || kind === "other" || kind === "verse")) {
    return kind === "verse" ? pace.verse : pace.intro;
  }
  if (kind === "chorus" || kind === "hook") {
    if (position === "mid") return pace.chorus_mid;
    if (position === "last") return pace.chorus_last;
    return pace.chorus;
  }
  if ((kind === "verse" || kind === "pre") && segment.ordinal > 1) return pace.verse_late;
  return pace[kind];
}

function snappedSegments(analysis: BoardAnalysis): DraftSegment[] {
  const { beats, duration } = analysis.beats;
  const sections = segmentsWithKind(analysis.beats.sections);
  const first = sections[0] ?? { name: "song", kind: "other" as const, ordinal: 1, t0: 0, t1: duration };
  const segments: DraftSegment[] = [{ ...first, t0: 0 }];
  for (const section of sections.slice(1)) {
    const b = nearestBeat(beats, section.t0);
    if (b - segments.at(-1)!.t0 >= MIN_SHOT && duration - b >= MIN_SHOT) {
      segments.at(-1)!.t1 = b;
      segments.push({ ...section, t0: b });
    }
  }
  segments.at(-1)!.t1 = duration;
  return segments;
}

function chorusPositions(segments: readonly DraftSegment[]): Map<number, ChorusPosition> {
  const choruses = segments.flatMap((s, i) => (i > 0 && (s.kind === "chorus" || s.kind === "hook") ? [i] : []));
  return new Map(choruses.map((i, n) => [i, n === 0 ? "first" : n === choruses.length - 1 ? "last" : "mid"]));
}

function firstWordTimes(words: readonly TimedWord[]): Map<number, number> {
  const first = new Map<number, number>();
  for (const word of words) if (!first.has(word.line)) first.set(word.line, word.t0);
  return first;
}

function beatAtOrBefore(beats: readonly number[], t: number): number | null {
  const i = searchSorted(beats, t + LINE_BEAT_SLACK, "right") - 1;
  return i >= 0 ? beats[i]! : null;
}

function paceCuts(analysis: BoardAnalysis, segments: readonly DraftSegment[], pace: PaceTable, lineBeats: ReadonlySet<number>): number[] {
  const { beats } = analysis.beats;
  const downbeats = new Set(analysis.beats.downbeats.map((d) => roundTo(d, 4)));
  const positions = chorusPositions(segments);
  const cuts: number[] = [];
  segments.forEach((segment, si) => {
    const { t0: a, t1: b } = segment;
    if (si > 0) cuts.push(a);
    const target = paceFor(segment, si === 0, pace, positions.get(si));
    const n = Math.max(1, roundHalfEven((b - a) / target));
    const inner = beats.filter((c) => a + MIN_SHOT <= c && c <= b - MIN_SHOT);
    let last = a;
    for (let k = 1; k < n; k++) {
      const ideal = a + (k * (b - a)) / n;
      const ok = inner.filter((c) => c >= last + MIN_SHOT && c <= b - MIN_SHOT);
      if (ok.length === 0) break;
      const cost = (c: number): number => {
        const period = beatPeriod(beats, c);
        const key = roundTo(c, 4);
        return Math.abs(c - ideal) - DOWNBEAT_BONUS * period * Number(downbeats.has(key)) - LINE_BONUS * period * Number(lineBeats.has(key));
      };
      const best = ok.reduce((pick, c) => (cost(c) < cost(pick) ? c : pick));
      cuts.push(best);
      last = best;
    }
  });
  return sortedUnique(cuts);
}

function splitLines(cuts: number[], analysis: BoardAnalysis, segments: readonly DraftSegment[], firstWords: ReadonlyMap<number, number>): number[] {
  const { beats, duration } = analysis.beats;
  const fixed = new Set(segments.map((s) => roundTo(s.t0, 6)));
  const ordered = [...firstWords.entries()].sort((x, y) => x[1] - y[1]);
  let current = cuts;
  for (const [line, t] of ordered) {
    const bounds = [0, ...current, duration];
    const j = Math.max(0, searchSorted(bounds, t, "right") - 1);
    const s0 = bounds[j]!;
    const s1 = bounds[Math.min(j + 1, bounds.length - 1)]!;
    const earlier = [...firstWords.entries()].filter(([other, u]) => other !== line && s0 <= u && u < t).map(([, u]) => u);
    if (earlier.length === 0) continue;
    const c = beatAtOrBefore(beats, t);
    if (c === null || !(c - s0 >= MIN_SHOT && Math.max(...earlier) < c)) continue;
    if (s1 - c >= MIN_SHOT) current = sortedUnique([...current, c]);
    else if (s1 < duration && !fixed.has(roundTo(s1, 6))) current = sortedUnique([...current.filter((x) => x !== s1), c]);
  }
  return current;
}

function nudgeOntoWords(cuts: readonly number[], words: readonly TimedWord[]): number[] {
  return sortedUnique(cuts.map((cut) => {
    const word = words.find((w) => w.t0 < cut && cut < w.t1 && cut - w.t0 <= WORD_NUDGE);
    return roundTo(word ? roundTo(word.t0, 4) : cut, 4);
  }));
}

function planCuts(analysis: BoardAnalysis, words: readonly TimedWord[], pace: PaceTable): CutPlan {
  const segments = snappedSegments(analysis);
  const firstWords = firstWordTimes(words);
  const lineBeats = new Set([...firstWords.values()].flatMap((t) => {
    const beat = beatAtOrBefore(analysis.beats.beats, t);
    return beat === null ? [] : [roundTo(beat, 4)];
  }));
  const paced = paceCuts(analysis, segments, pace, lineBeats);
  const split = splitLines(paced, analysis, segments, firstWords);
  return { cuts: nudgeOntoWords(split, words), segments };
}

function segmentIndexAt(segments: readonly DraftSegment[], t: number): number {
  const starts = segments.map((s) => s.t0);
  return Math.max(0, Math.min(segments.length - 1, searchSorted(starts, t + 1e-6, "right") - 1));
}

function lineKinds(words: readonly TimedWord[], segments: readonly DraftSegment[]): Map<number, DraftSectionKind> {
  const kinds = new Map<number, DraftSectionKind>();
  for (const word of words) {
    if (!kinds.has(word.line)) kinds.set(word.line, segments[segmentIndexAt(segments, word.t0)]!.kind);
  }
  return kinds;
}

function draftShots(analysis: BoardAnalysis, words: readonly TimedWord[], plan: CutPlan): BoardShot[] {
  const bounds = [0, ...plan.cuts, analysis.beats.duration];
  const kinds = lineKinds(words, plan.segments);
  const texts = lineTexts(analysis);
  return bounds.slice(0, -1).map((start, i) => {
    const t0 = roundTo(start, 4);
    const t1 = roundTo(bounds[i + 1]!, 4);
    const lines = [...new Set(words.filter((w) => t0 <= w.t0 && w.t0 < t1).map((w) => w.line))].sort((x, y) => x - y);
    return {
      id: `s${String(i + 1).padStart(3, "0")}`,
      t0,
      t1,
      section: plan.segments[segmentIndexAt(plan.segments, start)]!.name,
      lines,
      type: lines.map((line) => ({ line, mode: TYPE_MODE[kinds.get(line) ?? "other"], text: texts.get(line) ?? "" })),
      devices: [],
      transition_in: "cut",
    };
  });
}

export function draftBoard(analysis: BoardAnalysis, options: DraftOptions): BoardDocument {
  const words = timedWords(analysis).sort((x, y) => x.t0 - y.t0);
  const plan = planCuts(analysis, words, PACES[options.pace ?? DEFAULT_PACE]);
  return {
    version: 1,
    songArtifactId: options.songArtifactId,
    fps: options.fps ?? DEFAULT_BOARD_FPS,
    size: options.size ?? DEFAULT_BOARD_SIZE,
    look: {},
    shots: draftShots(analysis, words, plan),
  };
}

function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

function sortedUnique(values: readonly number[]): number[] {
  return [...new Set(values)].sort((x, y) => x - y);
}
