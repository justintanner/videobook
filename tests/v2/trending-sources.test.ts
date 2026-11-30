import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BookManager } from "../../server/src/book-manager.js";
import { withBookContext } from "../../server/src/book-context.js";
import { flushHarCaptures } from "../../server/src/har-capture.js";
import { harDirectory } from "../../server/src/har-settings.js";
import { sampleTrending } from "../../server/src/jobs/trending-sample.js";
import { cutTrending } from "../../server/src/jobs/trending-cut.js";
import { enqueueOptions } from "../../server/src/queue.js";
import { testBudget } from "../../server/src/test-budget.js";
import { ensureControlBook } from "../../server/src/trending/control-book.js";
import { readLedger, readSourceHealth } from "../../server/src/trending/ledger.js";
import { rankVideos } from "../../server/src/trending/ranking.js";
import { endlessSource } from "../../server/src/trending/sources/endless.js";
import { tiktokCreativeCenterSource } from "../../server/src/trending/sources/tiktok-creative-center.js";
import { cutAt, schedule, sighting } from "./trending-fixtures.js";

const fixtures = new URL("./fixtures/trending/", import.meta.url);
let server: Server;
let baseURL: string;
let root: string;
let books: BookManager | undefined;
let status: number;
let headers: Record<string, string>;
let responses: Record<string, string>;
let recorded: boolean;
let now: number;
let requests: URL[];
let home: string | undefined;
let capture: string | undefined;
const signal = new AbortController().signal;
const input = { country: "TH", window: "trending" as const, limit: 10 };
const previousHealth = { lastOk: "2026-10-20T12:00:00.000Z", lastCapturedAt: "2026-10-20T00:00:00.000Z" };

function endlessSnapshot(videos: unknown[]) {
  return JSON.stringify({ region: "TH", captured_at: cutAt, videos, longest: [], sounds: ["song"], hashtags: [] });
}

function creativeList(entityInfos?: unknown[]) {
  return JSON.stringify({ BaseResp: { StatusCode: 0 }, entityInfos });
}

function creativeRow(id: string) {
  return { itemInfo: { itemID: id, createTime: 1792454400 }, itemAuthorInfo: { handlerName: "thai" },
    itemMetrics: { videoViews: 1200, videoViewsLifeTime: 2500 } };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "trending-sources-"));
  home = process.env.VIDEOBOOK_HOME;
  capture = process.env.VIDEOBOOK_HAR_CAPTURE;
  process.env.VIDEOBOOK_HOME = root;
  process.env.VIDEOBOOK_HAR_CAPTURE = "off";
  status = 200;
  headers = {};
  recorded = false;
  now = Date.parse(cutAt);
  requests = [];
  responses = Object.fromEntries(await Promise.all([
    ...["endless-th", "creative-overview", "creative-th", "creative-th-organic"].flatMap((name) => [name, `recorded-${name}`]),
    "recorded-endless-th-covers",
  ].map(async (name) => [name, await readFile(new URL(`${name}.json`, fixtures), "utf8")])));
  server = createServer((request, response) => {
    const url = new URL(request.url!, "http://localhost");
    requests.push(url);
    response.writeHead(status, { "content-type": "application/json", ...headers });
    if (status !== 200) { response.end('{"message":"try later"}'); return; }
    const name = url.pathname.includes("/social/") ? "endless-th" : url.pathname.endsWith("Overview") ? "creative-overview"
      : url.searchParams.get("organicOnly") === "true" ? "creative-th-organic" : "creative-th";
    response.end(responses[recorded ? `recorded-${name}` : name]);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener");
  baseURL = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await flushHarCaptures();
  await books?.close();
  books = undefined;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (home === undefined) delete process.env.VIDEOBOOK_HOME; else process.env.VIDEOBOOK_HOME = home;
  if (capture === undefined) delete process.env.VIDEOBOOK_HAR_CAPTURE; else process.env.VIDEOBOOK_HAR_CAPTURE = capture;
  await rm(root, { recursive: true, force: true });
});

function sources() {
  return new Map([
    ["endless", endlessSource({ baseURL, now: () => now })],
    ["tiktok-creative-center", tiktokCreativeCenterSource({ baseURL, now: () => now })],
  ]);
}

