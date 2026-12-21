import { describe, expect, it } from "vitest";
import type { LyricFrameProbe } from "../remotion/lyric-video/types.js";
import { engineInfo, gateFrame, layerCheck, lyricGate, lyricOnsets, middleFrame, missingMedia, missingMediaNames } from "./probes.js";

function probe(frame: number, drawn: string[], layers: string[] = [], missing: string[] = []): LyricFrameProbe {
  return { frame, t: frame / 24, drawn, layers: { count: layers.length, layers }, missing };
}

const LINES = [
  { line: 0, kind: "lyric", tokens: [{ txt: "Hello", t0: 1.0, t1: 1.4 }, { txt: "world", t0: 1.5, t1: 1.52 }] },
  { line: null, kind: "adlib", tokens: [{ txt: "yeah", t0: 3.0, t1: 3.4 }] },
  { line: 1, tokens: [{ txt: "again", t0: 4.0, t1: 6.0 }] },
];

describe("lyric video probes", () => {
  it("checks each sung token at its gate frame", () => {
    expect(gateFrame({ txt: "Hello", t0: 1.0, t1: 1.4 }, 24)).toBe(27);
    expect(gateFrame({ txt: "world", t0: 1.5, t1: 1.52 }, 24)).toBe(37);
    expect(gateFrame({ txt: "again", t0: 4.0, t1: 6.0 }, 24)).toBe(99);
    const probes = [probe(27, ["1.00"]), probe(37, ["1.00"]), probe(99, ["4.00"])];
    const result = lyricGate(LINES, probes, 24);
    expect(result).toMatchObject({ checked: 3, passed: 2, ok: false, gate: "2/3" });
    expect(result.failures).toEqual([{ line: 0, index: 1, txt: "world", t0: 1.5, frame: 37, key: "1.50", drawn: false }]);
    expect(lyricGate(LINES, [probe(27, ["1.00"])], 24).failures.map((f) => f.drawn)).toEqual([null, null]);
  });

  it("finds the first frame that drew each sung token, whatever order the probes came in", () => {
    const probes = [probe(40, ["1.00", "1.50"]), probe(25, ["1.00"]), probe(24, []), probe(37, ["1.00", "1.50", "3.00"])];
    expect(lyricOnsets(LINES, probes)).toEqual([
      { line: 0, index: 0, txt: "Hello", t0: 1.0, frame: 25 },
      { line: 0, index: 1, txt: "world", t0: 1.5, frame: 37 },
      { line: 1, index: 0, txt: "again", t0: 4.0, frame: null },
    ]);
  });

  it("counts the layers at each shot's middle frame", () => {
    const shots = [{ id: "s001", t0: 0, t1: 3 }, { id: "s002", t0: 3, t1: 6 }];
    const probes = [probe(36, [], ["media", "lyric", "chrome"]), probe(108, [], ["media", "chrome"])];
    const result = layerCheck(shots, probes, 24);
    expect(result).toMatchObject({ rule: 3, checked: 2, passed: 1 });
    expect(result.failing).toEqual([{ shot: "s002", frame: 108, count: 2, layers: ["media", "chrome"], ok: false }]);
  });

  it("names missing files and the frames that asked for them", () => {
    const info = { missingMedia: [{ src: "http://h/p/plates/grad-c.jpg", why: "plate 'grad-c'" }], pageMissing: ["asset:edl.js"] };
    const probes = [probe(10, []), probe(170, [], [], ["http://h/p/plates/grad-c.jpg"])];
    expect(missingMedia(probes, info)).toEqual({
      files: [{ src: "http://h/p/plates/grad-c.jpg", why: "plate 'grad-c'" }, { src: "asset:edl.js", why: "a data script did not load" }],
      frames: [{ frame: 170, t: 170 / 24, missing: ["http://h/p/plates/grad-c.jpg"] }],
    });
  });

  it("names missing media by its path in the project, once each", () => {
    const url = "http://localhost:3000/lyric-video-r1/engine/plates/grad-c.jpg";
    expect(missingMediaNames({
      files: [{ src: url, why: "plate 'grad-c'" }, { src: "clip:s001-1", why: "used by the EDL but not in window.CLIPS" }],
      frames: [{ frame: 170, t: 170 / 24, missing: [url, "http://localhost:3000/lyric-video-r1/engine/clips/s002-1/f00004.jpg"] }],
    })).toEqual([
      "plates/grad-c.jpg (plate 'grad-c')",
      "clip:s001-1 (used by the EDL but not in window.CLIPS)",
      "clips/s002-1/f00004.jpg",
    ]);
    expect(middleFrame({ id: "s001", t0: 0, t1: 3 }, 24)).toBe(36);
  });

  it("reads the engine's info with safe defaults", () => {
    expect(engineInfo(null)).toMatchObject({ ready: false, fontsFailed: [], deviceWarnings: [], shotsRenderer: null, tokens: 0 });
    expect(engineInfo({ ready: true, deviceWarnings: ["s003: unknown device kind 'x'"], tokens: 6, shotsRenderer: "devices-v1" }))
      .toMatchObject({ ready: true, deviceWarnings: ["s003: unknown device kind 'x'"], tokens: 6, shotsRenderer: "devices-v1" });
  });
});
