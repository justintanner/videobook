import { copyFile, link, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { runFfmpeg } from "../ffmpeg.js";
import type { ClipJob, CoverFace, Crop, EngineAnalysis, EngineExport, EngineFonts, EngineSource, FontJob, PlateJob } from "./export.js";
import { exportEngineProject } from "./export.js";
import { fontCodePoints } from "./font-coverage.js";
import type { BoardDocument } from "./model.js";
import { LYRIC_ENGINE_DIR } from "./vendored-engine.js";

const VIDEOBOOK_FONTS_DIR = fileURLToPath(new URL("../remotion/public/fonts", import.meta.url));
const ENGINE_FONTS_DIR = join(LYRIC_ENGINE_DIR, "fonts");
const ENGINE_FONTS_INDEX = /window\.ENGINE_FONTS\s*=\s*([\s\S]*?);?\s*$/;
const DEFAULT_LYRIC_FAMILY = "Space Grotesk";
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const FRAME_FILE = /^f\d{5}\.jpg$/;
const PICKED_FILE = /^p\d{5}\.jpg$/;
const PLATE_MAX_SIDE = 2400;
const PLATE_QUALITY = 92;
const CLIP_QUALITY = "2";

interface CoverFont {
  family: string;
  faces: readonly CoverFace[];
}

const COVER_FONTS: readonly CoverFont[] = [
  {
    family: "Noto Sans Thai",
    faces: [
      { file: "noto-sans-thai-500-thai.woff2", weight: "500" },
      { file: "noto-sans-thai-500-latin.woff2", weight: "500" },
      { file: "noto-sans-thai-800-thai.woff2", weight: "800" },
      { file: "noto-sans-thai-800-latin.woff2", weight: "800" },
    ],
  },
  {
    family: "Montserrat",
    faces: [
      { file: "montserrat-800-cyrillic.woff2", weight: "800" },
      { file: "montserrat-800-cyrillic-ext.woff2", weight: "800" },
      { file: "montserrat-800-latin-ext.woff2", weight: "800" },
      { file: "montserrat-800-latin.woff2", weight: "800" },
      { file: "montserrat-800-vietnamese.woff2", weight: "800" },
    ],
  },
];

export interface StageOptions {
  bundleDir: string;
  requestId: string;
  title?: string;
  signal: AbortSignal;
  ffmpegTimeoutMs?: number;
  frames?: readonly number[];
}

export interface ShortClip {
  clip: string;
  planned: number;
  extracted: number;
}

export interface StagedLyricProject {
  dir: string;
  exported: EngineExport;
  shortClips: ShortClip[];
}

interface EngineFontFace {
  family: string;
  file: string;
}

interface EngineFontIndex {
  roles: Record<string, string>;
  faces: EngineFontFace[];
}

const codePointCache = new Map<string, Promise<Set<number>>>();

function fileCodePoints(path: string): Promise<Set<number>> {
  const known = codePointCache.get(path);
  if (known) return known;
  const loading = readFile(path).then(fontCodePoints);
  codePointCache.set(path, loading);
  loading.catch(() => codePointCache.delete(path));
  return loading;
}

async function unionCodePoints(paths: readonly string[]): Promise<Set<number>> {
  const sets = await Promise.all(paths.map(fileCodePoints));
  return new Set(sets.flatMap((set) => [...set]));
}

async function engineFontIndex(): Promise<EngineFontIndex> {
  const text = await readFile(join(ENGINE_FONTS_DIR, "fonts.js"), "utf8");
  const body = ENGINE_FONTS_INDEX.exec(text)?.[1];
  if (!body) throw new Error("the vendored engine's fonts/fonts.js does not set window.ENGINE_FONTS");
  return JSON.parse(body) as EngineFontIndex;
}

export async function loadEngineFonts(board: BoardDocument): Promise<EngineFonts> {
  const index = await engineFontIndex();
  const lyricFamily = board.look.fonts?.lyric ?? index.roles.grotesk ?? DEFAULT_LYRIC_FAMILY;
  const faces = index.faces.filter((face) => face.family === lyricFamily);
  const lyricCodePoints = faces.length === 0 ? null : await unionCodePoints(faces.map((face) => join(ENGINE_FONTS_DIR, face.file)));
  const covers = await Promise.all(COVER_FONTS.map(async (cover) => ({
    ...cover,
    codePoints: await unionCodePoints(cover.faces.map((face) => join(VIDEOBOOK_FONTS_DIR, face.file))),
  })));
  return { lyricFamily, lyricCodePoints, covers };
}

function fraction(value: number): string {
  return value.toFixed(6);
}

function cropFilters(crop: Crop | null): string[] {
  if (!crop) return [];
  return [`crop=w=iw*${fraction(crop.w)}:h=ih*${fraction(crop.h)}:x=iw*${fraction(crop.x)}:y=ih*${fraction(crop.y)}`];
}

function clipFilters(job: ClipJob): string {
  const cover = `min(1,max(${job.width}/iw,${job.height}/ih))`;
  return [
    ...cropFilters(job.crop),
    `fps=${job.fps}`,
    `scale=w='trunc(iw*${cover}/2)*2':h=-2:flags=lanczos`,
  ].join(",");
}

function clipArgs(job: ClipJob, dir: string): string[] {
  return [
    "-y",
    "-ss", job.inSeconds.toFixed(6),
    "-i", job.file,
    "-an",
    "-frames:v", String(job.frames),
    "-vf", clipFilters(job),
    "-q:v", CLIP_QUALITY,
    join(dir, "f%05d.jpg"),
  ];
}

function pickedClipArgs(job: ClipJob, indices: readonly number[], dir: string): string[] {
  const picked = indices.map((index) => `eq(n,${index})`).join("+");
  return [
    "-y",
    "-ss", job.inSeconds.toFixed(6),
    "-i", job.file,
    "-an",
    "-frames:v", String(indices.length),
    "-vf", `${clipFilters(job)},select='${picked}'`,
    "-fps_mode", "passthrough",
    "-q:v", CLIP_QUALITY,
    join(dir, "p%05d.jpg"),
  ];
}

function frameFile(index: number): string {
  return `f${String(index).padStart(5, "0")}.jpg`;
}

function pickedFile(index: number): string {
  return `p${String(index).padStart(5, "0")}.jpg`;
}

export function clipFrameIndices(job: Pick<ClipJob, "firstFrame" | "frames">, frames: readonly number[]): number[] {
  const wanted = new Set<number>([0, job.frames - 1]);
  for (const frame of frames) {
    const index = frame - job.firstFrame;
    if (index >= 0 && index < job.frames) wanted.add(index);
  }
  return [...wanted].sort((a, b) => a - b);
}

function nearestIndex(present: readonly number[], index: number): number {
  let best = present[0]!;
  for (const candidate of present) {
    if (candidate > index) break;
    best = candidate;
  }
  return best;
}

async function holdLastFrame(dir: string, extracted: number, planned: number): Promise<void> {
  const last = join(dir, frameFile(extracted));
  for (let index = extracted + 1; index <= planned; index += 1) await copyFile(last, join(dir, frameFile(index)));
}

async function extractClip(engineDir: string, job: ClipJob, options: StageOptions): Promise<ShortClip | null> {
  const dir = join(engineDir, job.dir);
  await mkdir(dir, { recursive: true });
  await runFfmpeg(clipArgs(job, dir), { signal: options.signal, ...(options.ffmpegTimeoutMs === undefined ? {} : { timeoutMs: options.ffmpegTimeoutMs }) });
  const extracted = (await readdir(dir)).filter((name) => FRAME_FILE.test(name)).length;
  if (extracted === 0) throw new Error(`${job.name}: ffmpeg gave no frame of ${job.artifactId} from ${job.inSeconds.toFixed(3)} s`);
  if (extracted >= job.frames) return null;
  await holdLastFrame(dir, extracted, job.frames);
  return { clip: job.name, planned: job.frames, extracted };
}

async function linkMissingFrames(dir: string, present: readonly number[], total: number): Promise<void> {
  const have = new Set(present);
  for (let index = 0; index < total; index += 1) {
    if (!have.has(index)) await link(join(dir, frameFile(nearestIndex(present, index) + 1)), join(dir, frameFile(index + 1)));
  }
}

async function extractPickedClip(engineDir: string, job: ClipJob, frames: readonly number[], options: StageOptions): Promise<ShortClip | null> {
  const dir = join(engineDir, job.dir);
  await mkdir(dir, { recursive: true });
  const indices = clipFrameIndices(job, frames);
  await runFfmpeg(pickedClipArgs(job, indices, dir), { signal: options.signal, ...(options.ffmpegTimeoutMs === undefined ? {} : { timeoutMs: options.ffmpegTimeoutMs }) });
  const extracted = (await readdir(dir)).filter((name) => PICKED_FILE.test(name)).length;
  if (extracted === 0) throw new Error(`${job.name}: ffmpeg gave no frame of ${job.artifactId} from ${job.inSeconds.toFixed(3)} s`);
  const present = indices.slice(0, extracted);
  for (const [position, index] of present.entries()) await rename(join(dir, pickedFile(position + 1)), join(dir, frameFile(index + 1)));
  await linkMissingFrames(dir, present, job.frames);
  return extracted < indices.length ? { clip: job.name, planned: job.frames, extracted: present.at(-1)! + 1 } : null;
}

async function extractClips(engineDir: string, jobs: readonly ClipJob[], options: StageOptions): Promise<ShortClip[]> {
  const short: ShortClip[] = [];
  for (const job of jobs) {
    options.signal.throwIfAborted();
    const result = options.frames ? await extractPickedClip(engineDir, job, options.frames, options) : await extractClip(engineDir, job, options);
    if (result) short.push(result);
  }
  return short;
}

async function makePlate(engineDir: string, job: PlateJob): Promise<void> {
  const out = join(engineDir, job.path);
  await mkdir(dirname(out), { recursive: true });
  await sharp(job.file)
    .rotate()
    .resize({ width: PLATE_MAX_SIDE, height: PLATE_MAX_SIDE, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: PLATE_QUALITY })
    .toFile(out);
}

async function makePlates(engineDir: string, jobs: readonly PlateJob[], signal: AbortSignal): Promise<void> {
  for (const job of jobs) {
    signal.throwIfAborted();
    await makePlate(engineDir, job);
  }
}

async function copyFonts(engineDir: string, jobs: readonly FontJob[]): Promise<void> {
  await Promise.all(jobs.map(async (job) => {
    const out = join(engineDir, job.path);
    await mkdir(dirname(out), { recursive: true });
    await copyFile(join(VIDEOBOOK_FONTS_DIR, job.file), out);
  }));
}

async function writeScripts(engineDir: string, scripts: Readonly<Record<string, string>>): Promise<void> {
  await Promise.all(Object.entries(scripts).map(async ([path, text]) => {
    const out = join(engineDir, path);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, text);
  }));
}

export async function withStagedLyricProject<T>(
  board: BoardDocument,
  analysis: EngineAnalysis,
  sources: ReadonlyMap<string, EngineSource>,
  options: StageOptions,
  run: (project: StagedLyricProject) => Promise<T>,
): Promise<T> {
  if (!REQUEST_ID_PATTERN.test(options.requestId)) throw new Error(`request id ${JSON.stringify(options.requestId)} cannot name a folder`);
  options.signal.throwIfAborted();
  const fonts = await loadEngineFonts(board);
  const exported = exportEngineProject(board, analysis, sources, { fonts, ...(options.title === undefined ? {} : { title: options.title }) });
  const dir = join(options.bundleDir, `lyric-video-${options.requestId}`);
  const engineDir = join(dir, "engine");
  await mkdir(dir);
  try {
    await writeScripts(engineDir, exported.scripts);
    await copyFonts(engineDir, exported.media.fonts);
    await makePlates(engineDir, exported.media.plates, options.signal);
    const shortClips = await extractClips(engineDir, exported.media.clips, options);
    return await run({ dir, exported, shortClips });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
