import { cutFreeWindows, type CutFreeWindow } from "./remake-preflight.js";
import type { RankedVideo, TrendingRemakePlan } from "./types.js";

const REMAKE_MIN_SECONDS = 5;
export const REMAKE_MAX_SECONDS = 15;
export const DEFAULT_REMAKE_CHARACTER_DESCRIPTION = "the man in the green shirt";

const EDGE_TOLERANCE_SECONDS = 0.05;
const UNSUITABLE_CAPTION = /\b(?:baby|toddler|children|kids?|child|puppy|kitten|lip[- ]?sync|cosplay|lyrics)\b|เด็ก|ทารก|ลูกน้อย|น้องหมา|น้องแมว|ลิปซิงก์|คอสเพลย์/iu;
const FALLBACK_HASHTAGS = ["#คลิปฮา", "#เรื่องขำๆ"];

export type RemakePlanResult = { ok: true; plan: TrendingRemakePlan } | { ok: false; reason: string };

function seconds(value: number): number {
  return Math.round(value * 100) / 100;
}

function longestSpan(spans: readonly CutFreeWindow[]): CutFreeWindow | undefined {
  return spans.reduce<CutFreeWindow | undefined>((best, span) =>
    !best || span.endSeconds - span.startSeconds > best.endSeconds - best.startSeconds ? span : best, undefined);
}

function coversClip(span: CutFreeWindow, durationSeconds: number): boolean {
  return span.startSeconds <= EDGE_TOLERANCE_SECONDS
    && span.endSeconds >= durationSeconds - EDGE_TOLERANCE_SECONDS
    && durationSeconds <= REMAKE_MAX_SECONDS + EDGE_TOLERANCE_SECONDS;
}

function noStretchReason(sceneCuts: readonly number[]): string {
  const cuts = sceneCuts.map((cut) => `${cut.toFixed(1)}s`).join(", ");
  return `No cut-free stretch of ${REMAKE_MIN_SECONDS}s or more${cuts ? ` (scene cuts at ${cuts})` : ""}`;
}

function remakeCaption(caption: string): string {
  const tags = [...new Set(caption.match(/#[ก-๙]+/gu))].slice(0, 2);
  const hashtags = [...new Set([...tags, ...FALLBACK_HASHTAGS])].slice(0, 2);
  return `จังหวะนี้ใครจะไปตั้งตัวทัน 😂\n\n#fyp #bkk ${hashtags.join(" ")}`;
}

export function planRemakeClip(video: RankedVideo, durationSeconds: number, sceneCuts: readonly number[]): RemakePlanResult {
  if (UNSUITABLE_CAPTION.test(video.caption)) {
    return { ok: false, reason: "Caption mentions children, pets, lip sync, cosplay or lyrics" };
  }
  const span = longestSpan(cutFreeWindows(sceneCuts, durationSeconds));
  if (!span || span.endSeconds - span.startSeconds < REMAKE_MIN_SECONDS) {
    return { ok: false, reason: noStretchReason(sceneCuts) };
  }
  const captionTh = remakeCaption(video.caption);
  if (coversClip(span, durationSeconds)) {
    return { ok: true, plan: { captionTh, durationSeconds: seconds(durationSeconds) } };
  }
  const length = seconds(Math.min(REMAKE_MAX_SECONDS, span.endSeconds - span.startSeconds));
  return {
    ok: true,
    plan: {
      captionTh,
      durationSeconds: length,
      trimStartSeconds: span.startSeconds,
      trimEndSeconds: seconds(span.startSeconds + length),
    },
  };
}

export function remakeFramePrompt(character: string): string {
  return `exactly same as @image1 but replace the main person with ${character} @image2, realistic, matches frame`;
}

export function remakeEditPrompt(character: string): string {
  return `exactly like @video1 but replace the main person with ${character} from @image1`;
}
