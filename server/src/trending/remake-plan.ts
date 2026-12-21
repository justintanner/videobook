import { h264VisuallyLossless, type ProbeResult } from "../ffmpeg.js";
import type { RankedVideo, TrendingRemakePlan } from "./types.js";

const REMAKE_MIN_SECONDS = 5;
const REMAKE_MAX_SECONDS = 15;
const TRIM_TOLERANCE_SECONDS = 0.0005;
export const DEFAULT_REMAKE_CHARACTER_DESCRIPTION = "the man in the green shirt";

const UNSUITABLE_CAPTION = /\b(?:baby|toddler|children|kids?|child|puppy|kitten|lip[- ]?sync|cosplay|lyrics)\b|เด็ก|ทารก|ลูกน้อย|น้องหมา|น้องแมว|ลิปซิงก์|คอสเพลย์/iu;
const FALLBACK_HASHTAGS = ["#คลิปฮา", "#เรื่องขำๆ"];

export type RemakePlanResult = { ok: true; plan: TrendingRemakePlan } | { ok: false; reason: string };

function seconds(value: number): number {
  return Math.round(value * 100) / 100;
}

function remakeCaption(caption: string): string {
  const tags = [...new Set(caption.match(/#[ก-๙]+/gu))].slice(0, 2);
  const hashtags = [...new Set([...tags, ...FALLBACK_HASHTAGS])].slice(0, 2);
  return `จังหวะนี้ใครจะไปตั้งตัวทัน 😂\n\n#fyp #bkk ${hashtags.join(" ")}`;
}

export function planRemakeClip(video: RankedVideo, durationSeconds: number): RemakePlanResult {
  if (UNSUITABLE_CAPTION.test(video.caption)) {
    return { ok: false, reason: "Caption mentions children, pets, lip sync, cosplay or lyrics" };
  }
  if (durationSeconds < REMAKE_MIN_SECONDS) {
    return { ok: false, reason: `Shorter than ${REMAKE_MIN_SECONDS}s` };
  }
  const length = seconds(Math.min(REMAKE_MAX_SECONDS, durationSeconds));
  return { ok: true, plan: { captionTh: remakeCaption(video.caption), durationSeconds: length, trimStartSeconds: 0, trimEndSeconds: length } };
}

export interface RemakeTrimInput {
  sourcePath: string;
  outputPath: string;
  startSeconds: number;
  durationSeconds: number;
  probe: ProbeResult;
}

function trimFrameCap(durationSeconds: number, fps: number): number | null {
  if (!Number.isFinite(fps) || fps <= 0 || durationSeconds <= 0) return null;
  return Math.max(1, Math.floor(durationSeconds * fps + 1e-6));
}

// The clip sent to Flow and Kie: the video stream only (no audio track) and no
// longer than the plan. `-t` alone leaves a 23.976 or 29.97 fps source at 15.015 s,
// so the frame count is capped as well.
export function remakeTrimArgs(input: RemakeTrimInput): string[] {
  const frames = trimFrameCap(input.durationSeconds, input.probe.fps);
  return [
    "-y", "-ss", String(input.startSeconds), "-i", input.sourcePath,
    "-t", String(input.durationSeconds),
    ...(frames === null ? [] : ["-frames:v", String(frames)]),
    "-map", "0:v:0", "-an", ...h264VisuallyLossless(input.probe),
    "-movflags", "+faststart", input.outputPath,
  ];
}

export function trimWithinPlan(trimmedSeconds: number, plannedSeconds: number): boolean {
  return trimmedSeconds <= plannedSeconds + TRIM_TOLERANCE_SECONDS;
}

export function remakeFramePrompt(character: string): string {
  return `exactly same as @image1 but replace the main person with ${character} @image2 and add monitor lizards in the background of the scene, behind the main person, realistic, matches frame`;
}

export function remakeEditPrompt(character: string): string {
  return `exactly like @video1 but replace the main person with ${character} from @image1 and keep the monitor lizards from @image1 in the background`;
}

export function remakeReferencePrompt(character: string): string {
  return `${remakeEditPrompt(character)} as frame one`;
}
