import { searchSorted } from "../song/dsp.js";
import type { BoardAnalysis, BoardDocument, BoardShot, TimedWord, VideoSegment } from "./model.js";
import { isCameraDevice, isCodeDrawn, lineTexts, timedWords } from "./model.js";

export type BoardGateName = "tile" | "cuts" | "words_typed" | "graphics" | "todo" | "sources";

export interface BoardIssue {
  shots: string[];
  problem: string;
  fix: string;
}

export interface BoardGate {
  gate: BoardGateName;
  ok: boolean;
  shots: string[];
  issues: BoardIssue[];
}

export interface BoardAudit {
  ok: boolean;
  gates: BoardGate[];
  warnings: string[];
}

export interface BoardSourceInfo {
  kind: string;
  duration?: number;
}

export type BoardSourceResolver = (artifactId: string) => BoardSourceInfo | null;

export interface BoardAuditOptions {
  resolveSource: BoardSourceResolver;
  banned?: readonly string[];
}

const CUT_TOLERANCE = 0.03;
const EDGE_TOLERANCE = 1e-3;
const END_TOLERANCE = 0.05;
const LEAD_MIN = 0.7;
const LEAD_MAX = 0.85;
const PLACEHOLDER_WORDS = new Set(["WORD", "FAMILY", "TEXT", "PLACE", "ACTION", "PROMPT", "KIND", "VALUE"]);
const HINT_MARK = /<[^<>\n]{1,80}>/;
const ONLY_DOTS = /^[\s.…]+$/;

interface StringAt {
  path: string;
  value: string;
}

function seconds(t: number): string {
  return t.toFixed(3);
}

function issue(shots: string[], problem: string, fix: string): BoardIssue {
  return { shots, problem, fix };
}

function gate(name: BoardGateName, issues: BoardIssue[]): BoardGate {
  const shots = [...new Set(issues.flatMap((i) => i.shots))].sort();
  return { gate: name, ok: issues.length === 0, shots, issues };
}

function byTime(document: BoardDocument): BoardShot[] {
  return [...document.shots].sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1);
}

function shotIndexAt(starts: readonly number[], t: number): number {
  return Math.max(0, Math.min(starts.length - 1, searchSorted(starts, t, "right") - 1));
}

function tileIssues(document: BoardDocument, shots: readonly BoardShot[], duration: number): BoardIssue[] {
  if (shots.length === 0) return [issue([], "the board has no shots", "draft the board, or add shots that tile the song from 0")];
  const issues: BoardIssue[] = [];
  const ids = shots.map((s) => s.id);
  for (const id of [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))].sort()) {
    issues.push(issue([id], `two shots have the id ${id}`, `give each shot its own id`));
  }
  if (document.shots.some((s, i) => s.id !== ids[i])) {
    issues.push(issue([], "the shots are not in time order", "sort the shots by t0"));
  }
  const first = shots[0]!;
  const last = shots.at(-1)!;
  if (Math.abs(first.t0) > EDGE_TOLERANCE) {
    issues.push(issue([first.id], `${first.id} starts at ${seconds(first.t0)}, not at 0`, `set ${first.id} t0 to 0`));
  }
  if (Math.abs(last.t1 - duration) > END_TOLERANCE) {
    issues.push(issue([last.id], `${last.id} ends at ${seconds(last.t1)}, not at the song's end ${seconds(duration)}`, `set ${last.id} t1 to ${seconds(duration)}`));
  }
  for (const shot of shots.filter((s) => s.t1 <= s.t0)) {
    issues.push(issue([shot.id], `${shot.id} is empty or reversed (${seconds(shot.t0)} to ${seconds(shot.t1)})`, `make ${shot.id} t1 later than its t0`));
  }
  shots.slice(1).forEach((b, i) => {
    const a = shots[i]!;
    const gap = b.t0 - a.t1;
    if (gap > EDGE_TOLERANCE) {
      issues.push(issue([a.id, b.id], `gap from ${seconds(a.t1)} to ${seconds(b.t0)} between ${a.id} and ${b.id}`, `end ${a.id} at ${seconds(b.t0)} or start ${b.id} at ${seconds(a.t1)}`));
    } else if (gap < -EDGE_TOLERANCE) {
      issues.push(issue([a.id, b.id], `${a.id} and ${b.id} overlap from ${seconds(b.t0)} to ${seconds(a.t1)}`, `end ${a.id} at ${seconds(b.t0)}`));
    }
  });
  return issues;
}

