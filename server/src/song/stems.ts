import { basename, extname, join } from "node:path";
import type { Engine } from "videobook-engine";
import { findAudioFile } from "videobook-engine";
import { z } from "zod";
import { cachedSidecarAnalysis, readArtifactJson, recordSidecarAnalysis } from "../analysis-sidecars.js";
import { requireApiKey } from "../api-key.js";
import { currentBookContext, withBookContext } from "../book-context.js";
import { probeVideo } from "../ffmpeg.js";
import { registerMediaStreams } from "../jobs/process-video.js";
import type { SongMedia } from "../lyric-video/media.js";
import { elevenLabsClient } from "../media/elevenlabs-client.js";
import { withUsageCostHints } from "../provider-usage.js";
import type { SongInputHash } from "./components.js";
import { SONG_STEMS, songStemsRecord } from "./components.js";
import type { StemPaths, StemRole } from "./measure.js";
import type { ZipEntry } from "./zip.js";
import { readZipEntries } from "./zip.js";

export const STEM_NAMES = ["drums", "bass", "vocals", "other", "piano", "guitar"] as const;

export type StemName = (typeof STEM_NAMES)[number];

export type StemAssets = Partial<Record<StemName, string>>;

export type StemSource = "elevenlabs" | "supplied";

export const STEM_SEPARATOR = "six_stems_v1";

export interface StemFile {
  name: StemName;
  artifactId: string;
  path: string;
  hash: string;
}

export interface SongStems {
  source: StemSource;
  separator: string | null;
  files: StemFile[];
}

const STEM_TIMEOUT_MS = 20 * 60_000;

const ROLE_OF: Record<StemName, StemRole> = { drums: "drums", bass: "bass", vocals: "vocals", other: "other", piano: "other", guitar: "other" };

const AUDIO_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
};

const stemsDocumentSchema = z.object({
  version: z.literal(1),
  source: z.enum(["elevenlabs", "supplied"]),
  separator: z.string().nullable(),
  songArtifactId: z.string(),
  stems: z.partialRecord(z.enum(STEM_NAMES), z.string()),
  createdAt: z.string(),
});

type SongStemsDocument = z.infer<typeof stemsDocumentSchema>;

export class StemInputError extends Error {}

function stemName(fileName: string): StemName | null {
  const name = basename(fileName, extname(fileName)).toLowerCase();
  return (STEM_NAMES as readonly string[]).includes(name) ? (name as StemName) : null;
}

async function stemFile(engine: Engine, name: StemName, artifactId: string): Promise<StemFile> {
  const artifact = engine.artifacts.get(artifactId.replace(/^@/u, ""));
  if (!artifact.ok) throw new StemInputError(`The ${name} stem ${artifactId} was not found`);
  if (artifact.value.kind !== "audio") throw new StemInputError(`The ${name} stem must be an audio asset; ${artifact.value.artifactId} is a ${artifact.value.kind} asset`);
  const manifest = await engine.files.manifest(artifact.value.artifactId);
  if (!manifest.ok) throw new StemInputError(manifest.error.message);
  const file = findAudioFile(manifest.value.files, "audio");
  if (!file) throw new StemInputError(`The ${name} stem ${artifact.value.artifactId} has no audio file yet`);
  return { name, artifactId: artifact.value.artifactId, path: join(manifest.value.path, file.name), hash: file.objectHash };
}

export async function stemFiles(engine: Engine, stems: StemAssets): Promise<StemFile[]> {
  const files: StemFile[] = [];
  for (const name of STEM_NAMES) {
    const artifactId = stems[name];
    if (artifactId) files.push(await stemFile(engine, name, artifactId));
  }
  if (files.length === 0) throw new StemInputError(`stems names no stem: give asset ids for any of ${STEM_NAMES.join(", ")}`);
  return files;
}

export function stemAssets(files: readonly StemFile[]): StemAssets {
  return Object.fromEntries(files.map((file) => [file.name, file.artifactId]));
}

export function stemHashes(files: readonly StemFile[]): Record<string, SongInputHash> {
  return Object.fromEntries(files.map((file) => [file.name, { artifactId: file.artifactId, sourceHash: file.hash }]));
}

export function stemPaths(files: readonly StemFile[]): StemPaths {
  const paths: StemPaths = {};
  for (const file of files) paths[ROLE_OF[file.name]] = [...(paths[ROLE_OF[file.name]] ?? []), file.path];
  return paths;
}

