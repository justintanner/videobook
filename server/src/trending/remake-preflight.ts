import { computeEstimate, type CostEstimate } from "@apicity/cost";
import type { ElevenLabsSpeechToTextRequest, ElevenLabsTranscript, ElevenLabsTranscriptWord } from "@apicity/elevenlabs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine } from "videobook-engine";
import { getApiKey } from "../api-key.js";
import { withBookContext } from "../book-context.js";
import { joinsWithoutSpace } from "../captions/script.js";
import { ELEVENLABS_SCRIBE_MODEL } from "../elevenlabs-audio-extension.js";
import { extractMp3, type ProbeResult } from "../ffmpeg.js";
import { elevenLabsClient } from "../media/elevenlabs-client.js";
import { withUsageCostHints } from "../provider-usage.js";
import { DEFAULT_SCENE_MIN_SCORE, selectSceneCuts } from "../scene-cuts.js";
import { contrastCuts, detectSceneSamples } from "../scene-detect.js";
import { readAssetTranscript, TIMED_TRANSCRIPT_FILE } from "../transcript-projection.js";
import { joinUnspacedLetters } from "../transcript-words.js";
import {
  HEYGEN_R2V_MAX_DURATION_SECONDS,
  HEYGEN_R2V_MIN_DURATION_SECONDS,
} from "./remake-config.js";

const TARGET_PORTRAIT_ASPECT = 9 / 16;
const MAX_PORTRAIT_ASPECT_DEVIATION = 0.15;
const SCENE_CUT_EDGE_MARGIN_SECONDS = 0.5;
const SCENE_CUT_STRONG_RAW_SCORE = 12;
const TRANSCRIPTION_TIMEOUT_MS = 2 * 60_000;
const MAX_TRANSCRIPT_CHARS = 1800;

const COMMON_ASPECT_LABELS: ReadonlyArray<{ ratio: number; label: string }> = [
  { ratio: 1, label: "1:1" },
  { ratio: 9 / 16, label: "9:16" },
  { ratio: 16 / 9, label: "16:9" },
  { ratio: 3 / 4, label: "3:4" },
  { ratio: 4 / 3, label: "4:3" },
  { ratio: 4 / 5, label: "4:5" },
  { ratio: 5 / 4, label: "5:4" },
  { ratio: 2 / 3, label: "2:3" },
  { ratio: 3 / 2, label: "3:2" },
  { ratio: 9 / 21, label: "9:21" },
  { ratio: 21 / 9, label: "21:9" },
];

export class MissingRemakeApiKeyError extends Error {}

export interface AspectRatioCheckPass {
  ok: true;
  displayWidth: number;
  displayHeight: number;
  aspect: number;
}

export interface AspectRatioCheckFail {
  ok: false;
  displayWidth: number;
  displayHeight: number;
  aspect: number;
  reason: string;
}

export type AspectRatioCheckResult = AspectRatioCheckPass | AspectRatioCheckFail;

export interface CutFreeWindow {
  startSeconds: number;
  endSeconds: number;
}

export interface CandidateTranscriptSegment {
  startSeconds: number;
  endSeconds: number;
  speaker?: string;
  text: string;
}

export interface CandidateTranscript {
  kind: "timed" | "plain" | "silence" | "no-audio";
  languageCode?: string | null;
  text: string;
  segments: CandidateTranscriptSegment[];
  audioEvents: string[];
}

function formatAspectLabel(width: number, height: number): string {
  const ratio = width / height;
  for (const candidate of COMMON_ASPECT_LABELS) {
    if (Math.abs(ratio - candidate.ratio) / candidate.ratio <= 0.025) {
      return candidate.label;
    }
  }
  return `${ratio.toFixed(2)}:1`;
}

