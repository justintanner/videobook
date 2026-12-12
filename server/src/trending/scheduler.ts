import type { Engine } from "videobook-engine";
import { logger } from "../logger.js";
import { listBookEngines, queue } from "../queue.js";
import { BOOK_AUTOMATION_PAUSED_KEY } from "videobook-engine";
import { initializeRemakeEnabledAt, localDate, readLedger, readPostScan, readRetention, readRuns, readSchedule, retentionStart } from "./ledger.js";
import { hasPaidRemakeWorkReceipt } from "./remake-spend.js";
import { isPaidAutomaticCut, isRemakeResumable, isRemakeTakeCollected } from "./remake-config.js";
import { awaitsSubstitution, isFinalFailure } from "./substitution.js";
import type { TrendingRunRecord, TrendingSchedule } from "./types.js";

const CUT_WAIT_MS = 20 * 60_000;

function unsettled(
  schedule: TrendingSchedule, run: TrendingRunRecord, download: TrendingRunRecord["downloads"][number], today: boolean,
): boolean {
  return download.status === "pending"
    || (download.status === "completed" && download.error !== undefined)
    || (today && download.status === "failed" && !isFinalFailure(run, download, schedule))
    || (today && awaitsSubstitution(run, download, schedule));
}

export function hasUnsettledDownloads(schedule: TrendingSchedule, run: TrendingRunRecord, now: Date): boolean {
  const today = run.date === localDate(now, schedule.timezone);
  return run.downloads.some((download) => unsettled(schedule, run, download, today));
}

function dueEvents(schedule: TrendingSchedule, from: number, until: number) {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: schedule.timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const [hour, minute] = schedule.cutoffLocalTime.split(":").map(Number);
  const cutoff = hour * 60 + minute;
  const slots = new Set(Array.from({ length: schedule.samplesPerDay }, (_, index) => Math.floor(index * 1440 / schedule.samplesPerDay)));
  const events: { type: "sample" | "cut"; at: string; date: string }[] = [];
  let previousDate = "";
  let cutSeen = false;
  for (let at = Math.floor(from / 86_400_000) * 86_400_000 - 86_400_000; at <= until; at += 60_000) {
    const parts = formatter.formatToParts(at);
    const part = (name: string) => parts.find((entry) => entry.type === name)!.value;
    const date = `${part("year")}-${part("month")}-${part("day")}`;
    const minutes = Number(part("hour")) * 60 + Number(part("minute"));
    if (date !== previousDate) { previousDate = date; cutSeen = false; }
    if (at >= from && slots.has(minutes)) events.push({ type: "sample", at: new Date(at).toISOString(), date });
    if (!cutSeen && minutes >= cutoff) {
      if (at >= from) events.push({ type: "cut", at: new Date(at).toISOString(), date });
      cutSeen = true;
    }
  }
  return events;
}

export function trendingCutTime(schedule: TrendingSchedule, date: string): string {
  const day = Date.parse(date);
  const event = dueEvents(schedule, day - 86_400_000, day + 2 * 86_400_000)
    .find((entry) => entry.type === "cut" && entry.date === date);
  if (!event) throw new Error(`No cutoff exists for local date ${date}`);
  return event.at;
}

export function nextTrendingEvents(schedule: TrendingSchedule, now: Date) {
  const events = dueEvents(schedule, now.getTime() + 1, now.getTime() + 3 * 86_400_000);
  return {
    sample: events.find((event) => event.type === "sample")?.at ?? null,
    cut: events.find((event) => event.type === "cut")?.at ?? null,
  };
}

