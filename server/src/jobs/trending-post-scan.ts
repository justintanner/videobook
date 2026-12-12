import type { Engine } from "videobook-engine";
import { activeBookEngine } from "../book-context.js";
import type { BookManager } from "../book-manager.js";
import { appendDiagnostic } from "../diagnostics.js";
import { scanTikTokPosts } from "../posts/tiktok-post-scan.js";
import { registerJobHandler } from "../queue.js";
import { readPostScan, readSchedule, writePostScan } from "../trending/ledger.js";
import type { TrendingPostScanState, TrendingSchedule } from "../trending/types.js";
import { normalizeHandle, readWatermarkConfig } from "../watermark-config.js";

export const MISSING_SCAN_HANDLE = "No TikTok handle to scan: set remake.ownHandle on the schedule or save a TikTok watermark handle on the research book";

export async function postScanHandle(control: Engine, schedule: TrendingSchedule): Promise<string | null> {
  const configured = schedule.remake?.ownHandle ? normalizeHandle(schedule.remake.ownHandle) : null;
  if (configured) return configured;
  const watermark = await readWatermarkConfig(control, "tiktok");
  const saved = watermark.savedHandle ?? watermark.recent[0];
  return saved ? normalizeHandle(saved) : null;
}

export async function scanTrendingPosts(
  control: Engine,
  books: BookManager,
  date: string | undefined,
  signal?: AbortSignal,
): Promise<TrendingPostScanState | undefined> {
  const schedule = readSchedule(control);
  if (!schedule) return undefined;
  const lastRunAt = new Date().toISOString();
  const lastDate = date ?? readPostScan(control)?.lastDate ?? null;
  const handle = await postScanHandle(control, schedule);
  const scan = handle
    ? await scanTikTokPosts(
      (await books.ensureMatching((flags) => flags.hasTikTokPosts && !flags.automationPaused)).map((book) => book.engine),
      handle,
      { bookId: control.book.get().bookId, signal },
    )
    : { handle: null, listed: 0, linked: [], measured: 0, errors: [MISSING_SCAN_HANDLE] };
  const state: TrendingPostScanState = { lastDate, lastRunAt, ...scan };
  await writePostScan(control, state);
  if (handle && state.errors.length > 0) {
    await appendDiagnostic(control, "trending-post-scan-failed", {
      scheduleId: schedule.scheduleId, count: state.errors.length, error: new Error(state.errors[0]),
    });
  }
  return state;
}

export function registerTrendingPostScanJob(books: BookManager): void {
  registerJobHandler("trending_post_scan", async (payload, context) => {
    const date = typeof payload.date === "string" ? payload.date : undefined;
    return { success: true, scan: await scanTrendingPosts(activeBookEngine(), books, date, context.signal) ?? null };
  });
}