export function checkRemakeAspectRatio(
  probe: Pick<ProbeResult, "width" | "height" | "videoStream">,
): AspectRatioCheckResult {
  const video = probe.videoStream?.video;
  const rawWidth = video?.width ?? probe.width;
  const rawHeight = video?.height ?? probe.height;
  const sar = video?.pixelAspect ?? { numerator: 1, denominator: 1 };
  const rotation = video?.rotationDegrees ?? 0;
  const scaledWidth = rawWidth * (sar.numerator / sar.denominator);
  const scaledHeight = rawHeight;
  const rotated = Math.abs(rotation) % 180 === 90;
  const displayWidth = Math.round(rotated ? scaledHeight : scaledWidth);
  const displayHeight = Math.round(rotated ? scaledWidth : scaledHeight);
  if (displayWidth <= 0 || displayHeight <= 0) {
    return {
      ok: false,
      displayWidth: 0,
      displayHeight: 0,
      aspect: 0,
      reason: "Source video dimensions are missing",
    };
  }
  const aspect = displayWidth / displayHeight;
  const deviation = Math.abs(aspect - TARGET_PORTRAIT_ASPECT) / TARGET_PORTRAIT_ASPECT;
  if (deviation > MAX_PORTRAIT_ASPECT_DEVIATION) {
    const label = formatAspectLabel(displayWidth, displayHeight);
    return {
      ok: false,
      displayWidth,
      displayHeight,
      aspect,
      reason: `Source aspect ratio ${displayWidth}x${displayHeight} (${label}) is not near 9:16`,
    };
  }
  return { ok: true, displayWidth, displayHeight, aspect };
}

function formatCutList(cuts: readonly number[]): string {
  return cuts.map((t) => `${t.toFixed(1)}s`).join(", ");
}

export function extractRemakeSceneCuts(
  samples: readonly { t: number; score: number }[],
  durationSeconds: number,
): number[] {
  if (samples.length < 3 || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return [];
  const rawCuts = contrastCuts([...samples]);
  const qualified = rawCuts.filter((cut) => {
    if (cut.score >= DEFAULT_SCENE_MIN_SCORE) return true;
    const peakRaw = samples.reduce((max, sample) => (
      Math.abs(sample.t - cut.t) <= 0.2 ? Math.max(max, sample.score) : max
    ), 0);
    return peakRaw >= SCENE_CUT_STRONG_RAW_SCORE;
  });
  if (qualified.length === 0) return [];
  const selected = selectSceneCuts(
    {
      assetId: "",
      durationSeconds,
      fps: 30,
      cuts: qualified,
      settles: [],
      filmstrip: null,
    },
    { minScore: 0, minSceneSeconds: SCENE_CUT_EDGE_MARGIN_SECONDS },
  );
  return selected.map((t) => Number(t.toFixed(2)));
}

export async function detectRemakeSceneCuts(
  videoPath: string,
  durationSeconds: number,
  signal?: AbortSignal,
): Promise<number[]> {
  const samples = await detectSceneSamples(videoPath, { signal });
  return extractRemakeSceneCuts(samples, durationSeconds);
}

export function sceneCutsInWindow(
  cuts: readonly number[],
  startSeconds: number,
  endSeconds: number,
  edgeMarginSeconds = SCENE_CUT_EDGE_MARGIN_SECONDS,
): number[] {
  return cuts.filter((t) => t > startSeconds + edgeMarginSeconds && t < endSeconds - edgeMarginSeconds);
}

export function cutFreeWindows(
  cuts: readonly number[],
  durationSeconds: number,
): CutFreeWindow[] {
  const validCuts = cuts
    .filter((t) => Number.isFinite(t) && t > 0 && t < durationSeconds)
    .sort((left, right) => left - right);
  const boundaries = [0, ...validCuts, durationSeconds];
  const spans: CutFreeWindow[] = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const startSeconds = Number(boundaries[index]!.toFixed(2));
    const endSeconds = Number(boundaries[index + 1]!.toFixed(2));
    if (endSeconds > startSeconds) {
      spans.push({ startSeconds, endSeconds });
    }
  }
  return spans;
}

