import { randomUUID } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const DEMO_PROJECT_DIR = fileURLToPath(new URL("../../../tests/fixtures/lyric-video/demo-project", import.meta.url));
export const DEMO_SONG_SECONDS = 8;

const SAMPLE_RATE = 44100;
const BPM = 120;
const DATA_SCRIPTS = ["project", "beats", "lyrics", "hits", "spectrum", "clips", "plates", "tracks", "fx", "shots", "edl"] as const;
const LAYER_SCRIPTS = ["common.js", "scenes.js", "ch/_index.js"] as const;
const NOTES = [220.0, 261.6, 293.7, 329.6, 392.0];

type DataScript = (typeof DATA_SCRIPTS)[number];

interface DemoWord {
  t0: number;
  t1: number;
}

export interface StagedDemoProject {
  name: string;
  dir: string;
  songPath: string;
  remove: () => Promise<void>;
}

async function readFixtureJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(join(DEMO_PROJECT_DIR, path), "utf8")) as unknown;
}

function windowScript(name: string, value: unknown): string {
  return `window.${name} = ${JSON.stringify(value)};\n`;
}

async function dataScripts(): Promise<Record<DataScript, string>> {
  const shots = await readFixtureJson("board/shots.json");
  return {
    project: windowScript("PROJECT", await readFixtureJson("project.json")),
    beats: windowScript("BEATS", await readFixtureJson("analysis/beats.json")),
    lyrics: await readFile(join(DEMO_PROJECT_DIR, "engine", "lyrics.js"), "utf8"),
    hits: windowScript("HITS", await readFixtureJson("analysis/hits.json")),
    spectrum: "",
    clips: "",
    plates: await readFile(join(DEMO_PROJECT_DIR, "engine", "plates.js"), "utf8"),
    tracks: "",
    fx: "",
    shots: `${windowScript("SHOTS", shots)}window.SHOTLIST = window.SHOTS;\n`,
    edl: windowScript("EDL", await readFixtureJson("edit/edl.json")),
  };
}

function demoSongSamples(words: readonly DemoWord[]): Float32Array {
  const n = Math.trunc(SAMPLE_RATE * DEMO_SONG_SECONDS);
  const signal = new Float64Array(n);
  const beat = 60 / BPM;
  const clickLength = Math.trunc(0.03 * SAMPLE_RATE);
  for (let b = 0; b <= Math.trunc(DEMO_SONG_SECONDS / beat); b += 1) {
    const amp = b % 4 === 0 ? 0.55 : 0.3;
    const start = Math.trunc(b * beat * SAMPLE_RATE);
    for (let i = 0; i < clickLength && start + i < n; i += 1) {
      signal[start + i]! += amp * Math.exp(-i / (0.006 * SAMPLE_RATE)) * Math.sin((2 * Math.PI * 1800 * i) / SAMPLE_RATE);
    }
  }
  words.forEach((word, k) => {
    const frequency = NOTES[k % NOTES.length]!;
    const a = Math.trunc(word.t0 * SAMPLE_RATE);
    const z = Math.min(n, Math.trunc(word.t1 * SAMPLE_RATE));
    for (let j = a; j < z; j += 1) {
      const envelope = Math.min(1, (j - a) / (0.02 * SAMPLE_RATE), (z - j) / (0.02 * SAMPLE_RATE));
      signal[j]! += 0.22 * envelope * Math.sin((2 * Math.PI * frequency * (j - a)) / SAMPLE_RATE);
    }
  });
  return Float32Array.from(signal);
}

function stereoWav(samples: Float32Array): Buffer {
  const dataBytes = samples.length * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  samples.forEach((s, i) => {
    const v = Math.trunc(Math.max(-1, Math.min(1, s)) * 32000);
    buf.writeInt16LE(v, 44 + i * 4);
    buf.writeInt16LE(v, 46 + i * 4);
  });
  return buf;
}

async function writeText(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

export async function stageDemoProject(bundleDir: string, name: string = `lyric-video-${randomUUID()}`): Promise<StagedDemoProject> {
  const dir = join(bundleDir, name);
  const engine = join(dir, "engine");
  const scripts = await dataScripts();
  await Promise.all(DATA_SCRIPTS.flatMap((script) => [
    writeText(join(engine, `${script}.js`), scripts[script]),
    writeText(join(engine, "assets", `${script}.js`), ""),
  ]));
  await Promise.all(LAYER_SCRIPTS.map((script) => writeText(join(engine, script), "")));
  await cp(join(DEMO_PROJECT_DIR, "plates"), join(dir, "plates"), { recursive: true });
  const words = (await readFixtureJson("analysis/words.json")) as { words: DemoWord[] };
  const songPath = join(dir, "audio", "song.wav");
  await mkdir(dirname(songPath), { recursive: true });
  await writeFile(songPath, stereoWav(demoSongSamples(words.words)));
  return { name, dir, songPath, remove: () => rm(dir, { recursive: true, force: true }) };
}
