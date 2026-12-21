import type { SongSection } from "./beat-map.js";
import { median, roundTo, searchSorted } from "./dsp.js";
import type { LyricBlock, SectionKind, SongWord } from "./lyric-sheet.js";

const PICKUP_BEATS = 0.1;
const GAP_END_BARS = 2.0;
const GAP_INNER_BARS = 4.0;
const VOCAL_SHARE = 0.15;
const VOCAL_LEVEL = 0.06;
const NUMBERED: readonly string[] = ["verse", "chorus", "break", "prechorus", "postchorus", "hook", "bridge", "drop", "inst", "section"];
const KEEP_WHOLE: readonly string[] = ["intro", "outro", "break", "drop", "inst"];

export interface SectionOverride {
  name?: string;
  t0?: number;
  bar?: number;
  line?: number;
}

export interface SectionsInput {
  blocks: readonly LyricBlock[];
  words: readonly SongWord[];
  beats: readonly number[];
  downbeats: readonly number[];
  duration: number;
  mixEnvelope: Float64Array;
  vocalsEnvelope: Float64Array;
  override?: readonly SectionOverride[];
  pickupBeats?: number;
}

export type SectionsSource = "override" | "lyrics tags" | "lyrics tags + heuristic" | "heuristic";

export interface SectionsResult {
  sections: SongSection[];
  from: SectionsSource;
  notes: string[];
}

type SegmentSource = SongSection["source"];

interface Segment {
  t0: number;
  t1: number;
  source: SegmentSource;
  kind?: string | null;
  name?: string;
  tag?: string | null;
  lines?: number[];
  energy?: number;
  vocals?: number;
}

interface TimedWord {
  line: number;
  t0: number;
  t1: number;
}

interface PendingTag {
  tag: string;
  kind: SectionKind | null;
  used: boolean;
}

interface Anchor {
  t0: number;
  kind: SectionKind | null;
  tag: string | null;
  lines: number[];
  words: TimedWord[];
  emptyBefore: PendingTag[];
}

interface MeasuredSegment extends Segment {
  energy: number;
  vocals: number;
}

function diffs(values: readonly number[]): number[] {
  return values.slice(1).map((v, i) => v - values[i]!);
}

export function snapStart(t: number, downbeats: readonly number[], beats: readonly number[], pickupBeats: number = PICKUP_BEATS): number {
  if (downbeats.length === 0) return 0;
  const j = searchSorted(downbeats, t + 1e-6, "right");
  if (j < downbeats.length && pickupBeats > 0) {
    const k = searchSorted(beats, downbeats[j]!, "left");
    const period = k > 0 && k < beats.length ? beats[k]! - beats[k - 1]! : beats.length > 1 ? median(diffs(beats)) : 0.5;
    if (downbeats[j]! - t <= pickupBeats * period + 1e-6) return downbeats[j]!;
  }
  return j > 0 ? downbeats[j - 1]! : 0;
}

function firstDownAtOrAfter(t: number, downbeats: readonly number[]): number | null {
  const j = searchSorted(downbeats, t - 1e-6, "left");
  return j < downbeats.length ? downbeats[j]! : null;
}

function heuristicKind(vocals: number, energy: number, emaxSung: number, beforeSung: boolean, afterSung: boolean): string {
  if (vocals < VOCAL_SHARE) return beforeSung ? "intro" : afterSung ? "outro" : "break";
  return energy >= 0.8 * (emaxSung || 1.0) ? "chorus" : "verse";
}

function sungIndices(segs: readonly MeasuredSegment[]): number[] {
  return segs.flatMap((s, i) => (s.vocals >= VOCAL_SHARE ? [i] : []));
}

function sungEnergyMax(segs: readonly MeasuredSegment[], sung: readonly number[]): number {
  return sung.length > 0 ? Math.max(...sung.map((i) => segs[i]!.energy)) || 1.0 : 1.0;
}

function nameSections(segs: MeasuredSegment[]): MeasuredSegment[] {
  const sung = sungIndices(segs);
  const emax = sungEnergyMax(segs, sung);
  segs.forEach((s, i) => {
    s.kind = heuristicKind(s.vocals, s.energy, emax, sung.length === 0 || i < sung[0]!, sung.length > 0 && i > sung[sung.length - 1]!);
  });
  return numberNames(segs);
}

function numberNames<T extends Segment>(segs: readonly T[]): T[] {
  const count = new Map<string, number>();
  return segs.map((s) => {
    const kind = s.kind ?? "";
    const n = (count.get(kind) ?? 0) + 1;
    count.set(kind, n);
    const named: T = { ...s, name: NUMBERED.includes(kind) || n > 1 ? `${kind}${n}` : kind };
    delete named.kind;
    return named;
  });
}

