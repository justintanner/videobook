import type { Engine, Job } from "videobook-engine";
import { getApiKey } from "../api-key.js";
import type { BookManager } from "../book-manager.js";
import { activeBookEngine } from "../book-context.js";
import { appendDiagnostic } from "../diagnostics.js";
import { mutateNotebook } from "../notebook-mutations.js";
import { queue, registerJobHandler } from "../queue.js";
import { readResearchRoute } from "../research-exit.js";
import { resolveCriteria } from "../trending/authenticity.js";
import type { CoverFetchPolicy } from "../trending/cover.js";
import { buildDayBook, syncDayBookDownloads } from "../trending/day-book.js";
import { usesFlow } from "../trending/remake-flow.js";
import { judgeCandidates } from "../trending/judge.js";
import { cutLedgerDates, readHistory, readLedger, readRuns, readSchedule, remadeVideoIds, writeRemakePool, writeRun } from "../trending/ledger.js";
import { prepareAuthenticCandidates, rankAuthentic, rankLegacyCut, runnerUpCapacity, validateRanking } from "../trending/ranking.js";
import { substitutedVideo } from "../trending/substitution.js";
import { resolveEventContext } from "../trending/thai-events.js";
import type { RankedVideo, TrendingEventContext, TrendingFunnel, TrendingRunRecord, TrendingSchedule } from "../trending/types.js";

const cuts = new WeakMap<Engine, Promise<unknown>>();

interface CutOptions {
  enqueue?: typeof queue.enqueue;
  coverPolicy?: CoverFetchPolicy;
}

function researchProvenance(schedule: TrendingSchedule, run: TrendingRunRecord, video: RankedVideo) {
  const replaced = substitutedVideo(run, video.videoId);
  return {
    rank: video.rank, videoId: video.videoId, metrics: video.metrics, sources: video.sources,
    window: schedule.window, windowHours: schedule.windowHours, country: schedule.country,
    scheduleId: schedule.scheduleId, date: run.date, cutAt: run.cutAt, fallback: video.fallback,
    downstream: schedule.downstream,
    ...(video.authentic ? { authentic: video.authentic } : {}),
    ...(replaced ? { substituteFor: { videoId: replaced.videoId, rank: replaced.rank } } : {}),
  };
}

export async function ensureResearchArtifact(
  control: Engine, day: Engine, schedule: TrendingSchedule, run: TrendingRunRecord, video: RankedVideo,
): Promise<string> {
  const download = run.downloads.find((entry) => entry.videoId === video.videoId)!;
  if (download.artifactId && day.artifacts.get(download.artifactId).ok) return download.artifactId;
  const created = await day.artifacts.create("video", `#${video.rank} ${video.author.handle}`);
  if (!created.ok) throw new Error(created.error.message);
  download.artifactId = created.value.artifactId;
  run.dayBookId = day.book.get().bookId;
  await writeRun(control, run);
  const metadata = await day.metadata.artifacts.write(download.artifactId, "original", { research: researchProvenance(schedule, run, video) });
  if (!metadata.ok) throw new Error(metadata.error.message);
  return download.artifactId;
}

export function recordDownloadOutcome(download: TrendingRunRecord["downloads"][number], job: Job): void {
  if (job.state === "done") {
    download.status = "completed";
    delete download.error;
    delete download.nextRetryAt;
  }
  if (job.state === "failed" || job.state === "aborted") {
    download.status = "failed";
    download.error = job.error?.message ?? "Download failed";
  }
}

export async function recordDownloadRoute(
  day: Engine, download: TrendingRunRecord["downloads"][number], job: Job,
): Promise<void> {
  if (job.state !== "done" && job.state !== "failed" && job.state !== "aborted") return;
  const route = download.artifactId ? await readResearchRoute(day, download.artifactId, job.id) : null;
  if (route) download.via = route.via;
  else delete download.via;
  if (route?.exit) download.exit = route.exit;
  else delete download.exit;
}

export async function enqueueResearchDownload(
  engine: Engine, schedule: TrendingSchedule, run: TrendingRunRecord,
  download: TrendingRunRecord["downloads"][number], enqueue: typeof queue.enqueue = queue.enqueue,
): Promise<void> {
  const video = run.videos.find((entry) => entry.videoId === download.videoId)!;
  const artifact = engine.artifacts.get(download.artifactId!);
  if (!artifact.ok) throw new Error(artifact.error.message);
  const attempt = download.attempts ?? 1;
  const jobId = `trending-download:${schedule.scheduleId}:${run.date}:${video.videoId}:${attempt}`;
  const research = researchProvenance(schedule, run, video);
  const existing = engine.jobs.queue.list({ type: "download_video", artifactId: download.artifactId }).find((job) => job.payload.researchAttempt === attempt);
  const job = existing ?? await enqueue(jobId, {
    type: "download_video", bookId: run.dayBookId, assetId: download.artifactId,
    assetDir: artifact.value.path, url: video.url, exportVideos: false, full: true,
    sourcePrefix: "tiktok", research, researchAttempt: attempt,
    ...(usesFlow(schedule.remake) ? { remakeCandidate: true } : {}),
  });
  download.jobId = jobId;
  download.queueJobId = job.id;
  download.attempts = attempt;
  recordDownloadOutcome(download, job);
  await recordDownloadRoute(engine, download, job);
  if (run.notebookId) {
    const result = await mutateNotebook(engine, run.notebookId, "trending-download", (notebook) => ({
      ...notebook,
      cells: notebook.cells.map((cell) => cell.outputArtifactId === download.artifactId
        && cell.inputs?.trendingScheduleId === schedule.scheduleId ? {
        ...cell, inputs: { ...cell.inputs, sourceOperation: "download_video", sourceUrl: video.url, jobId, research },
      } : cell),
    }));
    if (!result.ok) throw new Error(result.error.message);
  }
}

