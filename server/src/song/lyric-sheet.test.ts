import { describe, expect, it } from "vitest";
import { lintSheet, lyricLines, numberWords, parseBlocks, sheetErrors, spellNumbers, splitWords, tagKind } from "./lyric-sheet.js";

const SHEET = [
  "[Intro]",
  "Hey",
  "",
  "[Verse 1: spoken]",
  "We were young",
  "[whispered]",
  "and the night was long",
  "[Pre-Chorus]",
  "Build it up",
  "[Chorus - sung]",
  "Don’t let go",
  "[Instrumental]",
  "[Outro]",
  "Goodbye",
].join("\n");

describe("lyric sheet", () => {
  it("parses tagged blocks and skips blank and bracket lines", () => {
    expect(parseBlocks(SHEET)).toEqual([
      { tag: "[Intro]", kind: "intro", lines: [0] },
      { tag: "[Verse 1: spoken]", kind: "verse", lines: [1, 2] },
      { tag: "[Pre-Chorus]", kind: "prechorus", lines: [3] },
      { tag: "[Chorus - sung]", kind: "chorus", lines: [4] },
      { tag: "[Instrumental]", kind: "inst", lines: [] },
      { tag: "[Outro]", kind: "outro", lines: [5] },
    ]);
    expect(lyricLines(SHEET)).toEqual(["Hey", "We were young", "and the night was long", "Build it up", "Don’t let go", "Goodbye"]);
  });

  it("keeps the untagged lines before the first tag in their own block", () => {
    expect(parseBlocks("one line\n[Chorus]\ntwo")).toEqual([
      { tag: null, kind: null, lines: [0] },
      { tag: "[Chorus]", kind: "chorus", lines: [1] },
    ]);
    expect(parseBlocks("a\nb")).toEqual([{ tag: null, kind: null, lines: [0, 1] }]);
  });

  it("reads tag kinds from the head of a tag", () => {
    expect(tagKind("[Final Chorus]")).toBe("chorus");
    expect(tagKind("[Breakdown]")).toBe("break");
    expect(tagKind("[Middle 8]")).toBe("bridge");
    expect(tagKind("[Post-Chorus]")).toBe("postchorus");
    expect(tagKind("[Whispered]")).toBeNull();
    expect(tagKind("[the words as sung in the second chorus]")).toBeNull();
    expect(tagKind("Chorus")).toBeNull();
  });

  it("splits a line into the words the aligner counts", () => {
    expect(splitWords("Don’t stop, café-night 99 & A.I.")).toEqual(["Don't", "stop", "cafe", "night", "A", "I"]);
    expect(splitWords("...")).toEqual([]);
  });

  it("spells numbers the way people say them", () => {
    expect(numberWords("2077")).toBe("twenty seventy seven");
    expect(numberWords("157")).toBe("one fifty seven");
    expect(numberWords("11.2")).toBe("eleven point two");
    expect(numberWords("1,000,000")).toBe("one million");
    expect(numberWords("2005")).toBe("twenty oh five");
    expect(spellNumbers("50% & 2 more")).toBe("fifty percent and two more");
  });

  it("rejects digits and symbols the aligner cannot spell, naming the line", () => {
    const lines = ["We got 99 problems", "rock & roll", "fine line", "100%", "NASA called"];
    const errors = lintSheet(lines).filter((issue) => issue.level === "error");
    expect(errors.map((issue) => issue.line)).toEqual([0, 1, 3]);
    expect(errors[0]!.msg).toContain("99 -> ninety nine");
    expect(errors[0]!.fix).toBe("We got ninety nine problems");
    expect(errors[1]!.msg).toContain("& -> and");
    expect(errors[2]!.msg).toContain("no letters");
    expect(lintSheet(lines).find((issue) => issue.level === "warn")).toMatchObject({ line: 4, msg: expect.stringContaining("N A S A") });
    expect(sheetErrors(lines)[0]).toBe('line 1 "We got 99 problems": digits are not aligned: write numbers as sung (99 -> ninety nine) -> try "We got ninety nine problems"');
    expect(lintSheet(["HEY HEY WE ARE SHOUTING"])).toEqual([]);
  });
});
