import type { Engine } from "videobook-engine";
import { z } from "zod";
import { fileObjectHash } from "../analysis-sidecars.js";
import type { EngineAnalysis } from "./export.js";

export const SONG_ANALYSIS_FILE = ".song-analysis.json";

const finite = z.number().refine(Number.isFinite, "must be a finite number");
const times = z.array(finite);

const sectionSchema = z.looseObject({ name: z.string(), t0: finite, t1: finite, energy: finite.optional() });

const beatsSchema = z.looseObject({
  duration: finite.positive(),
  beats: times,
  downbeats: times,
  sections: z.array(sectionSchema),
  tempo: z.array(z.looseObject({ t: finite, bpm: finite })).optional(),
  downbeat_phase: finite.optional(),
  rms24: times.optional(),
});

const wordSchema = z.looseObject({
  w: z.string(),
  line: z.number().int().min(0),
  t0: finite.nullable(),
  t1: finite.nullable(),
  conf: finite.nullable().optional(),
});

const wordsSchema = z.looseObject({
  words: z.array(wordSchema),
  lines: z.array(z.looseObject({ line: z.number().int().min(0), text: z.string() })),
});

const hitPoint = z.looseObject({ t: finite, score: finite });

const hitsSchema = z.looseObject({
  kick: times,
  snare: times,
  hat: times,
  hits: z.array(hitPoint),
  risers: z.array(z.looseObject({ t0: finite, t1: finite, land: finite })),
  fills: z.array(z.looseObject({ t0: finite, t1: finite })),
  vocal_entries: times,
  env24: z.record(z.string(), times),
});

const tokenSchema = z.looseObject({ txt: z.string(), t0: finite, t1: finite, st: z.string().optional(), n: finite.optional() });

const displaySchema = z.array(z.looseObject({
  line: z.number().int().nullable(),
  kind: z.string(),
  text: z.string(),
  t0: finite,
  t1: finite,
  tokens: z.array(tokenSchema),
}));

const songAnalysisSchema = z.looseObject({
  version: z.number().int().positive(),
  audio: z.looseObject({ duration: finite.positive() }),
  beats: beatsSchema,
  words: wordsSchema,
  hits: hitsSchema.nullable().optional(),
  display: displaySchema.nullable().optional(),
});

export interface SongAnalysis {
  analysis: EngineAnalysis;
  duration: number;
  analysisHash: string;
}

export class SongAnalysisMissing extends Error {}

export async function readSongAnalysis(engine: Engine, songArtifactId: string): Promise<SongAnalysis> {
  const read = await engine.files.read(songArtifactId, SONG_ANALYSIS_FILE);
  if (!read.ok) {
    if (read.error.code === "NOT_FOUND") throw new SongAnalysisMissing(`Song ${songArtifactId} has no lyric analysis (${SONG_ANALYSIS_FILE}) yet: analyse the song first.`);
    throw new Error(`Could not read ${SONG_ANALYSIS_FILE} on ${songArtifactId}: ${read.error.message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(read.value.toString("utf8"));
  } catch {
    throw new Error(`${SONG_ANALYSIS_FILE} on ${songArtifactId} is not JSON`);
  }
  const parsed = songAnalysisSchema.safeParse(json);
  if (!parsed.success) throw new Error(`${SONG_ANALYSIS_FILE} on ${songArtifactId} is not a song analysis: ${z.prettifyError(parsed.error)}`);
  const analysisHash = await fileObjectHash(engine, songArtifactId, SONG_ANALYSIS_FILE);
  if (!analysisHash) throw new Error(`${SONG_ANALYSIS_FILE} on ${songArtifactId} has no stored content`);
  const { beats, words, hits, display, audio } = parsed.data;
  return {
    analysis: { beats, words, hits: hits ?? null, display: display ?? null } as EngineAnalysis,
    duration: audio.duration,
    analysisHash,
  };
}
