import type { TempoPoint } from "../song/beat-map.js";
import type { DisplayLine } from "../song/display.js";
import { median, roundTo } from "../song/dsp.js";
import type { Fill, HitPoint, HitsEnvelopes, Riser } from "../song/hits.js";
import type { BoardAnalysis, BoardDocument, BoardLine, BoardShot, BoardWord, VideoSegment } from "./model.js";
import { SHOT_ID_PATTERN, timedWords } from "./model.js";
import type { GateLine } from "./probes.js";

const DATA_SCRIPTS = ["project", "beats", "lyrics", "hits", "spectrum", "clips", "plates", "tracks", "fx", "shots", "edl"] as const;
const LAYER_SCRIPTS = ["common.js", "scenes.js", "ch/_index.js"] as const;
const FRAME_EPSILON = 1e-9;
const EXTRA_FRAMES = 2;
const DEFAULT_BPM = 120;
const PROJECT_NAME = "lyric-video";
const SHOWN_UNCOVERED = 10;
const SKIPPED_CHARACTERS = /[\s\p{Cc}\p{Cf}]/u;

type DataScript = (typeof DATA_SCRIPTS)[number];

export type Crop = NonNullable<VideoSegment["crop"]>;

export interface EngineSection {
  name: string;
  t0: number;
  t1: number;
  energy?: number;
}

export interface EngineWord extends BoardWord {
  conf?: number;
}

export interface AnalysisHits {
  fps?: number;
  duration?: number;
  kick: readonly number[];
  kick_s?: readonly number[];
  snare: readonly number[];
  snare_s?: readonly number[];
  hat: readonly number[];
  hits: readonly HitPoint[];
  hits_all?: readonly HitPoint[];
  risers: readonly Riser[];
  fills: readonly Fill[];
  vocal_entries: readonly number[];
  env24: { readonly [K in keyof HitsEnvelopes]: readonly number[] };
}

export interface EngineAnalysis extends BoardAnalysis {
  beats: {
    duration: number;
    beats: readonly number[];
    downbeats: readonly number[];
    sections: readonly EngineSection[];
    tempo?: readonly TempoPoint[];
    downbeat_phase?: number;
    rms24?: readonly number[];
  };
  words: {
    words: readonly EngineWord[];
    lines: readonly BoardLine[];
  };
  hits?: AnalysisHits | null;
  display?: readonly DisplayLine[] | null;
}

export interface EngineSource {
  kind: "video" | "image";
  path: string;
}

export interface CoverFace {
  file: string;
  weight: string;
}

export interface FontCover {
  family: string;
  faces: readonly CoverFace[];
  codePoints: ReadonlySet<number>;
}

export interface EngineFonts {
  lyricFamily: string;
  lyricCodePoints: ReadonlySet<number> | null;
  covers: readonly FontCover[];
}

export interface EngineExportOptions {
  title?: string;
  fonts?: EngineFonts;
}

export interface ClipJob {
  name: string;
  shot: string;
  artifactId: string;
  file: string;
  inSeconds: number;
  firstFrame: number;
  frames: number;
  needed: number;
  crop: Crop | null;
  fps: number;
  width: number;
  height: number;
  dir: string;
}

export interface PlateJob {
  name: string;
  artifactId: string;
  file: string;
  path: string;
}

export interface FontJob {
  file: string;
  path: string;
}

export interface MediaPlan {
  clips: ClipJob[];
  plates: PlateJob[];
  fonts: FontJob[];
}

export interface UnresolvedSource {
  shot: string;
  artifactId: string;
  problem: string;
}

export interface EngineExport {
  scripts: Record<string, string>;
  media: MediaPlan;
  unresolved: UnresolvedSource[];
  warnings: string[];
}

interface LyrToken {
  txt: string;
  t0: number;
  t1: number;
  st: string;
  n: number;
}

