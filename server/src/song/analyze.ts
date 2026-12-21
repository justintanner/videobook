import type { Engine } from "videobook-engine";
import { readArtifactJson } from "../analysis-sidecars.js";
import { getApiKey } from "../api-key.js";
import { probeVideo } from "../ffmpeg.js";
import type { SongMedia } from "../lyric-video/media.js";
import { songMedia } from "../lyric-video/media.js";
import type { AlignmentMapping, SongWords } from "./align.js";
import { finishWords, mapAlignment, SONG_ALIGNER, songWords } from "./align.js";
import type { AlignmentPlan, AlignmentSource } from "./alignment.js";
import { alignmentPlan, songAlignment } from "./alignment.js";
import type { BeatMapResult } from "./beat-map.js";
import type { SongAnalysisInputs, SongInputHash, StemPlan } from "./components.js";
import { SONG_ANALYSIS } from "./components.js";
import type { SongCorrections } from "./corrections.js";
import { applyWordFixes, beatMapConfig, correctionsHash, hitEdits, readSongCorrections, sectionOverride } from "./corrections.js";
import type { DisplayLine } from "./display.js";
import { buildDisplayLines, starterLine, validateDisplay } from "./display.js";
import type { EarCheckLine } from "./ear-check.js";
import { buildEarCheck } from "./ear-check.js";
import type { HitsResult } from "./hits.js";
import { lyricLines, parseBlocks, sheetErrors } from "./lyric-sheet.js";
import { runSongWorker, runStemLagWorker } from "./run-worker.js";
import type { SectionsSource } from "./sections.js";
import type { StemLag } from "./stem-lag.js";
import type { SongStems, StemAssets, StemSource } from "./stems.js";
import { recordedStems, STEM_SEPARATOR, stemAssets, stemFiles, stemHashes, stemPaths } from "./stems.js";
import type { SungCheck } from "./sung.js";
import { checkSung, reusableSungCheck } from "./sung.js";

export const SONG_ANALYZER = "videobook-song-1";
const SONG_MAX_SECONDS = 1200;
const SHEET_FILE = "original.md";
const SHEET_ERRORS_SHOWN = 8;
const EAR_CHECK_CONF_MIN = 0;
export const CORRECTIONS_CHANGED = "the corrections changed since this analysis";

export interface SongSheet extends SongInputHash {
  text: string;
}

export interface SongPlanRequest {
  songArtifactId: string;
  stems?: StemAssets | null;
  lyricsAssetId?: string | null;
  displayAssetId?: string | null;
  separate: boolean;
  checkSung?: boolean;
}

export interface SongPlan {
  song: SongMedia;
  stems: SongStems | null;
  separate: boolean;
  lyrics: SongSheet | null;
  display: SongSheet | null;
  displayLines: string[] | null;
  alignment: AlignmentPlan | null;
  checkSung: boolean;
  corrections: SongCorrections;
  inputs: SongAnalysisInputs;
}

export interface SongAlignmentSummary {
  aligner: string;
  source: AlignmentSource;
  via: AlignmentMapping;
  loss: number;
  lagSeconds: number;
  alignedAt: string;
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
  alignment: SongAlignmentSummary | null;
  sungCheck: SungCheck | null;
  sectionsFrom: SectionsSource;
  correctionsRevision: number;
  notes: string[];
}

interface MeasuredSong {
  document: SongAnalysisDocument;
  alignedSeconds: number | null;
  transcribedSeconds: number | null;
}

export class SongInputError extends Error {}

