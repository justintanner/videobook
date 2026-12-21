import { roundTo } from "./dsp.js";
import type { SongWord } from "./lyric-sheet.js";
import { splitWords } from "./lyric-sheet.js";

export const SONG_ALIGNER = "elevenlabs-forced-alignment-v1";

export interface AlignmentCharacter {
  text: string;
  start: number;
  end: number;
}

export interface AlignmentWord extends AlignmentCharacter {
  loss: number;
}

export interface AlignmentResponse {
  characters: AlignmentCharacter[];
  words: AlignmentWord[];
  loss: number;
}

export interface AlignToken {
  w: string;
  line: number;
}

export interface AlignedWord extends AlignToken {
  t0: number | null;
  t1: number | null;
  loss: number | null;
}

export type AlignmentMapping = "words" | "characters";

export interface MappedAlignment {
  words: AlignedWord[];
  via: AlignmentMapping;
}

export interface SongLineTiming {
  line: number;
  text: string;
  t0: number | null;
  t1: number | null;
}

export interface WordGap {
  t0: number;
  t1: number;
  after_word: number;
}

export interface SongWords {
  words: SongWord[];
  lines: SongLineTiming[];
  gaps: WordGap[];
}

interface TokenSpan extends AlignToken {
  start: number;
  end: number;
}

interface PlacedWord extends SongWord {
  t0: number;
  t1: number;
}

const GAP_SECONDS = 1.0;
const EDGE_WORD_SECONDS = 0.12;
const CHARACTER_BAND = 48;

function isBlank(text: string): boolean {
  return text.trim() === "";
}

export function alignmentTokens(lines: readonly string[]): AlignToken[] {
  return lines.flatMap((text, line) => splitWords(text).map((w) => ({ w, line })));
}

function tokenSpans(lines: readonly string[]): { text: string; spans: TokenSpan[] } {
  const spans: TokenSpan[] = [];
  const rows: string[] = [];
  let offset = 0;
  lines.forEach((text, line) => {
    const words = splitWords(text);
    if (words.length === 0) return;
    if (rows.length > 0) offset += 1;
    words.forEach((w, k) => {
      if (k > 0) offset += 1;
      spans.push({ w, line, start: offset, end: offset + w.length });
      offset += w.length;
    });
    rows.push(words.join(" "));
  });
  return { text: rows.join("\n"), spans };
}

export function alignmentText(lines: readonly string[]): string {
  return tokenSpans(lines).text;
}

function byPosition(spans: readonly TokenSpan[], response: AlignmentResponse): AlignedWord[] | null {
  const words = response.words.filter((word) => !isBlank(word.text));
  if (words.length !== spans.length) return null;
  return spans.map((span, k) => ({ w: span.w, line: span.line, t0: words[k]!.start, t1: words[k]!.end, loss: words[k]!.loss }));
}

function sameCharacter(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

interface Indexed<T> {
  index: number;
  value: T;
}

function commonSubsequence(ours: readonly Indexed<string>[], theirs: readonly AlignmentCharacter[]): Map<number, AlignmentCharacter> {
  const n = ours.length;
  const m = theirs.length;
  const band = Math.abs(n - m) + CHARACTER_BAND;
  const width = 2 * band + 1;
  const table = new Int32Array((n + 1) * width).fill(-1);
  const at = (i: number, j: number) => (Math.abs(j - i) > band || j < 0 || j > m ? -1 : table[i * width + j - i + band]!);
  for (let i = 0; i <= n; i += 1) {
    for (let j = Math.max(0, i - band); j <= Math.min(m, i + band); j += 1) {
      const diagonal = i > 0 && j > 0 && sameCharacter(ours[i - 1]!.value, theirs[j - 1]!.text) && at(i - 1, j - 1) >= 0 ? at(i - 1, j - 1) + 1 : -1;
      const best = i === 0 || j === 0 ? 0 : Math.max(diagonal, at(i - 1, j), at(i, j - 1));
      table[i * width + j - i + band] = best;
    }
  }
  const times = new Map<number, AlignmentCharacter>();
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    const here = at(i, j);
    if (sameCharacter(ours[i - 1]!.value, theirs[j - 1]!.text) && at(i - 1, j - 1) === here - 1) {
      times.set(ours[i - 1]!.index, theirs[j - 1]!);
      i -= 1;
      j -= 1;
    } else if (at(i, j - 1) === here) j -= 1;
    else i -= 1;
  }
  return times;
}

function characterTimes(text: string, response: AlignmentResponse): Map<number, AlignmentCharacter> {
  const ours = [...text];
  const theirs = response.characters.filter((character) => character.text !== "\r");
  if (theirs.length === ours.length) {
    return new Map(ours.flatMap((character, index) => (isBlank(character) ? [] : [[index, theirs[index]!] as const])));
  }
  const letters = ours.flatMap((value, index) => (isBlank(value) ? [] : [{ index, value }]));
  return commonSubsequence(letters, theirs.filter((character) => !isBlank(character.text)));
}