interface LyrLine {
  line: number | null;
  kind: string;
  text: string;
  t0: number;
  t1: number;
  tokens: LyrToken[];
}

interface EdlSegment {
  t0: number;
  clip: string;
  in: number;
}

type EdlEntry = { segs: EdlSegment[] } | { plate: string };

interface ClipEntry {
  n: number;
  fps: number;
  dir: string;
}

interface PlateEntry {
  file: string;
  boxes: Record<string, number[]>;
  depth: false;
}

interface FontFileEntry {
  family: string;
  file: string;
  weight: string;
  style: "normal";
  project: true;
}

interface SegmentSpan {
  segment: VideoSegment;
  name: string;
  first: number;
  next: number;
}

interface MediaState {
  board: BoardDocument;
  sources: ReadonlyMap<string, EngineSource>;
  edl: Record<string, EdlEntry>;
  clips: Record<string, ClipEntry>;
  plates: Record<string, PlateEntry>;
  plateNames: Map<string, string>;
  media: MediaPlan;
  unresolved: UnresolvedSource[];
  warnings: string[];
}

interface FontChoice {
  lyric: string | null;
  files: FontFileEntry[];
  jobs: FontJob[];
  warnings: string[];
}

interface EngineHits {
  fps: number;
  duration: number;
  kick: number[];
  kick_s: number[];
  snare: number[];
  snare_s: number[];
  hat: number[];
  impact: Array<{ t: number; s: number }>;
  impact_all: Array<{ t: number; s: number }>;
  riser: Array<[number, number]>;
  ride: Array<[number, number]>;
  fill: Array<[number, number]>;
  vox_on: number[];
  env: Record<string, number[]>;
}

function windowScript(name: string, value: unknown): string {
  return `window.${name} = ${JSON.stringify(value)};\n`;
}

function startFrame(t: number, fps: number): number {
  return Math.ceil(t * fps - FRAME_EPSILON);
}

function round4(value: number): number {
  return roundTo(value, 4);
}

function checkShotIds(shots: readonly BoardShot[]): void {
  const seen = new Set<string>();
  for (const shot of shots) {
    if (!SHOT_ID_PATTERN.test(shot.id)) throw new Error(`shot id ${JSON.stringify(shot.id)} cannot name engine media: use letters, digits, - and _`);
    if (seen.has(shot.id)) throw new Error(`shot id ${shot.id} is used twice`);
    seen.add(shot.id);
  }
}

function beatsPerMinute(analysis: EngineAnalysis): number {
  const tempo = (analysis.beats.tempo ?? []).filter((point) => point.bpm > 0);
  if (tempo.length > 0) return roundTo(median(tempo.map((point) => point.bpm)), 2);
  const beats = analysis.beats.beats;
  if (beats.length < 2) return DEFAULT_BPM;
  return roundTo(60 / median(beats.slice(1).map((t, i) => t - beats[i]!)), 2);
}

function beatsScript(analysis: EngineAnalysis): string {
  const { beats } = analysis;
  const tempo = (beats.tempo ?? []).filter((point) => point.bpm > 0);
  const bpm = beatsPerMinute(analysis);
  const lines = [...analysis.words.lines].sort((a, b) => a.line - b.line);
  return windowScript("BEATS", {
    beats: beats.beats.map(round4),
    downbeats: beats.downbeats.map(round4),
    duration: round4(beats.duration),
    ...(beats.downbeat_phase === undefined ? {} : { downbeat_phase: beats.downbeat_phase }),
    sections: beats.sections.map((section) => ({ ...section })),
    sections_t: beats.sections.map((section) => round4(section.t0)),
    ...(tempo.length > 0 ? { tempo } : {}),
    tempo_start: tempo.length > 0 ? roundTo(tempo[0]!.bpm, 2) : bpm,
    tempo_end: tempo.length > 0 ? roundTo(tempo[tempo.length - 1]!.bpm, 2) : bpm,
    bpm,
    rms24: beats.rms24 ?? analysis.hits?.env24.mix ?? [],
    lines: lines.map((line) => line.text),
    words: analysis.words.words.map((word) => ({ w: word.w, line: word.line, t0: word.t0, t1: word.t1, s: word.conf ?? null })),
  });
}