function nearestOnGrid(grid: readonly number[], t: number): number | null {
  const i = searchSorted(grid, t, "left");
  const candidates = [i - 1, i].filter((j) => j >= 0 && j < grid.length).map((j) => grid[j]!);
  if (candidates.length === 0) return null;
  return candidates.reduce((best, c) => (Math.abs(c - t) < Math.abs(best - t) ? c : best));
}

function cutIssues(shots: readonly BoardShot[], analysis: BoardAnalysis): BoardIssue[] {
  const grid = [...new Set([...analysis.beats.beats, ...analysis.beats.downbeats])].sort((a, b) => a - b);
  return shots.slice(1).flatMap((shot, i) => {
    const beat = nearestOnGrid(grid, shot.t0);
    const error = beat === null ? Infinity : Math.abs(shot.t0 - beat);
    if (error <= CUT_TOLERANCE + 1e-6) return [];
    const previous = shots[i]!;
    const fix = beat === null ? "the analysis has no beats: analyse the song first" : `move the cut to the beat at ${seconds(beat)}: set ${shot.id} t0 and ${previous.id} t1 to ${seconds(beat)}`;
    return [issue([shot.id], `${shot.id} cuts in at ${seconds(shot.t0)}, ${seconds(error)} s off the beat grid`, fix)];
  });
}

function typedLines(shot: BoardShot): Set<number> {
  return new Set((shot.type ?? []).map((entry) => entry.line));
}

function wordsTypedIssues(shots: readonly BoardShot[], words: readonly TimedWord[]): BoardIssue[] {
  if (shots.length === 0) return [];
  const starts = shots.map((s) => s.t0);
  const missing = new Map<string, { line: number; shot: string; words: string[] }>();
  for (const word of words) {
    const shot = shots[shotIndexAt(starts, word.t0)]!;
    if (typedLines(shot).has(word.line)) continue;
    const key = `${word.line}\u0000${shot.id}`;
    const entry = missing.get(key) ?? { line: word.line, shot: shot.id, words: [] };
    entry.words.push(word.w);
    missing.set(key, entry);
  }
  return [...missing.values()]
    .sort((a, b) => a.line - b.line || a.shot.localeCompare(b.shot))
    .map((m) => issue(
      [m.shot],
      `line ${m.line}: ${m.words.length} sung word(s) start in ${m.shot}, whose type[] has no entry for line ${m.line} (${m.words.join(" ").slice(0, 60)})`,
      `add {"line": ${m.line}, "mode": "subtitle"} to ${m.shot} type[]`,
    ));
}

