import { describe, expect, it } from "vitest";
import { buildDisplayLines, consumedWords, parseTokens, starterLine, validateDisplay } from "./display.js";
import type { SongWord } from "./lyric-sheet.js";
import { lyricLines, splitWords } from "./lyric-sheet.js";

function timedWords(sheet: readonly string[], start = 1): SongWord[] {
  let i = 0;
  return sheet.flatMap((text, line) => splitWords(text).map((w) => {
    const t0 = start + i * 0.5;
    const word: SongWord = { i, w, line, t0, t1: t0 + 0.4, conf: 0.9, src: "fa" };
    i += 1;
    return word;
  }));
}

describe("song display tokens", () => {
  it("parses token counts and styles", () => {
    expect(parseTokens("AGI|3 *now* ~gone~ _code_ ! |0")).toEqual([
      { txt: "AGI", n: 3 },
      { txt: "*now*", n: null },
      { txt: "~gone~", n: null },
      { txt: "_code_", n: null },
      { txt: "!", n: null },
      { txt: "", n: 0 },
    ]);
    expect(consumedWords("AGI|3 *now* ~gone~ _code_ !")).toBe(6);
    expect(consumedWords("a|b")).toBe(1);
  });

  it("times a bilingual line whose translation rides on the sung words", () => {
    const sheet = ["Ich liebe dich"];
    const display = ["I|0 love|0 Ich liebe dich"];
    const result = buildDisplayLines(timedWords(sheet), display);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [line] = result.lines;
    expect(line!.text).toBe("I love Ich liebe dich");
    expect(line!.tokens.map((t) => [t.txt, t.n, t.t0, t.t1])).toEqual([
      ["I", 0, 1, 1.4],
      ["love", 0, 1, 1.4],
      ["Ich", 1, 1, 1.4],
      ["liebe", 1, 1.5, 1.9],
      ["dich", 1, 2, 2.4],
    ]);
    expect([line!.t0, line!.t1]).toEqual([1, 2.4]);
  });

  it("spans a three-word token and applies each style", () => {
    const sheet = ["A G I is here", "we strike out the code"];
    const display = ["AGI|3 *is* here", "we ~strike~ out the _code_"];
    const result = buildDisplayLines(timedWords(sheet), display);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [first, second] = result.lines;
    expect(first!.tokens[0]).toEqual({ txt: "AGI", t0: 1, t1: 2.4, st: "", n: 3 });
    expect(first!.tokens[1]).toMatchObject({ txt: "is", st: "accent", t0: 2.5 });
    expect(second!.tokens.map((t) => t.st)).toEqual(["", "strike", "", "", "mono"]);
    expect(second!.tokens[4]!.txt).toBe("code");
    expect(validateDisplay(sheet, display)).toEqual([]);
  });

  it("lets a symbol token borrow the time of the token before it at the end of a line", () => {
    const result = buildDisplayLines(timedWords(["go now"]), ["go now !"]);
    expect(result.ok && result.lines[0]!.tokens[2]).toEqual({ txt: "!", t0: 1.5, t1: 1.9, st: "", n: 0 });
  });

  it("rejects every line whose tokens do not consume its sung words, naming each line", () => {
    const sheet = lyricLines("[Verse]\none two three\nfour five\nsix seven eight");
    const display = ["one two", "four five", "six|2 seven|2"];
    const result = buildDisplayLines(timedWords(sheet), display);
    expect(result).toEqual({
      ok: false,
      errors: [
        "line 0: display consumes 2 of 3 sung words: one two",
        "line 2: display consumes 4 of 3 sung words: six|2 seven|2",
      ],
    });
    expect(validateDisplay(sheet, display).map((p) => p.line)).toEqual([0, 2]);
    expect(validateDisplay(sheet, display.slice(0, 2))[0]).toMatchObject({ line: null });
  });

  it("rejects a line whose words have no timing yet", () => {
    const words = timedWords(["hold on"]).map((w) => (w.i === 1 ? { ...w, t0: null, t1: null } : w));
    expect(buildDisplayLines(words, ["hold on"])).toEqual({ ok: false, errors: ["line 0: some words have no timing yet: hold on"] });
  });

  it("starts a display line from the sung line", () => {
    expect(starterLine("A G I era is twenty-five")).toBe("AGI|3 era is twenty-five|2");
    expect(starterLine("rock & roll")).toBe("rock &|0 roll");
  });
});
