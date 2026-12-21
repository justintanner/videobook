import { readFileSync } from "node:fs";
import { join } from "node:path";
import { roundTo, searchSorted } from "../song/dsp.js";
import type { DisplayLine } from "../song/display.js";
import type { EngineAnalysis, EngineSource } from "./export.js";
import type { BoardAnalysis, BoardDocument, BoardLine, BoardShot } from "./model.js";
import { DEMO_PROJECT_DIR } from "./test-demo-project.js";

interface SyntheticWord {
  i: number;
  w: string;
  line: number;
  t0: number;
  t1: number;
  conf: number;
  src: "manual";
}

const SONG3_SECTIONS: ReadonlyArray<readonly [string, number, number]> = [
  ["intro", 0, 10],
  ["verse1", 10, 38],
  ["pre1", 38, 46],
  ["chorus1", 46, 68],
  ["verse2", 68, 92],
  ["pre2", 92, 100],
  ["chorus2", 100, 122],
  ["bridge", 122, 136],
  ["chorus3", 136, 164],
  ["outro", 164, 180],
];

const VERSE_WORDS = ["robots", "walk", "the", "line", "tonight", "again", "under", "lights"];

export const SONG3_DURATION = 180;

function readDemoJson(name: string): unknown {
  return JSON.parse(readFileSync(join(DEMO_PROJECT_DIR, "analysis", name), "utf8")) as unknown;
}

export function demoAnalysis(): BoardAnalysis {
  return { beats: readDemoJson("beats.json"), words: readDemoJson("words.json") } as BoardAnalysis;
}

export function demoDisplay(): DisplayLine[] {
  const text = readFileSync(join(DEMO_PROJECT_DIR, "engine", "lyrics.js"), "utf8");
  return JSON.parse(text.replace(/^window\.LYR\s*=\s*/, "").replace(/;\s*$/, "")) as DisplayLine[];
}

export function demoEngineAnalysis(): EngineAnalysis {
  return {
    beats: readDemoJson("beats.json"),
    words: readDemoJson("words.json"),
    hits: readDemoJson("hits.json"),
    display: demoDisplay(),
  } as EngineAnalysis;
}

export function demoSongAnalysisDocument(songArtifactId: string): Record<string, unknown> {
  const analysis = demoEngineAnalysis();
  return {
    version: 1,
    analyzer: "demo-fixture",
    audio: { artifactId: songArtifactId, sourceHash: "fixture", duration: analysis.beats.duration },
    stems: "mix",
    ...analysis,
    earCheck: null,
    correctionsRevision: 0,
  };
}

const DEMO_SHOT_FIELDS = ["id", "t0", "t1", "section", "lines", "lead_on_screen", "framing", "camera", "type", "devices", "transition_in"] as const;

const DEMO_PLATES = ["grad-a", "grad-b", "grad-c"] as const;

export function demoPlateSources(): Map<string, EngineSource> {
  return new Map(DEMO_PLATES.map((name) => [name, { kind: "image", path: join(DEMO_PROJECT_DIR, "plates", `${name}.jpg`) }]));
}

export function demoBoard(size: BoardDocument["size"] = { width: 1920, height: 1080 }, fps = 24): BoardDocument {
  const board = JSON.parse(readFileSync(join(DEMO_PROJECT_DIR, "board", "shots.json"), "utf8")) as { shots: Array<Record<string, unknown>> };
  const shots = board.shots.map((shot, index): BoardShot => ({
    ...(Object.fromEntries(DEMO_SHOT_FIELDS.filter((field) => shot[field] !== null && shot[field] !== undefined).map((field) => [field, shot[field]])) as BoardShot),
    source: { kind: "image", artifactId: DEMO_PLATES[index]! },
  }));
  return { version: 1, songArtifactId: "demo-song", fps, size, look: { accent: "#D97757", fonts: { lyric: "Space Grotesk" } }, shots };
}

function beatGrid(duration: number, bpm0 = 120, bpm1 = 124, offset = 0.25): number[] {
  const beats: number[] = [];
  let t = offset;
  while (t < duration - 0.05) {
    beats.push(roundTo(t, 4));
    const bpm = bpm0 + ((bpm1 - bpm0) * t) / duration;
    t += 60 / bpm;
  }
  return beats;
}

export function song3Analysis(): BoardAnalysis {
  const beats = beatGrid(SONG3_DURATION);
  const words: SyntheticWord[] = [];
  const lines: BoardLine[] = [];
  for (let line = 0; line < 39; line++) {
    const t = beats[searchSorted(beats, 3.0 + line * 4.6, "left")]! + 0.02;
    const lineWords = Array.from({ length: 6 }, (_, m): SyntheticWord => ({
      i: words.length + m,
      w: VERSE_WORDS[(m + line) % 8]!,
      line,
      t0: roundTo(t + m * 0.3, 3),
      t1: roundTo(t + m * 0.3 + 0.24, 3),
      conf: 0.9,
      src: "manual",
    }));
    words.push(...lineWords);
    lines.push({ line, text: lineWords.map((w) => w.w).join(" ") });
  }
  return {
    beats: {
      duration: SONG3_DURATION,
      beats,
      downbeats: beats.filter((_, i) => i % 4 === 1),
      sections: SONG3_SECTIONS.map(([name, t0, t1]) => ({ name, t0, t1 })),
    },
    words: { words, lines },
  };
}
