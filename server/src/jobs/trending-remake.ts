import type { BookManager } from "../book-manager.js";
import { activeBookEngine } from "../book-context.js";
import { registerJobHandler } from "../queue.js";
import { remakeTrending } from "../trending/remake.js";
import { readRuns, readSchedule } from "../trending/ledger.js";
import { HEYGEN_R2V_MODEL, isRemakeModelId } from "../trending/remake-config.js";
import { lookupRemakeHistory } from "../trending/remake-history.js";
import { generationReceipt } from "../trending/remake-spend.js";

export function registerTrendingRemakeJob(books: BookManager): void {
  registerJobHandler("trending_remake_history", async (payload, context) => {
    const control = activeBookEngine();
    const date = String(payload.date);
    const schedule = readSchedule(control);
    const run = readRuns(control).find((entry) => entry.date === date);
    const receipt = schedule && generationReceipt(control, schedule.scheduleId, date, HEYGEN_R2V_MODEL);
    if (!receipt || !run) throw new Error(`No saved HeyGen reservation for ${date}`);
    const day = await books.ensure(run.dayBookId);
    if (!day.ok) throw new Error(day.error.message);
    const expectedId = run.remake?.takes?.find((take) => take.model === HEYGEN_R2V_MODEL)?.providerRequestId
      ?? run.remake?.providerRequestId;
    return lookupRemakeHistory(day.value.engine, receipt.artifactId, receipt.at, expectedId, context.signal);
  });
  registerJobHandler("trending_remake", async (payload, context) => {
    const rawFinish = typeof payload.finishModel === "string" ? payload.finishModel : undefined;
    if (rawFinish !== undefined && !isRemakeModelId(rawFinish)) {
      throw new Error(`Unsupported finishModel: ${rawFinish}`);
    }
    const result = await remakeTrending(
      activeBookEngine(),
      books,
      String(payload.date),
      {
        automatic: payload.onDemand !== true,
        ...(rawFinish ? { finishModel: rawFinish } : {}),
      },
      context.signal,
    );
    return { success: true, stage: result?.stage ?? null };
  });
}
