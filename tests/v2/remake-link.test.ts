import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Engine, NotebookCell } from "videobook-engine";
import { BookManager } from "../../server/src/book-manager.js";
import { createEngineForTest } from "../../server/src/engine.js";
import { probeVideo } from "../../server/src/ffmpeg.js";
import { sourceCredit } from "../../server/src/graphics/credit.js";
import { configureProviderEndpoints } from "../../server/src/media/endpoints.js";
import { listPosts } from "../../server/src/posts/post-store.js";
import { pauseBookQueueForTests, queue, registerJobHandler, setEngineRoot, waitForJob } from "../../server/src/queue.js";
import { testBudget } from "../../server/src/test-budget.js";
import { createTestClient } from "../../server/src/test-client.js";
import { ensureControlBook } from "../../server/src/trending/control-book.js";
import { remakeOneClip } from "../../server/src/trending/remake.js";
import { linkRemakeAnswer, readLinkRemake, savedRemakeConfig } from "../../server/src/trending/remake-link.js";
import type { TrendingRemakeConfig, TrendingRemakeRecord } from "../../server/src/trending/types.js";
import { EDIT_TEXT, FRAME_TEXT, makeClip, NB3_PATH, OMNI_PATH, startFlowStub, type FlowStub } from "./remake-fixtures.js";
import { schedule as baseSchedule } from "./trending-fixtures.js";

const SOURCE_URL = "https://www.tiktok.com/@street/video/7712855322238429777";
const DESCRIPTION = "ขับรถเล่นตอนเย็น #ถนน";
const CAPTION = "จังหวะนี้ใครจะไปตั้งตัวทัน 😂\n\n#fyp #bkk #ถนน #คลิปฮา";
const CHARACTER = "the man in the green shirt";
const REFUSAL = { status: 400, message: "生成失败: PUBLIC_ERROR_UNSAFE_GENERATION" };
const OUTAGE = { status: 503, message: "No available token" };

type Fixtures = {
  dir: string;
  clip15: Buffer;
  square: Buffer;
  edit12: Buffer;
  characterPng: Buffer;
};

async function makeFixtures(): Promise<Fixtures> {
  const dir = await mkdtemp(join(tmpdir(), "remake-link-fixtures-"));
  const [clip15, square, edit12, characterPng] = await Promise.all([
    makeClip(join(dir, "clip15.mp4"), 15, "144x256", "navy", "sine=frequency=440:sample_rate=32000:duration=15"),
    makeClip(join(dir, "square.mp4"), 6, "256x256", "maroon", null),
    makeClip(join(dir, "edit12.mp4"), 12, "144x256", "olive", "anoisesrc=d=12:a=0.4:sample_rate=32000"),
    sharp({ create: { width: 128, height: 192, channels: 3, background: { r: 64, g: 128, b: 64 } } }).png().toBuffer(),
  ]);
  return { dir, clip15, square, edit12, characterPng };
}

async function seedCharacter(engine: Engine, png: Buffer): Promise<string> {
  const created = await engine.artifacts.create("image", "Man in the green shirt");
  if (!created.ok) throw new Error(created.error.message);
  const written = await engine.files.write(created.value.artifactId, "original.png", png);
  if (!written.ok) throw new Error(written.error.message);
  await engine.metadata.artifacts.write(created.value.artifactId, "original", { width: 128, height: 192, origin: "upload" });
  return created.value.artifactId;
}

async function seedSource(engine: Engine, bytes: Buffer): Promise<string> {
  const created = await engine.artifacts.create("video", "tt 7712855322238429777");
  if (!created.ok) throw new Error(created.error.message);
  const written = await engine.files.write(created.value.artifactId, "original.mp4", bytes);
  if (!written.ok) throw new Error(written.error.message);
  await engine.metadata.artifacts.write(created.value.artifactId, "original", {
    origin: "download", source_url: SOURCE_URL, webpage_url: SOURCE_URL, platform: "TikTok", uploader: "street", description: DESCRIPTION, transcribe: false,
  });
  return created.value.artifactId;
}

function cellsOf(engine: Engine, notebookId: string): NotebookCell[] {
  const notebook = engine.notebooks.read(notebookId);
  if (!notebook.ok) throw new Error(notebook.error.message);
  return notebook.value.cells;
}

