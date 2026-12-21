import type { SongAnalysisDocument } from "./analyze.js";
import type { SongCorrections } from "./corrections.js";
import { correctionsSummary } from "./corrections.js";
import { roundTo } from "./dsp.js";

export const SUMMARY_INCLUDES = ["beats", "downbeats", "tempo", "hits", "envelopes", "words", "display"] as const;

export type SummaryInclude = (typeof SUMMARY_INCLUDES)[number];

export interface SummaryWindow {
  start: number;
  end: number;
}

const EAR_CHECK_ITEMS = 20;
const SUNG_LINES = 20;

function wordStatistics(document: SongAnalysisDocument): Record<string, number> | null {
  const words = document.words?.words;
  if (!words) return null;
  const timed = words.filter((word) => word.t0 !== null && word.t1 !== null);
  const confidences = timed.map((word) => word.conf);
  return {
    count: words.length,
    timed: timed.length,
    interpolated: words.filter((word) => word.src === "interp").length,
    lines: document.words?.lines.length ?? 0,
    gaps: document.words?.gaps.length ?? 0,
    min_conf: confidences.length > 0 ? roundTo(Math.min(...confidences), 3) : 0,
    mean_conf: confidences.length > 0 ? roundTo(confidences.reduce((sum, value) => sum + value, 0) / confidences.length, 3) : 0,
  };
}

function alignmentSummary(document: SongAnalysisDocument): Record<string, unknown> | null {
  const alignment = document.alignment;
  if (!alignment) return null;
  return {
    aligner: alignment.aligner,
    audio: alignment.source,
    mapped_by: alignment.via,
    loss: roundTo(alignment.loss, 3),
    lag_ms: roundTo(alignment.lagSeconds * 1000, 2),
    aligned_at: alignment.alignedAt,
  };
}

function sungSummary(document: SongAnalysisDocument): Record<string, unknown> | null {
  const check = document.sungCheck;
  if (!check) return null;
  return {
    audio: check.source,
    model: check.model,
    heard_words: check.heardWords,
    lines_sung_differently: check.lines.length,
    lines: check.lines.slice(0, SUNG_LINES),
    checked_at: check.checkedAt,
  };
}

function inWindow(times: readonly number[], window: SummaryWindow): number[] {
  return times.filter((t) => t >= window.start && t <= window.end);
}

function envelopeWindow(values: readonly number[], fps: number, window: SummaryWindow): number[] {
  return values.slice(Math.max(0, Math.floor(window.start * fps)), Math.ceil(window.end * fps) + 1);
}

function included(document: SongAnalysisDocument, include: readonly SummaryInclude[], window: SummaryWindow): Record<string, unknown> {
  const { beats, hits } = document;
  const parts: Record<SummaryInclude, () => unknown> = {
    beats: () => inWindow(beats.beats, window),
    downbeats: () => inWindow(beats.downbeats, window),
    tempo: () => beats.tempo,
    hits: () => ({
      kick: inWindow(hits.kick, window),
      snare: inWindow(hits.snare, window),
      hat: inWindow(hits.hat, window),
      impacts: hits.hits.filter((hit) => hit.t >= window.start && hit.t <= window.end),
      risers: hits.risers.filter((riser) => riser.t1 >= window.start && riser.t0 <= window.end),
      fills: hits.fills.filter((fill) => fill.t1 >= window.start && fill.t0 <= window.end),
      vocal_entries: inWindow(hits.vocal_entries, window),
    }),
    envelopes: () => ({
      fps: hits.fps,
      start: roundTo(Math.max(0, Math.floor(window.start * hits.fps)) / hits.fps, 3),
      ...Object.fromEntries(Object.entries(hits.env24).map(([name, values]) => [name, envelopeWindow(values, hits.fps, window)])),
    }),
    words: () => document.words?.words.filter((word) => word.t0 === null || (word.t0 >= window.start && word.t0 <= window.end)) ?? null,
    display: () => document.display?.filter((line) => line.t1 >= window.start && line.t0 <= window.end) ?? null,
  };
  return Object.fromEntries(include.map((name) => [name, parts[name]()]));
}

export function songSummary(document: SongAnalysisDocument, corrections: SongCorrections): Record<string, unknown> {
  const { beats, hits } = document;
  return {
    asset_id: document.audio.artifactId,
    revision: corrections.revision,
    duration: document.audio.duration,
    mode: document.stems,
    low_confidence: beats.low_confidence,
    tempo: { bpm: beats.bpm, start: beats.tempo_start, end: beats.tempo_end, range: beats.tempo_range },
    bars: {
      phase: beats.downbeat_phase,
      method: beats.downbeat_method,
      kick_vote: beats.downbeat_vote,
      vote_share: roundTo(beats.downbeat_votes.kick.share, 3),
      count: beats.downbeats.length,
    },
    beats: beats.beats.length,
    snapped_share: beats.snapped_share,
    sections: beats.sections.map((section) => ({
      name: section.name, t0: section.t0, t1: section.t1, bar0: section.bar0, bar1: section.bar1, source: section.source,
      ...(section.unconfirmed ? { unconfirmed: true } : {}),
    })),
    sections_from: document.sectionsFrom,
    words: wordStatistics(document),
    alignment: alignmentSummary(document),
    ear_check: (document.earCheck ?? []).slice(0, EAR_CHECK_ITEMS),
    sung_check: sungSummary(document),
    corrections: correctionsSummary(corrections, document.words?.lines.map((line) => line.text) ?? null),
    hits: {
      kick: hits.kick.length,
      snare: hits.snare.length,
      hat: hits.hat.length,
      impacts: hits.hits.length,
      risers: hits.risers.length,
      fills: hits.fills.length,
      vocal_entries: hits.vocal_entries.length,
    },
    stems: document.stemAssets,
    stem_source: document.stemSource,
    stem_lag_ms: document.stemLag ? roundTo(document.stemLag.seconds * 1000, 2) : null,
    lyrics_asset_id: document.lyricsAssetId,
    display_asset_id: document.displayAssetId,
    notes: [...beats.notes, ...document.notes],
    analyzed_at: document.analyzedAt,
  };
}

export function summaryIncludes(document: SongAnalysisDocument, include: readonly SummaryInclude[], window: SummaryWindow): Record<string, unknown> {
  return include.length > 0 ? { include: included(document, include, window) } : {};
}
