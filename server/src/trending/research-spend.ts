import { defaultTrendingSources } from "./default-sources.js";
import type { TrendingSchedule } from "./types.js";

export function researchSpendSettings(schedule: TrendingSchedule): TrendingSchedule {
  if (!schedule.remake) return schedule;
  const free = defaultTrendingSources({ apiKey: null });
  const sources = schedule.sources.filter((source) => free.some(({ id }) => id === source.id));
  return {
    ...schedule,
    criteria: { ...schedule.criteria, judgeLimit: 0 },
    sources: sources.length ? sources : free,
    downstream: { transcribe: false, translateTo: [], analyze: false },
    archiveTopClips: false,
  };
}
