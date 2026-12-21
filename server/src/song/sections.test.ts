import { describe, expect, it } from "vitest";
import { envelope24 } from "./dsp.js";
import type { SongWord } from "./lyric-sheet.js";
import { parseBlocks } from "./lyric-sheet.js";
import type { SectionsInput } from "./sections.js";
import { buildSections, parseOverride, snapStart } from "./sections.js";
import type { TestSongResult } from "./test-song.js";
import { makeTestSong } from "./test-song.js";

const TAGGED = "[Verse 1]\nwe were young and free\n[Chorus]\nhold on to the night\n[Verse 2]\nnow the streets are cold\n[Chorus]\nhold on to the night";
const UNTAGGED = "we were young and free\nhold on to the night\nnow the streets are cold\nhold on to the night";

function phraseWords(phrases: ReadonlyArray<readonly [number, number]>): SongWord[] {
  return phrases.flatMap(([p0, p1], line) => Array.from({ length: 5 }, (_, j) => {
    const step = (p1 - p0) / 5;
    return { i: line * 5 + j, w: `w${j}`, line, t0: p0 + j * step, t1: p0 + (j + 1) * step - 0.05, conf: 0.9, src: "fa" as const };
  }));
}

function sectionsInput(song: TestSongResult, sheet: string, words: SongWord[]): SectionsInput {
  return {
    blocks: parseBlocks(sheet),
    words,
    beats: song.beats,
    downbeats: song.downbeats,
    duration: song.duration,
    mixEnvelope: envelope24(song.mix, song.sampleRate, song.duration),
    vocalsEnvelope: envelope24(song.stems.vocals, song.sampleRate, song.duration),
  };
}

function barAtOrBefore(downbeats: readonly number[], t: number): number {
  return downbeats.filter((d) => d <= t + 1e-6).at(-1) ?? 0;
}

describe("song sections", () => {
  const phrases: Array<[number, number]> = [[4, 7], [12, 15.5], [24, 27], [32, 35]];
  const song = makeTestSong({ duration: 40, bpm0: 120, bpm1: 124, phase: 1, dropAt: 20, vocalPhrases: phrases });

  it("starts each tagged block on the bar line at or before its first word", () => {
    const words = phraseWords(phrases.map(([a, b]) => [a + 0.3, b] as const));
    const result = buildSections(sectionsInput(song, TAGGED, words));
    const tagged = result.sections.filter((s) => s.source === "lyrics-tag");

    expect(tagged.map((s) => s.name)).toEqual(["verse1", "chorus1", "verse2", "chorus2"]);
    expect(tagged[0]!.t0).toBe(0);
    for (const [k, section] of tagged.slice(1).entries()) {
      expect(section.t0).toBeCloseTo(barAtOrBefore(song.downbeats, phrases[k + 1]![0] + 0.3), 3);
      expect(song.downbeats[section.bar0]!).toBeCloseTo(section.t0, 3);
    }
    expect(tagged.map((s) => s.tag)).toEqual(["[Verse 1]", "[Chorus]", "[Verse 2]", "[Chorus]"]);
    expect(tagged[1]!.lines).toEqual([1, 1]);
    expect(result.sections[0]!.t0).toBe(0);
    expect(result.sections.at(-1)!.t1).toBeCloseTo(song.duration, 3);
    result.sections.slice(1).forEach((s, k) => expect(s.t0).toBeCloseTo(result.sections[k]!.t1, 6));
    for (const s of result.sections.filter((x) => x.source === "heuristic")) {
      expect(s.unconfirmed).toBe(true);
      expect(s.vocals).toBeLessThan(0.15);
    }
  });

  it("counts a first word just before a bar line as on it", () => {
    const beat = song.beats[20]! - song.beats[19]!;
    const bar = song.downbeats[5]!;
    expect(snapStart(bar - 0.05 * beat, song.downbeats, song.beats)).toBe(bar);
    expect(snapStart(bar - 0.3 * beat, song.downbeats, song.beats)).toBe(song.downbeats[4]!);
  });

  it("names a no-vocal stretch with an empty tag", () => {
    const sheet = TAGGED.replace("[Verse 2]", "[Instrumental]\n[Verse 2]");
    const words = phraseWords(phrases);
    const result = buildSections(sectionsInput(song, sheet, words));
    const instrumental = result.sections.find((s) => s.tag === "[Instrumental]");
    expect(instrumental).toMatchObject({ name: "inst1", source: "lyrics-tag" });
    expect(instrumental!.t1).toBeCloseTo(barAtOrBefore(song.downbeats, phrases[2]![0]), 3);
  });

  it("gives an untagged sheet one unconfirmed section", () => {
    const result = buildSections(sectionsInput(song, UNTAGGED, phraseWords(phrases)));
    expect(result.from).toBe("heuristic");
    expect(result.sections).toHaveLength(1);
    expect(result.sections[0]).toMatchObject({ t0: 0, t1: 40, source: "heuristic", unconfirmed: true, bar0: -1, energy: 1 });
  });

  it("replaces every section with the manual override", () => {
    const words = phraseWords(phrases);
    const input = { ...sectionsInput(song, TAGGED, words), override: [{ name: "verse1", bar: 1 }, { name: "chorus1", line: 1 }, { name: "outro", t0: 35.1 }] };
    const result = buildSections(input);
    expect(result.from).toBe("override");
    expect(result.sections.map((s) => [s.name, s.source])).toEqual([["intro", "set"], ["verse1", "set"], ["chorus1", "set"], ["outro", "set"]]);
    expect(result.sections[1]!.t0).toBeCloseTo(song.downbeats[1]!, 3);
    expect(result.sections[2]!.t0).toBeCloseTo(barAtOrBefore(song.downbeats, 12), 3);
    const nearest = song.downbeats.reduce((best, d) => (Math.abs(d - 35.1) < Math.abs(best - 35.1) ? d : best));
    expect(result.sections[3]!.t0).toBeCloseTo(nearest, 3);
    expect(() => parseOverride([{ name: "x", bar: 999 }], input)).toThrow(/bar 999 is outside/);
    expect(() => parseOverride([{ name: "x", line: 9 }], input)).toThrow(/lyric line 9 \(counted from 0\) has no aligned word/);
  });

  it("names the sections from the tags again, with a note, when the manual sections no longer fit", () => {
    const words = phraseWords(phrases);
    const tagged = buildSections(sectionsInput(song, TAGGED, words));
    const result = buildSections({ ...sectionsInput(song, TAGGED, words), override: [{ name: "verse1", bar: 999 }] });
    expect(result.from).toBe(tagged.from);
    expect(result.sections).toEqual(tagged.sections);
    expect(result.notes[0]).toMatch(/^the manual sections were not used \(sections: bar 999 is outside .*\): set them again with set_sections$/u);
  });
});
