import { join } from "node:path";
import type { Engine } from "videobook-engine";
import { findAudioFile, findPrimaryMediaFile, findVideoFile } from "videobook-engine";
import { probeVideo } from "../ffmpeg.js";
import type { BoardSourceInfo, BoardSourceResolver } from "./audit.js";
import { boardSourceIds } from "./audit.js";
import type { EngineSource } from "./export.js";
import type { BoardDocument } from "./model.js";

export interface SongMedia {
  artifactId: string;
  label: string;
  path: string;
  songHash: string;
}

export interface BoardMedia {
  resolve: BoardSourceResolver;
  sources: Map<string, EngineSource>;
}

interface ResolvedSource {
  info: BoardSourceInfo;
  source: EngineSource | null;
}

interface OriginalMetadata {
  duration?: number;
}

export async function songMedia(engine: Engine, artifactId: string): Promise<SongMedia> {
  const artifact = engine.artifacts.get(artifactId);
  if (!artifact.ok) throw new Error(`Song ${artifactId} not found: ${artifact.error.message}`);
  if (artifact.value.kind !== "audio" && artifact.value.kind !== "video") {
    throw new Error(`A lyric video needs a song: ${artifactId} is a ${artifact.value.kind} asset`);
  }
  const manifest = await engine.files.manifest(artifactId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  const file = findAudioFile(manifest.value.files, artifact.value.kind);
  if (!file) throw new Error(`Song ${artifactId} has no audio file`);
  return {
    artifactId,
    label: artifact.value.label ?? "Song",
    path: join(manifest.value.path, file.name),
    songHash: file.objectHash,
  };
}

async function originalMetadata(engine: Engine, artifactId: string): Promise<OriginalMetadata> {
  const read = await engine.metadata.artifacts.read<OriginalMetadata>(artifactId, "original");
  return read.ok && read.value ? read.value : {};
}

async function videoSource(engine: Engine, artifactId: string, dir: string, name: string): Promise<ResolvedSource> {
  const path = join(dir, name);
  const metadata = await originalMetadata(engine, artifactId);
  const duration = metadata.duration ?? (await probeVideo(path)).duration;
  return {
    info: { kind: "video", ...(duration ? { duration } : {}) },
    source: { kind: "video", path },
  };
}

async function resolveSource(engine: Engine, artifactId: string): Promise<ResolvedSource | null> {
  const artifact = engine.artifacts.get(artifactId);
  if (!artifact.ok) return null;
  const kind = artifact.value.kind;
  const manifest = await engine.files.manifest(artifactId);
  if (!manifest.ok) return { info: { kind }, source: null };
  if (kind === "video") {
    const file = findVideoFile(manifest.value.files);
    return file ? videoSource(engine, artifactId, manifest.value.path, file.name) : { info: { kind }, source: null };
  }
  if (kind === "image") {
    const file = findPrimaryMediaFile(manifest.value.files, kind);
    return { info: { kind }, source: file ? { kind: "image", path: join(manifest.value.path, file.name) } : null };
  }
  return { info: { kind }, source: null };
}

export async function boardMedia(engine: Engine, document: BoardDocument): Promise<BoardMedia> {
  const resolved = new Map<string, ResolvedSource | null>();
  for (const artifactId of boardSourceIds(document)) resolved.set(artifactId, await resolveSource(engine, artifactId));
  const sources = new Map<string, EngineSource>();
  for (const [artifactId, entry] of resolved) {
    if (entry?.source) sources.set(artifactId, entry.source);
  }
  return { resolve: (artifactId) => resolved.get(artifactId)?.info ?? null, sources };
}