function vocalShare(envelope: Float64Array, t0: number, t1: number): number {
  const i0 = Math.trunc(t0 * 24);
  const i1 = Math.max(i0 + 1, Math.trunc(t1 * 24));
  if (i0 >= envelope.length) return 0;
  const slice = envelope.subarray(i0, Math.min(envelope.length, i1));
  let loud = 0;
  for (const v of slice) if (v > VOCAL_LEVEL) loud += 1;
  return slice.length > 0 ? loud / slice.length : 0;
}

function meanOver(envelope: Float64Array, t0: number, t1: number): number {
  const i0 = Math.trunc(t0 * 24);
  const i1 = Math.max(i0 + 1, Math.trunc(t1 * 24));
  if (i0 >= envelope.length) return 0;
  const slice = envelope.subarray(i0, Math.min(envelope.length, i1));
  let sum = 0;
  for (const v of slice) sum += v;
  return slice.length > 0 ? sum / slice.length : 0;
}

function timedWordsByLine(words: readonly SongWord[]): Map<number, TimedWord[]> {
  const byLine = new Map<number, TimedWord[]>();
  for (const w of words) {
    if (w.t0 === null || w.t1 === null) continue;
    const list = byLine.get(w.line) ?? [];
    list.push({ line: w.line, t0: w.t0, t1: w.t1 });
    byLine.set(w.line, list);
  }
  return byLine;
}

function namedSpan(empty: PendingTag[]): Pick<Segment, "kind" | "tag" | "source"> {
  const last = empty[empty.length - 1];
  if (!last) return { kind: null, tag: null, source: "heuristic" };
  last.used = true;
  return { kind: last.kind, tag: last.tag, source: "lyrics-tag" };
}

function buildAnchors(blocks: readonly LyricBlock[], byLine: Map<number, TimedWord[]>, beats: readonly number[], downbeats: readonly number[], pickup: number, notes: string[]): { anchors: Anchor[]; trailing: PendingTag[] } {
  const anchors: Anchor[] = [];
  let pending: PendingTag[] = [];
  for (const b of blocks) {
    const ws = b.lines.flatMap((line) => byLine.get(line) ?? []);
    if (ws.length === 0) {
      if (b.tag && b.lines.length === 0) pending.push({ tag: b.tag, kind: b.kind, used: false });
      else if (b.tag) notes.push(`tag ${b.tag} has lyric lines but none of their words is aligned: it was skipped`);
      continue;
    }
    let start = snapStart(Math.min(...ws.map((w) => w.t0)), downbeats, beats, pickup);
    const previous = anchors[anchors.length - 1];
    if (previous && start <= previous.t0 + 1e-6) {
      const next = firstDownAtOrAfter(previous.t0 + 1e-3, downbeats);
      if (next === null || next > Math.max(...ws.map((w) => w.t1))) {
        if (b.tag) notes.push(`tag ${b.tag} starts in the same bar as the previous section: merged into it`);
        previous.words.push(...ws);
        previous.lines.push(...b.lines);
        continue;
      }
      start = next;
    }
    anchors.push({ t0: start, kind: b.kind, tag: b.tag, lines: [...b.lines], words: [...ws], emptyBefore: pending });
    pending = [];
  }
  return { anchors, trailing: pending };
}

interface AnchorContext {
  beats: readonly number[];
  downbeats: readonly number[];
  vocals: Float64Array;
  bar: number;
  pickup: number;
}

function innerCuts(a: Anchor, ws: readonly TimedWord[], end: number, ctx: AnchorContext): Array<[number, number]> {
  if (KEEP_WHOLE.includes(a.kind ?? "")) return [];
  const cuts: Array<[number, number]> = [];
  for (let k = 0; k + 1 < ws.length; k += 1) {
    const g0 = firstDownAtOrAfter(ws[k]!.t1 + 0.25, ctx.downbeats);
    if (g0 === null) continue;
    const g1 = snapStart(ws[k + 1]!.t0, ctx.downbeats, ctx.beats, ctx.pickup);
    if (g1 - g0 >= GAP_INNER_BARS * ctx.bar - 1e-6 && g1 < end - 1e-6 && vocalShare(ctx.vocals, g0, g1) < VOCAL_SHARE) cuts.push([g0, g1]);
  }
  return cuts;
}