async function songSheet(engine: Engine, artifactId: string, role: string): Promise<SongSheet> {
  const id = artifactId.replace(/^@/u, "");
  const artifact = engine.artifacts.get(id);
  if (!artifact.ok) throw new SongInputError(`The ${role} sheet ${artifactId} was not found`);
  const manifest = await engine.files.manifest(artifact.value.artifactId);
  const file = manifest.ok ? manifest.value.files.find((entry) => entry.name === SHEET_FILE) : undefined;
  if (!file) throw new SongInputError(`The ${role} sheet must be a script asset with ${SHEET_FILE}; ${artifact.value.artifactId} is a ${artifact.value.kind} asset without one`);
  const read = await engine.files.read(artifact.value.artifactId, SHEET_FILE);
  if (!read.ok) throw new SongInputError(read.error.message);
  return { artifactId: artifact.value.artifactId, sourceHash: file.objectHash, text: read.value.toString("utf8") };
}

function stemPlan(stems: SongStems | null, separate: boolean): StemPlan {
  if (stems) return { kind: "stems", stems: stemHashes(stems.files) };
  return separate ? { kind: "separate", separator: STEM_SEPARATOR } : { kind: "mix" };
}

function sheetHash(sheet: SongSheet | null): SongInputHash | null {
  return sheet ? { artifactId: sheet.artifactId, sourceHash: sheet.sourceHash } : null;
}

function checkedLyricLines(lyrics: SongSheet): string[] {
  const lines = lyricLines(lyrics.text);
  if (lines.length === 0) throw new SongInputError(`The lyric sheet ${lyrics.artifactId} has no lyric lines: write one line per sung line, with section tags in [brackets]`);
  const errors = sheetErrors(lines);
  if (errors.length === 0) return lines;
  const more = errors.length > SHEET_ERRORS_SHOWN ? ` (and ${errors.length - SHEET_ERRORS_SHOWN} more)` : "";
  throw new SongInputError(`The lyric sheet ${lyrics.artifactId} must be spelled as sung before it is aligned: ${errors.slice(0, SHEET_ERRORS_SHOWN).join("; ")}${more}. Put the on-screen spelling in the display sheet.`);
}

function checkedDisplayLines(display: SongSheet, lines: readonly string[]): string[] {
  const shown = lyricLines(display.text);
  const problems = validateDisplay(lines, shown);
  if (problems.length === 0) return shown;
  const listed = problems.map((problem) => (problem.line === null ? problem.msg : `line ${problem.line + 1}: ${problem.msg} ("${problem.display}" for "${problem.sung}")`));
  throw new SongInputError(`The display sheet ${display.artifactId} does not match the lyric sheet: ${listed.join("; ")}. Each display line must consume its lyric line's sung words ("TEXT|n" shows n words as one token).`);
}

async function sheets(engine: Engine, request: SongPlanRequest): Promise<{ lyrics: SongSheet | null; lines: string[] | null; display: SongSheet | null; displayLines: string[] | null }> {
  const lyrics = request.lyricsAssetId ? await songSheet(engine, request.lyricsAssetId, "lyrics") : null;
  const display = request.displayAssetId ? await songSheet(engine, request.displayAssetId, "display") : null;
  if (display && !lyrics) throw new SongInputError("display_asset_id needs lyrics_asset_id: the display sheet is laid over the lyric sheet's timed words");
  const lines = lyrics ? checkedLyricLines(lyrics) : null;
  const displayLines = display && lines ? checkedDisplayLines(display, lines) : null;
  return { lyrics, lines, display, displayLines };
}

export async function planSong(engine: Engine, request: SongPlanRequest): Promise<SongPlan> {
  const song = await songMedia(engine, request.songArtifactId.replace(/^@/u, ""));
  const { lyrics, lines, display, displayLines } = await sheets(engine, request);
  const supplied = request.stems ? { source: "supplied" as const, separator: null, files: await stemFiles(engine, request.stems) } : null;
  const stems = supplied ?? await recordedStems(engine, song);
  const keyed = getApiKey("ELEVENLABS_API_KEY") !== null;
  const separate = !stems && request.separate && keyed;
  const planned = lines ? await alignmentPlan(engine, song, stems, lines) : null;
  const alignment = planned && (planned.cached || keyed) ? planned : null;
  const corrections = await readSongCorrections(engine, song.artifactId);
  const sung = alignment !== null && keyed && request.checkSung === true;
  return {
    song,
    stems,
    separate,
    lyrics,
    display,
    displayLines,
    alignment,
    checkSung: sung,
    corrections,
    inputs: {
      songArtifactId: song.artifactId,
      songHash: song.songHash,
      stems: stemPlan(stems, separate),
      lyrics: sheetHash(lyrics),
      display: sheetHash(display),
      correctionsHash: correctionsHash(corrections),
      aligner: alignment ? SONG_ALIGNER : null,
      checkSung: sung,
    },
  };
}

