import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { BookManager } from "../../server/src/book-manager.js";
import { enqueueOptions } from "../../server/src/queue.js";
import { trendingResearchDef } from "../../server/src/tools/trending-research.js";
import { getCanonicalCommands } from "../../server/src/tools/commands.js";
import { defaultTrendingSources, omkarSourceAvailability } from "../../server/src/trending/default-sources.js";
import { readRuns, readSchedule, updateLedger, writeRun, writeSourceHealth } from "../../server/src/trending/ledger.js";
import { nextTrendingEvents, trendingCutTime } from "../../server/src/trending/scheduler.js";
import { applyInjectedCommandArgs, parseTrendingCommandArgs } from "../../src/lib/command-registry.js";
import { testBudget } from "../../server/src/test-budget.js";
import { schedule, sighting } from "./trending-fixtures.js";

let root: string;
let books: BookManager;
afterEach(async () => {
  await books?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

async function setup() {
  root = await mkdtemp(join(tmpdir(), "trending-tool-"));
  books = new BookManager({ libraryDir: root });
  return trendingResearchDef(books, {
    now: () => new Date("2026-10-28T03:00:00.000Z"),
    enqueue: async (key, payload) => {
      const selected = books.get(String(payload.bookId));
      if (!selected.ok) throw new Error(selected.error.message);
      return selected.value.engine.jobs.queue.enqueue(enqueueOptions(key, payload)).job;
    },
  });
}

function control() {
  const selected = books.getByName("tiktok-th-research");
  if (!selected.ok) throw new Error(selected.error.message);
  return selected.value;
}

describe("trending_research", () => {
  it("refuses the removed judge criteria, ignores the removed paid options and shows no judge or event context in status", async () => {
    const tool = await setup();
    await tool.handler({ op: "schedule" });
    const before = readSchedule(control().engine);
    for (const criteria of [{ judgeLimit: 0 }, { brief: "Street scenes" }, { eventFocus: "Songkran" }]) {
      expect((await tool.handler({ op: "schedule", criteria })).isError).toBe(true);
    }
    expect(readSchedule(control().engine)).toEqual(before);
    expect((await tool.handler({ op: "schedule", downstream: { transcribe: true }, archive_top_clips: true })).isError).toBeUndefined();
    expect(readSchedule(control().engine)).not.toHaveProperty("downstream");
    expect(readSchedule(control().engine)).not.toHaveProperty("archiveTopClips");
    const status = JSON.parse((await tool.handler({ op: "status" })).content[0].text).schedules[0];
    expect(status).not.toHaveProperty("judge");
    expect(status).not.toHaveProperty("eventContext");
    expect(status.criteria).toEqual({ minViews: 100_000, maxAgeDays: 30, maxDurationSeconds: 60 });
  });

  it("shows whether a research proxy is configured, the last exit check and each download's route", async () => {
    const tool = await setup();
    await tool.handler({ op: "schedule" });
    const status = async () => JSON.parse((await tool.handler({ op: "status" })).content[0].text).schedules[0];
    expect((await status()).exit).toEqual({ configured: false, lastCheck: null });

    const refused = "geo-blocked: c: TikTok shows this post only in its home region (status code 10231, cross_border_violation)";
    const delivered = { checkedAt: "2026-10-27T17:31:04.000Z", ok: true, country: "TH", tried: true };
    const asleep = { checkedAt: "2026-10-27T17:32:10.000Z", ok: false, tried: false, reason: "no answer in 10 s" };
    await writeRun(control().engine, {
      date: "2026-10-28", cutAt: "2026-10-27T17:30:00.000Z", dayBookId: "", videos: [], completed: true, spend: 0, errors: [],
      downloads: [
        { videoId: "a", status: "completed", via: "direct" },
        { videoId: "b", status: "completed", via: "exit", exit: delivered },
        { videoId: "c", status: "failed", error: refused, via: "direct", exit: asleep },
      ],
    });
    try {
      vi.stubEnv("VIDEOBOOK_RESEARCH_PROXY", "http://exit-user:exit-secret@127.0.0.1:18080");
      const configured = await status();
      expect(configured.exit).toEqual({
        configured: true,
        address: "http://127.0.0.1:18080",
        lastCheck: { checkedAt: asleep.checkedAt, ok: false, reason: "no answer in 10 s" },
      });
      expect(JSON.stringify(configured)).not.toContain("exit-secret");
      expect(configured.lastRun.downloads.map(({ videoId, via, exit }: { videoId: string; via?: string; exit?: unknown }) => [videoId, via, exit])).toEqual([
        ["a", "direct", undefined], ["b", "exit", delivered], ["c", "direct", asleep],
      ]);
      vi.stubEnv("VIDEOBOOK_RESEARCH_PROXY", "socks5://127.0.0.1:18080");
      expect((await status()).exit).toMatchObject({
        configured: true,
        address: "(not an http:// address)",
        error: "VIDEOBOOK_RESEARCH_PROXY is not an http:// address; research downloads stay direct",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("creates, updates, lists and disables schedules without losing identity or history", async () => {
    const tool = await setup();
    expect(tool.scope).toBe("global");
    expect(z.object(tool.schema).toJSONSchema().properties?.country).toMatchObject({ type: "string" });
    expect((await tool.handler({ op: "list" })).content[0].text).toBe('{"schedules":[]}');
    expect((await tool.handler({ op: "schedule", country: "th", ranking: "views" })).isError).toBeUndefined();
    const first = readSchedule(control().engine)!;
    expect(first).toMatchObject({
      platform: "tiktok", country: "TH", timezone: "Asia/Bangkok", cutoffLocalTime: "00:30",
      topN: 10, samplesPerDay: 4, window: "trending", windowHours: 24, excludePromoted: true, ranking: "views",
      sources: [{ id: "endless" }, { id: "tiktok-creative-center" }], retentionDays: 30, enabled: true,
    });
    expect(first).not.toHaveProperty("downstream");
    expect(first).not.toHaveProperty("archiveTopClips");
    expect(first).not.toHaveProperty("criteria");
    await tool.handler({ op: "schedule", country: "TH", top_n: 5 });
    expect(readSchedule(control().engine)).toMatchObject({ scheduleId: first.scheduleId, createdAt: first.createdAt, topN: 5, ranking: "views" });
    const listed = JSON.parse((await tool.handler({ op: "list", country: "TH" })).content[0].text);
    expect(listed.schedules).toHaveLength(1);
    await tool.handler({ op: "unschedule", country: "TH" });
    expect(readSchedule(control().engine)?.enabled).toBe(false);
    expect((await tool.handler({ op: "run", country: "TH" })).isError).toBe(true);
    await tool.handler({ op: "schedule", country: "TH", enabled: true });
    expect(books.list()).toHaveLength(1);
    expect(readSchedule(control().engine)?.scheduleId).toBe(first.scheduleId);
  }, testBudget(60_000));

  it("merges only explicit criteria and preserves the authentic ranking across updates", async () => {
    const tool = await setup();
    const initial = { minViews: 75_000, maxDurationSeconds: 90 };
    await tool.handler({ op: "schedule", ranking: "authentic", criteria: initial });
    const { engine } = control();
    expect(readSchedule(engine)).toMatchObject({ ranking: "authentic", criteria: initial });
    await tool.handler({ op: "schedule", criteria: { minViews: 0 } });
    await tool.handler({ op: "schedule", top_n: 3 });
    const overrides = { ...initial, minViews: 0 };
    expect(readSchedule(engine)?.criteria).toEqual(overrides);
    const result = JSON.parse((await tool.handler({ op: "status" })).content[0].text).schedules[0];
    expect(result.schedule.ranking).toBe("authentic");
    expect(result.criteria).toEqual({ ...overrides, maxAgeDays: 30 });
  }, testBudget(60_000));

  it("rejects invalid criteria before changing the stored schedule", async () => {
    const tool = await setup();
    await tool.handler({ op: "schedule", ranking: "authentic", criteria: {} });
    const { engine } = control();
    const before = readSchedule(engine);
    expect(before).not.toHaveProperty("criteria");
    for (const criteria of [
      { minViews: -1 }, { minViews: 0.5 }, { minViews: "1000" },
      { maxAgeDays: 0 }, { maxAgeDays: 366 }, { maxAgeDays: true },
      { maxDurationSeconds: 4 }, { maxDurationSeconds: 601 }, { maxDurationSeconds: null },
      { judgeLimit: 0 }, { brief: "Street scenes" }, "invalid",
    ]) {
      const rejected = await tool.handler({ op: "schedule", ranking: "views", criteria });
      expect(rejected.isError).toBe(true);
      expect(rejected.content[0].text).toContain("criteria");
    }
    expect(readSchedule(engine)).toEqual(before);
  }, testBudget(60_000));

  it("enqueues samples and dated cuts with persisted job IDs and scheduler-compatible keys", async () => {
    const tool = await setup();
    await tool.handler({ op: "schedule", country: "TH" });
    const sample = JSON.parse((await tool.handler({ op: "run", country: "TH" })).content[0].text);
    const cut = JSON.parse((await tool.handler({ op: "run", country: "TH", date: "2026-10-26" })).content[0].text);
    await tool.handler({ op: "run", country: "TH", date: "2026-10-26" });
    const { engine, bookId } = control();
    expect(engine.jobs.queue.list()).toHaveLength(2);
    expect(engine.jobs.queue.get(sample.jobs[0].jobId)?.payload).toMatchObject({ type: "trending_sample", bookId, slot: "2026-10-28T03:00:00.000Z" });
    expect(engine.jobs.queue.get(cut.jobs[0].jobId)?.payload).toMatchObject({ type: "trending_cut", bookId, date: "2026-10-26", cutAt: "2026-10-25T17:30:00.000Z" });
    expect(cut.jobs[0].jobKey).toBe(`trending-cut:${readSchedule(engine)!.scheduleId}:2026-10-26`);
  }, testBudget(60_000));

  it("advances every schedule on request, and settles and retains one cut without a timer", async () => {
    root = await mkdtemp(join(tmpdir(), "trending-tool-"));
    books = new BookManager({ libraryDir: root });
    const waited: Array<{ key: string; payload: Record<string, unknown> }> = [];
    const settleDownloads = async (payload: Record<string, unknown>) => {
      if (payload.type !== "trending_retry") return;
      const engine = control().engine;
      const run = readRuns(engine).find((entry) => entry.date === payload.date)!;
      await writeRun(engine, { ...run, downloads: run.downloads.map((download) => ({ ...download, status: "completed" as const })) });
    };
    const tool = trendingResearchDef(books, {
      now: () => new Date("2026-10-28T03:00:00.000Z"),
      advance: async () => [{ bookId: control().bookId, scheduleId: "th", country: "TH", jobs: ["trending-sample:th:slot"] }],
      enqueueAndWait: async <T>(key: string, payload: Record<string, unknown>): Promise<T> => {
        waited.push({ key, payload });
        await settleDownloads(payload);
        return { success: true } as T;
      },
    });
    expect((await tool.handler({ op: "settle" })).isError).toBe(true);
    await tool.handler({ op: "schedule" });
    const { engine, bookId } = control();
    const scheduleId = readSchedule(engine)!.scheduleId;
    expect(JSON.parse((await tool.handler({ op: "advance" })).content[0].text)).toEqual({
      advanced: [{ bookId, scheduleId: "th", country: "TH", jobs: ["trending-sample:th:slot"] }],
    });
    expect((await tool.handler({ op: "settle" })).content[0].text).toContain("No completed research cut found for TH");
    await writeRun(engine, {
      date: "2026-10-27", cutAt: "2026-10-26T17:30:00.000Z", dayBookId: "day-book", videos: [], spend: 0, errors: [], completed: true,
      downloads: [{ videoId: "a", status: "pending" }, { videoId: "b", status: "completed" }],
    });
    expect(JSON.parse((await tool.handler({ op: "settle" })).content[0].text)).toEqual({
      date: "2026-10-27", dayBookId: "day-book", settled: true, downloads: { completed: 2 },
    });
    expect(waited).toEqual([{
      key: `trending-retry:${scheduleId}:2026-10-27:${Math.floor(Date.parse("2026-10-28T03:00:00.000Z") / 60_000)}`,
      payload: { type: "trending_retry", bookId: "day-book", controlBookId: bookId, date: "2026-10-27" },
    }]);
    // A settled cut asks for no second pass.
    await tool.handler({ op: "settle", date: "2026-10-27" });
    expect(waited).toHaveLength(1);
    const retained = JSON.parse((await tool.handler({ op: "retention" })).content[0].text);
    expect(retained).toMatchObject({ date: "2026-10-28", result: { success: true }, retention: null });
    expect(waited[1]).toEqual({
      key: `trending-retention:${scheduleId}:2026-10-28`, payload: { type: "trending_retention", bookId, date: "2026-10-28" },
    });
  }, testBudget(60_000));

  it("reports ledger counts, source failures and next local runs", async () => {
    const tool = await setup();
    await tool.handler({ op: "schedule", country: "TH" });
    const { engine } = control();
    await updateLedger(engine, "2026-10-28", (ledger) => ({ ...ledger, sightings: [sighting("1"), sighting("2")], completedSlots: ["2026-10-28T00:00:00.000Z"] }));
    await writeSourceHealth(engine, "endless", { lastOk: "2026-10-28T00:00:00.000Z" });
    await writeSourceHealth(engine, "tiktok-creative-center", { lastError: "unavailable" });
    const result = JSON.parse((await tool.handler({ op: "status", country: "TH" })).content[0].text).schedules[0];
    expect(result).toMatchObject({ ledgerDate: "2026-10-28", ledgerCounts: { endless: 2, "tiktok-creative-center": 0 }, lastSample: "2026-10-28T00:00:00.000Z", nextRuns: { sample: "2026-10-28T05:00:00.000Z", cut: "2026-10-28T17:30:00.000Z" }, recentFailures: { sources: [{ source: "tiktok-creative-center", error: "unavailable" }] }, optionalSources: { omkar: "not configured" } });
    expect(result.schedule.sources).toEqual([{ id: "endless" }, { id: "tiktok-creative-center" }]);
    await tool.handler({ op: "unschedule", country: "TH" });
    expect(JSON.parse((await tool.handler({ op: "status" })).content[0].text).schedules[0].nextRuns).toEqual({ sample: null, cut: null });
  }, testBudget(60_000));

  it("returns structured errors for invalid parameters and missing schedules", async () => {
    const tool = await setup();
    for (const input of [
      { op: "schedule", country: "ZZ" }, { op: "schedule", country: "USA" },
      { op: "schedule", country: "US" }, { op: "schedule", country: "TH", timezone: "Not/AZone" },
      { op: "schedule", country: "TH", cutoff_local_time: "24:00" },
      { op: "schedule", country: "TH", samples_per_day: 0 },
      { op: "schedule", country: "TH", top_n: 64 },
      { op: "run", country: "TH", date: "2026-02-30" },
      { op: "run", country: "TH" }, { op: "unschedule", country: "TH" },
    ]) expect((await tool.handler(input)).isError).toBe(true);
    expect(books.list()).toHaveLength(0);
    expect((await tool.handler({ op: "schedule", country: "US", timezone: "America/New_York" })).isError).toBeUndefined();
  }, testBudget(60_000));

  it("uses the scheduler's spring-forward cutoff and dispatches the slash command", () => {
    const dst = { ...schedule, timezone: "America/New_York", cutoffLocalTime: "02:30" };
    expect(trendingCutTime(dst, "2026-03-08")).toBe("2026-03-08T07:00:00.000Z");
    expect(nextTrendingEvents(dst, new Date("2026-03-08T06:59:00.000Z")).cut).toBe("2026-03-08T07:00:00.000Z");
    const command = getCanonicalCommands().find((entry) => entry.command === "/trending")!;
    expect(command.mcpTool).toEqual({ tool: "trending_research", injectParams: { op: "run" } });
    expect(command.params.map((param) => [param.name, param.required])).toEqual([["op", false], ["country", false], ["date", false]]);
    expect(parseTrendingCommandArgs("")).toEqual({ op: "run" });
    expect(parseTrendingCommandArgs("schedule")).toEqual({ op: "schedule" });
    expect(parseTrendingCommandArgs("TH")).toEqual({ op: "run", country: "TH" });
    expect(parseTrendingCommandArgs("th 2026-10-28")).toEqual({ op: "run", country: "TH", date: "2026-10-28" });
    expect(parseTrendingCommandArgs("schedule TH")).toEqual({ op: "schedule", country: "TH" });
    expect(parseTrendingCommandArgs("status")).toEqual({ op: "status" });
    expect(parseTrendingCommandArgs("2026-10-28")).toEqual({ op: "run", date: "2026-10-28" });
    expect(applyInjectedCommandArgs(command, parseTrendingCommandArgs("schedule"))).toEqual({ op: "schedule" });
    expect(applyInjectedCommandArgs(command, parseTrendingCommandArgs("TH"))).toEqual({ op: "run", country: "TH" });
    expect(() => parseTrendingCommandArgs("schedule extra")).toThrow(/Unexpected \/trending argument/);
  });

  it("defaults an omitted schedule to Thailand and keeps list, run, and status on that schedule when another country exists", async () => {
    const tool = await setup();
    const created = JSON.parse((await tool.handler({ op: "schedule" })).content[0].text);
    expect(created.schedule).toMatchObject({ country: "TH", timezone: "Asia/Bangkok", ranking: "authentic" });
    expect(JSON.parse((await tool.handler({ op: "status" })).content[0].text).schedules[0].schedule.country).toBe("TH");
    await tool.handler({ op: "schedule", country: "US", timezone: "America/New_York" });
    const listed = JSON.parse((await tool.handler({ op: "list" })).content[0].text).schedules;
    expect(listed.map((entry: { schedule: { country: string } }) => entry.schedule.country)).toEqual(["TH"]);
    const thailand = JSON.parse((await tool.handler({ op: "run" })).content[0].text);
    expect(thailand.jobs[0].bookId).toBe(control().bookId);
    await tool.handler({ op: "unschedule" });
    expect(readSchedule(control().engine)?.enabled).toBe(false);
    const unitedStates = books.getByName("tiktok-us-research");
    if (!unitedStates.ok) throw new Error(unitedStates.error.message);
    expect(readSchedule(unitedStates.value.engine)?.enabled).toBe(true);
  }, testBudget(60_000));

  it("uses the only schedule for list, run, and status, and still defaults unschedule to Thailand", async () => {
    const tool = await setup();
    await tool.handler({ op: "schedule", country: "US", timezone: "America/New_York" });
    const unitedStates = books.getByName("tiktok-us-research");
    if (!unitedStates.ok) throw new Error(unitedStates.error.message);
    expect(JSON.parse((await tool.handler({ op: "list" })).content[0].text).schedules[0].schedule.country).toBe("US");
    expect(JSON.parse((await tool.handler({ op: "status" })).content[0].text).schedules[0].schedule.country).toBe("US");
    const sample = JSON.parse((await tool.handler({ op: "run" })).content[0].text);
    expect(sample.jobs[0].bookId).toBe(unitedStates.value.bookId);
    expect((await tool.handler({ op: "unschedule" })).isError).toBe(true);
    expect(readSchedule(unitedStates.value.engine)?.enabled).toBe(true);
  }, testBudget(60_000));

  it("adds omkar only when its key and package are both available", () => {
    const free = [{ id: "endless" }, { id: "tiktok-creative-center" }];
    expect(defaultTrendingSources({ apiKey: null, packageInstalled: true })).toEqual(free);
    expect(defaultTrendingSources({ apiKey: "test-omkar", packageInstalled: true })).toEqual(free);
    expect(defaultTrendingSources({ apiKey: "omkar-live", packageInstalled: false })).toEqual(free);
    expect(defaultTrendingSources({ apiKey: "omkar-live", packageInstalled: true })).toEqual([
      ...free, { id: "omkar", options: { categories: ["daily-life", "society", "comedy", "animals"] } },
    ]);
    expect(defaultTrendingSources()).toEqual(free);
    expect(omkarSourceAvailability({ apiKey: null, packageInstalled: true })).toBe("not configured");
    expect(omkarSourceAvailability({ apiKey: "test-omkar", packageInstalled: true })).toBe("not configured");
    expect(omkarSourceAvailability({ apiKey: "omkar-live", packageInstalled: false })).toBe("not installed");
    expect(omkarSourceAvailability({ apiKey: "omkar-live", packageInstalled: true })).toBe("configured");
    expect(omkarSourceAvailability()).toBe("not configured");
  });

  it("shows the Flow2API remake models in status", async () => {
    const tool = trendingResearchDef(books, { now: () => new Date("2026-04-10T03:00:00.000Z") });
    expect((await tool.handler({ op: "schedule", country: "TH" })).isError).toBeUndefined();
    const [row] = JSON.parse((await tool.handler({ op: "status", country: "TH" })).content[0].text).schedules as Array<{
      remake: { flow: { imageModel: string; videoModel: string } };
    }>;
    expect(row.remake.flow).toMatchObject({ imageModel: "flow2api:nano-banana-3", videoModel: "flow2api:omni-1.2-flash" });
  });
});
