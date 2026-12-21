import { describe, expect, it } from "vitest";
import { roundTo } from "../song/dsp.js";
import type { EngineAnalysis, EngineSource } from "./export.js";
import { exportEngineProject } from "./export.js";
import type { BoardDocument, BoardShot } from "./model.js";
import { boardDocumentSchema } from "./model.js";
import { loadEngineFonts } from "./stage.js";
import { demoBoard, demoDisplay, demoEngineAnalysis, demoPlateSources } from "./test-analysis.js";

interface EdlSegment {
  t0: number;
  clip: string;
  in: number;
}

interface ClipEntry {
  n: number;
  fps: number;
  dir: string;
}

type EdlEntry = { segs: EdlSegment[] } | { plate: string };

interface EngineFrame {
  clip: string;
  raw: number;
  index: number;
}

const VIDEO_A = "0199a000-0000-7000-8000-00000000000a";
const VIDEO_B = "0199a000-0000-7000-8000-00000000000b";
const IMAGE = "0199a000-0000-7000-8000-00000000000c";
const BPM = 124;
const BEATS = Array.from({ length: 8 }, (_, i) => roundTo(0.25 + (i * 60) / BPM, 4));

function scriptValue<T>(script: string | undefined, name: string): T {
  const first = (script ?? "").split("\n")[0]!;
  const prefix = `window.${name} = `;
  expect(first.startsWith(prefix)).toBe(true);
  return JSON.parse(first.slice(prefix.length, -1)) as T;
}

function engineFrame(entry: { segs: EdlSegment[] }, clips: Record<string, ClipEntry>, t: number): EngineFrame {
  const segment = entry.segs.filter((seg) => seg.t0 <= t + 1e-6).pop() ?? entry.segs[0]!;
  const clip = clips[segment.clip]!;
  const raw = Math.floor(((segment.in || 0) + (t - segment.t0)) * (clip.fps || 24) + 1e-6);
  return { clip: segment.clip, raw, index: Math.min(clip.n - 1, Math.max(0, raw)) };
}

function beatAnalysis(duration: number): EngineAnalysis {
  return {
    beats: { duration, beats: BEATS, downbeats: BEATS.filter((_, i) => i % 4 === 0), sections: [{ name: "verse1", t0: 0, t1: duration }] },
    words: { words: [], lines: [] },
  };
}

function segmentBoard(fps: number): BoardDocument {
  return boardDocumentSchema.parse({
    version: 1,
    songArtifactId: "song",
    fps,
    size: { width: 1080, height: 1920 },
    look: {},
    shots: [
      { id: "s001", t0: 0, t1: BEATS[0], source: { kind: "none" } },
      {
        id: "s002",
        t0: BEATS[0],
        t1: BEATS[3],
        source: {
          kind: "video",
          segments: [
            { at: BEATS[0], artifactId: VIDEO_A, inSeconds: 3 },
            { at: BEATS[1], artifactId: VIDEO_B, inSeconds: 10, crop: { x: 0.25, y: 0, w: 0.5, h: 1 } },
            { at: BEATS[2], artifactId: VIDEO_A, inSeconds: 20 },
          ],
        },
      },
      { id: "s003", t0: BEATS[3], t1: 4, source: { kind: "image", artifactId: IMAGE } },
    ],
  });
}

function segmentSources(): Map<string, EngineSource> {
  return new Map<string, EngineSource>([
    [VIDEO_A, { kind: "video", path: "/media/a.mp4" }],
    [VIDEO_B, { kind: "video", path: "/media/b.mov" }],
    [IMAGE, { kind: "image", path: "/media/c.png" }],
  ]);
}

