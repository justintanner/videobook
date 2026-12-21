import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Engine } from "videobook-engine";
import type { SongAnalysisDocument } from "../song/analyze.js";
import { SONG_ANALYZER } from "../song/analyze.js";
import type { SongInputHash } from "../song/components.js";
import { SONG_ANALYSIS_FILE } from "../song/components.js";
import { correctionsHash, readSongCorrections } from "../song/corrections.js";
import { roundTo, searchSorted } from "../song/dsp.js";
import type { DisplayLine } from "../song/display.js";
import type { EngineAnalysis, EngineSource } from "./export.js";
import type { BoardAnalysis, BoardDocument, BoardLine, BoardShot } from "./model.js";
import { songMedia } from "./media.js";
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

export interface DemoSongAnalysisOptions {
  lyricsAssetId?: string;
  untimed?: boolean;
}

async function sheetHash(engine: Engine, artifactId: string): Promise<SongInputHash> {
  const manifest = await engine.files.manifest(artifactId);
  const file = manifest.ok ? manifest.value.files.find((entry) => entry.name === "original.md") : undefined;
  if (!file) throw new Error(`${artifactId} has no original.md`);
  return { artifactId, sourceHash: file.objectHash };
}

export async function writeDemoSongAnalysis(engine: Engine, songArtifactId: string, options: DemoSongAnalysisOptions = {}): Promise<SongAnalysisDocument> {
  const analysis = demoEngineAnalysis();
  const song = await songMedia(engine, songArtifactId);
  const corrections = await readSongCorrections(engine, songArtifactId);
  const lyrics = options.lyricsAssetId ? await sheetHash(engine, options.lyricsAssetId) : null;
  const document = {
    version: 1,
    analyzer: SONG_ANALYZER,
    key: `demo-fixture-${song.songHash}`,
    analyzedAt: new Date().toISOString(),
    audio: { artifactId: songArtifactId, sourceHash: song.songHash, duration: analysis.beats.duration },
    stems: "mix",
    stemAssets: null,
    stemSource: null,
    stemLag: null,
    lyricsAssetId: lyrics?.artifactId ?? null,
    displayAssetId: null,
    inputs: { stems: null, lyrics, display: null, correctionsHash: correctionsHash(corrections) },
    ...analysis,
    ...(options.untimed ? { words: null, display: null } : {}),
    earCheck: null,
    alignment: null,
    sungCheck: null,
    sectionsFrom: "lyrics tags",
    correctionsRevision: corrections.revision,
    notes: [],
  } as unknown as SongAnalysisDocument;
  const written = await engine.files.write(songArtifactId, SONG_ANALYSIS_FILE, JSON.stringify(document));
  if (!written.ok) throw new Error(written.error.message);
  return document;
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
