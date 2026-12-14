import { join } from "node:path";
import { findPrimaryMediaFile, type Engine } from "videobook-engine";
import { clearCaptionPreparation } from "../captions/analysis.js";
import { deleteCaptionDrafts } from "../captions/drafts.js";
import { AUDIO_OPTS, probeVideo, runFfmpeg, type ProbeResult } from "../ffmpeg.js";
import { SOUND_SIDECARS } from "../stale-sidecars.js";
import type { TrendingRemakeAudioFit, TrendingRemakeAudioRecord } from "./types.js";

const AUDIO_FIT_TOLERANCE_SECONDS = 0.05;
const MIN_DURATION_TOLERANCE_SECONDS = 0.12;

export interface ReplaceTakeAudioInput {
  takeVideoPath: string;
  sourceWindowPath: string;
  outputPath: string;
  signal?: AbortSignal;
}

export interface ReplaceTakeAudioOutput {
  hasAudio: boolean;
  fit: TrendingRemakeAudioFit;
  takeDurationSeconds: number;
  sourceAudioDurationSeconds: number | null;
  outputProbe: ProbeResult;
}

function measuredVideoDuration(probe: ProbeResult): number {
  return probe.videoDuration > 0 ? probe.videoDuration : probe.duration;
}

function measuredAudioDuration(probe: ProbeResult): number | null {
  if (!probe.hasAudio) return null;
  return probe.audioDuration !== null && probe.audioDuration > 0 ? probe.audioDuration : probe.duration;
}

function roundSeconds(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function classifyAudioFit(takeDurationSeconds: number, sourceAudioDurationSeconds: number): TrendingRemakeAudioFit {
  if (takeDurationSeconds < sourceAudioDurationSeconds - AUDIO_FIT_TOLERANCE_SECONDS) return "trimmed";
  if (takeDurationSeconds > sourceAudioDurationSeconds + AUDIO_FIT_TOLERANCE_SECONDS) return "padded-silence";
  return "exact";
}

function isAudioFit(value: unknown): value is TrendingRemakeAudioFit {
  return value === "exact" || value === "trimmed" || value === "padded-silence" || value === "silent-source";
}

export function parseTrendingRemakeAudioRecord(value: unknown): TrendingRemakeAudioRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.source !== "source-window") return null;
  if (typeof candidate.sourceArtifactId !== "string" || candidate.sourceArtifactId.length === 0) return null;
  if (typeof candidate.hasAudio !== "boolean") return null;
  if (!isAudioFit(candidate.fit)) return null;
  if (typeof candidate.takeDurationSeconds !== "number" || !Number.isFinite(candidate.takeDurationSeconds)) return null;
  if (
    candidate.sourceAudioDurationSeconds !== null
    && (typeof candidate.sourceAudioDurationSeconds !== "number" || !Number.isFinite(candidate.sourceAudioDurationSeconds))
  ) {
    return null;
  }
  if (typeof candidate.replacedAt !== "string" || candidate.replacedAt.length === 0) return null;
  return {
    source: "source-window",
    sourceArtifactId: candidate.sourceArtifactId,
    hasAudio: candidate.hasAudio,
    fit: candidate.fit,
    takeDurationSeconds: candidate.takeDurationSeconds,
    sourceAudioDurationSeconds: candidate.sourceAudioDurationSeconds,
    replacedAt: candidate.replacedAt,
  };
}

export async function primaryVideoFilePath(engine: Engine, artifactId: string): Promise<string | null> {
  const manifest = await engine.files.manifest(artifactId);
  if (!manifest.ok) return null;
  const primary = findPrimaryMediaFile(manifest.value.files, "video");
  return primary ? join(manifest.value.path, primary.name) : null;
}

