import { decodeMonoSamples } from "../audio-samples.js";
import type { BeatMapConfig, BeatMapResult } from "./beat-map.js";
import { buildBeatMap, DRUM_SAMPLE_RATE, MIX_SAMPLE_RATE } from "./beat-map.js";
import { envelope24 } from "./dsp.js";
import type { HitsAudio, HitsEdits, HitsResult } from "./hits.js";
import { analyseHits, HITS_SAMPLE_RATE } from "./hits.js";
import type { LyricBlock, SongWord } from "./lyric-sheet.js";
import type { SectionOverride, SectionsSource } from "./sections.js";
import { buildSections } from "./sections.js";
import type { StemLag } from "./stem-lag.js";
import { alignStem, measureStemLag, STEM_LAG_SAMPLE_RATE, STEM_LAG_WINDOW_SECONDS } from "./stem-lag.js";

export type StemRole = "drums" | "bass" | "other" | "vocals";

export type StemPaths = Partial<Record<StemRole, string[]>>;

export interface StemLagRequest {
  mixPath: string;
  stems: StemPaths | null;
  maxSeconds: number;
}

export interface SongMeasureRequest extends StemLagRequest {
  config: BeatMapConfig;
  blocks: LyricBlock[];
  words: SongWord[];
  sections: SectionOverride[] | null;
  hitEdits: HitsEdits;
  stemLag?: StemLag | null;
}

export interface SongMeasurement {
  beats: BeatMapResult;
  hits: HitsResult;
  sectionsFrom: SectionsSource;
  stemLag: StemLag | null;
  notes: string[];
}

interface Decoder {
  maxSeconds: number;
  signal: AbortSignal;
}

const ROLES: readonly StemRole[] = ["drums", "bass", "other", "vocals"];

function decode(path: string, sampleRate: number, decoder: Decoder, durationSeconds?: number): Promise<Float32Array> {
  return decodeMonoSamples(path, {
    sampleRate,
    maxSeconds: durationSeconds === undefined ? decoder.maxSeconds : durationSeconds + 1,
    signal: decoder.signal,
    ...(durationSeconds === undefined ? {} : { durationSeconds }),
  });
}

function addInto(target: Float32Array, source: Float32Array): void {
  const length = Math.min(target.length, source.length);
  for (let i = 0; i < length; i += 1) target[i] = target[i]! + source[i]!;
}

async function summed(paths: readonly string[], sampleRate: number, decoder: Decoder, durationSeconds?: number): Promise<Float32Array> {
  const parts: Float32Array[] = [];
  for (const path of paths) parts.push(await decode(path, sampleRate, decoder, durationSeconds));
  const total = new Float32Array(Math.max(0, ...parts.map((part) => part.length)));
  for (const part of parts) addInto(total, part);
  return total;
}

function stemPaths(stems: StemPaths | null): string[] {
  if (!stems) return [];
  return ROLES.flatMap((role) => stems[role] ?? []);
}

async function measureLag(request: StemLagRequest, decoder: Decoder): Promise<StemLag | null> {
  const paths = stemPaths(request.stems);
  if (paths.length === 0) return null;
  const mix = await decode(request.mixPath, STEM_LAG_SAMPLE_RATE, decoder, STEM_LAG_WINDOW_SECONDS);
  const stems = await summed(paths, STEM_LAG_SAMPLE_RATE, decoder, STEM_LAG_WINDOW_SECONDS);
  return measureStemLag(mix, stems, STEM_LAG_SAMPLE_RATE);
}

async function stemAt(role: StemRole, sampleRate: number, length: number, lagSeconds: number, request: SongMeasureRequest, decoder: Decoder): Promise<Float32Array | null> {
  const paths = request.stems?.[role] ?? [];
  if (paths.length === 0) return null;
  return alignStem(await summed(paths, sampleRate, decoder), sampleRate, lagSeconds, length);
}

async function hitsAudio(request: SongMeasureRequest, lagSeconds: number, decoder: Decoder): Promise<{ audio: HitsAudio; drums: boolean }> {
  const mix = await decode(request.mixPath, HITS_SAMPLE_RATE, decoder);
  const at = (role: StemRole) => stemAt(role, HITS_SAMPLE_RATE, mix.length, lagSeconds, request, decoder);
  const silent = () => new Float32Array(mix.length);
  const drums = await at("drums");
  return {
    audio: {
      mix,
      drums: drums ?? (request.stems ? silent() : mix),
      bass: (await at("bass")) ?? silent(),
      other: (await at("other")) ?? silent(),
      vocals: (await at("vocals")) ?? silent(),
    },
    drums: drums !== null,
  };
}

function withoutDrumLists(hits: HitsResult): HitsResult {
  return { ...hits, kick: [], kick_s: [], snare: [], snare_s: [], hat: [] };
}

export function measureSongStemLag(request: StemLagRequest, signal: AbortSignal): Promise<StemLag | null> {
  return measureLag(request, { maxSeconds: request.maxSeconds, signal });
}

export async function measureSong(request: SongMeasureRequest, signal: AbortSignal): Promise<SongMeasurement> {
  const decoder: Decoder = { maxSeconds: request.maxSeconds, signal };
  const notes: string[] = [];
  const stemLag = request.stemLag === undefined ? await measureLag(request, decoder) : request.stemLag;
  if (request.stems && !stemLag) notes.push("the stems' delay against the song could not be measured: stems used as they are");
  const lagSeconds = stemLag?.seconds ?? 0;
  const mix44 = await decode(request.mixPath, MIX_SAMPLE_RATE, decoder);
  const drumLength = Math.round((mix44.length * DRUM_SAMPLE_RATE) / MIX_SAMPLE_RATE);
  const drums = await stemAt("drums", DRUM_SAMPLE_RATE, drumLength, lagSeconds, request, decoder);
  const beats = buildBeatMap({ mix: mix44, drums }, request.config);
  const mixEnvelope = envelope24(mix44, MIX_SAMPLE_RATE, beats.duration);
  const vocals44 = await stemAt("vocals", MIX_SAMPLE_RATE, mix44.length, lagSeconds, request, decoder);
  const vocalsEnvelope = vocals44 ? envelope24(vocals44, MIX_SAMPLE_RATE, beats.duration) : new Float64Array(mixEnvelope.length);
  const sections = buildSections({
    blocks: request.blocks,
    words: request.words,
    beats: beats.beats,
    downbeats: beats.downbeats,
    duration: beats.duration,
    mixEnvelope,
    vocalsEnvelope,
    ...(request.sections ? { override: request.sections } : {}),
  });
  const audio = await hitsAudio(request, lagSeconds, decoder);
  const hits = analyseHits(audio.audio, beats.beats, beats.downbeats, request.hitEdits);
  if (!audio.drums) notes.push("no drum stem: kick, snare and hat lists left empty");
  return {
    beats: { ...beats, sections: sections.sections, notes: [...beats.notes, ...sections.notes] },
    hits: audio.drums ? hits : withoutDrumLists(hits),
    sectionsFrom: sections.from,
    stemLag,
    notes,
  };
}
