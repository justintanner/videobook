import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Engine } from "videobook-engine";
import { BookManager } from "../../server/src/book-manager.js";
import { classifyDownloadFailure } from "../../server/src/jobs/download-video.js";
import { cutTrending } from "../../server/src/jobs/trending-cut.js";
import { retryTrending } from "../../server/src/jobs/trending-retry.js";
import { configureProviderEndpoints } from "../../server/src/media/endpoints.js";
import { arrangeNotebookRounds } from "../../server/src/notebook-rounds-arrange.js";
import { enqueueOptions } from "../../server/src/queue.js";
import { writeResearchRoute } from "../../server/src/research-exit.js";
import { testBudget } from "../../server/src/test-budget.js";
import { ensureControlBook } from "../../server/src/trending/control-book.js";
import { addDayBookSubstitute, syncDayBookDownloads } from "../../server/src/trending/day-book.js";
import { localDate, readRuns, readSchedule, updateLedger, writeSchedule } from "../../server/src/trending/ledger.js";
import { rankAuthentic, rankLegacyCut, type ScoredCandidate } from "../../server/src/trending/ranking.js";
import { createTrendingScheduler } from "../../server/src/trending/scheduler.js";
import type { Sighting, TrendingDownloadRoute, TrendingRunRecord, TrendingSchedule } from "../../server/src/trending/types.js";
import { candidate, cutAt, schedule, sighting } from "./trending-fixtures.js";
import { closeServer, completedResponse, postTextOf, startServer, type CapturedRequest } from "./trending-judge-fixtures.js";

const GONE = "unavailable: [TikTok] 7710502131408686357: Video not available, status code 10231";
const homeRegionOnly = (videoId: string): string => classifyDownloadFailure(
  `yt-dlp exited with code 1: ${videoId}: Video not available, status code 10231; please report this issue on  https://github.com/yt-dlp/yt-dlp/issues?q= `,
).reason;
const date = localDate(cutAt, schedule.timezone);
const nextDay = new Date(Date.parse(cutAt) + 86_400_000);

let root: string | undefined;
let books: BookManager | undefined;
let server: Server | undefined;
let restoreEndpoints: (() => void) | undefined;

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  restoreEndpoints?.();
  restoreEndpoints = undefined;
  await closeServer(server);
  server = undefined;
  await books?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

async function setup(patch: Partial<TrendingSchedule>) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(cutAt);
  root = await mkdtemp(join(tmpdir(), "trending-substitution-"));
  books = new BookManager({ libraryDir: root });
  return ensureControlBook(books, { ...schedule, sources: [{ id: "fixture" }], topN: 2, ...patch });
}

function enqueue(jobId: string, payload: Record<string, unknown>) {
  const selected = books!.get(String(payload.bookId));
  if (!selected.ok) throw new Error(selected.error.message);
  return Promise.resolve(selected.value.engine.jobs.queue.enqueue(enqueueOptions(jobId, payload)).job);
}

async function seedViews(engine: Engine, ids: string[]) {
  await updateLedger(engine, "2026-10-27", (ledger) => ({
    ...ledger,
    sightings: ids.map((id, index) => sighting(id, { author: { handle: `${id}-handle` }, metrics: { views: 900 - index * 100, likes: 10 } })),
  }));
}

function runOf(control: Engine): TrendingRunRecord {
  return readRuns(control).find((entry) => entry.date === date)!;
}

function dayEngine(run: TrendingRunRecord): Engine {
  const selected = books!.get(run.dayBookId);
  if (!selected.ok) throw new Error(selected.error.message);
  return selected.value.engine;
}

function notebookDoc(day: Engine, run: TrendingRunRecord) {
  const notebook = day.notebooks.read(run.notebookId!);
  if (!notebook.ok) throw new Error(notebook.error.message);
  return notebook.value;
}

function notebookCells(day: Engine, run: TrendingRunRecord) {
  return notebookDoc(day, run).cells;
}

function assertCleanMatch(day: Engine, run: TrendingRunRecord) {
  const doc = notebookDoc(day, run);
  const arranged = arrangeNotebookRounds(doc);
  expect(arranged.ok).toBe(true);
  if (!arranged.ok) return;
  const expected = new Map(arranged.slots.map((slot) => [slot.id, { row: slot.row, column: slot.column }]));
  for (const cell of doc.cells) {
    expect(cell.slot).toEqual(expected.get(cell.id));
  }
}

function summaryOf(day: Engine, run: TrendingRunRecord): string {
  return notebookCells(day, run).find((cell) => cell.inputs?.workflowRole === "trending-summary")!.prompt!;
}

function tableRows(day: Engine, run: TrendingRunRecord): string[][] {
  return summaryOf(day, run).split("\n").filter((line) => /^\| \d/.test(line)).map((line) => line.slice(2, -2).split(" | "));
}

