export type SectionKind =
  | "prechorus"
  | "postchorus"
  | "chorus"
  | "hook"
  | "verse"
  | "intro"
  | "outro"
  | "bridge"
  | "break"
  | "drop"
  | "inst";

export interface LyricBlock {
  tag: string | null;
  kind: SectionKind | null;
  lines: number[];
}

export type WordSource = "fa" | "stt" | "interp" | "manual";

export interface SongWord {
  i: number;
  w: string;
  line: number;
  t0: number | null;
  t1: number | null;
  conf: number;
  src: WordSource;
}

export interface LyricLintIssue {
  line: number;
  level: "error" | "warn";
  text: string;
  msg: string;
  fix: string | null;
}

const TAG_KINDS: ReadonlyArray<readonly [SectionKind, RegExp]> = [
  ["prechorus", /\bpre[\s-]?(chorus|hook)\b|\bbuild[\s-]?up\b|\bbuild\b|\blift\b|\bramp\b/],
  ["postchorus", /\bpost[\s-]?chorus\b/],
  ["chorus", /\bchorus\b|\brefrain\b/],
  ["hook", /\bhook\b/],
  ["verse", /\bverse\b|\brap\b/],
  ["intro", /\bintro\b|\bopening\b/],
  ["outro", /\boutro\b|\bcoda\b|\bending\b|\bend\b|\bfade[\s-]?out\b|\btag\b/],
  ["bridge", /\bbridge\b|\bmiddle[\s-]?8\b/],
  ["break", /\bbreak[\s-]?down\b|\bbreak\b/],
  ["drop", /\bdrop\b/],
  ["inst", /\binstrumental\b|\binterlude\b|\bsolo\b/],
];