function anchorPieces(a: Anchor, end: number, emptyNext: PendingTag[], ctx: AnchorContext): Segment[] {
  const source: SegmentSource = a.tag ? "lyrics-tag" : "heuristic";
  const ws = [...a.words].sort((x, y) => x.t0 - y.t0);
  const cuts = innerCuts(a, ws, end, ctx);
  const bounds = [a.t0, ...cuts.flat()];
  const pieces: Segment[] = [];
  for (let k = 0; k <= cuts.length; k += 1) {
    const t0 = bounds[2 * k]!;
    const t1 = k < cuts.length ? bounds[2 * k + 1]! : end;
    const lines = [...new Set(ws.filter((w) => (k === 0 || w.t0 >= t0 - 1.0) && (k === cuts.length || w.t0 < t1)).map((w) => w.line))].sort((x, y) => x - y);
    pieces.push({ t0, t1, kind: a.kind, tag: a.tag, lines, source });
    if (k < cuts.length) pieces.push({ t0: cuts[k]![0], t1: cuts[k]![1], lines: [], ...namedSpan([]) });
  }
  const tail = firstDownAtOrAfter(Math.max(...ws.map((w) => w.t1)) + 0.25, ctx.downbeats);
  const need = (emptyNext.length > 0 ? 1.0 : GAP_END_BARS) * ctx.bar - 1e-6;
  const last = pieces[pieces.length - 1]!;
  const keepWhole = KEEP_WHOLE.includes(a.kind ?? "");
  if (tail !== null && tail > last.t0 + 1e-6 && end - tail >= need && (!keepWhole || emptyNext.length > 0) && vocalShare(ctx.vocals, tail, end) < VOCAL_SHARE) {
    last.t1 = tail;
    pieces.push({ t0: tail, t1: end, lines: [], ...namedSpan(emptyNext) });
  }
  return pieces;
}

function tagSections(input: SectionsInput, pickup: number): { segs: Segment[]; notes: string[] } {
  const { beats, downbeats, duration } = input;
  const notes: string[] = [];
  const bar = downbeats.length > 1 ? median(diffs(downbeats)) : 2.0;
  const { anchors, trailing } = buildAnchors(input.blocks, timedWordsByLine(input.words), beats, downbeats, pickup, notes);
  if (anchors.length === 0) return { segs: [], notes };
  const ctx: AnchorContext = { beats, downbeats, vocals: input.vocalsEnvelope, bar, pickup };
  const segs: Segment[] = [];
  const first = anchors[0]!;
  if (first.t0 > 1e-6) {
    if (first.t0 < 1.9 * bar || first.kind === "intro") first.t0 = 0;
    else segs.push({ t0: 0, t1: first.t0, lines: [], ...namedSpan(first.emptyBefore) });
  }
  anchors.forEach((a, i) => {
    const next = anchors[i + 1];
    segs.push(...anchorPieces(a, next ? next.t0 : duration, next ? next.emptyBefore : trailing, ctx));
  });
  const unused = anchors.flatMap((a) => a.emptyBefore.filter((b) => !b.used).map((b) => b.tag));
  if (unused.length > 0) {
    notes.push(`tag(s) without lyric lines and no no-vocal stretch of a bar or more between their neighbours to name (ignored): ${unused.join(", ")}`);
  }
  const left = trailing.filter((b) => !b.used).map((b) => b.tag);
  if (left.length > 0) {
    notes.push(`${left.join(", ")} after the last lyric line names nothing (ignored): the stretch after the last word has vocals (an ad-lib or a held note) or is shorter than a bar; set the sections by hand if the song has an outro there`);
  }
  return { segs: segs.filter((s) => s.t1 - s.t0 > 1e-6), notes };
}

function nameHeuristic(segs: MeasuredSegment[]): void {
  const sung = sungIndices(segs);
  const emax = sungEnergyMax(segs, sung);
  const tagged = segs.flatMap((s, i) => (s.source !== "heuristic" ? [i] : []));
  segs.forEach((s, i) => {
    if (s.kind) return;
    const before = tagged.length === 0 || i < tagged[0]!;
    const after = tagged.length > 0 && i > tagged[tagged.length - 1]! && s.vocals < VOCAL_SHARE;
    s.kind = heuristicKind(s.vocals, s.energy, emax, before && (sung.length === 0 || i <= sung[0]!), after || (sung.length > 0 && i > sung[sung.length - 1]!));
  });
}

function snapNearest(t: number, downbeats: readonly number[]): number {
  const candidates = [0, ...downbeats];
  let best = candidates[0]!;
  for (const c of candidates) if (Math.abs(c - t) < Math.abs(best - t)) best = c;
  return best;
}

export type OverrideTiming = Pick<SectionsInput, "beats" | "downbeats" | "words">;

