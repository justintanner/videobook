import { FLOW2API_DEFAULT_VIDEO_MODEL } from "../media/flow2api-config.js";
import { defaultTrendingSources } from "./default-sources.js";
import type { CutFreeWindow } from "./remake-preflight.js";
import type { RankedVideo, TrendingRemakeConfig, TrendingRemakePlan, TrendingSchedule } from "./types.js";

export const MAX_FLOW_VIDEOS_PER_NIGHT = 4;

export function usesFlow(config?: Pick<TrendingRemakeConfig, "models">): boolean {
  return config?.models?.includes(FLOW2API_DEFAULT_VIDEO_MODEL) === true;
}

export function researchSpendSettings(schedule: TrendingSchedule): TrendingSchedule {
  if (!schedule.remake || !usesFlow(schedule.remake)) return schedule;
  const free = defaultTrendingSources({ apiKey: null });
  const sources = schedule.sources.filter((source) => free.some(({ id }) => id === source.id));
  return {
    ...schedule,
    remake: { ...schedule.remake, nightlyBudgetUsd: 0 },
    criteria: { ...schedule.criteria, judgeLimit: 0 },
    sources: sources.length ? sources : free,
    downstream: { transcribe: false, translateTo: [], analyze: false },
    archiveTopClips: false,
  };
}

export function planFlowRemake(
  video: RankedVideo,
  seconds: number,
  spans: readonly CutFreeWindow[],
): TrendingRemakePlan | null {
  if (/\b(?:baby|toddler|children|kids?|child|puppy|kitten|lip[- ]?sync|cosplay|lyrics)\b|เด็ก|ทารก|ลูกน้อย|น้องหมา|น้องแมว|ลิปซิงก์|คอสเพลย์/iu.test(video.caption)) return null;
  const span = spans.reduce<CutFreeWindow | undefined>((best, current) =>
    !best || current.endSeconds - current.startSeconds > best.endSeconds - best.startSeconds ? current : best, undefined);
  if (!span || seconds < 3) return null;
  const durationSeconds = Math.min(15, Math.floor(span.endSeconds - span.startSeconds));
  if (durationSeconds < 3) return null;
  const swapTarget = "the single clearly visible adult who performs the main action";
  const tags = [...new Set(video.caption.match(/#[ก-๙]+/gu))].slice(0, 2);
  const hashtags = [...new Set([...tags, "#คลิปฮา", "#เรื่องขำๆ"])].slice(0, 2);
  return {
    swapTarget,
    prompt: "Recreate the original action with the reference character.",
    headlineTh: "",
    sourceTextPosition: "none",
    captionTh: "จังหวะนี้ใครจะไปตั้งตัวทัน 😂\n\n#fyp #bkk " + hashtags.join(" "),
    durationSeconds,
    ...(seconds > 15 ? { trimStartSeconds: span.startSeconds, trimEndSeconds: span.startSeconds + durationSeconds } : {}),
  };
}