export function checkRemakeSceneCutsForClip(
  cuts: readonly number[],
  durationSeconds: number,
): { ok: true; continuousSpans: CutFreeWindow[] } | { ok: false; reason: string } {
  if (durationSeconds <= HEYGEN_R2V_MAX_DURATION_SECONDS + 0.05) {
    const inside = sceneCutsInWindow(cuts, 0, durationSeconds);
    if (inside.length > 0) {
      return {
        ok: false,
        reason: `Clip contains scene cut(s) at ${formatCutList(inside)} (single continuous shot required)`,
      };
    }
    return {
      ok: true,
      continuousSpans: [{ startSeconds: 0, endSeconds: Number(durationSeconds.toFixed(2)) }],
    };
  }
  const spans = cutFreeWindows(cuts, durationSeconds).filter(
    (span) => span.endSeconds - span.startSeconds >= HEYGEN_R2V_MIN_DURATION_SECONDS,
  );
  if (spans.length === 0) {
    return {
      ok: false,
      reason: `No cut-free ${HEYGEN_R2V_MIN_DURATION_SECONDS}s+ window available (scene cuts at ${formatCutList(cuts)})`,
    };
  }
  return { ok: true, continuousSpans: spans };
}

export function checkRemakeSceneCutsForWindow(
  cuts: readonly number[],
  startSeconds: number,
  endSeconds: number,
): { ok: true } | { ok: false; reason: string } {
  const inside = sceneCutsInWindow(cuts, startSeconds, endSeconds);
  if (inside.length > 0) {
    return {
      ok: false,
      reason: `Selected window ${startSeconds.toFixed(1)}s-${endSeconds.toFixed(1)}s contains scene cut(s) at ${formatCutList(inside)}`,
    };
  }
  return { ok: true };
}

export function estimateTranscriptionPass(durationSeconds: number): CostEstimate {
  const billedSeconds = Number.isFinite(durationSeconds) && durationSeconds > 0
    ? durationSeconds
    : 1;
  return computeEstimate({
    provider: "elevenlabs",
    payload: { model_id: ELEVENLABS_SCRIBE_MODEL },
    costHints: { durationSeconds: billedSeconds },
  });
}

function normalizedChannels(raw: unknown): ElevenLabsTranscript[] {
  if (typeof raw !== "object" || raw === null) return [];
  const record = raw as Record<string, unknown>;
  if (Array.isArray(record.words)) return [record as unknown as ElevenLabsTranscript];
  if (Array.isArray(record.transcripts)) {
    return record.transcripts.filter(
      (entry): entry is ElevenLabsTranscript => typeof entry === "object" && entry !== null && Array.isArray((entry as Record<string, unknown>).words),
    );
  }
  return [];
}

function joinSegmentWords(words: readonly { text: string; spaceBefore: boolean }[]): string {
  let out = "";
  for (const word of words) {
    const token = word.text.trim();
    if (!token) continue;
    const glue = out.length > 0 && (word.spaceBefore || !joinsWithoutSpace(out, token));
    out += glue ? ` ${token}` : token;
  }
  return out.replace(/\s+([,.;:!?])/gu, "$1").trim();
}

