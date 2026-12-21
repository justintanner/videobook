import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LyricFrameProbe } from "../remotion/lyric-video/types.js";
import { LYRIC_INFO_FILE, lyricFrameName, lyricProbeName } from "./frames.js";
import type { BoardSize } from "./model.js";

const FRAMES_ROOT = ".lyric-video-frames";
const STORE_FORMAT = 1;
const INPUTS_FILE = "inputs.json";
const FINGERPRINT_LENGTH = 32;

export interface LyricFramesInputs {
  boardRevision: number;
  analysisKey: string;
  footage: Record<string, string>;
  size: BoardSize;
  fps: number;
  vendoredCommit: string;
  title: string;
}

export interface LyricFrameStore {
  dir: string;
  fingerprint: string;
  total: number;
  missing: number[];
  probes: LyricFrameProbe[];
  info: Record<string, unknown> | null;
}

const holders = new Map<string, number>();

export function lyricFramesRoot(songDir: string): string {
  return join(songDir, FRAMES_ROOT);
}

export function lyricFramesFingerprint(inputs: LyricFramesInputs): string {
  const footage = Object.keys(inputs.footage).sort().map((artifactId) => [artifactId, inputs.footage[artifactId]]);
  const fields = [STORE_FORMAT, inputs.boardRevision, inputs.analysisKey, footage, inputs.size.width, inputs.size.height, inputs.fps, inputs.vendoredCommit, inputs.title];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex").slice(0, FINGERPRINT_LENGTH);
}

function hold(dir: string): void {
  holders.set(dir, (holders.get(dir) ?? 0) + 1);
}

function release(dir: string): void {
  const count = (holders.get(dir) ?? 0) - 1;
  if (count > 0) holders.set(dir, count);
  else holders.delete(dir);
}

async function discardOthers(root: string, keep: string): Promise<void> {
  for (const name of await readdir(root)) {
    const dir = join(root, name);
    if (name !== keep && !holders.has(dir)) await rm(dir, { recursive: true, force: true });
  }
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

async function storedProbe(dir: string, names: ReadonlySet<string>, frame: number): Promise<LyricFrameProbe | null> {
  if (!names.has(lyricFrameName(frame)) || !names.has(lyricProbeName(frame))) return null;
  const probe = await readJson<LyricFrameProbe>(join(dir, lyricProbeName(frame)));
  return probe?.frame === frame && Array.isArray(probe.drawn) ? probe : null;
}

async function storedFrames(dir: string, total: number): Promise<Pick<LyricFrameStore, "missing" | "probes" | "info">> {
  const names = new Set(await readdir(dir));
  const probes: LyricFrameProbe[] = [];
  const missing: number[] = [];
  for (let frame = 0; frame < total; frame += 1) {
    const probe = await storedProbe(dir, names, frame);
    if (probe) probes.push(probe);
    else missing.push(frame);
  }
  const info = names.has(LYRIC_INFO_FILE) ? await readJson<Record<string, unknown>>(join(dir, LYRIC_INFO_FILE)) : null;
  if (!info && missing.length === 0 && total > 0) return { missing: [0], probes: probes.slice(1), info };
  return { missing, probes, info };
}

export async function withLyricFrameStore<T>(songDir: string, inputs: LyricFramesInputs, total: number, run: (store: LyricFrameStore) => Promise<T>): Promise<T> {
  const fingerprint = lyricFramesFingerprint(inputs);
  const root = lyricFramesRoot(songDir);
  const dir = join(root, fingerprint);
  hold(dir);
  try {
    await mkdir(dir, { recursive: true });
    await discardOthers(root, fingerprint);
    await writeFile(join(dir, INPUTS_FILE), JSON.stringify({ format: STORE_FORMAT, ...inputs }, null, 2));
    return await run({ dir, fingerprint, total, ...(await storedFrames(dir, total)) });
  } finally {
    release(dir);
  }
}

export async function removeLyricFrameStore(store: LyricFrameStore): Promise<void> {
  if ((holders.get(store.dir) ?? 0) <= 1) await rm(store.dir, { recursive: true, force: true });
}
