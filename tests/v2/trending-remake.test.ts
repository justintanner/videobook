import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOK_AUTOMATION_PAUSED_KEY, type Engine } from "videobook-engine";
import { BookManager } from "../../server/src/book-manager.js";
import { captionMediaSource } from "../../server/src/captions/source.js";
import { AUDIO_OPTS, FFMPEG, probeVideo, runFfmpeg, withQuietFfmpegArgs } from "../../server/src/ffmpeg.js";
import { readGraphicsDraft } from "../../server/src/graphics/drafts.js";
import { sourceCredit } from "../../server/src/graphics/credit.js";
import { processVideoFiles, planVideoTranscriptJobs, shouldEnqueueAutomaticTagging } from "../../server/src/jobs/process-video.js";
import { cutTrending } from "../../server/src/jobs/trending-cut.js";
import { retainTrending } from "../../server/src/jobs/trending-retention.js";
import { registerTrendingRemakeJob } from "../../server/src/jobs/trending-remake.js";
import { runAssetTagging } from "../../server/src/jobs/tag-asset.js";
import { retryTrending } from "../../server/src/jobs/trending-retry.js";
import type { CostEstimate } from "@apicity/cost";
import { computeEstimate } from "@apicity/cost";
import { FLOW2API_DEFAULT_IMAGE_MODEL, FLOW2API_DEFAULT_VIDEO_MODEL } from "../../server/src/media/flow2api-config.js";
import { configureProviderEndpoints } from "../../server/src/media/endpoints.js";
import { listPosts } from "../../server/src/posts/post-store.js";
import { configureProviderPollDriverForTests, enqueueOptions, pauseBookQueueForTests, queue, resetProviderPollDriverForTests, setEngineRoot, setProviderPollTickHookForTests } from "../../server/src/queue.js";
import { testBudget } from "../../server/src/test-budget.js";
import { copyVideoFixture } from "../../server/src/test-media-fixtures.js";
import { redirectFalStorage } from "../../server/src/test-redirect-fal-storage.js";
import { trendingResearchDef } from "../../server/src/tools/trending-research.js";
import { declinesTranscription } from "../../server/src/transcript-components.js";
import { ensureControlBook } from "../../server/src/trending/control-book.js";
import { buildDayBook } from "../../server/src/trending/day-book.js";
import { dayBookSlug, readRemakePool, readRuns, readSchedule, updateLedger, updateRun, writeHistory, writeRemakePool, writeRun, writeSchedule } from "../../server/src/trending/ledger.js";
import {
  DEFAULT_REMAKE_MODELS,
  GEMINI_OMNI_12_MODEL,
  H3_R2V_MODEL,
  HEYGEN_R2V_MODEL,
  NANO_BANANA_3_API_ID,
  NANO_BANANA_3_MODEL,
  WAN_R2V_MODEL,
} from "../../server/src/trending/remake-config.js";
import { remakeTrending, type RunnerUpDownloader } from "../../server/src/trending/remake.js";
import { generationReceipt, generationReceipts, keyframeReceipt, remakeSpend } from "../../server/src/trending/remake-spend.js";
import { estimateUnderstandingPass } from "../../server/src/trending/remake-analysis.js";
import { lastRemakeHistoryLookup } from "../../server/src/trending/remake-history.js";
import { createTrendingScheduler } from "../../server/src/trending/scheduler.js";
import type { RankedVideo, TrendingRemakeModelId, TrendingRemakeRecord, TrendingRunRecord, TrendingSchedule } from "../../server/src/trending/types.js";
import { parseTrendingCommandArgs } from "../../src/lib/command-registry.js";
import { cutAt, schedule as baseSchedule, sighting } from "./trending-fixtures.js";

const HEYGEN_15S_TAKE_USD = 15 * 0.095;
const NIGHTLY_BUDGET_USD = HEYGEN_15S_TAKE_USD + 0.6;

interface FakeOpenAiAnswer {
  received?: () => void | Promise<void>;
  status?: number;
  body?: unknown;
  decision?: Record<string, unknown>;
}

interface FakeElevenLabsAnswer {
  received?: () => void | Promise<void>;
  status?: number;
  body?: unknown;
}

interface FakeFalBehavior {
  loseAcknowledgement?: boolean;
  accepted?: () => Promise<void>;
  collecting?: () => void;
  submitStatus?: number;
  submitBody?: unknown;
  pollStatuses?: Array<{ status: "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED"; error?: string }>;
  historyStatus?: number;
  duplicateHistoryMatch?: boolean;
  pollHttpStatus?: number;
  pollHttpBody?: unknown;
  resultVideoKey?: string | null;
  resultStatus?: number;
  emptyHistory?: boolean;
  historyRequestId?: string;
}

interface FakeKieModelBehavior {
  submitStatus?: number;
  submitBody?: unknown;
  loseAcknowledgement?: boolean;
  pollStates?: Array<{
    state: "waiting" | "generating" | "success" | "fail";
    failMsg?: string;
    resultVideoKey?: string | null;
    resultImageKey?: string | null;
  }>;
}

interface FlowRequest {
  path: string;
  body: {
    contents: Array<{ parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> }>;
    generationConfig: Record<string, unknown>;
  };
}