function lyricsFromWords(analysis: EngineAnalysis): LyrLine[] {
  const texts = new Map(analysis.words.lines.map((line) => [line.line, line.text]));
  const byLine = new Map<number, LyrToken[]>();
  for (const word of timedWords(analysis)) {
    const tokens = byLine.get(word.line) ?? [];
    tokens.push({ txt: word.w, t0: word.t0, t1: word.t1, st: "", n: 1 });
    byLine.set(word.line, tokens);
  }
  return [...byLine.entries()]
    .map(([line, tokens]) => {
      const sorted = [...tokens].sort((a, b) => a.t0 - b.t0);
      return {
        line,
        kind: "lyric",
        text: texts.get(line) || sorted.map((token) => token.txt).join(" "),
        t0: Math.min(...sorted.map((token) => token.t0)),
        t1: Math.max(...sorted.map((token) => token.t1)),
        tokens: sorted,
      };
    })
    .sort((a, b) => a.t0 - b.t0);
}

function lyricLines(analysis: EngineAnalysis): LyrLine[] {
  if (analysis.display) return analysis.display.map((line) => ({ ...line, tokens: line.tokens.map((token) => ({ ...token })) }));
  return lyricsFromWords(analysis);
}

export function gateLines(analysis: EngineAnalysis): GateLine[] {
  return lyricLines(analysis).map((line) => ({
    line: line.line,
    kind: line.kind,
    tokens: line.tokens.map((token) => ({ txt: token.txt, t0: token.t0, t1: token.t1 })),
  }));
}

function engineHits(hits: AnalysisHits, duration: number): EngineHits {
  const impact = hits.hits.map((hit) => ({ t: hit.t, s: hit.score }));
  return {
    fps: hits.fps ?? 24,
    duration: roundTo(hits.duration ?? duration, 3),
    kick: [...hits.kick],
    kick_s: hits.kick_s ? [...hits.kick_s] : hits.kick.map(() => 1),
    snare: [...hits.snare],
    snare_s: hits.snare_s ? [...hits.snare_s] : hits.snare.map(() => 1),
    hat: [...hits.hat],
    impact,
    impact_all: hits.hits_all ? hits.hits_all.map((hit) => ({ t: hit.t, s: hit.score })) : impact,
    riser: hits.risers.map((riser) => [riser.t0, riser.t1]),
    ride: hits.risers.map((riser) => [riser.t0, riser.land]),
    fill: hits.fills.map((fill) => [fill.t0, fill.t1]),
    vox_on: [...hits.vocal_entries],
    env: Object.fromEntries(Object.entries(hits.env24).map(([key, values]) => [key, [...values]])),
  };
}

function hitsScript(analysis: EngineAnalysis): string {
  return analysis.hits ? windowScript("HITS", engineHits(analysis.hits, analysis.beats.duration)) : "";
}

function engineShot(shot: BoardShot): Omit<BoardShot, "source"> {
  const { source: _source, ...fields } = shot;
  return fields;
}

function segmentSpans(shot: BoardShot, segments: readonly VideoSegment[], fps: number): SegmentSpan[] {
  const sorted = [...segments].sort((a, b) => a.at - b.at);
  const end = startFrame(shot.t1, fps);
  return sorted.map((segment, index) => ({
    segment,
    name: `${shot.id}-${index + 1}`,
    first: startFrame(segment.at, fps),
    next: index + 1 < sorted.length ? startFrame(sorted[index + 1]!.at, fps) : end,
  }));
}

function withArticle(kind: EngineSource["kind"]): string {
  return kind === "image" ? "an image" : "a video";
}