describe("exportEngineProject", () => {
  for (const fps of [24, 30]) {
    it(`lands the engine's frame index on the first extracted frame of each segment at ${fps} fps`, () => {
      const exported = exportEngineProject(segmentBoard(fps), beatAnalysis(4), segmentSources());
      const edl = scriptValue<Record<string, EdlEntry>>(exported.scripts["edl.js"], "EDL");
      const clips = scriptValue<Record<string, ClipEntry>>(exported.scripts["clips.js"], "CLIPS");
      const entry = edl.s002 as { segs: EdlSegment[] };
      const firsts = [0, 1, 2].map((i) => Math.ceil(BEATS[i]! * fps - 1e-9));
      const nexts = [firsts[1]!, firsts[2]!, Math.ceil(BEATS[3]! * fps - 1e-9)];

      expect(entry.segs.map((seg) => [seg.clip, seg.in])).toEqual([["s002-1", 0], ["s002-2", 0], ["s002-3", 0]]);
      expect(exported.media.clips.map((job) => [job.name, job.artifactId, job.inSeconds, job.firstFrame, job.needed, job.frames])).toEqual([
        ["s002-1", VIDEO_A, 3, firsts[0], nexts[0]! - firsts[0]!, nexts[0]! - firsts[0]! + 2],
        ["s002-2", VIDEO_B, 10, firsts[1], nexts[1]! - firsts[1]!, nexts[1]! - firsts[1]! + 2],
        ["s002-3", VIDEO_A, 20, firsts[2], nexts[2]! - firsts[2]!, nexts[2]! - firsts[2]! + 2],
      ]);
      expect(exported.media.clips.map((job) => [job.file, job.crop, job.fps, job.width, job.height, job.dir])).toEqual([
        ["/media/a.mp4", null, fps, 1080, 1920, "clips/s002-1"],
        ["/media/b.mov", { x: 0.25, y: 0, w: 0.5, h: 1 }, fps, 1080, 1920, "clips/s002-2"],
        ["/media/a.mp4", null, fps, 1080, 1920, "clips/s002-3"],
      ]);
      expect(clips["s002-2"]).toEqual({ n: nexts[1]! - firsts[1]! + 2, fps, dir: "clips/s002-2" });

      for (const [i, first] of firsts.entries()) {
        expect(engineFrame(entry, clips, first / fps)).toEqual({ clip: `s002-${i + 1}`, raw: 0, index: 0 });
        for (let k = first; k < nexts[i]!; k += 1) {
          const frame = engineFrame(entry, clips, k / fps);
          expect(frame).toEqual({ clip: `s002-${i + 1}`, raw: k - first, index: k - first });
          expect(frame.raw).toBeLessThan(clips[frame.clip]!.n);
        }
      }
      expect(firsts[1]! / fps).toBeGreaterThan(BEATS[1]! - 1 / fps);
    });
  }

  it("writes every data script, the empty stubs and the shots without their sources", () => {
    const exported = exportEngineProject(segmentBoard(30), beatAnalysis(4), segmentSources(), { title: "Night Drive" });
    const names = ["project", "beats", "lyrics", "hits", "spectrum", "clips", "plates", "tracks", "fx", "shots", "edl"];

    expect(Object.keys(exported.scripts).sort()).toEqual([...names.map((name) => `${name}.js`), ...names.map((name) => `assets/${name}.js`), "common.js", "scenes.js", "ch/_index.js"].sort());
    expect(Object.entries(exported.scripts).filter(([, text]) => text === "").map(([path]) => path).sort()).toEqual(
      [...names.map((name) => `assets/${name}.js`), "common.js", "scenes.js", "ch/_index.js", "spectrum.js", "tracks.js", "fx.js", "hits.js"].sort(),
    );
    expect(exported.scripts["shots.js"]!.endsWith("window.SHOTLIST = window.SHOTS;\n")).toBe(true);
    const shots = scriptValue<{ duration: number; shots: BoardShot[] }>(exported.scripts["shots.js"], "SHOTS");
    expect(shots.duration).toBe(4);
    expect(shots.shots.map((shot) => shot.id)).toEqual(["s001", "s002", "s003"]);
    expect(shots.shots.some((shot) => "source" in shot)).toBe(false);
    expect(scriptValue(exported.scripts["project.js"], "PROJECT")).toEqual({
      name: "lyric-video",
      title: "Night Drive",
      fps: 30,
      size: [1080, 1920],
      look: { mode: "native" },
      font_files: [],
    });
    expect(exported.unresolved).toEqual([]);
    expect(exported.warnings).toEqual([]);
  });

  it("makes a plate of each image, shared by the shots that use it, and leaves shots with no source out of the EDL", () => {
    const board = segmentBoard(24);
    board.shots[0]!.source = { kind: "image", artifactId: IMAGE };
    delete board.shots[1]!.source;
    const exported = exportEngineProject(board, beatAnalysis(4), segmentSources());

    expect(scriptValue(exported.scripts["edl.js"], "EDL")).toEqual({ s001: { plate: "img-1" }, s003: { plate: "img-1" } });
    expect(scriptValue(exported.scripts["plates.js"], "PLATES")).toEqual({ "img-1": { file: "plates/img-1.jpg", boxes: {}, depth: false } });
    expect(scriptValue(exported.scripts["clips.js"], "CLIPS")).toEqual({});
    expect(exported.media).toEqual({
      clips: [],
      plates: [{ name: "img-1", artifactId: IMAGE, file: "/media/c.png", path: "plates/img-1.jpg" }],
      fonts: [],
    });
  });

  it("names a source it has no file for, keeps it in the EDL so the engine reports it, and plans no media for it", () => {
    const sources = segmentSources();
    sources.delete(VIDEO_B);
    sources.set(IMAGE, { kind: "video", path: "/media/c.mp4" });
    const exported = exportEngineProject(segmentBoard(24), beatAnalysis(4), sources);

    expect(exported.unresolved).toEqual([
      { shot: "s002", artifactId: VIDEO_B, problem: `${VIDEO_B} has no video file to stage` },
      { shot: "s003", artifactId: IMAGE, problem: `${IMAGE} is a video, not an image` },
    ]);
    const edl = scriptValue<Record<string, EdlEntry>>(exported.scripts["edl.js"], "EDL");
    expect((edl.s002 as { segs: EdlSegment[] }).segs.map((seg) => seg.clip)).toEqual(["s002-1", "s002-2", "s002-3"]);
    expect(edl.s003).toEqual({ plate: "img-1" });
    expect(Object.keys(scriptValue<Record<string, ClipEntry>>(exported.scripts["clips.js"], "CLIPS"))).toEqual(["s002-1", "s002-3"]);
    expect(exported.media.clips.map((job) => job.name)).toEqual(["s002-1", "s002-3"]);
    expect(exported.media.plates).toEqual([]);
  });

  it("sorts segments, and leaves out a segment that gets no frame", () => {
    const board = segmentBoard(24);
    board.shots[1]!.source = {
      kind: "video",
      segments: [
        { at: BEATS[1]!, artifactId: VIDEO_A, inSeconds: 5 },
        { at: BEATS[0]!, artifactId: VIDEO_A, inSeconds: 1 },
        { at: BEATS[1]! + 0.01, artifactId: VIDEO_B, inSeconds: 9 },
      ],
    };
    const exported = exportEngineProject(board, beatAnalysis(4), segmentSources());
    const edl = scriptValue<Record<string, EdlEntry>>(exported.scripts["edl.js"], "EDL");

    expect((edl.s002 as { segs: EdlSegment[] }).segs.map((seg) => seg.clip)).toEqual(["s002-1", "s002-3"]);
    expect(exported.media.clips.map((job) => [job.name, job.inSeconds])).toEqual([["s002-1", 1], ["s002-3", 9]]);
    expect(exported.warnings).toEqual([`s002-2: the segment at ${BEATS[1]!.toFixed(3)} s has no frame at 24 fps and is left out`]);
  });

  it("refuses shot ids that cannot name a folder, and ids used twice", () => {
    const board = segmentBoard(24);
    board.shots[1]!.id = "../s002";
    expect(() => exportEngineProject(board, beatAnalysis(4), segmentSources())).toThrow('shot id "../s002" cannot name engine media');
    board.shots[1]!.id = "s001";
    expect(() => exportEngineProject(board, beatAnalysis(4), segmentSources())).toThrow("shot id s001 is used twice");
    expect(boardDocumentSchema.safeParse({ ...segmentBoard(24), shots: [{ id: "a/b", t0: 0, t1: 4 }] }).success).toBe(false);
  });

  it("converts the demo analysis: beats with tempo, words and levels, hits in the engine's form, and the display lyrics", () => {
    const exported = exportEngineProject(demoBoard(), demoEngineAnalysis(), demoPlateSources());
    const beats = scriptValue<Record<string, unknown>>(exported.scripts["beats.js"], "BEATS");

    expect(beats).toMatchObject({
      duration: 8,
      bpm: 120,
      tempo_start: 120,
      tempo_end: 120,
      tempo: [{ t: 0, bpm: 120 }],
      sections_t: [0, 3, 6],
      lines: ["Hello slop world.", "Render every word!"],
      rms24: [],
    });
    expect((beats.sections as unknown[])[2]).toEqual({ name: "chorus", t0: 6, t1: 8, energy: 0.9 });
    expect((beats.words as unknown[])[0]).toEqual({ w: "hello", line: 0, t0: 1, t1: 1.4, s: 0.99 });
    const hits = scriptValue<Record<string, unknown>>(exported.scripts["hits.js"], "HITS");
    expect(hits).toMatchObject({
      fps: 24,
      duration: 8,
      impact: [{ t: 6, s: 0.9 }],
      impact_all: [{ t: 6, s: 0.9 }],
      riser: [[5, 6]],
      ride: [[5, 6]],
      fill: [[5.5, 6]],
      vox_on: [1, 4],
    });
    expect(hits.kick_s).toEqual(Array.from({ length: 16 }, () => 1));
    expect(Object.keys(hits.env as object).sort()).toEqual(["bass", "drums", "vocals"]);
    expect(scriptValue(exported.scripts["lyrics.js"], "LYR")).toEqual(demoDisplay());
  });

  it("builds the lyrics from the sung words when there is no display sheet", () => {
    const analysis = { ...demoEngineAnalysis(), display: null, hits: null };
    const exported = exportEngineProject(demoBoard(), analysis, demoPlateSources());
    const lines = scriptValue<Array<{ line: number; text: string; t0: number; t1: number; tokens: unknown[] }>>(exported.scripts["lyrics.js"], "LYR");

    expect(lines.map((line) => [line.line, line.text, line.t0, line.t1])).toEqual([[0, "Hello slop world.", 1, 2.6], [1, "Render every word!", 4, 5.8]]);
    expect(lines[1]!.tokens).toEqual([
      { txt: "render", t0: 4, t1: 4.4, st: "", n: 1 },
      { txt: "every", t0: 4.5, t1: 4.9, st: "", n: 1 },
      { txt: "word", t0: 5, t1: 5.8, st: "", n: 1 },
    ]);
    expect(exported.scripts["hits.js"]).toBe("");
  });

  it("adds a covering face when the display has letters the lyric face lacks", async () => {
    const board = demoBoard();
    const fonts = await loadEngineFonts(board);
    const latin = exportEngineProject(board, demoEngineAnalysis(), demoPlateSources(), { fonts });
    expect(scriptValue(latin.scripts["project.js"], "PROJECT")).toMatchObject({ look: { fonts: { lyric: "Space Grotesk" } }, font_files: [] });
    expect(latin.media.fonts).toEqual([]);

    const display = demoDisplay();
    display[1]!.tokens[0]!.txt = "สวัสดี";
    const thai = exportEngineProject(board, { ...demoEngineAnalysis(), display }, demoPlateSources(), { fonts });
    const project = scriptValue<{ look: { fonts: Record<string, string> }; font_files: unknown[] }>(thai.scripts["project.js"], "PROJECT");
    expect(project.look.fonts.lyric).toBe('"Space Grotesk", "Noto Sans Thai"');
    expect(project.font_files).toEqual([
      { family: "Noto Sans Thai", file: "fonts/noto-sans-thai-500-thai.woff2", weight: "500", style: "normal", project: true },
      { family: "Noto Sans Thai", file: "fonts/noto-sans-thai-500-latin.woff2", weight: "500", style: "normal", project: true },
      { family: "Noto Sans Thai", file: "fonts/noto-sans-thai-800-thai.woff2", weight: "800", style: "normal", project: true },
      { family: "Noto Sans Thai", file: "fonts/noto-sans-thai-800-latin.woff2", weight: "800", style: "normal", project: true },
    ]);
    expect(thai.media.fonts.map((job) => job.path)).toEqual(project.font_files.map((file) => (file as { file: string }).file));
    expect(thai.warnings).toEqual([]);

    display[1]!.tokens[1]!.txt = "Привет";
    display[1]!.tokens[2]!.txt = "漢字";
    const mixed = exportEngineProject(board, { ...demoEngineAnalysis(), display }, demoPlateSources(), { fonts });
    expect(scriptValue<{ look: { fonts: Record<string, string> } }>(mixed.scripts["project.js"], "PROJECT").look.fonts.lyric).toBe('"Space Grotesk", "Noto Sans Thai", "Montserrat"');
    expect(mixed.warnings).toEqual(["no bundled face draws 字 (U+5B57), 漢 (U+6F22) in the lyrics: the browser falls back to a system font for them"]);
  });

  it("leaves the fonts alone when the lyric family is not one of the engine's faces", async () => {
    const board = demoBoard();
    board.look.fonts = { lyric: "Comic Example" };
    const display = demoDisplay();
    display[0]!.tokens[0]!.txt = "สวัสดี";
    const exported = exportEngineProject(board, { ...demoEngineAnalysis(), display }, demoPlateSources(), { fonts: await loadEngineFonts(board) });

    expect(scriptValue(exported.scripts["project.js"], "PROJECT")).toMatchObject({ look: { fonts: { lyric: "Comic Example" } }, font_files: [] });
  });
});