export async function songDuration(song: SongMedia, signal?: AbortSignal): Promise<number> {
  const probe = await probeVideo(song.path, signal ? { signal } : {});
  return probe.audioDuration ?? probe.duration;
}

function workerStems(plan: SongPlan) {
  return plan.stems ? stemPaths(plan.stems.files) : null;
}

async function alignmentLag(plan: SongPlan, signal: AbortSignal): Promise<StemLag | null | undefined> {
  if (!plan.alignment || plan.alignment.cached || plan.alignment.source !== "vocals") return undefined;
  return runStemLagWorker({ mixPath: plan.song.path, stems: workerStems(plan), maxSeconds: SONG_MAX_SECONDS }, signal);
}

interface TimedWords {
  words: SongWords;
  summary: SongAlignmentSummary;
  alignedSeconds: number | null;
}

async function timedWords(engine: Engine, plan: SongPlan, stemLag: StemLag | null | undefined, signal: AbortSignal): Promise<TimedWords | null> {
  if (!plan.alignment) return null;
  const durationSeconds = await songDuration(plan.song, signal);
  const aligned = await songAlignment(engine, plan.song.artifactId, plan.alignment, { lagSeconds: stemLag?.seconds ?? 0, durationSeconds }, signal);
  const lines = plan.alignment.lines;
  const mapped = mapAlignment(lines, aligned.document.response);
  return {
    words: songWords(applyWordFixes(finishWords(mapped.words, lines).words, lines, plan.corrections.words ?? []), lines),
    summary: {
      aligner: aligned.document.aligner,
      source: aligned.document.audio.source,
      via: mapped.via,
      loss: aligned.document.response.loss,
      lagSeconds: aligned.document.audio.lagSeconds,
      alignedAt: aligned.document.alignedAt,
    },
    alignedSeconds: aligned.aligned ? durationSeconds : null,
  };
}

function displayFor(plan: SongPlan, words: SongWords, notes: string[]): DisplayLine[] | null {
  const specs = plan.displayLines ?? plan.alignment!.lines.map(starterLine);
  if (!plan.displayLines) notes.push("no display sheet: the lyric sheet's lines are shown as sung");
  const built = buildDisplayLines(words.words, specs);
  if (built.ok) return built.lines;
  notes.push(...built.errors.map((error) => `display not built: ${error}`));
  return null;
}

async function sungCheckFor(engine: Engine, plan: SongPlan, words: SongWords | null, previous: SungCheck | null | undefined): Promise<{ check: SungCheck | null; transcribedSeconds: number | null }> {
  if (!plan.checkSung || !plan.alignment || !words) return { check: null, transcribedSeconds: null };
  const reused = reusableSungCheck(previous, plan.alignment);
  if (reused) return { check: reused, transcribedSeconds: null };
  return { check: await checkSung(engine, plan.song.artifactId, plan.alignment, words.lines), transcribedSeconds: await songDuration(plan.song) };
}

