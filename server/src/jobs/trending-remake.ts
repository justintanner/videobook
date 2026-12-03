import type { BookManager } from "../book-manager.js";
import { activeBookEngine } from "../book-context.js";
import { registerJobHandler } from "../queue.js";
import { remakeTrending } from "../trending/remake.js";
import { readRuns, readSchedule } from "../trending/ledger.js";
import { lookupRemakeHistory } from "../trending/remake-history.js";
import { generationReceipt } from "../trending/remake-spend.js";

export function registerTrendingRemakeJob(books: BookManager): void {
  registerJobHandler("trending_remake_history", async (payload, context) => {
    const control = activeBookEngine();
    const date = String(payload.date);
    const schedule = readSchedule(control);
    const run = readRuns(control).find(entry => entry.date === date);
    const receipt = schedule && generationReceipt(control, schedule.scheduleId, date);
    if (!receipt || !run) throw new Error(`No saved HeyGen reservation for ${date}`);
    const day = await books.ensure(run.dayBookId);
    if (!day.ok) throw new Error(day.error.message);
    return lookupRemakeHistory(day.value.engine, receipt.artifactId, receipt.at, run.remake?.providerRequestId, context.signal);
  });
  registerJobHandler("trending_remake", async (payload, context) => {
    const result = await remakeTrending(activeBookEngine(), books, String(payload.date), { automatic: payload.onDemand !== true }, context.signal);
    return { success: true, stage: result?.stage ?? null };
  });
}