describe("public trending source adapters", () => {
  it("accepts sanitized Thailand responses recorded by apicity on 2026-10-28", async () => {
    recorded = true;
    const registry = sources();
    const endless = await registry.get("endless")!.sample(input, { signal });
    const creative = await registry.get("tiktok-creative-center")!.sample(input, { signal });
    expect(endless?.sightings).toHaveLength(30);
    expect(endless?.sightings[0]).toMatchObject({ videoId: "7683122683768343829", metrics: { views: 124237747 } });
    expect(creative?.sightings).toHaveLength(4);
    expect(creative?.sightings[0]).toMatchObject({ videoId: "7698250766473071893", isAd: true });
    expect(creative?.sightings.some((row) => !row.isAd)).toBe(true);
  });

  it("normalizes Endless and requests every supported country slug once", async () => {
    const source = endlessSource({ baseURL });
    const snapshot = await source.sample(input, { signal });
    expect(snapshot?.sightings[0]).toMatchObject({ videoId: "7569000000000000001", originRegion: "TH", metrics: { views: 12000, likes: 200 }, author: { handle: "thai" }, isAd: false });
    expect(snapshot?.sightings[1]).toMatchObject({
      isAd: true, author: { handle: "" }, metrics: { likes: 0, comments: undefined },
      music: { title: "Promoted music", author: undefined },
    });
    expect(snapshot?.details?.longest).toHaveLength(1);
    const countries = "AR BR CA CL CO DO EG ID JP MY MX PE PH SA TH TR GB US VE VN".split(" ");
    for (const country of countries) expect(await source.sample({ ...input, country }, { signal })).toBeDefined();
    expect(new Set(requests.map((url) => url.pathname)).size).toBe(20);
    expect(requests.at(-1)?.pathname).toMatch(/\/vietnam$/);
    expect(await source.sample({ ...input, country: "XX" }, { signal })).toBeUndefined();
    expect(source.health().lastError).toContain("does not support");
  });

  it.each([429, 503])("backs off HTTP %s across source recreation and recovers", async (code) => {
    const source = endlessSource({ baseURL, now: () => now });
    status = code;
    headers = { "Retry-After": "120" };
    expect(await source.sample(input, { signal })).toBeUndefined();
    const previousHealth = source.health();
    expect(previousHealth.retryAfter).toBe("2026-10-28T00:02:00.000Z");
    const resumed = endlessSource({ baseURL, now: () => now });
    expect(await resumed.sample(input, { signal, previousHealth })).toBeUndefined();
    expect(requests).toHaveLength(1);
    now += 120_000;
    status = 200;
    headers = {};
    expect(await resumed.sample(input, { signal, previousHealth })).toBeDefined();
    expect(resumed.health().lastError).toBeUndefined();
  });

  it("honors an exhausted successful rate limit and rejects a malformed Endless response", async () => {
    const source = endlessSource({ baseURL, now: () => now });
    headers = { "RateLimit-Remaining": "0", "RateLimit-Reset": "300" };
    expect(await source.sample(input, { signal })).toBeDefined();
    expect(await source.sample(input, { signal })).toBeUndefined();
    expect(requests).toHaveLength(1);
    now += 300_000;
    headers = {};
    responses["endless-th"] = "{}";
    expect(await source.sample(input, { signal })).toBeUndefined();
    expect(source.health().lastError).toContain("schema mismatch");
  });

  it("preserves large TikTok IDs and uses weekly views, lifetime views and the organic list", async () => {
    const source = tiktokCreativeCenterSource({ baseURL });
    const snapshot = await source.sample(input, { signal });
    expect(requests).toHaveLength(3);
    expect(Object.fromEntries(requests[1].searchParams)).toMatchObject({ countryCode: "TH", periodDimension: "3", orderByMetric: "1", organicOnly: "false", periodEndTimestamp: "1792886400" });
    expect(requests[2].searchParams.get("organicOnly")).toBe("true");
    expect(snapshot?.sightings[0]).toMatchObject({ videoId: "7569000000000000001", author: { id: "7569000000000000999", followers: 1000 }, windowViews: 9000, metrics: { views: 12000 }, isAd: false, fallback: true });
    expect(snapshot?.sightings[0].url).toBe("https://www.tiktok.com/@thai/video/7569000000000000001");
    expect(snapshot?.sightings[2]).toMatchObject({
      isAd: true, author: { handle: "brand", id: undefined, nickname: undefined, followers: undefined },
    });
  });

  it("keeps the Endless ranks and rate limit when some videos lack required fields", async () => {
    const source = endlessSource({ baseURL, now: () => now });
    const video = { id: "1", url: "https://www.tiktok.com/@thai/video/1", created_at: cutAt, play_count: 1200 };
    responses["endless-th"] = endlessSnapshot([video, { ...video, play_count: null }, null, { ...video, id: "4" }]);
    headers = { "RateLimit-Remaining": "0", "RateLimit-Reset": "300" };
    const snapshot = await source.sample(input, { signal, previousHealth });
    expect(snapshot?.sightings.map((row) => [row.videoId, row.sourceRank])).toEqual([["1", 1], ["4", 4]]);
    expect(snapshot?.details?.sounds).toEqual(["song"]);
    expect(source.health()).toMatchObject({
      lastOk: cutAt, lastCapturedAt: cutAt, retryAfter: "2026-10-28T00:05:00.000Z",
      lastError: expect.stringMatching(/dropped 2 rows.*videos\[1\]\.play_count.*expected number/i),
    });
    const resumed = endlessSource({ baseURL, now: () => now });
    expect(await resumed.sample(input, { signal, previousHealth: source.health() })).toBeUndefined();
    expect(requests).toHaveLength(1);
  });

  it("preserves the last Endless success for all-invalid videos and accepts an empty list", async () => {
    const source = endlessSource({ baseURL, now: () => now });
    responses["endless-th"] = endlessSnapshot([{}]);
    expect(await source.sample(input, { signal, previousHealth })).toBeUndefined();
    expect(source.health()).toMatchObject({ ...previousHealth, lastError: expect.stringMatching(/dropped 1 row.*videos\[0\]\.id/) });
    responses["endless-th"] = endlessSnapshot([]);
    expect((await source.sample(input, { signal, previousHealth: source.health() }))?.sightings).toEqual([]);
    expect(source.health()).toMatchObject({ lastOk: cutAt, lastCapturedAt: cutAt });
    expect(source.health().lastError).toBeUndefined();
  });

  it("uses the original Creative Center ranks and compares valid rows to the complete set of organic IDs", async () => {
    const source = tiktokCreativeCenterSource({ baseURL, now: () => now });
    responses["creative-th"] = creativeList([creativeRow("1"), { ...creativeRow("2"), itemMetrics: {} }, creativeRow("3")]);
    responses["creative-th-organic"] = creativeList([{ itemInfo: { itemID: "3" } }]);
    const snapshot = await source.sample(input, { signal, previousHealth });
    expect(snapshot?.sightings.map((row) => [row.videoId, row.sourceRank, row.isAd])).toEqual([["1", 1, true], ["3", 3, false]]);
    expect(source.health()).toMatchObject({ lastOk: cutAt, lastCapturedAt: snapshot?.capturedAt,
      lastError: expect.stringMatching(/all content: dropped 1 row.*entityInfos\[1\]\.itemMetrics\.videoViews/) });
  });

  it("uses only confirmed organic fallback clips and preserves primary clips when an organic ID is unreadable", async () => {
    const source = tiktokCreativeCenterSource({ baseURL, now: () => now });
    responses["creative-th"] = creativeList([creativeRow("1"), null, creativeRow("3"), creativeRow("4")]);
    responses["creative-th-organic"] = creativeList([{ itemInfo: { itemID: "3" } }, { itemInfo: { itemID: "bad" } }, {}]);
    const snapshot = await source.sample(input, { signal, previousHealth });
    const fallback = snapshot?.sightings ?? [];
    expect(fallback.map((row) => [row.videoId, row.sourceRank, row.isAd, row.fallback])).toEqual([["3", 3, false, true]]);
    expect(rankVideos([sighting("1"), ...fallback], schedule, { cutAt, fallback }).map((row) => [row.videoId, row.fallback]))
      .toEqual([["1", false], ["3", true]]);
    expect(source.health()).toMatchObject({ lastOk: cutAt, lastCapturedAt: snapshot?.capturedAt,
      lastError: expect.stringMatching(/all content: dropped 1 row.*organic content: dropped 2 rows.*entityInfos\[1\]\.itemInfo\.itemID.*withheld 2/) });
  });

  it.each(["creative-th", "creative-th-organic"])("keeps the previous success when every %s row is unusable", async (list) => {
    const source = tiktokCreativeCenterSource({ baseURL, now: () => now });
    responses[list] = creativeList([{}]);
    expect(await source.sample(input, { signal, previousHealth })).toBeUndefined();
    expect(source.health()).toMatchObject({ ...previousHealth, lastError: expect.stringMatching(/dropped 1 row.*entityInfos\[0\]\.itemInfo/) });
    expect(requests).toHaveLength(list === "creative-th" ? 2 : 3);
  });

  it("treats a successful Creative Center list with no entries as empty", async () => {
    const source = tiktokCreativeCenterSource({ baseURL, now: () => now });
    responses["creative-th-organic"] = creativeList();
    expect((await source.sample(input, { signal }))?.sightings.map((row) => row.isAd)).toEqual([true, true, true]);
    responses["creative-th"] = creativeList([]);
    expect((await source.sample(input, { signal }))?.sightings).toEqual([]);
    expect(source.health().lastOk).toBe(cutAt);
    expect(source.health().lastError).toBeUndefined();
  });

  it.each(["creative-overview", "creative-th", "creative-th-organic"])("disables a mismatched Creative Center %s response for this sample", async (path) => {
    const source = tiktokCreativeCenterSource({ baseURL });
    responses[path] = JSON.stringify({ BaseResp: { StatusCode: 0 }, entityInfos: {} });
    expect(await source.sample(input, { signal })).toBeUndefined();
    expect(source.health().lastError).toContain("disabled for this sample: response schema mismatch");
    expect(requests).toHaveLength(["creative-overview", "creative-th", "creative-th-organic"].indexOf(path) + 1);
  });

  it("cuts the remaining source when Creative Center has no usable schema", async () => {
    books = new BookManager({ libraryDir: join(root, "books") });
    const control = await ensureControlBook(books, { ...schedule, topN: 2 });
    responses["creative-th"] = JSON.stringify({ BaseResp: { StatusCode: 0 }, entityInfos: {} });
    await sampleTrending(control.engine, cutAt, signal, sources());
    expect(readSourceHealth(control.engine)["tiktok-creative-center"].lastError).toContain("schema mismatch");
    const run = await cutTrending(control.engine, books, "2026-10-28", cutAt, async (id, payload) => {
      const selected = books!.get(String(payload.bookId));
      if (!selected.ok) throw new Error(selected.error.message);
      return selected.value.engine.jobs.queue.enqueue(enqueueOptions(id, payload)).job;
    });
    expect(run?.videos.map((row) => row.videoId)).toEqual(["7569000000000000001"]);
    expect(run?.completed).toBe(true);
  }, testBudget(60_000));

  it("persists snapshots, captures HAR, deduplicates, and cuts primary then weekly fallback", async () => {
    books = new BookManager({ libraryDir: join(root, "books") });
    const control = await ensureControlBook(books, { ...schedule, topN: 2 });
    const registry = sources();
    process.env.VIDEOBOOK_HAR_CAPTURE = "all";
    await withBookContext({ bookId: control.bookId, engine: control.engine }, () => sampleTrending(control.engine, cutAt, signal, registry));
    await sampleTrending(control.engine, "2026-10-28T06:00:00.000Z", signal, registry);
    expect(readLedger(control.engine, "2026-10-28").sightings).toHaveLength(2);
    expect(readLedger(control.engine, "2026-10-28").sourceDetails?.endless.sounds).toHaveLength(1);
    await flushHarCaptures();
    const index = (await readFile(join(harDirectory(), "index.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { provider: string });
    expect(new Set(index.map((row) => row.provider))).toEqual(new Set(["endless", "tiktok-creative-center"]));
    const run = await cutTrending(control.engine, books, "2026-10-28", cutAt, async (id, payload) => {
      const selected = books!.get(String(payload.bookId));
      if (!selected.ok) throw new Error(selected.error.message);
      return selected.value.engine.jobs.queue.enqueue(enqueueOptions(id, payload)).job;
    });
    expect(run?.videos.map((row) => [row.videoId, row.fallback])).toEqual([["7569000000000000001", false], ["7569000000000000003", true]]);
    expect(run?.videos[0].sources).toEqual(["endless", "tiktok-creative-center"]);
    expect(run?.downloads).toHaveLength(2);
    responses["creative-overview"] = JSON.stringify({ BaseResp: { StatusCode: 0 } });
    await sampleTrending(control.engine, "2026-10-28T12:00:00.000Z", signal, registry);
    expect(readSourceHealth(control.engine)["tiktok-creative-center"].lastError).toContain("schema mismatch");
    expect(readSourceHealth(control.engine).endless.lastError).toBeUndefined();
  }, testBudget(90_000));

  it("maps Endless durationSeconds, coverUrl and feed from the recorded cover fixture without music.original", async () => {
    responses["endless-th"] = responses["recorded-endless-th-covers"];
    const registry = sources();
    const endless = await registry.get("endless")!.sample(input, { signal });
    expect(endless?.sightings).toHaveLength(30);
    for (const row of endless?.sightings ?? []) {
      expect(typeof row.durationSeconds).toBe("number");
      expect(row.durationSeconds).toBeGreaterThanOrEqual(0);
      expect(row.coverUrl).toMatch(/^https:\/\/cdn\.endless\.software\/public-trends\/tiktok\/.+\.webp$/);
      expect(row.feed).toBe("trending");
      expect(row.music && "original" in row.music).toBe(false);
    }

    responses["endless-th"] = JSON.stringify({
      region: "thailand",
      captured_at: "2026-10-27T23:00:00.000Z",
      videos: [
        {
          id: "7569000000000000010",
          url: "https://www.tiktok.com/@thai/video/7569000000000000010",
          created_at: "2026-10-20T00:00:00Z",
          play_count: 5000,
          duration_seconds: "not-a-number",
          cover_url: "not-a-url",
          music: { id: "1", title: "Track", original: false },
        },
        {
          id: "7569000000000000011",
          url: "https://www.tiktok.com/@thai/video/7569000000000000011",
          created_at: "2026-10-20T00:00:00Z",
          play_count: 4000,
          duration_seconds: null,
          cover_url: null,
        },
        {
          id: "7569000000000000012",
          url: "https://www.tiktok.com/@thai/video/7569000000000000012",
          created_at: "2026-10-20T00:00:00Z",
          play_count: 3000,
          duration_seconds: 0,
          cover_url: "https://cdn.endless.software/public-trends/tiktok/7569000000000000012.webp",
        },
      ],
      longest: [],
      sounds: [],
      hashtags: [],
    });
    const tolerant = await registry.get("endless")!.sample(input, { signal });
    expect(tolerant?.sightings).toHaveLength(3);
    expect(tolerant?.sightings[0].durationSeconds).toBeUndefined();
    expect(tolerant?.sightings[0].coverUrl).toBeUndefined();
    expect(tolerant?.sightings[0].music && "original" in tolerant.sightings[0].music).toBe(false);
    expect(tolerant?.sightings[1].durationSeconds).toBeUndefined();
    expect(tolerant?.sightings[1].coverUrl).toBeUndefined();
    expect(tolerant?.sightings[2]).toMatchObject({
      durationSeconds: 0,
      coverUrl: "https://cdn.endless.software/public-trends/tiktok/7569000000000000012.webp",
      feed: "trending",
    });

    books = new BookManager({ libraryDir: join(root, "books") });
    responses["endless-th"] = responses["recorded-endless-th-covers"];
    const control = await ensureControlBook(books, {
      ...schedule,
      sources: [{ id: "endless" }],
    });
    await sampleTrending(control.engine, "2026-11-27T07:00:00.000Z", signal, registry);
    const ledger = readLedger(control.engine, "2026-11-27");
    expect(ledger.sightings).toHaveLength(30);
    expect(ledger.sightings[0]).toMatchObject({
      durationSeconds: expect.any(Number),
      coverUrl: expect.stringMatching(/^https:\/\/cdn\.endless\.software\//),
      feed: "trending",
    });
    expect(ledger.sightings.every((row) => !(row.music && "original" in row.music))).toBe(true);
  }, testBudget(60_000));
});
