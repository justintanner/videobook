import type { Engine } from "videobook-engine";
import { z } from "zod";
import { latestComponentJob, isActiveJob } from "../analysis-components.js";
import { requestSidecarAnalysis } from "../analysis-sidecars.js";
import type { AnalyzeSongJobResult } from "../jobs/analyze-song.js";
import { waitForBookJob } from "../queue.js";
import type { SongAnalysisDocument, SongPlan, SongPlanRequest } from "../song/analyze.js";
import { planSong, readSongAnalysisDocument, SongInputError, songDuration } from "../song/analyze.js";
import { alignmentCostUsd } from "../song/alignment.js";
import { beatStrip } from "../song/beat-strip.js";
import { SONG_ANALYSIS, songAnalysisRecord } from "../song/components.js";
import type { BarCorrection, CorrectionsChange, HitCorrection, SectionCorrection, SongCorrections, WordFixRequest } from "../song/corrections.js";
import {
  clearWordFixes, CorrectionInputError, CorrectionsConflict, mergeWordFixes, readSongCorrections, wordFixes, writeSongCorrections,
} from "../song/corrections.js";
import { parseOverride } from "../song/sections.js";
import type { StemAssets } from "../song/stems.js";
import { StemInputError, STEM_NAMES } from "../song/stems.js";
import type { SummaryInclude, SummaryWindow } from "../song/summary.js";
import { songSummary, SUMMARY_INCLUDES, summaryIncludes } from "../song/summary.js";
import { reusableSungCheck, sungCheckCostUsd } from "../song/sung.js";
import { toolError } from "./_shared.js";
import type { ToolDef, ToolResult } from "./tool-def.js";
import { parseVideoTimestamp, videoTimestampSchema } from "./video-time-input.js";

type AnalyzeSongOp = "run" | "get" | "set_bars" | "fix_words" | "set_sections" | "fix_hits";

type HitEntry = { t: number; strength: number };

type AnalyzeSongArgs = {
  op: AnalyzeSongOp;
  asset_id: string;
  book_id: string;
  lyrics_asset_id?: string | null;
  display_asset_id?: string | null;
  stems?: StemAssets;
  check_sung?: boolean;
  force?: boolean;
  include?: SummaryInclude[];
  picture?: boolean;
  start?: string | number;
  end?: string | number;
  expected_revision?: number;
  phase?: number | null;
  bpm_hint?: number | null;
  tempo_range?: [number, number] | null;
  word?: number;
  line?: number;
  t0?: number;
  t1?: number;
  shift?: number;
  note?: string;
  clear?: boolean;
  sections?: SectionCorrection[] | null;
  add_hits?: HitEntry[] | null;
  drop_hits?: number[] | null;
};

interface Correction {
  change: CorrectionsChange;
  extra?: Record<string, unknown>;
}

type RunStatus = "cached" | "queued" | "running" | "completed";

interface PaidPart {
  name: string;
  usd: number | null;
}

type Finished =
  | { done: true; result: AnalyzeSongJobResult }
  | { done: false; status: "queued" | "running"; jobId: number };

const RUN_WAIT_MS = 240_000;
const STEM_PRICE_NOTE = "ElevenLabs bills stem separation in credits and publishes no price for it, so its usage row is unpriced.";
const CORRECTIONS_CHANGED = "the corrections changed since this analysis";

class AnalyzeSongInputError extends Error {}