function downloadJobs(day: Engine, videoId: string) {
  return day.jobs.queue.list({ type: "download_video" }).filter((job) => String(job.payload.url).endsWith(`/${videoId}`));
}

async function settle(day: Engine, failures: Record<string, string>) {
  for (let job = day.jobs.queue.dequeue(process.pid, testBudget(60_000)); job; job = day.jobs.queue.dequeue(process.pid, testBudget(60_000))) {
    const message = failures[String(job.payload.url).split("/").at(-1) ?? ""];
    if (message) await day.jobs.queue.fail(job.id, { error: { message }, allowRetry: false });
    else await day.jobs.queue.complete(job.id);
  }
}

async function settleRouted(day: Engine, outcomes: Record<string, { route: TrendingDownloadRoute; failure?: string }>) {
  for (let job = day.jobs.queue.dequeue(process.pid, testBudget(60_000)); job; job = day.jobs.queue.dequeue(process.pid, testBudget(60_000))) {
    const outcome = outcomes[String(job.payload.url).split("/").at(-1) ?? ""];
    if (outcome) await writeResearchRoute(day, String(job.payload.assetId), job.id, outcome.route);
    if (outcome?.failure) await day.jobs.queue.fail(job.id, { error: { message: outcome.failure }, allowRetry: false });
    else await day.jobs.queue.complete(job.id);
  }
}

async function failOnce(control: Engine, day: Engine, videoId: string, message: string, retryAt?: Date) {
  await settle(day, { [videoId]: message });
  if (retryAt) {
    await retryTrending(control, day, date, retryAt, enqueue);
    return;
  }
  const download = runOf(control).downloads.find((entry) => entry.videoId === videoId)!;
  const failedAt = day.jobs.queue.get(download.queueJobId!)!.finishedAt!;
  await retryTrending(control, day, date, new Date(failedAt), enqueue);
  await retryTrending(control, day, date, new Date(failedAt + 600_000), enqueue);
}

async function failThreeTimes(control: Engine, day: Engine, videoId: string, lastRetryAt?: Date) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await failOnce(control, day, videoId, `network: timed out ${attempt}`, attempt === 3 ? lastRetryAt : undefined);
  }
  expect(runOf(control).downloads.find((entry) => entry.videoId === videoId)).toMatchObject({ status: "failed", attempts: 3 });
}

function scheduler(control: Engine) {
  return createTrendingScheduler({
    engines: async () => [control], now: () => new Date(), enqueue,
    enqueueAndWait: async <T>(): Promise<T> => undefined as T,
  });
}