function overrideStart(entry: SectionOverride, input: OverrideTiming, pickup: number): number {
  const { downbeats, beats, words } = input;
  if (entry.t0 !== undefined) return downbeats.length > 0 ? snapNearest(entry.t0, downbeats) : entry.t0;
  if (entry.bar !== undefined) {
    const b = Math.trunc(entry.bar);
    if (b < 0 || b >= downbeats.length) throw new Error(`sections: bar ${b} is outside 0..${downbeats.length - 1} (bars count from 0: bar 0 is the first bar line)`);
    return downbeats[b]!;
  }
  if (entry.line !== undefined) {
    const n = Math.trunc(entry.line);
    const starts = words.filter((w) => w.t0 !== null && w.line === n).map((w) => w.t0!);
    if (starts.length === 0) throw new Error(`sections: lyric line ${n} (counted from 0) has no aligned word (align the lyrics first, or give seconds or a bar)`);
    return snapStart(Math.min(...starts), downbeats, beats, pickup);
  }
  throw new Error("sections: each entry needs a name and either t0 (seconds), bar or line");
}

export function parseOverride(override: readonly SectionOverride[], input: OverrideTiming, pickup: number = PICKUP_BEATS): Array<[number, string]> {
  const starts: Array<[number, string]> = [];
  for (const entry of override) starts.push([overrideStart(entry, input, pickup), entry.name || `section${starts.length + 1}`]);
  return starts.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
}

function overrideSegments(input: SectionsInput, pickup: number): Segment[] {
  const starts = parseOverride(input.override ?? [], input, pickup);
  if (starts.length > 0 && starts[0]![0] > 0.5) starts.unshift([0, starts.some(([, n]) => n === "intro") ? "intro0" : "intro"]);
  return starts.map(([t0, name], i) => ({ name, t0, t1: i + 1 < starts.length ? starts[i + 1]![0] : input.duration, source: "set" }));
}

function measure(segs: readonly Segment[], input: SectionsInput): MeasuredSegment[] {
  return segs.map((s) => ({ ...s, energy: meanOver(input.mixEnvelope, s.t0, s.t1), vocals: vocalShare(input.vocalsEnvelope, s.t0, s.t1) }));
}

function toSection(s: MeasuredSegment, emax: number, downbeats: readonly number[]): SongSection {
  const row: SongSection = {
    name: s.name ?? "",
    t0: roundTo(s.t0, 3),
    t1: roundTo(s.t1, 3),
    energy: roundTo(s.energy / emax, 3),
    vocals: roundTo(s.vocals, 3),
    bar0: searchSorted(downbeats, s.t0 + 1e-3, "right") - 1,
    bar1: searchSorted(downbeats, s.t1 - 1e-3, "right") - 1,
    source: s.source,
  };
  if (s.source === "heuristic") row.unconfirmed = true;
  if (s.tag) row.tag = s.tag;
  if (s.lines && s.lines.length > 0) row.lines = [Math.min(...s.lines), Math.max(...s.lines)];
  return row;
}

interface NamedSegments {
  segs: MeasuredSegment[];
  from: SectionsSource;
  notes: string[];
}

function overridden(input: SectionsInput, pickup: number): NamedSegments {
  try {
    return { segs: measure(overrideSegments(input, pickup), input), from: "override", notes: [] };
  } catch (error) {
    const tagged = namedSegments({ ...input, override: undefined }, pickup);
    const reason = error instanceof Error ? error.message : String(error);
    return { ...tagged, notes: [`the manual sections were not used (${reason}): set them again with set_sections`, ...tagged.notes] };
  }
}

function namedSegments(input: SectionsInput, pickup: number): NamedSegments {
  if (input.override && input.override.length > 0) return overridden(input, pickup);
  const tagged = input.blocks.some((b) => b.tag);
  const notes: string[] = [];
  if (tagged && input.words.length > 0) {
    const result = tagSections(input, pickup);
    notes.push(...result.notes);
    if (result.segs.length > 0) {
      const segs = measure(result.segs, input);
      nameHeuristic(segs);
      const from = segs.some((s) => s.source === "heuristic") ? "lyrics tags + heuristic" : "lyrics tags";
      return { segs: numberNames(segs), from, notes };
    }
    notes.push("the sheet has section tags but no tagged line is aligned: one unconfirmed section instead");
  } else if (tagged) {
    notes.push("the sheet has section tags but no word timing yet: one unconfirmed section until the lyrics are aligned");
  }
  return { segs: nameSections(measure([{ t0: 0, t1: input.duration, source: "heuristic" }], input)), from: "heuristic", notes };
}

export function buildSections(input: SectionsInput): SectionsResult {
  const pickup = input.pickupBeats ?? PICKUP_BEATS;
  const { segs, from, notes } = namedSegments(input, pickup);
  const emax = segs.length > 0 ? Math.max(...segs.map((s) => s.energy)) || 1.0 : 1.0;
  return { sections: segs.map((s) => toSection(s, emax, input.downbeats)), from, notes };
}
