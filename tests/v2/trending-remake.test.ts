import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BOOK_AUTOMATION_PAUSED_KEY, type Engine } from "videobook-engine";
import { BookManager } from "../../server/src/book-manager.js";
import { probeVideo, runFfmpeg } from "../../server/src/ffmpeg.js";
import { readGraphicsDraft } from "../../server/src/graphics/drafts.js";
import { sourceCredit } from "../../server/src/graphics/credit.js";
import { planVideoTranscriptJobs, shouldEnqueueAutomaticTagging } from "../../server/src/jobs/process-video.js";
import { cutTrending } from "../../server/src/jobs/trending-cut.js";
import { retryTrending } from "../../server/src/jobs/trending-retry.js";
import { configureProviderEndpoints } from "../../server/src/media/endpoints.js";
import { listPosts } from "../../server/src/posts/post-store.js";
import { enqueueOptions } from "../../server/src/queue.js";
import { testBudget } from "../../server/src/test-budget.js";
import { redirectFalStorage } from "../../server/src/test-short-stub.js";
import { trendingResearchDef } from "../../server/src/tools/trending-research.js";
import { declinesTranscription } from "../../server/src/transcript-components.js";
import { ensureControlBook } from "../../server/src/trending/control-book.js";
import { buildDayBook } from "../../server/src/trending/day-book.js";
import { readRuns, readSchedule, writeRun } from "../../server/src/trending/ledger.js";
import { remakeTrending, type RunnerUpDownloader } from "../../server/src/trending/remake.js";
import { createTrendingScheduler } from "../../server/src/trending/scheduler.js";
import type { RankedVideo, TrendingRunRecord, TrendingSchedule } from "../../server/src/trending/types.js";
import { parseTrendingCommandArgs } from "../../src/lib/command-registry.js";
import { cutAt, schedule as baseSchedule, sighting } from "./trending-fixtures.js";

interface FakeOpenAiAnswer {
  status?: number;
  body?: unknown;
  decision?: Record<string, unknown>;
}

interface FakeFalBehavior {
  submitStatus?: number;
  submitBody?: unknown;
  pollStatuses?: Array<{ status: "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED"; error?: string }>;
  pollHttpStatus?: number;
  pollHttpBody?: unknown;
  resultVideoKey?: string | null;
}

interface ProviderStub {
  baseURL: string;
  openaiRequests: Array<Record<string, unknown>>;
  falSubmissions: Array<{ path: string; body: Record<string, unknown>; noRetry: string | undefined }>;
  falStatusPolls: string[];
  falResultPolls: string[];
  uploads: Map<string, Buffer>;
  openaiQueue: FakeOpenAiAnswer[];
  falBehavior: FakeFalBehavior;
  reset(): void;
  close(): Promise<void>;
}

function readReqBody(request: IncomingMessage): Promise<Buffer> {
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

function openaiResponseBody(decision: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "resp_remake",
    object: "response",
    created_at: 0,
    status: "completed",
    model: "gpt-5.6-sol",
    output: [
      {
        type: "message",
        id: "msg_1",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: JSON.stringify(decision), annotations: [] }],
      },
    ],
    instructions: null,
    previous_response_id: null,
    temperature: null,
    top_p: null,
    max_output_tokens: null,
    store: false,
    tools: [],
    reasoning: null,
    text: { format: { type: "text" } },
    usage: { input_tokens: 1200, output_tokens: 400, total_tokens: 1600 },
    error: null,
    incomplete_details: null,
    metadata: {},
  };
}

