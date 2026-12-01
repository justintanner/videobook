import { isPermanentDownloadFailure } from "../download-recovery.js";
import type { RankedVideo, TrendingRunRecord, TrendingSchedule } from "./types.js";

type Download = TrendingRunRecord["downloads"][number];
type RunVideos = Pick<TrendingRunRecord, "videos" | "runnersUp" | "substitutions">;

const MAX_DOWNLOAD_ATTEMPTS = 3;

export function nextRunnerUp(run: RunVideos): RankedVideo | undefined {
  const used = new Set(run.videos.map((video) => video.videoId));
  return run.runnersUp?.find((video) => !used.has(video.videoId));
}

function substituted(run: RunVideos, videoId: string): boolean {
  return run.substitutions?.some((entry) => entry.videoId === videoId) ?? false;
}

export function isFinalFailure(
  run: RunVideos, download: Download, schedule: Pick<TrendingSchedule, "substituteFailures">,
): boolean {
  if (download.status !== "failed") return false;
  return (download.attempts ?? 1) >= MAX_DOWNLOAD_ATTEMPTS
    || substituted(run, download.videoId)
    || (schedule.substituteFailures && isPermanentDownloadFailure(download.error) && nextRunnerUp(run) !== undefined);
}

export function awaitsSubstitution(
  run: RunVideos, download: Download, schedule: Pick<TrendingSchedule, "substituteFailures">,
): boolean {
  return schedule.substituteFailures && run.runnersUp !== undefined && isFinalFailure(run, download, schedule)
    && !substituted(run, download.videoId);
}

export function substitutedVideo(run: RunVideos, substituteId: string): RankedVideo | undefined {
  const entry = run.substitutions?.find((candidate) => candidate.substituteId === substituteId);
  return entry ? run.videos.find((video) => video.videoId === entry.videoId) : undefined;
}