export function transcriptFromElevenLabsResponse(raw: unknown): CandidateTranscript | null {
  const channels = normalizedChannels(raw);
  if (channels.length === 0) {
    if (typeof raw === "object" && raw !== null && typeof (raw as Record<string, unknown>).text === "string") {
      const text = String((raw as Record<string, unknown>).text).trim();
      const languageCode = typeof (raw as Record<string, unknown>).language_code === "string"
        ? String((raw as Record<string, unknown>).language_code)
        : null;
      return text
        ? { kind: "plain", languageCode, text, segments: [], audioEvents: [] }
        : { kind: "silence", languageCode, text: "", segments: [], audioEvents: [] };
    }
    return null;
  }

  const languageCode = [...channels].sort((a, b) => (b.language_probability ?? 0) - (a.language_probability ?? 0))[0]?.language_code ?? null;
  const audioEvents: string[] = [];
  const seenEvents = new Set<string>();
  const timedWords: Array<ElevenLabsTranscriptWord & { spaceBefore: boolean }> = [];

  for (const channel of channels) {
    const rawWords = Array.isArray(channel.words) ? channel.words : [];
    const tokens = joinUnspacedLetters(rawWords);
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]!;
      if (token.type === "audio_event") {
        const label = token.text.trim();
        if (label && !seenEvents.has(label.toLowerCase())) {
          seenEvents.add(label.toLowerCase());
          audioEvents.push(label);
        }
        continue;
      }
      if (token.type === "spacing") continue;
      if (!token.text.trim()) continue;
      timedWords.push({
        ...token,
        spaceBefore: index > 0 && tokens[index - 1]?.type === "spacing",
      });
    }
  }

  timedWords.sort((left, right) => (left.start ?? 0) - (right.start ?? 0));
  const drafts: Array<{
    startSeconds: number;
    endSeconds: number;
    speaker?: string;
    words: Array<{ text: string; spaceBefore: boolean }>;
  }> = [];

  for (const word of timedWords) {
    const start = Number.isFinite(word.start) ? word.start : 0;
    const end = Number.isFinite(word.end) && word.end >= start ? word.end : start;
    const speaker = typeof word.speaker_id === "string" && word.speaker_id.trim() ? word.speaker_id.trim() : undefined;
    const previous = drafts.at(-1);
    if (
      previous
      && previous.speaker === speaker
      && start - previous.endSeconds <= 1.25
      && end - previous.startSeconds <= 15
    ) {
      previous.endSeconds = Math.max(previous.endSeconds, end);
      previous.words.push({ text: word.text, spaceBefore: word.spaceBefore });
    } else {
      drafts.push({
        startSeconds: start,
        endSeconds: end,
        ...(speaker ? { speaker } : {}),
        words: [{ text: word.text, spaceBefore: word.spaceBefore }],
      });
    }
  }

  const segments: CandidateTranscriptSegment[] = drafts
    .map((draft) => ({
      startSeconds: Number(draft.startSeconds.toFixed(2)),
      endSeconds: Number(draft.endSeconds.toFixed(2)),
      ...(draft.speaker ? { speaker: draft.speaker } : {}),
      text: joinSegmentWords(draft.words),
    }))
    .filter((segment) => segment.text.length > 0);

  const combinedText = channels
    .map((channel) => (typeof channel.text === "string" ? channel.text.trim() : ""))
    .filter(Boolean)
    .join(" ")
    .trim()
    || segments.map((segment) => segment.text).join(" ").trim();

  if (segments.length === 0 && !combinedText) {
    return { kind: "silence", languageCode, text: "", segments: [], audioEvents };
  }
  if (segments.length === 0) {
    return { kind: "plain", languageCode, text: combinedText, segments: [], audioEvents };
  }
  return {
    kind: "timed",
    languageCode,
    text: combinedText,
    segments,
    audioEvents,
  };
}

export async function readCachedCandidateTranscript(
  engine: Engine,
  artifactId: string,
): Promise<CandidateTranscript | null> {
  const timedRead = await engine.files.read(artifactId, TIMED_TRANSCRIPT_FILE);
  if (timedRead.ok) {
    try {
      const parsed = transcriptFromElevenLabsResponse(JSON.parse(timedRead.value.toString("utf8")));
      if (parsed) return parsed;
    } catch {
      void 0;
    }
  }
  const existing = await readAssetTranscript(engine, artifactId);
  if (existing.kind === "missing") return null;
  if (existing.kind === "silence") {
    return { kind: "silence", languageCode: null, text: "", segments: [], audioEvents: [] };
  }
  if (existing.kind === "plain") {
    return { kind: "plain", languageCode: null, text: existing.text, segments: [], audioEvents: [] };
  }
  return {
    kind: "timed",
    languageCode: existing.languageCode,
    text: existing.text,
    segments: existing.words.length > 0
      ? [{
          startSeconds: Number(existing.words[0]!.start.toFixed(2)),
          endSeconds: Number(existing.words[existing.words.length - 1]!.end.toFixed(2)),
          ...(existing.words[0]?.speakerId ? { speaker: existing.words[0].speakerId } : {}),
          text: existing.text,
        }]
      : [],
    audioEvents: [],
  };
}

