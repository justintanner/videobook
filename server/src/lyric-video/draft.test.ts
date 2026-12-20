import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { searchSorted } from "../song/dsp.js";
import { auditBoard } from "./audit.js";
import type { PaceName } from "./draft.js";
import { draftBoard, sectionKind } from "./draft.js";
import type { BoardAnalysis, BoardDocument } from "./model.js";
import { boardDocumentSchema, timedWords } from "./model.js";
import { demoAnalysis, song3Analysis, SONG3_DURATION } from "./test-analysis.js";

type ClaudiaCuts = Record<"song3" | "demo", Record<PaceName, number[]>>;

const CLAUDIA = JSON.parse(readFileSync(new URL("./fixtures/claudia-draft-cuts.json", import.meta.url), "utf8")) as ClaudiaCuts;
const PACES: PaceName[] = ["quick", "studio", "director"];
const SONG_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

function cutsOf(board: BoardDocument): number[] {
  return board.shots.slice(1).map((shot) => shot.t0);
}

function nearestDistance(sorted: readonly number[], t: number): number {
  const i = searchSorted(sorted, t, "left");
  return Math.min(...[i - 1, i].filter((j) => j >= 0 && j < sorted.length).map((j) => Math.abs(sorted[j]! - t)));
}

function gateResults(board: BoardDocument, analysis: BoardAnalysis): Record<string, boolean> {
  const audit = auditBoard(board, analysis, { resolveSource: () => null });
  return Object.fromEntries(audit.gates.map((g) => [g.gate, g.ok]));
}

describe("draftBoard", () => {
  it.each(PACES)("cuts song3 and the demo where Claudia's plan_cuts does at the %s pace", (pace) => {
    expect(cutsOf(draftBoard(song3Analysis(), { songArtifactId: SONG_ID, pace }))).toEqual(CLAUDIA.song3[pace]);
    expect(cutsOf(draftBoard(demoAnalysis(), { songArtifactId: SONG_ID, pace }))).toEqual(CLAUDIA.demo[pace]);
  });

  it("puts every cut on a beat, cuts at section boundaries, tiles the song and types every sung word", () => {
    const analysis = song3Analysis();
    const beats = analysis.beats.beats;
    for (const pace of PACES) {
      const board = draftBoard(analysis, { songArtifactId: SONG_ID, pace });
      const cuts = cutsOf(board);
      for (const cut of cuts) expect(nearestDistance(beats, cut)).toBeLessThanOrEqual(0.03);
      for (const section of analysis.beats.sections.slice(1)) {
        const boundary = beats.reduce((best, b) => (Math.abs(b - section.t0) < Math.abs(best - section.t0) ? b : best));
        expect(nearestDistance(cuts, boundary)).toBeLessThanOrEqual(0.028);
      }
      expect(board.shots[0]!.t0).toBe(0);
      expect(board.shots.at(-1)!.t1).toBe(SONG3_DURATION);
      board.shots.slice(1).forEach((shot, i) => expect(shot.t0).toBe(board.shots[i]!.t1));
      for (const word of timedWords(analysis)) {
        const shot = board.shots.find((s) => s.t0 <= word.t0 && word.t0 < s.t1)!;
        expect(shot.type?.map((entry) => entry.line)).toContain(word.line);
      }
      expect(gateResults(board, analysis)).toEqual({ tile: true, cuts: true, words_typed: true, graphics: false, todo: true, sources: false });
    }
  });

  it("gives more shots at each faster pace", () => {
    const counts = PACES.map((pace) => draftBoard(song3Analysis(), { songArtifactId: SONG_ID, pace }).shots.length);
    expect(counts).toEqual([41, 58, 85]);
  });

  it("holds one type mode per line across the shots it runs through", () => {
    const board = draftBoard(song3Analysis(), { songArtifactId: SONG_ID, pace: "director" });
    const modes = new Map<number, Set<string | undefined>>();
    for (const entry of board.shots.flatMap((shot) => shot.type ?? [])) {
      modes.set(entry.line, (modes.get(entry.line) ?? new Set()).add(entry.mode));
    }
    expect([...modes.values()].every((set) => set.size === 1)).toBe(true);
    const sectionOf = (line: number): string | undefined => board.shots.find((shot) => shot.lines?.includes(line))?.section;
    const verseLine = [...modes.keys()].find((line) => sectionOf(line)?.startsWith("verse"))!;
    const chorusLine = [...modes.keys()].find((line) => sectionOf(line)?.startsWith("chorus"))!;
    expect(modes.get(verseLine)).toEqual(new Set(["coverline"]));
    expect(modes.get(chorusLine)).toEqual(new Set(["subtitle"]));
  });

  it("writes a valid board with default fps and size and no sources", () => {
    const board = draftBoard(demoAnalysis(), { songArtifactId: SONG_ID });
    expect(boardDocumentSchema.safeParse(board).success).toBe(true);
    expect(board).toMatchObject({ version: 1, songArtifactId: SONG_ID, fps: 30, size: { width: 1080, height: 1920 }, look: {} });
    expect(board.shots.map((shot) => shot.id)).toEqual(["s001", "s002", "s003"]);
    expect(board.shots.every((shot) => shot.source === undefined && shot.devices?.length === 0)).toBe(true);
    expect(board.shots[0]).toMatchObject({ section: "intro", lines: [0], type: [{ line: 0, mode: "subtitle", text: "Hello slop world." }] });
  });

  it("draws one shot over a song with no sections", () => {
    const analysis = demoAnalysis();
    const board = draftBoard({ ...analysis, beats: { ...analysis.beats, sections: [] } }, { songArtifactId: SONG_ID, pace: "quick" });
    expect(board.shots.map((shot) => [shot.t0, shot.t1, shot.section])).toEqual([[0, 4, "song"], [4, 8, "song"]]);
  });
});

describe("sectionKind", () => {
  it("reads the kind from the section name", () => {
    expect(["intro", "verse2", "prechorus1", "postchorus1", "chorus3", "hook", "bridge", "outro", "middle"].map(sectionKind))
      .toEqual(["intro", "verse", "pre", "post", "chorus", "hook", "bridge", "outro", "other"]);
  });
});