export function createTrendingScheduler(options: {
  engines?: () => Promise<Engine[]>;
  now?: () => Date;
  enqueueAndWait?: typeof queue.enqueueAndWait;
  enqueue?: typeof queue.enqueue;
} = {}) {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;
  const wait = options.enqueueAndWait ?? queue.enqueueAndWait;
  const enqueue = options.enqueue ?? queue.enqueue;
  const collect = async () => {
    const now = (options.now ?? (() => new Date()))();
    const engines = options.engines
      ? await options.engines()
      : await listBookEngines({ purpose: "trending-scheduler" });
    for (const engine of engines) {
      if (stopped) return;
      const paused = engine.settings.get(BOOK_AUTOMATION_PAUSED_KEY) === true;
      const savedSchedule = readSchedule(engine);
      const schedule = savedSchedule?.remake?.enabled && !savedSchedule.remake.enabledAt
        ? await initializeRemakeEnabledAt(engine, now) : savedSchedule;
      if (!schedule) continue;
      const bookId = engine.book.get().bookId;
      const cursorKey = `trending.scheduler.${schedule.scheduleId}`;
      const cursor = engine.settings.get<string>(cursorKey);
      const from = cursor ? Date.parse(cursor) + 60_000 : Date.parse(schedule.createdAt);
      try {
        const paidDates = new Set<string>();
        for (const run of readRuns(engine)) {
          const remake = run.remake;
          if (!remake || !isRemakeResumable(remake) || !(remake.generationAttempted || remake.keyframe?.attempted || hasPaidRemakeWorkReceipt(engine, schedule.scheduleId, run.date))) continue;
          paidDates.add(run.date);
          if (remake.nextPollAt && Date.parse(remake.nextPollAt) > now.getTime()) continue;
          if (isRemakeTakeCollected(remake) && (paused || !schedule.enabled || !schedule.remake?.enabled)) continue;
          await enqueue(`trending-remake:${schedule.scheduleId}:${run.date}`, { type: "trending_remake", bookId, date: run.date });
        }
        if (paused || !schedule.enabled || (cursor && from > now.getTime())) continue;
        let cutDate: string | undefined;
        for (const event of dueEvents(schedule, from, now.getTime())) {
          if (stopped) return;
          if (event.type === "sample" && !readLedger(engine, event.date).completedSlots.includes(event.at)) {
            await wait(`trending-sample:${schedule.scheduleId}:${event.at}`, { type: "trending_sample", bookId, slot: event.at });
          }
          if (event.type === "cut" && !readRuns(engine).some((run) => run.date === event.date && run.completed)) {
            await wait(`trending-cut:${schedule.scheduleId}:${event.date}`, { type: "trending_cut", bookId, date: event.date, cutAt: event.at }, CUT_WAIT_MS);
          }
          if (event.type === "cut") cutDate = event.date;
        }
        const retained = readRetention(engine)?.lastDate;
        if (cutDate && (!retained || retained < cutDate)) {
          await enqueue(`trending-retention:${schedule.scheduleId}:${cutDate}`, { type: "trending_retention", bookId, date: cutDate });
        }
        const scanned = readPostScan(engine)?.lastDate;
        if (cutDate && (!scanned || scanned < cutDate)) {
          await enqueue(`trending-post-scan:${schedule.scheduleId}:${cutDate}`, { type: "trending_post_scan", bookId, date: cutDate });
        }
        const saved = engine.settings.set(cursorKey, new Date(Math.floor(now.getTime() / 60_000) * 60_000).toISOString());
        if (!saved.ok) throw new Error(saved.error.message);
        const keepFrom = retentionStart(localDate(now, schedule.timezone), schedule.retentionDays);
        const runs = readRuns(engine);
        for (const run of runs) {
          if (keepFrom && run.date < keepFrom) continue;
          if (!run.completed) continue;
          if (hasUnsettledDownloads(schedule, run, now)) {
            await enqueue(`trending-retry:${schedule.scheduleId}:${run.date}:${Math.floor(now.getTime() / 60_000)}`, {
              type: "trending_retry", bookId: run.dayBookId, controlBookId: bookId, date: run.date,
            });
            continue;
          }
          if (!paidDates.has(run.date) && schedule.remake?.enabled && (!run.remake || isRemakeResumable(run.remake)) && isPaidAutomaticCut(schedule, run, runs, now)) {
            await enqueue(`trending-remake:${schedule.scheduleId}:${run.date}`, {
              type: "trending_remake", bookId, date: run.date,
            });
          }
        }
      } catch (error) {
        logger.warn("trending-cut-failed", { bookId, scheduleId: schedule.scheduleId, error });
      }
    }
  };
  const tick = (): Promise<void> => {
    if (running) return running;
    running = collect().finally(() => { running = undefined; });
    return running;
  };
  return {
    tick,
    start(): void {
      if (timer) return;
      stopped = false;
      timer = setInterval(() => { void tick().catch(() => undefined); }, 60_000).unref();
      void tick().catch(() => undefined);
    },
    async stop(): Promise<void> {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = undefined;
      await running;
    },
  };
}

export const trendingScheduler = createTrendingScheduler();

export async function stopTrendingSchedulerAndQueue(): Promise<void> {
  await Promise.all([trendingScheduler.stop(), queue.stop()]);
}