export async function recordedStems(engine: Engine, song: SongMedia): Promise<SongStems | null> {
  if (!await cachedSidecarAnalysis(engine, SONG_STEMS, songStemsRecord(song.artifactId, song.songHash))) return null;
  const parsed = stemsDocumentSchema.safeParse(await readArtifactJson(engine, song.artifactId, SONG_STEMS.sidecar));
  if (!parsed.success) return null;
  try {
    return { source: parsed.data.source, separator: parsed.data.separator, files: await stemFiles(engine, parsed.data.stems) };
  } catch {
    return null;
  }
}

export async function recordStems(engine: Engine, song: SongMedia, stems: SongStems): Promise<void> {
  const document: SongStemsDocument = {
    version: 1,
    source: stems.source,
    separator: stems.separator,
    songArtifactId: song.artifactId,
    stems: stemAssets(stems.files),
    createdAt: new Date().toISOString(),
  };
  const written = await engine.files.write(song.artifactId, SONG_STEMS.sidecar, JSON.stringify(document, null, 2));
  if (!written.ok) throw new Error(`${SONG_STEMS.sidecar} could not be saved: ${written.error.message}`);
  await recordSidecarAnalysis(engine, SONG_STEMS, {
    ...songStemsRecord(song.artifactId, song.songHash),
    provenance: { analyzer: "song-stems", provider: stems.source === "elevenlabs" ? "elevenlabs" : null, model: stems.separator },
  });
}

async function saveStem(engine: Engine, song: SongMedia, name: StemName, entry: ZipEntry): Promise<StemFile> {
  const created = await engine.artifacts.create("audio", `${song.label} ${name}`);
  if (!created.ok) throw new Error(`The ${name} stem could not be saved: ${created.error.message}`);
  const artifactId = created.value.artifactId;
  const fileName = `original${extname(entry.name).toLowerCase() || ".mp3"}`;
  const written = await engine.files.write(artifactId, fileName, entry.data);
  if (!written.ok) throw new Error(`The ${name} stem could not be saved: ${written.error.message}`);
  const path = join(created.value.path, fileName);
  const probe = await probeVideo(path);
  await registerMediaStreams(engine, artifactId, fileName, probe);
  await engine.metadata.artifacts.write(artifactId, "original", {
    origin: "analyze_song", source_asset: song.artifactId, stem: name, separator: STEM_SEPARATOR, duration: probe.audioDuration ?? probe.duration,
  });
  return stemFile(engine, name, artifactId);
}

async function requestSeparation(engine: Engine, song: SongMedia, durationSeconds: number, signal: AbortSignal): Promise<ArrayBuffer> {
  const apiKey = requireApiKey("ELEVENLABS_API_KEY");
  const name = basename(song.path);
  const read = await engine.files.read(song.artifactId, name);
  if (!read.ok) throw new Error(`The song could not be read: ${read.error.message}`);
  const file = new Blob([new Uint8Array(read.value)], { type: AUDIO_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream" });
  const provider = elevenLabsClient({ apiKey, timeout: STEM_TIMEOUT_MS });
  const call = () => withUsageCostHints({ durationSeconds }, () => provider.v1.music.stemSeparation({ file, stem_variation_id: STEM_SEPARATOR }, signal));
  const context = currentBookContext();
  return context ? withBookContext({ ...context, artifactId: song.artifactId }, call) : call();
}

export async function separateStems(engine: Engine, song: SongMedia, durationSeconds: number, signal: AbortSignal): Promise<SongStems> {
  const entries = readZipEntries(Buffer.from(await requestSeparation(engine, song, durationSeconds, signal)));
  const files: StemFile[] = [];
  for (const entry of entries) {
    const name = stemName(entry.name);
    if (!name || files.some((file) => file.name === name)) continue;
    files.push(await saveStem(engine, song, name, entry));
  }
  if (files.length === 0) throw new Error(`The stem separation returned no stem it names (${entries.map((entry) => entry.name).join(", ") || "an empty archive"})`);
  files.sort((a, b) => STEM_NAMES.indexOf(a.name) - STEM_NAMES.indexOf(b.name));
  return { source: "elevenlabs", separator: STEM_SEPARATOR, files };
}