function graphicIssues(shots: readonly BoardShot[], words: readonly TimedWord[], analysis: BoardAnalysis): BoardIssue[] {
  if (shots.length === 0) return [];
  const starts = shots.map((s) => s.t0);
  const byLine = new Map<number, TimedWord[]>();
  for (const word of words) byLine.set(word.line, [...(byLine.get(word.line) ?? []), word]);
  const typedBy = new Map<number, Set<number>>();
  const tagged = new Set<number>();
  const pool = shots.map((shot, i) => {
    for (const line of typedLines(shot)) typedBy.set(line, (typedBy.get(line) ?? new Set()).add(i));
    let untagged = 0;
    for (const device of shot.devices ?? []) {
      if (isCameraDevice(device.kind)) continue;
      if (device.line === undefined) untagged += 1;
      else tagged.add(device.line);
    }
    return untagged;
  });
  const texts = lineTexts(analysis);
  const firstStart = (line: number): number => Math.min(...byLine.get(line)!.map((w) => w.t0));
  const ordered = [...byLine.keys()].sort((a, b) => firstStart(a) - firstStart(b));
  const issues: BoardIssue[] = [];
  for (const line of ordered) {
    if (tagged.has(line)) continue;
    const firstIndex = shotIndexAt(starts, firstStart(line));
    const others = [...new Set([...(typedBy.get(line) ?? []), ...byLine.get(line)!.map((w) => shotIndexAt(starts, w.t0))])]
      .filter((i) => i !== firstIndex)
      .sort((a, b) => a - b);
    const candidates = [firstIndex, ...others];
    const serving = candidates.find((i) => pool[i]! > 0);
    if (serving !== undefined) {
      pool[serving] = pool[serving]! - 1;
      continue;
    }
    if (candidates.some((i) => isCodeDrawn(shots[i]!))) continue;
    const id = shots[firstIndex]!.id;
    issues.push(issue(
      [id],
      `line ${line} ("${(texts.get(line) ?? "").slice(0, 40)}") has no explaining graphic`,
      `add a devices[] entry with "line": ${line} to ${id}, where the line's first word starts (a cam.* move draws nothing)`,
    ));
  }
  return issues;
}

function stringsIn(value: unknown, path: string): StringAt[] {
  if (typeof value === "string") return [{ path, value }];
  if (Array.isArray(value)) return value.flatMap((item, i) => stringsIn(item, `${path}[${i}]`));
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, item]) => stringsIn(item, path ? `${path}.${key}` : key));
  }
  return [];
}

function placeholderReason(value: string, words: boolean): string | null {
  const text = value.trim();
  if (!text) return null;
  if (text.includes("TODO")) return "still holds a TODO marker";
  if (ONLY_DOTS.test(text)) return `'${text}' is only dots`;
  const mark = HINT_MARK.exec(text);
  if (mark) return `'${mark[0]}' is a placeholder from a hint`;
  if (words && PLACEHOLDER_WORDS.has(text)) return `'${text}' is a placeholder word`;
  return null;
}

function todoIssues(shots: readonly BoardShot[]): BoardIssue[] {
  return shots.flatMap((shot) => stringsIn(shot, "").flatMap(({ path, value }) => {
    const reason = placeholderReason(value, !path.startsWith("devices["));
    return reason ? [issue([shot.id], `${shot.id}.${path} ${reason}`, `write the real text in ${shot.id}.${path}, or remove it`)] : [];
  }));
}

function segmentIssues(shot: BoardShot, segments: readonly VideoSegment[], resolve: BoardSourceResolver): BoardIssue[] {
  const issues: BoardIssue[] = [];
  if (Math.abs(segments[0]!.at - shot.t0) > EDGE_TOLERANCE) {
    issues.push(issue([shot.id], `${shot.id} source starts at ${seconds(segments[0]!.at)}, not at the shot's start ${seconds(shot.t0)}`, `set the first segment's at to ${seconds(shot.t0)}`));
  }
  segments.forEach((segment, k) => {
    const end = segments[k + 1]?.at ?? shot.t1;
    if (end <= segment.at || segment.at >= shot.t1) {
      issues.push(issue([shot.id], `${shot.id} segment ${k} at ${seconds(segment.at)} does not ascend inside the shot (${seconds(shot.t0)} to ${seconds(shot.t1)})`, `give ${shot.id} segments rising at times inside the shot`));
      return;
    }
    const info = resolve(segment.artifactId);
    if (!info) {
      issues.push(issue([shot.id], `${shot.id} segment ${k} names ${segment.artifactId}, which does not exist`, `pick an existing video for ${shot.id}`));
      return;
    }
    if (info.kind !== "video") {
      issues.push(issue([shot.id], `${shot.id} segment ${k} names a ${info.kind} asset, not a video`, `pick a video for ${shot.id}, or use {"kind": "image"} for a still`));
      return;
    }
    const needed = end - segment.at;
    if (info.duration === undefined) {
      issues.push(issue([shot.id], `${shot.id} segment ${k}: the length of video ${segment.artifactId} is not known`, `probe the video, or pick another one`));
      return;
    }
    if (segment.inSeconds + needed > info.duration + EDGE_TOLERANCE) {
      const latest = info.duration - needed;
      const fix = latest >= 0 ? `set inSeconds to at most ${seconds(latest)}` : `pick a video longer than ${seconds(needed)} s, or split the segment`;
      issues.push(issue([shot.id], `${shot.id} segment ${k} needs ${seconds(needed)} s from ${seconds(segment.inSeconds)}, past the end of its ${seconds(info.duration)} s video`, fix));
    }
  });
  return issues;
}