async function readCandidateAudioBlob(
  engine: Engine,
  artifactId: string,
  videoPath: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const existingMp3 = await engine.files.read(artifactId, "original.mp3");
  if (existingMp3.ok && existingMp3.value.length > 0) {
    return new Blob([new Uint8Array(existingMp3.value)], { type: "audio/mpeg" });
  }
  const scratch = await mkdtemp(join(tmpdir(), "videobook-remake-audio-"));
  try {
    const mp3Path = join(scratch, "audio.mp3");
    try {
      await extractMp3(videoPath, mp3Path, signal);
      const mp3Bytes = await readFile(mp3Path);
      if (mp3Bytes.length > 0) {
        return new Blob([new Uint8Array(mp3Bytes)], { type: "audio/mpeg" });
      }
    } catch (extractErr) {
      if (signal?.aborted) throw extractErr;
    }
    const videoBytes = await readFile(videoPath);
    return new Blob([new Uint8Array(videoBytes)], { type: "video/mp4" });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function transcribeRemakeCandidate(input: {
  engine: Engine;
  bookId: string;
  artifactId: string;
  videoPath: string;
  durationSeconds: number;
  signal?: AbortSignal;
}): Promise<CandidateTranscript> {
  const apiKey = getApiKey("ELEVENLABS_API_KEY");
  if (!apiKey) {
    throw new MissingRemakeApiKeyError("ELEVENLABS_API_KEY is not set");
  }
  const audioBlob = await readCandidateAudioBlob(input.engine, input.artifactId, input.videoPath, input.signal);
  const provider = elevenLabsClient({ apiKey, timeout: TRANSCRIPTION_TIMEOUT_MS });
  const request: ElevenLabsSpeechToTextRequest = {
    model_id: ELEVENLABS_SCRIBE_MODEL,
    file: audioBlob,
    tag_audio_events: true,
    diarize: true,
  };
  const billedSeconds = Number.isFinite(input.durationSeconds) && input.durationSeconds > 0
    ? input.durationSeconds
    : 1;
  const response = await withBookContext(
    {
      bookId: input.bookId,
      engine: input.engine,
      operation: "trending_remake",
      artifactId: input.artifactId,
      model: ELEVENLABS_SCRIBE_MODEL,
    },
    () => withUsageCostHints(
      { durationSeconds: billedSeconds },
      () => provider.v1.speechToText(request, input.signal),
    ),
  );
  await input.engine.files.write(input.artifactId, TIMED_TRANSCRIPT_FILE, JSON.stringify(response, null, 2));
  return transcriptFromElevenLabsResponse(response) ?? {
    kind: "silence",
    languageCode: null,
    text: "",
    segments: [],
    audioEvents: [],
  };
}

export function formatCandidateTranscript(transcript: CandidateTranscript | undefined): string {
  if (!transcript) return "[not transcribed]";
  if (transcript.kind === "no-audio") return "[no audio track]";
  if (transcript.kind === "silence") {
    return transcript.audioEvents.length > 0
      ? `[no spoken words; audio events: ${transcript.audioEvents.join(", ")}]`
      : "[no speech or lyrics detected]";
  }
  const headerParts: string[] = [];
  if (transcript.languageCode) headerParts.push(`language=${transcript.languageCode}`);
  if (transcript.audioEvents.length > 0) headerParts.push(`events=${transcript.audioEvents.join(", ")}`);
  const header = headerParts.length > 0 ? `(${headerParts.join("; ")}) ` : "";
  if (transcript.kind === "timed" && transcript.segments.length > 0) {
    const lines = transcript.segments.map((segment) => {
      const speaker = segment.speaker ? ` ${segment.speaker}` : "";
      return `[${segment.startSeconds.toFixed(1)}s-${segment.endSeconds.toFixed(1)}s${speaker}] ${segment.text}`;
    });
    return `${header}${lines.join(" | ")}`.slice(0, MAX_TRANSCRIPT_CHARS);
  }
  return `${header}${transcript.text}`.slice(0, MAX_TRANSCRIPT_CHARS);
}
