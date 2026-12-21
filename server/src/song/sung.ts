import { basename } from "node:path";
import type { ElevenLabsSpeechToTextResponse, ElevenLabsTranscriptWord } from "@apicity/elevenlabs";
import type { Engine } from "videobook-engine";
import { currentBookContext, withBookContext } from "../book-context.js";
import { requestElevenLabsTranscript } from "../jobs/_transcribe.js";
import { elevenLabsSecondsCostUsd } from "../provider-usage.js";
import type { SongLineTiming } from "./align.js";
import type { AlignmentPlan, AlignmentSource } from "./alignment.js";
import { roundTo } from "./dsp.js";
import { spellNumbers, splitWords } from "./lyric-sheet.js";

export interface SungLine {
  line: number;
  sheet: string;
  heard: string;
  similarity: number;
  t0: number;
  t1: number;
}

export interface SungCheck {
  source: AlignmentSource;
  artifactId: string;
  sourceHash: string;
  textHash: string;
  model: string;
  checkedAt: string;
  heardWords: number;
  lines: SungLine[];
}

interface HeardWord {
  text: string;
  mid: number;
}

const SCRIBE_MODEL = "scribe_v2";
const LINE_SLACK_SECONDS = 0.3;

export function sungCheckCostUsd(seconds: number): number | null {
  return elevenLabsSecondsCostUsd({ model: SCRIBE_MODEL }, seconds);
}

export function reusableSungCheck(previous: SungCheck | null | undefined, plan: AlignmentPlan): SungCheck | null {
  if (!previous) return null;
  const same = previous.sourceHash === plan.audio.sourceHash && previous.artifactId === plan.audio.artifactId && previous.textHash === plan.textHash;
  return same ? previous : null;
}

function normalized(text: string): string[] {
  return splitWords(spellNumbers(text)).map((word) => word.toLowerCase().replace(/[^a-z]/gu, "")).filter(Boolean);
}

function wordDistance(a: readonly string[], b: readonly string[]): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length]!;
}

function heardWords(response: ElevenLabsSpeechToTextResponse): HeardWord[] {
  const transcripts = "transcripts" in response ? response.transcripts : "words" in response ? [response] : [];
  return transcripts
    .flatMap((transcript) => transcript.words)
    .filter((word: ElevenLabsTranscriptWord) => word.type === "word")
    .map((word) => ({ text: word.text, mid: (word.start + word.end) / 2 }))
    .sort((a, b) => a.mid - b.mid);
}

function heardOn(line: SongLineTiming, heard: readonly HeardWord[], taken: Set<HeardWord>): string {
  const inside = heard.filter((word) => !taken.has(word) && word.mid >= line.t0! - LINE_SLACK_SECONDS && word.mid <= line.t1! + LINE_SLACK_SECONDS);
  for (const word of inside) taken.add(word);
  return inside.map((word) => word.text.trim()).join(" ");
}

function compareSung(lines: readonly SongLineTiming[], heard: readonly HeardWord[]): SungLine[] {
  const taken = new Set<HeardWord>();
  return lines.flatMap((line): SungLine[] => {
    if (line.t0 === null || line.t1 === null) return [];
    const text = heardOn(line, heard, taken);
    const sheet = normalized(line.text);
    const sung = normalized(text);
    const distance = wordDistance(sheet, sung);
    if (distance === 0) return [];
    const similarity = roundTo(1 - distance / Math.max(sheet.length, sung.length, 1), 3);
    return [{ line: line.line, sheet: line.text, heard: text, similarity, t0: line.t0, t1: line.t1 }];
  });
}

export async function checkSung(engine: Engine, songArtifactId: string, plan: AlignmentPlan, lines: readonly SongLineTiming[]): Promise<SungCheck> {
  const request = () => requestElevenLabsTranscript(engine, plan.audio.artifactId, basename(plan.audio.path), { tagAudioEvents: false, diarize: false });
  const context = currentBookContext();
  const response = await (context ? withBookContext({ ...context, artifactId: songArtifactId }, request) : request());
  const heard = heardWords(response);
  return {
    source: plan.source,
    artifactId: plan.audio.artifactId,
    sourceHash: plan.audio.sourceHash,
    textHash: plan.textHash,
    model: SCRIBE_MODEL,
    checkedAt: new Date().toISOString(),
    heardWords: heard.length,
    lines: compareSung(lines, heard),
  };
}
