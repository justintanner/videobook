import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Engine } from "videobook-engine";
import { z } from "zod";
import type { SidecarInput } from "../analysis-sidecars.js";
import { cachedSidecarAnalysis, readArtifactJson, recordSidecarAnalysis } from "../analysis-sidecars.js";
import { requireApiKey } from "../api-key.js";
import { currentBookContext, withBookContext } from "../book-context.js";
import { runFfmpeg } from "../ffmpeg.js";
import type { SongMedia } from "../lyric-video/media.js";
import { elevenLabsClient } from "../media/elevenlabs-client.js";
import { elevenLabsSecondsCostUsd, withUsageCostHints } from "../provider-usage.js";
import { withSheetScratch } from "../tools/sheet-image.js";
import type { AlignmentResponse } from "./align.js";
import { alignmentText, SONG_ALIGNER } from "./align.js";
import type { SongInputHash } from "./components.js";
import { SONG_ALIGNMENT, songAlignmentRecord } from "./components.js";
import type { SongStems } from "./stems.js";

export type AlignmentSource = "vocals" | "mix";

export interface AlignmentAudio extends SongInputHash {
  path: string;
}

export interface AlignmentPlan {
  source: AlignmentSource;
  audio: AlignmentAudio;
  lines: string[];
  text: string;
  textHash: string;
  record: SidecarInput;
  cached: boolean;
}

export interface SongAlignmentDocument {
  version: 1;
  aligner: string;
  songArtifactId: string;
  audio: SongInputHash & { source: AlignmentSource; lagSeconds: number; durationSeconds: number };
  text: string;
  response: AlignmentResponse;
  alignedAt: string;
}

const ALIGNMENT_ENDPOINT = "forced-alignment";
const ALIGNMENT_TIMEOUT_MS = 10 * 60_000;
const ALIGNMENT_SAMPLE_RATE = 16_000;

const timedText = { text: z.string(), start: z.number(), end: z.number() };

const responseSchema = z.object({
  characters: z.array(z.object(timedText)),
  words: z.array(z.object({ ...timedText, loss: z.number() })),
  loss: z.number(),
});

const documentSchema = z.object({
  version: z.literal(1),
  aligner: z.string(),
  songArtifactId: z.string(),
  audio: z.object({
    artifactId: z.string(),
    sourceHash: z.string(),
    source: z.enum(["vocals", "mix"]),
    lagSeconds: z.number(),
    durationSeconds: z.number(),
  }),
  text: z.string(),
  response: responseSchema,
  alignedAt: z.string(),
});

export function alignmentCostUsd(seconds: number): number | null {
  return elevenLabsSecondsCostUsd({ endpoint: ALIGNMENT_ENDPOINT }, seconds);
}

function textHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function alignmentAudio(song: SongMedia, stems: SongStems | null): { source: AlignmentSource; audio: AlignmentAudio } {
  const vocals = stems?.files.find((file) => file.name === "vocals");
  if (vocals) return { source: "vocals", audio: { artifactId: vocals.artifactId, sourceHash: vocals.hash, path: vocals.path } };
  return { source: "mix", audio: { artifactId: song.artifactId, sourceHash: song.songHash, path: song.path } };
}

export async function alignmentPlan(engine: Engine, song: SongMedia, stems: SongStems | null, lines: string[]): Promise<AlignmentPlan> {
  const { source, audio } = alignmentAudio(song, stems);
  const text = alignmentText(lines);
  const hash = textHash(text);
  const record = songAlignmentRecord({ songArtifactId: song.artifactId, songHash: song.songHash, audio, textHash: hash, aligner: SONG_ALIGNER });
  return { source, audio, lines, text, textHash: hash, record, cached: await cachedSidecarAnalysis(engine, SONG_ALIGNMENT, record) };
}

function lagFilter(lagSeconds: number): string[] {
  if (lagSeconds > 0) return ["-af", `atrim=start=${lagSeconds.toFixed(6)},asetpts=PTS-STARTPTS`];
  if (lagSeconds < 0) return ["-af", `adelay=${(-lagSeconds * 1000).toFixed(3)}:all=1`];
  return [];
}

async function flacFor(plan: AlignmentPlan, lagSeconds: number, durationSeconds: number, scratch: string, signal: AbortSignal): Promise<Blob> {
  const output = join(scratch, "aligned.flac");
  await runFfmpeg([
    "-y", "-i", plan.audio.path, "-vn", ...lagFilter(lagSeconds),
    "-ac", "1", "-ar", String(ALIGNMENT_SAMPLE_RATE), "-t", durationSeconds.toFixed(3), "-c:a", "flac", output,
  ], { signal });
  return new Blob([new Uint8Array(await readFile(output))], { type: "audio/flac" });
}

async function requestAlignment(songArtifactId: string, file: Blob, text: string, durationSeconds: number, signal: AbortSignal): Promise<AlignmentResponse> {
  const provider = elevenLabsClient({ apiKey: requireApiKey("ELEVENLABS_API_KEY"), timeout: ALIGNMENT_TIMEOUT_MS });
  const call = () => withUsageCostHints({ durationSeconds }, () => provider.v1.forcedAlignment({ file, text }, signal));
  const context = currentBookContext();
  const response = await (context ? withBookContext({ ...context, artifactId: songArtifactId }, call) : call());
  const parsed = responseSchema.safeParse(response);
  if (!parsed.success) throw new Error(`ElevenLabs forced alignment returned an unexpected response: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

async function cachedAlignment(engine: Engine, songArtifactId: string, plan: AlignmentPlan): Promise<SongAlignmentDocument | null> {
  if (!await cachedSidecarAnalysis(engine, SONG_ALIGNMENT, plan.record)) return null;
  const parsed = documentSchema.safeParse(await readArtifactJson(engine, songArtifactId, SONG_ALIGNMENT.sidecar));
  return parsed.success && parsed.data.text === plan.text ? parsed.data : null;
}

export async function songAlignment(
  engine: Engine,
  songArtifactId: string,
  plan: AlignmentPlan,
  audio: { lagSeconds: number; durationSeconds: number },
  signal: AbortSignal,
): Promise<{ document: SongAlignmentDocument; aligned: boolean }> {
  const cached = await cachedAlignment(engine, songArtifactId, plan);
  if (cached) return { document: cached, aligned: false };
  const lagSeconds = plan.source === "vocals" ? audio.lagSeconds : 0;
  const response = await withSheetScratch("videobook-song-align-", async (scratch) =>
    requestAlignment(songArtifactId, await flacFor(plan, lagSeconds, audio.durationSeconds, scratch, signal), plan.text, audio.durationSeconds, signal));
  const document: SongAlignmentDocument = {
    version: 1,
    aligner: SONG_ALIGNER,
    songArtifactId,
    audio: { artifactId: plan.audio.artifactId, sourceHash: plan.audio.sourceHash, source: plan.source, lagSeconds, durationSeconds: audio.durationSeconds },
    text: plan.text,
    response,
    alignedAt: new Date().toISOString(),
  };
  const written = await engine.files.write(songArtifactId, SONG_ALIGNMENT.sidecar, JSON.stringify(document, null, 2));
  if (!written.ok) throw new Error(`${SONG_ALIGNMENT.sidecar} could not be saved: ${written.error.message}`);
  await recordSidecarAnalysis(engine, SONG_ALIGNMENT, { ...plan.record, provenance: { analyzer: SONG_ALIGNER, provider: "elevenlabs", model: ALIGNMENT_ENDPOINT } });
  return { document, aligned: true };
}
