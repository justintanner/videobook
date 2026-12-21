import { createHash } from "node:crypto";
import type { Engine } from "videobook-engine";
import { z } from "zod";
import type { BeatMapConfig } from "./beat-map.js";
import { roundTo } from "./dsp.js";
import type { HitsEdits } from "./hits.js";
import type { SongWord } from "./lyric-sheet.js";
import { splitWords } from "./lyric-sheet.js";
import type { SectionOverride } from "./sections.js";

const SONG_CORRECTIONS_KEY = "song.corrections";
const UNTIMED_WORD_SECONDS = 0.3;

const barsSchema = z.object({
  phase: z.number().int().min(0).max(3).nullable(),
  bpmHint: z.number().positive().nullable(),
  tempoRange: z.tuple([z.number().positive(), z.number().positive()]).nullable(),
});

const wordFixSchema = z.object({
  line: z.number().int().min(0),
  lineText: z.string(),
  occurrence: z.number().int().min(0),
  position: z.number().int().min(0),
  word: z.string(),
  t0: z.number().min(0),
  t1: z.number().min(0),
  note: z.string().nullable(),
});

const sectionSchema = z.object({
  name: z.string(),
  t0: z.number().min(0).optional(),
  bar: z.number().int().min(0).optional(),
  line: z.number().int().min(0).optional(),
});

const hitsSchema = z.object({
  add: z.array(z.tuple([z.number().min(0), z.number().min(0).max(1)])),
  drop: z.array(z.number().min(0)),
});

const correctionsSchema = z.looseObject({
  revision: z.number().int().min(0),
  updatedAt: z.string().nullable(),
  bars: barsSchema.nullable().optional(),
  words: z.array(wordFixSchema).optional(),
  sections: z.array(sectionSchema).nullable().optional(),
  hits: hitsSchema.nullable().optional(),
});

export type BarCorrection = z.infer<typeof barsSchema>;

export type WordFix = z.infer<typeof wordFixSchema>;

export type HitCorrection = z.infer<typeof hitsSchema>;

export type SectionCorrection = z.infer<typeof sectionSchema>;

export type SongCorrections = z.infer<typeof correctionsSchema>;

export type CorrectionsChange = Partial<Pick<SongCorrections, "bars" | "words" | "sections" | "hits">>;

export interface WordFixRequest {
  word?: number;
  line?: number;
  t0?: number;
  t1?: number;
  shift?: number;
  note?: string | null;
}

interface SheetWord {
  line: number;
  position: number;
  lineText: string;
  occurrence: number;
}

interface TimedWord extends SongWord {
  t0: number;
  t1: number;
}

export class CorrectionsConflict extends Error {}

export class CorrectionInputError extends Error {}

const EMPTY: SongCorrections = { revision: 0, updatedAt: null, bars: null };

export async function readSongCorrections(engine: Engine, songArtifactId: string): Promise<SongCorrections> {
  const read = await engine.metadata.artifacts.read<unknown>(songArtifactId, SONG_CORRECTIONS_KEY);
  if (!read.ok) return EMPTY;
  const parsed = correctionsSchema.safeParse(read.value);
  return parsed.success ? parsed.data : EMPTY;
}

export async function writeSongCorrections(
  engine: Engine,
  songArtifactId: string,
  expectedRevision: number,
  change: CorrectionsChange,
): Promise<SongCorrections> {
  const current = await readSongCorrections(engine, songArtifactId);
  if (current.revision !== expectedRevision) {
    throw new CorrectionsConflict(`The song's corrections are at revision ${current.revision}, not ${expectedRevision}: read them with op get and try again.`);
  }
  const next: SongCorrections = { ...current, ...change, revision: current.revision + 1, updatedAt: new Date().toISOString() };
  const written = await engine.metadata.artifacts.write(songArtifactId, SONG_CORRECTIONS_KEY, next);
  if (!written.ok) throw new Error(`The corrections could not be saved: ${written.error.message}`);
  return next;
}

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || (Array.isArray(value) && value.length === 0);
}

export function correctionsHash(corrections: SongCorrections): string {
  const content = corrections as Record<string, unknown>;
  const keys = Object.keys(content).filter((key) => key !== "revision" && key !== "updatedAt" && !isEmpty(content[key])).sort();
  const material = JSON.stringify(keys.map((key) => [key, content[key]]));
  return createHash("sha256").update(material).digest("hex").slice(0, 16);
}

