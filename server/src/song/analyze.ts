import type { Engine } from "videobook-engine";
import { readArtifactJson } from "../analysis-sidecars.js";
import { getApiKey } from "../api-key.js";
import { probeVideo } from "../ffmpeg.js";
import type { SongMedia } from "../lyric-video/media.js";
import { songMedia } from "../lyric-video/media.js";
import type { BeatMapResult } from "./beat-map.js";
import type { SongAnalysisInputs, SongInputHash, StemPlan } from "./components.js";
import { SONG_ANALYSIS } from "./components.js";
import type { SongCorrections } from "./corrections.js";
import { beatMapConfig, correctionsHash, readSongCorrections } from "./corrections.js";
import type { DisplayLine } from "./display.js";
import type { EarCheckLine } from "./ear-check.js";
import type { HitsResult } from "./hits.js";
import type { SongWord } from "./lyric-sheet.js";
import { parseBlocks } from "./lyric-sheet.js";
import { runSongWorker } from "./run-worker.js";
import type { SectionsSource } from "./sections.js";
import type { StemLag } from "./stem-lag.js";
import type { SongStems, StemAssets, StemSource } from "./stems.js";
import { recordedStems, STEM_SEPARATOR, stemAssets, stemFiles, stemHashes, stemPaths } from "./stems.js";

export const SONG_ANALYZER = "videobook-song-1";
const SONG_MAX_SECONDS = 1200;
const SHEET_FILE = "original.md";

export interface SongSheet extends SongInputHash {
  text: string;
}

export interface SongPlanRequest {
  songArtifactId: string;
  stems?: StemAssets | null;
  lyricsAssetId?: string | null;
  displayAssetId?: string | null;
  separate: boolean;
}

export interface SongPlan {
  song: SongMedia;
  stems: SongStems | null;
  separate: boolean;
  lyrics: SongSheet | null;
  display: SongSheet | null;
  corrections: SongCorrections;
  inputs: SongAnalysisInputs;
}

export interface SongWords {
  words: SongWord[];
  lines: Array<{ line: number; text: string; t0: number | null; t1: number | null }>;
  gaps: Array<{ t0: number; t1: number; after_word: number }>;
}

export interface SongAnalysisDocument {
  version: 1;
  analyzer: string;
  key: string;
  analyzedAt: string;
  audio: { artifactId: string; sourceHash: string; duration: number };
  stems: "stems" | "mix";
  stemAssets: StemAssets | null;
  stemSource: StemSource | null;
  stemLag: StemLag | null;
  lyricsAssetId: string | null;
  displayAssetId: string | null;
  inputs: Pick<SongAnalysisInputs, "lyrics" | "display" | "correctionsHash"> & { stems: Record<string, SongInputHash> | null };
  beats: BeatMapResult;
  words: SongWords | null;
  hits: HitsResult;
  display: DisplayLine[] | null;
  earCheck: EarCheckLine[] | null;
  sectionsFrom: SectionsSource;
  correctionsRevision: number;
  notes: string[];
}

export class SongInputMissing extends Error {}

async function songSheet(engine: Engine, artifactId: string, role: string): Promise<SongSheet> {
  const id = artifactId.replace(/^@/u, "");
  const artifact = engine.artifacts.get(id);
  if (!artifact.ok) throw new SongInputMissing(`The ${role} sheet ${artifactId} was not found`);
  const manifest = await engine.files.manifest(artifact.value.artifactId);
  const file = manifest.ok ? manifest.value.files.find((entry) => entry.name === SHEET_FILE) : undefined;
  if (!file) throw new SongInputMissing(`The ${role} sheet must be a script asset with ${SHEET_FILE}; ${artifact.value.artifactId} is a ${artifact.value.kind} asset without one`);
  const read = await engine.files.read(artifact.value.artifactId, SHEET_FILE);
  if (!read.ok) throw new SongInputMissing(read.error.message);
  return { artifactId: artifact.value.artifactId, sourceHash: file.objectHash, text: read.value.toString("utf8") };
}

