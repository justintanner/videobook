import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BOOK_AUTOMATION_PAUSED_KEY, type Engine, type NotebookCell, type NotebookDocument } from "videobook-engine";
import { BookManager, type ManagedBook } from "../../server/src/book-manager.js";
import { MISSING_SCAN_HANDLE, scanTrendingPosts } from "../../server/src/jobs/trending-post-scan.js";
import { createPost, freezePostOutbound, getPost, linkPost } from "../../server/src/posts/post-store.js";
import { captionHeadline, matchTikTokPosts, parseTikTokProfile } from "../../server/src/posts/tiktok-post-scan.js";
import type { TikTokProfileVideo } from "../../server/src/posts/tiktok-post-scan.js";
import { trendingResearchDef } from "../../server/src/tools/trending-research.js";
import { ensureControlBook } from "../../server/src/trending/control-book.js";
import { readPostScan, writePostScan } from "../../server/src/trending/ledger.js";
import { createTrendingScheduler } from "../../server/src/trending/scheduler.js";
import type { TrendingSchedule } from "../../server/src/trending/types.js";
import { recordHandle } from "../../server/src/watermark-config.js";
import { testBudget } from "../../server/src/test-budget.js";
import { schedule } from "./trending-fixtures.js";

const IMPERSONATE_TARGETS = [
  "[info] Available impersonate targets",
  "Client          OS           Source",
  "--------------------------------------",
  "Chrome-136      Macos-15     curl_cffi",
  "",
].join("\n");

const FAKE_YTDLP_SCRIPT = [
  `#!${process.execPath}`,
  "const fs = require(\"node:fs\");",
  "const path = require(\"node:path\");",
  "const config = JSON.parse(fs.readFileSync(path.join(__dirname, \"config.json\"), \"utf8\"));",
  "const args = process.argv.slice(2);",
  "const step = args.includes(\"--list-impersonate-targets\") ? \"probe\" : \"info\";",
  "fs.appendFileSync(path.join(__dirname, \"calls.jsonl\"), JSON.stringify({ step, args }) + \"\\n\");",
  "if (step === \"probe\") { process.stdout.write(config.targets); process.exit(0); }",
  "if (config.error) { process.stderr.write(\"ERROR: \" + config.error + \"\\n\"); process.exit(1); }",
  "process.stdout.write(JSON.stringify(config.profile) + \"\\n\");",
  "",
].join("\n");

interface ProfileEntry {
  id: string;
  description: string;
  timestamp: number;
  view_count?: number;
  like_count?: number;
  comment_count?: number;
  repost_count?: number;
  save_count?: number;
}

let root: string;
let books: BookManager;
let previousPath: string | undefined;
let previousCookies: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "trending-post-scan-"));
  books = new BookManager({ libraryDir: join(root, "library") });
  previousPath = process.env.VIDEOBOOK_YTDLP_PATH;
  previousCookies = process.env.VIDEOBOOK_YTDLP_COOKIES;
  delete process.env.VIDEOBOOK_YTDLP_COOKIES;
});