export function beatMapConfig(corrections: SongCorrections): BeatMapConfig {
  const bars = corrections.bars;
  if (!bars) return {};
  return {
    ...(bars.phase === null ? {} : { downbeatPhase: bars.phase }),
    ...(bars.bpmHint === null ? {} : { bpmHint: bars.bpmHint }),
    ...(bars.tempoRange === null ? {} : { tempoRange: bars.tempoRange }),
  };
}

export function sectionOverride(corrections: SongCorrections): SectionOverride[] | null {
  const sections = corrections.sections;
  if (!sections || sections.length === 0) return null;
  return sections;
}

export function hitEdits(corrections: SongCorrections): HitsEdits {
  const hits = corrections.hits;
  return hits ? { add: hits.add, drop: hits.drop } : {};
}

function normalWord(word: string): string {
  return word.toLowerCase().replace(/[^a-z]/gu, "");
}

function keyOf(word: Pick<SheetWord, "lineText" | "occurrence" | "position">): string {
  return JSON.stringify([word.lineText, word.occurrence, word.position]);
}

function sheetWords(lines: readonly string[]): SheetWord[] {
  const seen = new Map<string, number>();
  return lines.flatMap((text, line) => {
    const words = splitWords(text);
    const lineText = words.map(normalWord).join(" ");
    const occurrence = seen.get(lineText) ?? 0;
    seen.set(lineText, occurrence + 1);
    return words.map((_, position) => ({ line, position, lineText, occurrence }));
  });
}

function sheetPlaces(words: readonly SongWord[], lines: readonly string[]): Map<number, SheetWord> {
  const at = new Map(sheetWords(lines).map((word) => [`${word.line}:${word.position}`, word]));
  const positions = new Map<number, number>();
  const places = new Map<number, SheetWord>();
  for (const word of words) {
    const position = positions.get(word.line) ?? 0;
    positions.set(word.line, position + 1);
    const place = at.get(`${word.line}:${position}`);
    if (place) places.set(word.i, place);
  }
  return places;
}

export function applyWordFixes(words: readonly SongWord[], lines: readonly string[], fixes: readonly WordFix[]): SongWord[] {
  if (fixes.length === 0) return [...words];
  const byKey = new Map(fixes.map((fix) => [keyOf(fix), fix]));
  const places = sheetPlaces(words, lines);
  return words.map((word) => {
    const place = places.get(word.i);
    const fix = place ? byKey.get(keyOf(place)) : undefined;
    return fix ? { ...word, t0: fix.t0, t1: fix.t1, conf: 1, src: "manual" } : word;
  });
}

function orphanedWordFixes(lines: readonly string[] | null, fixes: readonly WordFix[]): WordFix[] {
  if (!lines) return [...fixes];
  const keys = new Set(sheetWords(lines).map(keyOf));
  return fixes.filter((fix) => !keys.has(keyOf(fix)));
}

function isTimed(word: SongWord): word is TimedWord {
  return word.t0 !== null && word.t1 !== null;
}

function targetWords(words: readonly SongWord[], request: WordFixRequest): SongWord[] {
  if ((request.word === undefined) === (request.line === undefined)) {
    throw new CorrectionInputError("fix_words needs exactly one of word (the word's index i, from 0) or line (the lyric line, from 0)");
  }
  if (request.word !== undefined) {
    const word = words.find((candidate) => candidate.i === request.word);
    if (!word) throw new CorrectionInputError(`word ${request.word} is outside 0..${words.length - 1}`);
    return [word];
  }
  const targets = words.filter((word) => word.line === request.line);
  const last = Math.max(-1, ...words.map((word) => word.line));
  if (targets.length === 0) throw new CorrectionInputError(`line ${request.line} has no sung words (lyric lines count from 0 to ${last})`);
  return targets;
}

function checkTimes(t0: number, t1: number, what: string, duration: number, shifted: boolean): void {
  if (t0 >= 0 && t0 < t1 && t1 <= duration + 1e-6) return;
  const shift = shifted ? ": a shift must keep every word of the line inside the song" : "";
  throw new CorrectionInputError(`bad times for ${what}: ${roundTo(t0, 3)} to ${roundTo(t1, 3)} s. Need 0 <= t0 < t1 <= ${duration.toFixed(2)} s (song seconds)${shift}`);
}

