import { createHash } from "node:crypto";
import type { Engine } from "videobook-engine";
import { z } from "zod";
import type { BeatMapConfig } from "./beat-map.js";

const SONG_CORRECTIONS_KEY = "song.corrections";

const barsSchema = z.object({
  phase: z.number().int().min(0).max(3).nullable(),
  bpmHint: z.number().positive().nullable(),
  tempoRange: z.tuple([z.number().positive(), z.number().positive()]).nullable(),
});

const correctionsSchema = z.looseObject({
  revision: z.number().int().min(0),
  updatedAt: z.string().nullable(),
  bars: barsSchema.nullable().optional(),
});

export type BarCorrection = z.infer<typeof barsSchema>;

export type SongCorrections = z.infer<typeof correctionsSchema>;

export class CorrectionsConflict extends Error {}

const EMPTY: SongCorrections = { revision: 0, updatedAt: null, bars: null };

export async function readSongCorrections(engine: Engine, songArtifactId: string): Promise<SongCorrections> {
  const read = await engine.metadata.artifacts.read<unknown>(songArtifactId, SONG_CORRECTIONS_KEY);
  if (!read.ok) return EMPTY;
  const parsed = correctionsSchema.safeParse(read.value);
  return parsed.success ? parsed.data : EMPTY;
}

export async function writeSongCorrections(
  engine: Engine,
  songArtifactId: string,
  expectedRevision: number,
  change: Partial<Pick<SongCorrections, "bars">>,
): Promise<SongCorrections> {
  const current = await readSongCorrections(engine, songArtifactId);
  if (current.revision !== expectedRevision) {
    throw new CorrectionsConflict(`The song's corrections are at revision ${current.revision}, not ${expectedRevision}: read them with op get and try again.`);
  }
  const next: SongCorrections = { ...current, ...change, revision: current.revision + 1, updatedAt: new Date().toISOString() };
  const written = await engine.metadata.artifacts.write(songArtifactId, SONG_CORRECTIONS_KEY, next);
  if (!written.ok) throw new Error(`The corrections could not be saved: ${written.error.message}`);
  return next;
}

export function correctionsHash(corrections: SongCorrections): string {
  const content = corrections as Record<string, unknown>;
  const keys = Object.keys(content).filter((key) => key !== "revision" && key !== "updatedAt" && content[key] !== null && content[key] !== undefined).sort();
  const material = JSON.stringify(keys.map((key) => [key, content[key]]));
  return createHash("sha256").update(material).digest("hex").slice(0, 16);
}

export function beatMapConfig(corrections: SongCorrections): BeatMapConfig {
  const bars = corrections.bars;
  if (!bars) return {};
  return {
    ...(bars.phase === null ? {} : { downbeatPhase: bars.phase }),
    ...(bars.bpmHint === null ? {} : { bpmHint: bars.bpmHint }),
    ...(bars.tempoRange === null ? {} : { tempoRange: bars.tempoRange }),
  };
}