async function videoOf(engine: Engine, artifactId: string): Promise<string> {
  const manifest = await engine.files.manifest(artifactId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  return join(manifest.value.path, "original.mp4");
}

describe("one-link remake on the nightly engine", () => {
  const now = () => new Date("2026-12-17T10:00:00.000Z");
  let fixtures: Fixtures;
  let stub: FlowStub;
  let root = "";
  let books: BookManager;
  let link: { bookId: string; engine: Engine };
  let notebookId = "";
  let sourceId = "";
  let config: TrendingRemakeConfig;
  let saved: TrendingRemakeRecord | undefined;
  let restoreEndpoints: (() => void) | undefined;
  const savedKey = process.env.FLOW2API_API_KEY;
  const savedKieKey = process.env.KIE_API_KEY;
  const savedHar = process.env.VIDEOBOOK_HAR_CAPTURE;

  async function remake(extra: { retryFailed?: boolean } = {}): Promise<TrendingRemakeRecord> {
    const record = await remakeOneClip({
      books,
      day: link.engine,
      bookId: link.bookId,
      notebookId,
      sourceArtifactId: sourceId,
      sourceUrl: SOURCE_URL,
      handle: "street",
      caption: DESCRIPTION,
      config,
      tag: "link-under-test",
      ...(saved ? { existing: saved } : {}),
      ...extra,
      save: async (next) => { saved = next; },
      signal: new AbortController().signal,
      now,
    });
    return record;
  }

  beforeAll(async () => {
    fixtures = await makeFixtures();
    stub = await startFlowStub(fixtures.characterPng, fixtures.edit12);
  }, testBudget(90_000));

  afterAll(async () => {
    await stub?.close();
    if (fixtures) await rm(fixtures.dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    stub.reset();
    saved = undefined;
    delete process.env.KIE_API_KEY;
    root = await mkdtemp(join(tmpdir(), "remake-link-"));
    books = new BookManager({ libraryDir: root });
    const control = await ensureControlBook(books, baseSchedule);
    const characterId = await seedCharacter(control.engine, fixtures.characterPng);
    await ensureControlBook(books, {
      ...baseSchedule,
      remake: { enabled: true, character: { bookId: control.bookId, artifactId: characterId, description: CHARACTER }, ownHandle: "jtbkk" },
    });
    const created = await books.create("one-link");
    if (!created.ok) throw new Error(created.error.message);
    const opened = await books.ensure(created.value.bookId);
    if (!opened.ok) throw new Error(opened.error.message);
    link = { bookId: opened.value.bookId, engine: opened.value.engine };
    const notebook = await link.engine.notebooks.create("Remake");
    if (!notebook.ok) throw new Error(notebook.error.message);
    notebookId = notebook.value.id;
    sourceId = await seedSource(link.engine, fixtures.clip15);
    const stored = await savedRemakeConfig(books);
    if (!stored) throw new Error("The saved remake setting was not found");
    config = stored;
    process.env.FLOW2API_API_KEY = "offline-flow-remake-key";
    process.env.VIDEOBOOK_HAR_CAPTURE = "off";
    restoreEndpoints = configureProviderEndpoints({ flow2apiBaseURL: stub.baseURL, pollIntervalMs: 10, timeoutMs: testBudget(15_000) });
    await setEngineRoot(root, link.engine);
    await pauseBookQueueForTests(link.bookId);
  });

  afterEach(async () => {
    await queue.stop();
    restoreEndpoints?.();
    await books?.close();
    if (savedKey === undefined) delete process.env.FLOW2API_API_KEY;
    else process.env.FLOW2API_API_KEY = savedKey;
    if (savedKieKey === undefined) delete process.env.KIE_API_KEY;
    else process.env.KIE_API_KEY = savedKieKey;
    if (savedHar === undefined) delete process.env.VIDEOBOOK_HAR_CAPTURE;
    else process.env.VIDEOBOOK_HAR_CAPTURE = savedHar;
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  it("remakes one clip with the saved character from another book, on Flow2API, and drafts it", async () => {
    expect(config).toMatchObject({ character: { description: CHARACTER }, ownHandle: "jtbkk" });
    expect(config.character!.bookId).not.toBe(link.bookId);
    const previousNodeEnv = process.env.NODE_ENV;
    let result: TrendingRemakeRecord;
    try {
      process.env.NODE_ENV = "production";
      result = await remake();
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
    }

    expect(result.stage, result.reason).toBe("completed");
    expect(result.reason).toBe("The remake is finished and its TikTok draft is saved");
    expect(result.candidates).toMatchObject([{ outcome: "selected", handle: "street", rank: 1 }]);
    expect(link.engine.artifacts.get(result.characterArtifactId!).ok).toBe(true);
    expect(result.characterArtifactId).not.toBe(config.character!.artifactId);
    const [clip] = result.clips!;
    expect(clip).toMatchObject({ sourceArtifactId: sourceId, handle: "street", plan: { captionTh: CAPTION, trimStartSeconds: 0 } });
    const trim = await probeVideo(await videoOf(link.engine, clip!.workingArtifactId));
    expect(trim.hasAudio).toBe(false);
    expect(trim.duration).toBeLessThanOrEqual(15.001);
    expect(clip!.frame).toMatchObject({ stage: "completed", attempts: 1 });
    expect(clip!.frame.provider).toBeUndefined();
    expect(clip!.edit).toMatchObject({ stage: "completed", attempts: 1, audio: { source: "source-window", sourceArtifactId: sourceId, hasAudio: true } });
    expect((await probeVideo(await videoOf(link.engine, clip!.edit.artifactId))).hasAudio).toBe(true);

    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, OMNI_PATH]);
    expect(stub.requests[0]!.body.generationConfig).toMatchObject({ imageConfig: { aspectRatio: "9:16", imageSize: "2K" } });
    expect(stub.requests[0]!.body.contents[0]!.parts.map((part) => part.inlineData?.mimeType ?? part.text)).toEqual(["image/png", "image/png", FRAME_TEXT]);
    expect(stub.requests[1]!.body.generationConfig).toEqual({ aspectRatio: "9:16" });
    expect(stub.requests[1]!.body.contents[0]!.parts.map((part) => part.inlineData?.mimeType ?? part.text)).toEqual(["video/mp4", "image/png", EDIT_TEXT]);
    expect(link.engine.usage.recent(20).map((row) => row.provider)).toEqual(["flow2api", "flow2api"]);
    expect(link.engine.jobs.queue.list().filter((job) => !job.payload.cacheOnly && job.type !== "semantic_index")).toEqual([]);

    const cells = cellsOf(link.engine, notebookId);
    const byId = new Map(cells.map((cell) => [cell.id, cell]));
    const row = byId.get(clip!.frame.generatorCellId)!.slot.row;
    expect([clip!.firstFrameCellId, clip!.frame.generatorCellId, clip!.frame.cellId, clip!.edit.generatorCellId, clip!.edit.cellId]
      .map((id) => byId.get(id)?.slot)).toEqual([2, 3, 4, 5, 6].map((column) => ({ row, column })));
    expect(cells.filter((cell) => cell.inputs?.workflowRole === "trending-remake-character")).toHaveLength(1);
    expect(cells.filter((cell) => cell.inputs?.workflowRole === "trending-remake-finished")).toHaveLength(1);
    expect(result.finished).toMatchObject({ takeArtifactId: clip!.edit.artifactId, attempts: 1 });
    expect(result.finished!.finishedArtifactId).toBeDefined();
    expect(listPosts(link.engine).map((post) => [post.runtime.status, post.definition.caption])).toEqual([["draft", CAPTION]]);
    expect(await sourceCredit(link.engine, clip!.edit.artifactId)).toMatchObject({ handle: "street" });
    expect(linkRemakeAnswer(sourceId, { tag: "link-under-test", url: SOURCE_URL, config, record: result })).toMatchObject({
      source_asset_id: sourceId, stage: "completed", caption: CAPTION,
      steps: { frame: { stage: "completed", attempts: 1 }, edit: { stage: "completed", attempts: 1 } },
      finished_asset_id: result.finished!.finishedArtifactId, post_cell_id: result.finished!.postCellId,
    });

    expect(await remake()).toMatchObject({ stage: "completed" });
    expect(stub.requests).toHaveLength(2);
    expect(listPosts(link.engine)).toHaveLength(1);
  }, testBudget(120_000));

  it("gives up after four refusals without a paid fallback, and starts the failed steps again when asked", async () => {
    process.env.KIE_API_KEY = "a-kie-key-that-must-not-be-used";
    for (const number of [1, 2, 3, 4]) stub.answers.set(number, REFUSAL);
    const failed = await remake();

    expect(failed.stage).toBe("failed");
    expect(failed.reason).toMatch(/Google's safety filter.*\(gave up after 4 attempts\)$/u);
    expect(failed.clips![0]!.frame).toMatchObject({ stage: "failed", attempts: 4 });
    expect(failed.clips![0]!.frame.provider).toBeUndefined();
    expect(failed.clips![0]!.edit).toMatchObject({ stage: "skipped", reason: "No frame to edit from" });
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, NB3_PATH, NB3_PATH, NB3_PATH]);

    expect(await remake()).toMatchObject({ stage: "failed" });
    expect(stub.requests).toHaveLength(4);

    const retried = await remake({ retryFailed: true });
    expect(retried.stage, retried.reason).toBe("completed");
    expect(retried.clips![0]!.frame).toMatchObject({ stage: "completed", attempts: 1 });
    expect(retried.clips![0]!.edit).toMatchObject({ stage: "completed", attempts: 1 });
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, NB3_PATH, NB3_PATH, NB3_PATH, NB3_PATH, OMNI_PATH]);
    expect(listPosts(link.engine)).toHaveLength(1);
  }, testBudget(120_000));

  it("waits when Flow2API takes no video and goes on from the finished frame when run again", async () => {
    stub.answers.set(2, OUTAGE);
    const waiting = await remake();
    expect(waiting.stage).toBe("waiting");
    expect(waiting.reason).toContain("Flow2API is unavailable; run the remake again to go on");
    expect(waiting.reason).toContain("No available token");
    expect(waiting.clips!.map((clip) => [clip.frame.stage, clip.edit.stage, clip.edit.attempts])).toEqual([["completed", "pending", 0]]);
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, OMNI_PATH]);

    const done = await remake();
    expect(done.stage, done.reason).toBe("completed");
    expect(done.clips![0]!.edit).toMatchObject({ stage: "completed", attempts: 1 });
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, OMNI_PATH, OMNI_PATH]);
    expect(cellsOf(link.engine, notebookId).filter((cell) => cell.inputs?.workflowRole === "trending-remake-frame-generator")).toHaveLength(1);
  }, testBudget(120_000));

  it("waits without making anything when Flow2API is signed out at the frame", async () => {
    stub.answers.set(1, OUTAGE);
    const waiting = await remake();
    expect(waiting.stage).toBe("waiting");
    expect(waiting.clips![0]!.frame).toMatchObject({ stage: "pending", attempts: 0 });
    const done = await remake();
    expect(done.stage, done.reason).toBe("completed");
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, NB3_PATH, OMNI_PATH]);
  }, testBudget(120_000));

  it("refuses a source that is not upright, asks Flow2API for nothing, and checks again when asked", async () => {
    sourceId = await seedSource(link.engine, fixtures.square);
    const skipped = await remake();
    expect(skipped.stage).toBe("skipped");
    expect(skipped.reason).toContain("is not near 9:16");
    expect(skipped.clips).toEqual([]);
    expect(stub.requests).toEqual([]);
    expect(await remake()).toMatchObject({ stage: "skipped" });
    expect((await remake({ retryFailed: true })).reason).toContain("is not near 9:16");
    expect(listPosts(link.engine)).toEqual([]);
  }, testBudget(120_000));
});

