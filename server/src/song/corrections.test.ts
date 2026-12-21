import { describe, expect, it } from "vitest";
import { songWords } from "./align.js";
import type { SongCorrections, WordFix } from "./corrections.js";
import { applyWordFixes, clearWordFixes, correctionsHash, correctionsSummary, mergeWordFixes, wordFixes } from "./corrections.js";
import type { SongWord } from "./lyric-sheet.js";
import { splitWords } from "./lyric-sheet.js";

const LINES = ["we were young and free", "hold on to the light", "hold on to the light"];
const DURATION = 30;

function timedWords(lines: readonly string[]): SongWord[] {
  return lines.flatMap((text, line) => splitWords(text).map((w) => ({ w, line }))).map(({ w, line }, i) => ({
    i, w, line, t0: 2 + i * 1.2, t1: 2.5 + i * 1.2, conf: 0.9, src: "fa" as const,
  }));
}

function corrections(words: WordFix[]): SongCorrections {
  return { revision: 1, updatedAt: "2026-12-21T00:00:00.000Z", bars: null, words };
}

describe("song corrections", () => {
  const words = timedWords(LINES);

  it("fixes one word: both times, t0 alone keeping its length, or a shift", () => {
    const [fix] = wordFixes(words, LINES, { word: 2, t0: 4.3, t1: 5, note: "late onset" }, DURATION);
    expect(fix).toEqual({ line: 0, lineText: "we were young and free", occurrence: 0, position: 2, word: "young", t0: 4.3, t1: 5, note: "late onset" });
    expect(wordFixes(words, LINES, { word: 2, t0: 4 }, DURATION)[0]).toMatchObject({ t0: 4, t1: 4.5 });
    expect(wordFixes(words, LINES, { word: 2, shift: -0.25 }, DURATION)[0]).toMatchObject({ t0: 4.15, t1: 4.65 });

    const fixed = applyWordFixes(words, LINES, [fix!]);
    expect(fixed[2]).toEqual({ i: 2, w: "young", line: 0, t0: 4.3, t1: 5, conf: 1, src: "manual" });
    expect(fixed.filter((word) => word.src === "manual")).toHaveLength(1);
  });

  it("shifts a whole line, or moves its first word to t0", () => {
    const shifted = wordFixes(words, LINES, { line: 2, shift: 0.5 }, DURATION);
    expect(shifted.map((fix) => [fix.occurrence, fix.position, fix.t0])).toEqual([[1, 0, 14.5], [1, 1, 15.7], [1, 2, 16.9], [1, 3, 18.1], [1, 4, 19.3]]);
    expect(wordFixes(words, LINES, { line: 2, t0: 14.5 }, DURATION)).toEqual(shifted);
    const fixed = songWords(applyWordFixes(words, LINES, shifted), LINES);
    expect(fixed.lines[2]).toMatchObject({ t0: 14.5, t1: 19.8 });
    expect(fixed.words.filter((word) => word.src === "manual").map((word) => word.i)).toEqual([10, 11, 12, 13, 14]);
  });

  it("refuses times outside the song and ambiguous requests", () => {
    expect(() => wordFixes(words, LINES, { word: 2, t0: 5, t1: 4 }, DURATION)).toThrow(/bad times for word 2 "young": 5 to 4 s/u);
    expect(() => wordFixes(words, LINES, { line: 2, shift: 12 }, DURATION)).toThrow(/a shift must keep every word of the line inside the song/u);
    expect(() => wordFixes(words, LINES, { word: 2, line: 0, shift: 1 }, DURATION)).toThrow(/exactly one of word/u);
    expect(() => wordFixes(words, LINES, { word: 2 }, DURATION)).toThrow(/needs t0 and t1/u);
    expect(() => wordFixes(words, LINES, { word: 2, t0: 1, shift: 1 }, DURATION)).toThrow(/not both/u);
    expect(() => wordFixes(words, LINES, { line: 1, t1: 9 }, DURATION)).toThrow(/for a whole line give shift/u);
    expect(() => wordFixes(words, LINES, { line: 7, shift: 1 }, DURATION)).toThrow(/line 7 has no sung words \(lyric lines count from 0 to 2\)/u);
    const untimed = words.map((word) => (word.i === 3 ? { ...word, t0: null, t1: null } : word));
    expect(() => wordFixes(untimed, LINES, { word: 3, t0: 6 }, DURATION)).toThrow(/has no timing yet: give both t0 and t1/u);
    expect(wordFixes(untimed, LINES, { word: 3, t0: 6, t1: 6.4 }, DURATION)[0]).toMatchObject({ t0: 6, t1: 6.4 });
  });

  it("follows a fixed line when lines are added above, and never moves a fix to the twin line", () => {
    const fixes = wordFixes(words, LINES, { line: 2, shift: 0.5 }, DURATION);
    const lines = ["oh oh", ...LINES];
    const fixed = applyWordFixes(timedWords(lines), lines, fixes);
    expect(fixed.filter((word) => word.src === "manual").map((word) => [word.line, word.w, word.t0])).toEqual([
      [3, "hold", 14.5], [3, "on", 15.7], [3, "to", 16.9], [3, "the", 18.1], [3, "light", 19.3],
    ]);
    expect(correctionsSummary(corrections(fixes), lines)).toMatchObject({ word_fixes: 5, orphaned_fixes: [] });
  });

  it("keeps a fix whose word left the sheet as orphaned and applies it to no other word", () => {
    const fixes = [...wordFixes(words, LINES, { word: 2, t0: 4.3, t1: 5, note: "late" }, DURATION), ...wordFixes(words, LINES, { word: 6, shift: 0.1 }, DURATION)];
    const lines = ["we were wild and free", "hold on to the light", "hold on to the light"];
    const fixed = applyWordFixes(timedWords(lines), lines, fixes);
    expect(fixed.filter((word) => word.src === "manual").map((word) => word.i)).toEqual([6]);
    expect(correctionsSummary(corrections(fixes), lines)).toMatchObject({
      word_fixes: 1,
      orphaned_fixes: [{ line: 0, word: "young", line_text: "we were young and free", t0: 4.3, t1: 5, note: "late" }],
    });
    expect(correctionsSummary(corrections(fixes), null)).toMatchObject({ word_fixes: 0, orphaned_fixes: [{ word: "young" }, { word: "on" }] });
  });

  it("replaces a word's earlier fix and clears the fixes of a word or line", () => {
    const first = wordFixes(words, LINES, { line: 1, shift: 0.2 }, DURATION);
    const merged = mergeWordFixes(first, wordFixes(words, LINES, { word: 6, t0: 10, t1: 10.4 }, DURATION));
    expect(merged).toHaveLength(5);
    expect(merged.filter((fix) => fix.position === 1).map((fix) => fix.t0)).toEqual([10]);
    expect(clearWordFixes(merged, words, LINES, { word: 6 })).toHaveLength(4);
    expect(clearWordFixes(merged, words, LINES, { line: 1 })).toEqual([]);
    expect(() => clearWordFixes(merged, words, LINES, { line: 2 })).toThrow(/line 2 has no fix to clear/u);
  });

  it("hashes empty lists like no corrections, so analyses from before stay fresh", () => {
    const before: SongCorrections = { revision: 0, updatedAt: null, bars: null };
    expect(correctionsHash({ ...before, revision: 3, words: [], sections: null, hits: null })).toBe(correctionsHash(before));
    expect(correctionsHash({ ...before, sections: [{ name: "verse1", bar: 1 }] })).not.toBe(correctionsHash(before));
  });
});