const HEAD_SPLIT = /\s*(?::|\s[-–—]\s|[-–—]{2}|\(|,|\||;)\s*/;

const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(" ");

const SYMBOL_WORDS: ReadonlyArray<readonly [string, string]> = [
  ["%", "percent"],
  ["&", "and"],
  ["+", "plus"],
  ["=", "equals"],
  ["@", "at"],
  ["#", "number"],
  ["$", "dollars"],
  ["€", "euros"],
  ["£", "pounds"],
  ["/", "slash"],
  ["−", "minus"],
  ["×", "times"],
];

const SCALES: ReadonlyArray<readonly [number, string]> = [
  [1e12, "trillion"],
  [1e9, "billion"],
  [1e6, "million"],
  [1000, "thousand"],
];

export function tagKind(text: string): SectionKind | null {
  const s = text.trim();
  if (!(s.startsWith("[") && s.endsWith("]"))) return null;
  const head = (s.slice(1, -1).trim().split(HEAD_SPLIT)[0] ?? "").trim().toLowerCase();
  if (!head || head.split(/\s+/).length > 4) return null;
  const match = TAG_KINDS.find(([, rx]) => rx.test(head));
  return match ? match[0] : null;
}

function isLyricNoise(line: string): boolean {
  const s = line.trim();
  return !s || s.startsWith("[");
}

export function lyricLines(sheet: string): string[] {
  return sheet.split(/\r?\n/).filter((line) => !isLyricNoise(line)).map((line) => line.trim());
}

export function parseBlocks(sheet: string): LyricBlock[] {
  const blocks: LyricBlock[] = [{ tag: null, kind: null, lines: [] }];
  let lyricIndex = 0;
  for (const raw of sheet.split(/\r?\n/)) {
    const s = raw.trim();
    if (!s) continue;
    if (s.startsWith("[")) {
      const kind = tagKind(s);
      if (kind) blocks.push({ tag: s, kind, lines: [] });
      continue;
    }
    blocks[blocks.length - 1]!.lines.push(lyricIndex);
    lyricIndex += 1;
  }
  if (blocks[0]!.lines.length === 0) blocks.shift();
  return blocks;
}

function foldText(text: string): string {
  return text.replace(/[’‘`]/g, "'").normalize("NFKD").replace(/\p{Mn}/gu, "");
}

export function splitWords(line: string): string[] {
  return (foldText(line).match(/[A-Za-z0-9']+/g) ?? []).filter((w) => /[A-Za-z]/.test(w));
}

function twoDigits(k: number): string {
  if (k < 20) return ONES[k]!;
  return TENS[Math.trunc(k / 10)]! + (k % 10 === 0 ? "" : ` ${ONES[k % 10]!}`);
}

export function numberWords(digits: string): string {
  const s = digits.replace(/,/g, "");
  const point = s.indexOf(".");
  if (point >= 0) {
    const whole = s.slice(0, point);
    const decimals = [...s.slice(point + 1)].filter((c) => /\d/.test(c)).map((c) => ONES[Number(c)]!);
    return `${whole ? numberWords(whole) : ""} point ${decimals.join(" ")}`;
  }
  const n = Number(s);
  if (n < 100) return twoDigits(n);
  if (n >= 1100 && n <= 2099 && s.length === 4) {
    const hi = Math.trunc(n / 100);
    const lo = n % 100;
    return twoDigits(hi) + (lo === 0 ? " hundred" : lo < 10 ? ` oh ${ONES[lo]!}` : ` ${twoDigits(lo)}`);
  }
  if (n < 1000) {
    const r = n % 100;
    return ONES[Math.trunc(n / 100)]! + (r === 0 ? " hundred" : ` ${twoDigits(r)}`);
  }
  if (n >= 1e15) return [...s].map((c) => ONES[Number(c)]!).join(" ");
  const [div, name] = SCALES.find(([d]) => n >= d)!;
  const r = n % div;
  return `${numberWords(String(Math.trunc(n / div)))} ${name}${r === 0 ? "" : ` ${numberWords(String(r))}`}`;
}

export function spellNumbers(text: string): string {
  let out = text.replace(/(\d+(?:[.,]\d+)*)\s*%/g, (_, digits: string) => `${numberWords(digits)} percent`);
  out = out.replace(/\d+(?:\.\d+)?/g, (digits) => ` ${numberWords(digits)} `);
  for (const [symbol, word] of SYMBOL_WORDS) {
    if (symbol === "$" || symbol === "/") continue;
    out = out.split(symbol).join(` ${word} `);
  }
  return out.replace(/\s+/g, " ").trim();
}

function isShout(line: string): boolean {
  const letters = line.replace(/[^A-Za-z]/g, "");
  return letters.length > 8 && letters.toUpperCase() === letters;
}

function lineIssues(text: string, line: number): LyricLintIssue[] {
  const folded = foldText(text);
  if (!/[A-Za-z]/.test(folded)) {
    return [{ line, level: "error", text, msg: "line has no letters - the aligner cannot place it; write it as sung", fix: spellNumbers(folded) }];
  }
  const issues: LyricLintIssue[] = [];
  if (/\d/.test(folded)) {
    const numbers = folded.match(/\d+(?:[.,]\d+)?/g) ?? [];
    const said = numbers.map((d) => `${d} -> ${numberWords(d.replace(/,/g, ""))}`).join(", ");
    issues.push({ line, level: "error", text, msg: `digits are not aligned: write numbers as sung (${said})`, fix: spellNumbers(folded) });
  }
  const symbols = SYMBOL_WORDS.filter(([symbol]) => folded.includes(symbol)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (symbols.length > 0) {
    const said = symbols.map(([symbol, word]) => `${symbol} -> ${word}`).join(", ");
    issues.push({ line, level: "error", text, msg: `symbols are not aligned: write them as sung (${said})`, fix: spellNumbers(folded) });
  }
  for (const caps of folded.match(/\b[A-Z]{2,6}\b/g) ?? []) {
    if (caps === "OK" || isShout(folded)) continue;
    const msg = `'${caps}': if it is sung letter by letter, write '${[...caps].join(" ")}'; if sung as a word, write it in lower case`;
    issues.push({ line, level: "warn", text, msg, fix: null });
  }
  return issues;
}

export function lintSheet(lines: readonly string[]): LyricLintIssue[] {
  return lines.flatMap((text, index) => lineIssues(text, index));
}

export function sheetErrors(lines: readonly string[]): string[] {
  return lintSheet(lines)
    .filter((issue) => issue.level === "error")
    .map((issue) => `line ${issue.line + 1} "${issue.text}": ${issue.msg}${issue.fix ? ` -> try "${issue.fix}"` : ""}`);
}