function resolve(state: MediaState, shot: BoardShot, artifactId: string, kind: EngineSource["kind"]): EngineSource | null {
  const source = state.sources.get(artifactId);
  if (source && source.kind === kind) return source;
  const problem = source ? `${artifactId} is ${withArticle(source.kind)}, not ${withArticle(kind)}` : `${artifactId} has no ${kind} file to stage`;
  state.unresolved.push({ shot: shot.id, artifactId, problem });
  return null;
}

function addClip(state: MediaState, shot: BoardShot, span: SegmentSpan): void {
  const { board } = state;
  const dir = `clips/${span.name}`;
  const frames = span.next - span.first + EXTRA_FRAMES;
  const source = resolve(state, shot, span.segment.artifactId, "video");
  if (!source) return;
  state.clips[span.name] = { n: frames, fps: board.fps, dir };
  state.media.clips.push({
    name: span.name,
    shot: shot.id,
    artifactId: span.segment.artifactId,
    file: source.path,
    inSeconds: span.segment.inSeconds,
    firstFrame: span.first,
    frames,
    needed: span.next - span.first,
    crop: span.segment.crop ?? null,
    fps: board.fps,
    width: board.size.width,
    height: board.size.height,
    dir,
  });
}

function addVideoShot(state: MediaState, shot: BoardShot, segments: readonly VideoSegment[]): void {
  const spans = segmentSpans(shot, segments, state.board.fps);
  const playing = spans.filter((span) => span.next > span.first);
  for (const span of spans.filter((candidate) => candidate.next <= candidate.first)) {
    state.warnings.push(`${span.name}: the segment at ${span.segment.at.toFixed(3)} s has no frame at ${state.board.fps} fps and is left out`);
  }
  if (playing.length === 0) return;
  state.edl[shot.id] = { segs: playing.map((span) => ({ t0: span.first / state.board.fps, clip: span.name, in: 0 })) };
  for (const span of playing) addClip(state, shot, span);
}

function plateName(state: MediaState, artifactId: string): string {
  const known = state.plateNames.get(artifactId);
  if (known) return known;
  const name = `img-${state.plateNames.size + 1}`;
  state.plateNames.set(artifactId, name);
  return name;
}

function addImageShot(state: MediaState, shot: BoardShot, artifactId: string): void {
  const fresh = !state.plateNames.has(artifactId);
  const name = plateName(state, artifactId);
  const path = `plates/${name}.jpg`;
  state.edl[shot.id] = { plate: name };
  state.plates[name] = { file: path, boxes: {}, depth: false };
  const source = resolve(state, shot, artifactId, "image");
  if (source && fresh) state.media.plates.push({ name, artifactId, file: source.path, path });
}

function addShotMedia(state: MediaState, shot: BoardShot): void {
  const source = shot.source;
  if (source?.kind === "video") addVideoShot(state, shot, source.segments);
  if (source?.kind === "image") addImageShot(state, shot, source.artifactId);
}

function mediaState(board: BoardDocument, sources: ReadonlyMap<string, EngineSource>): MediaState {
  const state: MediaState = {
    board,
    sources,
    edl: {},
    clips: {},
    plates: {},
    plateNames: new Map(),
    media: { clips: [], plates: [], fonts: [] },
    unresolved: [],
    warnings: [],
  };
  for (const shot of board.shots) addShotMedia(state, shot);
  return state;
}

