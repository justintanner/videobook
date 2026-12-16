import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BOOK_AUTOMATION_PAUSED_KEY, type Engine, type NotebookCell } from "videobook-engine";
import { BookManager } from "../../server/src/book-manager.js";
import { AUDIO_OPTS, probeVideo, runFfmpeg } from "../../server/src/ffmpeg.js";
import { sourceCredit } from "../../server/src/graphics/credit.js";
import { configureProviderEndpoints } from "../../server/src/media/endpoints.js";
import { FLOW2API_DEFAULT_IMAGE_MODEL, FLOW2API_DEFAULT_VIDEO_MODEL } from "../../server/src/media/flow2api-config.js";
import { listPosts } from "../../server/src/posts/post-store.js";
import { enqueueOptions, pauseBookQueueForTests, queue, setEngineRoot } from "../../server/src/queue.js";
import { testBudget } from "../../server/src/test-budget.js";
import { trendingResearchDef } from "../../server/src/tools/trending-research.js";
import { ensureControlBook } from "../../server/src/trending/control-book.js";
import { buildDayBook } from "../../server/src/trending/day-book.js";
import { dayBookSlug, readRuns, readSchedule, updateRun, writeRemakePool, writeRun, writeSchedule } from "../../server/src/trending/ledger.js";
import { remakeTrending, type RunnerUpDownloader } from "../../server/src/trending/remake.js";
import { createTrendingScheduler } from "../../server/src/trending/scheduler.js";
import type { RankedVideo, TrendingRemakeRecord, TrendingRunRecord, TrendingSchedule } from "../../server/src/trending/types.js";
import { parseTrendingCommandArgs } from "../../src/lib/command-registry.js";
import { cutAt, schedule as baseSchedule, sighting } from "./trending-fixtures.js";

interface FlowPart {
  inlineData?: { mimeType: string; data: string };
  text?: string;
}

interface FlowRequest {
  path: string;
  body: { contents: Array<{ parts: FlowPart[] }>; generationConfig: Record<string, unknown> };
}

interface FlowAnswer {
  status: number;
  message: string;
}

interface FlowHold {
  number: number;
  arrived: () => void;
  released: Promise<void>;
}

interface FlowStub {
  baseURL: string;
  requests: FlowRequest[];
  answers: Map<number, FlowAnswer>;
  hold: FlowHold | null;
  reset(): void;
  close(): Promise<void>;
}