function sourceIssues(shots: readonly BoardShot[], resolve: BoardSourceResolver): BoardIssue[] {
  return shots.flatMap((shot) => {
    const source = shot.source;
    if (!source) return [issue([shot.id], `${shot.id} has no source`, `set ${shot.id} source to a video, an image, or {"kind": "none"} for a code-drawn shot`)];
    if (source.kind === "none") return [];
    if (source.kind === "video") return segmentIssues(shot, source.segments, resolve);
    const info = resolve(source.artifactId);
    if (!info) return [issue([shot.id], `${shot.id} names ${source.artifactId}, which does not exist`, `pick an existing image for ${shot.id}`)];
    if (info.kind !== "image") return [issue([shot.id], `${shot.id} names a ${info.kind} asset as its image`, `pick an image for ${shot.id}, or use {"kind": "video"} with segments`)];
    return [];
  });
}

function leadWarnings(shots: readonly BoardShot[]): string[] {
  if (!shots.some((s) => s.lead_on_screen === true)) return [];
  const length = (s: BoardShot): number => Math.max(0, s.t1 - s.t0);
  const total = shots.reduce((sum, s) => sum + length(s), 0) || 1;
  const share = shots.filter((s) => s.lead_on_screen === true).reduce((sum, s) => sum + length(s), 0) / total;
  const percent = `${(share * 100).toFixed(0)}%`;
  if (share + 1e-9 < LEAD_MIN) return [`lead on screen ${percent}, under ${Math.round(LEAD_MIN * 100)}%: put the lead in more shots`];
  if (share > LEAD_MAX) return [`lead on screen ${percent}, over ${Math.round(LEAD_MAX * 100)}%: leave room for inserts and graphics`];
  return [];
}

function bannedWarnings(shots: readonly BoardShot[], banned: readonly string[]): string[] {
  const words = [...new Set(banned.map((w) => w.trim()).filter(Boolean))];
  if (words.length === 0) return [];
  const pattern = new RegExp(`\\b(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "i");
  return shots.flatMap((shot) => stringsIn(shot, "").flatMap(({ path, value }) => {
    const match = pattern.exec(value);
    return match ? [`${shot.id}.${path}: banned word '${match[1]}'`] : [];
  }));
}

export function boardSourceIds(document: BoardDocument): string[] {
  const ids = document.shots.flatMap((shot) => {
    const source = shot.source;
    if (source?.kind === "video") return source.segments.map((s) => s.artifactId);
    if (source?.kind === "image") return [source.artifactId];
    return [];
  });
  return [...new Set(ids)];
}

export function auditBoard(document: BoardDocument, analysis: BoardAnalysis, options: BoardAuditOptions): BoardAudit {
  const shots = byTime(document);
  const words = timedWords(analysis);
  const gates = [
    gate("tile", tileIssues(document, shots, analysis.beats.duration)),
    gate("cuts", cutIssues(shots, analysis)),
    gate("words_typed", wordsTypedIssues(shots, words)),
    gate("graphics", graphicIssues(shots, words, analysis)),
    gate("todo", todoIssues(shots)),
    gate("sources", sourceIssues(shots, options.resolveSource)),
  ];
  return {
    ok: gates.every((g) => g.ok),
    gates,
    warnings: [...leadWarnings(shots), ...bannedWarnings(shots, options.banned ?? [])],
  };
}