export async function replaceTakeAudioWithSource(input: ReplaceTakeAudioInput): Promise<ReplaceTakeAudioOutput> {
  const takeProbe = await probeVideo(input.takeVideoPath, { signal: input.signal });
  const takeDuration = measuredVideoDuration(takeProbe);
  if (!takeProbe.videoCodec || takeProbe.width <= 0 || takeProbe.height <= 0 || takeDuration <= 0) {
    throw new Error("Remake take has no playable video stream");
  }

  const sourceProbe = await probeVideo(input.sourceWindowPath, { signal: input.signal });
  const tolerance = Math.max(1 / (takeProbe.fps || 30), MIN_DURATION_TOLERANCE_SECONDS);

  if (!sourceProbe.hasAudio) {
    await runFfmpeg([
      "-y",
      "-i", input.takeVideoPath,
      "-map", "0:v:0",
      "-an",
      "-c:v", "copy",
      "-movflags", "+faststart",
      input.outputPath,
    ], { signal: input.signal });
    const outputProbe = await probeVideo(input.outputPath, { signal: input.signal });
    const outputVideoDuration = measuredVideoDuration(outputProbe);
    if (outputProbe.hasAudio || !outputProbe.videoCodec || Math.abs(outputVideoDuration - takeDuration) > tolerance) {
      throw new Error("Silent remake audio replacement did not preserve the take video");
    }
    return {
      hasAudio: false,
      fit: "silent-source",
      takeDurationSeconds: roundSeconds(takeDuration),
      sourceAudioDurationSeconds: null,
      outputProbe,
    };
  }

  const sourceAudioDuration = measuredAudioDuration(sourceProbe) ?? sourceProbe.duration;
  const fit = classifyAudioFit(takeDuration, sourceAudioDuration);
  await runFfmpeg([
    "-y",
    "-i", input.takeVideoPath,
    "-i", input.sourceWindowPath,
    "-map", "0:v:0",
    "-map", "1:a:0",
    "-c:v", "copy",
    "-af", `apad,atrim=duration=${takeDuration},asetpts=PTS-STARTPTS`,
    ...AUDIO_OPTS,
    "-movflags", "+faststart",
    input.outputPath,
  ], { signal: input.signal });

  const outputProbe = await probeVideo(input.outputPath, { signal: input.signal });
  const outputVideoDuration = measuredVideoDuration(outputProbe);
  const outputAudioDuration = measuredAudioDuration(outputProbe) ?? outputProbe.duration;
  if (
    !outputProbe.hasAudio
    || !outputProbe.videoCodec
    || Math.abs(outputVideoDuration - takeDuration) > tolerance
    || Math.abs(outputAudioDuration - takeDuration) > tolerance
  ) {
    throw new Error("Source audio replacement did not preserve the take duration");
  }

  return {
    hasAudio: true,
    fit,
    takeDurationSeconds: roundSeconds(takeDuration),
    sourceAudioDurationSeconds: roundSeconds(sourceAudioDuration),
    outputProbe,
  };
}

export async function clearStaleAudioArtifacts(engine: Engine, artifactId: string): Promise<void> {
  const manifest = await engine.files.manifest(artifactId);
  if (manifest.ok) {
    const existing = new Set(manifest.value.files.map((file) => file.name));
    for (const stale of [...SOUND_SIDECARS, "original.mp3"]) {
      if (!existing.has(stale)) continue;
      const deleted = await engine.files.delete(artifactId, stale);
      if (!deleted.ok) throw new Error(deleted.error.message);
    }
  }
  await engine.metadata.waveforms.delete(artifactId);
  clearCaptionPreparation(engine, artifactId);
  deleteCaptionDrafts(engine, artifactId);
}

export function audioProvenanceFields(audio: TrendingRemakeAudioRecord): Record<string, unknown> {
  return {
    source_audio: audio.source,
    source_audio_artifact_id: audio.sourceArtifactId,
    audio_fit: audio.fit,
    audio_replaced_at: audio.replacedAt,
    source_audio_duration_seconds: audio.sourceAudioDurationSeconds,
  };
}
