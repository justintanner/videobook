import { describe, expect, it } from "vitest";
import { buildEarCheck, earCheckItems } from "./ear-check.js";
import type { SongWord } from "./lyric-sheet.js";

function word(i: number, line: number, t0: number | null, t1: number | null, extra: Partial<SongWord> = {}): SongWord {
  return { i, w: `w${i}`, line, t0, t1, conf: 0.9, src: "fa", ...extra };
}

const SHEET = ["first line here", "second line", "third line", "fourth line", "1 2 3", "sixth line"];

const WORDS: SongWord[] = [
  word(0, 0, 1.0, 1.3),
  word(1, 0, 1.4, 1.7),
  word(2, 0, 3.0, 3.3),
  word(3, 1, 4.0, 4.3, { conf: 0.2 }),
  word(4, 1, 4.4, 4.7, { src: "stt" }),
  word(5, 2, 6.0, 7.5),
  word(6, 2, 7.6, 7.9),
  word(7, 3, 9.0, 9.3),
  word(8, 3, 8.0, 8.3),
  word(9, 5, null, null),
  word(10, 5, 12.0, 14.0, { src: "manual", conf: 0 }),
];

describe("song ear-check list", () => {
  it("flags gaps, long words, order violations, missing words and low confidence", () => {
    const items = earCheckItems(WORDS, SHEET);
    expect(items.map((i) => [i.kind, i.line])).toEqual([
      ["letters", 4],
      ["missing", 5],
      ["order", 3],
      ["gap", 0],
      ["length", 2],
      ["lowconf", 1],
    ]);
    expect(items.find((i) => i.kind === "gap")).toMatchObject({ word: 1, t0: 1.7, t1: 3.0 });
    expect(items.find((i) => i.kind === "lowconf")!.words).toEqual([3, 4]);
    expect(items.find((i) => i.kind === "order")!.msg).toBe('word 8 "w8" starts at 8.00 s, before word 7 "w7" (9.00 s)');
  });

  it("ranks hard problems first and lists low-confidence lines last", () => {
    const lines = buildEarCheck(WORDS, SHEET);
    expect(lines.map((l) => [l.rank, l.line, l.urgent])).toEqual([
      [1, 4, true],
      [2, 5, true],
      [3, 3, true],
      [4, 0, true],
      [5, 2, true],
      [6, 1, false],
    ]);
    expect(lines[5]).toMatchObject({ text: "second line", kinds: ["lowconf"], min_conf: 0.2, t0: 4, t1: 4.7 });
  });

  it("reports a sung line with no words as missing", () => {
    const items = earCheckItems(WORDS.filter((w) => w.line !== 1), SHEET);
    expect(items.filter((i) => i.kind === "missing").map((i) => [i.line, i.msg])).toContainEqual([1, 'line 1 "second line" has no timing']);
  });

  it("gives an empty list for a clean alignment", () => {
    expect(buildEarCheck([word(0, 0, 1, 1.3), word(1, 0, 1.4, 1.8)], ["clean line"])).toEqual([]);
  });
});