interface ProviderStub {
  flowRequests: FlowRequest[];
  flowFailures: Set<number>;
  emptyMasks: number;
  baseURL: string;
  openaiRequests: Array<Record<string, unknown>>;
  elevenlabsRequests: Array<{ path: string; contentType: string; body: Buffer }>;
  falSubmissions: Array<{ path: string; body: Record<string, unknown>; sentAt: string; noRetry: string | undefined }>;
  kieSubmissions: Array<{ model: string; input: Record<string, unknown>; sentAt: string }>;
  historyQueries: URLSearchParams[];
  falStatusPolls: string[];
  falResultPolls: string[];
  kiePolls: string[];
  uploads: Map<string, Buffer>;
  openaiQueue: FakeOpenAiAnswer[];
  elevenlabsQueue: FakeElevenLabsAnswer[];
  falBehavior: FakeFalBehavior;
  kieBehavior: Record<string, FakeKieModelBehavior>;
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
    id: `resp_${randomUUID()}`,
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

async function startProviderStub(
  videos: Record<string, Buffer>,
  images: Record<string, Buffer> = {},
): Promise<ProviderStub> {
  let requestCounter = 0;
  let kieTaskCounter = 0;
  let kieUploadCounter = 0;
  const pollIndexByRequest = new Map<string, number>();
  const kiePollIndexByTask = new Map<string, number>();
  const kieModelByTask = new Map<string, string>();

  const stub: ProviderStub = {
    baseURL: "",
    flowRequests: [],
    flowFailures: new Set(),
    emptyMasks: 0,
    openaiRequests: [],
    elevenlabsRequests: [],
    falSubmissions: [],
    kieSubmissions: [],
    historyQueries: [],
    falStatusPolls: [],
    falResultPolls: [],
    kiePolls: [],
    uploads: new Map(),
    openaiQueue: [],
    elevenlabsQueue: [],
    falBehavior: {},
    kieBehavior: {},
    reset() {
      this.flowRequests.length = 0;
      this.flowFailures.clear();
      this.emptyMasks = 0;
      this.openaiRequests.length = 0;
      this.elevenlabsRequests.length = 0;
      this.falSubmissions.length = 0;
      this.kieSubmissions.length = 0;
      this.historyQueries.length = 0;
      this.falStatusPolls.length = 0;
      this.falResultPolls.length = 0;
      this.kiePolls.length = 0;
      this.uploads.clear();
      this.openaiQueue.length = 0;
      this.elevenlabsQueue.length = 0;
      this.falBehavior = {};
      this.kieBehavior = {};
      requestCounter = 0;
      kieTaskCounter = 0;
      kieUploadCounter = 0;
      pollIndexByRequest.clear();
      kiePollIndexByTask.clear();
      kieModelByTask.clear();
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

    if (method === "POST" && path.startsWith("/v1beta/models/")) {
      stub.flowRequests.push({ path, body: JSON.parse(body.toString()) });
      const number = stub.flowRequests.length;
      if (stub.flowFailures.has(number)) return sendJson(response, { error: { message: "Flow refused" } }, 503);
      const imageConfig = stub.flowRequests.at(-1)!.body.generationConfig.imageConfig as { imageSize?: string } | undefined;
      const screening = imageConfig?.imageSize === "1K";
      const image = screening ? (number <= stub.emptyMasks ? images.blank! : images.mask!) : images.keyframe!;
      const part = path === "/v1beta/models/nano-banana-3:generateContent"
        ? { inlineData: { data: image.toString("base64"), mimeType: "image/png" } }
        : { fileData: { fileUri: "/files/output15.mp4", mimeType: "video/mp4" } };
      return sendJson(response, { responseId: `flow-${number}`, candidates: [{ content: { parts: [part] } }] });
    }
    if (method === "POST" && path === "/api/file-stream-upload") {
      kieUploadCounter += 1;
      const fileUrl = `${stub.baseURL}/kie-uploaded/file-${kieUploadCounter}`;
      stub.uploads.set(fileUrl, body);
      return sendJson(response, { success: true, code: 200, msg: "ok", data: { downloadUrl: fileUrl } });
    }
    if (method === "POST" && path === "/api/v1/jobs/createTask") {
      const parsed = JSON.parse(body.toString()) as { model: string; input: Record<string, unknown> };
      stub.kieSubmissions.push({ model: parsed.model, input: parsed.input, sentAt: new Date().toISOString() });
      const behavior = stub.kieBehavior[parsed.model] ?? {};
      if (behavior.submitStatus && behavior.submitStatus >= 400) {
        return sendJson(response, behavior.submitBody ?? { code: behavior.submitStatus, msg: `Kie HTTP ${behavior.submitStatus}` }, behavior.submitStatus);
      }
      if (behavior.loseAcknowledgement) {
        response.destroy();
        return;
      }
      kieTaskCounter += 1;
      const taskId = `kie-task-${kieTaskCounter}`;
      kieModelByTask.set(taskId, parsed.model);
      return sendJson(response, { code: 200, msg: "success", data: { taskId } });
    }
    if (method === "GET" && path === "/api/v1/jobs/recordInfo") {
      const taskId = url.searchParams.get("taskId") ?? "";
      stub.kiePolls.push(taskId);
      const model = kieModelByTask.get(taskId) ?? "";
      const behavior = stub.kieBehavior[model] ?? {};
      const list = behavior.pollStates ?? [{ state: "success" as const }];
      const idx = kiePollIndexByTask.get(taskId) ?? 0;
      const current = list[Math.min(idx, list.length - 1)]!;
      kiePollIndexByTask.set(taskId, idx + 1);
      if (current.state === "fail") {
        return sendJson(response, {
          code: 200,
          msg: "success",
          data: { taskId, state: "fail", failMsg: current.failMsg ?? "Kie generation failed" },
        });
      }
      if (current.state === "success") {
        if (model === NANO_BANANA_3_API_ID) {
          const key = current.resultImageKey === undefined ? "keyframe" : current.resultImageKey;
          const resultJson = key === null
            ? JSON.stringify({})
            : JSON.stringify({ resultUrls: [`${stub.baseURL}/files/${key}.png`] });
          return sendJson(response, {
            code: 200,
            msg: "success",
            data: { taskId, state: "success", resultJson },
          });
        }
        const key = current.resultVideoKey === undefined ? "output15" : current.resultVideoKey;
        const resultJson = key === null
          ? JSON.stringify({})
          : JSON.stringify({ resultUrls: [`${stub.baseURL}/files/${key}.mp4`] });
        return sendJson(response, {
          code: 200,
          msg: "success",
          data: { taskId, state: "success", resultJson },
        });
      }
      return sendJson(response, { code: 200, msg: "success", data: { taskId, state: current.state } });
    }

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
    if (method === "POST" && path === "/v1/speech-to-text") {
      stub.elevenlabsRequests.push({
        path,
        contentType: String(request.headers["content-type"] ?? ""),
        body,
      });
      const next = stub.elevenlabsQueue.shift();
      await next?.received?.();
      if (next?.status && next.status >= 400) {
        return sendJson(response, next.body ?? { detail: `ElevenLabs HTTP ${next.status}` }, next.status);
      }
      return sendJson(response, next?.body ?? {
        language_code: "tha",
        language_probability: 0.99,
        text: "",
        words: [],
      });
    }
    if (method === "POST" && path.endsWith("/responses")) {
      stub.openaiRequests.push(JSON.parse(body.toString()) as Record<string, unknown>);
      const next = stub.openaiQueue.shift();
      if (!next) {
        return sendJson(response, { error: { message: "No OpenAI answer queued" } }, 500);
      }
      await next.received?.();
      if (next.status && next.status >= 400) {
        return sendJson(response, next.body ?? { error: { message: `HTTP ${next.status}` } }, next.status);
      }
      return sendJson(response, next.body ?? openaiResponseBody(next.decision ?? {}));
    }
    if (method === "POST" && path === "/heygen/heygen-video/reference-to-video") {
      const parsed = JSON.parse(body.toString()) as Record<string, unknown>;
      const noRetry = typeof request.headers["x-fal-no-retry"] === "string" ? request.headers["x-fal-no-retry"] : undefined;
      stub.falSubmissions.push({ path, body: parsed, sentAt: new Date().toISOString(), noRetry });
      if (stub.falBehavior.submitStatus && stub.falBehavior.submitStatus >= 400) {
        return sendJson(response, stub.falBehavior.submitBody ?? { detail: "Fal rejected" }, stub.falBehavior.submitStatus);
      }
      requestCounter += 1;
      await stub.falBehavior.accepted?.();
      if (stub.falBehavior.loseAcknowledgement) { response.destroy(); return; }
      const requestId = `heygen-req-${requestCounter}`;
      return sendJson(response, {
        request_id: requestId,
        status: "IN_QUEUE",
        status_url: `${stub.baseURL}/heygen/heygen-video/requests/${requestId}/status`,
        response_url: `${stub.baseURL}/heygen/heygen-video/requests/${requestId}`,
      });
    }
    if (method === "GET" && path === "/models/requests/by-endpoint") {
      stub.historyQueries.push(url.searchParams);
      if (stub.falBehavior.historyStatus) return sendJson(response, { detail: "History unavailable" }, stub.falBehavior.historyStatus);
      const items = stub.falSubmissions.map((item, index) => ({
        request_id: stub.falBehavior.historyRequestId ?? "heygen-req-" + (index + 1), sent_at: item.sentAt, json_input: item.body, endpoint_id: "heygen/heygen-video/reference-to-video",
      }));
      if (items[0]) items.unshift({ ...items[0], request_id: "other-request",
        sent_at: stub.falBehavior.duplicateHistoryMatch ? items[0].sent_at : new Date(0).toISOString() });
      return sendJson(response, { has_more: false, next_cursor: null, items: stub.falBehavior.emptyHistory ? [] : items });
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
      if (stub.falBehavior.resultStatus) return sendJson(response, { detail: "The result was refused" }, stub.falBehavior.resultStatus);
      const key = stub.falBehavior.resultVideoKey === undefined ? "output15" : stub.falBehavior.resultVideoKey;
      if (key === null) return sendJson(response, {});
      return sendJson(response, {
        video: { url: `${stub.baseURL}/files/${key}.mp4`, content_type: "video/mp4" },
      });
    }
    const fileMatch = /^\/files\/([^/.]+)\.mp4$/u.exec(path);
    if (method === "GET" && fileMatch && videos[fileMatch[1]!]) {
      stub.falBehavior.collecting?.();
      response.writeHead(200, { "content-type": "video/mp4" });
      response.end(videos[fileMatch[1]!]);
      return;
    }
    const imageMatch = /^\/files\/([^/.]+)\.png$/u.exec(path);
    if (method === "GET" && imageMatch && images[imageMatch[1]!]) {
      response.writeHead(200, { "content-type": "image/png" });
      response.end(images[imageMatch[1]!]);
      return;
    }
    response.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stub.baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return stub;
}

async function solidClip(path: string, durationSec: number, color: string, fps = 4): Promise<Buffer> {
  await copyVideoFixture({
    width: 144, height: 256, durationSec, fps, source: "color", color, audio: { frequency: 0 },
  }, path);
  return readFile(path);
}

async function customAudioClip(path: string, durationSec: number, color: string, audioFilter: string | null): Promise<Buffer> {
  await runFfmpeg([
    "-y",
    "-f", "lavfi", "-i", `color=c=${color}:s=144x256:r=12:d=${durationSec}`,
    ...(audioFilter ? ["-f", "lavfi", "-i", audioFilter] : []),
    "-map", "0:v:0",
    ...(audioFilter ? ["-map", "1:a:0"] : []),
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    ...(audioFilter ? AUDIO_OPTS : ["-an"]),
    "-t", String(durationSec),
    "-movflags", "+faststart",
    path,
  ]);
  return readFile(path);
}

async function measureAudioRms(videoPath: string, startSec: number, durationSec: number): Promise<number> {
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      FFMPEG,
      withQuietFfmpegArgs([
        "-ss", String(startSec),
        "-t", String(durationSec),
        "-i", videoPath,
        "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1",
      ]),
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.resume();
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg rms decode exited ${code}`));
    });
  });
  const pcm = Buffer.concat(chunks);
  const sampleCount = Math.floor(pcm.length / 2);
  if (sampleCount === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < sampleCount * 2; i += 2) {
    const normalized = pcm.readInt16LE(i) / 32768;
    sumSq += normalized * normalized;
  }
  return Math.sqrt(sumSq / sampleCount);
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
    isAnimalSubject: false,
    hasObstructingText: false,
    subjectSpeaksOnScreen: false,
    jokeDependsOnSpeechOrLyrics: false,
    jokeDependsOnCostumePropOrIdentity: false,
    hasFaceCloseupOrImpactPunchline: false,
    hasWaterOrVehiclePhysics: false,
    isFixedCamera: true,
    hasWholeBodyInFrame: true,
    sourceTextPosition: "none",
    swapTarget: "the man feeding the kittens",
    windowStartSeconds: 0,
    windowEndSeconds: 15,
    heygenPrompt: "exactly same as @video1 replace the man feeding the kittens with the man in the green shirt @image1 no talking no osg",
    headlineTh: "",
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
    isAnimalSubject: false,
    hasObstructingText: false,
    subjectSpeaksOnScreen: false,
    jokeDependsOnSpeechOrLyrics: false,
    jokeDependsOnCostumePropOrIdentity: false,
    hasFaceCloseupOrImpactPunchline: false,
    hasWaterOrVehiclePhysics: false,
    isFixedCamera: false,
    hasWholeBodyInFrame: false,
    sourceTextPosition: "none",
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
  const defaultDate = "2026-12-03";
  let fixturesDir = "";
  let libraryFixture: { dir: string; controlId: string; dayId: string; characterId: string };
  let media15: Buffer;
  let media21: Buffer;
  let output15: Buffer;
  let generatedNoisy12: Buffer;
  let characterPng: Buffer;
  let stub: ProviderStub;

  let root = "";
  let books: BookManager;
  let librarySeeded: boolean;
  let restoreEndpoints: (() => void) | undefined;
  let restoreStorage: (() => void) | undefined;
  const savedEnv = {
    FLOW2API_API_KEY: process.env.FLOW2API_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY,
    FAL_API_KEY: process.env.FAL_API_KEY,
    KIE_API_KEY: process.env.KIE_API_KEY,
    VIDEOBOOK_HAR_CAPTURE: process.env.VIDEOBOOK_HAR_CAPTURE,
  };

  beforeAll(async () => {
    fixturesDir = await mkdtemp(join(tmpdir(), "trending-remake-fixtures-"));
    [media15, media21, output15, generatedNoisy12, characterPng] = await Promise.all([
      solidClip(join(fixturesDir, "clip15.mp4"), 15, "navy"),
      solidClip(join(fixturesDir, "clip21.mp4"), 21, "teal", 21),
      solidClip(join(fixturesDir, "output15.mp4"), 15, "olive"),
      customAudioClip(join(fixturesDir, "generated-noisy12.mp4"), 12, "olive", "aevalsrc='if(gt(t,6.0),0.6*sin(2*PI*1000*t),0)':s=32000:d=12"),
      makeTestPng(),
    ]);
    const dir = join(fixturesDir, "library");
    const template = new BookManager({ libraryDir: dir });
    try {
      const control = await ensureControlBook(template, baseSchedule);
      const characterId = await seedCharacterImage(control.engine);
      const day = await template.create(dayBookSlug(baseSchedule.country, defaultDate));
      if (!day.ok) throw new Error(day.error.message);
      libraryFixture = { dir, controlId: control.bookId, dayId: day.value.bookId, characterId };
    } finally {
      await template.close();
    }
    stub = await startProviderStub(
      { output15, generatedNoisy12, broken: Buffer.from("unplayable output") },
      {
        keyframe: characterPng, brokenImage: Buffer.from("unreadable image"),
        blank: await sharp({ create: { width: 60, height: 110, channels: 3, background: "black" } }).png().toBuffer(),
        mask: await sharp({ create: { width: 30, height: 90, channels: 3, background: "white" } })
          .extend({ top: 10, bottom: 10, left: 15, right: 15, background: "black" }).png().toBuffer(),
      },
    );
  }, testBudget(90_000));

  afterAll(async () => {
    await stub?.close();
    if (fixturesDir) await rm(fixturesDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    stub.reset();
    root = await mkdtemp(join(tmpdir(), "trending-remake-"));
    books = new BookManager({ libraryDir: root });
    librarySeeded = false;
    process.env.FLOW2API_API_KEY = "offline-flow-remake-key";
    process.env.OPENAI_API_KEY = "offline-openai-remake-key";
    process.env.ELEVENLABS_API_KEY = "offline-elevenlabs-remake-key";
    process.env.FAL_API_KEY = "offline-fal-remake-key";
    process.env.KIE_API_KEY = "offline-kie-remake-key";
    process.env.VIDEOBOOK_HAR_CAPTURE = "off";
    restoreStorage = redirectFalStorage(stub.baseURL);
    restoreEndpoints = configureProviderEndpoints({
      flow2apiBaseURL: stub.baseURL,
      falQueueBaseURL: stub.baseURL,
      falBaseURL: stub.baseURL,
      kieBaseURL: stub.baseURL,
      kieUploadBaseURL: stub.baseURL,
      elevenlabsBaseURL: stub.baseURL,
      openaiBaseURL: `${stub.baseURL}/v1`,
      pollIntervalMs: 10,
      timeoutMs: testBudget(15_000),
    });
  });

  afterEach(async () => {
    await queue.stop();
    resetProviderPollDriverForTests();
    restoreEndpoints?.();
    restoreStorage?.();
    await books?.close();
    if (savedEnv.FLOW2API_API_KEY === undefined) delete process.env.FLOW2API_API_KEY;
    else process.env.FLOW2API_API_KEY = savedEnv.FLOW2API_API_KEY;
    if (savedEnv.OPENAI_API_KEY === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = savedEnv.OPENAI_API_KEY;
    if (savedEnv.ELEVENLABS_API_KEY === undefined) delete process.env.ELEVENLABS_API_KEY;
    else process.env.ELEVENLABS_API_KEY = savedEnv.ELEVENLABS_API_KEY;
    if (savedEnv.FAL_API_KEY === undefined) delete process.env.FAL_API_KEY;
    else process.env.FAL_API_KEY = savedEnv.FAL_API_KEY;
    if (savedEnv.KIE_API_KEY === undefined) delete process.env.KIE_API_KEY;
    else process.env.KIE_API_KEY = savedEnv.KIE_API_KEY;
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
    remakePool?: RankedVideo[];
    ownHandle?: string;
    models?: TrendingRemakeModelId[] | null;
  }) {
    const date = input.date ?? defaultDate;
    const firstRun = !librarySeeded;
    if (firstRun) {
      const { controlId, dayId, dir } = libraryFixture;
      const bookIds = date === defaultDate ? [controlId, dayId] : [controlId];
      for (const id of bookIds) await cp(join(dir, id), join(root, id), { recursive: true });
      librarySeeded = true;
    }
    const schedule: TrendingSchedule = {
      ...baseSchedule,
      ranking: "authentic",
      topN: Math.max(2, input.delivered.length),
      substituteFailures: true,
    };
    const control = await ensureControlBook(books, schedule);
    const characterArtifactId = firstRun ? libraryFixture.characterId : await seedCharacterImage(control.engine);
    const models = input.models === undefined ? [HEYGEN_R2V_MODEL] : input.models ?? undefined;
    const updatedSchedule: TrendingSchedule = {
      ...schedule,
      ...(input.remakeEnabled !== false ? {
        remake: {
          enabled: true,
          nightlyBudgetUsd: input.nightlyBudgetUsd ?? NIGHTLY_BUDGET_USD,
          character: {
            bookId: control.bookId,
            artifactId: characterArtifactId,
            description: "the man in the green shirt",
          },
          ...(input.ownHandle ? { ownHandle: input.ownHandle } : {}),
          ...(models ? { models } : {}),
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
      cutCompletedAt: cutAt,
      downloads: input.delivered.map((item) => ({
        videoId: item.video.videoId,
        artifactId: artifactsByVideo.get(item.video.videoId),
        status: item.status ?? "completed",
        ...(item.error ? { error: item.error } : {}),
      })),
      spend: 0,
      errors: [],
    };
    await writeRemakePool(control.engine, date, input.remakePool ?? []);
    await writeRun(control.engine, run);
    const day = books.get(dayBook.bookId);
    if (!day.ok) throw new Error(day.error.message);
    return { control, day: day.value, schedule: updatedSchedule, run, characterArtifactId, date };
  }

  function makeTool(now = () => new Date("2026-12-03T01:00:00.000Z")) {
    return trendingResearchDef(books, {
      now,
      enqueue: async (key, payload) => {
        const selected = books.get(String(payload.bookId));
        if (!selected.ok) throw new Error(selected.error.message);
        return selected.value.engine.jobs.queue.enqueue(enqueueOptions(key, payload)).job;
      },
    });
  }

  it("uses only Flow2API for the scheduled edit, counts failed Omni attempts and auto-finishes the first success", async () => {
    const { control, day, date, run, schedule } = await seedDayBookRun({
      delivered: [{ video: makeRankedVideo("7712855322238429101", 1, "street"), bytes: media21 }],
      ownHandle: "jtbkk",
      models: [WAN_R2V_MODEL],
      nightlyBudgetUsd: 6,
    });
    const tool = makeTool();
    const mixed = await tool.handler({ op: "schedule", remake: { models: [FLOW2API_DEFAULT_VIDEO_MODEL, WAN_R2V_MODEL] } });
    expect(mixed.isError).toBe(true);
    const changed = await tool.handler({
      op: "schedule", country: "TH",
      remake: { models: [FLOW2API_DEFAULT_VIDEO_MODEL], nightlyBudgetUsd: 0 },
      criteria: { judgeLimit: 30 },
      sources: [{ id: "endless" }, { id: "omkar" }],
      archive_top_clips: true,
      downstream: { transcribe: true, translateTo: ["en"], analyze: true },
    });
    expect(changed.isError).toBeUndefined();
    const updated = readSchedule(control.engine)!;
    expect(updated).toMatchObject({
      scheduleId: schedule.scheduleId, cutoffLocalTime: schedule.cutoffLocalTime,
      sources: [{ id: "endless" }], archiveTopClips: false, criteria: { judgeLimit: 0 },
      downstream: { transcribe: false, translateTo: [], analyze: false },
      remake: { enabled: true, ownHandle: "jtbkk", nightlyBudgetUsd: 0, models: [FLOW2API_DEFAULT_VIDEO_MODEL] },
    });
    const now = () => new Date("2026-12-03T01:00:00Z");
    await writeSchedule(control.engine, { ...updated, remake: { ...updated.remake!, enabledAt: "2026-10-01T00:00:00Z", enabled: false } });
    await writeSchedule(control.engine, { ...updated, remake: { ...updated.remake!, enabledAt: "2026-10-01T00:00:00Z" } });
    stub.flowFailures.add(3);
    await setEngineRoot(root, day.engine);
    await pauseBookQueueForTests(day.bookId);
    const previousNodeEnv = process.env.NODE_ENV;
    let result: Awaited<ReturnType<typeof remakeTrending>>;
    try {
      process.env.NODE_ENV = "production";
      result = await remakeTrending(control.engine, books, date, { now, automatic: true });
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
    }
    expect(result?.stage, result?.reason).toBe("completed");
    expect(result?.keyframe).toMatchObject({ provider: "flow2api", model: FLOW2API_DEFAULT_IMAGE_MODEL, stage: "completed" });
    expect(result?.takes?.map((take) => take.stage)).toEqual(["failed", "completed", "completed", "completed"]);
    expect(result?.generationArtifactId).toBe(result?.takes?.[1]?.artifactId);
    expect(result?.takes?.slice(1).every((take) => take.audio?.source === "source-window")).toBe(true);
    expect(new Set(result?.takes?.map((take) => take.cellId)).size).toBe(4);
    expect(new Set(result?.takes?.map((take) => take.artifactId)).size).toBe(4);
    expect(result?.spendUsd).toBe(0);
    expect(listPosts(day.engine).map((post) => post.runtime.status)).toEqual(["draft"]);
    expect(await sourceCredit(day.engine, result!.generationArtifactId!)).toMatchObject({ handle: "street" });
    expect(stub.flowRequests.map((entry) => entry.path)).toEqual([
      "/v1beta/models/nano-banana-3:generateContent",
      "/v1beta/models/nano-banana-3:generateContent",
      ...Array(4).fill("/v1beta/models/omni-1.2-flash:generateContent"),
    ]);
    expect(stub.flowRequests[0]!.body.generationConfig).toMatchObject({ imageConfig: { aspectRatio: "9:16", imageSize: "1K" } });
    expect(stub.flowRequests[0]!.body.contents[0]!.parts).toHaveLength(7);
    expect(stub.flowRequests[1]!.body.generationConfig).toMatchObject({ imageConfig: { aspectRatio: "9:16", imageSize: "2K" } });
    for (const { body } of stub.flowRequests.slice(2)) {
      expect(body.generationConfig).toEqual({ aspectRatio: "9:16" });
      expect(body.contents[0]!.parts.map((part) => part.inlineData?.mimeType)).toEqual(["video/mp4", "image/png", "image/png", undefined]);
    }
    expect(stub.openaiRequests.concat(stub.kieSubmissions, stub.falSubmissions)).toHaveLength(0);
    expect(stub.elevenlabsRequests).toHaveLength(0);
    expect(stub.kiePolls).toHaveLength(0);
    expect(stub.uploads.size).toBe(0);
    expect(day.engine.usage.recent(20).map((row) => row.provider)).toEqual(Array(6).fill("flow2api"));
    expect(day.engine.jobs.queue.list().filter((job) => !job.payload.cacheOnly && job.type !== "semantic_index")).toEqual([]);
    const receipts = generationReceipts(control.engine, schedule.scheduleId, date);
    expect(receipts.map((receipt) => receipt.ordinal)).toEqual([1, 2, 3, 4]);
    await remakeTrending(control.engine, books, date, { now });
    expect(stub.flowRequests).toHaveLength(6);
    const other = { ...run, date: "2026-12-02" };
    const spend = remakeSpend(control.engine, day.engine, schedule.scheduleId, other, now, false);
    const free: CostEstimate = { usd: 0, currency: "USD", source: "free", warnings: [], rateAsOf: null, breakdown: {} };
    expect(() => spend.check("generation", free, undefined, undefined, FLOW2API_DEFAULT_VIDEO_MODEL, 1)).toThrow(/four/i);
    expect(() => spend.check("keyframe", free, undefined, undefined, FLOW2API_DEFAULT_IMAGE_MODEL)).not.toThrow();
    expect(() => spend.check("generation", free, undefined, undefined, WAN_R2V_MODEL)).toThrow(/Flow-only/);
    expect(() => spend.check("understanding", free)).toThrow(/Flow-only/);
    expect(() => spend.check("keyframe", { ...free, usd: 0.01 }, undefined, undefined, FLOW2API_DEFAULT_IMAGE_MODEL)).toThrow(/Flow-only/);
    const nextNight = remakeSpend(control.engine, day.engine, schedule.scheduleId, other, () => new Date("2026-12-03T17:00:00Z"), false);
    expect(() => nextNight.check("generation", free, undefined, undefined, FLOW2API_DEFAULT_VIDEO_MODEL, 1)).not.toThrow();
  }, testBudget(90_000));

  it("stops before selection when Flow2API is missing instead of using configured paid keys", async () => {
    delete process.env.FLOW2API_API_KEY;
    const { control, date, day } = await seedDayBookRun({
      delivered: [{ video: makeRankedVideo("7712855322238429102", 1, "street"), bytes: media15 }],
      models: [FLOW2API_DEFAULT_VIDEO_MODEL],
    });
    const result = await remakeTrending(control.engine, books, date);
    expect(result?.stage).toBe("stopped");
    expect(result?.reason).toContain("FLOW2API_API_KEY");
    expect(day.engine.usage.recent(10)).toHaveLength(0);
    expect(stub.flowRequests).toHaveLength(0);
  });

  it("uses uncapped NB3 screening and never falls back after an empty mask or a failed Flow keyframe", async () => {
    const { control, date, day } = await seedDayBookRun({
      delivered: Array.from({ length: 5 }, (_, index) => ({
        video: makeRankedVideo(String(index + 1), index + 1, "street"), bytes: media15,
      })),
      models: [FLOW2API_DEFAULT_VIDEO_MODEL],
      nightlyBudgetUsd: 0,
    });
    stub.emptyMasks = 4;
    stub.flowFailures.add(6);
    const result = await remakeTrending(control.engine, books, date);
    expect(result?.stage, result?.reason).toBe("failed");
    expect(result?.selectedRank).toBe(5);
    expect(result?.candidates.map((entry) => entry.outcome)).toEqual(["rejected", "rejected", "rejected", "rejected", "selected"]);
    expect(stub.flowRequests.map((entry) => entry.path)).toEqual(Array(6).fill("/v1beta/models/nano-banana-3:generateContent"));
    expect(day.engine.usage.recent(10).every((row) => row.provider === "flow2api")).toBe(true);
    expect(listPosts(day.engine)).toHaveLength(0);
  }, testBudget(90_000));

  it("enqueues only a settled cut after switch-on and only free recovery for older dates", async () => {
    const { control, run } = await seedDayBookRun({ remakeEnabled: false, delivered: [] });
    const schedule = readSchedule(control.engine)!;
    const at = "2026-12-03T05:30:00Z";
    async function tick() {
      const queued: string[] = [];
      control.engine.settings.set("trending.scheduler." + schedule.scheduleId, "2026-12-03T05:29:00Z");
      const scheduler = createTrendingScheduler({
        engines: async () => [control.engine], now: () => new Date(at),
        enqueueAndWait: async <T>() => undefined as T,
        enqueue: async (key, payload) => {
          if (payload.type === "trending_remake") queued.push(String(payload.date));
          return control.engine.jobs.queue.enqueue(enqueueOptions(key, payload)).job;
        },
      });
      await scheduler.tick();
      return queued;
    }
    await writeRun(control.engine, { ...run, cutAt: "2026-12-03T06:00:00Z", cutCompletedAt: "2026-12-03T04:30:00Z" });
    expect(await tick()).toEqual([]);
    await writeSchedule(control.engine, { ...schedule, remake: { enabled: false } });
    expect(await tick()).toEqual([]);
    await writeSchedule(control.engine, { ...schedule, remake: { enabled: true, enabledAt: "2026-12-03T05:00:00Z" } });
    expect(await tick()).toEqual([]);
    await writeRun(control.engine, { ...run, cutAt: "2026-12-03T04:30:00Z", cutCompletedAt: "2026-12-03T05:15:00Z" });
    expect(await tick()).toEqual([run.date]);
  });

  it("reserves against one night across dates and counts interrupted or unpriced usage beyond the recent window", async () => {
    const { control, day, run } = await seedDayBookRun({ delivered: [], nightlyBudgetUsd: 1.5 });
    const at = () => new Date(run.date + "T01:00:00Z");
    const guard = remakeSpend(control.engine, day.engine, baseSchedule.scheduleId, run, at, false);
    const quote = { ...estimateUnderstandingPass(4, 2500), usd: 0.6 };
    for (const kind of ["generation", "understanding"] as const) {
      for (const invalid of [{ usd: 0 }, { usd: NaN }, { usd: Infinity }, { usd: 0.6, warnings: ["unpriced"] }]) {
        expect(() => guard.reserve(kind, { ...quote, ...invalid }, "unknown", "asset", "candidate")).toThrow(/estimate/);
      }
    }
    guard.reserve("understanding", quote, "candidate1", "asset", "one");
    day.engine.usage.record({ id: "candidate1", activity: "analysis", model: "test", provider: "openai", status: "completed", estimateUsd: 0.6 });
    for (let i = 0; i < 205; i++) day.engine.usage.record({ id: "free-" + i, provider: "test", activity: "analysis", model: "free", status: "completed", basis: "free", costUsd: 0 });
    expect(guard.totals().pendingUsd).toBeCloseTo(0.6);
    const previous = await seedDayBookRun({ date: "2026-12-01", delivered: [], nightlyBudgetUsd: 1.5 });
    const old = remakeSpend(control.engine, previous.day.engine, baseSchedule.scheduleId, previous.run, at, false);
    old.reserve("generation", quote, "take", "output");
    expect(() => guard.reserve("understanding", quote, "another", "asset", "two")).toThrow(/budget/);
    expect(() => guard.reserve("generation", { ...quote, usd: 0.1 }, "another", "asset")).toThrow(/already/);
    for (const date of ["2026-12-01", "2026-12-02"]) {
      const older = { ...run, date, cutAt: date + "T00:00:00Z" };
      const auto = remakeSpend(control.engine, day.engine, baseSchedule.scheduleId, older, at, true);
      expect(() => auto.reserve("understanding", quote, "late", "asset", "late")).toThrow(/on-demand/);
    }
  });

  it.each(["pause", "switch off"] as const)("honors %s after understanding and before generation", async (action) => {
    const { control, run } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("pause", 1, "person"), bytes: media15 }] });
    stub.openaiQueue.push({ decision: usableDecision(), received: () => {
      if (action === "pause") control.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, true);
      else {
        const schedule = readSchedule(control.engine)!;
        control.engine.settings.set("trending.schedule.v1", { ...schedule, remake: { ...schedule.remake, enabled: false } });
      }
    } });
    const result = await remakeTrending(control.engine, books, run.date);
    expect(result?.reason).toMatch(/paused|switched off/);
    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.falSubmissions).toHaveLength(0);
  }, testBudget(90_000));

  it("stops a second candidate after pause during the first understanding call", async () => {
    const { day, control, run } = await seedDayBookRun({ delivered: [1, 2].map((rank) => ({
      video: makeRankedVideo("pause" + rank, rank, "person"), bytes: media15,
    })) });
    stub.openaiQueue.push({ decision: rejectedDecision("no adult"), received: () => { day.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, true); } });
    const result = await remakeTrending(control.engine, books, run.date);
    expect(result?.reason).toMatch(/paused/);
    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.falSubmissions).toHaveLength(0);
  }, testBudget(90_000));

  it.each(["understanding", "generation"] as const)("reports an unpriced %s quote in status and sends no unpriced call", async (step) => {
    const { control, run } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("unpriced", 1, "person"), bytes: media15 }] });
    const unpriced = computeEstimate({ provider: "openai", payload: { model: "unpriced-remake-fixture" } });
    expect(unpriced.warnings?.length).toBeGreaterThan(0);
    stub.openaiQueue.push({ decision: usableDecision() });
    const options = step === "understanding" ? { estimateUnderstanding: () => unpriced }
      : { estimateGeneration: async () => ({ ok: true as const, estimate: unpriced, request: {} }) };
    await remakeTrending(control.engine, books, run.date, options);
    const status = JSON.parse((await makeTool().handler({ op: "status", date: run.date })).content[0].text);
    expect(status.schedules[0].remake.lastRun).toMatchObject({ stage: "stopped", reason: expect.stringMatching(/estimate/) });
    expect(stub.openaiRequests).toHaveLength(0);
    expect(stub.falSubmissions).toHaveLength(0);
  }, testBudget(90_000));

  it("submits only for tonight when two older nonterminal research dates resume", async () => {
    const now = () => new Date("2026-12-03T05:30:00Z");
    const dates = ["2026-12-01", "2026-12-02", "2026-12-03"];
    for (const date of dates) {
      const { control, run } = await seedDayBookRun({ date, delivered: [{ video: makeRankedVideo(date, 1, "person"), bytes: media15 }] });
      const schedule = readSchedule(control.engine)!;
      await writeSchedule(control.engine, { ...schedule, remake: { enabled: false } });
      await writeSchedule(control.engine, { ...schedule, remake: { ...schedule.remake!, enabledAt: "2026-12-01T00:00:00Z" } });
      await writeRun(control.engine, { ...run, cutCompletedAt: date + "T05:00:00Z", ...(date === dates[2] ? {} : {
        remake: { stage: "selecting", startedAt: run.cutAt, updatedAt: run.cutAt, nightlyBudgetUsd: 1.5, spendUsd: 0, pendingEstimateUsd: 0, candidates: [] },
      }) });
    }
    const control = await books.ensureByName("tiktok-th-research");
    if (!control.ok) throw new Error(control.error.message);
    stub.openaiQueue.push({ decision: usableDecision() });
    for (const date of dates) {
      const result = await remakeTrending(control.value.engine, books, date, { automatic: true, now });
      if (date !== dates[2]) expect(result?.stage).toBe("selecting");
      else expect(result?.stage).toBe("completed");
    }
    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.falSubmissions).toHaveLength(1);
  }, testBudget(120_000));

  it("reserves room for the full take after the research tagging charge", async () => {
    const { control, run, day } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("tagged", 1, "person"), bytes: media15 }] });
    const charge = day.engine.usage.record({ id: "research-tagging", provider: "openai", activity: "analysis", model: "gpt-5.6-sol", operation: "tag_asset",
      status: "completed", basis: "reported", costUsd: 0.75 });
    expect(charge.ok).toBe(true);
    const result = await remakeTrending(control.engine, books, run.date);
    expect(result).toMatchObject({ stage: "stopped", reason: expect.stringMatching(/15s HeyGen.*budget/), spendUsd: 0.75 });
    expect(stub.openaiRequests).toHaveLength(0);
    expect(stub.falSubmissions).toHaveLength(0);
  });

  it("prices the wire token cap and stops this night on a truncated answer", async () => {
    const delivered = [1, 2].map((rank) => ({ video: makeRankedVideo("truncated" + rank, rank, "person"), bytes: media15 }));
    const { control, run, day } = await seedDayBookRun({ delivered });
    stub.openaiQueue.push({ body: { ...openaiResponseBody({}), status: "incomplete", output: [],
      incomplete_details: { reason: "max_output_tokens" } } }, { decision: usableDecision() });
    let estimatedInput = 0;
    const result = await remakeTrending(control.engine, books, run.date, { estimateUnderstanding: (frames, promptBytes) => {
      estimatedInput = frames * 85 + promptBytes + 256;
      return estimateUnderstandingPass(frames, promptBytes);
    } });
    expect(result).toMatchObject({ stage: "stopped", reason: expect.stringMatching(/truncated.*4096/) });
    const request = stub.openaiRequests[0]!;
    expect(request.max_output_tokens).toBeGreaterThan(850);
    const quote = computeEstimate({ provider: "openai", payload: { model: String(request.model) },
      costHints: { inputTokens: estimatedInput, outputTokens: Number(request.max_output_tokens), cacheReadInputTokens: 0, cacheWriteInputTokens: 0 } });
    expect(day.engine.usage.recent(10)[0]?.estimateUsd).toBeCloseTo(quote.usd!, 8);
    const earlier = await seedDayBookRun({ date: "2026-12-01", delivered });
    expect((await remakeTrending(control.engine, books, earlier.date))?.reason).toMatch(/truncated/);
    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.falSubmissions).toHaveLength(0);
  }, testBudget(90_000));

  it.each([400, 422])("stops on HTTP %i at submit and keeps its receipt across replays", async (status) => {
    const { control, day, run, schedule } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("refused", 1, "person"), bytes: media15 }] });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.falBehavior = { submitStatus: status, submitBody: { detail: "Submission declined by the provider" } };
    const first = await remakeTrending(control.engine, books, run.date);
    expect(first).toMatchObject({ stage: "stopped", reason: expect.stringContaining("Submission declined by the provider"), completedAt: expect.any(String) });
    const receiptKey = `trending.remake.generation.${schedule.scheduleId}.${run.date}`;
    const receipt = control.engine.settings.get(receiptKey);
    expect(receipt).toMatchObject({ kind: "generation", artifactId: first?.generationArtifactId });
    expect((await remakeTrending(control.engine, books, run.date))?.stage).toBe("stopped");
    const now = new Date(run.date + "T01:00:00Z");
    const scheduled: string[] = [];
    control.engine.settings.set(`trending.scheduler.${schedule.scheduleId}`, new Date(now.getTime() - 60_000).toISOString());
    await createTrendingScheduler({ engines: async () => [control.engine], now: () => now,
      enqueue: async (key, payload) => {
        scheduled.push(String(payload.type));
        return control.engine.jobs.queue.enqueue(enqueueOptions(key, payload)).job;
      } }).tick();
    expect(scheduled).not.toContain("trending_remake");
    registerTrendingRemakeJob(books);
    await setEngineRoot(root, control.engine);
    await setEngineRoot(root, day.engine);
    const tool = trendingResearchDef(books);
    const replay = await tool.handler({ op: "remake", date: run.date });
    expect(replay.isError).toBeUndefined();
    const { jobs } = JSON.parse(replay.content[0].text);
    await expect.poll(() => control.engine.jobs.queue.get(jobs[0].jobId)?.state, { timeout: testBudget(20_000) }).toBe("done");
    expect(control.engine.settings.get(receiptKey)).toEqual(receipt);
    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.falSubmissions).toHaveLength(1);
    expect(stub.historyQueries).toHaveLength(0);
  }, testBudget(90_000));

  it.each(["completed error", "missing URL"])("releases the day book immediately after a final %s", async (outcome) => {
    const { control, day, run } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("final", 1, "person"), bytes: media15 }] });
    stub.openaiQueue.push({ decision: usableDecision() });
    if (outcome === "completed error") stub.falBehavior.pollStatuses = [{ status: "COMPLETED", error: "Provider refused the scene" }];
    if (outcome === "missing URL") stub.falBehavior.resultVideoKey = null;
    const result = await remakeTrending(control.engine, books, run.date);
    expect(result).toMatchObject({ stage: "failed", completedAt: expect.any(String),
      reason: expect.stringMatching(/refused|video URL/i) });
    expect(day.engine.jobs.pending.read(result!.generationArtifactId!)).toMatchObject({ ok: true, value: null });
    expect((await retainTrending(control.engine, books, "2027-01-15"))?.deleted.map((entry) => entry.bookId)).toEqual([day.bookId]);
    expect(stub.falSubmissions).toHaveLength(1);
  }, testBudget(90_000));

  it("keeps an acknowledged HTTP 503 waiting until a final result arrives", async () => {
    const { control, run } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("unknown", 1, "person"), bytes: media15 }] });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.falBehavior.pollHttpStatus = 503;
    const time = Date.now();
    const waiting = await remakeTrending(control.engine, books, run.date, { now: () => new Date(time) });
    expect(waiting).toMatchObject({ stage: "waiting", providerRequestId: "heygen-req-1" });
    stub.falBehavior = { resultStatus: 422 };
    expect(await remakeTrending(control.engine, books, run.date, { now: () => new Date(waiting!.nextPollAt!) }))
      .toMatchObject({ stage: "failed", reason: expect.stringContaining("The result was refused") });
    expect(stub.falSubmissions).toHaveLength(1);
  }, testBudget(90_000));

  it("checks the fal key before paying for understanding", async () => {
    const { control, run } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("no-key", 1, "person"), bytes: media15 }] });
    delete process.env.FAL_API_KEY;
    stub.openaiQueue.push({ decision: usableDecision() });
    await remakeTrending(control.engine, books, run.date);
    const result = await makeTool().handler({ op: "status", date: run.date });
    expect(JSON.parse(result.content[0].text).schedules[0].remake.lastRun).toMatchObject({ stage: "stopped", reason: expect.stringContaining("FAL_API_KEY") });
    expect(stub.openaiRequests).toHaveLength(0);
    expect(stub.falSubmissions).toHaveLength(0);
  }, testBudget(90_000));

  it("shows remake-only spend for a saved run and the local night of an on-demand submit", async () => {
    const { control, day, run } = await seedDayBookRun({ date: "2026-12-01", delivered: [{ video: makeRankedVideo("cost", 1, "person"), bytes: media15 }] });
    day.engine.usage.record({ id: "research", model: "tags", provider: "openai", activity: "analysis", status: "completed", basis: "reported", costUsd: 0.1 });
    const now = () => new Date("2026-12-02T18:00:00Z");
    const tool = makeTool(now);
    const queued = await tool.handler({ op: "remake", date: run.date });
    expect(JSON.parse(queued.content[0].text)).toMatchObject({ date: run.date, spendNight: "2026-12-03" });
    stub.openaiQueue.push({ decision: usableDecision() });
    const done = await remakeTrending(control.engine, books, run.date, { now });
    expect(done?.stage).toBe("completed");
    const laterTool = makeTool(() => new Date("2026-12-04T18:00:00Z"));
    const replay = await laterTool.handler({ op: "remake", date: run.date });
    expect(JSON.parse(replay.content[0].text)).toMatchObject({ date: run.date, spendNight: "2026-12-03" });
    const rows = day.engine.usage.recent(20);
    const ownSpend = {
      understanding: rows
        .filter((row) => row.operation === "trending_remake")
        .reduce((sum, row) => sum + (row.costUsd ?? 0), 0),
      generation: rows.find((row) => row.provider === "fal")!.costUsd,
    };
    const notebook = day.engine.notebooks.read(run.notebookId!);
    if (!notebook.ok) throw new Error(notebook.error.message);
    const summary = notebook.value.cells.find(cell => cell.inputs?.workflowRole === "trending-summary");
    expect(summary?.prompt).toMatch(/day book spend .*remake understanding .*generation /u);
    const legacy = { ...done! };
    delete legacy.remakeSpendUsd;
    await writeRun(control.engine, { ...run, remake: legacy });
    const status = JSON.parse((await tool.handler({ op: "status", date: run.date })).content[0].text).schedules[0].remake.lastRun;
    expect(status.remakeSpendUsd).toEqual(ownSpend);
    expect(status.spendUsd).toBeCloseTo(ownSpend.understanding! + ownSpend.generation! + 0.1, 8);
  }, testBudget(90_000));

  it("looks up the saved receipt without changing remake state or usage", async () => {
    const { control, day, run, schedule } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("history", 1, "person"), bytes: media15 }] });
    stub.openaiQueue.push({ decision: usableDecision() });
    const done = await remakeTrending(control.engine, books, run.date);
    expect(done?.stage).toBe("completed");
    registerTrendingRemakeJob(books);
    await setEngineRoot(root, control.engine);
    const tool = makeTool();
    const snapshot = () => ({ runs: readRuns(control.engine), attempts: control.engine.settings.get(`trending.remake.attempts.${schedule.scheduleId}.${run.date}`),
      receipt: control.engine.settings.get(`trending.remake.generation.${schedule.scheduleId}.${run.date}`),
      dayUsage: day.engine.usage.recent(20), controlUsage: control.engine.usage.recent(20) });
    const before = snapshot();
    async function lookup() {
      const result = await tool.handler({ op: "remake_history", date: run.date });
      expect(result.isError).toBeUndefined();
      return JSON.parse(result.content[0].text);
    }
    expect(await lookup()).toMatchObject({ authorized: true, httpStatus: 200, matchCount: 1, matchesStoredRequestId: true,
      sentAt: stub.falSubmissions[0]!.sentAt, reservedAt: generationReceipt(control.engine, schedule.scheduleId, run.date)!.at });
    stub.falBehavior = { historyRequestId: "different-id" };
    expect(await lookup()).toMatchObject({ authorized: true, matchCount: 1, matchesStoredRequestId: false });
    stub.falBehavior = { historyStatus: 403 };
    expect(await lookup()).toMatchObject({ authorized: false, httpStatus: 403, matchCount: null, matchesStoredRequestId: null });
    stub.falBehavior = { emptyHistory: true };
    expect(await lookup()).toMatchObject({ authorized: true, matchCount: 0, matchesStoredRequestId: null });
    stub.falBehavior = { duplicateHistoryMatch: true };
    expect(await lookup()).toMatchObject({ authorized: true, matchCount: 2, matchesStoredRequestId: null });
    expect(await lastRemakeHistoryLookup()).toEqual({ checkedAt: expect.any(String), httpStatus: 200, matchCount: 2, matchesStoredRequestId: null });
    expect(snapshot()).toEqual(before);
    expect(stub.falSubmissions).toHaveLength(1);
    expect(stub.openaiRequests).toHaveLength(1);
  }, testBudget(90_000));

  it.each(["lookup", "poll"] as const)("backs off %s and releases the day book at the receipt deadline", async (mode) => {
    const { control, run, day } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo(mode, 1, "person"), bytes: media15 }] });
    const reservedAt = Date.parse(run.date + "T01:00:00Z");
    let time = reservedAt;
    const now = () => new Date(time);
    const resume = () => remakeTrending(control.engine, books, run.date, { now });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.falBehavior = mode === "lookup" ? { submitStatus: 503, historyStatus: 403 } : { pollHttpStatus: 422 };
    const first = await resume();
    expect(first?.stage).toBe("waiting");
    const calls = () => mode === "lookup" ? stub.historyQueries.length : stub.falStatusPolls.length;
    time = Date.parse(first!.nextPollAt!);
    const second = await resume();
    expect(second?.reason).toMatch(mode === "lookup" ? /history.*403/i : /422|Poll error/i);
    const count = calls();
    expect(count).toBeGreaterThan(0);
    expect(Date.parse(second!.nextPollAt!) - time).toBeGreaterThan(time - reservedAt);
    await resume();
    expect(calls()).toBe(count);
    if (mode === "lookup") expect(Date.parse(stub.historyQueries[0]!.get("start")!)).toBe(reservedAt - 5 * 60_000);
    const expiredDate = "2027-01-15";
    expect((await retainTrending(control.engine, books, expiredDate))?.deleted).toHaveLength(0);
    time = reservedAt + (mode === "lookup" ? 2 : 48) * 3_600_000;
    const expired = await resume();
    expect(expired).toMatchObject({ stage: "failed", reason: expect.stringMatching(mode === "lookup" ? /2h.*expired/ : /48h.*expired/) });
    expect(calls()).toBe(count);
    expect((await retainTrending(control.engine, books, expiredDate))?.deleted.map((entry) => entry.bookId)).toEqual([day.bookId]);
    expect(stub.falSubmissions).toHaveLength(1);
  }, testBudget(90_000));

  it("collects after three local video failures and a missing key", async () => {
    const { control, run } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("broken", 1, "person"), bytes: media15 }] });
    let time = Date.now();
    const resume = () => remakeTrending(control.engine, books, run.date, { now: () => new Date(time) });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.falBehavior.resultVideoKey = "broken";
    for (let i = 0; i < 3; i++) {
      const result = await resume();
      expect(result?.stage).toBe("waiting");
      expect(result?.reason).toMatch(/ffprobe|Invalid data|moov atom/i);
      time = Date.parse(result!.nextPollAt!);
    }
    const key = process.env.FAL_API_KEY;
    delete process.env.FAL_API_KEY;
    const missing = await resume();
    expect(missing).toMatchObject({ stage: "waiting", reason: expect.stringMatching(/FAL_API_KEY/) });
    process.env.FAL_API_KEY = key;
    time = Date.parse(missing!.nextPollAt!);
    stub.falBehavior = {};
    expect((await resume())?.stage).toBe("completed");
    expect(stub.falSubmissions).toHaveLength(1);
  }, testBudget(120_000));

  it.each(["day pause", "remake off"])("collects after lease expiry during %s and defers the draft", async (mode) => {
    const { control, run, day } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("paused", 1, "person"), bytes: media15 }] });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.falBehavior.pollStatuses = [{ status: "IN_PROGRESS" }];
    const first = await remakeTrending(control.engine, books, run.date, { pollTimeoutMs: testBudget(1) });
    expect(first?.stage).toBe("waiting");
    const artifact = first!.generationArtifactId!;
    const lease = day.engine.jobs.artifactWork.read(artifact);
    if (!lease.ok || !lease.value?.deadlineAt) throw new Error("Missing active generation lease");
    expect(lease.value.deadlineAt - Date.now()).toBeGreaterThan(15 * 60_000);
    const enabled = readSchedule(control.engine)!;
    if (mode === "day pause") day.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, true);
    if (mode === "remake off") await writeSchedule(control.engine, { ...enabled, remake: { enabled: false } });
    vi.useFakeTimers({ toFake: ["Date"] });
    const reaper = day.engine.jobs.startReaper({ intervalMs: testBudget(20) });
    try {
      vi.setSystemTime(lease.value.deadlineAt + 1);
      await expect.poll(() => day.engine.jobs.artifactWork.read(artifact), { timeout: testBudget(3000) })
        .toMatchObject({ ok: true, value: { status: "error", meta: { error: { code: "LEASE_EXPIRED" } } } });
      stub.falBehavior.pollStatuses = [{ status: "COMPLETED" }];
      const queued: string[] = [];
      control.engine.settings.set("trending.scheduler." + enabled.scheduleId, new Date().toISOString());
      await createTrendingScheduler({ engines: async () => [control.engine], enqueue: async (key, payload) => {
        queued.push(String(payload.type));
        return control.engine.jobs.queue.enqueue(enqueueOptions(key, payload)).job;
      } }).tick();
      expect(queued).toEqual(["trending_remake"]);
      const result = await remakeTrending(control.engine, books, run.date, { automatic: true });
      expect(result).toMatchObject({ stage: "rendering", reason: expect.stringMatching(/take collected/i) });
      expect(result?.graphicsArtifactId).toBeUndefined();
      expect(listPosts(day.engine)).toHaveLength(0);
      expect(day.engine.jobs.artifactWork.read(artifact)).toMatchObject({ ok: true, value: { status: "ready", ownerId: null } });
      expect(day.engine.jobs.failures.read(artifact)).toMatchObject({ ok: true, value: null });
      expect(day.engine.notebooks.read(run.notebookId!)).toMatchObject({ value: { cells: expect.arrayContaining([
        expect.objectContaining({ id: result!.generationCellId, inputs: expect.objectContaining({ state: "completed" }) }),
      ]) } });
      control.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, false);
      day.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, false);
      await writeSchedule(control.engine, enabled);
      expect((await remakeTrending(control.engine, books, run.date, { automatic: true }))?.stage).toBe("completed");
      expect(stub.falSubmissions).toHaveLength(1);
      expect(stub.openaiRequests).toHaveLength(1);
      expect(stub.falResultPolls).toHaveLength(1);
    } finally { reaper.stop(); vi.useRealTimers(); }
  }, testBudget(120_000));

  it("counts an interrupted understanding call and tries at most eleven more candidates after restart", async () => {
    const delivered = Array.from({ length: 13 }, (_, i) => ({ video: makeRankedVideo("abort" + i, i + 1, "person"), bytes: media15 }));
    const { control, run } = await seedDayBookRun({ delivered });
    const stop = new AbortController();
    stub.openaiQueue.push({ decision: usableDecision(), received: () => stop.abort() });
    for (let i = 0; i < 11; i++) stub.openaiQueue.push({ decision: rejectedDecision("No adult") });
    await expect(remakeTrending(control.engine, books, run.date, {}, stop.signal)).rejects.toThrow();
    const result = await remakeTrending(control.engine, books, run.date);
    expect(result?.stage).toBe("skipped");
    expect(result?.reason).toMatch(/no suitable clip/i);
    expect(result?.candidates).toHaveLength(12);
    expect(result?.candidates[0]?.reason).toContain("interrupted");
    expect(result!.spendUsd + result!.pendingEstimateUsd).toBeGreaterThan(0);
    expect(stub.openaiRequests).toHaveLength(12);
    expect(stub.falSubmissions).toHaveLength(0);
  }, testBudget(120_000));

  it("recovers a lost submit response from history, survives an interrupted completion and a retry snapshot", async () => {
    const { control, day, run } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("recover", 1, "person"), bytes: media15 }] });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.falBehavior = {
      loseAcknowledgement: true,
      accepted: async () => {
        await retryTrending(control.engine, day.engine, run.date, new Date());
        await writeRun(control.engine, run);
      },
    };
    const first = await remakeTrending(control.engine, books, run.date);
    expect(first?.stage).toBe("waiting");
    await books.close();
    books = new BookManager({ libraryDir: root });
    const reopened = await books.ensure(control.bookId);
    if (!reopened.ok) throw new Error(reopened.error.message);
    stub.falBehavior = { duplicateHistoryMatch: true };
    const ambiguous = await remakeTrending(reopened.value.engine, books, run.date, { now: () => new Date(first!.nextPollAt!) });
    expect(ambiguous).toMatchObject({ stage: "waiting", reason: expect.stringMatching(/ambiguous/i) });
    expect(stub.falStatusPolls).toHaveLength(0);
    const signal = new AbortController();
    stub.falBehavior = { collecting: () => signal.abort() };
    await expect(remakeTrending(reopened.value.engine, books, run.date, { now: () => new Date(ambiguous!.nextPollAt!) }, signal.signal)).rejects.toThrow();
    await books.close();
    books = new BookManager({ libraryDir: root });
    const restarted = await books.ensure(control.bookId);
    if (!restarted.ok) throw new Error(restarted.error.message);
    stub.falBehavior = {};
    const repaired = await remakeTrending(restarted.value.engine, books, run.date, { now: () => new Date(ambiguous!.nextPollAt!) });
    expect(repaired).toMatchObject({ stage: "completed", providerRequestId: "heygen-req-1" });
    expect(stub.falSubmissions).toHaveLength(1);
    expect(stub.openaiRequests).toHaveLength(1);
  }, testBudget(120_000));

  it("leaves a slow paid take waiting and completes it once through the real queue with the day poller active", async () => {
    const { control, day, run } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("poll", 1, "person"), bytes: media15 }] });
    configureProviderPollDriverForTests({ intervalMs: testBudget(20), timeoutMs: testBudget(1) });
    await setEngineRoot(root, control.engine);
    await setEngineRoot(root, day.engine);
    let ticks = 0;
    setProviderPollTickHookForTests((id) => { if (id === day.bookId) ticks++; });
    registerTrendingRemakeJob(books);
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.falBehavior.pollStatuses = [{ status: "IN_PROGRESS" }];
    const payload = { type: "trending_remake", bookId: control.bookId, date: run.date, onDemand: true };
    const restore = configureProviderEndpoints({ falQueueBaseURL: stub.baseURL, falBaseURL: stub.baseURL,
      elevenlabsBaseURL: stub.baseURL, openaiBaseURL: stub.baseURL + "/v1", pollIntervalMs: testBudget(10), timeoutMs: testBudget(120) });
    try {
      await queue.enqueueAndWait("slow-remake", payload, testBudget(90_000));
      expect(readRuns(control.engine)[0]?.remake?.stage).toBe("waiting");
      expect(ticks).toBeGreaterThan(0);
      await updateRun(control.engine, run.date, (current) => ({ ...current!, remake: {
        ...current!.remake!, nextPollAt: new Date().toISOString(), generationStartedAt: new Date(Date.now() - 7 * 3_600_000).toISOString(),
      } }));
      stub.falBehavior.pollStatuses = [{ status: "COMPLETED" }];
      await queue.enqueueAndWait("slow-remake-resume", payload, testBudget(90_000));
      expect(readRuns(control.engine)[0]?.remake?.stage).toBe("completed");
      expect(stub.falResultPolls).toEqual(["heygen-req-1"]);
      expect(stub.falSubmissions).toHaveLength(1);
      expect(day.engine.usage.recent(20).filter((row) => row.provider === "fal")).toMatchObject([{ status: "completed", externalId: "heygen-req-1" }]);
    } finally { restore(); }
  }, testBudget(180_000));

  it("stops a broken free trim after three attempts and reuses the allocated artifact", async () => {
    const { control, day, run } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("trim", 1, "person"), bytes: media21 }] });
    const asset = run.downloads[0]!.artifactId!;
    stub.openaiQueue.push({ decision: usableDecision({ windowStartSeconds: 2, windowEndSeconds: 16 }),
      received: async () => {
        const erased = await day.engine.files.delete(asset, "original.mp4");
        if (!erased.ok) throw new Error(erased.error.message);
      },
    });
    let count: number | undefined;
    for (let i = 0; i < 4; i++) {
      const result = await remakeTrending(control.engine, books, run.date);
      expect(result?.reason).toMatch(/missing/i);
      expect(result?.freeStepFailures).toBe(Math.min(3, i + 1));
      if (i >= 2) expect(result?.stage).toBe("failed");
      count ??= day.engine.artifacts.list().length;
      expect(day.engine.artifacts.list()).toHaveLength(count);
    }
    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.falSubmissions).toHaveLength(0);
  }, testBudget(90_000));

  it("queues ordinary research tagging and confines remake-only processing to free jobs", async () => {
    const { day, run } = await seedDayBookRun({ delivered: ["research", "runner", "trim", "take", "render"].map((handle, i) => ({
      video: makeRankedVideo("tag" + i, i + 1, handle), bytes: media15,
    })) });
    await setEngineRoot(root, day.engine);
    await pauseBookQueueForTests(day.bookId);
    const previous = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      for (const [i, download] of run.downloads.entries()) {
        const assetId = download.artifactId!;
        const asset = day.engine.artifacts.get(assetId);
        if (!asset.ok) throw new Error(asset.error.message);
        await processVideoFiles(day.engine, {
          type: "process_video", assetId, assetDir: asset.value.path, bookId: day.bookId,
          videoPath: join(asset.value.path, "original.mp4"), provenance: { research: { downstream: { analyze: false, transcribe: false } } },
          ...(i > 0 ? { skipDownstreamJobs: true } : {}),
          ...(i === 1 || i === 2 ? { cacheOnlyTagging: true } : {}),
          ...(i >= 3 ? { skipAssetTagging: true } : {}),
        });
        const tags = day.engine.jobs.queue.list({ type: "tag_asset" }).filter((job) => job.payload.assetId === assetId);
        expect(tags).toHaveLength(i < 3 ? 1 : 0);
        for (const job of tags) await runAssetTagging(day.engine, { type: "tag_asset", assetId, bookId: day.bookId, cacheOnly: job.payload.cacheOnly === true });
        const jobs = day.engine.jobs.queue.list().filter((job) => job.payload.assetId === assetId);
        expect(jobs.filter((job) => job.type === "analyze_video")).toHaveLength(i === 0 ? 1 : 0);
        expect(jobs.filter((job) => job.type.startsWith("transcribe"))).toHaveLength(0);
      }
    } finally { process.env.NODE_ENV = previous; }
  }, testBudget(120_000));

  it("refuses on-demand remakes with unsettled downloads or an active retry", async () => {
    const { control, day, run } = await seedDayBookRun({ delivered: [{ video: makeRankedVideo("settle", 1, "person"), bytes: media15 }] });
    const tool = makeTool();
    await updateRun(control.engine, run.date, () => ({ ...run, downloads: [{ ...run.downloads[0]!, status: "pending" }] }));
    const command = { op: "remake", date: run.date };
    expect((await tool.handler(command)).isError).toBe(true);
    await writeRun(control.engine, run);
    day.engine.jobs.queue.enqueue(enqueueOptions("active-retry", { type: "trending_retry", bookId: day.bookId, date: run.date }));
    expect((await tool.handler(command)).isError).toBe(true);
  });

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
      models: [...DEFAULT_REMAKE_MODELS],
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
      enabledAt: "2026-12-03T01:00:00.000Z",
      enabled: true,
      nightlyBudgetUsd: 1.5,
      character: { bookId: control.value.bookId, artifactId: imageId },
      ownHandle: "jtbkk",
    });

    const statusOn = JSON.parse((await tool.handler({ op: "status" })).content[0].text).schedules[0];
    expect(statusOn.remake).toEqual({
      config: savedRemake,
      models: [...DEFAULT_REMAKE_MODELS],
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
      nightlyBudgetUsd: NIGHTLY_BUDGET_USD,
      generationAttempted: true,
      providerRequestId: "heygen-req-1",
    });
    expect(result?.spendUsd).toBeGreaterThan(HEYGEN_15S_TAKE_USD);
    expect(result?.spendUsd).toBeLessThanOrEqual(NIGHTLY_BUDGET_USD);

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
    const videoUrls = stub.falSubmissions[0]?.body.reference_video_urls as string[];
    expect(videoUrls).toHaveLength(1);
    expect(stub.uploads.has(videoUrls[0]!)).toBe(true);
    expect(new URL(videoUrls[0]!).hash).toBe("");

    const finished = await day.engine.files.manifest(result!.finishedArtifactId!);
    if (!finished.ok) throw new Error(finished.error.message);
    const finishedPath = join(finished.value.path, "original.mp4");
    const take = await probeVideo(join(fixturesDir, "output15.mp4"));
    expect(await probeVideo(finishedPath)).toMatchObject({ width: take.width, height: take.height, avgFps: take.avgFps });
    expect((await readFile(finishedPath)).includes("crf=12.0 ")).toBe(true);

    const credit = await sourceCredit(day.engine, result!.generationArtifactId!);
    expect(credit).toMatchObject({ platform: "TikTok", handle: "kezzo819", text: "TikTok/@kezzo819" });

    const draft = readGraphicsDraft(day.engine, result!.generationArtifactId!);
    expect(draft?.document.layers).toMatchObject([
      { kind: "text", plate: null, items: [{ text: "jtbkk + kezzo819", icon: "tiktok" }] },
    ]);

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
    expect(shouldEnqueueAutomaticTagging({ provenance: { research: { downstream: { analyze: false } } } })).toBe(true);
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

  it.each(["top", "bottom"] as const)("covers burned-in text at the %s of the selected window", async (edge) => {
    const imagePath = join(fixturesDir, `caption-${edge}.png`);
    const videoPath = join(fixturesDir, `caption-${edge}.mp4`);
    const y = edge === "top" ? 30 : 174;
    await sharp(Buffer.from(`<svg width="144" height="256">
      <rect width="100%" height="100%" fill="navy"/>
      <text x="64" y="${y}" text-anchor="middle" fill="white">Hello</text>
    </svg>`)).png().toFile(imagePath);
    await runFfmpeg(["-y", "-loop", "1", "-framerate", "2", "-i", imagePath, "-t", "20",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", videoPath]);
    const { control, day, date } = await seedDayBookRun({
      delivered: [{ video: makeRankedVideo("captioned", 1, "creator", { durationSeconds: 20 }), bytes: await readFile(videoPath) }],
      ownHandle: "jtbkk",
    });
    const decision = usableDecision({
      sourceTextPosition: edge, headlineTh: "ลูกแมวเกาะกำแพงรอกินขนม", windowStartSeconds: 4, windowEndSeconds: 16,
    });
    stub.openaiQueue.push({ decision });
    const result = await remakeTrending(control.engine, books, date);
    expect(result?.stage).toBe("completed");
    const draft = readGraphicsDraft(day.engine, result!.generationArtifactId!);
    expect(draft?.document.layers).toMatchObject([
      { kind: "scrim", edge },
      { kind: "text", position: { anchor: edge }, plate: { color: "#FFFFFF", opacity: 1 }, items: [{ text: decision.headlineTh }] },
      { kind: "text", plate: null, items: [{ text: "jtbkk + creator" }] },
    ]);
    const finished = await day.engine.files.manifest(result!.finishedArtifactId!);
    if (!finished.ok) throw new Error(finished.error.message);
    const coveredText = join(fixturesDir, `covered-${edge}.png`);
    await runFfmpeg(["-y", "-i", join(finished.value.path, "original.mp4"), "-vf", `crop=30:8:50:${y - 8}`,
      "-frames:v", "1", coveredText]);
    const { channels } = await sharp(coveredText).stats();
    expect(channels[2]!.mean).toBeGreaterThan(75);
    expect(result?.plan).toMatchObject({ sourceTextPosition: edge, trimStartSeconds: 4, trimEndSeconds: 16 });
    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.openaiRequests[0]).toMatchObject({ max_output_tokens: 4096,
      text: { format: { schema: { required: expect.arrayContaining(["sourceTextPosition"]) } } },
    });
    expect(stub.falSubmissions).toHaveLength(1);
    expect(listPosts(day.engine)[0]?.definition.caption).toBe(decision.captionTh);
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
    const trimmedPath = join(manifest.value.path, "original.mp4");
    const trimmedProbe = await probeVideo(trimmedPath);
    expect(trimmedProbe.duration).toBeLessThanOrEqual(15.05);
    expect(trimmedProbe).toMatchObject({ fps: 21, avgFps: 21, width: 144, height: 256 });
    const trimmedBytes = await readFile(trimmedPath);
    const [referenceUrl] = stub.falSubmissions[0]!.body.reference_video_urls as string[];
    expect(stub.uploads.get(referenceUrl!)?.equals(trimmedBytes)).toBe(true);
    expect(trimmedBytes.includes("crf=12.0 ")).toBe(true);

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

  it("skips clips an earlier night's remake selected, without downloading or checking them, and picks the next fresh clip", async () => {
    const repeat = makeRankedVideo("7689124742393122078", 1, "user4586906149617");
    const retained = makeRankedVideo("1102", 2, "retainedremake");
    const fresh = makeRankedVideo("1103", 3, "freshclip");
    const { control, date } = await seedDayBookRun({
      delivered: [{ video: repeat, bytes: media15 }],
      runnersUp: [retained, fresh],
    });
    const earlierRemake = (selectedVideoId: string, selectedRank: number): TrendingRemakeRecord => ({
      stage: "completed",
      startedAt: "2026-12-01T17:40:00.000Z",
      updatedAt: "2026-12-01T18:00:00.000Z",
      completedAt: "2026-12-01T18:00:00.000Z",
      nightlyBudgetUsd: NIGHTLY_BUDGET_USD,
      spendUsd: 0,
      pendingEstimateUsd: 0,
      candidates: [],
      selectedVideoId,
      selectedRank,
    });
    await updateRun(control.engine, "2026-12-02", () => ({
      date: "2026-12-02",
      cutAt: "2026-12-01T17:30:00.000Z",
      ranking: "authentic",
      dayBookId: "earlier-day-book",
      videos: [],
      downloads: [],
      spend: 0,
      errors: [],
      completed: true,
      remake: earlierRemake(repeat.videoId, 15),
    }));
    await writeHistory(control.engine, {
      date: "2026-11-20",
      cutAt: "2026-11-19T17:30:00.000Z",
      ranking: "authentic",
      dayBookId: "retained-day-book",
      dayBookName: "tiktok-th-2026-11-20",
      retainedAt: "2026-11-25T00:00:00.000Z",
      videos: [],
      downloads: [],
      spend: 0,
      errors: [],
      remake: earlierRemake(retained.videoId, 4),
    });
    stub.openaiQueue.push({ decision: usableDecision() });

    const downloadedIds: string[] = [];
    const downloadRunnerUp: RunnerUpDownloader = async ({ day: dayEngine, video, artifactId }) => {
      downloadedIds.push(video.videoId);
      const wrote = await dayEngine.files.write(artifactId, "original.mp4", media15);
      if (!wrote.ok) throw new Error(wrote.error.message);
    };

    const result = await remakeTrending(control.engine, books, date, {
      pollIntervalMs: 10,
      pollTimeoutMs: testBudget(10_000),
      downloadRunnerUp,
    });
    expect(result?.stage).toBe("completed");
    expect(result?.selectedVideoId).toBe(fresh.videoId);
    expect(downloadedIds).toEqual([fresh.videoId]);
    expect(stub.openaiRequests).toHaveLength(1);
    expect(result?.candidates.map((c) => [c.videoId, c.outcome])).toEqual([[fresh.videoId, "selected"]]);
  }, testBudget(90_000));

  it("(4) stops after twelve rejected checks among 15 candidates, reports no suitable clip, and makes no take", async () => {
    const videos = Array.from({ length: 15 }, (_, i) => makeRankedVideo(String(2001 + i), i + 1, `u${i + 1}`));
    const first = videos[0]!;
    first.authentic = { score: 0.8, organic: 0.8, verdict: { kind: "candid", fit: 7, cover: true, why: "No person is shown." } };
    const delivered = videos.slice(0, 3).map((video) => ({ video, bytes: media15 }));
    const runnersUp = videos.slice(3);
    const { control, day, run, date } = await seedDayBookRun({ delivered, runnersUp });
    const checked = videos.slice(0, -1).filter((video) => video !== first && video !== runnersUp[0]);
    const rejected = checked.map((video) => ({
      videoId: video.videoId, outcome: "rejected", reason: `No adult in clip ${video.videoId}`,
    }));
    stub.openaiQueue.push(...rejected.map(({ reason }) => ({ decision: rejectedDecision(reason) })), { decision: usableDecision() });

    const downloads: string[] = [];
    const downloadRunnerUp: RunnerUpDownloader = async ({ day: dayEngine, video, artifactId }) => {
      downloads.push(video.videoId);
      if (video.videoId === runnersUp[0]!.videoId) throw new Error("Clip unavailable");
      const wrote = await dayEngine.files.write(artifactId, "original.mp4", media15);
      if (!wrote.ok) throw new Error(wrote.error.message);
    };

    const result = await remakeTrending(control.engine, books, date, { downloadRunnerUp });
    expect(result).toMatchObject({
      stage: "skipped",
      reason: expect.stringMatching(/no suitable clip/i),
      remakeSpendUsd: { generation: 0 },
    });
    expect(result?.takes).toBeUndefined();
    expect(stub.openaiRequests).toHaveLength(12);
    expect(stub.elevenlabsRequests).toHaveLength(12);
    expect(stub.falSubmissions).toHaveLength(0);
    expect(downloads).toEqual(runnersUp.slice(0, -1).map((video) => video.videoId));
    expect(result?.candidates.map((entry) => entry.videoId)).toEqual(videos.slice(0, -1).map((video) => video.videoId));
    expect(result?.candidates.filter((entry) => entry.outcome === "rejected")).toMatchObject(rejected);
    expect(result?.candidates[0]).toMatchObject({ outcome: "skipped-verdict" });
    expect(result?.candidates[3]).toMatchObject({ outcome: "download-failed", reason: "Clip unavailable" });

    const status = JSON.parse((await makeTool().handler({ op: "status", date })).content[0].text).schedules[0];
    expect(status.remake.lastRun).toMatchObject({
      stage: "skipped",
      reason: expect.stringMatching(/no suitable clip/i),
      candidates: result!.candidates,
    });
    const notebook = day.engine.notebooks.read(run.notebookId!);
    if (!notebook.ok) throw new Error(notebook.error.message);
    const summary = notebook.value.cells.find((cell) => cell.inputs?.workflowRole === "trending-summary");
    expect(summary?.prompt).toContain("Remake: skipped");
    expect(summary?.prompt).toMatch(/No suitable clip/i);
    for (const entry of result!.candidates) expect(summary?.prompt).toContain(entry.reason);
  }, testBudget(120_000));

  it("refuses a thirteenth understanding reservation on the same spend night across cut dates", async () => {
    const first = await seedDayBookRun({ date: "2026-12-01", nightlyBudgetUsd: 5, delivered: [] });
    const next = await seedDayBookRun({ date: "2026-12-02", nightlyBudgetUsd: 5, delivered: [] });
    const now = () => new Date("2026-12-03T01:00:00Z");
    const quote = estimateUnderstandingPass(6, 2500);
    const spend = remakeSpend(first.control.engine, first.day.engine, first.schedule.scheduleId, first.run, now, false);
    for (let rank = 1; rank <= 12; rank++) {
      spend.reserve("understanding", quote, `usage-${rank}`, `asset-${rank}`, `video-${rank}`, 0.90);
    }
    const otherDate = remakeSpend(next.control.engine, next.day.engine, next.schedule.scheduleId, next.run, now, false);
    expect(() => otherDate.reserve("understanding", quote, "usage-13", "asset-13", "video-13", 0.90)).toThrow("Candidate check limit reached");
  });

  it("stops before the fourth check when the budget only covers three checks and a 15-second take", async () => {
    const quote = estimateUnderstandingPass(6, 2500);
    const settled = computeEstimate({ provider: "openai", payload: { model: "gpt-5.6-sol" },
      costHints: { inputTokens: 1200, outputTokens: 400, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 } });
    const delivered = [1, 2, 3, 4].map((rank) => ({ video: makeRankedVideo(String(rank), rank, "person"), bytes: media15 }));
    const { control, date } = await seedDayBookRun({ delivered, nightlyBudgetUsd: HEYGEN_15S_TAKE_USD + quote.usd! + 2.5 * settled.usd! });
    stub.openaiQueue.push(...[1, 2, 3].map(() => ({ decision: rejectedDecision("No adult") })), { decision: usableDecision() });

    const result = await remakeTrending(control.engine, books, date, { estimateUnderstanding: () => quote });
    expect(result).toMatchObject({ stage: "stopped", reason: expect.stringMatching(/Candidate plus 15s HeyGen.*nightly budget/),
      remakeSpendUsd: { generation: 0 } });
    expect(result?.candidates.map((entry) => entry.rank)).toEqual([1, 2, 3]);
    expect(stub.openaiRequests).toHaveLength(3);
    expect(stub.falSubmissions).toHaveLength(0);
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
    expect(stub.openaiRequests).toHaveLength(0);
    expect(stub.falSubmissions).toHaveLength(0);
  }, testBudget(90_000));

  it("(6) never resubmits after a refusal and stops selection immediately on payment failure", async () => {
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
    const refused = await remakeTrending(runRefused.control.engine, books, runRefused.date, { pollIntervalMs: 10, now: () => new Date(runRefused.date + "T01:00:00Z") });
    expect(refused?.stage).toBe("waiting");
    expect(stub.falSubmissions).toHaveLength(1);

    const replay = await remakeTrending(runRefused.control.engine, books, runRefused.date, { pollIntervalMs: 10, now: () => new Date(runRefused.date + "T01:00:00Z") });
    expect(replay?.stage).toBe("waiting");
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
    const stopped402 = await remakeTrending(run402.control.engine, books, run402.date, { pollIntervalMs: 10, now: () => new Date(run402.date + "T01:00:00Z") });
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
    const stopped403 = await remakeTrending(run403.control.engine, books, run403.date, { pollIntervalMs: 10, now: () => new Date(run403.date + "T01:00:00Z") });
    expect(stopped403?.stage).toBe("stopped");
    expect(stopped403?.reason).toMatch(/403|Forbidden/);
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
    expect(queuedJob?.payload).toEqual({ type: "trending_remake", bookId: control.bookId, date, onDemand: true });

    await tool.handler({ op: "schedule", country: "TH", remake: { enabled: false } });
    const disabledCall = await tool.handler({ op: "remake", country: "TH", date });
    expect(disabledCall.isError).toBe(true);
    expect(disabledCall.content[0].text).toContain("disabled");
  }, testBudget(90_000));

  it("(10) 3-model comparison runs MiniMax H3, Wan 3.0, and HeyGen side-by-side and skips graphics/draft until finish_model picks a winner", async () => {
    const clip = makeRankedVideo("7712855322238429001", 1, "songkranhero", {
      caption: "สาดน้ำสงกรานต์ #สงกรานต์2569",
      durationSeconds: 21,
      authentic: {
        score: 0.91,
        organic: 0.72,
        verdict: { kind: "candid", fit: 9, cover: true, why: "A man splashes water during Songkran in Bangkok." },
      },
    });
    const { control, day, run, schedule, date } = await seedDayBookRun({
      delivered: [{ video: clip, bytes: media21 }],
      nightlyBudgetUsd: 10,
      ownHandle: "jtbkk",
      models: [H3_R2V_MODEL, WAN_R2V_MODEL, HEYGEN_R2V_MODEL],
    });
    stub.openaiQueue.push({
      decision: usableDecision({
        windowStartSeconds: 2,
        windowEndSeconds: 17,
        sourceTextPosition: "top",
        headlineTh: "สงกรานต์เดือดมาก",
      }),
    });

    const result = await remakeTrending(control.engine, books, date, {
      pollIntervalMs: 10,
      pollTimeoutMs: testBudget(10_000),
    });
    expect(result?.stage).toBe("completed");
    expect(result?.takes).toHaveLength(3);
    expect(result?.takes?.map((take) => [take.model, take.stage])).toEqual([
      [H3_R2V_MODEL, "completed"],
      [WAN_R2V_MODEL, "completed"],
      [HEYGEN_R2V_MODEL, "completed"],
    ]);
    expect(result?.finishedArtifactId).toBeUndefined();
    expect(result?.postCellId).toBeUndefined();
    expect(listPosts(day.engine)).toEqual([]);

    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.kieSubmissions).toHaveLength(2);
    expect(stub.falSubmissions).toHaveLength(1);

    const h3Sub = stub.kieSubmissions.find((item) => item.model === "minimax-h3/reference-to-video");
    const wanSub = stub.kieSubmissions.find((item) => item.model === "wan/3-0-video");
    expect(h3Sub?.input).toMatchObject({ duration: 15, resolution: "2K", aspect_ratio: "9:16" });
    expect(String(h3Sub?.input.prompt)).toContain("the source video");
    expect(String(h3Sub?.input.prompt)).toContain("reference image 1");
    expect(wanSub?.input).toMatchObject({ duration: 15, resolution: "1080P", aspect_ratio: "9:16", audio: false, nsfw_checker: false });
    expect(String(wanSub?.input.prompt)).toContain("@Video1");
    expect(String(wanSub?.input.prompt)).toContain("@Image1");
    expect(stub.falSubmissions[0]?.body).toMatchObject({ duration: 15, resolution: "2k", prompt_enhancement: "ultraquality" });
    for (const take of result!.takes!) {
      expect(take.audio).toMatchObject({
        source: "source-window",
        sourceArtifactId: result!.workingArtifactId,
        hasAudio: true,
        fit: "exact",
      });
    }

    expect(generationReceipts(control.engine, schedule.scheduleId, date)).toHaveLength(3);
    expect(result?.remakeSpendUsd?.generation).toBeGreaterThan(7.5);

    const notebook = day.engine.notebooks.read(run.notebookId!);
    if (!notebook.ok) throw new Error(notebook.error.message);
    const takeCells = result!.takes!.map((take) => notebook.value.cells.find((cell) => cell.id === take.cellId)!);
    expect(takeCells.every((cell) => cell && cell.inputs?.state === "completed")).toBe(true);
    expect(new Set(takeCells.map((cell) => cell.slot.row)).size).toBe(1);
    expect(takeCells.map((cell) => cell.slot.column)).toEqual([1, 3, 5]);

    const summaryCell = notebook.value.cells.find((cell) => cell.inputs?.workflowRole === "trending-summary");
    expect(summaryCell?.prompt).toContain("Remake takes: MiniMax H3 (completed); Wan 3.0 (completed); HeyGen (completed).");

    const finished = await remakeTrending(control.engine, books, date, {
      finishModel: H3_R2V_MODEL,
      pollIntervalMs: 10,
      pollTimeoutMs: testBudget(10_000),
    });
    expect(finished?.stage).toBe("completed");
    expect(finished?.selectedTakeModel).toBe(H3_R2V_MODEL);
    expect(finished?.audio).toMatchObject({
      source: "source-window",
      sourceArtifactId: result!.workingArtifactId,
      hasAudio: true,
    });
    expect(finished?.finishedArtifactId).toBeTruthy();
    expect(finished?.postCellId).toBeTruthy();
    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.kieSubmissions).toHaveLength(2);
    expect(stub.falSubmissions).toHaveLength(1);

    const credit = await sourceCredit(day.engine, result!.takes![0]!.artifactId!);
    expect(credit).toMatchObject({ platform: "TikTok", handle: "songkranhero" });
    const draft = readGraphicsDraft(day.engine, result!.takes![0]!.artifactId!);
    expect(draft?.document.layers.some((layer) => layer.kind === "text" && layer.items[0]?.text === "jtbkk + songkranhero")).toBe(true);
    expect(draft?.document.layers.some((layer) => layer.kind === "text" && layer.items[0]?.text === "สงกรานต์เดือดมาก")).toBe(true);
    expect(listPosts(day.engine)).toHaveLength(1);
    expect(listPosts(day.engine)[0]?.runtime.status).toBe("draft");
  }, testBudget(90_000));

  it("(11) enforces KIE_API_KEY pre-check and combined 3-model headroom before candidate understanding", async () => {
    const clip = makeRankedVideo("7712855322238429002", 1, "headroomclip");
    const { control, date } = await seedDayBookRun({
      delivered: [{ video: clip, bytes: media15 }],
      nightlyBudgetUsd: 10,
      models: [H3_R2V_MODEL, WAN_R2V_MODEL, HEYGEN_R2V_MODEL],
    });
    delete process.env.KIE_API_KEY;
    const missingKey = await remakeTrending(control.engine, books, date, { pollIntervalMs: 10 });
    expect(missingKey).toMatchObject({ stage: "stopped", reason: "KIE_API_KEY is not set" });
    expect(stub.openaiRequests).toHaveLength(0);

    process.env.KIE_API_KEY = "offline-kie-remake-key";
    const { control: lowBudgetControl, date: lowDate } = await seedDayBookRun({
      date: "2026-12-04",
      delivered: [{ video: clip, bytes: media15 }],
      nightlyBudgetUsd: 3.0,
      models: [H3_R2V_MODEL, WAN_R2V_MODEL, HEYGEN_R2V_MODEL],
    });
    const tooLow = await remakeTrending(lowBudgetControl.engine, books, lowDate, { pollIntervalMs: 10 });
    expect(tooLow?.stage).toBe("stopped");
    expect(tooLow?.reason).toContain("exceeds remaining nightly budget");
    expect(stub.openaiRequests).toHaveLength(0);
    expect(stub.kieSubmissions).toHaveLength(0);
    expect(stub.falSubmissions).toHaveLength(0);
  }, testBudget(60_000));

  it("(12) isolates per-model submit failures (422 refusal and Kie lost ack) without retrying and still completes surviving models", async () => {
    const clip = makeRankedVideo("7712855322238429003", 1, "partialfail");
    const { control, schedule, date } = await seedDayBookRun({
      delivered: [{ video: clip, bytes: media15 }],
      nightlyBudgetUsd: 10,
      models: [H3_R2V_MODEL, WAN_R2V_MODEL, HEYGEN_R2V_MODEL],
    });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.kieBehavior["wan/3-0-video"] = { submitStatus: 422, submitBody: { code: 422, msg: "Unsupported reference" } };
    stub.kieBehavior["minimax-h3/reference-to-video"] = { loseAcknowledgement: true };

    const result = await remakeTrending(control.engine, books, date, {
      pollIntervalMs: 10,
      pollTimeoutMs: testBudget(10_000),
    });
    expect(result?.stage).toBe("completed");
    expect(result?.takes?.find((t) => t.model === H3_R2V_MODEL)).toMatchObject({ stage: "failed", attempted: true });
    expect(result?.takes?.find((t) => t.model === WAN_R2V_MODEL)).toMatchObject({ stage: "stopped", attempted: true });
    expect(result?.takes?.find((t) => t.model === HEYGEN_R2V_MODEL)).toMatchObject({ stage: "completed", attempted: true });
    expect(generationReceipts(control.engine, schedule.scheduleId, date)).toHaveLength(3);

    const replayed = await remakeTrending(control.engine, books, date, { pollIntervalMs: 10 });
    expect(replayed?.stage).toBe("completed");
    expect(stub.kieSubmissions).toHaveLength(2);
    expect(stub.falSubmissions).toHaveLength(1);
  }, testBudget(60_000));

  it("(13) waits on slow Kie takes, holds retention, and finishes collecting even while paused", async () => {
    const clip = makeRankedVideo("7712855322238429004", 1, "slowkie");
    const { control, date } = await seedDayBookRun({
      delivered: [{ video: clip, bytes: media15 }],
      nightlyBudgetUsd: 10,
      models: [H3_R2V_MODEL, WAN_R2V_MODEL, HEYGEN_R2V_MODEL],
    });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.kieBehavior["minimax-h3/reference-to-video"] = { pollStates: [{ state: "waiting" }] };
    stub.kieBehavior["wan/3-0-video"] = { pollStates: [{ state: "generating" }] };
    const t0 = new Date("2026-12-03T02:00:00.000Z");

    const waiting = await remakeTrending(control.engine, books, date, {
      now: () => t0,
      pollIntervalMs: 10,
      pollTimeoutMs: 5,
    });
    expect(waiting?.stage).toBe("waiting");
    expect(waiting?.takes?.find((t) => t.model === HEYGEN_R2V_MODEL)?.stage).toBe("completed");
    expect(waiting?.takes?.find((t) => t.model === H3_R2V_MODEL)?.stage).toBe("waiting");
    expect(waiting?.takes?.find((t) => t.model === WAN_R2V_MODEL)?.stage).toBe("waiting");

    const retained = await retainTrending(control.engine, books, "2027-02-01");
    expect(retained?.deleted).toEqual([]);

    control.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, true);
    stub.kieBehavior["minimax-h3/reference-to-video"] = { pollStates: [{ state: "success" }] };
    stub.kieBehavior["wan/3-0-video"] = { pollStates: [{ state: "success" }] };

    const t1 = new Date(Date.parse(waiting!.nextPollAt!) + 1_000);
    const collected = await remakeTrending(control.engine, books, date, {
      now: () => t1,
      pollIntervalMs: 10,
      pollTimeoutMs: testBudget(10_000),
    });
    expect(collected?.stage).toBe("completed");
    expect(collected?.takes?.every((take) => take.stage === "completed")).toBe(true);
    expect(stub.kieSubmissions).toHaveLength(2);
    expect(stub.falSubmissions).toHaveLength(1);
  }, testBudget(90_000));

  it("(14) ships trimmed source audio on every take, calls Wan with audio off, and preserves source audio through graphics and Post snapshot", async () => {
    const trimmedSourceBytes = await customAudioClip(
      join(fixturesDir, "windowed-source20.mp4"),
      20,
      "navy",
      "aevalsrc='if(between(t,4.0,9.0),0.6*sin(2*PI*440*t),0)':s=44100:d=20",
    );
    const clip = makeRankedVideo("7712855322238429010", 1, "audiowindow", { durationSeconds: 20 });
    const { control, day, date } = await seedDayBookRun({
      delivered: [{ video: clip, bytes: trimmedSourceBytes }],
      nightlyBudgetUsd: 9,
      ownHandle: "jtbkk",
      models: [H3_R2V_MODEL, WAN_R2V_MODEL],
    });
    stub.openaiQueue.push({
      decision: usableDecision({ windowStartSeconds: 4, windowEndSeconds: 16 }),
    });
    stub.kieBehavior["minimax-h3/reference-to-video"] = { pollStates: [{ state: "success", resultVideoKey: "generatedNoisy12" }] };
    stub.kieBehavior["wan/3-0-video"] = { pollStates: [{ state: "success", resultVideoKey: "generatedNoisy12" }] };

    const compared = await remakeTrending(control.engine, books, date, { pollIntervalMs: 10, pollTimeoutMs: testBudget(10_000) });
    expect(compared?.stage).toBe("completed");
    const wanSub = stub.kieSubmissions.find((item) => item.model === "wan/3-0-video");
    expect(wanSub?.input.audio).toBe(false);

    for (const take of compared!.takes!) {
      expect(take.audio).toMatchObject({
        source: "source-window",
        sourceArtifactId: compared!.workingArtifactId,
        hasAudio: true,
        fit: "exact",
      });
      const takeManifest = await day.engine.files.manifest(take.artifactId!);
      if (!takeManifest.ok) throw new Error(takeManifest.error.message);
      const takeVideoPath = join(takeManifest.value.path, "original.mp4");
      const takeMp3Path = join(takeManifest.value.path, "original.mp3");
      expect(await measureAudioRms(takeVideoPath, 0.5, 3.5)).toBeGreaterThan(0.25);
      expect(await measureAudioRms(takeVideoPath, 6.5, 4.5)).toBeLessThan(0.02);
      expect(await measureAudioRms(takeMp3Path, 0.5, 3.5)).toBeGreaterThan(0.25);
      expect(await measureAudioRms(takeMp3Path, 6.5, 4.5)).toBeLessThan(0.02);
      const meta = await day.engine.metadata.artifacts.read<Record<string, unknown>>(take.artifactId!, "original");
      expect(meta.ok && meta.value).toMatchObject({
        source_audio: "source-window",
        source_audio_artifact_id: compared!.workingArtifactId,
        hasAudio: true,
      });
    }

    const finished = await remakeTrending(control.engine, books, date, {
      finishModel: WAN_R2V_MODEL,
      pollIntervalMs: 10,
      pollTimeoutMs: testBudget(10_000),
    });
    expect(finished?.stage).toBe("completed");
    expect(finished?.audio).toMatchObject({
      source: "source-window",
      sourceArtifactId: compared!.workingArtifactId,
      hasAudio: true,
    });
    const status = JSON.parse((await makeTool().handler({ op: "status", date })).content[0].text).schedules[0];
    expect(status.remake.lastRun.audio).toMatchObject({
      source: "source-window",
      sourceArtifactId: compared!.workingArtifactId,
      hasAudio: true,
    });
    const finishedManifest = await day.engine.files.manifest(finished!.finishedArtifactId!);
    if (!finishedManifest.ok) throw new Error(finishedManifest.error.message);
    const finishedVideoPath = join(finishedManifest.value.path, "original.mp4");
    expect(await measureAudioRms(finishedVideoPath, 0.5, 3.5)).toBeGreaterThan(0.25);
    expect(await measureAudioRms(finishedVideoPath, 6.5, 4.5)).toBeLessThan(0.02);
    const finishedMeta = await day.engine.metadata.artifacts.read<Record<string, unknown>>(finished!.finishedArtifactId!, "original");
    expect(finishedMeta.ok && finishedMeta.value).toMatchObject({
      source_audio: "source-window",
      source_audio_artifact_id: compared!.workingArtifactId,
    });
    const postSnapshotId = listPosts(day.engine)[0]!.definition.source!.snapshotArtifactId!;
    const snapshotManifest = await day.engine.files.manifest(postSnapshotId);
    if (!snapshotManifest.ok) throw new Error(snapshotManifest.error.message);
    expect(await measureAudioRms(join(snapshotManifest.value.path, "original.mp4"), 0.5, 3.5)).toBeGreaterThan(0.25);
    expect(await measureAudioRms(join(snapshotManifest.value.path, "original.mp4"), 6.5, 4.5)).toBeLessThan(0.02);
  }, testBudget(90_000));

  it("(15) ships silent takes and finished graphics when the source window has no audio track", async () => {
    const silentSourceBytes = await customAudioClip(join(fixturesDir, "silent-source12.mp4"), 12, "navy", null);
    const silentClip = makeRankedVideo("7712855322238429011", 1, "silentsrc", { durationSeconds: 12 });
    const silentRun = await seedDayBookRun({
      date: "2026-12-05",
      delivered: [{ video: silentClip, bytes: silentSourceBytes }],
      nightlyBudgetUsd: 6,
      ownHandle: "jtbkk",
      models: [HEYGEN_R2V_MODEL],
    });
    stub.openaiQueue.push({ decision: usableDecision({ windowStartSeconds: 0, windowEndSeconds: 12 }) });
    stub.falBehavior = { resultVideoKey: "generatedNoisy12" };

    const silentResult = await remakeTrending(silentRun.control.engine, books, silentRun.date, {
      pollIntervalMs: 10,
      pollTimeoutMs: testBudget(10_000),
    });
    expect(silentResult?.stage).toBe("completed");
    expect(silentResult?.audio).toMatchObject({
      source: "source-window",
      sourceArtifactId: silentResult!.workingArtifactId,
      hasAudio: false,
      fit: "silent-source",
    });
    const silentTakeCaptionSource = await captionMediaSource(silentRun.day.engine, silentResult!.generationArtifactId!);
    expect(silentTakeCaptionSource.hasAudio).toBe(false);
    expect(silentTakeCaptionSource.audioFile).toBeNull();
    const silentFinishedCaptionSource = await captionMediaSource(silentRun.day.engine, silentResult!.finishedArtifactId!);
    expect(silentFinishedCaptionSource.hasAudio).toBe(false);
    expect(silentFinishedCaptionSource.audioFile).toBeNull();
    expect(stub.elevenlabsRequests).toHaveLength(0);
  }, testBudget(90_000));

  it("(16) replaces audio and clears stale generated transcripts when finishing a legacy take", async () => {
    const legacySourceBytes = await customAudioClip(
      join(fixturesDir, "legacy-source12.mp4"),
      12,
      "navy",
      "aevalsrc='if(lt(t,5.0),0.6*sin(2*PI*440*t),0)':s=44100:d=12",
    );
    const legacyClip = makeRankedVideo("7712855322238429012", 1, "legacyfinish", { durationSeconds: 12 });
    const legacyRun = await seedDayBookRun({
      date: "2026-12-06",
      delivered: [{ video: legacyClip, bytes: legacySourceBytes }],
      nightlyBudgetUsd: 9,
      ownHandle: "jtbkk",
      models: [H3_R2V_MODEL, WAN_R2V_MODEL],
    });
    stub.openaiQueue.push({ decision: usableDecision({ windowStartSeconds: 0, windowEndSeconds: 12 }) });
    stub.kieBehavior["minimax-h3/reference-to-video"] = { pollStates: [{ state: "success", resultVideoKey: "generatedNoisy12" }] };
    stub.kieBehavior["wan/3-0-video"] = { pollStates: [{ state: "success", resultVideoKey: "generatedNoisy12" }] };
    const preLegacy = await remakeTrending(legacyRun.control.engine, books, legacyRun.date, { pollIntervalMs: 10 });
    const legacyTakeId = preLegacy!.takes![0]!.artifactId!;
    await legacyRun.day.engine.files.write(legacyTakeId, "original.mp4", generatedNoisy12);
    await legacyRun.day.engine.files.write(legacyTakeId, "elevenlabs.json", JSON.stringify({
      text: "กูอยากไปเงียบๆ ป่ะ?",
      words: [{ text: "กู", start: 1.0, end: 1.2, type: "word" }],
    }));
    await legacyRun.day.engine.metadata.artifacts.write(legacyTakeId, "trending-remake-completed", {
      taskId: preLegacy!.takes![0]!.providerRequestId!,
    });
    const oldOriginal = await legacyRun.day.engine.metadata.artifacts.read<Record<string, unknown>>(legacyTakeId, "original");
    if (oldOriginal.ok) {
      const { source_audio: _a, source_audio_artifact_id: _b, audio_fit: _c, audio_replaced_at: _d, ...rest } = oldOriginal.value;
      await legacyRun.day.engine.metadata.artifacts.write(legacyTakeId, "original", rest);
    }
    await updateRun(legacyRun.control.engine, legacyRun.date, (current) => ({
      ...current!,
      remake: {
        ...current!.remake!,
        audio: undefined,
        takes: current!.remake!.takes!.map((take) => ({ ...take, audio: undefined })),
      },
    }));

    const legacyFinished = await remakeTrending(legacyRun.control.engine, books, legacyRun.date, {
      finishModel: H3_R2V_MODEL,
      pollIntervalMs: 10,
      pollTimeoutMs: testBudget(10_000),
    });
    expect(legacyFinished?.stage).toBe("completed");
    expect(legacyFinished?.audio).toMatchObject({
      source: "source-window",
      sourceArtifactId: preLegacy!.workingArtifactId,
      hasAudio: true,
    });
    const legacyTakeCaption = await captionMediaSource(legacyRun.day.engine, legacyTakeId);
    expect(legacyTakeCaption.transcriptFile).toBeNull();
    const legacyFinishedCaption = await captionMediaSource(legacyRun.day.engine, legacyFinished!.finishedArtifactId!);
    expect(legacyFinishedCaption.transcriptFile).toBeNull();
    expect(await measureAudioRms(legacyFinishedCaption.path, 0.5, 3.5)).toBeGreaterThan(0.25);
    expect(await measureAudioRms(legacyFinishedCaption.path, 6.5, 4.5)).toBeLessThan(0.02);
  }, testBudget(90_000));

  it("(17) rejects 1:1 square sources and cut skits locally for free before transcription or OpenAI and keeps reasons in status", async () => {
    const squarePath = join(fixturesDir, "d10-square.mp4");
    await runFfmpeg([
      "-y",
      "-f", "lavfi", "-i", "color=c=navy:s=720x720:r=12:d=6",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      ...AUDIO_OPTS,
      squarePath,
    ]);
    const skitCutPath = join(fixturesDir, "d08-skit.mp4");
    await runFfmpeg([
      "-y",
      "-f", "lavfi", "-i", "color=c=0x203040:s=144x256:r=15:d=1.6,drawbox=x=20:y=40:w=80:h=160:color=0xd0d0d0:t=fill",
      "-f", "lavfi", "-i", "color=c=0x101018:s=144x256:r=15:d=1.8,drawbox=x=10:y=10:w=120:h=220:color=0x906040:t=fill",
      "-f", "lavfi", "-i", "color=c=0x050508:s=144x256:r=15:d=1.8,drawbox=x=50:y=120:w=40:h=80:color=0x3080ff:t=fill",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=5.2",
      "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
      "-map", "[v]", "-map", "3:a:0",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      ...AUDIO_OPTS,
      skitCutPath,
    ]);
    const twoShotLongPath = join(fixturesDir, "long-with-cut.mp4");
    await runFfmpeg([
      "-y",
      "-f", "lavfi", "-i", "color=c=0x203040:s=144x256:r=12:d=12",
      "-f", "lavfi", "-i", "color=c=0x907040:s=144x256:r=12:d=12",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=24",
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]",
      "-map", "[v]", "-map", "2:a:0",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      ...AUDIO_OPTS,
      twoShotLongPath,
    ]);

    const [squareBytes, skitBytes, longCutBytes] = await Promise.all([
      readFile(squarePath),
      readFile(skitCutPath),
      readFile(twoShotLongPath),
    ]);

    const { control, date } = await seedDayBookRun({
      date: "2026-12-10",
      delivered: [
        { video: makeRankedVideo("7703234860713921813", 1, "tun.love.khabib", { durationSeconds: 6 }), bytes: squareBytes },
        { video: makeRankedVideo("7703234860713921814", 2, "oat_the_content", { durationSeconds: 5 }), bytes: skitBytes },
        { video: makeRankedVideo("7703234860713921815", 3, "twoshot", { durationSeconds: 24 }), bytes: longCutBytes },
        { video: makeRankedVideo("7703234860713921816", 4, "fixedcctv", { durationSeconds: 15 }), bytes: media15 },
      ],
      ownHandle: "jtbkk",
    });

    stub.openaiQueue.push(
      { decision: usableDecision({ windowStartSeconds: 6, windowEndSeconds: 18 }) },
      { decision: usableDecision({ swapTarget: "the man dancing beside the fuel pump" }) },
    );

    const result = await remakeTrending(control.engine, books, date, { pollIntervalMs: 10 });
    expect(result?.stage).toBe("completed");
    expect(result?.selectedHandle).toBe("fixedcctv");
    expect(stub.elevenlabsRequests).toHaveLength(2);
    expect(stub.openaiRequests).toHaveLength(2);
    expect(stub.falSubmissions).toHaveLength(1);

    const status = JSON.parse((await makeTool().handler({ op: "status", date })).content[0].text).schedules[0];
    const candidates = status.remake.lastRun.candidates as Array<{ handle: string; outcome: string; localCheck?: boolean; reason: string }>;
    expect(candidates).toHaveLength(4);
    expect(candidates[0]).toMatchObject({
      handle: "tun.love.khabib",
      outcome: "rejected",
      localCheck: true,
      reason: expect.stringMatching(/720x720.*1:1.*9:16/),
    });
    expect(candidates[1]).toMatchObject({
      handle: "oat_the_content",
      outcome: "rejected",
      localCheck: true,
      reason: expect.stringMatching(/scene cut/i),
    });
    expect(candidates[2]).toMatchObject({
      handle: "twoshot",
      outcome: "rejected",
      reason: expect.stringMatching(/Selected window.*scene cut.*12\.0s/i),
    });
    expect(candidates[3]).toMatchObject({
      handle: "fixedcctv",
      outcome: "selected",
    });
  }, testBudget(90_000));

  it("(18) transcribes candidates with ElevenLabs scribe_v2 before OpenAI, passes transcripts into the check, caches elevenlabs.json, and stops if ELEVENLABS_API_KEY is missing", async () => {
    const canoSpeech = "ไม่ท่วมเลยครับ ที่นี่ไม่ท่วมครับ เดินทางสะดวกมาก ไม่มีปัญหาครับ";
    const songLyrics = "ก๊อก ก๊อก ก๊อก เปิดประตู เปิดออกดูว่าใครมา แล้วใครจะมาเปิดประตูหัวใจ";
    const { control, day, date } = await seedDayBookRun({
      date: "2026-12-08",
      delivered: [
        { video: makeRankedVideo("9001", 1, "snack_stou"), bytes: media15 },
        { video: makeRankedVideo("9002", 2, "user9476033616860"), bytes: media15 },
        { video: makeRankedVideo("9003", 3, "poppular"), bytes: media15 },
      ],
      ownHandle: "jtbkk",
    });
    stub.elevenlabsQueue.push(
      {
        body: {
          language_code: "tha",
          language_probability: 0.99,
          text: canoSpeech,
          words: [
            { text: "ไม่ท่วมเลยครับ", start: 0.4, end: 1.4, type: "word", speaker_id: "speaker_0" },
            { text: " ", start: 1.4, end: 1.6, type: "spacing" },
            { text: "เดินทางสะดวกมาก", start: 1.6, end: 3.1, type: "word", speaker_id: "speaker_0" },
          ],
        },
      },
      {
        body: {
          language_code: "tha",
          language_probability: 0.99,
          text: songLyrics,
          words: [
            { text: "(singing)", start: 0.1, end: 1.0, type: "audio_event" },
            { text: "ก๊อก ก๊อก ก๊อก เปิดประตู", start: 1.0, end: 3.5, type: "word", speaker_id: "speaker_0" },
          ],
        },
      },
      {
        body: { language_code: "tha", language_probability: 0.95, text: "", words: [{ text: "(music)", start: 0.2, end: 4.0, type: "audio_event" }] },
      },
    );
    stub.openaiQueue.push(
      {
        decision: rejectedDecision("Water/kayak physics and sarcastic off-screen Thai commentary carry the joke", {
          hasWaterOrVehiclePhysics: true,
          jokeDependsOnSpeechOrLyrics: true,
        }),
      },
      {
        decision: rejectedDecision("Dog squeezing through door gap (animal subject) carried by sung Thai lyrics", {
          isAnimalSubject: true,
          jokeDependsOnSpeechOrLyrics: true,
        }),
      },
      {
        decision: rejectedDecision("Joke depends on Captain Jack Sparrow pirate costume", {
          jokeDependsOnCostumePropOrIdentity: true,
        }),
      },
    );

    const result = await remakeTrending(control.engine, books, date, { pollIntervalMs: 10 });
    expect(result).toMatchObject({
      stage: "skipped",
      reason: expect.stringMatching(/no suitable clip/i),
      remakeSpendUsd: { generation: 0 },
    });
    expect(result?.takes).toBeUndefined();
    expect(stub.elevenlabsRequests).toHaveLength(3);
    expect(stub.openaiRequests).toHaveLength(3);
    expect(stub.falSubmissions).toHaveLength(0);

    const reqTexts = stub.openaiRequests.map((req) => {
      const input = req.input as Array<{ content: Array<{ type: string; text?: string }> }>;
      return input[0]!.content.find((part) => part.type === "input_text")?.text ?? "";
    });
    expect(reqTexts[0]).toContain("ไม่ท่วมเลยครับ");
    expect(reqTexts[0]).toContain("เดินทางสะดวกมาก");
    expect(reqTexts[1]).toContain("(singing)");
    expect(reqTexts[1]).toContain("ก๊อก ก๊อก ก๊อก เปิดประตู");
    expect(reqTexts[2]).toContain("(music)");

    const firstArtifactId = readRuns(control.engine).find((r) => r.date === date)!.downloads[0]!.artifactId!;
    const cachedSidecar = await day.engine.files.read(firstArtifactId, "elevenlabs.json");
    expect(cachedSidecar.ok).toBe(true);
    expect(cachedSidecar.ok && cachedSidecar.value.toString("utf8")).toContain("ไม่ท่วมเลยครับ");

    const status = JSON.parse((await makeTool().handler({ op: "status", date })).content[0].text).schedules[0];
    expect(status.remake.lastRun.candidates.map((c: { handle: string; outcome: string; transcriptStatus?: string }) => [c.handle, c.outcome, c.transcriptStatus])).toEqual([
      ["snack_stou", "rejected", "transcribed"],
      ["user9476033616860", "rejected", "transcribed"],
      ["poppular", "rejected", "transcribed"],
    ]);

    stub.reset();
    delete process.env.ELEVENLABS_API_KEY;
    const noKeyRun = await seedDayBookRun({
      date: "2026-12-09",
      delivered: [{ video: makeRankedVideo("9010", 1, "needskey"), bytes: media15 }],
    });
    const stopped = await remakeTrending(noKeyRun.control.engine, books, noKeyRun.date, { pollIntervalMs: 10 });
    expect(stopped).toMatchObject({ stage: "stopped", reason: "ELEVENLABS_API_KEY is not set" });
    expect(stub.elevenlabsRequests).toHaveLength(0);
    expect(stub.openaiRequests).toHaveLength(0);
    expect(stub.falSubmissions).toHaveLength(0);
  }, testBudget(90_000));

  it("(19) replays the 2026-12-11 ten-candidate night across a 32-fit cut, walks into the remake pool, and selects rank 12 inside 12 paid checks", async () => {
    const cutDate = "2026-12-11";
    const cutTimestamp = "2026-12-10T17:30:00.000Z";
    const observedAt = "2026-12-10T17:01:00.000Z";
    const postedAt = "2026-12-06T09:00:00.000Z";

    const cutClipPath = join(fixturesDir, "r19-cuts.mp4");
    const landscapePath = join(fixturesDir, "r19-16x9.mp4");
    const ratio3x4Path = join(fixturesDir, "r19-3x4.mp4");
    await Promise.all([
      runFfmpeg([
        "-y",
        "-f", "lavfi", "-i", "color=c=0x203040:s=144x256:r=15:d=1.6,drawbox=x=20:y=40:w=80:h=160:color=0xd0d0d0:t=fill",
        "-f", "lavfi", "-i", "color=c=0x101018:s=144x256:r=15:d=1.8,drawbox=x=10:y=10:w=120:h=220:color=0x906040:t=fill",
        "-f", "lavfi", "-i", "color=c=0x050508:s=144x256:r=15:d=1.8,drawbox=x=50:y=120:w=40:h=80:color=0x3080ff:t=fill",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=5.2",
        "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
        "-map", "[v]", "-map", "3:a:0",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        ...AUDIO_OPTS,
        cutClipPath,
      ]),
      runFfmpeg([
        "-y",
        "-f", "lavfi", "-i", "color=c=navy:s=320x180:r=12:d=6",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        ...AUDIO_OPTS,
        landscapePath,
      ]),
      runFfmpeg([
        "-y",
        "-f", "lavfi", "-i", "color=c=teal:s=180x240:r=12:d=6",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        ...AUDIO_OPTS,
        ratio3x4Path,
      ]),
    ]);
    const [cutClipBytes, landscapeBytes, ratio3x4Bytes] = await Promise.all([
      readFile(cutClipPath),
      readFile(landscapePath),
      readFile(ratio3x4Path),
    ]);

    const firstTen = [
      { videoId: "7716361728421858578", handle: "user9704260074252" },
      { videoId: "7714375442928585991", handle: "user3593319540848" },
      { videoId: "7716122140973681940", handle: "vsn1686_" },
      { videoId: "7716108720043756801", handle: "kea.xxv" },
      { videoId: "7714650564927196437", handle: "homiekittyhotel" },
      { videoId: "7705444786320280839", handle: "taohoobipolar" },
      { videoId: "7716387157492911381", handle: "nichat87" },
      { videoId: "7694946327599353096", handle: "dorakitichai" },
      { videoId: "7711366205344337172", handle: "kimpungpa" },
      { videoId: "7714201854573317397", handle: "pphatt67" },
    ];
    const thirtyTwo = [
      ...firstTen,
      ...Array.from({ length: 22 }, (_, offset) => {
        const rank = offset + 11;
        return {
          videoId: `7716400000000000${String(rank).padStart(3, "0")}`,
          handle: rank === 11 ? "rank11_animal" : rank === 12 ? "rank12_cctv" : `rank${rank}_clip`,
        };
      }),
    ];

    const control = await ensureControlBook(books, {
      ...baseSchedule,
      ranking: "authentic",
      topN: 2,
      substituteFailures: true,
      criteria: { judgeLimit: 40, maxAgeDays: 90, minViews: 100_000, maxDurationSeconds: 60 },
      sources: [{ id: "omkar" }],
    });
    const characterArtifactId = await seedCharacterImage(control.engine);
    await writeSchedule(control.engine, {
      ...readSchedule(control.engine)!,
      remake: {
        enabled: true,
        nightlyBudgetUsd: NIGHTLY_BUDGET_USD,
        character: {
          bookId: control.bookId,
          artifactId: characterArtifactId,
          description: "the man in the green shirt",
        },
        ownHandle: "jtbkk",
        models: [HEYGEN_R2V_MODEL],
      },
    });

    await updateLedger(control.engine, "2026-12-11", (ledger) => ({
      ...ledger,
      sightings: thirtyTwo.map((clip, index) => {
        const views = 1_500_000 - index * 30_000;
        const likeRate = 0.029 - index * 0.0007;
        return sighting(clip.videoId, {
          url: `https://www.tiktok.com/@${clip.handle}/video/${clip.videoId}`,
          author: { handle: clip.handle },
          caption: `Clip ${index + 1}`,
          originRegion: "TH",
          createdAt: postedAt,
          observedAt,
          durationSeconds: 15,
          kind: "video",
          aiGenerated: false,
          isAd: false,
          source: "omkar",
          sourceRank: index + 1,
          metrics: {
            views,
            likes: Math.round(views * likeRate),
            shares: Math.round(views * 0.015),
            saves: Math.round(views * 0.003),
            comments: Math.round(views * 0.0004),
          },
        });
      }),
    }));

    for (let i = 0; i < thirtyTwo.length; i += 1) {
      stub.openaiQueue.push({
        decision: { kind: "candid", fit: 7, why: "Real everyday Thai clip caught on camera." },
      });
    }

    const cutRun = (await cutTrending(control.engine, books, cutDate, cutTimestamp, {
      enqueue: async (key, payload) => {
        const selected = books.get(String(payload.bookId));
        if (!selected.ok) throw new Error(selected.error.message);
        return selected.value.engine.jobs.queue.enqueue(enqueueOptions(key, payload)).job;
      },
    }))!;

    expect(cutRun.funnel).toMatchObject({ seen: 32, candidates: 32, checked: 32, fit: 32 });
    expect(cutRun.videos.map((video) => [video.rank, video.videoId])).toEqual([
      [1, firstTen[0]!.videoId],
      [2, firstTen[1]!.videoId],
    ]);
    expect(cutRun.runnersUp).toHaveLength(8);
    expect(cutRun.runnersUp?.map((video) => video.rank)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    const pool = readRemakePool(control.engine, cutDate);
    expect(pool).toHaveLength(22);
    expect(pool[0]).toMatchObject({ rank: 11, videoId: thirtyTwo[10]!.videoId });
    expect(pool[21]).toMatchObject({ rank: 32, videoId: thirtyTwo[31]!.videoId });

    const daySelected = books.get(cutRun.dayBookId);
    if (!daySelected.ok) throw new Error(daySelected.error.message);
    const dayEngine = daySelected.value.engine;
    for (const download of cutRun.downloads) {
      const wrote = await dayEngine.files.write(download.artifactId!, "original.mp4", media15);
      if (!wrote.ok) throw new Error(wrote.error.message);
      const job = dayEngine.jobs.queue.get(download.queueJobId!);
      if (job) await dayEngine.jobs.queue.complete(job.id);
    }
    await updateRun(control.engine, cutDate, (current) => ({
      ...current!,
      downloads: current!.downloads.map((download) => ({ ...download, status: "completed" as const })),
    }));

    const statusBeforeRemake = JSON.parse((await makeTool(() => new Date("2026-12-10T17:32:00.000Z")).handler({ op: "status", date: cutDate })).content[0].text).schedules[0];
    expect(statusBeforeRemake.lastRun.videos).toHaveLength(2);
    expect(statusBeforeRemake.lastRun.runnersUp).toHaveLength(8);

    stub.openaiRequests.length = 0;
    stub.elevenlabsRequests.length = 0;
    stub.openaiQueue.push(
      { decision: rejectedDecision("The main subject performing the action is a cat; animal-to-person swaps are not allowed.", { isAnimalSubject: true, hasSingleAdultPerson: false }) },
      { decision: rejectedDecision("Main action is performed by a tiger-costumed dog, not one clear adult person.", { isAnimalSubject: true, hasSingleAdultPerson: false }) },
      { decision: rejectedDecision("Multiple men with no single clear swap target; filmed from a moving car.", { hasSingleAdultPerson: false }) },
      { decision: rejectedDecision("The main subject performing the action is a dog, not an adult human.", { isAnimalSubject: true, hasSingleAdultPerson: false }) },
      { decision: rejectedDecision("The main subject performing the action is an animal, not a single adult human.", { isAnimalSubject: true, hasSingleAdultPerson: false }) },
      { decision: rejectedDecision("The clip centers on a cat as the comedic subject with spoken Thai narration.", { isAnimalSubject: true, hasSingleAdultPerson: false, jokeDependsOnSpeechOrLyrics: true }) },
      { decision: rejectedDecision("Rank 11 shows a pet dog, not an adult person.", { isAnimalSubject: true, hasSingleAdultPerson: false }) },
      { decision: usableDecision({ swapTarget: "the customer dancing beside the coin fuel pump" }) },
    );

    const downloadedIds: string[] = [];
    const downloadRunnerUp: RunnerUpDownloader = async ({ day: targetDay, video, artifactId }) => {
      downloadedIds.push(video.videoId);
      if (video.videoId === firstTen[8]!.videoId) {
        throw new Error("geo-blocked: 7711366205344337172: TikTok shows this post only in its home region (status code 10231, cross_border_violation)");
      }
      const bytes = video.videoId === firstTen[5]!.videoId
        ? cutClipBytes
        : video.videoId === firstTen[7]!.videoId
          ? landscapeBytes
          : video.videoId === firstTen[9]!.videoId
            ? ratio3x4Bytes
            : media15;
      const wrote = await targetDay.files.write(artifactId, "original.mp4", bytes);
      if (!wrote.ok) throw new Error(wrote.error.message);
    };

    const result = await remakeTrending(control.engine, books, cutDate, {
      pollIntervalMs: 10,
      pollTimeoutMs: testBudget(10_000),
      downloadRunnerUp,
      now: () => new Date("2026-12-10T17:35:00.000Z"),
    });

    expect(result?.stage).toBe("completed");
    expect(result?.selectedRank).toBe(12);
    expect(result?.selectedVideoId).toBe(thirtyTwo[11]!.videoId);
    expect(result?.selectedHandle).toBe("rank12_cctv");
    expect(stub.openaiRequests).toHaveLength(8);
    expect(stub.elevenlabsRequests).toHaveLength(8);
    expect(stub.falSubmissions).toHaveLength(1);
    expect(downloadedIds).toEqual(thirtyTwo.slice(2, 12).map((clip) => clip.videoId));

    const status = JSON.parse((await makeTool(() => new Date("2026-12-10T17:40:00.000Z")).handler({ op: "status", date: cutDate })).content[0].text).schedules[0];
    expect(status.remake.lastRun.candidates.map((c: { rank: number; source: string; outcome: string; localCheck?: boolean }) => [c.rank, c.source, c.outcome, Boolean(c.localCheck)])).toEqual([
      [1, "delivered", "rejected", false],
      [2, "delivered", "rejected", false],
      [3, "runner-up", "rejected", false],
      [4, "runner-up", "rejected", false],
      [5, "runner-up", "rejected", false],
      [6, "runner-up", "rejected", true],
      [7, "runner-up", "rejected", false],
      [8, "runner-up", "rejected", true],
      [9, "runner-up", "download-failed", false],
      [10, "runner-up", "rejected", true],
      [11, "ranked", "rejected", false],
      [12, "ranked", "selected", false],
    ]);
    expect(status.lastRun.videos).toHaveLength(2);
    expect(status.lastRun.runnersUp).toHaveLength(8);

    const credit = await sourceCredit(dayEngine, result!.finishedArtifactId!);
    expect(credit?.handle).toBe("rank12_cctv");

    const notebook = dayEngine.notebooks.read(cutRun.notebookId!);
    if (!notebook.ok) throw new Error(notebook.error.message);
    const summaryText = notebook.value.cells.find((cell) => cell.inputs?.workflowRole === "trending-summary")?.prompt ?? "";
    expect(summaryText).toContain("32 fit the brief");
    expect(summaryText).toContain("picked #12 rank12_cctv");
    const tableRows = summaryText.split("\n").filter((line) => /^\| \d/.test(line));
    expect(tableRows).toHaveLength(2);
  }, testBudget(120_000));

  it("(20) stops at the 12-paid-check limit across a 32-fit pool when none is suitable and keeps the present skip reason", async () => {
    const landscapePath = join(fixturesDir, "r20-16x9.mp4");
    await runFfmpeg([
      "-y",
      "-f", "lavfi", "-i", "color=c=navy:s=320x180:r=12:d=6",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      ...AUDIO_OPTS,
      landscapePath,
    ]);
    const landscapeBytes = await readFile(landscapePath);

    const all32 = Array.from({ length: 32 }, (_, index) => makeRankedVideo(
      `880000000000000${String(index + 1).padStart(2, "0")}`,
      index + 1,
      `clip_${index + 1}`,
    ));
    const { control, date } = await seedDayBookRun({
      date: "2026-12-12",
      delivered: all32.slice(0, 2).map((video) => ({ video, bytes: media15 })),
      runnersUp: all32.slice(2, 10),
      remakePool: all32.slice(10),
    });

    for (let check = 1; check <= 12; check += 1) {
      stub.openaiQueue.push({
        decision: rejectedDecision(`Paid check ${check} rejected: animal subject`, { isAnimalSubject: true, hasSingleAdultPerson: false }),
      });
    }
    stub.openaiQueue.push({ decision: usableDecision() });

    const localRejectRanks = new Set([6, 8, 10, 12]);
    const geoBlockedRanks = new Set([9, 11]);
    const downloadedRanks: number[] = [];
    const downloadRunnerUp: RunnerUpDownloader = async ({ day: targetDay, video, artifactId }) => {
      downloadedRanks.push(video.rank);
      if (geoBlockedRanks.has(video.rank)) {
        throw new Error(`geo-blocked: ${video.videoId}: TikTok shows this post only in its home region (status code 10231, cross_border_violation)`);
      }
      const bytes = localRejectRanks.has(video.rank) ? landscapeBytes : media15;
      const wrote = await targetDay.files.write(artifactId, "original.mp4", bytes);
      if (!wrote.ok) throw new Error(wrote.error.message);
    };

    const result = await remakeTrending(control.engine, books, date, {
      downloadRunnerUp,
      pollIntervalMs: 10,
    });

    expect(result).toMatchObject({
      stage: "skipped",
      reason: "No suitable clip found among checked candidates",
      remakeSpendUsd: { generation: 0 },
    });
    expect(result?.takes).toBeUndefined();
    expect(stub.openaiRequests).toHaveLength(12);
    expect(stub.elevenlabsRequests).toHaveLength(12);
    expect(stub.falSubmissions).toHaveLength(0);
    expect(downloadedRanks).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);

    const status = JSON.parse((await makeTool().handler({ op: "status", date })).content[0].text).schedules[0];
    const candidates = status.remake.lastRun.candidates as Array<{ rank: number; source: string; outcome: string; localCheck?: boolean }>;
    expect(candidates).toHaveLength(18);
    expect(candidates.filter((c) => c.source === "delivered")).toHaveLength(2);
    expect(candidates.filter((c) => c.source === "runner-up")).toHaveLength(8);
    expect(candidates.filter((c) => c.source === "ranked")).toHaveLength(8);
    expect(candidates.filter((c) => c.outcome === "download-failed").map((c) => c.rank)).toEqual([9, 11]);
    expect(candidates.filter((c) => c.localCheck === true).map((c) => c.rank)).toEqual([6, 8, 10, 12]);
    expect(candidates.filter((c) => !c.localCheck && c.outcome === "rejected")).toHaveLength(12);
  }, testBudget(120_000));

  it("(21) default single-take path runs Nano Banana 3 keyframe swap then Gemini Omni Flash 1.2 video edit and finishes graphics and TikTok draft Post with no comparison", async () => {
    delete process.env.FAL_API_KEY;
    const clip = makeRankedVideo("7712855322238429101", 1, "songkranhero", {
      caption: "สาดน้ำสงกรานต์ #สงกรานต์2569",
      durationSeconds: 21,
      authentic: {
        score: 0.91,
        organic: 0.72,
        verdict: { kind: "candid", fit: 9, cover: true, why: "A man splashes water during Songkran in Bangkok." },
      },
    });
    const { control, day, run, schedule, date } = await seedDayBookRun({
      delivered: [{ video: clip, bytes: media21 }],
      nightlyBudgetUsd: 9,
      ownHandle: "jtbkk",
      models: null,
    });
    stub.openaiQueue.push({
      decision: usableDecision({
        windowStartSeconds: 2,
        windowEndSeconds: 17,
        sourceTextPosition: "top",
        headlineTh: "สงกรานต์เดือดมาก",
      }),
    });

    await setEngineRoot(root, day.engine);
    await pauseBookQueueForTests(day.bookId);
    const previousNodeEnv = process.env.NODE_ENV;
    let result: Awaited<ReturnType<typeof remakeTrending>>;
    try {
      process.env.NODE_ENV = "production";
      result = await remakeTrending(control.engine, books, date, {
        pollIntervalMs: 10,
        pollTimeoutMs: testBudget(10_000),
      });
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
    }

    expect(result?.stage).toBe("completed");
    expect(result?.selectedTakeModel).toBe(GEMINI_OMNI_12_MODEL);
    expect(result?.takes).toHaveLength(1);
    expect(result?.takes?.[0]).toMatchObject({
      model: GEMINI_OMNI_12_MODEL,
      stage: "completed",
      attempted: true,
      audio: {
        source: "source-window",
        sourceArtifactId: result!.workingArtifactId,
        hasAudio: true,
        fit: "exact",
      },
    });
    expect(result?.sourceFrameArtifactId).toBeTruthy();
    expect(result?.sourceFrameCellId).toBeTruthy();
    expect(result?.keyframe).toMatchObject({
      model: NANO_BANANA_3_MODEL,
      stage: "completed",
      attempted: true,
      sourceFrameArtifactId: result!.sourceFrameArtifactId,
      sourceFrameCellId: result!.sourceFrameCellId,
    });
    expect(result?.keyframe?.artifactId).toBeTruthy();
    expect(result?.keyframe?.cellId).toBeTruthy();
    expect(result?.finishedArtifactId).toBeTruthy();
    expect(result?.postCellId).toBeTruthy();

    expect(stub.openaiRequests).toHaveLength(1);
    expect(stub.falSubmissions).toHaveLength(0);
    expect(stub.kieSubmissions).toHaveLength(2);

    const keyframeSub = stub.kieSubmissions[0]!;
    expect(keyframeSub.model).toBe(NANO_BANANA_3_API_ID);
    expect(keyframeSub.input).toMatchObject({
      aspect_ratio: "9:16",
      resolution: "2K",
    });
    expect(Array.isArray(keyframeSub.input.image_input)).toBe(true);
    expect(keyframeSub.input.image_input).toHaveLength(2);
    expect(String(keyframeSub.input.prompt)).toContain("reference image 1");
    expect(String(keyframeSub.input.prompt)).toContain("reference image 2");
    expect(String(keyframeSub.input.prompt)).toContain("the man feeding the kittens");
    expect(String(keyframeSub.input.prompt)).toContain("the man in the green shirt");

    const videoSub = stub.kieSubmissions[1]!;
    expect(videoSub.model).toBe("google/gemini-omni-flash-1-2");
    expect(videoSub.input).toMatchObject({
      aspect_ratio: "auto",
      resolution: "1080p",
    });
    expect(videoSub.input).not.toHaveProperty("duration");
    expect(Array.isArray(videoSub.input.video_list)).toBe(true);
    expect(videoSub.input.video_list).toHaveLength(1);
    expect(Array.isArray(videoSub.input.image_urls)).toBe(true);
    expect(videoSub.input.image_urls).toHaveLength(2);
    expect(String(videoSub.input.prompt)).toContain("<VIDEO_REF_0>");
    expect(String(videoSub.input.prompt)).toContain("<IMAGE_REF_0>");
    expect(String(videoSub.input.prompt)).toContain("<IMAGE_REF_1>");

    const savedKeyframeReceipt = keyframeReceipt(control.engine, schedule.scheduleId, date);
    expect(savedKeyframeReceipt).toMatchObject({
      kind: "keyframe",
      artifactId: result!.keyframe!.artifactId,
      estimateUsd: 0.03,
    });
    expect(savedKeyframeReceipt?.requestId).toBeTruthy();
    expect(generationReceipts(control.engine, schedule.scheduleId, date)).toHaveLength(1);
    expect(result?.remakeSpendUsd?.keyframe).toBeCloseTo(0.03, 6);
    expect(result?.remakeSpendUsd?.generation).toBeCloseTo(0.75, 6);
    expect(result?.remakeSpendUsd?.understanding).toBeGreaterThan(0);

    const credit = await sourceCredit(day.engine, result!.generationArtifactId!);
    expect(credit).toMatchObject({ platform: "TikTok", handle: "songkranhero" });
    const draft = readGraphicsDraft(day.engine, result!.generationArtifactId!);
    expect(draft?.document.layers.some((layer) => layer.kind === "text" && layer.items[0]?.text === "jtbkk + songkranhero")).toBe(true);
    expect(draft?.document.layers.some((layer) => layer.kind === "text" && layer.items[0]?.text === "สงกรานต์เดือดมาก")).toBe(true);
    const posts = listPosts(day.engine);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.runtime.status).toBe("draft");

    const queuedJobs = day.engine.jobs.queue.list();
    const tagJobs = queuedJobs.filter((job) => job.type === "tag_asset");
    expect(tagJobs.every((job) => job.payload.cacheOnly === true && job.payload.assetId === result!.workingArtifactId)).toBe(true);
    expect(tagJobs.filter((job) =>
      job.payload.assetId === result!.sourceFrameArtifactId
      || job.payload.assetId === result!.keyframe?.artifactId
      || job.payload.assetId === result!.generationArtifactId
      || job.payload.assetId === result!.finishedArtifactId)).toHaveLength(0);
    expect(queuedJobs.filter((job) => job.type === "analyze_video")).toHaveLength(0);
    expect(queuedJobs.filter((job) => job.type.startsWith("transcribe"))).toHaveLength(0);

    const notebook = day.engine.notebooks.read(run.notebookId!);
    if (!notebook.ok) throw new Error(notebook.error.message);
    const summaryCell = notebook.value.cells.find((cell) => cell.inputs?.workflowRole === "trending-summary");
    expect(summaryCell?.prompt).toContain("Remake keyframe: Nano Banana 3 (completed).");
    expect(summaryCell?.prompt).toContain("Remake takes: Gemini Omni 1.2 Flash (completed).");

    const status = JSON.parse((await makeTool().handler({ op: "status", date })).content[0].text).schedules[0];
    expect(status.remake.models).toEqual([GEMINI_OMNI_12_MODEL]);
    expect(status.remake.lastRun.keyframe).toMatchObject({
      model: NANO_BANANA_3_MODEL,
      stage: "completed",
    });
    expect(status.remake.lastRun.remakeSpendUsd.keyframe).toBeCloseTo(0.03, 6);
    expect(status.remake.lastRun.remakeSpendUsd.generation).toBeCloseTo(0.75, 6);

    const replayed = await remakeTrending(control.engine, books, date, { pollIntervalMs: 10 });
    expect(replayed?.stage).toBe("completed");
    expect(stub.kieSubmissions).toHaveLength(2);
    expect(stub.openaiRequests).toHaveLength(1);
  }, testBudget(90_000));

  it("(22) enforces KIE_API_KEY and combined NB3 + Gemini Omni Flash 1.2 budget headroom before understanding", async () => {
    delete process.env.FAL_API_KEY;
    const clip = makeRankedVideo("7712855322238429102", 1, "nb3headroom");
    const { control, date } = await seedDayBookRun({
      delivered: [{ video: clip, bytes: media15 }],
      nightlyBudgetUsd: 9,
      models: null,
    });
    delete process.env.KIE_API_KEY;
    const missingKey = await remakeTrending(control.engine, books, date, { pollIntervalMs: 10 });
    expect(missingKey).toMatchObject({ stage: "stopped", reason: "KIE_API_KEY is not set" });
    expect(stub.openaiRequests).toHaveLength(0);
    expect(stub.kieSubmissions).toHaveLength(0);

    process.env.KIE_API_KEY = "offline-kie-remake-key";
    const { control: lowControl, date: lowDate } = await seedDayBookRun({
      date: "2026-12-04",
      delivered: [{ video: clip, bytes: media15 }],
      nightlyBudgetUsd: 0.5,
      models: null,
    });
    const tooLow = await remakeTrending(lowControl.engine, books, lowDate, { pollIntervalMs: 10 });
    expect(tooLow?.stage).toBe("stopped");
    expect(tooLow?.reason).toContain("exceeds remaining nightly budget");
    expect(stub.openaiRequests).toHaveLength(0);
    expect(stub.kieSubmissions).toHaveLength(0);
  }, testBudget(60_000));

  it("(23) waits on a slow Nano Banana 3 keyframe, holds retention, collects while paused without submitting video, and resumes into Gemini Omni Flash 1.2 once unpaused", async () => {
    delete process.env.FAL_API_KEY;
    const clip = makeRankedVideo("7712855322238429103", 1, "slownb3");
    const { control, day, date } = await seedDayBookRun({
      delivered: [{ video: clip, bytes: media15 }],
      nightlyBudgetUsd: 9,
      ownHandle: "jtbkk",
      models: null,
    });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.kieBehavior[NANO_BANANA_3_API_ID] = { pollStates: [{ state: "waiting" }] };
    const t0 = new Date("2026-12-03T02:00:00.000Z");

    const waiting = await remakeTrending(control.engine, books, date, {
      now: () => t0,
      pollIntervalMs: 10,
      pollTimeoutMs: 5,
    });
    expect(waiting?.stage).toBe("waiting");
    expect(waiting?.keyframe?.stage).toBe("waiting");
    expect(stub.kieSubmissions).toHaveLength(1);
    expect(stub.kieSubmissions[0]?.model).toBe(NANO_BANANA_3_API_ID);

    const retained = await retainTrending(control.engine, books, "2027-02-01");
    expect(retained?.deleted).toEqual([]);

    control.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, true);
    stub.kieBehavior[NANO_BANANA_3_API_ID] = { pollStates: [{ state: "success" }] };
    const t1 = new Date(Date.parse(waiting!.nextPollAt!) + 1_000);
    const collectedWhilePaused = await remakeTrending(control.engine, books, date, {
      now: () => t1,
      pollIntervalMs: 10,
      pollTimeoutMs: testBudget(10_000),
    });
    expect(collectedWhilePaused?.stage).toBe("pending");
    expect(collectedWhilePaused?.keyframe?.stage).toBe("completed");
    expect(collectedWhilePaused?.reason).toContain("Video generation waits until automation is enabled and unpaused");
    expect(stub.kieSubmissions).toHaveLength(1);

    control.engine.settings.set(BOOK_AUTOMATION_PAUSED_KEY, false);
    const completed = await remakeTrending(control.engine, books, date, {
      now: () => new Date(t1.getTime() + 5_000),
      pollIntervalMs: 10,
      pollTimeoutMs: testBudget(10_000),
    });
    expect(completed?.stage).toBe("completed");
    expect(completed?.keyframe?.stage).toBe("completed");
    expect(completed?.selectedTakeModel).toBe(GEMINI_OMNI_12_MODEL);
    expect(completed?.finishedArtifactId).toBeTruthy();
    expect(completed?.postCellId).toBeTruthy();
    expect(listPosts(day.engine)).toHaveLength(1);
    expect(stub.kieSubmissions).toHaveLength(2);
    expect(stub.kieSubmissions.map((item) => item.model)).toEqual([
      NANO_BANANA_3_API_ID,
      "google/gemini-omni-flash-1-2",
    ]);
  }, testBudget(90_000));

  it("(24) stops cleanly with zero retries and zero video submit when Nano Banana 3 returns 422, fails during polling, or loses submit acknowledgement", async () => {
    delete process.env.FAL_API_KEY;
    const clip = makeRankedVideo("7712855322238429104", 1, "nb3fail");
    const pollFailClip = makeRankedVideo("7712855322238429105", 1, "nb3pollfail");
    const lostAckClip = makeRankedVideo("7712855322238429106", 1, "nb3lostack");

    const refusedRun = await seedDayBookRun({
      date: "2026-12-03",
      delivered: [{ video: clip, bytes: media15 }],
      nightlyBudgetUsd: 9,
      models: null,
    });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.kieBehavior[NANO_BANANA_3_API_ID] = { submitStatus: 422, submitBody: { code: 422, msg: "Unsupported image reference" } };
    const refused = await remakeTrending(refusedRun.control.engine, books, refusedRun.date, {
      now: () => new Date("2026-12-03T02:00:00.000Z"),
      pollIntervalMs: 10,
    });
    expect(refused?.stage).toBe("stopped");
    expect(refused?.keyframe).toMatchObject({ stage: "stopped", attempted: true });
    expect(stub.kieSubmissions).toHaveLength(1);
    const replayedRefused = await remakeTrending(refusedRun.control.engine, books, refusedRun.date, {
      now: () => new Date("2026-12-03T02:05:00.000Z"),
      pollIntervalMs: 10,
    });
    expect(replayedRefused?.stage).toBe("stopped");
    expect(stub.kieSubmissions).toHaveLength(1);

    stub.reset();
    const pollFailRun = await seedDayBookRun({
      date: "2026-12-04",
      delivered: [{ video: pollFailClip, bytes: media15 }],
      nightlyBudgetUsd: 9,
      models: null,
    });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.kieBehavior[NANO_BANANA_3_API_ID] = { pollStates: [{ state: "fail", failMsg: "Content blocked" }] };
    const pollFailed = await remakeTrending(pollFailRun.control.engine, books, pollFailRun.date, {
      now: () => new Date("2026-12-04T02:00:00.000Z"),
      pollIntervalMs: 10,
    });
    expect(pollFailed?.stage).toBe("failed");
    expect(pollFailed?.keyframe).toMatchObject({ stage: "failed", attempted: true });
    expect(stub.kieSubmissions).toHaveLength(1);
    const replayedPollFailed = await remakeTrending(pollFailRun.control.engine, books, pollFailRun.date, {
      now: () => new Date("2026-12-04T02:05:00.000Z"),
      pollIntervalMs: 10,
    });
    expect(replayedPollFailed?.stage).toBe("failed");
    expect(stub.kieSubmissions).toHaveLength(1);

    stub.reset();
    const lostAckRun = await seedDayBookRun({
      date: "2026-12-05",
      delivered: [{ video: lostAckClip, bytes: media15 }],
      nightlyBudgetUsd: 9,
      models: null,
    });
    stub.openaiQueue.push({ decision: usableDecision() });
    stub.kieBehavior[NANO_BANANA_3_API_ID] = { loseAcknowledgement: true };
    const lostAck = await remakeTrending(lostAckRun.control.engine, books, lostAckRun.date, {
      now: () => new Date("2026-12-05T02:00:00.000Z"),
      pollIntervalMs: 10,
    });
    expect(lostAck?.stage).toBe("failed");
    expect(lostAck?.keyframe).toMatchObject({ stage: "failed", attempted: true });
    expect(lostAck?.reason).toContain("not retried");
    expect(stub.kieSubmissions).toHaveLength(1);
    const replayedLostAck = await remakeTrending(lostAckRun.control.engine, books, lostAckRun.date, {
      now: () => new Date("2026-12-05T02:05:00.000Z"),
      pollIntervalMs: 10,
    });
    expect(replayedLostAck?.stage).toBe("failed");
    expect(stub.kieSubmissions).toHaveLength(1);
  }, testBudget(90_000));
});
