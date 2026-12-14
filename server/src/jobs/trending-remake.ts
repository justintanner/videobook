import type { BookManager } from "../book-manager.js";
import { activeBookEngine } from "../book-context.js";
import { registerJobHandler } from "../queue.js";
import { remakeTrending } from "../trending/remake.js";

export function registerTrendingRemakeJob(books: BookManager): void {
  registerJobHandler("trending_remake", async (payload, context) => {
    const result = await remakeTrending(
      activeBookEngine(),
      books,
      String(payload.date),
      { automatic: payload.onDemand !== true },
      context.signal,
    );
    return { success: true, stage: result?.stage ?? null };
  });
}