describe("research substitutes for failed downloads", () => {
  it("replaces a pick that fails three times with the next clip in the views order, on the cut's date while enabled", async () => {
    const control = await setup({ substituteFailures: true });
    await seedViews(control.engine, ["a", "b", "c", "d"]);
    const run = (await cutTrending(control.engine, books!, date, cutAt, enqueue))!;
    expect(run.videos.map((video) => video.videoId)).toEqual(["a", "b"]);
    expect(run.runnersUp?.map(({ videoId, rank }) => [videoId, rank])).toEqual([["c", 3], ["d", 4]]);
    const day = dayEngine(run);

    await failThreeTimes(control.engine, day, "b", nextDay);
    expect(runOf(control.engine).substitutions).toBeUndefined();
    await writeSchedule(control.engine, { ...readSchedule(control.engine)!, enabled: false });
    await retryTrending(control.engine, day, date, new Date(), enqueue);
    expect(runOf(control.engine).substitutions).toBeUndefined();
    await writeSchedule(control.engine, { ...readSchedule(control.engine)!, enabled: true });
    await retryTrending(control.engine, day, date, new Date(), enqueue);

    const substituted = runOf(control.engine);
    expect(substituted.substitutions).toEqual([{ videoId: "b", substituteId: "c", at: new Date().toISOString() }]);
    expect(substituted.videos.map(({ videoId, rank }) => [videoId, rank])).toEqual([["a", 1], ["b", 2], ["c", 3]]);
    expect(substituted.runnersUp).toEqual(run.runnersUp);
    const [job] = downloadJobs(day, "c");
    expect(job.payload.research).toMatchObject({ rank: 3, videoId: "c", substituteFor: { videoId: "b", rank: 2 } });
    const download = substituted.downloads.find((entry) => entry.videoId === "c")!;
    const jobId = `trending-download:${schedule.scheduleId}:${date}:c:1`;
    expect(download).toMatchObject({ status: "pending", attempts: 1, queueJobId: job.id, jobId });
    const metadata = await day.metadata.artifacts.read(download.artifactId!, "original");
    expect(metadata.ok && metadata.value).toMatchObject({ research: { substituteFor: { videoId: "b", rank: 2 } } });
    const cells = notebookCells(day, substituted);
    const videoCell = cells.find((cell) => cell.inputs?.workflowRole === "trending-video-3")!;
    expect(videoCell).toMatchObject({ slot: { row: 0, column: 2 }, outputArtifactId: download.artifactId, inputs: { state: "pending", jobId } });
    expect(cells.find((cell) => cell.inputs?.workflowRole === "trending-notes-2")).toBeUndefined();
    expect(cells.find((cell) => cell.inputs?.workflowRole === "trending-summary")?.slot).toEqual({ row: 1, column: 0 });
    expect(cells.find((cell) => cell.inputs?.workflowRole === "trending-notes-1")?.slot).toEqual({ row: 1, column: 1 });
    const substituteNotes = cells.find((cell) => cell.inputs?.workflowRole === "trending-notes-3")!;
    expect(substituteNotes.slot).toEqual({ row: 1, column: 2 });
    expect(substituteNotes.prompt).toContain("Substitute for #2 b-handle, whose download failed.");
    assertCleanMatch(day, substituted);

    const summary = summaryOf(day, substituted);
    expect(summary).toContain("Substitute: #3 c-handle replaces #2 b-handle, whose download failed.");
    expect(summary).toContain("| Download status | Fallback | Why |");
    expect(tableRows(day, substituted).map((row) => [row[0], row[6], row[8]])).toEqual([
      ["1", "completed", ""], ["2", "failed", "Replaced by #3."], ["3", "pending", "Substitute for #2."],
    ]);

    await settle(day, {});
    await retryTrending(control.engine, day, date, new Date(), enqueue);
    const delivered = runOf(control.engine);
    expect(delivered.downloads.filter((entry) => entry.status === "completed").map((entry) => entry.videoId)).toEqual(["a", "c"]);
    expect(tableRows(day, delivered).map((row) => row[6])).toEqual(["completed", "failed", "completed"]);
    expect(downloadJobs(day, "d")).toHaveLength(0);
    const revisions = day.history.revisions(1000).length;
    await retryTrending(control.engine, day, date, new Date(), enqueue);
    expect(day.history.revisions(1000).length).toBe(revisions);
  }, testBudget(90_000));

  it("keeps four runners-up per pick, so both picks arrive when TikTok shows three clips in a row only in their home region", async () => {
    const control = await setup({ substituteFailures: true });
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"];
    await updateLedger(control.engine, "2026-10-27", (ledger) => ({
      ...ledger,
      sightings: ids.map((id, index) => sighting(id, { author: { handle: `${id}-handle` }, metrics: { views: 2_000 - index * 100, likes: 10 } })),
    }));
    const run = (await cutTrending(control.engine, books!, date, cutAt, enqueue))!;
    expect(run.videos.map((video) => video.videoId)).toEqual(["a", "b"]);
    expect(run.runnersUp?.map(({ videoId, rank }) => [videoId, rank])).toEqual(
      ["c", "d", "e", "f", "g", "h", "i", "j"].map((videoId, index) => [videoId, index + 3]),
    );
    const day = dayEngine(run);

    expect(homeRegionOnly("b")).toBe("geo-blocked: b: TikTok shows this post only in its home region (status code 10231, cross_border_violation)");
    for (const refused of ["b", "c", "d"]) await failOnce(control.engine, day, refused, homeRegionOnly(refused));
    await settle(day, {});
    await retryTrending(control.engine, day, date, new Date(), enqueue);

    const final = runOf(control.engine);
    expect(final.substitutions?.map(({ videoId, substituteId }) => [videoId, substituteId])).toEqual([["b", "c"], ["c", "d"], ["d", "e"]]);
    expect(final.downloads.map(({ videoId, status, attempts }) => [videoId, status, attempts])).toEqual([
      ["a", "completed", 1], ["b", "failed", 1], ["c", "failed", 1], ["d", "failed", 1], ["e", "completed", 1],
    ]);
    for (const unused of ["f", "g", "h", "i", "j", "k"]) expect(downloadJobs(day, unused)).toHaveLength(0);
    expect(tableRows(day, final).map((row) => [row[0], row[6], row[8]])).toEqual([
      ["1", "completed", ""],
      ["2", "failed", "Replaced by #3."],
      ["3", "failed", "Substitute for #2. Replaced by #4."],
      ["4", "failed", "Substitute for #3. Replaced by #5."],
      ["5", "completed", "Substitute for #4."],
    ]);
    const finalCells = notebookCells(day, final);
    expect(finalCells.find((cell) => cell.inputs?.workflowRole === "trending-video-2")?.inputs)
      .toMatchObject({ state: "failed", error: homeRegionOnly("b") });
    expect(
      finalCells
        .filter((cell) => typeof cell.inputs?.workflowRole === "string" && cell.inputs.workflowRole.startsWith("trending-notes-"))
        .map((cell) => [cell.inputs?.workflowRole, cell.slot]),
    ).toEqual([
      ["trending-notes-1", { row: 1, column: 1 }],
      ["trending-notes-5", { row: 1, column: 2 }],
    ]);
    assertCleanMatch(day, final);
  }, testBudget(90_000));

  it("completes a refused pick delivered through the exit, records via and uses no runner-up", async () => {
    const control = await setup({ substituteFailures: true });
    await seedViews(control.engine, ["a", "b", "c", "d"]);
    const run = (await cutTrending(control.engine, books!, date, cutAt, enqueue))!;
    const day = dayEngine(run);
    const exit = { checkedAt: cutAt, ok: true, country: "TH", tried: true };

    await settleRouted(day, { a: { route: { via: "direct" } }, b: { route: { via: "exit", exit } } });
    await retryTrending(control.engine, day, date, new Date(), enqueue);

    const final = runOf(control.engine);
    expect(final.downloads.map(({ videoId, status, via, exit: route }) => [videoId, status, via, route])).toEqual([
      ["a", "completed", "direct", undefined], ["b", "completed", "exit", exit],
    ]);
    expect(final.substitutions).toBeUndefined();
    expect(downloadJobs(day, "c")).toHaveLength(0);
    expect(tableRows(day, final).map((row) => [row[0], row[6]])).toEqual([["1", "completed"], ["2", "completed"]]);
  }, testBudget(90_000));

  it("keeps the run record of today's 10231 case when TikTok refuses the posts through the exit as well", async () => {
    const control = await setup({ substituteFailures: true });
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"];
    await updateLedger(control.engine, "2026-10-27", (ledger) => ({
      ...ledger,
      sightings: ids.map((id, index) => sighting(id, { author: { handle: `${id}-handle` }, metrics: { views: 2_000 - index * 100, likes: 10 } })),
    }));
    const run = (await cutTrending(control.engine, books!, date, cutAt, enqueue))!;
    const day = dayEngine(run);
    const refusedThere = (videoId: string) => ({
      via: "exit" as const,
      exit: { checkedAt: cutAt, ok: true, country: "TH", tried: true, reason: homeRegionOnly(videoId) },
    });

    for (const refused of ["b", "c", "d"]) {
      await settleRouted(day, { a: { route: { via: "direct" } }, [refused]: { route: refusedThere(refused), failure: homeRegionOnly(refused) } });
      const download = runOf(control.engine).downloads.find((entry) => entry.videoId === refused)!;
      const failedAt = day.jobs.queue.get(download.queueJobId!)!.finishedAt!;
      await retryTrending(control.engine, day, date, new Date(failedAt), enqueue);
      await retryTrending(control.engine, day, date, new Date(failedAt + 600_000), enqueue);
    }
    await settleRouted(day, { e: { route: { via: "direct" } } });
    await retryTrending(control.engine, day, date, new Date(), enqueue);

    const final = runOf(control.engine);
    expect(final.substitutions?.map(({ videoId, substituteId }) => [videoId, substituteId])).toEqual([["b", "c"], ["c", "d"], ["d", "e"]]);
    expect(final.downloads.map(({ videoId, status, attempts, error }) => [videoId, status, attempts, error])).toEqual([
      ["a", "completed", 1, undefined],
      ["b", "failed", 1, homeRegionOnly("b")],
      ["c", "failed", 1, homeRegionOnly("c")],
      ["d", "failed", 1, homeRegionOnly("d")],
      ["e", "completed", 1, undefined],
    ]);
    expect(final.downloads.map(({ videoId, via, exit }) => [videoId, via, exit])).toEqual([
      ["a", "direct", undefined],
      ["b", "exit", refusedThere("b").exit],
      ["c", "exit", refusedThere("c").exit],
      ["d", "exit", refusedThere("d").exit],
      ["e", "direct", undefined],
    ]);
    for (const unused of ["f", "g", "h", "i", "j", "k"]) expect(downloadJobs(day, unused)).toHaveLength(0);
    expect(tableRows(day, final).map((row) => [row[0], row[6], row[8]])).toEqual([
      ["1", "completed", ""],
      ["2", "failed", "Replaced by #3."],
      ["3", "failed", "Substitute for #2. Replaced by #4."],
      ["4", "failed", "Substitute for #3. Replaced by #5."],
      ["5", "completed", "Substitute for #4."],
    ]);
    const finalCells = notebookCells(day, final);
    expect(finalCells.find((cell) => cell.inputs?.workflowRole === "trending-video-2")?.inputs)
      .toMatchObject({ state: "failed", error: homeRegionOnly("b") });
    expect(
      finalCells
        .filter((cell) => typeof cell.inputs?.workflowRole === "string" && cell.inputs.workflowRole.startsWith("trending-notes-"))
        .map((cell) => [cell.inputs?.workflowRole, cell.slot]),
    ).toEqual([
      ["trending-notes-1", { row: 1, column: 1 }],
      ["trending-notes-5", { row: 1, column: 2 }],
    ]);
    assertCleanMatch(day, final);
  }, testBudget(90_000));

  it("keeps today's retries and day book when substitute_failures is off", async () => {
    const control = await setup({ substituteFailures: false });
    await seedViews(control.engine, ["a", "b", "c"]);
    const run = (await cutTrending(control.engine, books!, date, cutAt, enqueue))!;
    expect("runnersUp" in run).toBe(false);
    const day = dayEngine(run);

    await failOnce(control.engine, day, "b", GONE);
    expect(downloadJobs(day, "b")).toHaveLength(2);
    expect(runOf(control.engine).downloads.find((entry) => entry.videoId === "b")).toMatchObject({ status: "pending", attempts: 2 });
    await failOnce(control.engine, day, "b", GONE);
    await failOnce(control.engine, day, "b", GONE);
    expect(downloadJobs(day, "b")).toHaveLength(3);

    await writeSchedule(control.engine, { ...readSchedule(control.engine)!, substituteFailures: true });
    vi.setSystemTime(Date.parse(cutAt) + 3_600_000);
    const tick = scheduler(control.engine);
    await tick.tick();
    await tick.stop();
    expect(day.jobs.queue.list({ type: "trending_retry" })).toHaveLength(0);
    await retryTrending(control.engine, day, date, new Date(), enqueue);

    const final = runOf(control.engine);
    expect("substitutions" in final).toBe(false);
    expect(final.videos.map((video) => video.videoId)).toEqual(["a", "b"]);
    expect(downloadJobs(day, "c")).toHaveLength(0);
    const summary = summaryOf(day, final);
    expect(summary).not.toContain("Substitute");
    expect(summary).not.toContain("runner-up");
    expect(summary).toContain("| Rank | Handle | Views | Likes | Posted | Sources | Download status | Fallback |\n");
    expect(tableRows(day, final).map((row) => row[6])).toEqual(["completed", "failed"]);
  }, testBudget(90_000));

  it("keeps all three attempts and says so in the day book when no eligible runner-up is left", async () => {
    const control = await setup({ substituteFailures: true });
    await seedViews(control.engine, ["a", "b"]);
    const run = (await cutTrending(control.engine, books!, date, cutAt, enqueue))!;
    expect(run.runnersUp).toEqual([]);
    const day = dayEngine(run);

    await failOnce(control.engine, day, "b", GONE);
    expect(downloadJobs(day, "b")).toHaveLength(2);
    expect(runOf(control.engine).substitutions).toBeUndefined();
    await failOnce(control.engine, day, "b", GONE);
    await failOnce(control.engine, day, "b", GONE);
    expect(downloadJobs(day, "b")).toHaveLength(3);
    const final = runOf(control.engine);
    expect(final.substitutions).toEqual([{ videoId: "b", at: expect.any(String) }]);
    expect(final.downloads.find((entry) => entry.videoId === "b")).toMatchObject({ status: "failed", attempts: 3, error: GONE });
    expect(summaryOf(day, final)).toContain("No eligible runner-up left to replace #2 b-handle, whose download failed.");
    expect(tableRows(day, final).map((row) => [row[6], row[8]])).toEqual([["completed", ""], ["failed", "No runner-up left."]]);
    expect(notebookCells(day, final).find((cell) => cell.inputs?.workflowRole === "trending-notes-2")).toBeDefined();

    vi.setSystemTime(Date.parse(cutAt) + 3_600_000);
    const tick = scheduler(control.engine);
    await tick.tick();
    await tick.stop();
    expect(day.jobs.queue.list({ type: "trending_retry" })).toHaveLength(0);
  }, testBudget(60_000));

  it("wakes the retry job for a final failure once substitution is switched back on the same day", async () => {
    const control = await setup({ substituteFailures: true, topN: 1 });
    await seedViews(control.engine, ["a", "b"]);
    const run = (await cutTrending(control.engine, books!, date, cutAt, enqueue))!;
    const day = dayEngine(run);
    await writeSchedule(control.engine, { ...readSchedule(control.engine)!, substituteFailures: false });
    await failThreeTimes(control.engine, day, "a");
    expect(runOf(control.engine).substitutions).toBeUndefined();

    const tick = scheduler(control.engine);
    vi.setSystemTime(Date.parse(cutAt) + 3_600_000);
    await tick.tick();
    expect(day.jobs.queue.list({ type: "trending_retry" })).toHaveLength(0);
    await writeSchedule(control.engine, { ...readSchedule(control.engine)!, substituteFailures: true });
    vi.setSystemTime(Date.parse(cutAt) + 3_660_000);
    await tick.tick();
    await tick.stop();
    const [retry] = day.jobs.queue.list({ type: "trending_retry" });
    expect(retry?.payload).toEqual({ type: "trending_retry", bookId: run.dayBookId, controlBookId: control.bookId, date });
    await retryTrending(control.engine, day, date, new Date(), enqueue);
    expect(runOf(control.engine).substitutions).toEqual([{ videoId: "a", substituteId: "b", at: new Date().toISOString() }]);
    expect(downloadJobs(day, "b")).toHaveLength(1);
  }, testBudget(90_000));

  it("substitutes only checked runners-up that fit the brief in an authentic run", async () => {
    vi.stubEnv("OPENAI_API_KEY", "offline-openai-key");
    const fits = new Map([["c-best", 10], ["a-good", 7], ["b-low", 5]]);
    const local = await startServer(async (request, response) => {
      if (request.url === "/cover.png") {
        response.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([137, 80, 78, 71]));
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const post: CapturedRequest = JSON.parse(Buffer.concat(chunks).toString());
      const id = /^caption: (.+)$/m.exec(postTextOf(post))?.[1] ?? "";
      const fit = fits.get(id);
      const text = fit === undefined ? "invalid JSON" : JSON.stringify({ kind: "candid", fit, why: `${id} in one take` });
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(completedResponse(text)));
    });
    server = local.server;
    restoreEndpoints = configureProviderEndpoints({ openaiBaseURL: `${local.baseURL}/v1` });
    const control = await setup({ ranking: "authentic", topN: 1, substituteFailures: true, criteria: { judgeLimit: 4 } });
    await updateLedger(control.engine, "2026-10-27", (ledger) => ({
      ...ledger,
      sightings: ["a-good", "b-low", "c-best", "d-fails", "e-unchecked"].map((id): Sighting => sighting(id, {
        caption: id, author: { handle: `${id}-handle` }, originRegion: "TH", durationSeconds: 18, kind: "video",
        aiGenerated: false, isAd: false, coverUrl: `${local.baseURL}/cover.png`,
        metrics: { views: 500_000, likes: 50_000, shares: 10_000, saves: 2_000, comments: 250 },
      })),
    }));
    const options = { enqueue, coverPolicy: { allowHttp: true, allowPrivateHosts: true } };
    const run = (await cutTrending(control.engine, books!, date, cutAt, options))!;
    expect(run.funnel).toMatchObject({ candidates: 5, checked: 4, fit: 2 });
    expect(run.videos.map((video) => video.videoId)).toEqual(["c-best"]);
    expect(run.runnersUp?.map((video) => [video.videoId, video.rank, video.authentic?.verdict?.fit])).toEqual([["a-good", 2, 7]]);
    const day = dayEngine(run);

    await failOnce(control.engine, day, "c-best", GONE);
    expect(downloadJobs(day, "c-best")).toHaveLength(1);
    expect(runOf(control.engine).substitutions).toEqual([{ videoId: "c-best", substituteId: "a-good", at: expect.any(String) }]);

    await failThreeTimes(control.engine, day, "a-good");
    const final = runOf(control.engine);
    expect(final.videos.map((video) => video.videoId)).toEqual(["c-best", "a-good"]);
    expect(final.substitutions?.map(({ videoId, substituteId }) => [videoId, substituteId])).toEqual([["c-best", "a-good"], ["a-good", undefined]]);
    for (const unchecked of ["b-low", "d-fails", "e-unchecked"]) expect(downloadJobs(day, unchecked)).toHaveLength(0);
    const summary = summaryOf(day, final);
    expect(summary).toContain("Substitute: #2 a-good-handle replaces #1 c-best-handle, whose download failed.");
    expect(summary).toContain("No eligible runner-up left to replace #2 a-good-handle, whose download failed.");
    expect(tableRows(day, final).map((row) => [row[6], row[10]])).toEqual([
      ["failed", "Replaced by #2. c-best in one take"],
      ["failed", "Substitute for #1. No runner-up left. a-good in one take"],
    ]);
    expect(notebookCells(day, final).find((cell) => cell.inputs?.workflowRole === "trending-notes-1")).toBeUndefined();
    expect(notebookCells(day, final).find((cell) => cell.inputs?.workflowRole === "trending-notes-2")?.slot).toEqual({ row: 1, column: 1 });
    assertCleanMatch(day, final);
  }, testBudget(90_000));

  it("removes replaced notes and shifts notes below a new clip row without collisions when topN is 8", async () => {
    const control = await setup({ substituteFailures: true, topN: 8 });
    const ids = Array.from({ length: 12 }, (_, index) => `clip-${String(index + 1).padStart(2, "0")}`);
    await updateLedger(control.engine, "2026-10-27", (ledger) => ({
      ...ledger,
      sightings: ids.map((id, index) => sighting(id, {
        author: { handle: `${id}-handle` },
        metrics: { views: 5_000 - index * 100, likes: 10 },
      })),
    }));
    const run = (await cutTrending(control.engine, books!, date, cutAt, enqueue))!;
    const day = dayEngine(run);

    await settle(day, {
      "clip-02": homeRegionOnly("clip-02"),
      "clip-03": homeRegionOnly("clip-03"),
    });
    await retryTrending(control.engine, day, date, new Date(), enqueue);
    await settle(day, {});
    await retryTrending(control.engine, day, date, new Date(), enqueue);

    const final = runOf(control.engine);
    expect(final.substitutions?.map(({ videoId, substituteId }) => [videoId, substituteId])).toEqual([
      ["clip-02", "clip-09"],
      ["clip-03", "clip-10"],
    ]);
    const cells = notebookCells(day, final);
    expect(cells.find((cell) => cell.inputs?.workflowRole === "trending-notes-2")).toBeUndefined();
    expect(cells.find((cell) => cell.inputs?.workflowRole === "trending-notes-3")).toBeUndefined();
    expect(cells.find((cell) => cell.inputs?.workflowRole === "trending-video-9")?.slot).toEqual({ row: 1, column: 0 });
    expect(cells.find((cell) => cell.inputs?.workflowRole === "trending-video-10")?.slot).toEqual({ row: 1, column: 1 });
    expect(cells.find((cell) => cell.inputs?.workflowRole === "trending-summary")?.slot).toEqual({ row: 2, column: 0 });
    expect(
      cells
        .filter((cell) => typeof cell.inputs?.workflowRole === "string" && cell.inputs.workflowRole.startsWith("trending-notes-"))
        .map((cell) => [cell.inputs?.workflowRole, cell.slot]),
    ).toEqual([
      ["trending-notes-1", { row: 2, column: 1 }],
      ["trending-notes-4", { row: 2, column: 2 }],
      ["trending-notes-5", { row: 2, column: 3 }],
      ["trending-notes-6", { row: 2, column: 4 }],
      ["trending-notes-7", { row: 2, column: 5 }],
      ["trending-notes-8", { row: 2, column: 6 }],
      ["trending-notes-9", { row: 2, column: 7 }],
      ["trending-notes-10", { row: 3, column: 0 }],
    ]);
    assertCleanMatch(day, final);

    const summary = summaryOf(day, final);
    expect(summary).toContain("Substitute: #9 clip-09-handle replaces #2 clip-02-handle, whose download failed.");
    expect(summary).toContain("Substitute: #10 clip-10-handle replaces #3 clip-03-handle, whose download failed.");
    expect(tableRows(day, final).filter((row) => row[0] === "2" || row[0] === "3").map((row) => [row[0], row[6], row[8]])).toEqual([
      ["2", "failed", "Replaced by #9."],
      ["3", "failed", "Replaced by #10."],
    ]);
  }, testBudget(90_000));

  it("preserves user cells during substitution, stays idempotent on repeat calls, and leaves existing leftover notes untouched on sync", async () => {
    const control = await setup({ substituteFailures: true, topN: 2 });
    await seedViews(control.engine, ["a", "b", "c"]);
    const run = (await cutTrending(control.engine, books!, date, cutAt, enqueue))!;
    const day = dayEngine(run);
    const activeSchedule = readSchedule(control.engine)!;

    const initial = notebookDoc(day, run);
    const generator = day.notebooks.createCell({
      type: "generate_video",
      label: "User stage",
      slot: { row: 1, column: 0 },
      prompt: "Animate @video1",
    });
    const userNote = day.notebooks.createCell({
      type: "prompt",
      label: "User note",
      slot: { row: 2, column: 3 },
      prompt: "Keep me",
    });
    const shiftedCells = initial.cells.map((cell) =>
      cell.slot.row >= 1 ? { ...cell, slot: { row: cell.slot.row + 1, column: cell.slot.column } } : cell);
    const video1 = shiftedCells.find((cell) => cell.inputs?.workflowRole === "trending-video-1")!;
    const wroteUserEdit = await day.notebooks.write({
      ...initial,
      cells: [...shiftedCells, generator, userNote],
      edges: [...initial.edges, day.notebooks.createEdge({ source: video1.id, target: generator.id, targetInput: "video" })],
    });
    expect(wroteUserEdit.ok).toBe(true);

    await failOnce(control.engine, day, "b", homeRegionOnly("b"));
    const substituted = runOf(control.engine);
    const afterFirst = notebookDoc(day, substituted);
    expect(afterFirst.cells.find((cell) => cell.inputs?.workflowRole === "trending-notes-2")).toBeUndefined();
    expect(afterFirst.cells.find((cell) => cell.id === generator.id)?.slot).toEqual({ row: 1, column: 0 });
    expect(afterFirst.cells.find((cell) => cell.id === userNote.id)?.slot).toEqual({ row: 2, column: 3 });
    expect(afterFirst.cells.find((cell) => cell.inputs?.workflowRole === "trending-summary")?.slot).toEqual({ row: 2, column: 0 });
    expect(afterFirst.cells.find((cell) => cell.inputs?.workflowRole === "trending-notes-1")?.slot).toEqual({ row: 2, column: 1 });
    expect(afterFirst.cells.find((cell) => cell.inputs?.workflowRole === "trending-notes-3")?.slot).toEqual({ row: 2, column: 2 });

    const subVideo = substituted.videos.find((entry) => entry.videoId === "c")!;
    const replacedVideo = substituted.videos.find((entry) => entry.videoId === "b")!;
    const subArtifactId = substituted.downloads.find((entry) => entry.videoId === "c")!.artifactId!;
    const video3IdBefore = afterFirst.cells.find((cell) => cell.inputs?.workflowRole === "trending-video-3")!.id;
    const notes3IdBefore = afterFirst.cells.find((cell) => cell.inputs?.workflowRole === "trending-notes-3")!.id;
    await addDayBookSubstitute(day, activeSchedule, substituted, subVideo, replacedVideo, subArtifactId);
    const afterRepeat = notebookDoc(day, substituted);
    expect(afterRepeat.cells.find((cell) => cell.inputs?.workflowRole === "trending-video-3")?.id).toBe(video3IdBefore);
    expect(afterRepeat.cells.find((cell) => cell.inputs?.workflowRole === "trending-notes-3")?.id).toBe(notes3IdBefore);
    expect(afterRepeat.cells.find((cell) => cell.inputs?.workflowRole === "trending-notes-2")).toBeUndefined();

    const legacyNotes = day.notebooks.createCell({
      type: "prompt",
      label: "#2 notes",
      slot: { row: 4, column: 0 },
      prompt: "Legacy pre-fix notes",
      inputs: { trendingScheduleId: activeSchedule.scheduleId, workflowRole: "trending-notes-2" },
    });
    const wroteLegacy = await day.notebooks.write({
      ...afterRepeat,
      cells: [...afterRepeat.cells, legacyNotes],
    });
    expect(wroteLegacy.ok).toBe(true);
    await syncDayBookDownloads(day, activeSchedule, substituted);
    expect(notebookCells(day, substituted).find((cell) => cell.id === legacyNotes.id)?.prompt).toBe("Legacy pre-fix notes");
  }, testBudget(90_000));
});

