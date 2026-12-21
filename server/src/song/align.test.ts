import { describe, expect, it } from "vitest";
import type { AlignmentResponse } from "./align.js";
import { alignmentText, alignmentTokens, finishWords, mapAlignment } from "./align.js";
import { lyricLines } from "./lyric-sheet.js";
import { forcedAlignmentResponse } from "./test-alignment.js";

const SHEET = [
  "[Verse 1]",
  "Hey, hey! Lizard in a green shirt,",
  "",
  "he's got the sun (the sun) on his back.",
  "[Chorus]",
  "Hey hey, hey hey",
].join("\n");

interface Timed {
  text: string;
  start: number;
  end: number;
}

function serviceResponse(text: string, times: readonly Timed[]): AlignmentResponse {
  return forcedAlignmentResponse(text, (index) => times[index]!);
}

function evenTimes(text: string, start = 1, step = 0.5): Timed[] {
  return text.split(/\s+/).map((token, k) => ({ text: token, start: start + k * step, end: start + k * step + step * 0.8 }));
}

describe("song alignment mapping", () => {
  const lines = lyricLines(SHEET);

  it("submits only the sheet's own words, one line per lyric line, with no tags or punctuation", () => {
    expect(lines).toEqual(["Hey, hey! Lizard in a green shirt,", "he's got the sun (the sun) on his back.", "Hey hey, hey hey"]);
    expect(alignmentText(lines)).toBe("Hey hey Lizard in a green shirt\nhe's got the sun the sun on his back\nHey hey hey hey");
    expect(alignmentTokens(lines)).toHaveLength(20);
  });

  it("maps the returned words back by position, so repeated words and punctuation land on their own lines", () => {
    const text = alignmentText(lines);
    const times = evenTimes(text);
    const mapped = mapAlignment(lines, serviceResponse(text, times));
    expect(mapped.via).toBe("words");
    expect(mapped.words).toHaveLength(20);
    expect(mapped.words.map((word) => word.line)).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2]);
    const hey = mapped.words.filter((word) => word.w.toLowerCase() === "hey");
    expect(hey.map((word) => word.line)).toEqual([0, 0, 2, 2, 2, 2]);
    expect(hey.map((word) => word.t0)).toEqual([times[0]!.start, times[1]!.start, ...times.slice(16).map((t) => t.start)]);
    const sun = mapped.words.filter((word) => word.w === "sun");
    expect(sun.map((word) => word.t0)).toEqual([times[10]!.start, times[12]!.start]);
    expect(mapped.words[7]).toMatchObject({ w: "he's", line: 1, t0: times[7]!.start, t1: times[7]!.end });
    expect(mapped.words[7]!.loss).toBeCloseTo(0.85, 9);
  });

  it("falls back to the characters when the service returns a different number of words", () => {
    const text = alignmentText(lines);
    const times = evenTimes(text);
    const response = serviceResponse(text, times);
    const merged = response.words.findIndex((word) => word.text === "green");
    response.words.splice(merged, 3, { text: "green shirt", start: times[5]!.start, end: times[6]!.end, loss: 0.9 });
    const mapped = mapAlignment(lines, response);
    expect(mapped.via).toBe("characters");
    expect(mapped.words).toHaveLength(20);
    mapped.words.forEach((word, k) => {
      expect(word.t0).toBeCloseTo(times[k]!.start, 9);
      expect(word.t1).toBeCloseTo(times[k]!.end, 9);
      expect(word.loss).toBe(0.7);
    });
  });

  it("matches the characters it can when characters are missing too, and leaves a word with none untimed", () => {
    const text = alignmentText(lines);
    const times = evenTimes(text);
    const response = serviceResponse(text, times);
    response.words.splice(response.words.findIndex((word) => word.text === "back") - 1, 2);
    response.characters.splice(response.characters.findIndex((character) => character.text === "'"), 1);
    const back = response.characters.findIndex((character, k) => character.text === "b" && response.characters[k + 1]?.text === "a");
    response.characters.splice(back - 1, 5);
    const mapped = mapAlignment(lines, response);
    expect(mapped.via).toBe("characters");
    expect(mapped.words[15]).toMatchObject({ w: "back", line: 1, t0: null, t1: null });
    expect(mapped.words[7]!.t0).toBeCloseTo(times[7]!.start, 9);
    expect(mapped.words[7]!.t1).toBeCloseTo(times[7]!.end, 9);
    for (const k of [0, 2, 6, 14, 16, 19]) expect(mapped.words[k]!.t0).toBeCloseTo(times[k]!.start, 9);
  });
});

describe("finishing aligned words", () => {
  const lines = ["one two three four", "five six", "seven"];

  function word(w: string, line: number, t0: number | null, t1: number | null, loss: number | null = 0.5) {
    return { w, line, t0, t1, loss };
  }

  it("turns loss into conf, interpolates skipped words inside their line and lists gaps over a second", () => {
    const finished = finishWords([
      word("one", 0, 1, 1.4),
      word("two", 0, null, null),
      word("three", 0, 1.4, 1.4),
      word("four", 0, 2.2, 2.6, 1),
      word("five", 1, 4, 4.3),
      word("six", 1, null, null),
      word("seven", 2, null, null),
    ], lines);
    expect(finished.words.map((w) => [w.i, w.src, w.t0, w.t1])).toEqual([
      [0, "fa", 1, 1.4],
      [1, "interp", 1.4, 1.8],
      [2, "interp", 1.8, 2.2],
      [3, "fa", 2.2, 2.6],
      [4, "fa", 4, 4.3],
      [5, "interp", 4.3, 4.42],
      [6, "interp", null, null],
    ]);
    expect(finished.words[0]!.conf).toBe(0.607);
    expect(finished.words[3]!.conf).toBe(0.368);
    expect(finished.words[1]!.conf).toBe(0);
    expect(finished.lines).toEqual([
      { line: 0, text: "one two three four", t0: 1, t1: 2.6 },
      { line: 1, text: "five six", t0: 4, t1: 4.42 },
      { line: 2, text: "seven", t0: null, t1: null },
    ]);
    expect(finished.gaps).toEqual([{ t0: 2.6, t1: 4, after_word: 3 }]);
  });

  it("spreads words between neighbours that touch or overlap at 0.12 s a word", () => {
    const finished = finishWords([word("one", 0, 1, 2), word("two", 0, null, null), word("three", 0, null, null), word("four", 0, 1.9, 2.5)], lines);
    expect(finished.words.slice(1, 3).map((w) => [w.t0, w.t1])).toEqual([[2, 2.12], [2.12, 2.24]]);
  });

  it("places a leading untimed word just before the next timed one", () => {
    const finished = finishWords([word("five", 1, null, null), word("six", 1, 0.05, 0.4)], lines);
    expect(finished.words[0]).toMatchObject({ src: "interp", t0: 0, t1: 0.05 });
  });
});