function byCharacters(text: string, spans: readonly TokenSpan[], response: AlignmentResponse): AlignedWord[] {
  const times = characterTimes(text, response);
  return spans.map((span) => {
    const matched = Array.from({ length: span.end - span.start }, (_, k) => times.get(span.start + k)).filter((x): x is AlignmentCharacter => x !== undefined);
    if (matched.length === 0) return { w: span.w, line: span.line, t0: null, t1: null, loss: null };
    return {
      w: span.w,
      line: span.line,
      t0: Math.min(...matched.map((x) => x.start)),
      t1: Math.max(...matched.map((x) => x.end)),
      loss: response.loss,
    };
  });
}

export function mapAlignment(lines: readonly string[], response: AlignmentResponse): MappedAlignment {
  const { text, spans } = tokenSpans(lines);
  const words = byPosition(spans, response);
  return words ? { words, via: "words" } : { words: byCharacters(text, spans, response), via: "characters" };
}

function isPlaced(word: SongWord): word is PlacedWord {
  return word.t0 !== null && word.t1 !== null && word.t1 > word.t0;
}

function aligned(word: AlignedWord, i: number): SongWord {
  const placed = word.t0 !== null && word.t1 !== null && word.t1 > word.t0;
  return {
    i,
    w: word.w,
    line: word.line,
    t0: placed ? roundTo(word.t0!, 3) : null,
    t1: placed ? roundTo(word.t1!, 3) : null,
    conf: placed && word.loss !== null ? roundTo(Math.exp(-word.loss), 3) : 0,
    src: "fa",
  };
}

function interpolated(word: SongWord, t0: number | null, t1: number | null): SongWord {
  return { ...word, t0: t0 === null ? null : roundTo(t0, 3), t1: t1 === null ? null : roundTo(t1, 3), conf: 0, src: "interp" };
}

function between(words: SongWord[], indices: readonly number[]): void {
  indices.forEach((index, position) => {
    if (isPlaced(words[index]!)) return;
    const before = indices.slice(0, position).filter((k) => isPlaced(words[k]!)).at(-1);
    const after = indices.slice(position + 1).find((k) => isPlaced(words[k]!));
    if (before === undefined || after === undefined) return;
    const run = indices.filter((k) => k > before && k < after);
    const a = words[before]!.t1!;
    const b = words[after]!.t0! > a ? words[after]!.t0! : a + EDGE_WORD_SECONDS * run.length;
    const p = run.indexOf(index);
    words[index] = interpolated(words[index]!, a + ((b - a) * p) / run.length, a + ((b - a) * (p + 1)) / run.length);
  });
}

function atEdges(words: SongWord[], indices: readonly number[]): void {
  indices.forEach((index, position) => {
    const word = words[index]!;
    if (isPlaced(word) || word.src === "interp") return;
    const before = indices.slice(0, position).map((k) => words[k]!).filter((w) => w.t1 !== null).at(-1);
    const after = indices.slice(position + 1).map((k) => words[k]!).find((w) => w.t0 !== null);
    if (before) words[index] = interpolated(word, before.t1!, before.t1! + EDGE_WORD_SECONDS);
    else if (after) words[index] = interpolated(word, Math.max(0, after.t0! - EDGE_WORD_SECONDS), after.t0!);
    else words[index] = interpolated(word, null, null);
  });
}

function lineIndices(words: readonly SongWord[]): number[][] {
  const byLine = new Map<number, number[]>();
  words.forEach((word, index) => byLine.set(word.line, [...(byLine.get(word.line) ?? []), index]));
  return [...byLine.values()];
}

function lineTimings(words: readonly SongWord[], lines: readonly string[]): SongLineTiming[] {
  return lines.map((text, line) => {
    const timed = words.filter((word) => word.line === line && word.t0 !== null && word.t1 !== null);
    return {
      line,
      text,
      t0: timed.length > 0 ? Math.min(...timed.map((word) => word.t0!)) : null,
      t1: timed.length > 0 ? Math.max(...timed.map((word) => word.t1!)) : null,
    };
  });
}

function wordGaps(words: readonly SongWord[]): WordGap[] {
  const timed = words.filter((word) => word.t0 !== null && word.t1 !== null);
  return timed.slice(1).flatMap((b, k): WordGap[] => {
    const a = timed[k]!;
    return b.t0! - a.t1! > GAP_SECONDS ? [{ t0: a.t1!, t1: b.t0!, after_word: a.i }] : [];
  });
}

export function songWords(words: readonly SongWord[], lines: readonly string[]): SongWords {
  return { words: [...words], lines: lineTimings(words, lines), gaps: wordGaps(words) };
}

export function finishWords(words: readonly AlignedWord[], lines: readonly string[]): SongWords {
  const finished = words.map(aligned);
  const groups = lineIndices(finished);
  for (const indices of groups) between(finished, indices);
  for (const indices of groups) atEdges(finished, indices);
  return songWords(finished, lines);
}