async function startProviderStub(videos: Record<string, Buffer>): Promise<ProviderStub> {
  let requestCounter = 0;
  const pollIndexByRequest = new Map<string, number>();

  const stub: ProviderStub = {
    baseURL: "",
    openaiRequests: [],
    falSubmissions: [],
    falStatusPolls: [],
    falResultPolls: [],
    uploads: new Map(),
    openaiQueue: [],
    falBehavior: {},
    reset() {
      this.openaiRequests.length = 0;
      this.falSubmissions.length = 0;
      this.falStatusPolls.length = 0;
      this.falResultPolls.length = 0;
      this.uploads.clear();
      this.openaiQueue.length = 0;
      this.falBehavior = {};
      requestCounter = 0;
      pollIndexByRequest.clear();
    },
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };

  const server: Server = createServer(async (request, response) => {
    const body = await readReqBody(request);
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const method = request.method ?? "GET";
    const path = url.pathname;

    if (method === "POST" && path === "/rest.fal.ai/storage/upload/initiate") {
      const { file_name: name } = JSON.parse(body.toString()) as { file_name: string };
      return sendJson(response, {
        file_url: `${stub.baseURL}/uploaded/${name}`,
        upload_url: `${stub.baseURL}/fal-storage/${name}`,
      });
    }
    if (method === "PUT" && path.startsWith("/fal-storage/")) {
      stub.uploads.set(`${stub.baseURL}/uploaded/${path.slice("/fal-storage/".length)}`, body);
      response.writeHead(200).end();
      return;
    }
    if (method === "POST" && path.endsWith("/responses")) {
      stub.openaiRequests.push(JSON.parse(body.toString()) as Record<string, unknown>);
      const next = stub.openaiQueue.shift();
      if (!next) {
        return sendJson(response, { error: { message: "No OpenAI answer queued" } }, 500);
      }
      if (next.status && next.status >= 400) {
        return sendJson(response, next.body ?? { error: { message: `HTTP ${next.status}` } }, next.status);
      }
      return sendJson(response, openaiResponseBody(next.decision ?? {}));
    }
    if (method === "POST" && path === "/heygen/heygen-video/reference-to-video") {
      const parsed = JSON.parse(body.toString()) as Record<string, unknown>;
      const noRetry = typeof request.headers["x-fal-no-retry"] === "string" ? request.headers["x-fal-no-retry"] : undefined;
      stub.falSubmissions.push({ path, body: parsed, noRetry });
      if (stub.falBehavior.submitStatus && stub.falBehavior.submitStatus >= 400) {
        return sendJson(response, stub.falBehavior.submitBody ?? { detail: "Fal rejected" }, stub.falBehavior.submitStatus);
      }
      requestCounter += 1;
      const requestId = `heygen-req-${requestCounter}`;
      return sendJson(response, {
        request_id: requestId,
        status: "IN_QUEUE",
        status_url: `${stub.baseURL}/heygen/heygen-video/requests/${requestId}/status`,
        response_url: `${stub.baseURL}/heygen/heygen-video/requests/${requestId}`,
      });
    }
    const statusMatch = /^\/heygen\/heygen-video\/requests\/([^/]+)\/status$/u.exec(path);
    if (method === "GET" && statusMatch) {
      const reqId = statusMatch[1]!;
      stub.falStatusPolls.push(reqId);
      if (stub.falBehavior.pollHttpStatus && stub.falBehavior.pollHttpStatus >= 400) {
        return sendJson(response, stub.falBehavior.pollHttpBody ?? { detail: "Poll error" }, stub.falBehavior.pollHttpStatus);
      }
      const list = stub.falBehavior.pollStatuses ?? [{ status: "COMPLETED" }];
      const idx = pollIndexByRequest.get(reqId) ?? 0;
      const current = list[Math.min(idx, list.length - 1)]!;
      pollIndexByRequest.set(reqId, idx + 1);
      return sendJson(response, {
        request_id: reqId,
        status: current.status,
        ...(current.error ? { error: current.error } : {}),
      });
    }
    const resultMatch = /^\/heygen\/heygen-video\/requests\/([^/]+)$/u.exec(path);
    if (method === "GET" && resultMatch) {
      const reqId = resultMatch[1]!;
      stub.falResultPolls.push(reqId);
      const key = stub.falBehavior.resultVideoKey === undefined ? "output15" : stub.falBehavior.resultVideoKey;
      if (key === null) return sendJson(response, {});
      return sendJson(response, {
        video: { url: `${stub.baseURL}/files/${key}.mp4`, content_type: "video/mp4" },
      });
    }
    const fileMatch = /^\/files\/([^/.]+)\.mp4$/u.exec(path);
    if (method === "GET" && fileMatch && videos[fileMatch[1]!]) {
      response.writeHead(200, { "content-type": "video/mp4" });
      response.end(videos[fileMatch[1]!]);
      return;
    }
    response.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stub.baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return stub;
}

async function makeTestMp4(dir: string, name: string, durationSec: number, color: string): Promise<Buffer> {
  const path = join(dir, `${name}.mp4`);
  await runFfmpeg([
    "-y",
    "-f", "lavfi", "-i", `color=c=${color}:s=144x256:r=12:d=${durationSec}`,
    "-f", "lavfi", "-i", `anullsrc=r=44100:cl=mono:d=${durationSec}`,
    "-shortest",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "64k",
    "-movflags", "+faststart",
    path,
  ]);
  return readFile(path);
}

async function makeTestPng(): Promise<Buffer> {
  return sharp({
    create: { width: 128, height: 192, channels: 3, background: { r: 64, g: 128, b: 64 } },
  }).png().toBuffer();
}

function makeRankedVideo(
  videoId: string,
  rank: number,
  handle: string,
  overrides: Partial<RankedVideo> = {},
): RankedVideo {
  return {
    ...sighting(videoId, {
      author: { handle },
      url: `https://www.tiktok.com/@${handle}/video/${videoId}`,
      durationSeconds: 15,
    }),
    rank,
    sources: ["omkar"],
    fallback: false,
    ...overrides,
  };
}

function usableDecision(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    usable: true,
    rejectReason: null,
    hasSingleAdultPerson: true,
    hasChildSubject: false,
    hasObstructingText: false,
    swapTarget: "the man feeding the kittens",
    windowStartSeconds: 0,
    windowEndSeconds: 15,
    heygenPrompt: "exactly same as @video1 replace the man feeding the kittens with the man in the green shirt @image1 no talking no osg",
    headlineTh: "ลูกแมวเกาะกำแพงรอกินขนม",
    captionTh: "เกาะรอขนม 🐱😋\n\n#fyp #bkk #ลูกแมว #ขนมแมว",
    ...overrides,
  };
}

function rejectedDecision(reason: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    usable: false,
    rejectReason: reason,
    hasSingleAdultPerson: false,
    hasChildSubject: false,
    hasObstructingText: false,
    swapTarget: "",
    windowStartSeconds: 0,
    windowEndSeconds: 0,
    heygenPrompt: "",
    headlineTh: "",
    captionTh: "",
    ...overrides,
  };
}