const NB3_PATH = "/v1beta/models/nano-banana-3:generateContent";
const OMNI_PATH = "/v1beta/models/omni-1.2-flash:generateContent";
const FRAME_TEXT = "exactly same as reference image 1 but replace the main person with the man in the green shirt reference image 2 and add monitor lizards to the scene, realistic, matches frame";
const EDIT_TEXT = "exactly like the source video but replace the main person with the man in the green shirt from reference image 1 and keep the monitor lizards from reference image 1";
const SUNBURST_MODEL = "gpt-image-2-6/sunburst-image-to-image";
const MINIMAX_MODEL = "minimax-h3/reference-to-video";

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function sendJson(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

async function startFlowStub(frame: Buffer, edit: Buffer): Promise<FlowStub> {
  const stub: FlowStub = {
    baseURL: "",
    requests: [],
    answers: new Map(),
    hold: null,
    reset() {
      this.requests.length = 0;
      this.answers.clear();
      this.hold = null;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  const server: Server = createServer(async (request, response) => {
    const body = await readBody(request);
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (request.method === "GET" && path === "/files/edit.mp4") {
      response.writeHead(200, { "content-type": "video/mp4" });
      response.end(edit);
      return;
    }
    if (request.method !== "POST" || !path.startsWith("/v1beta/models/")) {
      response.writeHead(404).end();
      return;
    }
    stub.requests.push({ path, body: JSON.parse(body.toString()) as FlowRequest["body"] });
    const number = stub.requests.length;
    if (stub.hold?.number === number) {
      stub.hold.arrived();
      await stub.hold.released;
    }
    const answer = stub.answers.get(number);
    if (answer) return sendJson(response, { error: { message: answer.message } }, answer.status);
    const part = path === NB3_PATH
      ? { inlineData: { data: frame.toString("base64"), mimeType: "image/png" } }
      : { fileData: { fileUri: "/files/edit.mp4", mimeType: "video/mp4" } };
    return sendJson(response, { responseId: `flow-${number}`, candidates: [{ content: { parts: [part] } }] });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stub.baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return stub;
}

interface KieTask {
  model: string;
  input: Record<string, unknown>;
}

interface KieStub {
  baseURL: string;
  tasks: KieTask[];
  uploads: number;
  failures: Map<number, string>;
  running: { number: number; polled: () => void } | null;
  reset(): void;
  close(): Promise<void>;
}

async function startKieStub(frame: Buffer, video: Buffer): Promise<KieStub> {
  const stub: KieStub = {
    baseURL: "",
    tasks: [],
    uploads: 0,
    failures: new Map(),
    running: null,
    reset() {
      this.tasks.length = 0;
      this.uploads = 0;
      this.failures.clear();
      this.running = null;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  const success = (data: unknown) => ({ code: 200, msg: "success", data });
  const taskRecord = (number: number) => {
    if (stub.running?.number === number) {
      stub.running.polled();
      return { taskId: `kie-${number}`, state: "generating" };
    }
    const failure = stub.failures.get(number);
    if (failure) return { taskId: `kie-${number}`, state: "fail", failCode: "500", failMsg: failure };
    const file = stub.tasks[number - 1]!.model === SUNBURST_MODEL ? "frame.png" : "video.mp4";
    return { taskId: `kie-${number}`, state: "success", resultJson: JSON.stringify({ resultUrls: [`${stub.baseURL}/files/${file}`] }) };
  };
  const server: Server = createServer(async (request, response) => {
    const body = await readBody(request);
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/files/frame.png") {
      response.writeHead(200, { "content-type": "image/png" });
      return void response.end(frame);
    }
    if (url.pathname === "/files/video.mp4") {
      response.writeHead(200, { "content-type": "video/mp4" });
      return void response.end(video);
    }
    if (url.pathname === "/api/file-stream-upload") {
      stub.uploads += 1;
      return sendJson(response, success({ downloadUrl: `${stub.baseURL}/files/upload-${stub.uploads}` }));
    }
    if (url.pathname === "/api/v1/jobs/createTask") {
      stub.tasks.push(JSON.parse(body.toString()) as KieTask);
      return sendJson(response, success({ taskId: `kie-${stub.tasks.length}` }));
    }
    if (url.pathname === "/api/v1/jobs/recordInfo") {
      return sendJson(response, success(taskRecord(Number(url.searchParams.get("taskId")?.replace("kie-", "")))));
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stub.baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return stub;
}

async function makeClip(path: string, seconds: number, size: string, color: string, audio: string | null): Promise<Buffer> {
  await runFfmpeg([
    "-y",
    "-f", "lavfi", "-i", `color=c=${color}:s=${size}:r=12:d=${seconds}`,
    ...(audio ? ["-f", "lavfi", "-i", audio] : []),
    "-map", "0:v:0",
    ...(audio ? ["-map", "1:a:0"] : []),
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    ...(audio ? AUDIO_OPTS : ["-an"]),
    "-t", String(seconds),
    "-movflags", "+faststart",
    path,
  ]);
  return readFile(path);
}

function rankedVideo(videoId: string, rank: number, handle: string, caption = "ขับรถเล่นตอนเย็น #ถนน"): RankedVideo {
  return {
    ...sighting(videoId, { author: { handle }, url: `https://www.tiktok.com/@${handle}/video/${videoId}`, durationSeconds: 15, caption }),
    rank,
    sources: ["endless"],
    fallback: false,
  };
}

function cellsWithRole(cells: readonly NotebookCell[], role: string): NotebookCell[] {
  return cells.filter((cell) => cell.inputs?.workflowRole === role);
}

describe("nightly Flow2API remake", () => {
  const date = "2026-12-03";
  const now = () => new Date("2026-12-03T01:00:00.000Z");
  let fixturesDir = "";
  let template: { dir: string; controlId: string; dayId: string; characterId: string };
  let clip15: Buffer;
  let clip21: Buffer;
  let square: Buffer;
  let edit12: Buffer;
  let characterPng: Buffer;
  let stub: FlowStub;
  let kie: KieStub;
  let root = "";
  let books: BookManager;
  let restoreEndpoints: (() => void) | undefined;
  const savedKey = process.env.FLOW2API_API_KEY;
  const savedKieKey = process.env.KIE_API_KEY;
  const savedHar = process.env.VIDEOBOOK_HAR_CAPTURE;

  beforeAll(async () => {
    fixturesDir = await mkdtemp(join(tmpdir(), "trending-remake-fixtures-"));
    [clip15, clip21, square, edit12, characterPng] = await Promise.all([
      makeClip(join(fixturesDir, "clip15.mp4"), 15, "144x256", "navy", "sine=frequency=440:sample_rate=32000:duration=15"),
      makeClip(join(fixturesDir, "clip21.mp4"), 21, "144x256", "teal", "sine=frequency=330:sample_rate=32000:duration=21"),
      makeClip(join(fixturesDir, "square.mp4"), 6, "256x256", "maroon", null),
      makeClip(join(fixturesDir, "edit12.mp4"), 12, "144x256", "olive", "anoisesrc=d=12:a=0.4:sample_rate=32000"),
      sharp({ create: { width: 128, height: 192, channels: 3, background: { r: 64, g: 128, b: 64 } } }).png().toBuffer(),
    ]);
    const dir = join(fixturesDir, "library");
    const library = new BookManager({ libraryDir: dir });
    try {
      const control = await ensureControlBook(library, baseSchedule);
      const characterId = await seedCharacter(control.engine);
      const day = await library.create(dayBookSlug(baseSchedule.country, date));
      if (!day.ok) throw new Error(day.error.message);
      template = { dir, controlId: control.bookId, dayId: day.value.bookId, characterId };
    } finally {
      await library.close();
    }
    stub = await startFlowStub(characterPng, edit12);
    kie = await startKieStub(characterPng, edit12);
  }, testBudget(90_000));

  afterAll(async () => {
    await stub?.close();
    await kie?.close();
    if (fixturesDir) await rm(fixturesDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    stub.reset();
    kie.reset();
    delete process.env.KIE_API_KEY;
    root = await mkdtemp(join(tmpdir(), "trending-remake-"));
    for (const id of [template.controlId, template.dayId]) await cp(join(template.dir, id), join(root, id), { recursive: true });
    books = new BookManager({ libraryDir: root });
    process.env.FLOW2API_API_KEY = "offline-flow-remake-key";
    process.env.VIDEOBOOK_HAR_CAPTURE = "off";
    restoreEndpoints = configureProviderEndpoints({
      flow2apiBaseURL: stub.baseURL, kieBaseURL: kie.baseURL, kieUploadBaseURL: kie.baseURL, pollIntervalMs: 10, timeoutMs: testBudget(15_000),
    });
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

  async function seedCharacter(engine: Engine): Promise<string> {
    const created = await engine.artifacts.create("image", "Man in the green shirt");
    if (!created.ok) throw new Error(created.error.message);
    const written = await engine.files.write(created.value.artifactId, "original.png", characterPng);
    if (!written.ok) throw new Error(written.error.message);
    await engine.metadata.artifacts.write(created.value.artifactId, "original", { width: 128, height: 192, origin: "upload" });
    return created.value.artifactId;
  }

  async function seedNight(input: {
    delivered: Array<{ video: RankedVideo; bytes: Buffer }>;
    pool?: RankedVideo[];
    remake?: boolean;
  }) {
    const schedule: TrendingSchedule = {
      ...baseSchedule,
      ranking: "authentic",
      topN: Math.max(2, input.delivered.length),
      substituteFailures: true,
      ...(input.remake === false ? {} : {
        remake: {
          enabled: true,
          enabledAt: "2026-10-01T00:00:00.000Z",
          character: { bookId: template.controlId, artifactId: template.characterId, description: "the man in the green shirt" },
          ownHandle: "jtbkk",
        },
      }),
    };
    const control = await ensureControlBook(books, schedule);
    const artifacts = new Map<string, string>();
    const videos = input.delivered.map((item) => item.video);
    const dayBook = await buildDayBook(books, schedule, date, videos, {
      cutAt,
      ranking: "authentic",
      createVideoArtifact: async (_rank, video, day) => {
        const created = await day.artifacts.create("video", `#${video.rank} ${video.author.handle}`);
        if (!created.ok) throw new Error(created.error.message);
        const item = input.delivered.find((candidate) => candidate.video.videoId === video.videoId)!;
        const wrote = await day.files.write(created.value.artifactId, "original.mp4", item.bytes);
        if (!wrote.ok) throw new Error(wrote.error.message);
        await day.metadata.artifacts.write(created.value.artifactId, "original", {
          origin: "download", source_url: video.url, webpage_url: video.url, platform: "TikTok", uploader: video.author.handle,
          transcribe: false, research: { rank: video.rank, videoId: video.videoId, date, scheduleId: schedule.scheduleId },
        });
        artifacts.set(video.videoId, created.value.artifactId);
        return created.value.artifactId;
      },
    });
    const run: TrendingRunRecord = {
      date, cutAt, ranking: "authentic", dayBookId: dayBook.bookId, notebookId: dayBook.notebookId, videos,
      completed: true, cutCompletedAt: cutAt,
      downloads: videos.map((video) => ({ videoId: video.videoId, artifactId: artifacts.get(video.videoId), status: "completed" as const })),
      spend: 0, errors: [],
    };
    await writeRemakePool(control.engine, date, input.pool ?? []);
    await writeRun(control.engine, run);
    const day = books.get(dayBook.bookId);
    if (!day.ok) throw new Error(day.error.message);
    return { control, day: day.value, run, schedule: readSchedule(control.engine)! };
  }

  function downloader(bytes: Buffer): RunnerUpDownloader {
    return async ({ day, artifactId }) => {
      const written = await day.files.write(artifactId, "original.mp4", bytes);
      if (!written.ok) throw new Error(written.error.message);
    };
  }

  function notebookCells(day: Engine, notebookId: string): NotebookCell[] {
    const notebook = day.notebooks.read(notebookId);
    if (!notebook.ok) throw new Error(notebook.error.message);
    return notebook.value.cells;
  }

  function makeTool(at = now) {
    return trendingResearchDef(books, {
      now: at,
      enqueue: async (key, payload) => {
        const selected = books.get(String(payload.bookId));
        if (!selected.ok) throw new Error(selected.error.message);
        return selected.value.engine.jobs.queue.enqueue(enqueueOptions(key, payload)).job;
      },
    });
  }

  it("makes a Nano Banana 3 frame and an Omni edit from a muted first-15s trim for each clip that passes, on Flow2API, and drafts the first finished edit", async () => {
    const { control, day, run } = await seedNight({
      delivered: [
        { video: rankedVideo("7712855322238429101", 1, "boxy"), bytes: square },
        { video: rankedVideo("7712855322238429102", 2, "street"), bytes: clip15 },
      ],
      pool: [rankedVideo("7712855322238429105", 5, "market")],
    });
    await setEngineRoot(root, day.engine);
    await pauseBookQueueForTests(day.bookId);
    const previousNodeEnv = process.env.NODE_ENV;
    let result: TrendingRemakeRecord | undefined;
    try {
      process.env.NODE_ENV = "production";
      result = await remakeTrending(control.engine, books, date, { now, automatic: true, downloadRunnerUp: downloader(clip21) });
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
    }

    expect(result?.stage, result?.reason).toBe("completed");
    expect(result?.reason).toBe("2 of 2 frames and 2 edits finished");
    expect(result?.candidates.map((entry) => [entry.rank, entry.outcome])).toEqual([[1, "rejected"], [2, "selected"], [5, "selected"]]);
    expect(result?.candidates[0]?.reason).toContain("is not near 9:16");
    const [street, market] = result!.clips!;
    expect(street).toMatchObject({ rank: 2, source: "delivered", newSourceCell: false, plan: { trimStartSeconds: 0 } });
    expect(street!.plan.durationSeconds).toBeCloseTo(15, 0);
    expect(market).toMatchObject({ rank: 5, source: "ranked", newSourceCell: true, plan: { durationSeconds: 15, trimStartSeconds: 0, trimEndSeconds: 15 } });
    for (const clip of [street!, market!]) {
      expect(clip.workingArtifactId).not.toBe(clip.sourceArtifactId);
      const trim = await probeVideo(join((await day.engine.files.manifest(clip.workingArtifactId) as { ok: true; value: { path: string } }).value.path, "original.mp4"));
      expect(trim.hasAudio).toBe(false);
      expect(trim.duration).toBeCloseTo(15, 0);
      expect(clip.frame).toMatchObject({ stage: "completed", attempts: 1 });
      expect(clip.frame.provider).toBeUndefined();
      expect(clip.edit).toMatchObject({ stage: "completed", attempts: 1, audio: { source: "source-window", sourceArtifactId: clip.sourceArtifactId, hasAudio: true } });
      const edited = await probeVideo(join((await day.engine.files.manifest(clip.edit.artifactId) as { ok: true; value: { path: string } }).value.path, "original.mp4"));
      expect(edited.hasAudio).toBe(true);
    }
    expect(kie.tasks).toEqual([]);

    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, OMNI_PATH, NB3_PATH, OMNI_PATH]);
    for (const request of stub.requests.filter((entry) => entry.path === NB3_PATH)) {
      expect(request.body.generationConfig).toMatchObject({ imageConfig: { aspectRatio: "9:16", imageSize: "2K" } });
      expect(request.body.contents[0]!.parts.map((part) => part.inlineData?.mimeType ?? part.text)).toEqual(["image/png", "image/png", FRAME_TEXT]);
    }
    for (const request of stub.requests.filter((entry) => entry.path === OMNI_PATH)) {
      expect(request.body.generationConfig).toEqual({ aspectRatio: "9:16" });
      expect(request.body.contents[0]!.parts.map((part) => part.inlineData?.mimeType ?? part.text)).toEqual(["video/mp4", "image/png", EDIT_TEXT]);
    }
    expect(day.engine.usage.recent(20).map((row) => row.provider)).toEqual(Array(4).fill("flow2api"));
    expect(day.engine.jobs.queue.list().filter((job) => !job.payload.cacheOnly && job.type !== "semantic_index")).toEqual([]);

    const cells = notebookCells(day.engine, run.notebookId!);
    const byId = new Map(cells.map((cell) => [cell.id, cell]));
    expect(cellsWithRole(cells, "trending-remake-character")).toHaveLength(1);
    for (const clip of [street!, market!]) {
      const row = byId.get(clip.frame.generatorCellId)!.slot.row;
      expect([clip.firstFrameCellId, clip.frame.generatorCellId, clip.frame.cellId, clip.edit.generatorCellId, clip.edit.cellId]
        .map((id) => byId.get(id)?.slot)).toEqual([2, 3, 4, 5, 6].map((column) => ({ row, column })));
      expect(byId.get(clip.frame.generatorCellId)).toMatchObject({
        type: "generate_image", model: FLOW2API_DEFAULT_IMAGE_MODEL, provider: "flow2api",
        prompt: "exactly same as @image1 but replace the main person with the man in the green shirt @image2 and add monitor lizards to the scene, realistic, matches frame",
      });
      expect(byId.get(clip.edit.generatorCellId)).toMatchObject({
        type: "generate_video", model: FLOW2API_DEFAULT_VIDEO_MODEL, provider: "flow2api",
        prompt: "exactly like @video1 but replace the main person with the man in the green shirt from @image1 and keep the monitor lizards from @image1",
        inputs: { generationMode: "v2v" },
      });
      expect(byId.get(clip.frame.cellId)?.inputs?.state).toBe("completed");
      expect(byId.get(clip.edit.cellId)?.inputs?.state).toBe("completed");
    }
    const notebook = day.engine.notebooks.read(run.notebookId!);
    if (!notebook.ok) throw new Error(notebook.error.message);
    const edges = notebook.value.edges.map((edge) => `${edge.source}>${edge.target}:${edge.targetInput}`);
    const character = cellsWithRole(cells, "trending-remake-character")[0]!.id;
    expect(edges).toEqual(expect.arrayContaining([
      `${market!.sourceCellId}>${market!.workingCellId}:segment`,
      `${market!.workingCellId}>${market!.firstFrameCellId}:segment`,
      `${market!.firstFrameCellId}>${market!.frame.generatorCellId}:image`,
      `${character}>${market!.frame.generatorCellId}:image_2`,
      `${market!.frame.generatorCellId}>${market!.frame.cellId}:media`,
      `${market!.workingCellId}>${market!.edit.generatorCellId}:video`,
      `${market!.frame.cellId}>${market!.edit.generatorCellId}:image`,
      `${market!.edit.generatorCellId}>${market!.edit.cellId}:media`,
      `${character}>${street!.frame.generatorCellId}:image_2`,
      `${street!.sourceCellId}>${street!.workingCellId}:segment`,
    ]));
    expect(byId.get(street!.workingCellId)).toMatchObject({ label: "Trim 0s-15s · muted", inputs: { removeAudio: true } });

    expect(result?.finished).toMatchObject({ videoId: street!.videoId, takeArtifactId: street!.edit.artifactId, attempts: 1 });
    expect(cellsWithRole(cells, "trending-remake-finished")).toHaveLength(1);
    expect(listPosts(day.engine).map((post) => [post.runtime.status, post.definition.caption])).toEqual([["draft", street!.plan.captionTh]]);
    expect(await sourceCredit(day.engine, street!.edit.artifactId)).toMatchObject({ handle: "street" });
    const summary = cells.find((cell) => cell.inputs?.workflowRole === "trending-summary")?.prompt ?? "";
    expect(summary).toContain(`Remake: completed; 2 clips, 2 frames, 2 edits; draft ${result!.finished!.postAddress}`);
    expect(summary).toContain("Remake skipped: #1 boxy (rejected:");

    expect(await remakeTrending(control.engine, books, date, { now, automatic: true })).toMatchObject({ stage: "completed" });
    expect(stub.requests).toHaveLength(4);
  }, testBudget(120_000));

  it("gives up on a clip only after Google refuses its frame four times and drafts the next clip's edit", async () => {
    const { control, day, run } = await seedNight({
      delivered: [
        { video: rankedVideo("7712855322238429201", 1, "first"), bytes: clip15 },
        { video: rankedVideo("7712855322238429202", 2, "second"), bytes: clip15 },
      ],
    });
    for (const number of [1, 2, 3, 4]) stub.answers.set(number, { status: 400, message: "生成失败: PUBLIC_ERROR_UNSAFE_GENERATION" });
    const result = await remakeTrending(control.engine, books, date, { now, automatic: true });

    expect(result?.stage, result?.reason).toBe("completed");
    const [first, second] = result!.clips!;
    expect(first!.frame).toMatchObject({ stage: "failed", attempts: 4, reason: expect.stringMatching(/Google's safety filter.*\(gave up after 4 attempts\)$/) });
    expect(first!.edit).toMatchObject({ stage: "skipped", reason: "No frame to edit from" });
    expect(second!.edit.stage).toBe("completed");
    expect(result?.finished?.videoId).toBe(second!.videoId);
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, NB3_PATH, NB3_PATH, NB3_PATH, NB3_PATH, OMNI_PATH]);
    const cells = new Map(notebookCells(day.engine, run.notebookId!).map((cell) => [cell.id, cell]));
    expect(cells.get(first!.frame.cellId)?.inputs).toMatchObject({ state: "error", error: expect.stringContaining("safety filter") });
    expect(cells.get(first!.edit.cellId)?.inputs).toMatchObject({ state: "error", error: "No frame to edit from" });
  }, testBudget(90_000));

  it("tries a refused Omni edit again and keeps the attempt that Google accepts", async () => {
    const { control } = await seedNight({ delivered: [{ video: rankedVideo("7712855322238429251", 1, "talker"), bytes: clip15 }] });
    for (const number of [2, 3]) stub.answers.set(number, { status: 502, message: "视频生成失败: Flow 上游拒绝视频生成：PUBLIC_ERROR_SPEECH_EDIT，请重试" });
    const result = await remakeTrending(control.engine, books, date, { now, automatic: true });

    expect(result?.stage, result?.reason).toBe("completed");
    expect(result?.clips?.[0]?.edit).toMatchObject({ stage: "completed", attempts: 3 });
    expect(result?.clips?.[0]?.edit.reason).toBeUndefined();
    expect(result?.finished?.postCellId).toBeTruthy();
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, OMNI_PATH, OMNI_PATH, OMNI_PATH]);
  }, testBudget(90_000));

  it("keeps making frames while Flow2API takes no videos, then edits them 30 minutes later without repeating finished work", async () => {
    const { control, day, run } = await seedNight({
      delivered: [
        { video: rankedVideo("7712855322238429301", 1, "first"), bytes: clip15 },
        { video: rankedVideo("7712855322238429302", 2, "second"), bytes: clip15 },
      ],
    });
    stub.answers.set(2, { status: 503, message: "No available token" });
    const waiting = await remakeTrending(control.engine, books, date, { now, automatic: true });

    expect(waiting).toMatchObject({ stage: "waiting", outageWaits: 1, nextPollAt: "2026-12-03T01:30:00.000Z" });
    expect(waiting?.reason).toContain("No available token");
    expect(waiting?.candidates.map((entry) => entry.rank)).toEqual([1, 2]);
    expect(waiting?.clips?.map((clip) => [clip.frame.stage, clip.edit.stage, clip.edit.attempts])).toEqual([
      ["completed", "pending", 0], ["completed", "pending", 0],
    ]);
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, OMNI_PATH, NB3_PATH]);

    expect(await remakeTrending(control.engine, books, date, { now: () => new Date("2026-12-03T01:20:00.000Z"), automatic: true }))
      .toMatchObject({ stage: "waiting" });
    expect(stub.requests).toHaveLength(3);

    const done = await remakeTrending(control.engine, books, date, { now: () => new Date("2026-12-03T01:31:00.000Z"), automatic: true });
    expect(done?.stage, done?.reason).toBe("completed");
    expect(done?.outageWaits).toBeUndefined();
    expect(done?.clips?.map((clip) => clip.edit.stage)).toEqual(["completed", "completed"]);
    expect(done?.finished?.videoId).toBe("7712855322238429301");
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, OMNI_PATH, NB3_PATH, OMNI_PATH, OMNI_PATH]);
    expect(cellsWithRole(notebookCells(day.engine, run.notebookId!), "trending-remake-frame-generator")).toHaveLength(2);
  }, testBudget(90_000));

  it.each([
    { status: 503, message: "没有可用的Token进行图片生成。所有Token都处于禁用、冷却、锁定或已过期状态。" },
    { status: 500, message: "生成失败: Flow API text request failed: HTTP Error 401: User is not authenticated" },
  ])("waits without touching later clips when Flow2API takes no images ($status)", async (answer) => {
    const { control } = await seedNight({
      delivered: [
        { video: rankedVideo("7712855322238429351", 1, "first"), bytes: clip15 },
        { video: rankedVideo("7712855322238429352", 2, "second"), bytes: clip15 },
      ],
    });
    stub.answers.set(1, answer);
    const waiting = await remakeTrending(control.engine, books, date, { now, automatic: true });

    expect(waiting).toMatchObject({ stage: "waiting", outageWaits: 1 });
    expect(waiting?.candidates.map((entry) => entry.rank)).toEqual([1]);
    expect(waiting?.clips?.[0]?.frame).toMatchObject({ stage: "pending", attempts: 0 });
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH]);

    const done = await remakeTrending(control.engine, books, date, { now: () => new Date("2026-12-03T01:31:00.000Z"), automatic: true });
    expect(done?.stage, done?.reason).toBe("completed");
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, NB3_PATH, OMNI_PATH, NB3_PATH, OMNI_PATH]);
  }, testBudget(90_000));

  it("counts a generation a restart interrupted as an attempt and gives up after the fourth", async () => {
    const { control } = await seedNight({ delivered: [{ video: rankedVideo("7712855322238429401", 1, "first"), bytes: clip15 }] });
    let arrived!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((resolve) => { arrived = resolve; });
    stub.hold = { number: 2, arrived, released: new Promise<void>((resolve) => { release = resolve; }) };
    const controller = new AbortController();
    const running = remakeTrending(control.engine, books, date, { now, automatic: true }, controller.signal);
    await reached;
    controller.abort();
    await expect(running).rejects.toThrow();
    release();
    stub.hold = null;
    const interrupted = readRuns(control.engine).find((entry) => entry.date === date)!.remake!;
    expect(interrupted.clips?.[0]?.edit).toMatchObject({ stage: "generating", attempts: 1 });
    await updateRun(control.engine, date, (current) => ({
      ...current!,
      remake: { ...interrupted, clips: interrupted.clips!.map((clip) => ({ ...clip, edit: { ...clip.edit, attempts: 4 } })) },
    }));

    const gaveUp = await remakeTrending(control.engine, books, date, { now, automatic: true });
    expect(gaveUp?.stage).toBe("failed");
    expect(gaveUp?.clips?.[0]?.edit).toMatchObject({
      stage: "failed", attempts: 4, reason: "Interrupted before Omni 1.2 Flash answered (gave up after 4 attempts)",
    });
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, OMNI_PATH]);
  }, testBudget(90_000));

  it("resumes an interrupted edit once and finishes the night", async () => {
    const { control } = await seedNight({ delivered: [{ video: rankedVideo("7712855322238429451", 1, "first"), bytes: clip15 }] });
    let arrived!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((resolve) => { arrived = resolve; });
    stub.hold = { number: 2, arrived, released: new Promise<void>((resolve) => { release = resolve; }) };
    const controller = new AbortController();
    const running = remakeTrending(control.engine, books, date, { now, automatic: true }, controller.signal);
    await reached;
    controller.abort();
    await expect(running).rejects.toThrow();
    release();
    stub.hold = null;

    const resumed = await remakeTrending(control.engine, books, date, { now, automatic: true });
    expect(resumed?.stage, resumed?.reason).toBe("completed");
    expect(resumed?.clips?.[0]?.edit).toMatchObject({ stage: "completed", attempts: 2 });
    expect(resumed?.finished?.postCellId).toBeTruthy();
  }, testBudget(90_000));

  it("falls back to GPT Image 2.6 Sunburst after two refused frames and to MiniMax H3 as soon as Flow2API takes no videos", async () => {
    process.env.KIE_API_KEY = "offline-kie-remake-key";
    const { control, day, run } = await seedNight({ delivered: [{ video: rankedVideo("7712855322238429471", 1, "first"), bytes: clip21 }] });
    for (const number of [1, 2]) stub.answers.set(number, { status: 400, message: "生成失败: PUBLIC_ERROR_UNSAFE_GENERATION" });
    stub.answers.set(3, { status: 503, message: "No available token" });
    const result = await remakeTrending(control.engine, books, date, { now, automatic: true });

    expect(result?.stage, result?.reason).toBe("completed");
    expect(result?.outageWaits).toBeUndefined();
    const [clip] = result!.clips!;
    expect(clip!.frame).toMatchObject({ stage: "completed", provider: "kie", attempts: 2, fallbackAttempts: 1 });
    expect(clip!.edit).toMatchObject({ stage: "completed", provider: "kie", attempts: 1, fallbackAttempts: 1, audio: { sourceArtifactId: clip!.sourceArtifactId, hasAudio: true } });
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, NB3_PATH, OMNI_PATH]);
    expect(kie.tasks.map((task) => task.model)).toEqual([SUNBURST_MODEL, MINIMAX_MODEL]);
    expect(kie.tasks[0]!.input).toMatchObject({ aspect_ratio: "9:16", resolution: "2K", prompt: FRAME_TEXT });
    expect(kie.tasks[0]!.input.input_urls).toHaveLength(2);
    expect(kie.tasks[1]!.input).toMatchObject({ aspect_ratio: "9:16", resolution: "2K", duration: 15, prompt: `${EDIT_TEXT} as frame one` });
    expect(kie.tasks[1]!.input.reference_video_urls).toHaveLength(1);
    expect(kie.tasks[1]!.input.reference_image_urls).toHaveLength(1);
    expect(day.engine.usage.recent(20).map((row) => row.provider).sort()).toEqual(["flow2api", "flow2api", "flow2api", "kie", "kie"]);

    const cells = new Map(notebookCells(day.engine, run.notebookId!).map((cell) => [cell.id, cell]));
    expect(cells.get(clip!.frame.generatorCellId)).toMatchObject({ provider: "kie", model: `kie:${SUNBURST_MODEL}`, label: "GPT Image 2.6 Sunburst · #1 first" });
    expect(cells.get(clip!.frame.cellId)).toMatchObject({ provider: "kie", model: `kie:${SUNBURST_MODEL}`, inputs: { state: "completed" } });
    const generator = cells.get(clip!.edit.generatorCellId)!;
    expect(generator).toMatchObject({
      provider: "kie", model: `kie:${MINIMAX_MODEL}`, operation: "reference_to_video", label: "MiniMax H3 · #1 first",
      prompt: "exactly like @video1 but replace the main person with the man in the green shirt from @image1 and keep the monitor lizards from @image1 as frame one",
      inputs: { generationSettings: { aspect_ratio: "9:16", resolution: "2K", duration: 15 } },
    });
    expect(generator.inputs?.generationMode).toBeUndefined();
    expect(cells.get(clip!.edit.cellId)).toMatchObject({ label: "MiniMax H3 edit · #1 first", inputs: { state: "completed" } });
    expect(cellsWithRole([...cells.values()], "trending-remake-finished")[0]?.label).toBe("MiniMax H3 edit — first — Graphics");
    const summary = [...cells.values()].find((cell) => cell.inputs?.workflowRole === "trending-summary")?.prompt ?? "";
    expect(summary).toContain("1 clips, 1 frames, 1 edits, 1 with a Kie fallback");
  }, testBudget(120_000));

  it("fails a step only after two Flow2API and two Kie attempts", async () => {
    process.env.KIE_API_KEY = "offline-kie-remake-key";
    const { control } = await seedNight({ delivered: [{ video: rankedVideo("7712855322238429481", 1, "first"), bytes: clip15 }] });
    for (const number of [1, 2]) stub.answers.set(number, { status: 400, message: "生成失败: PUBLIC_ERROR_UNSAFE_GENERATION" });
    for (const number of [1, 2]) kie.failures.set(number, "content policy violation");
    const result = await remakeTrending(control.engine, books, date, { now, automatic: true });

    expect(result?.stage, result?.reason).toBe("failed");
    expect(result?.clips?.[0]?.frame).toMatchObject({
      stage: "failed", provider: "kie", attempts: 2, fallbackAttempts: 2,
      reason: expect.stringMatching(/\(gave up after 2 Flow2API and 2 GPT Image 2\.6 Sunburst attempts\)$/),
    });
    expect(result?.clips?.[0]?.edit).toMatchObject({ stage: "skipped", reason: "No frame to edit from" });
    expect(stub.requests).toHaveLength(2);
    expect(kie.tasks).toHaveLength(2);
  }, testBudget(90_000));

  it("picks a Kie job up again after a restart instead of submitting a second one", async () => {
    process.env.KIE_API_KEY = "offline-kie-remake-key";
    const { control } = await seedNight({ delivered: [{ video: rankedVideo("7712855322238429485", 1, "first"), bytes: clip15 }] });
    for (const number of [1, 2]) stub.answers.set(number, { status: 400, message: "生成失败: PUBLIC_ERROR_UNSAFE_GENERATION" });
    let polled!: () => void;
    const reached = new Promise<void>((resolve) => { polled = resolve; });
    kie.running = { number: 1, polled };
    const controller = new AbortController();
    const running = remakeTrending(control.engine, books, date, { now, automatic: true }, controller.signal);
    await reached;
    controller.abort();
    await expect(running).rejects.toThrow();
    kie.running = null;
    expect(readRuns(control.engine).find((entry) => entry.date === date)!.remake!.clips?.[0]?.frame)
      .toMatchObject({ stage: "generating", provider: "kie", fallbackAttempts: 1 });

    const resumed = await remakeTrending(control.engine, books, date, { now, automatic: true });
    expect(resumed?.stage, resumed?.reason).toBe("completed");
    expect(resumed?.clips?.[0]?.frame).toMatchObject({ stage: "completed", provider: "kie", fallbackAttempts: 2 });
    expect(kie.tasks.map((task) => task.model)).toEqual([SUNBURST_MODEL]);
  }, testBudget(120_000));

  it("stops after three finished videos and leaves the rest of the ranked clips alone", async () => {
    const { control } = await seedNight({
      delivered: [1, 2, 3, 4, 5].map((rank) => ({ video: rankedVideo(`771285532223842949${rank}`, rank, `clip${rank}`), bytes: rank === 2 ? square : clip15 })),
    });
    const result = await remakeTrending(control.engine, books, date, { now, automatic: true });

    expect(result?.stage, result?.reason).toBe("completed");
    expect(result?.reason).toBe("3 of 3 frames and 3 edits finished");
    expect(result?.candidates.map((entry) => [entry.rank, entry.outcome])).toEqual([[1, "selected"], [2, "rejected"], [3, "selected"], [4, "selected"]]);
    expect(result?.clips?.map((clip) => clip.edit.stage)).toEqual(["completed", "completed", "completed"]);
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, OMNI_PATH, NB3_PATH, OMNI_PATH, NB3_PATH, OMNI_PATH]);
    expect(result?.finished?.videoId).toBe("7712855322238429491");
  }, testBudget(120_000));

  it("stops without Flow2API settings and starts again on demand once they are set", async () => {
    delete process.env.FLOW2API_API_KEY;
    const { control } = await seedNight({ delivered: [{ video: rankedVideo("7712855322238429501", 1, "first"), bytes: clip15 }] });
    const stopped = await remakeTrending(control.engine, books, date, { now, automatic: true });
    expect(stopped).toMatchObject({ stage: "stopped", reason: "FLOW2API_BASE_URL and FLOW2API_API_KEY are required" });

    process.env.FLOW2API_API_KEY = "offline-flow-remake-key";
    expect(await remakeTrending(control.engine, books, date, { now, automatic: true })).toMatchObject({ stage: "stopped" });
    expect(stub.requests).toHaveLength(0);
    const onDemand = await remakeTrending(control.engine, books, date, { now });
    expect(onDemand?.stage, onDemand?.reason).toBe("completed");
    expect(stub.requests.map((request) => request.path)).toEqual([NB3_PATH, OMNI_PATH]);
  }, testBudget(90_000));

  it("skips clips an earlier night's remake used and leaves paid-era records alone unless asked", async () => {
    const used = rankedVideo("7712855322238429601", 1, "used");
    const { control, run } = await seedNight({
      delivered: [{ video: used, bytes: clip15 }, { video: rankedVideo("7712855322238429602", 2, "fresh"), bytes: clip15 }],
    });
    const step = { stage: "completed" as const, generatorCellId: "g", cellId: "c", artifactId: "a", attempts: 1 };
    await writeRun(control.engine, {
      ...run, date: "2026-12-02", dayBookId: "earlier-day-book", notebookId: "earlier", videos: [], downloads: [],
      remake: {
        stage: "completed", startedAt: cutAt, updatedAt: cutAt, candidates: [],
        clips: [{
          videoId: used.videoId, rank: 1, handle: "used", source: "delivered", plan: { captionTh: "", durationSeconds: 15 }, prepared: true,
          sourceArtifactId: "s", sourceCellId: "s", newSourceCell: false, workingArtifactId: "s", workingCellId: "s",
          firstFrameArtifactId: "f", firstFrameCellId: "f", frame: step, edit: step,
        }],
      },
    });
    const legacy: TrendingRemakeRecord = { stage: "stopped", startedAt: cutAt, updatedAt: cutAt, candidates: [], reason: "Flow2API Nano Banana 3 screening failed" };
    await updateRun(control.engine, date, (current) => ({ ...current!, remake: legacy }));

    expect(await remakeTrending(control.engine, books, date, { now, automatic: true })).toEqual(legacy);
    expect(stub.requests).toHaveLength(0);
    const onDemand = await remakeTrending(control.engine, books, date, { now });
    expect(onDemand?.stage, onDemand?.reason).toBe("completed");
    expect(onDemand?.candidates.map((entry) => entry.handle)).toEqual(["fresh"]);
    expect(onDemand?.clips?.map((clip) => clip.handle)).toEqual(["fresh"]);
  }, testBudget(90_000));

  it("enqueues the settled newest cut after switch-on and resumes a waiting remake after its retry time unless paused", async () => {
    const { control, run } = await seedNight({ remake: false, delivered: [] });
    const schedule = readSchedule(control.engine)!;
    async function tick(at: string): Promise<string[]> {
      const queued: string[] = [];
      control.engine.settings.set(`trending.scheduler.${schedule.scheduleId}`, new Date(Date.parse(at) - 60_000).toISOString());
      const scheduler = createTrendingScheduler({
        engines: async () => [control.engine],
        now: () => new Date(at),
        enqueueAndWait: async <T>() => undefined as T,
        enqueue: async (key, payload) => {
          if (payload.type === "trending_remake") queued.push(String(payload.date));
          return control.engine.jobs.queue.enqueue(enqueueOptions(key, payload)).job;
        },
      });
      await scheduler.tick();
      await scheduler.stop();
      return queued;
    }
    const at = "2026-12-03T05:30:00Z";
    await writeRun(control.engine, { ...run, cutAt: "2026-12-03T06:00:00Z", cutCompletedAt: "2026-12-03T04:30:00Z" });
    expect(await tick(at)).toEqual([]);
    await writeSchedule(control.engine, { ...schedule, remake: { enabled: true, enabledAt: "2026-12-03T05:00:00Z" } });
    expect(await tick(at)).toEqual([]);
    await writeRun(control.engine, { ...run, cutAt: "2026-12-03T04:30:00Z", cutCompletedAt: "2026-12-03T05:15:00Z" });
    expect(await tick(at)).toEqual([date]);

    const waiting: TrendingRemakeRecord = {
      stage: "waiting", startedAt: at, updatedAt: at, candidates: [], clips: [], outageWaits: 1, nextPollAt: "2026-12-03T06:00:00Z",
    };
    await writeRun(control.engine, { ...run, date: "2026-12-02", cutCompletedAt: "2026-12-02T05:15:00Z", remake: waiting });
    expect(await tick("2026-12-03T05:45:00Z")).toEqual([date]);
    expect(await tick("2026-12-03T06:01:00Z")).toEqual(["2026-12-02", date]);
    control.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, true);
    expect(await tick("2026-12-03T06:02:00Z")).toEqual([]);
  });

  it("validates the Flow-only remake setting, shows it in status and enqueues on-demand remakes behind the usual guards", async () => {
    const tool = makeTool();
    const created = await tool.handler({ op: "schedule", country: "TH", top_n: 2, criteria: { minViews: 50_000 } });
    expect(created.isError).toBeUndefined();
    const control = books.getByName("tiktok-th-research");
    if (!control.ok) throw new Error(control.error.message);
    const before = readSchedule(control.value.engine)!;
    const nonImage = await control.value.engine.artifacts.create("video", "Not an image");
    if (!nonImage.ok) throw new Error(nonImage.error.message);
    const character = { bookId: control.value.bookId, artifactId: template.characterId };
    for (const invalid of [
      { enabled: true },
      { enabled: true, character, nightlyBudgetUsd: 5 },
      { enabled: true, character, models: ["kie:wan/3-0-video"] },
      { enabled: true, character: { bookId: "missing-book", artifactId: template.characterId } },
      { enabled: true, character: { bookId: control.value.bookId, artifactId: "missing-artifact" } },
      { enabled: true, character: { bookId: control.value.bookId, artifactId: nonImage.value.artifactId } },
    ]) {
      expect((await tool.handler({ op: "schedule", country: "TH", remake: invalid })).isError).toBe(true);
    }
    expect(readSchedule(control.value.engine)).toEqual(before);

    const enabled = await tool.handler({ op: "schedule", country: "TH", remake: { enabled: true, character, ownHandle: "@jtbkk" } });
    expect(enabled.isError).toBeUndefined();
    const { remake, ...rest } = readSchedule(control.value.engine)!;
    const { remake: _none, ...beforeRest } = before;
    expect(rest).toEqual(beforeRest);
    expect(remake).toEqual({ enabledAt: "2026-12-03T01:00:00.000Z", enabled: true, character, ownHandle: "jtbkk" });
    const status = JSON.parse((await tool.handler({ op: "status" })).content[0].text).schedules[0];
    expect(status.remake).toEqual({
      config: remake,
      flow: { configured: true, imageModel: FLOW2API_DEFAULT_IMAGE_MODEL, videoModel: FLOW2API_DEFAULT_VIDEO_MODEL },
      fallback: { configured: false, imageModel: `kie:${SUNBURST_MODEL}`, videoModel: `kie:${MINIMAX_MODEL}` },
      characterAvailable: true,
      lastRun: null,
    });
    expect(parseTrendingCommandArgs("remake TH 2026-12-03")).toEqual({ op: "remake", country: "TH", date: "2026-12-03" });
  }, testBudget(60_000));

  it("guards on-demand remakes behind automation, settled downloads and an enabled setting", async () => {
    const { control, day, run } = await seedNight({ delivered: [{ video: rankedVideo("7712855322238429701", 1, "first"), bytes: clip15 }] });
    const tool = makeTool();
    control.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, true);
    expect(await remakeTrending(control.engine, books, date, { now })).toBeUndefined();
    expect((await tool.handler({ op: "remake", country: "TH", date })).content[0].text).toContain("paused");
    control.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, false);
    day.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, true);
    expect((await tool.handler({ op: "remake", country: "TH", date })).content[0].text).toContain("paused");
    day.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, false);
    expect((await tool.handler({ op: "remake", country: "TH", date: "2026-11-01" })).isError).toBe(true);
    await updateRun(control.engine, date, () => ({ ...run, downloads: [{ ...run.downloads[0]!, status: "pending" }] }));
    expect((await tool.handler({ op: "remake", country: "TH", date })).isError).toBe(true);
    await writeRun(control.engine, run);

    const enqueued = await tool.handler({ op: "remake", country: "TH", date });
    expect(enqueued.isError).toBeUndefined();
    const parsed = JSON.parse(enqueued.content[0].text) as { date: string; timezone: string; jobs: Array<{ jobId: number }> };
    expect(parsed).toMatchObject({ date, timezone: "Asia/Bangkok" });
    expect(control.engine.jobs.queue.get(parsed.jobs[0]!.jobId)?.payload).toEqual({ type: "trending_remake", bookId: control.bookId, date, onDemand: true });
    await tool.handler({ op: "schedule", country: "TH", remake: { enabled: false } });
    expect((await tool.handler({ op: "remake", country: "TH", date })).content[0].text).toContain("disabled");
    expect(stub.requests).toHaveLength(0);
  }, testBudget(60_000));
});
