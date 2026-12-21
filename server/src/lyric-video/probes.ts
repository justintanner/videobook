import type { LyricFrameProbe } from "../remotion/lyric-video/types.js";

const LAYER_RULE = 3;
const ENGINE_PATH = /^.*?\/engine\//u;

export interface GateToken {
  txt: string;
  t0: number;
  t1: number;
}

export interface GateLine {
  line: number | null;
  kind?: string;
  tokens: readonly GateToken[];
}

export interface GateShot {
  id: string;
  t0: number;
  t1: number;
}

export interface LyricGateCheck {
  line: number | null;
  index: number;
  txt: string;
  t0: number;
  frame: number;
  key: string;
  drawn: boolean | null;
}

export interface LyricOnset {
  line: number | null;
  index: number;
  txt: string;
  t0: number;
  frame: number | null;
}

export interface LyricGateResult {
  checked: number;
  passed: number;
  ok: boolean;
  gate: string;
  failures: LyricGateCheck[];
}

export interface LayerRow {
  shot: string;
  frame: number;
  count: number;
  layers: string[];
  ok: boolean;
}

export interface LayerCheckResult {
  rule: number;
  checked: number;
  passed: number;
  failing: LayerRow[];
  rows: LayerRow[];
}

export interface MissingMediaFile {
  src: string;
  why: string;
}

export interface MissingMediaReport {
  files: MissingMediaFile[];
  frames: Array<{ frame: number; t: number; missing: string[] }>;
}

export interface EngineInfo {
  ready: boolean;
  fontsFailed: string[];
  missingMedia: MissingMediaFile[];
  pageMissing: string[];
  deviceWarnings: string[];
  deviceErrors: string[];
  depthUnlabelled: string[];
  shotsRenderer: string | null;
  lyrics: number;
  tokens: number;
  shots: number;
}

interface FrameLayers {
  count?: number;
  layers?: string[];
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

function missingFiles(value: unknown): MissingMediaFile[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry: unknown) => {
    const record = (entry ?? {}) as Record<string, unknown>;
    return { src: String(record.src ?? entry), why: String(record.why ?? "") };
  });
}

export function engineInfo(info: Record<string, unknown> | null): EngineInfo {
  const source = info ?? {};
  return {
    ready: source.ready === true,
    fontsFailed: strings(source.fontsFailed),
    missingMedia: missingFiles(source.missingMedia),
    pageMissing: strings(source.pageMissing),
    deviceWarnings: strings(source.deviceWarnings),
    deviceErrors: strings(source.deviceErrors),
    depthUnlabelled: strings(source.depthUnlabelled),
    shotsRenderer: typeof source.shotsRenderer === "string" ? source.shotsRenderer : null,
    lyrics: count(source.lyrics),
    tokens: count(source.tokens),
    shots: count(source.shots),
  };
}

export function gateFrame(token: GateToken, fps: number): number {
  const hold = Math.min(0.12, Math.max(0.03, (token.t1 - token.t0) / 2));
  return Math.ceil((token.t0 + hold) * fps);
}

export function middleFrame(shot: GateShot, fps: number): number {
  return Math.round(((shot.t0 + shot.t1) / 2) * fps);
}

export function isLyricLine(line: GateLine): boolean {
  return (line.kind ?? "lyric") === "lyric";
}

function probeIndex(probes: readonly LyricFrameProbe[]): Map<number, LyricFrameProbe> {
  return new Map(probes.map((probe) => [probe.frame, probe]));
}

export function lyricGate(lines: readonly GateLine[], probes: readonly LyricFrameProbe[], fps: number): LyricGateResult {
  const byFrame = probeIndex(probes);
  const checks = lines
    .filter(isLyricLine)
    .flatMap((line) => line.tokens.map((token, index): LyricGateCheck => {
      const frame = gateFrame(token, fps);
      const key = token.t0.toFixed(2);
      const probe = byFrame.get(frame);
      return { line: line.line, index, txt: token.txt, t0: token.t0, frame, key, drawn: probe ? probe.drawn.includes(key) : null };
    }));
  const failures = checks.filter((check) => check.drawn !== true);
  const passed = checks.length - failures.length;
  return { checked: checks.length, passed, ok: failures.length === 0, gate: `${passed}/${checks.length}`, failures };
}

function firstFrames(probes: readonly LyricFrameProbe[]): Map<string, number> {
  const first = new Map<string, number>();
  for (const probe of [...probes].sort((a, b) => a.frame - b.frame)) {
    for (const key of probe.drawn) if (!first.has(key)) first.set(key, probe.frame);
  }
  return first;
}

export function lyricOnsets(lines: readonly GateLine[], probes: readonly LyricFrameProbe[]): LyricOnset[] {
  const first = firstFrames(probes);
  return lines
    .filter(isLyricLine)
    .flatMap((line) => line.tokens.map((token, index): LyricOnset => ({ line: line.line, index, txt: token.txt, t0: token.t0, frame: first.get(token.t0.toFixed(2)) ?? null })));
}

export function layerCheck(shots: readonly GateShot[], probes: readonly LyricFrameProbe[], fps: number, rule: number = LAYER_RULE): LayerCheckResult {
  const byFrame = probeIndex(probes);
  const rows = shots.map((shot): LayerRow => {
    const frame = middleFrame(shot, fps);
    const layers = (byFrame.get(frame)?.layers ?? null) as FrameLayers | null;
    const names = strings(layers?.layers);
    const total = count(layers?.count);
    return { shot: shot.id, frame, count: total, layers: names, ok: total >= rule };
  });
  const failing = rows.filter((row) => !row.ok);
  return { rule, checked: rows.length, passed: rows.length - failing.length, failing, rows };
}

export function missingMedia(probes: readonly LyricFrameProbe[], info: Record<string, unknown> | null): MissingMediaReport {
  const engine = engineInfo(info);
  const files = [...engine.missingMedia, ...engine.pageMissing.map((src) => ({ src, why: "a data script did not load" }))];
  const frames = probes.filter((probe) => probe.missing.length > 0).map((probe) => ({ frame: probe.frame, t: probe.t, missing: [...probe.missing] }));
  return { files, frames };
}

function projectPath(src: string): string {
  return src.replace(ENGINE_PATH, "");
}

export function missingMediaNames(report: MissingMediaReport): string[] {
  const files = report.files.map((file) => (file.why ? `${projectPath(file.src)} (${file.why})` : projectPath(file.src)));
  const named = new Set(report.files.map((file) => projectPath(file.src)));
  const framed = report.frames.flatMap((frame) => frame.missing.map(projectPath)).filter((src) => !named.has(src));
  return [...new Set([...files, ...framed])];
}
