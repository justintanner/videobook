import { describe, expect, it } from "vitest";
import type { LyricFrameProbe } from "../remotion/lyric-video/types.js";
import type { CheckInput } from "./check.js";
import { checkPlan, checkReport, checkSheetLayout, checkTileLabel } from "./check.js";
import type { BoardDocument } from "./model.js";
import type { GateLine } from "./probes.js";

const FPS = 24;

const BOARD: BoardDocument = {
  version: 1,
  songArtifactId: "song",
  fps: FPS,
  size: { width: 360, height: 640 },
  look: {},
  shots: [
    { id: "s001", t0: 0, t1: 3 },
    { id: "s002", t0: 3, t1: 6 },
    { id: "s003", t0: 6, t1: 8 },
  ],
};

const LINES: GateLine[] = [
  { line: 0, kind: "lyric", tokens: [{ txt: "Hello", t0: 1, t1: 1.4 }, { txt: "world", t0: 1.5, t1: 1.6 }] },
  { line: null, kind: "adlib", tokens: [{ txt: "yeah", t0: 5, t1: 5.2 }] },
  { line: 1, kind: "lyric", tokens: [{ txt: "Render", t0: 4, t1: 4.2 }] },
];

const LAYERS = ["media", "annotation", "lyric", "chrome"];

function probe(frame: number, drawn: string[], layers: string[] = LAYERS, missing: string[] = []): LyricFrameProbe {
  return { frame, t: frame / FPS, drawn, layers: { count: layers.length, layers }, missing };
}

function cleanInput(): CheckInput {
  const plan = checkPlan(BOARD, LINES);
  return {
    board: BOARD,
    lines: LINES,
    plan,
    probes: [probe(27, ["1.00"]), probe(36, ["1.00", "1.50"]), probe(38, ["1.50"]), probe(99, ["4.00"]), probe(108, ["4.00"]), probe(168, [])],
    info: { ready: true, deviceWarnings: [], deviceErrors: ["plan: Cannot read properties of undefined (reading 'treat')"], fontsFailed: [], missingMedia: [] },
    warnings: [],
    unresolved: [],
    shortClips: [],
  };
}

describe("lyric video check", () => {
  it("draws each shot's middle frame and each sung token's gate frame once, in order", () => {
    const plan = checkPlan(BOARD, LINES);
    expect(plan.shots).toEqual([
      { id: "s001", t0: 0, t1: 3, frame: 36, t: 1.5 },
      { id: "s002", t0: 3, t1: 6, frame: 108, t: 4.5 },
      { id: "s003", t0: 6, t1: 8, frame: 168, t: 7 },
    ]);
    expect(plan.frames).toEqual([27, 36, 38, 99, 108, 168]);
    expect(checkPlan(BOARD, [{ line: 0, tokens: [{ txt: "mid", t0: 1.4, t1: 1.6 }] }]).frames).toEqual([36, 108, 168]);
  });

  it("passes a clean board, leaving out the engine's boot-order quirk", () => {
    const report = checkReport(cleanInput());
    expect(report).toEqual({
      ok: true,
      lyric_gate: "3/3",
      not_on_screen: [],
      warnings: [],
      errors: [],
      missing_media: [],
      fonts_failed: [],
      layer_rule: 3,
      shots: [
        { id: "s001", t0: 0, t1: 3, t: 1.5, layers: 4, layer_names: LAYERS },
        { id: "s002", t0: 3, t1: 6, t: 4.5, layers: 4, layer_names: LAYERS },
        { id: "s003", t0: 6, t1: 8, t: 7, layers: 4, layer_names: LAYERS },
      ],
    });
  });

  it("names each problem: device warnings and errors, unresolved sources, short footage, thin frames, missing media, fonts and unsung tokens", () => {
    const input = cleanInput();
    const report = checkReport({
      ...input,
      probes: [...input.probes.filter((entry) => entry.frame !== 99 && entry.frame !== 168), probe(99, []), probe(168, [], ["chrome", "graphic"], ["http://127.0.0.1:3000/lyric-video-check-1/engine/plates/img-1.jpg"])],
      info: {
        ready: true,
        deviceWarnings: ["s003: unknown device kind 'nope' (see engine/DEVICES.md for the list)"],
        deviceErrors: ["s002: draw: boom", "plan: Cannot read properties of undefined (reading 'treat')"],
        fontsFailed: ["fonts/x.woff2"],
        missingMedia: [{ src: "http://127.0.0.1:3000/lyric-video-check-1/engine/plates/img-1.jpg", why: "plate 'img-1'" }],
      },
      warnings: ["no bundled face draws ☃"],
      unresolved: [{ shot: "s003", artifactId: "gone", problem: "gone has no image file to stage" }],
      shortClips: [{ clip: "s001-1", planned: 74, extracted: 40 }],
    });
    expect(report.ok).toBe(false);
    expect(report.lyric_gate).toBe("2/3");
    expect(report.not_on_screen).toEqual([{ txt: "Render", line: 1, t0: 4 }]);
    expect(report.warnings).toEqual([
      "s003: unknown device kind 'nope' (see engine/DEVICES.md for the list)",
      "no bundled face draws ☃",
      "s003: gone has no image file to stage",
      "s001-1: the footage ends before the segment does (it needs 74 frames); its last frame is held",
      "s003: 2 layers at its middle frame (7.00 s); a frame needs at least 3",
    ]);
    expect(report.errors).toEqual(["s002: draw: boom"]);
    expect(report.missing_media).toEqual(["plates/img-1.jpg (plate 'img-1')"]);
    expect(report.fonts_failed).toEqual(["fonts/x.woff2"]);
    expect(report.shots[2]).toMatchObject({ id: "s003", layers: 2, layer_names: ["chrome", "graphic"] });
  });

  it("fails a check whose engine never reported ready", () => {
    const report = checkReport({ ...cleanInput(), info: null });
    expect(report.ok).toBe(false);
    expect(report.errors).toEqual(["the lyric engine did not finish booting"]);
  });

  it("fits a tile per shot on a sheet about 1920 px wide that stays readable for long songs", () => {
    expect(checkSheetLayout(3, { width: 1080, height: 1920 })).toEqual({ columns: 3, tileWidth: 360, tileHeight: 640 });
    expect(checkSheetLayout(11, { width: 1080, height: 1920 })).toEqual({ columns: 8, tileWidth: 234, tileHeight: 416 });
    expect(checkSheetLayout(85, { width: 1080, height: 1920 })).toEqual({ columns: 13, tileWidth: 142, tileHeight: 252 });
    expect(checkSheetLayout(12, { width: 1920, height: 1080 })).toEqual({ columns: 5, tileWidth: 360, tileHeight: 202 });
    for (const count of [1, 40, 300, 600, 3000]) {
      for (const size of [{ width: 1080, height: 1920 }, { width: 1920, height: 1080 }, { width: 1080, height: 1080 }]) {
        const layout = checkSheetLayout(count, size);
        const rows = Math.ceil(count / layout.columns);
        expect(4 + layout.columns * (layout.tileWidth + 4)).toBeLessThanOrEqual(1920);
        expect(4 + rows * (layout.tileHeight + 4)).toBeLessThanOrEqual(8192);
        expect(layout.tileWidth % 2 + layout.tileHeight % 2).toBe(0);
      }
    }
  });

  it("labels a tile with the shot's id and its frame's time", () => {
    expect(checkTileLabel({ id: "s012", t0: 10, t1: 12.5, frame: 271, t: 271 / 24 })).toBe("s012 11.29");
  });
});