export async function measureSongDocument(engine: Engine, plan: SongPlan, key: string, previous: SongAnalysisDocument | null, signal: AbortSignal): Promise<MeasuredSong> {
  const stemLag = await alignmentLag(plan, signal);
  const timed = await timedWords(engine, plan, stemLag, signal);
  const words = timed?.words ?? null;
  const measured = await runSongWorker({
    mixPath: plan.song.path,
    stems: workerStems(plan),
    config: beatMapConfig(plan.corrections),
    blocks: plan.lyrics ? parseBlocks(plan.lyrics.text) : [],
    words: words?.words ?? [],
    sections: sectionOverride(plan.corrections),
    hitEdits: hitEdits(plan.corrections),
    ...(stemLag === undefined ? {} : { stemLag }),
    maxSeconds: SONG_MAX_SECONDS,
  }, signal);
  const notes = [...measured.notes];
  if (plan.lyrics && !plan.alignment) notes.push("no ELEVENLABS_API_KEY: the lyric sheet was not aligned, so words, display and the sections from its tags are missing");
  const display = words ? displayFor(plan, words, notes) : null;
  const sung = await sungCheckFor(engine, plan, words, previous?.sungCheck);
  return {
    document: {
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
      words,
      hits: measured.hits,
      display,
      earCheck: words && plan.alignment ? buildEarCheck(words.words, plan.alignment.lines, { confMin: EAR_CHECK_CONF_MIN }) : null,
      alignment: timed?.summary ?? null,
      sungCheck: sung.check,
      sectionsFrom: measured.sectionsFrom,
      correctionsRevision: plan.corrections.revision,
      notes,
    },
    alignedSeconds: timed?.alignedSeconds ?? null,
    transcribedSeconds: sung.transcribedSeconds,
  };
}

export async function readSongAnalysisDocument(engine: Engine, songArtifactId: string): Promise<SongAnalysisDocument | null> {
  const json = await readArtifactJson(engine, songArtifactId, SONG_ANALYSIS.sidecar);
  if (!json || typeof json !== "object") return null;
  const document = json as Partial<SongAnalysisDocument>;
  if (document.version !== 1 || document.analyzer !== SONG_ANALYZER || !document.beats || !document.audio) return null;
  return document as SongAnalysisDocument;
}

export function hasSungCheck(document: SongAnalysisDocument | null): boolean {
  return Boolean(document?.sungCheck);
}

export function rederiveRequest(artifactId: string, document: SongAnalysisDocument): SongPlanRequest {
  return {
    songArtifactId: artifactId,
    lyricsAssetId: document.lyricsAssetId,
    displayAssetId: document.displayAssetId,
    separate: false,
    checkSung: hasSungCheck(document),
  };
}

function sameStems(document: SongAnalysisDocument, plan: SongPlan): boolean {
  const current = plan.inputs.stems.kind === "stems" ? plan.inputs.stems.stems : null;
  const before = document.inputs.stems;
  if (!current || !before) return !current && !before;
  const names = new Set([...Object.keys(current), ...Object.keys(before)]);
  return [...names].every((name) => current[name]?.sourceHash === before[name]?.sourceHash && current[name]?.artifactId === before[name]?.artifactId);
}

export function staleReasons(document: SongAnalysisDocument, plan: SongPlan): string[] {
  const reasons: string[] = [];
  if (document.audio.sourceHash !== plan.song.songHash) reasons.push("the song's audio changed");
  if (!sameStems(document, plan)) reasons.push("the song's stems changed");
  if (document.inputs.lyrics?.sourceHash !== plan.inputs.lyrics?.sourceHash) reasons.push("the lyrics sheet changed");
  if (document.inputs.display?.sourceHash !== plan.inputs.display?.sourceHash) reasons.push("the display sheet changed");
  if (document.inputs.correctionsHash !== plan.inputs.correctionsHash) reasons.push(CORRECTIONS_CHANGED);
  return reasons;
}

export async function staleSongAnalysis(engine: Engine, songArtifactId: string, document: SongAnalysisDocument): Promise<string[]> {
  try {
    return staleReasons(document, await planSong(engine, rederiveRequest(songArtifactId, document)));
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}
