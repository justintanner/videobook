import { roundTo } from "./dsp.js";
import type { SongWord } from "./lyric-sheet.js";
import { splitWords } from "./lyric-sheet.js";

export type EarCheckKind = "letters" | "missing" | "order" | "gap" | "length" | "lowconf";

export interface EarCheckItem {
  kind: EarCheckKind;
  line: number;
  word?: number;
  words?: number[];
  t0: number | null;
  t1: number | null;
  msg: string;
}

export interface EarCheckLine {
  rank: number;
  line: number;
  text: string | null;
  kinds: EarCheckKind[];
  urgent: boolean;
  t0: number | null;
  t1: number | null;
  min_conf: number;
  msgs: string[];
}

export interface EarCheckOptions {
  confMin?: number;
}

interface TimedWord extends SongWord {
  t0: number;
  t1: number;
}

const PRIORITY: Record<EarCheckKind, number> = { letters: 0, missing: 1, order: 2, gap: 3, length: 4, lowconf: 5 };
const GAP_SECONDS = 1.0;
const LONG_WORD_SECONDS = 1.2;
const ORDER_SLACK_SECONDS = 0.05;

const seconds = (t: number) => t.toFixed(2);

function isTimed(w: SongWord): w is TimedWord {
  return w.t0 !== null && w.t1 !== null;
}

function sheetItems(sheet: readonly string[], words: readonly SongWord[]): EarCheckItem[] {
  const linesWithWords = new Set(words.map((w) => w.line));
  return sheet.flatMap((text, line): EarCheckItem[] => {
    if (!/[A-Za-z]/.test(text)) return [{ kind: "letters", line, t0: null, t1: null, msg: `line ${line + 1} "${text}" has no letters: write it as sung in the lyric sheet` }];
    if (!linesWithWords.has(line) && splitWords(text).length > 0) return [{ kind: "missing", line, t0: null, t1: null, msg: `line ${line + 1} "${text}" has no timing` }];
    return [];
  });
}

function wordItems(words: readonly SongWord[]): EarCheckItem[] {
  const items: EarCheckItem[] = [];
  let previous: TimedWord | null = null;
  for (const w of words) {
    if (!isTimed(w)) {
      items.push({ kind: "missing", line: w.line, word: w.i, t0: null, t1: null, msg: `word ${w.i} "${w.w}" (line ${w.line + 1}) has no timing` });
      continue;
    }
    if (previous && w.t0 < previous.t0 - ORDER_SLACK_SECONDS) {
      const msg = `word ${w.i} "${w.w}" starts at ${seconds(w.t0)} s, before word ${previous.i} "${previous.w}" (${seconds(previous.t0)} s)`;
      items.push({ kind: "order", line: w.line, word: w.i, t0: w.t0, t1: w.t1, msg });
    }
    const length = w.t1 - w.t0;
    if (w.src !== "manual" && length > LONG_WORD_SECONDS) {
      items.push({ kind: "length", line: w.line, word: w.i, t0: w.t0, t1: w.t1, msg: `word ${w.i} "${w.w}" lasts ${seconds(length)} s` });
    }
    previous = w;
  }
  return items;
}

function gapItems(words: readonly SongWord[]): EarCheckItem[] {
  const timed = words.filter(isTimed);
  return timed.slice(1).flatMap((b, k): EarCheckItem[] => {
    const a = timed[k]!;
    if (a.line !== b.line || b.t0 - a.t1 <= GAP_SECONDS) return [];
    const msg = `${seconds(b.t0 - a.t1)} s gap inside line ${a.line + 1} after "${a.w}" (${seconds(a.t1)}-${seconds(b.t0)} s): a delay throw or an ad-lib taken as a word?`;
    return [{ kind: "gap", line: a.line, word: a.i, t0: a.t1, t1: b.t0, msg }];
  });
}

function isLowConfidence(w: TimedWord, confMin: number): boolean {
  if (w.src === "manual") return false;
  return w.src === "stt" || w.src === "interp" || w.conf < confMin;
}

function lowConfidenceItems(words: readonly SongWord[], confMin: number): EarCheckItem[] {
  const byLine = new Map<number, TimedWord[]>();
  for (const w of words) {
    if (!isTimed(w) || !isLowConfidence(w, confMin)) continue;
    byLine.set(w.line, [...(byLine.get(w.line) ?? []), w]);
  }
  return [...byLine.entries()].sort((a, b) => a[0] - b[0]).map(([line, ws]) => {
    const listed = ws.slice(0, 8).map((w) => `#${w.i} "${w.w}" ${seconds(w.t0)}s (${w.src} ${w.conf.toFixed(2)})`).join(", ");
    return {
      kind: "lowconf",
      line,
      words: ws.map((w) => w.i),
      t0: Math.min(...ws.map((w) => w.t0)),
      t1: Math.max(...ws.map((w) => w.t1)),
      msg: `line ${line + 1}: ${listed}${ws.length > 8 ? " ..." : ""}`,
    };
  });
}

export function earCheckItems(words: readonly SongWord[], sheet: readonly string[], options: EarCheckOptions = {}): EarCheckItem[] {
  const items = [...sheetItems(sheet, words), ...wordItems(words), ...gapItems(words), ...lowConfidenceItems(words, options.confMin ?? 0.5)];
  return items.sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || (a.t0 ?? -1) - (b.t0 ?? -1));
}

function groupLine(line: number, items: readonly EarCheckItem[], words: readonly SongWord[], sheet: readonly string[]): Omit<EarCheckLine, "rank"> {
  const kinds = [...new Set(items.map((i) => i.kind))].sort((a, b) => PRIORITY[a] - PRIORITY[b]);
  const timed = items.filter((i) => i.t0 !== null && i.t1 !== null);
  const confidences = words.filter((w) => w.line === line && w.src !== "manual").map((w) => w.conf);
  return {
    line,
    text: sheet[line] ?? null,
    kinds,
    urgent: kinds.some((k) => k !== "lowconf"),
    t0: timed.length > 0 ? Math.min(...timed.map((i) => i.t0!)) : null,
    t1: timed.length > 0 ? Math.max(...timed.map((i) => i.t1!)) : null,
    min_conf: roundTo(confidences.length > 0 ? Math.min(...confidences) : 1, 3),
    msgs: [...items].sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind]).map((i) => i.msg),
  };
}

export function buildEarCheck(words: readonly SongWord[], sheet: readonly string[], options: EarCheckOptions = {}): EarCheckLine[] {
  const byLine = new Map<number, EarCheckItem[]>();
  for (const item of earCheckItems(words, sheet, options)) byLine.set(item.line, [...(byLine.get(item.line) ?? []), item]);
  const groups = [...byLine.entries()].map(([line, items]) => groupLine(line, items, words, sheet));
  const tier = (g: Omit<EarCheckLine, "rank">) => PRIORITY[g.kinds[0]!];
  groups.sort((a, b) => Number(!a.urgent) - Number(!b.urgent) || tier(a) - tier(b) || (a.t0 ?? -1) - (b.t0 ?? -1) || a.line - b.line);
  return groups.map((g, k) => ({ rank: k + 1, ...g }));
}
