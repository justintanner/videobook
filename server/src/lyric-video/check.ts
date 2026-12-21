import type { SheetLayout } from "../frame-sheet.js";
import type { LyricFrameProbe } from "../remotion/lyric-video/types.js";
import type { UnresolvedSource } from "./export.js";
import type { BoardDocument, BoardSize } from "./model.js";
import type { GateLine } from "./probes.js";
import { engineInfo, gateFrame, isLyricLine, layerCheck, lyricGate, middleFrame, missingMedia, missingMediaNames } from "./probes.js";
import type { ShortClip } from "./stage.js";

export const LYRIC_VIDEO_CHECK_JOB = "check_lyric_video";
export const LYRIC_VIDEO_DEVICES_JOB = "lyric_video_devices";

const ENGINE_QUIRKS: readonly RegExp[] = [/^plan: Cannot read properties of undefined \(reading 'treat'\)$/u];
const SHEET_WIDTH = 1920;
const MAX_SHEET_HEIGHT = 8192;
const TILE_GAP = 4;
const MAX_TILE_WIDTH = 360;
const MIN_TILE_WIDTH = 64;
const PORTRAIT_COLUMNS = 8;
const LANDSCAPE_COLUMNS = 5;

export const CHECK_SHEET_READING = "One tile per shot in storyboard order, left to right and top to bottom: each is the shot's middle frame as the engine draws it, labelled with the shot's id and the frame's time in seconds.";

export interface CheckShot {
  id: string;
  t0: number;
  t1: number;
  frame: number;
  t: number;
}

export interface CheckPlan {
  frames: number[];
  shots: CheckShot[];
}

export interface CheckInput {
  board: BoardDocument;
  lines: readonly GateLine[];
  plan: CheckPlan;
  probes: readonly LyricFrameProbe[];
  info: Record<string, unknown> | null;
  warnings: readonly string[];
  unresolved: readonly UnresolvedSource[];
  shortClips: readonly ShortClip[];
}

export interface NotOnScreen {
  txt: string;
  line: number | null;
  t0: number;
}

export interface CheckedShot {
  id: string;
  t0: number;
  t1: number;
  t: number;
  layers: number;
  layer_names: string[];
}

export interface LyricCheckReport {
  ok: boolean;
  lyric_gate: string;
  not_on_screen: NotOnScreen[];
  warnings: string[];
  errors: string[];
  missing_media: string[];
  fonts_failed: string[];
  layer_rule: number;
  shots: CheckedShot[];
}

function seconds(value: number): string {
  return value.toFixed(2);
}

function evenDown(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

export function checkPlan(board: BoardDocument, lines: readonly GateLine[]): CheckPlan {
  const shots = board.shots.map((shot): CheckShot => {
    const frame = middleFrame(shot, board.fps);
    return { id: shot.id, t0: shot.t0, t1: shot.t1, frame, t: frame / board.fps };
  });
  const gate = lines.filter(isLyricLine).flatMap((line) => line.tokens.map((token) => gateFrame(token, board.fps)));
  const frames = [...new Set([...shots.map((shot) => shot.frame), ...gate])].sort((a, b) => a - b);
  return { frames, shots };
}

function shortClipWarning(clip: ShortClip): string {
  return `${clip.clip}: the footage ends before the segment does (it needs ${clip.planned} frames); its last frame is held`;
}

function isQuirk(message: string): boolean {
  return ENGINE_QUIRKS.some((quirk) => quirk.test(message));
}

export function checkReport(input: CheckInput): LyricCheckReport {
  const { board, plan } = input;
  const engine = engineInfo(input.info);
  const gate = lyricGate(input.lines, input.probes, board.fps);
  const layers = layerCheck(board.shots, input.probes, board.fps);
  const missing = missingMediaNames(missingMedia(input.probes, input.info));
  const warnings = [
    ...engine.deviceWarnings,
    ...input.warnings,
    ...input.unresolved.map((entry) => `${entry.shot}: ${entry.problem}`),
    ...input.shortClips.map(shortClipWarning),
    ...layers.failing.map((row) => `${row.shot}: ${row.count} layers at its middle frame (${seconds(row.frame / board.fps)} s); a frame needs at least ${layers.rule}`),
  ];
  const errors = [
    ...(engine.ready ? [] : ["the lyric engine did not finish booting"]),
    ...engine.deviceErrors.filter((message) => !isQuirk(message)),
  ];
  const shots = plan.shots.map((shot, index): CheckedShot => {
    const row = layers.rows[index];
    return { id: shot.id, t0: shot.t0, t1: shot.t1, t: Number(seconds(shot.t)), layers: row?.count ?? 0, layer_names: row?.layers ?? [] };
  });
  return {
    ok: gate.ok && warnings.length === 0 && errors.length === 0 && missing.length === 0 && engine.fontsFailed.length === 0,
    lyric_gate: gate.gate,
    not_on_screen: gate.failures.map((check) => ({ txt: check.txt, line: check.line, t0: check.t0 })),
    warnings,
    errors,
    missing_media: missing,
    fonts_failed: engine.fontsFailed,
    layer_rule: layers.rule,
    shots,
  };
}

export function checkSheetLayout(count: number, size: BoardSize): SheetLayout {
  const aspect = size.height / size.width;
  const base = aspect > 1 ? PORTRAIT_COLUMNS : LANDSCAPE_COLUMNS;
  const widest = Math.floor((SHEET_WIDTH - TILE_GAP) / (MIN_TILE_WIDTH + TILE_GAP));
  const columns = Math.max(1, Math.min(count, widest, Math.max(base, Math.ceil(Math.sqrt(count * aspect)))));
  const rows = Math.ceil(count / columns);
  const byWidth = Math.floor((SHEET_WIDTH - TILE_GAP) / columns) - TILE_GAP;
  const byHeight = Math.floor(((MAX_SHEET_HEIGHT - TILE_GAP) / rows - TILE_GAP) / aspect);
  const tileWidth = evenDown(Math.min(MAX_TILE_WIDTH, byWidth, byHeight));
  return { columns, tileWidth, tileHeight: evenDown(tileWidth * aspect) };
}

export function checkTileLabel(shot: CheckShot): string {
  return `${shot.id} ${seconds(shot.t)}`;
}