function json(value: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function songId(args: AnalyzeSongArgs): string {
  return args.asset_id.replace(/^@/u, "");
}

function priced(parts: readonly PaidPart[]): Record<string, unknown> {
  const unpriced = parts.filter((part) => part.usd === null).map((part) => part.name);
  const known = Math.round(parts.reduce((sum, part) => sum + (part.usd ?? 0), 0) * 1e6) / 1e6;
  if (unpriced.length === 0) return { usd: known };
  return { usd: null, unpriced, priced_usd: known, ...(unpriced.includes("stem separation") ? { note: STEM_PRICE_NOTE } : {}) };
}

function resultParts(result: AnalyzeSongJobResult): PaidPart[] {
  return [
    ...(result.separated ? [{ name: "stem separation", usd: null }] : []),
    ...(result.alignedSeconds === null ? [] : [{ name: "forced alignment", usd: alignmentCostUsd(result.alignedSeconds) }]),
    ...(result.transcribedSeconds === null ? [] : [{ name: "sung check", usd: sungCheckCostUsd(result.transcribedSeconds) }]),
  ];
}

function costOf(status: RunStatus, result: AnalyzeSongJobResult | null): Record<string, unknown> {
  if (status !== "completed" || !result) return { cost_usd: 0 };
  const { usd, note, ...rest } = priced(resultParts(result));
  return { cost_usd: usd, paid: resultParts(result).map((part) => part.name), ...rest, ...(note ? { cost_note: note } : {}) };
}

async function waitForAnalysis(engine: Engine, bookId: string, jobId: number): Promise<Finished> {
  try {
    return { done: true, result: await waitForBookJob<AnalyzeSongJobResult>(bookId, jobId, RUN_WAIT_MS) };
  } catch (error) {
    const job = engine.jobs.queue.get(jobId);
    if (job && isActiveJob(job)) return { done: false, status: job.state === "queued" ? "queued" : "running", jobId };
    throw new Error(job?.error?.message ?? messageOf(error));
  }
}

async function documentOf(engine: Engine, artifactId: string): Promise<SongAnalysisDocument> {
  const document = await readSongAnalysisDocument(engine, artifactId);
  if (!document) throw new Error("The song analysis was not saved. Run analyze_song again with force.");
  return document;
}

async function analysed(engine: Engine, bookId: string, plan: SongPlan, request: SongPlanRequest, force: boolean, extra: Record<string, unknown> = {}): Promise<ToolResult> {
  const record = songAnalysisRecord(plan.inputs);
  const requested = await requestSidecarAnalysis(engine, SONG_ANALYSIS, {
    ...record,
    force,
    payload: {
      bookId,
      sourceAssetId: plan.song.artifactId,
      stems: request.stems ?? null,
      lyricsAssetId: request.lyricsAssetId ?? null,
      displayAssetId: request.displayAssetId ?? null,
      separate: request.separate,
      checkSung: request.checkSung === true,
    },
  });
  if (requested.status === "cached" || requested.jobId === null) return summaryResult(engine, plan.song.artifactId, "cached", null, extra);
  const finished = await waitForAnalysis(engine, bookId, requested.jobId);
  if (!finished.done) {
    return json({ asset_id: plan.song.artifactId, status: finished.status, job_id: finished.jobId, ...extra, reading: "The analysis is still running: call analyze_song op=get later for the result." });
  }
  return summaryResult(engine, plan.song.artifactId, "completed", finished.result, extra);
}

async function summaryResult(engine: Engine, artifactId: string, status: RunStatus, result: AnalyzeSongJobResult | null, extra: Record<string, unknown>): Promise<ToolResult> {
  const document = await documentOf(engine, artifactId);
  const corrections = await readSongCorrections(engine, artifactId);
  return json({ status, ...songSummary(document, corrections), ...costOf(status, result), ...extra });
}

async function runAnalysis(engine: Engine, args: AnalyzeSongArgs): Promise<ToolResult> {
  const previous = await readSongAnalysisDocument(engine, songId(args));
  const request: SongPlanRequest = {
    songArtifactId: songId(args),
    stems: args.stems ?? null,
    lyricsAssetId: args.lyrics_asset_id === undefined ? previous?.lyricsAssetId ?? null : args.lyrics_asset_id,
    displayAssetId: args.display_asset_id === undefined ? previous?.displayAssetId ?? null : args.display_asset_id,
    separate: true,
    checkSung: args.check_sung ?? hasSungCheck(previous),
  };
  return analysed(engine, args.book_id, await planSong(engine, request), request, args.force === true);
}

function hasSungCheck(document: SongAnalysisDocument | null): boolean {
  return Boolean(document?.sungCheck);
}

function sameStems(document: SongAnalysisDocument, plan: SongPlan): boolean {
  const current = plan.inputs.stems.kind === "stems" ? plan.inputs.stems.stems : null;
  const before = document.inputs.stems;
  if (!current || !before) return !current && !before;
  const names = new Set([...Object.keys(current), ...Object.keys(before)]);
  return [...names].every((name) => current[name]?.sourceHash === before[name]?.sourceHash && current[name]?.artifactId === before[name]?.artifactId);
}

function staleReasons(document: SongAnalysisDocument, plan: SongPlan): string[] {
  const reasons: string[] = [];
  if (document.audio.sourceHash !== plan.song.songHash) reasons.push("the song's audio changed");
  if (!sameStems(document, plan)) reasons.push("the song's stems changed");
  if (document.inputs.lyrics?.sourceHash !== plan.inputs.lyrics?.sourceHash) reasons.push("the lyrics sheet changed");
  if (document.inputs.display?.sourceHash !== plan.inputs.display?.sourceHash) reasons.push("the display sheet changed");
  if (document.inputs.correctionsHash !== plan.inputs.correctionsHash) reasons.push(CORRECTIONS_CHANGED);
  return reasons;
}

function plannedParts(plan: SongPlan, document: SongAnalysisDocument | null, seconds: number): PaidPart[] {
  const alignment = plan.alignment;
  const aligns = alignment !== null && (plan.separate || !alignment.cached);
  const checks = alignment !== null && plan.checkSung && (plan.separate || !reusableSungCheck(document?.sungCheck, alignment));
  return [
    ...(plan.separate ? [{ name: "stem separation", usd: null }] : []),
    ...(aligns ? [{ name: "forced alignment", usd: alignmentCostUsd(seconds) }] : []),
    ...(checks ? [{ name: "sung check", usd: sungCheckCostUsd(seconds) }] : []),
  ];
}

async function nextRun(plan: SongPlan, document: SongAnalysisDocument | null, cached: boolean): Promise<Record<string, unknown>> {
  const mode = plan.stems || plan.separate ? "stems" : "mix";
  if (cached) return { cached, paid: [], estimate_usd: 0, mode };
  const parts = plannedParts(plan, document, document?.audio.duration ?? await songDuration(plan.song));
  const { usd, ...rest } = priced(parts);
  return { cached, paid: parts.map((part) => part.name), estimate_usd: usd, ...rest, mode };
}

async function analysisState(engine: Engine, artifactId: string, document: SongAnalysisDocument | null): Promise<Record<string, unknown>> {
  let plan: SongPlan;
  try {
    plan = await planSong(engine, {
      songArtifactId: artifactId,
      lyricsAssetId: document?.lyricsAssetId ?? null,
      displayAssetId: document?.displayAssetId ?? null,
      separate: true,
      checkSung: hasSungCheck(document),
    });
  } catch (error) {
    if (!document) throw error;
    return { missing: false, stale: [messageOf(error)], job: null, next_run: null };
  }
  const key = songAnalysisRecord(plan.inputs).key;
  const job = latestComponentJob(engine, SONG_ANALYSIS, key);
  const active = job && isActiveJob(job) ? { status: job.state === "queued" ? "queued" : "running", job_id: job.id } : null;
  return {
    missing: document === null,
    stale: document ? staleReasons(document, plan) : [],
    job: active,
    next_run: await nextRun(plan, document, document?.key === key),
  };
}

function timeWindow(args: AnalyzeSongArgs, duration: number): SummaryWindow {
  const start = parseVideoTimestamp(args.start, "start") ?? 0;
  const end = Math.min(parseVideoTimestamp(args.end, "end") ?? duration, duration);
  if (start < 0 || start >= duration) throw new AnalyzeSongInputError(`start must be between 0 and the song's ${duration} s; got ${start}`);
  if (end <= start) throw new AnalyzeSongInputError(`end (${end} s) must be after start (${start} s)`);
  return { start, end };
}

async function getAnalysis(engine: Engine, args: AnalyzeSongArgs): Promise<ToolResult> {
  const artifactId = songId(args);
  const document = await readSongAnalysisDocument(engine, artifactId);
  const state = await analysisState(engine, artifactId, document);
  const corrections = await readSongCorrections(engine, artifactId);
  if (!document) return json({ asset_id: artifactId, revision: corrections.revision, ...state });
  const window = timeWindow(args, document.audio.duration);
  const result = json({ ...songSummary(document, corrections), ...state, ...summaryIncludes(document, args.include ?? [], window) });
  if (!args.picture) return result;
  return { ...result, images: [{ data: (await beatStrip(document, window)).toString("base64"), mimeType: "image/png" }] };
}

function barCorrection(args: AnalyzeSongArgs, current: BarCorrection | null | undefined): BarCorrection | null {
  if (args.phase === undefined) throw new AnalyzeSongInputError("set_bars needs phase: the beat (0 to 3) that starts bar 0, or null to follow the kick vote again");
  const range = args.tempo_range === undefined ? current?.tempoRange ?? null : args.tempo_range;
  if (range && range[0] >= range[1]) throw new AnalyzeSongInputError(`tempo_range must run from low to high BPM; got ${range[0]} to ${range[1]}`);
  const bpmHint = args.bpm_hint === undefined ? current?.bpmHint ?? null : args.bpm_hint;
  if (args.phase === null && bpmHint === null && range === null) return null;
  return { phase: args.phase, bpmHint, tempoRange: range };
}

function rederiveRequest(artifactId: string, document: SongAnalysisDocument): SongPlanRequest {
  return {
    songArtifactId: artifactId,
    lyricsAssetId: document.lyricsAssetId,
    displayAssetId: document.displayAssetId,
    separate: false,
    checkSung: hasSungCheck(document),
  };
}

function ensureFree(op: string, plan: SongPlan, document: SongAnalysisDocument): void {
  const paid = plannedParts(plan, document, document.audio.duration).map((part) => part.name);
  const losesWords = document.words !== null && plan.alignment?.cached !== true;
  if (paid.length === 0 && !losesWords) return;
  const reasons = staleReasons(document, plan).filter((reason) => reason !== CORRECTIONS_CHANGED);
  const cause = reasons.length > 0 ? reasons.join(", ") : paid.length > 0 ? `the next run would pay for ${paid.join(" and ")}` : "the lyric sheet's alignment is not cached";
  throw new AnalyzeSongInputError(`${op} is free and only re-derives the analysis from what is cached, but ${cause}: call analyze_song op=run first, then ${op} again`);
}

async function corrected(engine: Engine, args: AnalyzeSongArgs, correction: (document: SongAnalysisDocument, current: SongCorrections) => Correction): Promise<ToolResult> {
  const artifactId = songId(args);
  if (args.expected_revision === undefined) throw new AnalyzeSongInputError(`${args.op} needs expected_revision: the revision op get or op run returned`);
  const document = await readSongAnalysisDocument(engine, artifactId);
  if (!document) throw new AnalyzeSongInputError(`Song ${artifactId} has no analysis yet: call analyze_song op=run first`);
  const request = rederiveRequest(artifactId, document);
  ensureFree(args.op, await planSong(engine, request), document);
  const { change, extra } = correction(document, await readSongCorrections(engine, artifactId));
  await writeSongCorrections(engine, artifactId, args.expected_revision, change);
  return analysed(engine, args.book_id, await planSong(engine, request), request, false, extra ?? {});
}

function setBars(engine: Engine, args: AnalyzeSongArgs): Promise<ToolResult> {
  return corrected(engine, args, (_document, current) => ({ change: { bars: barCorrection(args, current.bars) } }));
}

function wordRequest(args: AnalyzeSongArgs): WordFixRequest {
  return { word: args.word, line: args.line, t0: args.t0, t1: args.t1, shift: args.shift, note: args.note ?? null };
}

function fixWords(engine: Engine, args: AnalyzeSongArgs): Promise<ToolResult> {
  return corrected(engine, args, (document, current) => {
    const words = document.words;
    if (!words) throw new AnalyzeSongInputError("fix_words needs timed words: run analyze_song with lyrics_asset_id first");
    const lines = words.lines.map((line) => line.text);
    const fixes = current.words ?? [];
    if (args.clear) return { change: { words: clearWordFixes(fixes, words.words, lines, wordRequest(args)) } };
    const added = wordFixes(words.words, lines, wordRequest(args), document.audio.duration);
    return {
      change: { words: mergeWordFixes(fixes, added) },
      extra: { fixed: added.map((fix) => ({ line: fix.line, word: fix.word, t0: fix.t0, t1: fix.t1 })) },
    };
  });
}

function checkedSections(args: AnalyzeSongArgs, document: SongAnalysisDocument): SectionCorrection[] | null {
  if (args.sections === undefined) throw new AnalyzeSongInputError("set_sections needs sections: every section as {name, and one of t0, bar or line}, or null to name them from the lyric sheet's tags again");
  if (args.sections === null) return null;
  if (args.sections.length === 0) throw new AnalyzeSongInputError("set_sections needs at least one section, or null to name them from the lyric sheet's tags again");
  args.sections.forEach((section, k) => {
    const starts = [section.t0, section.bar, section.line].filter((value) => value !== undefined).length;
    if (starts !== 1) throw new AnalyzeSongInputError(`section ${k} ("${section.name}") needs exactly one of t0 (seconds), bar or line to say where it starts`);
  });
  try {
    parseOverride(args.sections, { beats: document.beats.beats, downbeats: document.beats.downbeats, words: document.words?.words ?? [] });
  } catch (error) {
    throw new AnalyzeSongInputError(messageOf(error));
  }
  return args.sections.map((section) => ({ ...section }));
}

function setSections(engine: Engine, args: AnalyzeSongArgs): Promise<ToolResult> {
  return corrected(engine, args, (document) => ({ change: { sections: checkedSections(args, document) } }));
}

function checkedHits(args: AnalyzeSongArgs, current: HitCorrection | null | undefined, duration: number): HitCorrection | null {
  if (args.add_hits === undefined && args.drop_hits === undefined) throw new AnalyzeSongInputError("fix_hits needs add_hits or drop_hits (null clears either list)");
  const add = args.add_hits === undefined ? current?.add ?? [] : (args.add_hits ?? []).map((hit): [number, number] => [hit.t, hit.strength]);
  const drop = args.drop_hits === undefined ? current?.drop ?? [] : args.drop_hits ?? [];
  const outside = [...add.map(([t]) => t), ...drop].filter((t) => t > duration);
  if (outside.length > 0) throw new AnalyzeSongInputError(`hit times must be inside the song's ${duration} s; got ${outside.join(", ")}`);
  return add.length === 0 && drop.length === 0 ? null : { add, drop };
}

function fixHits(engine: Engine, args: AnalyzeSongArgs): Promise<ToolResult> {
  return corrected(engine, args, (document, current) => ({ change: { hits: checkedHits(args, current.hits, document.audio.duration) } }));
}

function isInputError(error: unknown): boolean {
  return error instanceof AnalyzeSongInputError || error instanceof CorrectionsConflict || error instanceof CorrectionInputError || error instanceof StemInputError || error instanceof SongInputError;
}

async function analyzeSong(engine: Engine, args: AnalyzeSongArgs): Promise<ToolResult> {
  if (args.op === "get") return getAnalysis(engine, args);
  if (args.op === "set_bars") return setBars(engine, args);
  if (args.op === "fix_words") return fixWords(engine, args);
  if (args.op === "set_sections") return setSections(engine, args);
  if (args.op === "fix_hits") return fixHits(engine, args);
  return runAnalysis(engine, args);
}

const stemsSchema = z.object(Object.fromEntries(STEM_NAMES.map((name) => [name, z.string().optional().describe(`Audio asset id of the ${name} stem`)])) as Record<(typeof STEM_NAMES)[number], z.ZodOptional<z.ZodString>>);

export function analyzeSongDef(engine: Engine): ToolDef {
  return {
    name: "analyze_song",
    description: `Analyse a song for a lyric video and keep the result on the song asset: a variable-tempo beat map with bar lines (bar k starts at downbeats[k]), sections, drum hits (kick, snare, hat, impacts, risers, fills) and stem envelopes, and with a lyric sheet every sung word's time, the on-screen lyric lines and an ear-check list, in the shapes lyric_video reads. op=run analyses the song (audio asset); it separates stems with ElevenLabs (drums, bass, vocals, other, piano, guitar, each saved as its own audio asset) unless stems gives stem asset ids or the song already has stems. Without stems or ELEVENLABS_API_KEY it analyses the mix: mode mix, low_confidence and no kick, snare or hat lists. lyrics_asset_id names the lyric sheet as sung (a script asset: one line per sung line, section tags in [brackets], numbers and symbols spelled as sung, Latin script): run aligns its words to the vocal stem, or the mix without stems, with ElevenLabs forced alignment, names the sections from its tags, and ranks in ear_check the lines to check by ear (untimed or interpolated words, words out of order, gaps over 1 s inside a line, words over 1.2 s). display_asset_id names the display sheet, the lyrics as they appear on screen, line for line with the lyric sheet ("TEXT|n" shows n sung words as one token); without one the lyric sheet's lines are shown. A lyric sheet with digits or symbols, or a display line that does not consume its lyric line's words, is refused before anything is paid. check_sung=true also transcribes the vocal with ElevenLabs Scribe and lists in sung_check the lines where the take sings other words than the sheet. The sheets and check_sung default to those of the last run; null drops a sheet. Results are cached by the song, its stems, sheets and corrections: run returns status cached when nothing changed, force analyses again (stems, the alignment and the sung check already paid for are reused). A run waits up to ${RUN_WAIT_MS / 1000} s and otherwise returns status running: follow it with op=get. op=get returns the same summary, missing, stale (what changed since), the running job and what the next run would cost; include adds raw lists (beats, downbeats, tempo, hits, envelopes, words, display) for start to end, and picture=true returns a beat strip (sections, bar numbers, beats, envelopes, hits, words). op=set_bars fixes the bars: phase is the beat (0 to 3) that starts bar 0 (null follows the kick vote again), with an optional bpm_hint or tempo_range; it re-derives bars, sections and hits. op=fix_words times sung words by hand: word (its index i) with t0 and t1, t0 alone (keeping its length), t1 alone, or shift; or line with shift, or with t0 where its first word should start. Fixed words become src manual with conf 1, leave the ear check, and move the display, the sections from tags and the gaps with them; clear=true removes the fixes of a word or line. A fix is keyed by its line's words, which of the lines with those words it is, and the word's place in it, so it survives run, force and a new alignment and follows its line when lines are added; when the sheet no longer has that word the fix is kept, never applied to another word, and listed in corrections.orphaned_fixes. op=set_sections replaces every section with sections [{name, and one of t0 (seconds, snapped to the nearest bar line), bar (bar k starts at downbeats[k]) or line (its first sung word, snapped like a tag)}], adding intro from 0 when the first starts later; null names the sections from the sheet's tags again. op=fix_hits adds impacts the detector missed (add_hits, each {t, strength 0 to 1}) or drops detected ones (drop_hits, times matched within 0.3 s); null clears a list. Lines count from 0 everywhere: in words, ear_check, sung_check, display and the line arguments. set_bars, fix_words, set_sections and fix_hits need expected_revision (the revision every result returns), keep the correction on the song, re-derive the analysis from the cached stems and alignment, and refuse when that would pay (the song, its stems or its lyric sheet changed: run first); corrections in the summary lists what is set. Paid parts of run: stem separation (${STEM_PRICE_NOTE}), forced alignment and the sung check (0.20 USD an hour of song each); cost_usd sums what this run paid. get, set_bars, fix_words, set_sections and fix_hits are free.`,
    schema: {
      op: z.enum(["run", "get", "set_bars", "fix_words", "set_sections", "fix_hits"]).describe("run analyses (paid for stem separation, forced alignment and the sung check when they are not cached), get reads the analysis, set_bars corrects the bar phase or tempo, fix_words a word's or a line's timing, set_sections the sections, fix_hits the impacts"),
      asset_id: z.string().describe("Song audio asset id"),
      book_id: z.string().describe("Book id"),
      lyrics_asset_id: z.string().nullable().optional().describe("run: script asset holding the lyric sheet as sung, with [Verse] or [Chorus] tags (default: the sheet of the last run; null analyses without one)"),
      display_asset_id: z.string().nullable().optional().describe("run: script asset holding the display sheet, the lyrics as they appear on screen (default: the sheet of the last run; null analyses without one)"),
      stems: stemsSchema.optional().describe("run: stem audio asset ids to use instead of separating the song"),
      check_sung: z.boolean().optional().describe("run: also transcribe the vocal and list the lines sung with other words than the lyric sheet (paid; default: as the last run)"),
      force: z.boolean().optional().default(false).describe("run: analyse again even when nothing changed"),
      include: z.array(z.enum(SUMMARY_INCLUDES)).optional().describe("get: raw lists to add for start to end"),
      picture: z.boolean().optional().default(false).describe("get: also return a beat strip picture for start to end"),
      start: videoTimestampSchema.optional().describe("get: start of the part to include or draw (default 0)"),
      end: videoTimestampSchema.optional().describe("get: end of the part to include or draw (default the end)"),
      expected_revision: z.number().int().min(0).optional().describe("set_bars, fix_words, set_sections, fix_hits: the corrections revision op get or op run returned"),
      phase: z.number().int().min(0).max(3).nullable().optional().describe("set_bars: the beat (0 to 3) that starts bar 0, or null to follow the kick vote"),
      bpm_hint: z.number().min(40).max(300).nullable().optional().describe("set_bars: the song's tempo in BPM, when the beat map found a half, double or 2/3 tempo (null clears it)"),
      tempo_range: z.tuple([z.number().min(40).max(300), z.number().min(40).max(300)]).nullable().optional().describe("set_bars: lowest and highest BPM the beat map may use (null clears it)"),
      word: z.number().int().min(0).optional().describe("fix_words: the word to fix, by its index i in the words list (from 0)"),
      line: z.number().int().min(0).optional().describe("fix_words: the lyric line to move, counted from 0 as in words and ear_check"),
      t0: z.number().min(0).optional().describe("fix_words: the word's new start in song seconds, or for a line where its first word should start"),
      t1: z.number().min(0).optional().describe("fix_words: the word's new end in song seconds"),
      shift: z.number().optional().describe("fix_words: seconds to move the word or every timed word of the line (+ later, - earlier)"),
      note: z.string().optional().describe("fix_words: why, kept with the fix"),
      clear: z.boolean().optional().describe("fix_words: remove the fixes of word or line so they follow the alignment again"),
      sections: z.array(z.object({
        name: z.string().min(1).describe("Section name, such as verse1 or chorus2"),
        t0: z.number().min(0).optional().describe("Start in song seconds, snapped to the nearest bar line"),
        bar: z.number().int().min(0).optional().describe("Start at this bar (from 0)"),
        line: z.number().int().min(0).optional().describe("Start at this lyric line's first sung word (from 0)"),
      })).nullable().optional().describe("set_sections: every section, each with a name and one of t0, bar or line; null names them from the lyric sheet's tags again"),
      add_hits: z.array(z.object({
        t: z.number().min(0).describe("Time in song seconds"),
        strength: z.number().min(0).max(1).describe("Strength from 0 to 1"),
      })).nullable().optional().describe("fix_hits: impacts the detector missed (replaces the list added before; null clears it)"),
      drop_hits: z.array(z.number().min(0)).nullable().optional().describe("fix_hits: times of detected impacts to drop, matched within 0.3 s (replaces the list dropped before; null clears it)"),
    },
    handler: async (args) => {
      try {
        return await analyzeSong(engine, args as AnalyzeSongArgs);
      } catch (error) {
        return toolError(`${isInputError(error) ? "" : "Song analysis failed: "}${messageOf(error)}`);
      }
    },
  };
}
