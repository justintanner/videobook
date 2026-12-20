import type { SongWord } from "./lyric-sheet.js";
import { splitWords } from "./lyric-sheet.js";

export type TokenStyle = "" | "accent" | "strike" | "mono";

export interface DisplayToken {
  txt: string;
  t0: number;
  t1: number;
  st: TokenStyle;
  n: number;
}

export interface DisplayLine {
  line: number;
  kind: "lyric" | "adlib";
  text: string;
  t0: number;
  t1: number;
  tokens: DisplayToken[];
}

export interface DisplayProblem {
  line: number | null;
  msg: string;
  display?: string;
  sung?: string;
}

export type DisplayBuild =
  | { ok: true; lines: DisplayLine[] }
  | { ok: false; errors: string[] };

interface ParsedToken {
  txt: string;
  n: number | null;
}

interface PendingToken {
  txt: string;
  t0: number | null;
  t1: number | null;
  st: TokenStyle;
  n: number;
}

const COUNTED = /[A-Za-z0-9]/;

export function parseTokens(spec: string): ParsedToken[] {
  return spec.split(/\s+/).filter(Boolean).map((token) => {
    const bar = token.lastIndexOf("|");
    if (bar < 0 || !/^\d+$/.test(token.slice(bar + 1))) return { txt: token, n: null };
    return { txt: token.slice(0, bar), n: Number(token.slice(bar + 1)) };
  });
}

function tokenCount(token: ParsedToken): number {
  if (token.n !== null) return token.n;
  return COUNTED.test(token.txt) ? 1 : 0;
}

export function consumedWords(spec: string): number {
  return parseTokens(spec).reduce((sum, token) => sum + tokenCount(token), 0);
}

function tokenStyle(txt: string): TokenStyle {
  if (txt.startsWith("~")) return "strike";
  if (txt.startsWith("*")) return "accent";
  if (txt.startsWith("_")) return "mono";
  return "";
}

function stripStyle(txt: string): string {
  return txt.replace(/^[~*_]+|[~*_]+$/g, "");
}

export function starterLine(sung: string): string {
  const toks = sung.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let i = 0;
  while (i < toks.length) {
    let j = i;
    while (j < toks.length && /^[A-Z][.,!?:;]?$/.test(toks[j]!) && (j === i || !/[.,!?:;]$/.test(toks[j - 1]!))) j += 1;
    if (j - i >= 2) {
      const letters = toks.slice(i, j).map((t) => t[0]).join("");
      out.push(`${letters}${toks[j - 1]!.replace(/^[A-Z]/, "")}|${j - i}`);
      i = j;
      continue;
    }
    const n = splitWords(toks[i]!).length;
    out.push(n === 1 ? toks[i]! : `${toks[i]!}|${n}`);
    i += 1;
  }
  return out.join(" ");
}

export function validateDisplay(sheet: readonly string[], display: readonly string[]): DisplayProblem[] {
  const problems: DisplayProblem[] = [];
  if (display.length !== sheet.length) {
    problems.push({
      line: null,
      msg: `the display sheet has ${display.length} lyric lines, the lyric sheet has ${sheet.length}: they must match line for line ([section] and blank lines are ignored)`,
    });
  }
  const shared = Math.min(sheet.length, display.length);
  for (let line = 0; line < shared; line += 1) {
    const consumed = consumedWords(display[line]!);
    const sung = splitWords(sheet[line]!).length;
    if (consumed !== sung) problems.push({ line, msg: `display consumes ${consumed} of ${sung} sung words`, display: display[line]!, sung: sheet[line]! });
  }
  return problems;
}

function wordsByLine(words: readonly SongWord[]): Map<number, SongWord[]> {
  const byLine = new Map<number, SongWord[]>();
  for (const w of words) {
    const list = byLine.get(w.line) ?? [];
    list.push(w);
    byLine.set(w.line, list);
  }
  return byLine;
}

function lineTokens(spec: string, ws: readonly SongWord[]): { tokens: PendingToken[]; consumed: number } {
  let k = 0;
  const tokens = parseTokens(spec).map((token) => {
    const n = tokenCount(token);
    const group = ws.slice(k, k + n);
    k += n;
    return {
      txt: stripStyle(token.txt),
      t0: group.length > 0 ? group[0]!.t0 : null,
      t1: group.length > 0 ? group[group.length - 1]!.t1 : null,
      st: tokenStyle(token.txt),
      n,
    };
  });
  return { tokens, consumed: k };
}

function borrowTimes(tokens: readonly PendingToken[]): DisplayToken[] {
  return tokens.map((token, i) => {
    if (token.t0 !== null && token.t1 !== null) return { ...token, t0: token.t0, t1: token.t1 };
    const donor = tokens.slice(i + 1).find((x) => x.t0 !== null) ?? [...tokens.slice(0, i)].reverse().find((x) => x.t0 !== null)!;
    return { ...token, t0: donor.t0!, t1: donor.t1! };
  });
}

function buildLine(line: number, spec: string, ws: readonly SongWord[]): DisplayLine | string {
  const { tokens, consumed } = lineTokens(spec, ws);
  if (consumed !== ws.length) return `line ${line + 1}: display consumes ${consumed} of ${ws.length} sung words: ${spec}`;
  if (tokens.some((t) => t.n > 0 && (t.t0 === null || t.t1 === null))) return `line ${line + 1}: some words have no timing yet: ${spec}`;
  if (!tokens.some((t) => t.t0 !== null)) return `line ${line + 1}: no token carries a sung word: ${spec}`;
  const timed = borrowTimes(tokens);
  return {
    line,
    kind: "lyric",
    text: timed.map((t) => t.txt).join(" "),
    t0: Math.min(...timed.map((t) => t.t0)),
    t1: Math.max(...timed.map((t) => t.t1)),
    tokens: timed,
  };
}

export function buildDisplayLines(words: readonly SongWord[], display: readonly string[]): DisplayBuild {
  const byLine = wordsByLine(words);
  const built = display.map((spec, line) => buildLine(line, spec, byLine.get(line) ?? []));
  const errors = built.filter((x): x is string => typeof x === "string");
  if (errors.length > 0) return { ok: false, errors };
  const lines = built.filter((x): x is DisplayLine => typeof x !== "string");
  return { ok: true, lines: lines.sort((a, b) => a.t0 - b.t0) };
}