describe("remake_video tool", () => {
  let fixtures: Fixtures;
  let stub: FlowStub;
  let root = "";
  let client: Client;
  let engine: Engine;
  let bookId = "";
  let characterId = "";
  let restoreEndpoints: (() => void) | undefined;
  const savedKey = process.env.FLOW2API_API_KEY;
  const savedBase = process.env.FLOW2API_BASE_URL;
  const savedHar = process.env.VIDEOBOOK_HAR_CAPTURE;

  function text(result: { content?: unknown }): string {
    return (result.content as Array<{ text: string }>)[0]!.text;
  }

  async function call(args: Record<string, unknown>): Promise<{ isError: boolean; answer: Record<string, unknown>; message: string }> {
    const result = await client.callTool({ name: "remake_video", arguments: { book_id: bookId, ...args } });
    const message = text(result);
    return { isError: result.isError === true, message, answer: result.isError === true ? {} : JSON.parse(message) as Record<string, unknown> };
  }

  function character(): Record<string, unknown> {
    return { character_asset_id: characterId, character_description: CHARACTER, own_handle: "@jtbkk" };
  }

  beforeAll(async () => {
    fixtures = await makeFixtures();
    stub = await startFlowStub(fixtures.characterPng, fixtures.edit12);
  }, testBudget(90_000));

  afterAll(async () => {
    await stub?.close();
    if (fixtures) await rm(fixtures.dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    stub.reset();
    process.env.FLOW2API_API_KEY = "offline-flow-remake-key";
    process.env.FLOW2API_BASE_URL = stub.baseURL;
    process.env.VIDEOBOOK_HAR_CAPTURE = "off";
    restoreEndpoints = configureProviderEndpoints({ flow2apiBaseURL: stub.baseURL, pollIntervalMs: 10, timeoutMs: testBudget(15_000) });
    root = await mkdtemp(join(tmpdir(), "remake-video-tool-"));
    client = await createTestClient(root);
    engine = createEngineForTest(root);
    await engine.ready;
    bookId = engine.book.get().bookId;
    characterId = await seedCharacter(engine, fixtures.characterPng);
  });

  afterEach(async () => {
    restoreEndpoints?.();
    await client?.close();
    for (const [key, value] of [["FLOW2API_API_KEY", savedKey], ["FLOW2API_BASE_URL", savedBase], ["VIDEOBOOK_HAR_CAPTURE", savedHar]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  it("remakes a video already in the book, reports its steps, and does not run twice", async () => {
    const sourceId = await seedSource(engine, fixtures.clip15);
    const started = await call({ asset_id: sourceId, ...character() });
    expect(started.isError, started.message).toBe(false);
    expect(started.answer).toMatchObject({ source_asset_id: sourceId, status: "enqueued" });
    await waitForJob(String(started.answer.job_id), testBudget(120_000));

    const status = await call({ op: "status", asset_id: sourceId });
    expect(status.answer).toMatchObject({
      source_asset_id: sourceId, stage: "completed", caption: CAPTION,
      steps: { frame: { stage: "completed", attempts: 1 }, edit: { stage: "completed", attempts: 1 } },
    });
    expect(status.answer.finished_asset_id).toEqual(expect.any(String));
    expect(status.answer.post_address).toMatch(/^@[a-z]+\d$/u);
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, OMNI_PATH]);
    expect(stub.requests[0]!.body.contents[0]!.parts.at(-1)!.text).toBe(FRAME_TEXT);
    expect(listPosts(engine).map((post) => [post.runtime.status, post.definition.caption])).toEqual([["draft", CAPTION]]);
    const stored = await readLinkRemake(engine, sourceId);
    expect(stored).toMatchObject({ url: null, config: { character: { bookId, artifactId: characterId, description: CHARACTER }, ownHandle: "jtbkk" } });

    const again = await call({ asset_id: sourceId, ...character() });
    expect(again.answer).toMatchObject({ status: "settled", stage: "completed" });
    expect(String(again.answer.hint)).toContain("retry_failed=true");
    expect(stub.requests).toHaveLength(2);
  }, testBudget(180_000));

  it("downloads a link into the book first and finds it again by its link", async () => {
    const downloads: string[] = [];
    registerJobHandler("download_video", async (payload) => {
      downloads.push(String(payload.url));
      expect(payload).toMatchObject({ remakeCandidate: true, userAddedLink: true, exportVideos: false, full: true });
      const assetId = String(payload.assetId);
      const written = await engine.files.write(assetId, "original.mp4", await readFile(join(fixtures.dir, "clip15.mp4")));
      if (!written.ok) throw new Error(written.error.message);
      await engine.metadata.artifacts.write(assetId, "original", {
        origin: "download", source_url: payload.url, webpage_url: payload.url, platform: "TikTok", uploader: "street", description: DESCRIPTION,
      });
      return { success: true };
    });
    const started = await call({ url: SOURCE_URL.replace("https://", ""), ...character() });
    expect(started.isError, started.message).toBe(false);
    const sourceId = String(started.answer.source_asset_id);
    await waitForJob(String(started.answer.job_id), testBudget(120_000));
    expect(downloads).toEqual([SOURCE_URL]);

    const status = await call({ op: "status", url: SOURCE_URL });
    expect(status.answer).toMatchObject({ source_asset_id: sourceId, stage: "completed", caption: CAPTION });
    expect(await sourceCredit(engine, String((status.answer.steps as { edit: { asset_id: string } }).edit.asset_id))).toMatchObject({ handle: "street" });
    const again = await call({ url: SOURCE_URL, ...character() });
    expect(again.answer).toMatchObject({ source_asset_id: sourceId, status: "settled" });
    expect(downloads).toHaveLength(1);
  }, testBudget(180_000));

  it("removes the asset and says why when the download fails", async () => {
    registerJobHandler("download_video", async () => {
      throw new Error("TikTok sign-in required");
    });
    const assets = engine.artifacts.list().length;
    const started = await call({ url: SOURCE_URL, ...character() });
    expect(started.isError).toBe(true);
    expect(started.message).toContain("The download failed:");
    expect(started.message).toContain("TikTok sign-in required");
    expect(engine.artifacts.list()).toHaveLength(assets);
    expect(stub.requests).toEqual([]);
  }, testBudget(120_000));

  it("refuses a second start while the remake is running", async () => {
    const sourceId = await seedSource(engine, fixtures.clip15);
    let arrived = (): void => undefined;
    let release = (): void => undefined;
    const reached = new Promise<void>((resolve) => { arrived = resolve; });
    stub.hold = { number: 1, arrived, released: new Promise<void>((resolve) => { release = resolve; }) };
    const started = await call({ asset_id: sourceId, ...character() });
    await reached;
    const second = await call({ asset_id: sourceId, ...character() });
    expect(second.isError).toBe(true);
    expect(second.message).toContain("A remake of this video is already running");
    const status = await call({ op: "status", asset_id: sourceId });
    expect(status.answer).toMatchObject({ stage: "generating" });
    expect(status.answer.running_job).toEqual(expect.any(Number));
    release();
    await waitForJob(String(started.answer.job_id), testBudget(120_000));
    expect((await call({ op: "status", asset_id: sourceId })).answer).toMatchObject({ stage: "completed" });
  }, testBudget(180_000));

  type Ids = { sourceId: string; characterId: string };

  it.each<[string, (ids: Ids) => Record<string, unknown>, string]>([
    ["an unknown video", ({ characterId: id }) => ({ asset_id: "missing", character_asset_id: id }), "was not found"],
    ["no character and no saved setting", ({ sourceId }) => ({ asset_id: sourceId }), "No character to put in the video"],
    ["a character that is not in the book", ({ sourceId }) => ({ asset_id: sourceId, character_asset_id: "01a00000-0000-7000-8000-000000000000" }), "Character artifact not found in this book"],
    ["a video as the character", ({ sourceId }) => ({ asset_id: sourceId, character_asset_id: sourceId }), "must be an image, got video"],
    ["a status question about a link never started", () => ({ op: "status", url: SOURCE_URL }), "No remake has been started for this video in this book"],
    ["Chrome for a link that is not TikTok", ({ characterId: id }) => ({ url: "https://example.com/clip", use_chrome_profile: true, character_asset_id: id }), "Downloading with Chrome needs a TikTok URL"],
    ["neither a link nor a video", ({ characterId: id }) => ({ character_asset_id: id }), "Give a url to download or the asset_id of a video in this book"],
    ["an empty handle", ({ sourceId, characterId: id }) => ({ asset_id: sourceId, character_asset_id: id, own_handle: "@" }), "own_handle must be a handle such as jtbkk"],
  ])("answers %s with what to change", async (_name, request, message) => {
    const sourceId = await seedSource(engine, fixtures.clip15);
    const answered = await call(request({ sourceId, characterId }));
    expect(answered.isError).toBe(true);
    expect(answered.message).toContain(message);
    expect(stub.requests).toEqual([]);
  });

  it("needs Flow2API and names the settings", async () => {
    const sourceId = await seedSource(engine, fixtures.clip15);
    restoreEndpoints?.();
    restoreEndpoints = configureProviderEndpoints({});
    delete process.env.FLOW2API_BASE_URL;
    const answered = await call({ asset_id: sourceId, ...character() });
    expect(answered.isError).toBe(true);
    expect(answered.message).toBe("FLOW2API_BASE_URL and FLOW2API_API_KEY are required: the remake runs on Flow2API only");
  });
});