function excludedVideoIds(engine: Engine, date: string): Set<string> {
  const excluded = remadeVideoIds(engine, date);
  for (const entry of [...readRuns(engine), ...readHistory(engine)]) {
    if (entry.date === date) continue;
    for (const video of entry.videos) excluded.add(video.videoId);
  }
  return excluded;
}

async function cut(
  engine: Engine, books: BookManager, date: string, cutAt: string, options: CutOptions, signal?: AbortSignal,
): Promise<TrendingRunRecord | undefined> {
  const schedule = readSchedule(engine);
  if (!schedule?.enabled) return;
  let run = readRuns(engine).find((entry) => entry.date === date);
  if (run?.completed) return run;
  if (!run) {
    validateRanking(schedule, cutAt);
    const ledgers = cutLedgerDates(schedule, cutAt).map((day) => readLedger(engine, day));
    const sightings = ledgers.flatMap((ledger) => ledger.sightings);
    const sourceDetails = ledgers.map((ledger) => ledger.sourceDetails);
    const eventContext: TrendingEventContext | undefined = resolveEventContext({
      country: schedule.country,
      at: cutAt,
      timezone: schedule.timezone,
      sightings,
      sourceDetails,
      manualFocus: schedule.criteria?.eventFocus,
    });
    let videos: RankedVideo[];
    let runnersUp: RankedVideo[];
    let remakePool: RankedVideo[];
    let funnel: TrendingFunnel | undefined;
    const spare = schedule.substituteFailures ? runnerUpCapacity(schedule.topN) : 0;
    if (schedule.ranking === "authentic") {
      signal?.throwIfAborted();
      const prepared = prepareAuthenticCandidates(sightings, schedule, {
        cutAt,
        exclude: excludedVideoIds(engine, date),
      });
      const judge = getApiKey("OPENAI_API_KEY") && resolveCriteria(schedule, { eventContext }).judgeLimit > 0
        ? await judgeCandidates(engine, schedule, prepared.candidates, { cutAt, signal, coverPolicy: options.coverPolicy, eventContext })
        : undefined;
      signal?.throwIfAborted();
      const ranked = rankAuthentic(prepared.candidates, schedule, judge?.verdicts, {
        seen: prepared.seen,
        screened: prepared.screened,
        checked: judge?.checked ?? 0,
      }, spare);
      videos = ranked.videos;
      runnersUp = ranked.runnersUp;
      remakePool = ranked.remakePool;
      funnel = ranked.funnel;
    } else {
      ({ videos, runnersUp, remakePool } = rankLegacyCut(sightings, schedule, {
        cutAt, fallback: sightings.filter((row) => row.source === "tiktok-creative-center"),
      }, spare));
    }
    run = {
      date,
      cutAt,
      ranking: schedule.ranking,
      ...(funnel ? { funnel } : {}),
      ...(eventContext ? { eventContext } : {}),
      dayBookId: "",
      videos,
      ...(schedule.substituteFailures ? { runnersUp } : {}),
      downloads: videos.map((video) => ({ videoId: video.videoId, status: "pending" })),
      spend: 0,
      errors: [],
    };
    await writeRemakePool(engine, date, remakePool);
    await writeRun(engine, run);
  }
  const record = run;
  const result = await buildDayBook(books, schedule, date, record.videos, {
    cutAt: record.cutAt,
    ranking: record.ranking,
    funnel: record.funnel,
    eventContext: record.eventContext,
    createVideoArtifact: (_rank, video, dayEngine) => ensureResearchArtifact(engine, dayEngine, schedule, record, video),
  });
  record.dayBookId = result.bookId;
  record.notebookId = result.notebookId;
  await writeRun(engine, record);
  const selected = books.get(result.bookId);
  if (!selected.ok) throw new Error(selected.error.message);
  for (const rank of result.ranks) {
    const download = record.downloads.find((entry) => entry.videoId === rank.videoId)!;
    download.artifactId = rank.artifactId;
    await enqueueResearchDownload(selected.value.engine, schedule, record, download, options.enqueue);
    await writeRun(engine, record);
  }
  await syncDayBookDownloads(selected.value.engine, schedule, record);
  record.completed = true;
  record.cutCompletedAt = new Date().toISOString();
  record.errors = [];
  await writeRun(engine, record);
  return record;
}

export async function cutTrending(
  engine: Engine, books: BookManager, date: string, cutAt: string,
  options: CutOptions | typeof queue.enqueue = {}, signal?: AbortSignal,
): Promise<TrendingRunRecord | undefined> {
  const config = typeof options === "function" ? { enqueue: options } : options;
  const next = (cuts.get(engine) ?? Promise.resolve()).then(() => cut(engine, books, date, cutAt, config, signal));
  cuts.set(engine, next.catch(() => {}));
  try {
    return await next;
  } catch (error) {
    const run = readRuns(engine).find((entry) => entry.date === date);
    if (run) {
      const message = error instanceof Error ? error.message : String(error);
      await writeRun(engine, { ...run, errors: [...new Set([...run.errors, message])] });
    }
    await appendDiagnostic(engine, "trending-cut-failed", { error, scheduleId: readSchedule(engine)?.scheduleId });
    throw error;
  }
}

export function registerTrendingCutJob(books: BookManager): void {
  registerJobHandler("trending_cut", async (payload, context) => {
    await cutTrending(activeBookEngine(), books, String(payload.date), String(payload.cutAt), undefined, context.signal);
    return { success: true };
  });
}