function quoteFamily(family: string): string {
  return /^["']/.test(family) ? family : `"${family}"`;
}

function lyricCodePoints(lines: readonly LyrLine[]): number[] {
  const text = lines.flatMap((line) => [line.text, ...line.tokens.map((token) => token.txt)]).join("");
  const points = new Set<number>();
  for (const char of text) {
    if (!SKIPPED_CHARACTERS.test(char)) points.add(char.codePointAt(0)!);
  }
  return [...points].sort((a, b) => a - b);
}

function describeCodePoint(point: number): string {
  return `${String.fromCodePoint(point)} (U+${point.toString(16).toUpperCase().padStart(4, "0")})`;
}

function chooseFonts(lines: readonly LyrLine[], fonts: EngineFonts | undefined): FontChoice {
  const none: FontChoice = { lyric: null, files: [], jobs: [], warnings: [] };
  if (!fonts?.lyricCodePoints) return none;
  const covered = fonts.lyricCodePoints;
  let missing = lyricCodePoints(lines).filter((point) => !covered.has(point));
  if (missing.length === 0) return none;
  const chosen: FontCover[] = [];
  for (const cover of fonts.covers) {
    if (!missing.some((point) => cover.codePoints.has(point))) continue;
    chosen.push(cover);
    missing = missing.filter((point) => !cover.codePoints.has(point));
  }
  const warnings = missing.length === 0 ? [] : [
    `no bundled face draws ${missing.slice(0, SHOWN_UNCOVERED).map(describeCodePoint).join(", ")}${missing.length > SHOWN_UNCOVERED ? ` and ${missing.length - SHOWN_UNCOVERED} more` : ""} in the lyrics: the browser falls back to a system font for them`,
  ];
  const faces = chosen.flatMap((cover) => cover.faces.map((face) => ({ family: cover.family, face })));
  return {
    lyric: chosen.length === 0 ? null : [fonts.lyricFamily, ...chosen.map((cover) => cover.family)].map(quoteFamily).join(", "),
    files: faces.map(({ family, face }) => ({ family, file: `fonts/${face.file}`, weight: face.weight, style: "normal", project: true })),
    jobs: faces.map(({ face }) => ({ file: face.file, path: `fonts/${face.file}` })),
    warnings,
  };
}

function projectScript(board: BoardDocument, title: string, fonts: FontChoice): string {
  const look = fonts.lyric === null ? { mode: "native", ...board.look } : { mode: "native", ...board.look, fonts: { ...board.look.fonts, lyric: fonts.lyric } };
  return windowScript("PROJECT", {
    name: PROJECT_NAME,
    title,
    fps: board.fps,
    size: [board.size.width, board.size.height],
    look,
    font_files: fonts.files,
  });
}

function dataScripts(board: BoardDocument, analysis: EngineAnalysis, state: MediaState, lines: LyrLine[], title: string, fonts: FontChoice): Record<DataScript, string> {
  return {
    project: projectScript(board, title, fonts),
    beats: beatsScript(analysis),
    lyrics: windowScript("LYR", lines),
    hits: hitsScript(analysis),
    spectrum: "",
    clips: windowScript("CLIPS", state.clips),
    plates: windowScript("PLATES", state.plates),
    tracks: "",
    fx: "",
    shots: `${windowScript("SHOTS", { duration: round4(analysis.beats.duration), shots: board.shots.map(engineShot) })}window.SHOTLIST = window.SHOTS;\n`,
    edl: windowScript("EDL", state.edl),
  };
}

export function exportEngineProject(
  board: BoardDocument,
  analysis: EngineAnalysis,
  sources: ReadonlyMap<string, EngineSource>,
  options: EngineExportOptions = {},
): EngineExport {
  checkShotIds(board.shots);
  const state = mediaState(board, sources);
  const lines = lyricLines(analysis);
  const fonts = chooseFonts(lines, options.fonts);
  const data = dataScripts(board, analysis, state, lines, options.title ?? "", fonts);
  const scripts: Record<string, string> = {};
  for (const name of DATA_SCRIPTS) {
    scripts[`${name}.js`] = data[name];
    scripts[`assets/${name}.js`] = "";
  }
  for (const path of LAYER_SCRIPTS) scripts[path] = "";
  return {
    scripts,
    media: { ...state.media, fonts: fonts.jobs },
    unresolved: state.unresolved,
    warnings: [...state.warnings, ...fonts.warnings],
  };
}
