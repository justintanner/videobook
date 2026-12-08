import type { Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BookManager } from "../../server/src/book-manager.js";
import { cutTrending } from "../../server/src/jobs/trending-cut.js";
import { configureProviderEndpoints } from "../../server/src/media/endpoints.js";
import { enqueueOptions } from "../../server/src/queue.js";
import { testBudget } from "../../server/src/test-budget.js";
import { resolveCriteria } from "../../server/src/trending/authenticity.js";
import { ensureControlBook } from "../../server/src/trending/control-book.js";
import { updateLedger } from "../../server/src/trending/ledger.js";
import {
  extractLiveTrendingSignals,
  formatEventContextSummary,
  resolveEventContext,
  resolveThaiCalendarEvents,
} from "../../server/src/trending/thai-events.js";
import type { TrendingSchedule } from "../../server/src/trending/types.js";
import { schedule as baseSchedule, sighting } from "./trending-fixtures.js";
import { closeServer, completedResponse, startServer, type CapturedRequest } from "./trending-judge-fixtures.js";

describe("Thai holiday and big-event research focus", () => {
  describe("Thai calendar resolution", () => {
    it("tracks approaching, current, recent, and expired Songkran windows", () => {
      const approaching = resolveThaiCalendarEvents("2026-03-28");
      expect(approaching.find((event) => event.id === "songkran")).toMatchObject({
        status: "approaching",
        daysUntil: 16,
        startDate: "2026-04-13",
        endDate: "2026-04-15",
      });

      const current = resolveThaiCalendarEvents("2026-04-14");
      expect(current[0]).toMatchObject({ id: "songkran", status: "current", daysUntil: 0 });

      const recent = resolveThaiCalendarEvents("2026-04-17");
      expect(recent.find((event) => event.id === "songkran")).toMatchObject({ status: "recent", daysUntil: -2 });

      const expired = resolveThaiCalendarEvents("2026-04-20");
      expect(expired.find((event) => event.id === "songkran")).toBeUndefined();
    });

    it("resolves lunar festivals, Children's Day, and year-boundary New Year wrap", () => {
      expect(resolveThaiCalendarEvents("2026-11-18").find((event) => event.id === "loy-krathong")).toMatchObject({
        status: "approaching",
        startDate: "2026-11-24",
        daysUntil: 6,
      });
      expect(resolveThaiCalendarEvents("2026-02-10").find((event) => event.id === "chinese-new-year")).toMatchObject({
        status: "approaching",
        startDate: "2026-02-17",
      });
      expect(resolveThaiCalendarEvents("2026-01-10").find((event) => event.id === "childrens-day")).toMatchObject({
        status: "current",
        startDate: "2026-01-10",
      });
      const december = resolveThaiCalendarEvents("2026-12-15");
      expect(december.map((event) => event.id)).toContain("christmas");
      expect(december.map((event) => event.id)).toContain("new-year-countdown");
      expect(december.find((event) => event.id === "new-year")).toMatchObject({
        startDate: "2027-01-01",
        status: "approaching",
        daysUntil: 17,
      });
    });

    it("returns an empty holiday list and quiet-week fallback guidance when no holiday is within 21 days", () => {
      const quiet = resolveEventContext({
        country: "TH",
        at: "2026-06-20T05:00:00.000Z",
        timezone: "Asia/Bangkok",
      });
      expect(quiet?.calendarEvents).toEqual([]);
      expect(formatEventContextSummary(quiet)).toContain("quiet period");
      const criteria = resolveCriteria({ ...baseSchedule, country: "TH" }, { eventContext: quiet });
      expect(criteria.brief).toContain("No major Thai calendar holiday falls within 21 days");
      expect(criteria.brief).toContain("fallback");
    });
  });

  describe("live trending signal extraction", () => {
    it("extracts topical Thai hashtags from captions and Endless details while filtering generic boilerplate", () => {
      const rows = [
        sighting("v1", { caption: "บรรยากาศ #สงกรานต์2569 #fyp #ฟีด #น้ำท่วมเชียงใหม่", metrics: { views: 800_000, likes: 50_000 } }),
        sighting("v2", { caption: "เล่นน้ำถนนข้าวสาร #สงกรานต์2569 #viral #thailand #bkk", metrics: { views: 500_000, likes: 40_000 } }),
        sighting("v3", { caption: "ช่วยน้ำท่วม #น้ำท่วมเชียงใหม่ #ขึ้นฟีด #เทรนด์วันนี้ #uniqueonce", metrics: { views: 300_000, likes: 20_000 } }),
      ];
      const details = [{
        endless: {
          capturedAt: "2026-04-14T00:00:00.000Z",
          longest: [],
          sounds: [],
          hashtags: [{ name: "ข้าวสาร" }, "#fyp", "วันไหลพัทยา"],
        },
      }];
      const signals = extractLiveTrendingSignals(rows, details);
      expect(signals).toContain("#สงกรานต์2569");
      expect(signals).toContain("#น้ำท่วมเชียงใหม่");
      expect(signals).toContain("#ข้าวสาร");
      expect(signals).toContain("#วันไหลพัทยา");
      expect(signals).not.toContain("#fyp");
      expect(signals).not.toContain("#viral");
      expect(signals).not.toContain("#ฟีด");
      expect(signals).not.toContain("#uniqueonce");
    });
  });

  describe("authentic cut integration with Thai holiday and live signals", () => {
    let dir: string;
    let books: BookManager;
    let openaiServer: Server;
    let restoreEndpoints: () => void = () => undefined;
    const captured: CapturedRequest[] = [];

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "trending-thai-events-"));
      books = new BookManager({ libraryDir: dir });
      captured.length = 0;
      const openai = await startServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as CapturedRequest;
          captured.push(body);
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify(completedResponse(JSON.stringify({
            kind: "candid",
            fit: 9,
            why: "Realistic Songkran street water festival footage in Bangkok.",
          }))));
        });
      });
      openaiServer = openai.server;
      restoreEndpoints = configureProviderEndpoints({ openaiBaseURL: openai.baseURL });
      vi.stubEnv("OPENAI_API_KEY", "offline-openai-thai-events-key");
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      restoreEndpoints();
      await closeServer(openaiServer);
      await books.close();
      await rm(dir, { recursive: true, force: true });
    });

    it("passes Thai holiday calendar, live trending signals, and manual eventFocus to the judge and day book summary", async () => {
      const schedule: TrendingSchedule = {
        ...baseSchedule,
        country: "TH",
        ranking: "authentic",
        topN: 2,
        criteria: { eventFocus: "Silom and Khaosan Songkran street scenes" },
      };
      const control = await ensureControlBook(books, schedule);
      const cutDate = "2026-04-13";
      const cutAt = "2026-04-12T17:30:00.000Z";
      await updateLedger(control.engine, "2026-04-12", (ledger) => ({
        ...ledger,
        sightings: [
          sighting("songkran-1", {
            observedAt: "2026-04-12T12:00:00.000Z",
            createdAt: "2026-04-12T06:00:00.000Z",
            caption: "สงกรานต์สีลมคนแน่นมาก #สงกรานต์2569 #สีลม",
            metrics: { views: 600_000, likes: 45_000, shares: 8_000 },
          }),
          sighting("songkran-2", {
            observedAt: "2026-04-12T13:00:00.000Z",
            createdAt: "2026-04-12T07:00:00.000Z",
            caption: "สาดน้ำถนนข้าวสาร #สงกรานต์2569 #ข้าวสาร",
            metrics: { views: 450_000, likes: 30_000, shares: 5_000 },
          }),
        ],
        sourceDetails: {
          endless: {
            capturedAt: "2026-04-12T13:00:00.000Z",
            longest: [],
            sounds: [],
            hashtags: [{ name: "วันไหล" }],
          },
        },
      }));

      const enqueue = (jobId: string, payload: Record<string, unknown>) => {
        const selected = books.get(String(payload.bookId));
        if (!selected.ok) throw new Error(selected.error.message);
        return Promise.resolve(selected.value.engine.jobs.queue.enqueue(enqueueOptions(jobId, payload)).job);
      };

      const run = (await cutTrending(control.engine, books, cutDate, cutAt, { enqueue }))!;
      expect(run.completed).toBe(true);
      expect(run.eventContext).toMatchObject({
        localDate: "2026-04-13",
        manualFocus: "Silom and Khaosan Songkran street scenes",
      });
      expect(run.eventContext?.calendarEvents.some((event) => event.id === "songkran" && event.status === "current")).toBe(true);
      expect(run.eventContext?.liveSignals).toContain("#สงกรานต์2569");
      expect(run.eventContext?.liveSignals).toContain("#วันไหล");

      expect(captured).toHaveLength(2);
      const instructions = String(captured[0]?.instructions ?? "");
      expect(instructions).toContain("Songkran (Thai New Year)");
      expect(instructions).toContain("Silom and Khaosan Songkran street scenes");
      expect(instructions).toContain("#สงกรานต์2569");
      expect(instructions).toContain("#วันไหล");

      const day = books.get(run.dayBookId);
      if (!day.ok) throw new Error(day.error.message);
      const notebook = day.value.engine.notebooks.read(run.notebookId!);
      if (!notebook.ok) throw new Error(notebook.error.message);
      const summary = notebook.value.cells.find((cell) => cell.inputs?.workflowRole === "trending-summary");
      expect(summary?.prompt).toContain("Event focus (2026-04-13):");
      expect(summary?.prompt).toContain("Songkran (Thai New Year) (now)");
      expect(summary?.prompt).toContain("#สงกรานต์2569");
    }, testBudget(60_000));
  });
});