function stemPlan(stems: SongStems | null, separate: boolean): StemPlan {
  if (stems) return { kind: "stems", stems: stemHashes(stems.files) };
  return separate ? { kind: "separate", separator: STEM_SEPARATOR } : { kind: "mix" };
}

function sheetHash(sheet: SongSheet | null): SongInputHash | null {
  return sheet ? { artifactId: sheet.artifactId, sourceHash: sheet.sourceHash } : null;
}

export async function planSong(engine: Engine, request: SongPlanRequest): Promise<SongPlan> {
  const song = await songMedia(engine, request.songArtifactId.replace(/^@/u, ""));
  const supplied = request.stems ? { source: "supplied" as const, separator: null, files: await stemFiles(engine, request.stems) } : null;
  const stems = supplied ?? await recordedStems(engine, song);
  const separate = !stems && request.separate && getApiKey("ELEVENLABS_API_KEY") !== null;
  const lyrics = request.lyricsAssetId ? await songSheet(engine, request.lyricsAssetId, "lyrics") : null;
  const display = request.displayAssetId ? await songSheet(engine, request.displayAssetId, "display") : null;
  const corrections = await readSongCorrections(engine, song.artifactId);
  return {
    song,
    stems,
    separate,
    lyrics,
    display,
    corrections,
    inputs: {
      songArtifactId: song.artifactId,
      songHash: song.songHash,
      stems: stemPlan(stems, separate),
      lyrics: sheetHash(lyrics),
      display: sheetHash(display),
      correctionsHash: correctionsHash(corrections),
    },
  };
}

export async function songDuration(song: SongMedia, signal?: AbortSignal): Promise<number> {
  const probe = await probeVideo(song.path, signal ? { signal } : {});
  return probe.audioDuration ?? probe.duration;
}

export async function measureSongDocument(plan: SongPlan, key: string, signal: AbortSignal): Promise<SongAnalysisDocument> {
  const measured = await runSongWorker({
    mixPath: plan.song.path,
    stems: plan.stems ? stemPaths(plan.stems.files) : null,
    config: beatMapConfig(plan.corrections),
    blocks: plan.lyrics ? parseBlocks(plan.lyrics.text) : [],
    maxSeconds: SONG_MAX_SECONDS,
  }, signal);
  return {
    version: 1,
    analyzer: SONG_ANALYZER,
    key,
    analyzedAt: new Date().toISOString(),
    audio: { artifactId: plan.song.artifactId, sourceHash: plan.song.songHash, duration: measured.beats.duration },
    stems: measured.beats.stems,
    stemAssets: plan.stems ? stemAssets(plan.stems.files) : null,
    stemSource: plan.stems?.source ?? null,
    stemLag: measured.stemLag,
    lyricsAssetId: plan.lyrics?.artifactId ?? null,
    displayAssetId: plan.display?.artifactId ?? null,
    inputs: {
      stems: plan.inputs.stems.kind === "stems" ? plan.inputs.stems.stems : null,
      lyrics: plan.inputs.lyrics,
      display: plan.inputs.display,
      correctionsHash: plan.inputs.correctionsHash,
    },
    beats: measured.beats,
    words: null,
    hits: measured.hits,
    display: null,
    earCheck: null,
    sectionsFrom: measured.sectionsFrom,
    correctionsRevision: plan.corrections.revision,
    notes: measured.notes,
  };
}

export async function readSongAnalysisDocument(engine: Engine, songArtifactId: string): Promise<SongAnalysisDocument | null> {
  const json = await readArtifactJson(engine, songArtifactId, SONG_ANALYSIS.sidecar);
  if (!json || typeof json !== "object") return null;
  const document = json as Partial<SongAnalysisDocument>;
  if (document.version !== 1 || document.analyzer !== SONG_ANALYZER || !document.beats || !document.audio) return null;
  return document as SongAnalysisDocument;
}