describe("trending nightly HeyGen remake", () => {
  let fixturesDir = "";
  let media15: Buffer;
  let media21: Buffer;
  let output15: Buffer;
  let characterPng: Buffer;
  let stub: ProviderStub;

  let root = "";
  let books: BookManager;
  let restoreEndpoints: (() => void) | undefined;
  let restoreStorage: (() => void) | undefined;
  const savedEnv = {
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    FAL_API_KEY: process.env.FAL_API_KEY,
    VIDEOBOOK_HAR_CAPTURE: process.env.VIDEOBOOK_HAR_CAPTURE,
  };

  beforeAll(async () => {
    fixturesDir = await mkdtemp(join(tmpdir(), "trending-remake-fixtures-"));
    [media15, media21, output15, characterPng] = await Promise.all([
      makeTestMp4(fixturesDir, "clip15", 15, "navy"),
      makeTestMp4(fixturesDir, "clip21", 21, "teal"),
      makeTestMp4(fixturesDir, "output15", 15, "olive"),
      makeTestPng(),
    ]);
    stub = await startProviderStub({ output15 });
  }, testBudget(90_000));

  afterAll(async () => {
    await stub?.close();
    if (fixturesDir) await rm(fixturesDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    stub.reset();
    root = await mkdtemp(join(tmpdir(), "trending-remake-"));
    books = new BookManager({ libraryDir: root });
    process.env.OPENAI_API_KEY = "offline-openai-remake-key";
    process.env.FAL_API_KEY = "offline-fal-remake-key";
    process.env.VIDEOBOOK_HAR_CAPTURE = "off";
    restoreStorage = redirectFalStorage(stub.baseURL);
    restoreEndpoints = configureProviderEndpoints({
      falQueueBaseURL: stub.baseURL,
      openaiBaseURL: `${stub.baseURL}/v1`,
      pollIntervalMs: 10,
      timeoutMs: testBudget(15_000),
    });
  });

  afterEach(async () => {
    restoreEndpoints?.();
    restoreStorage?.();
    await books?.close();
    if (savedEnv.OPENAI_API_KEY === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = savedEnv.OPENAI_API_KEY;
    if (savedEnv.FAL_API_KEY === undefined) delete process.env.FAL_API_KEY;
    else process.env.FAL_API_KEY = savedEnv.FAL_API_KEY;
    if (savedEnv.VIDEOBOOK_HAR_CAPTURE === undefined) delete process.env.VIDEOBOOK_HAR_CAPTURE;
    else process.env.VIDEOBOOK_HAR_CAPTURE = savedEnv.VIDEOBOOK_HAR_CAPTURE;
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  async function seedCharacterImage(engine: Engine): Promise<string> {
    const created = await engine.artifacts.create("image", "Man in the green shirt");
    if (!created.ok) throw new Error(created.error.message);
    const written = await engine.files.write(created.value.artifactId, "original.png", characterPng);
    if (!written.ok) throw new Error(written.error.message);
    await engine.metadata.artifacts.write(created.value.artifactId, "original", {
      width: 128,
      height: 192,
      origin: "upload",
    });
    return created.value.artifactId;
  }

  async function seedDayBookRun(input: {
    date?: string;
    nightlyBudgetUsd?: number;
    remakeEnabled?: boolean;
    delivered: Array<{ video: RankedVideo; bytes?: Buffer; status?: "completed" | "failed"; error?: string }>;
    runnersUp?: RankedVideo[];
    ownHandle?: string;
  }) {
    const date = input.date ?? "2026-12-03";
    const schedule: TrendingSchedule = {
      ...baseSchedule,
      ranking: "authentic",
      topN: Math.max(2, input.delivered.length),
      substituteFailures: true,
    };
    const control = await ensureControlBook(books, schedule);
    const characterArtifactId = await seedCharacterImage(control.engine);
    const updatedSchedule: TrendingSchedule = {
      ...schedule,
      ...(input.remakeEnabled !== false ? {
        remake: {
          enabled: true,
          nightlyBudgetUsd: input.nightlyBudgetUsd ?? 1.5,
          character: {
            bookId: control.bookId,
            artifactId: characterArtifactId,
            description: "the man in the green shirt",
          },
          ...(input.ownHandle ? { ownHandle: input.ownHandle } : {}),
        },
      } : {}),
    };
    await ensureControlBook(books, updatedSchedule);

    const videos = input.delivered.map((item) => item.video);
    const artifactsByVideo = new Map<string, string>();
    const dayBook = await buildDayBook(books, updatedSchedule, date, videos, {
      cutAt,
      ranking: "authentic",
      createVideoArtifact: async (_rank, video, dayEngine) => {
        const created = await dayEngine.artifacts.create("video", `#${video.rank} ${video.author.handle}`);
        if (!created.ok) throw new Error(created.error.message);
        const item = input.delivered.find((candidate) => candidate.video.videoId === video.videoId)!;
        if (item.bytes) {
          const wrote = await dayEngine.files.write(created.value.artifactId, "original.mp4", item.bytes);
          if (!wrote.ok) throw new Error(wrote.error.message);
        }
        await dayEngine.metadata.artifacts.write(created.value.artifactId, "original", {
          origin: "download",
          source_url: video.url,
          webpage_url: video.url,
          platform: "TikTok",
          uploader: video.author.handle,
          transcribe: false,
          research: {
            rank: video.rank,
            videoId: video.videoId,
            date,
            scheduleId: updatedSchedule.scheduleId,
            downstream: { transcribe: false, translateTo: [], analyze: false },
          },
        });
        artifactsByVideo.set(video.videoId, created.value.artifactId);
        return created.value.artifactId;
      },
    });

    const run: TrendingRunRecord = {
      date,
      cutAt,
      ranking: "authentic",
      dayBookId: dayBook.bookId,
      notebookId: dayBook.notebookId,
      videos,
      ...(input.runnersUp ? { runnersUp: input.runnersUp } : {}),
      completed: true,
      downloads: input.delivered.map((item) => ({
        videoId: item.video.videoId,
        artifactId: artifactsByVideo.get(item.video.videoId),
        status: item.status ?? "completed",
        ...(item.error ? { error: item.error } : {}),
      })),
      spend: 0,
      errors: [],
    };
    await writeRun(control.engine, run);
    const day = books.get(dayBook.bookId);
    if (!day.ok) throw new Error(day.error.message);
    return { control, day: day.value, schedule: updatedSchedule, run, characterArtifactId, date };
  }

  function makeTool() {
    return trendingResearchDef(books, {
      now: () => new Date("2026-12-03T01:00:00.000Z"),
      enqueue: async (key, payload) => {
        const selected = books.get(String(payload.bookId));
        if (!selected.ok) throw new Error(selected.error.message);
        return selected.value.engine.jobs.queue.enqueue(enqueueOptions(key, payload)).job;
      },
    });
  }

  it("validates remake settings on save, defaults off without mutating other schedule fields, and exposes them in status", async () => {
    const tool = makeTool();
    const initial = await tool.handler({
      op: "schedule",
      country: "TH",
      top_n: 2,
      substitute_failures: true,
      criteria: { brief: "Original brief", maxAgeDays: 90 },
    });
    expect(initial.isError).toBeUndefined();
    const control = books.getByName("tiktok-th-research");
    if (!control.ok) throw new Error(control.error.message);
    const beforeSchedule = readSchedule(control.value.engine)!;
    expect(beforeSchedule).not.toHaveProperty("remake");

    const statusOff = JSON.parse((await tool.handler({ op: "status" })).content[0].text).schedules[0];
    expect(statusOff.remake).toEqual({
      config: { enabled: false },
      characterAvailable: null,
      lastRun: null,
    });

    const imageId = await seedCharacterImage(control.value.engine);
    const nonImage = await control.value.engine.artifacts.create("video", "Not an image");
    if (!nonImage.ok) throw new Error(nonImage.error.message);

    for (const invalidRemake of [
      { enabled: true },
      { enabled: true, nightlyBudgetUsd: 0, character: { bookId: control.value.bookId, artifactId: imageId } },
      { enabled: true, nightlyBudgetUsd: 1.5 },
      { enabled: true, nightlyBudgetUsd: 1.5, character: { bookId: "missing-book", artifactId: imageId } },
      { enabled: true, nightlyBudgetUsd: 1.5, character: { bookId: control.value.bookId, artifactId: "missing-artifact" } },
      { enabled: true, nightlyBudgetUsd: 1.5, character: { bookId: control.value.bookId, artifactId: nonImage.value.artifactId } },
    ]) {
      const rejected = await tool.handler({ op: "schedule", country: "TH", remake: invalidRemake });
      expect(rejected.isError).toBe(true);
    }
    expect(readSchedule(control.value.engine)).toEqual(beforeSchedule);

    const enabled = await tool.handler({
      op: "schedule",
      country: "TH",
      remake: {
        enabled: true,
        nightlyBudgetUsd: 1.5,
        character: { bookId: control.value.bookId, artifactId: imageId },
        ownHandle: "@jtbkk",
      },
    });
    expect(enabled.isError).toBeUndefined();
    const afterSchedule = readSchedule(control.value.engine)!;
    const { remake: savedRemake, ...restAfter } = afterSchedule;
    expect(restAfter).toEqual(beforeSchedule);
    expect(savedRemake).toEqual({
      enabled: true,
      nightlyBudgetUsd: 1.5,
      character: { bookId: control.value.bookId, artifactId: imageId },
      ownHandle: "jtbkk",
    });

    const statusOn = JSON.parse((await tool.handler({ op: "status" })).content[0].text).schedules[0];
    expect(statusOn.remake).toEqual({
      config: savedRemake,
      characterAvailable: true,
      lastRun: null,
    });
    expect(parseTrendingCommandArgs("remake TH 2026-12-03")).toEqual({
      op: "remake",
      country: "TH",
      date: "2026-12-03",
    });
  }, testBudget(60_000));

  it("(1) runs a full 15 s one-person night into HeyGen, povcat2 graphics with inherited credit, and TikTok draft Post with zero analyze_video or transcription", async () => {
    const clip = makeRankedVideo("7712855322238422292", 1, "kezzo819", {
      caption: "ลูกแมวเกาะกำแพงรอกินขนม",
      authentic: {
        score: 0.72,
        organic: 0.65,
        verdict: { kind: "candid", fit: 8, cover: true, why: "A man kneels beside a wall feeding kittens." },
      },
    });
    const { control, day, run, date } = await seedDayBookRun({
      delivered: [{ video: clip, bytes: media15 }],
      ownHandle: "jtbkk",
    });
    stub.openaiQueue.push({ decision: usableDecision() });

    const beforeNotebook = day.engine.notebooks.read(run.notebookId!);
    const beforeResearchCells = beforeNotebook.ok
      ? beforeNotebook.value.cells.map((c) => ({ id: c.id, slot: c.slot }))
      : [];

    const result = await remakeTrending(control.engine, books, date, { pollIntervalMs: 10, pollTimeoutMs: testBudget(10_000) });
    expect(result).toMatchObject({
      stage: "completed",
      selectedVideoId: clip.videoId,
      selectedRank: 1,
      selectedHandle: "kezzo819",
      nightlyBudgetUsd: 1.5,
      generationAttempted: true,
      providerRequestId: "heygen-req-1",
    });
    expect(result?.spendUsd).toBeGreaterThan(0.9);
    expect(result?.spendUsd).toBeLessThanOrEqual(1.5);

    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.falSubmissions).toHaveLength(1);
    expect(stub.falSubmissions[0]?.noRetry).toBe("1");
    expect(stub.falSubmissions[0]?.body).toMatchObject({
      duration: 15,
      prompt_enhancement: "ultraquality",
      enable_safety_checker: false,
      resolution: "2k",
      aspect_ratio: "9:16",
    });
    expect(String(stub.falSubmissions[0]?.body.prompt)).toContain("the man in the green shirt");
    expect(String(stub.falSubmissions[0]?.body.prompt)).toContain("no talking no osg");

    const credit = await sourceCredit(day.engine, result!.generationArtifactId!);
    expect(credit).toMatchObject({ platform: "TikTok", handle: "kezzo819", text: "TikTok/@kezzo819" });

    const draft = readGraphicsDraft(day.engine, result!.generationArtifactId!);
    expect(draft?.document.layers.some((layer) =>
      layer.kind === "text" && layer.items.some((item) => item.text === "jtbkk + kezzo819"))).toBe(true);
    expect(draft?.document.layers.some((layer) =>
      layer.kind === "text" && layer.items.some((item) => item.text === "ลูกแมวเกาะกำแพงรอกินขนม"))).toBe(true);

    const posts = listPosts(day.engine);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      id: result?.postCellId,
      definition: {
        platform: "tiktok",
        caption: "เกาะรอขนม 🐱😋\n\n#fyp #bkk #ลูกแมว #ขนมแมว",
      },
      runtime: {
        status: "draft",
      },
    });
    expect(posts[0]?.runtime.icloud).toBeUndefined();
    expect(posts[0]?.runtime.download).toBeUndefined();
    expect(posts[0]?.runtime.url).toBeUndefined();

    const notebook = day.engine.notebooks.read(run.notebookId!);
    if (!notebook.ok) throw new Error(notebook.error.message);
    for (const originalCell of beforeResearchCells) {
      const current = notebook.value.cells.find((cell) => cell.id === originalCell.id);
      expect(current?.slot).toEqual(originalCell.slot);
    }
    const summaryCell = notebook.value.cells.find((cell) => cell.inputs?.workflowRole === "trending-summary");
    expect(summaryCell?.prompt).toContain("Remake: completed");
    expect(summaryCell?.prompt).toContain("picked #1 kezzo819");

    const genMeta = await day.engine.metadata.artifacts.read<Record<string, unknown>>(result!.generationArtifactId!, "original");
    const finMeta = await day.engine.metadata.artifacts.read<Record<string, unknown>>(result!.finishedArtifactId!, "original");
    expect(genMeta.ok && declinesTranscription(genMeta.value)).toBe(true);
    expect(finMeta.ok && declinesTranscription(finMeta.value)).toBe(true);
    expect(day.engine.jobs.queue.list({ type: "analyze_video" })).toEqual([]);
    expect(day.engine.jobs.queue.list({ type: "transcribe_video_audio" })).toEqual([]);
    expect(day.engine.jobs.queue.list({ type: "transcribe" })).toEqual([]);
    expect(day.engine.jobs.queue.list({ type: "tag_asset" })).toEqual([]);
    expect(day.engine.jobs.queue.list({ type: "describe_image" })).toEqual([]);

    expect(shouldEnqueueAutomaticTagging({ skipAssetTagging: true, provenance: {} })).toBe(false);
    expect(shouldEnqueueAutomaticTagging({ provenance: { research: { downstream: { analyze: false } } } })).toBe(false);
    expect(planVideoTranscriptJobs({
      skipDownstreamJobs: true,
      hasAudio: true,
      assetId: result!.generationArtifactId!,
      assetDir: "/tmp",
      bookId: day.bookId,
      videoFilename: "original.mp4",
      identity: "hash",
      audioHash: "audio",
      hasOpenAiKey: true,
      hasElevenLabsKey: true,
    })).toEqual([]);
  }, testBudget(90_000));

  it("(2) trims clips longer than 15 s and sends duration <= 15 s to HeyGen with credit preserved through the trim", async () => {
    const clip = makeRankedVideo("7712810668663065908", 1, "poppular", {
      durationSeconds: 21,
      caption: "เขากลับมาแล้วพี่แจ๊ค",
    });
    const { control, day, date } = await seedDayBookRun({
      delivered: [{ video: clip, bytes: media21 }],
      ownHandle: "jtbkk",
    });
    stub.openaiQueue.push({
      decision: usableDecision({
        swapTarget: "the man walking along the pier",
        windowStartSeconds: 4,
        windowEndSeconds: 18,
        heygenPrompt: "exactly same as @video1 replace the man walking along the pier with the man in the green shirt @image1 no talking no osg",
      }),
    });

    const result = await remakeTrending(control.engine, books, date, { pollIntervalMs: 10, pollTimeoutMs: testBudget(10_000) });
    expect(result?.stage).toBe("completed");
    expect(result?.workingArtifactId).not.toBe(result?.sourceArtifactId);
    expect(stub.falSubmissions).toHaveLength(1);
    expect(Number(stub.falSubmissions[0]?.body.duration)).toBeLessThanOrEqual(15);
    expect(Number(stub.falSubmissions[0]?.body.duration)).toBe(14);

    const manifest = await day.engine.files.manifest(result!.workingArtifactId!);
    if (!manifest.ok) throw new Error(manifest.error.message);
    const trimmedProbe = await probeVideo(join(manifest.value.path, "original.mp4"));
    expect(trimmedProbe.duration).toBeLessThanOrEqual(15.05);

    const credit = await sourceCredit(day.engine, result!.finishedArtifactId!);
    expect(credit?.handle).toBe("poppular");
  }, testBudget(90_000));

  it("(3) skips personless delivered clips, moves past a refused runner-up download, and picks the next usable runner-up", async () => {
    const cat = makeRankedVideo("1001", 1, "catonly", {
      authentic: {
        score: 0.8,
        organic: 0.8,
        verdict: { kind: "candid", fit: 7, cover: true, why: "A stray cat sleeps on a scooter; no person is shown." },
      },
    });
    const child = makeRankedVideo("1002", 2, "kidclip", {
      authentic: {
        score: 0.78,
        organic: 0.75,
        verdict: { kind: "candid", fit: 8, cover: true, why: "A playful moment at a market stall." },
      },
    });
    const geoBlocked = makeRankedVideo("1003", 3, "blockedclip");
    const runnerWinner = makeRankedVideo("1004", 4, "goodrunner");

    const { control, day, date } = await seedDayBookRun({
      delivered: [
        { video: cat, bytes: media15 },
        { video: child, bytes: media15 },
      ],
      runnersUp: [geoBlocked, runnerWinner],
      ownHandle: "jtbkk",
    });

    stub.openaiQueue.push(
      { decision: rejectedDecision("Main subject is a child", { hasChildSubject: true, hasSingleAdultPerson: false }) },
      { decision: usableDecision({ swapTarget: "the man at the fuel pump" }) },
    );

    const downloadedIds: string[] = [];
    const downloadRunnerUp: RunnerUpDownloader = async ({ day: dayEngine, video, artifactId }) => {
      downloadedIds.push(video.videoId);
      if (video.videoId === geoBlocked.videoId) {
        throw new Error("geo-blocked: 1003: TikTok shows this post only in its home region (status code 10231, cross_border_violation)");
      }
      const wrote = await dayEngine.files.write(artifactId, "original.mp4", media15);
      if (!wrote.ok) throw new Error(wrote.error.message);
    };

    const result = await remakeTrending(control.engine, books, date, {
      pollIntervalMs: 10,
      pollTimeoutMs: testBudget(10_000),
      downloadRunnerUp,
    });
    expect(result?.stage).toBe("completed");
    expect(result?.selectedVideoId).toBe(runnerWinner.videoId);
    expect(result?.selectedHandle).toBe("goodrunner");
    expect(downloadedIds).toEqual([geoBlocked.videoId, runnerWinner.videoId]);
    expect(stub.openaiRequests).toHaveLength(2);
    expect(result?.candidates.map((c) => [c.videoId, c.outcome])).toEqual([
      [cat.videoId, "skipped-verdict"],
      [child.videoId, "rejected"],
      [geoBlocked.videoId, "download-failed"],
      [runnerWinner.videoId, "selected"],
    ]);
    const credit = await sourceCredit(day.engine, result!.finishedArtifactId!);
    expect(credit?.handle).toBe("goodrunner");
  }, testBudget(90_000));

  it("(4) stops after checking at most 3 candidates with zero HeyGen spend when none is usable and reports all reasons", async () => {
    const c1 = makeRankedVideo("2001", 1, "u1");
    const c2 = makeRankedVideo("2002", 2, "u2");
    const c3 = makeRankedVideo("2003", 3, "u3");
    const c4 = makeRankedVideo("2004", 4, "u4");

    const { control, day, run, date } = await seedDayBookRun({
      delivered: [
        { video: c1, bytes: media15 },
        { video: c2, bytes: media15 },
      ],
      runnersUp: [c3, c4],
    });

    stub.openaiQueue.push(
      { decision: rejectedDecision("Animal-only clip with no person") },
      { decision: rejectedDecision("Burned-in captions cover the person", { hasSingleAdultPerson: true, hasObstructingText: true }) },
      { decision: rejectedDecision("Main subject is a toddler", { hasChildSubject: true }) },
      { decision: usableDecision() },
    );

    const downloadRunnerUp: RunnerUpDownloader = async ({ day: dayEngine, artifactId }) => {
      const wrote = await dayEngine.files.write(artifactId, "original.mp4", media15);
      if (!wrote.ok) throw new Error(wrote.error.message);
    };

    const result = await remakeTrending(control.engine, books, date, {
      pollIntervalMs: 10,
      pollTimeoutMs: testBudget(10_000),
      downloadRunnerUp,
    });
    expect(result?.stage).toBe("skipped");
    expect(stub.openaiRequests).toHaveLength(3);
    expect(stub.falSubmissions).toHaveLength(0);
    expect(result?.candidates).toHaveLength(3);

    const tool = makeTool();
    const status = JSON.parse((await tool.handler({ op: "status", date })).content[0].text).schedules[0];
    expect(status.remake.lastRun.stage).toBe("skipped");
    expect(status.remake.lastRun.candidates).toHaveLength(3);

    const notebook = day.engine.notebooks.read(run.notebookId!);
    if (!notebook.ok) throw new Error(notebook.error.message);
    const summaryCell = notebook.value.cells.find((cell) => cell.inputs?.workflowRole === "trending-summary");
    expect(summaryCell?.prompt).toContain("Remake: skipped");
    expect(summaryCell?.prompt).toContain("u1");
    expect(summaryCell?.prompt).toContain("u2");
    expect(summaryCell?.prompt).toContain("u3");
  }, testBudget(90_000));

  it("(5) enforces nightlyBudgetUsd before each paid call and skips calls that do not fit", async () => {
    const clipA = makeRankedVideo("3001", 1, "tinycap");
    const runTiny = await seedDayBookRun({
      date: "2026-12-01",
      nightlyBudgetUsd: 0.01,
      delivered: [{ video: clipA, bytes: media15 }],
    });
    const tinyResult = await remakeTrending(runTiny.control.engine, books, runTiny.date, { pollIntervalMs: 10 });
    expect(tinyResult?.stage).toBe("stopped");
    expect(tinyResult?.reason).toContain("budget");
    expect(stub.openaiRequests).toHaveLength(0);
    expect(stub.falSubmissions).toHaveLength(0);

    stub.reset();
    const clipB = makeRankedVideo("3002", 1, "halfcap");
    const runHalf = await seedDayBookRun({
      date: "2026-12-02",
      nightlyBudgetUsd: 0.5,
      delivered: [{ video: clipB, bytes: media15 }],
    });
    stub.openaiQueue.push({ decision: usableDecision() });
    const halfResult = await remakeTrending(runHalf.control.engine, books, runHalf.date, { pollIntervalMs: 10 });
    expect(halfResult?.stage).toBe("stopped");
    expect(halfResult?.reason).toContain("HeyGen estimate");
    expect(halfResult?.generationAttempted).toBeUndefined();
    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.falSubmissions).toHaveLength(0);
  }, testBudget(90_000));

  it("(6) never retries a failed or refused HeyGen generation and stops immediately on 402/403", async () => {
    const clip1 = makeRankedVideo("4001", 1, "refusedclip");
    const runRefused = await seedDayBookRun({
      date: "2026-12-01",
      delivered: [{ video: clip1, bytes: media15 }],
    });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.falBehavior = {
      pollHttpStatus: 422,
      pollHttpBody: { detail: [{ msg: "Request flagged by content_policy_violation" }] },
    };
    const refused = await remakeTrending(runRefused.control.engine, books, runRefused.date, { pollIntervalMs: 10 });
    expect(refused?.stage).toBe("failed");
    expect(stub.falSubmissions).toHaveLength(1);

    const replay = await remakeTrending(runRefused.control.engine, books, runRefused.date, { pollIntervalMs: 10 });
    expect(replay?.stage).toBe("failed");
    expect(stub.falSubmissions).toHaveLength(1);

    stub.reset();
    const clip2 = makeRankedVideo("4002", 1, "paid402");
    const clip3 = makeRankedVideo("4003", 2, "nextclip");
    const run402 = await seedDayBookRun({
      date: "2026-12-02",
      delivered: [
        { video: clip2, bytes: media15 },
        { video: clip3, bytes: media15 },
      ],
    });
    stub.openaiQueue.push(
      { status: 402, body: { error: { message: "Payment required: insufficient balance" } } },
      { decision: usableDecision() },
    );
    const stopped402 = await remakeTrending(run402.control.engine, books, run402.date, { pollIntervalMs: 10 });
    expect(stopped402?.stage).toBe("stopped");
    expect(stopped402?.reason).toContain("402/403");
    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.falSubmissions).toHaveLength(0);

    stub.reset();
    const clip4 = makeRankedVideo("4004", 1, "fal403");
    const run403 = await seedDayBookRun({
      date: "2026-12-03",
      delivered: [{ video: clip4, bytes: media15 }],
    });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.falBehavior = { submitStatus: 403, submitBody: { detail: "Forbidden: account suspended" } };
    const stopped403 = await remakeTrending(run403.control.engine, books, run403.date, { pollIntervalMs: 10 });
    expect(stopped403?.stage).toBe("stopped");
    expect(stopped403?.reason).toContain("402/403");
    expect(stub.falSubmissions).toHaveLength(1);
  }, testBudget(90_000));

  it("(7) resumes an in-flight HeyGen request after restart and never submits a second generation on replayed cuts or ticks", async () => {
    const clip = makeRankedVideo("5001", 1, "resumeclip");
    const { control, day, date } = await seedDayBookRun({
      delivered: [{ video: clip, bytes: media15 }],
      ownHandle: "jtbkk",
    });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.falBehavior = {
      pollStatuses: [{ status: "IN_PROGRESS" }, { status: "IN_PROGRESS" }, { status: "IN_PROGRESS" }],
    };

    const firstAbort = new AbortController();
    const firstRun = remakeTrending(control.engine, books, date, { pollIntervalMs: 25, pollTimeoutMs: testBudget(10_000) }, firstAbort.signal);
    await expect.poll(() => stub.falStatusPolls.length, { timeout: testBudget(15_000) }).toBeGreaterThanOrEqual(1);
    firstAbort.abort(new Error("Simulated server restart"));
    await expect(firstRun).rejects.toThrow();

    const midRun = readRuns(control.engine).find((entry) => entry.date === date);
    expect(midRun?.remake).toMatchObject({
      stage: "generating",
      generationAttempted: true,
      providerRequestId: "heygen-req-1",
    });
    expect(stub.falSubmissions).toHaveLength(1);

    const schedulerEnqueued: string[] = [];
    const scheduler = createTrendingScheduler({
      engines: async () => [control.engine],
      now: () => new Date("2026-12-04T02:00:00.000Z"),
      enqueue: async (key, payload) => {
        if (payload.type === "trending_remake") schedulerEnqueued.push(key);
        return control.engine.jobs.queue.enqueue(enqueueOptions(key, payload)).job;
      },
      enqueueAndWait: async <T>(): Promise<T> => undefined as T,
    });
    await scheduler.tick();
    await scheduler.stop();
    expect(schedulerEnqueued).toHaveLength(1);

    stub.falBehavior = { pollStatuses: [{ status: "COMPLETED" }] };
    const resumed = await remakeTrending(control.engine, books, date, { pollIntervalMs: 10, pollTimeoutMs: testBudget(10_000) });
    expect(resumed?.stage).toBe("completed");
    expect(resumed?.providerRequestId).toBe("heygen-req-1");
    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.falSubmissions).toHaveLength(1);
    expect(stub.falResultPolls).toEqual(["heygen-req-1"]);

    await cutTrending(control.engine, books, date, cutAt);
    await retryTrending(control.engine, day.engine, date, new Date("2026-12-03T02:00:00.000Z"));
    const replayed = await remakeTrending(control.engine, books, date, { pollIntervalMs: 10 });
    expect(replayed?.stage).toBe("completed");
    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.falSubmissions).toHaveLength(1);
  }, testBudget(90_000));

  it("(8) & (9) respects book automation pause and enforces all guards on trending_research op=remake", async () => {
    const clip = makeRankedVideo("6001", 1, "pausedclip");
    const { control, day, date } = await seedDayBookRun({
      delivered: [{ video: clip, bytes: media15 }],
    });
    const tool = makeTool();

    control.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, true);
    expect(await remakeTrending(control.engine, books, date, { pollIntervalMs: 10 })).toBeUndefined();
    const pausedCall = await tool.handler({ op: "remake", country: "TH", date });
    expect(pausedCall.isError).toBe(true);
    expect(pausedCall.content[0].text).toContain("paused");

    const scheduledTypes: string[] = [];
    const pausedScheduler = createTrendingScheduler({
      engines: async () => [control.engine],
      now: () => new Date("2026-12-03T02:00:00.000Z"),
      enqueue: async (key, payload) => {
        scheduledTypes.push(String(payload.type));
        return control.engine.jobs.queue.enqueue(enqueueOptions(key, payload)).job;
      },
      enqueueAndWait: async <T>(): Promise<T> => undefined as T,
    });
    await pausedScheduler.tick();
    await pausedScheduler.stop();
    expect(scheduledTypes).toEqual([]);
    expect(stub.openaiRequests).toHaveLength(0);
    expect(stub.falSubmissions).toHaveLength(0);

    control.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, false);
    day.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, true);
    expect(await remakeTrending(control.engine, books, date, { pollIntervalMs: 10 })).toBeUndefined();
    const dayPausedCall = await tool.handler({ op: "remake", country: "TH", date });
    expect(dayPausedCall.isError).toBe(true);
    expect(dayPausedCall.content[0].text).toContain("paused");

    day.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, false);
    const missingDate = await tool.handler({ op: "remake", country: "TH", date: "2026-11-01" });
    expect(missingDate.isError).toBe(true);

    const enqueued = await tool.handler({ op: "remake", country: "TH", date });
    expect(enqueued.isError).toBeUndefined();
    const parsed = JSON.parse(enqueued.content[0].text) as { date: string; jobs: Array<{ jobId: number; jobKey: string }> };
    expect(parsed.date).toBe(date);
    expect(parsed.jobs).toHaveLength(1);
    const queuedJob = control.engine.jobs.queue.get(parsed.jobs[0]!.jobId);
    expect(queuedJob?.payload).toEqual({ type: "trending_remake", bookId: control.bookId, date });

    await tool.handler({ op: "schedule", country: "TH", remake: { enabled: false } });
    const disabledCall = await tool.handler({ op: "remake", country: "TH", date });
    expect(disabledCall.isError).toBe(true);
    expect(disabledCall.content[0].text).toContain("disabled");
  }, testBudget(90_000));
});
