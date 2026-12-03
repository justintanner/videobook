import type { Engine } from "videobook-engine";
import type { BookManager } from "../book-manager.js";
import { activeBookEngine } from "../book-context.js";
import { queue, registerJobHandler } from "../queue.js";
import { addDayBookSubstitute, syncDayBookDownloads } from "../trending/day-book.js";
import { localDate, readRuns, readSchedule, writeRun } from "../trending/ledger.js";
import { awaitsSubstitution, isFinalFailure, nextRunnerUp } from "../trending/substitution.js";
import type { TrendingRunRecord, TrendingSchedule } from "../trending/types.js";
import { enqueueResearchDownload, ensureResearchArtifact, recordDownloadOutcome, recordDownloadRoute } from "./trending-cut.js";

const pending = new WeakMap<Engine, Promise<unknown>>();

async function substitute(
  control: Engine, schedule: TrendingSchedule, run: TrendingRunRecord,
  download: TrendingRunRecord["downloads"][number], now: Date,
): Promise<void> {
  if (!awaitsSubstitution(run, download, schedule)) return;
  const next = nextRunnerUp(run);
  run.substitutions = [...(run.substitutions ?? []), {
    videoId: download.videoId, ...(next ? { substituteId: next.videoId } : {}), at: now.toISOString(),
  }];
  if (next) {
    run.videos.push({ ...next, rank: run.videos.length + 1 });
    run.downloads.push({ videoId: next.videoId, status: "pending" });
  }
  await writeRun(control, run);
}

async function deliverSubstitutes(
  control: Engine, day: Engine, schedule: TrendingSchedule, run: TrendingRunRecord, enqueue: typeof queue.enqueue,
): Promise<void> {
  for (const entry of run.substitutions ?? []) {
    const download = run.downloads.find((candidate) => candidate.videoId === entry.substituteId);
    if (!download || download.queueJobId) continue;
    const video = run.videos.find((candidate) => candidate.videoId === download.videoId)!;
    const replaced = run.videos.find((candidate) => candidate.videoId === entry.videoId)!;
    const artifactId = await ensureResearchArtifact(control, day, schedule, run, video);
    await addDayBookSubstitute(day, schedule, run, video, replaced, artifactId);
    await enqueueResearchDownload(day, schedule, run, download, enqueue);
    await writeRun(control, run);
  }
}

export async function retryTrending(
  control: Engine, day: Engine, date: string, now: Date,
  enqueue: typeof queue.enqueue = queue.enqueue,
): Promise<void> {
  const next = (pending.get(control) ?? Promise.resolve()).then(async () => {
    const schedule = readSchedule(control);
    const run = readRuns(control).find((entry) => entry.date === date);
    if (!schedule || !run?.completed || run.dayBookId !== day.book.get().bookId) return;
    for (const download of [...run.downloads]) {
      if (!download.queueJobId) continue;
      const job = day.jobs.queue.get(download.queueJobId);
      if (!job) continue;
      recordDownloadOutcome(download, job);
      await recordDownloadRoute(day, download, job);
      if (job.state !== "failed" && job.state !== "aborted") continue;
      download.nextRetryAt ??= new Date((job.finishedAt ?? now.getTime()) + 60_000 * 2 ** ((download.attempts ?? 1) - 1)).toISOString();
      await writeRun(control, run);
      if (!schedule.enabled || localDate(now, schedule.timezone) !== date) continue;
      if (isFinalFailure(run, download, schedule)) {
        await substitute(control, schedule, run, download, now);
        continue;
      }
      if (Date.parse(download.nextRetryAt) > now.getTime()) continue;
      download.attempts = (download.attempts ?? 1) + 1;
      download.status = "pending";
      delete download.nextRetryAt;
      await enqueueResearchDownload(day, schedule, run, download, enqueue);
      await writeRun(control, run);
    }
    await deliverSubstitutes(control, day, schedule, run, enqueue);
    await writeRun(control, run);
    const latest = readRuns(control).find((entry) => entry.date === date);
    if (latest) await syncDayBookDownloads(day, schedule, latest);
  });
  pending.set(control, next.catch(() => {}));
  await next;
}

export function registerTrendingRetryJob(books: BookManager): void {
  registerJobHandler("trending_retry", async (payload) => {
    const control = await books.ensure(String(payload.controlBookId));
    if (!control.ok) throw new Error(control.error.message);
    await retryTrending(control.value.engine, activeBookEngine(), String(payload.date), new Date());
    return { success: true };
  });
}