function oneWord(word: SongWord, request: WordFixRequest, duration: number): TimedWord {
  const t0 = request.t0 ?? word.t0;
  if (t0 === null || (request.t1 === undefined && word.t0 === null)) {
    throw new CorrectionInputError(`word ${word.i} "${word.w}" has no timing yet: give both t0 and t1`);
  }
  const t1 = request.t1 ?? t0 + (isTimed(word) ? word.t1 - word.t0 : UNTIMED_WORD_SECONDS);
  checkTimes(t0, t1, `word ${word.i} "${word.w}"`, duration, false);
  return { ...word, t0: roundTo(t0, 3), t1: roundTo(t1, 3) };
}

function shiftedWords(targets: readonly SongWord[], request: WordFixRequest, duration: number): TimedWord[] {
  const timed = targets.filter(isTimed);
  if (timed.length === 0) throw new CorrectionInputError("no timed word to move: fix the words one by one with word, t0 and t1");
  const shift = request.shift ?? request.t0! - timed[0]!.t0;
  for (const word of timed) checkTimes(word.t0 + shift, word.t1 + shift, `word ${word.i} "${word.w}" shifted by ${shift >= 0 ? "+" : ""}${roundTo(shift, 3)} s`, duration, true);
  return timed.map((word) => ({ ...word, t0: roundTo(word.t0 + shift, 3), t1: roundTo(word.t1 + shift, 3) }));
}

function movedWords(words: readonly SongWord[], request: WordFixRequest, duration: number): TimedWord[] {
  const targets = targetWords(words, request);
  if (request.shift === undefined && request.t0 === undefined && request.t1 === undefined) {
    throw new CorrectionInputError("fix_words needs t0 and t1 (song seconds) or shift (seconds, + later, - earlier)");
  }
  if (request.shift !== undefined && (request.t0 !== undefined || request.t1 !== undefined)) throw new CorrectionInputError("give shift or t0 and t1, not both");
  if (request.line !== undefined && request.t1 !== undefined) throw new CorrectionInputError("for a whole line give shift, or t0 (where its first word should start)");
  if (request.word !== undefined && request.shift === undefined) return [oneWord(targets[0]!, request, duration)];
  return shiftedWords(targets, request, duration);
}

export function wordFixes(words: readonly SongWord[], lines: readonly string[], request: WordFixRequest, duration: number): WordFix[] {
  const moved = movedWords(words, request, duration);
  const places = sheetPlaces(words, lines);
  return moved.map((word) => {
    const place = places.get(word.i);
    if (!place) throw new CorrectionInputError(`word ${word.i} "${word.w}" is not in line ${word.line} of the lyric sheet`);
    const { lineText, occurrence, position } = place;
    return { line: word.line, lineText, occurrence, position, word: normalWord(word.w), t0: word.t0, t1: word.t1, note: request.note ?? null };
  });
}

export function mergeWordFixes(current: readonly WordFix[], added: readonly WordFix[]): WordFix[] {
  const replaced = new Set(added.map(keyOf));
  return [...current.filter((fix) => !replaced.has(keyOf(fix))), ...added];
}

export function clearWordFixes(current: readonly WordFix[], words: readonly SongWord[], lines: readonly string[], request: WordFixRequest): WordFix[] {
  const places = sheetPlaces(words, lines);
  const cleared = new Set(targetWords(words, request).flatMap((word) => {
    const place = places.get(word.i);
    return place ? [keyOf(place)] : [];
  }));
  const kept = current.filter((fix) => !cleared.has(keyOf(fix)));
  if (kept.length === current.length) {
    throw new CorrectionInputError(`${request.word === undefined ? `line ${request.line}` : `word ${request.word}`} has no fix to clear`);
  }
  return kept;
}

export function correctionsSummary(corrections: SongCorrections, lines: readonly string[] | null): Record<string, unknown> {
  const fixes = corrections.words ?? [];
  const orphaned = orphanedWordFixes(lines, fixes);
  const bars = corrections.bars;
  const hits = corrections.hits;
  return {
    bars: bars ? { phase: bars.phase, bpm_hint: bars.bpmHint, tempo_range: bars.tempoRange } : null,
    sections: sectionOverride(corrections),
    hits: hits ? { add: hits.add.map(([t, strength]) => ({ t, strength })), drop: hits.drop } : null,
    word_fixes: fixes.length - orphaned.length,
    orphaned_fixes: orphaned.map((fix) => ({ line: fix.line, word: fix.word, line_text: fix.lineText, t0: fix.t0, t1: fix.t1, note: fix.note })),
  };
}