afterEach(async () => {
  restoreEnv("VIDEOBOOK_YTDLP_PATH", previousPath);
  restoreEnv("VIDEOBOOK_YTDLP_COOKIES", previousCookies);
  await books?.close();
  await rm(root, { recursive: true, force: true });
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function value<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

async function fakeYtdlp(config: { entries?: ProfileEntry[]; error?: string }): Promise<string> {
  const directory = await mkdtemp(join(root, "yt-dlp-"));
  await writeFile(join(directory, "config.json"), JSON.stringify({
    targets: IMPERSONATE_TARGETS,
    ...(config.error ? { error: config.error } : {}),
    profile: { _type: "playlist", id: "MS4wLjABAAAA", entries: config.entries ?? [] },
  }));
  const path = join(directory, "yt-dlp");
  await writeFile(path, FAKE_YTDLP_SCRIPT);
  await chmod(path, 0o755);
  process.env.VIDEOBOOK_YTDLP_PATH = path;
  return directory;
}

async function profileCalls(directory: string): Promise<string[][]> {
  const log = await readFile(join(directory, "calls.jsonl"), "utf8").catch(() => "");
  return log.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { step: string; args: string[] })
    .filter((call) => call.step === "info").map((call) => call.args);
}

async function control(patch: Partial<TrendingSchedule> = { remake: { enabled: false, ownHandle: "creator" } }): Promise<ManagedBook> {
  return ensureControlBook(books, { ...schedule, ...patch });
}

async function postBook(name: string): Promise<{ engine: Engine; notebook: NotebookDocument; source: NotebookCell }> {
  const created = value(await books.create(name));
  const engine = value(books.get(created.bookId)).engine;
  const notebook = value(await engine.notebooks.create("Remake"));
  const artifact = value(await engine.artifacts.create("video", "Finished remake"));
  value(await engine.files.write(artifact.artifactId, "original.mp4", Buffer.from("finished clip")));
  const source = engine.notebooks.createCell({ type: "video", slot: { row: 3, column: 1 }, outputArtifactId: artifact.artifactId, label: "Finished" });
  value(await engine.notebooks.write({ ...notebook, cells: [source] }));
  return { engine, notebook: value(engine.notebooks.read(notebook.id)), source };
}

async function deliveredPost(book: { engine: Engine; notebook: NotebookDocument; source: NotebookCell }, caption: string, account?: string) {
  const post = await createPost(book.engine, { notebookId: book.notebook.id, sourceCellId: book.source.id, platform: "tiktok", caption, ...(account ? { account } : {}) });
  await freezePostOutbound(book.engine, post.id);
  return getPost(book.engine, post.id);
}

function seconds(iso: string): number {
  return Math.floor(Date.parse(iso) / 1000);
}

describe("TikTok post matching", () => {
  it("compares the caption text before the first hashtag", () => {
    expect(captionHeadline("แบกตัวเงินตัวทอง 🦎💪\n\n#fyp #bkk #ตัวเงินตัวทอง")).toBe(captionHeadline("แบกตัวเงินตัวทอง 🦎💪 #fyp #bkk #monitorlizard"));
    expect(captionHeadline("🚨ระวังฝรั่ง!! 👀🔥\n\n#fyp #bkk")).toBe(captionHeadline("🚨ระวังฝรั่ง!! 👀🔥#fyp #bkk "));
    expect(captionHeadline("Wanna Meow\n\n#cat")).toBe("wanna meow");
    expect(captionHeadline("กัปตันแจ็ค 🏴\u200d☠️🌊")).toBe(captionHeadline("กัปตันแจ็ค 🏴☠️🌊"));
    expect(captionHeadline("☔️ ฝรั่งกางร่ม")).toBe(captionHeadline("☔ ฝรั่งกางร่ม"));
    expect(captionHeadline("#fyp #bkk")).toBe("");
  });

  it("pairs each delivered post with the matching video published closest to its delivery", () => {
    const video = (id: string, description: string, postedAt: string): TikTokProfileVideo => ({ id, url: `https://www.tiktok.com/@creator/video/${id}`, description, postedAt, values: {} });
    const posts = [
      { postId: "first", caption: "Same joke\n\n#fyp", createdAt: "2026-12-01T00:00:00.000Z", deliveredAt: "2026-12-01T01:00:00.000Z" },
      { postId: "second", caption: "Same joke\n\n#bkk", createdAt: "2026-12-03T00:00:00.000Z", deliveredAt: "2026-12-03T01:00:00.000Z" },
      { postId: "tags", caption: "#fyp", createdAt: "2026-12-01T00:00:00.000Z", deliveredAt: "2026-12-01T01:00:00.000Z" },
      { postId: "late", caption: "Old caption", createdAt: "2026-12-05T00:00:00.000Z", deliveredAt: "2026-12-05T00:10:00.000Z" },
    ];
    const videos = [
      video("3", "Same joke #fyp", "2026-12-03T01:20:00.000Z"),
      video("1", "Same joke #fyp", "2026-12-01T01:05:00.000Z"),
      video("4", "#fyp", "2026-12-01T01:01:00.000Z"),
      video("5", "Old caption #fyp", "2026-11-20T00:00:00.000Z"),
      video("6", "Same joke", "2026-12-04T00:00:00.000Z"),
    ];
    const matched = matchTikTokPosts(posts, videos, new Set(["6"]));
    expect(Object.fromEntries([...matched].map(([postId, entry]) => [postId, entry.id]))).toEqual({ first: "1", second: "3" });
  });

  it("reads yt-dlp's flat profile listing", () => {
    expect(parseTikTokProfile({ entries: [
      { id: "7717897419425402119", description: "Walk #fyp", timestamp: 1796963035, view_count: 456, like_count: 3, comment_count: 0, repost_count: 4, save_count: 2 },
      { id: "photo", timestamp: 1796963035 },
      { id: "7716466243292744968", title: "Title only", timestamp: 1796629818, view_count: -1 },
    ] }, "creator")).toEqual([
      {
        id: "7717897419425402119", url: "https://www.tiktok.com/@creator/video/7717897419425402119", description: "Walk #fyp",
        postedAt: "2026-12-11T04:23:55.000Z", values: { views: 456, likes: 3, replies: 0, shares: 4, bookmarks: 2 },
      },
      { id: "7716466243292744968", url: "https://www.tiktok.com/@creator/video/7716466243292744968", description: "Title only", postedAt: "2026-12-07T07:50:18.000Z", values: {} },
    ]);
  });
});

describe("nightly TikTok post scan", () => {
  it("links delivered posts to their published videos and records nightly results", async () => {
    const research = await control();
    const day = await postBook("tiktok-th-2026-12-10");
    const waiting = await deliveredPost(day, "Monitor walk 🦎\n\n#fyp #bkk");
    const other = await deliveredPost(day, "Other clip\n\n#fyp", "@someone-else");
    const draft = await createPost(day.engine, { notebookId: day.notebook.id, sourceCellId: day.source.id, platform: "tiktok", caption: "Never delivered" });
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const linked = await deliveredPost(day, "Already linked\n\n#fyp");
    await linkPost(day.engine, linked.id, "https://www.tiktok.com/@creator/video/900", twoDaysAgo);
    const publishedAt = seconds(waiting.definition.createdAt);
    const calls = await fakeYtdlp({ entries: [
      { id: "100", description: "Monitor walk 🦎 #fyp", timestamp: publishedAt - 10 * 86_400, view_count: 9 },
      { id: "101", description: "Monitor walk 🦎 #fyp #bkk #lizard", timestamp: publishedAt, view_count: 456, like_count: 3, comment_count: 0, repost_count: 4, save_count: 2 },
      { id: "102", description: "Other clip #fyp", timestamp: publishedAt },
      { id: "103", description: "Never delivered", timestamp: publishedAt },
      { id: "900", description: "Already linked #fyp", timestamp: seconds(twoDaysAgo), view_count: 1000, like_count: 50 },
    ] });

    const state = await scanTrendingPosts(research.engine, books, "2026-12-12");

    expect(state).toMatchObject({
      lastDate: "2026-12-12", handle: "creator", listed: 5, measured: 2, errors: [],
      linked: [{ bookId: day.engine.book.get().bookId, postCellId: waiting.id, address: waiting.address, url: "https://tiktok.com/@creator/video/101", postedAt: new Date(publishedAt * 1000).toISOString() }],
    });
    expect(readPostScan(research.engine)).toEqual(state);
    const posted = getPost(day.engine, waiting.id);
    expect(posted.runtime).toMatchObject({ status: "posted", url: "https://tiktok.com/@creator/video/101" });
    expect(posted.runtime.metrics).toEqual([expect.objectContaining({ source: "tiktok", values: { views: 456, likes: 3, replies: 0, shares: 4, bookmarks: 2 } })]);
    expect(getPost(day.engine, linked.id).runtime.metrics).toEqual([expect.objectContaining({ source: "tiktok", values: { views: 1000, likes: 50 } })]);
    expect(getPost(day.engine, other.id).runtime.url).toBeUndefined();
    expect(getPost(day.engine, draft.id).runtime.url).toBeUndefined();
    const [args] = await profileCalls(calls);
    expect(args).toEqual(expect.arrayContaining(["--flat-playlist", "--dump-single-json", "--playlist-end", "60", "--impersonate", "chrome", "https://www.tiktok.com/@creator"]));

    const again = await scanTrendingPosts(research.engine, books, "2026-12-12");
    expect(again).toMatchObject({ listed: 0, linked: [], measured: 0, errors: [] });
    expect(await profileCalls(calls)).toHaveLength(1);
    expect(getPost(day.engine, waiting.id).runtime.metrics).toHaveLength(1);
  }, testBudget(60_000));

  it("opens only closed books that hold delivered TikTok posts", async () => {
    await control();
    const day = await postBook("tiktok-th-2026-12-09");
    const waiting = await deliveredPost(day, "Monitor walk\n\n#fyp");
    const xPost = await postBook("x-clips");
    const xDraft = await createPost(xPost.engine, { notebookId: xPost.notebook.id, sourceCellId: xPost.source.id, platform: "x", caption: "Monitor walk" });
    await freezePostOutbound(xPost.engine, xDraft.id);
    await postBook("no-posts");
    await books.close();

    books = new BookManager({ libraryDir: join(root, "library") });
    const opened = await books.ensureMatching((flags) => flags.hasTikTokPosts);
    expect(opened.map((book) => book.name)).toEqual(["tiktok-th-2026-12-09"]);
    const research = await books.ensureByName("tiktok-th-research");
    await fakeYtdlp({ entries: [{ id: "101", description: "Monitor walk #fyp", timestamp: seconds(waiting.definition.createdAt), view_count: 7 }] });
    expect(await scanTrendingPosts(value(research).engine, books, "2026-12-12")).toMatchObject({ linked: [{ postCellId: waiting.id }], measured: 1, errors: [] });
  }, testBudget(60_000));

  it("leaves paused books alone and reports a missing handle or an unreadable profile", async () => {
    const research = await control({});
    const day = await postBook("tiktok-th-2026-12-11");
    const waiting = await deliveredPost(day, "Monitor walk\n\n#fyp");
    const calls = await fakeYtdlp({ entries: [{ id: "101", description: "Monitor walk", timestamp: seconds(waiting.definition.createdAt) }] });

    expect(await scanTrendingPosts(research.engine, books, "2026-12-12")).toMatchObject({ handle: null, errors: [MISSING_SCAN_HANDLE] });
    await recordHandle("@creator", { saveDefault: true, platform: "tiktok" }, research.engine);

    day.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, true);
    expect(await scanTrendingPosts(research.engine, books, "2026-12-12")).toMatchObject({ handle: "creator", listed: 0, linked: [], errors: [] });
    expect(await profileCalls(calls)).toEqual([]);
    day.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, false);

    await fakeYtdlp({ error: "[TikTok:user] creator: Unsupported URL" });
    const failed = await scanTrendingPosts(research.engine, books, undefined);
    expect(failed).toMatchObject({ lastDate: "2026-12-12", listed: 0, linked: [] });
    expect(failed?.errors).toEqual([expect.stringMatching(/^TikTok profile @creator: .*Unsupported URL/u)]);
    expect(getPost(day.engine, waiting.id).runtime.url).toBeUndefined();
  }, testBudget(60_000));

  it("queues one scan per cutoff and runs it on demand through trending_research", async () => {
    const research = await control({ createdAt: "2026-10-27T23:00:00.000Z", remake: { enabled: false, ownHandle: "creator" } });
    let now = new Date("2026-10-28T00:05:00.000Z");
    const enqueued: string[] = [];
    const options = {
      engines: async () => [research.engine],
      now: () => now,
      enqueue: async (id: string, payload: Record<string, unknown>) => {
        enqueued.push(id);
        return research.engine.jobs.queue.enqueue({ type: String(payload.type), payload, dedupeKey: id }).job;
      },
      enqueueAndWait: async <T>(): Promise<T> => undefined as T,
    };
    await createTrendingScheduler(options).tick();
    await createTrendingScheduler(options).tick();
    expect(enqueued.filter((id) => id.startsWith("trending-post-scan:"))).toEqual(["trending-post-scan:th-daily:2026-10-28"]);
    await writePostScan(research.engine, { lastDate: "2026-10-28", lastRunAt: now.toISOString(), handle: "creator", listed: 0, linked: [], measured: 0, errors: [] });
    now = new Date("2026-10-29T00:05:00.000Z");
    await createTrendingScheduler(options).tick();
    expect(enqueued.filter((id) => id.startsWith("trending-post-scan:"))).toEqual([
      "trending-post-scan:th-daily:2026-10-28", "trending-post-scan:th-daily:2026-10-29",
    ]);

    const payloads: Record<string, unknown>[] = [];
    const tool = trendingResearchDef(books, {
      now: () => now,
      enqueueAndWait: async <T>(_id: string, payload: Record<string, unknown>): Promise<T> => {
        payloads.push(payload);
        return await scanTrendingPosts(research.engine, books, undefined) as T;
      },
    });
    const result = await tool.handler({ op: "scan_posts", country: "TH" });
    expect(result.isError).toBeUndefined();
    expect(payloads).toEqual([{ type: "trending_post_scan", bookId: research.bookId }]);
    expect(JSON.parse(result.content[0].text)).toMatchObject({ lastDate: "2026-10-28", handle: "creator", errors: [] });
    const status = JSON.parse((await tool.handler({ op: "status", country: "TH" })).content[0].text).schedules[0];
    expect(status.postScan).toMatchObject({ handle: "creator", nextRun: expect.any(String), lastRun: { handle: "creator" } });
  }, testBudget(60_000));
});