describe("runner-up ranking", () => {
  it("continues the views order past topN, through the fallback tier", () => {
    const sightings = [sighting("w1", { metrics: { views: 500, likes: 1 } }), sighting("w2", { metrics: { views: 400, likes: 1 } }),
      sighting("old", { observedAt: "2026-10-26T12:00:00.000Z", metrics: { views: 900, likes: 1 } })];
    const fallback = [sighting("cc", { source: "tiktok-creative-center", observedAt: "2026-10-25T00:00:00.000Z", metrics: { views: 9_000, likes: 0 } })];
    const ranked = rankLegacyCut(sightings, { ...schedule, topN: 1 }, { cutAt, fallback }, 3);
    expect(ranked.videos.map(({ videoId, rank }) => [videoId, rank])).toEqual([["w1", 1]]);
    expect(ranked.runnersUp.map(({ videoId, rank, fallback: isFallback }) => [videoId, rank, isFallback]))
      .toEqual([["w2", 2, false], ["old", 3, false], ["cc", 4, true]]);
    expect(rankLegacyCut(sightings, { ...schedule, topN: 1 }, { cutAt, fallback }, 0).runnersUp).toEqual([]);
  });

  it("keeps only checked candidates as authentic runners-up", () => {
    const scored = (videoId: string, organic: number): ScoredCandidate => ({ ...candidate(videoId), organic });
    const candidates = [scored("unchecked", 0.9), scored("fit", 0.5), scored("pick", 0.4), scored("low", 0.8)];
    const authentic = { ...schedule, ranking: "authentic" as const, topN: 1 };
    const verdicts = new Map([
      ["pick", { kind: "candid" as const, fit: 9, why: "pick", cover: true }],
      ["fit", { kind: "candid" as const, fit: 6, why: "fit", cover: true }],
      ["low", { kind: "staged" as const, fit: 5, why: "low", cover: true }],
    ]);
    const ranked = rankAuthentic(candidates, authentic, verdicts, {}, 2);
    expect(ranked.videos.map((video) => video.videoId)).toEqual(["pick"]);
    expect(ranked.runnersUp.map(({ videoId, rank }) => [videoId, rank])).toEqual([["fit", 2]]);
    expect(rankAuthentic(candidates, authentic, new Map(), {}, 2).runnersUp).toEqual([]);
  });
});
