import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/client";
import type { Engine } from "videobook-engine";
import { applyGenerationRoutingDefaults } from "../chat-generation-routing.js";
import { createEngineForTest } from "../engine.js";
import { runFfmpeg } from "../ffmpeg.js";
import { listNotebookActions } from "../notebook-action-catalog.js";
import { notebookProviderFailureMessage } from "../notebook-provider-failure.js";
import { waitForJob } from "../queue.js";
import { testBudget } from "../test-budget.js";
import { createTestClient } from "../test-client.js";
import { estimateGeneration } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { configureProviderEndpoints } from "./endpoints.js";
import { flow2apiTargetModel } from "./flow2api.js";
import {
  FLOW2API_DEFAULT_IMAGE_EDIT_MODEL,
  FLOW2API_DEFAULT_IMAGE_MODEL,
  FLOW2API_DEFAULT_VIDEO_MODEL,
} from "./flow2api-config.js";
import { resolveGenerationSource } from "./generation-source.js";
import { modelListing } from "./listing.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";

const IMAGE = "https://example.com/image.png";
const IMAGE_2 = "https://example.com/image2.png";
const VIDEO = "https://example.com/clip.mp4";
const ENV_KEYS = ["FLOW2API_API_KEY", "FLOW2API_BASE_URL"] as const;

interface RecordedRequest {
  method: string;
  path: string;
  apiKey: string | undefined;
  body: Record<string, unknown> | null;
}

function build(id: string, call: WireRequestInput): Record<string, unknown> {
  const built = buildWireRequest(resolveModel(id), call);
  if (!built.ok) throw new Error(built.error);
  return built.request;
}

function refusal(id: string, call: WireRequestInput): string {
  const built = buildWireRequest(resolveModel(id), call);
  return built.ok ? "" : built.error;
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks);
}

describe("Flow2API catalog and wire contracts", () => {
  it("builds Gemini generateContent requests for images, Omni 1.2 Flash, and Veo 3.1", async () => {
    const nb3 = build("flow2api:nano-banana-3", { prompt: "a red fox" });
    expect(nb3).toEqual({
      contents: [{ role: "user", parts: [{ text: "a red fox" }] }],
      generationConfig: {
        responseModalities: ["IMAGE"],
        imageConfig: { aspectRatio: "9:16", imageSize: "2K" },
      },
    });
    const nb3Estimate = await estimateGeneration(resolveModel("flow2api:nano-banana-3"), { prompt: "a red fox" });
    expect(nb3Estimate.ok).toBe(true);
    if (nb3Estimate.ok) {
      expect(nb3Estimate.estimate.usd).toBe(0);
      expect(nb3Estimate.estimate.source).toBe("free");
    }

    const omni = build("flow2api:omni-1.2-flash", {
      prompt: "cat on windowsill",
      refUrls: { image: [IMAGE] },
      options: { aspect_ratio: "16:9", duration: 12 },
      mode: "r2v",
    });
    expect(omni).toEqual({
      contents: [{
        role: "user",
        parts: [
          { inlineData: { mimeType: "image/png", data: IMAGE } },
          { text: "cat on windowsill" },
        ],
      }],
      generationConfig: {
        aspectRatio: "16:9",
        videoConfig: { durationSeconds: 12 },
      },
    });

    const veoFrames = build("flow2api:veo-3.1-quality", {
      prompt: "smooth transition",
      refUrls: { first_frame: [IMAGE], last_frame: [IMAGE_2] },
      options: { aspect_ratio: "9:16", duration: 6, resolution: "1080p" },
      mode: "i2v",
    });
    expect(veoFrames).toEqual({
      contents: [{
        role: "user",
        parts: [
          { inlineData: { mimeType: "image/png", data: IMAGE } },
          { inlineData: { mimeType: "image/png", data: IMAGE_2 } },
          { text: "smooth transition" },
        ],
      }],
      generationConfig: {
        aspectRatio: "9:16",
        imageSize: "1080p",
        videoConfig: { durationSeconds: 6 },
      },
    });

    expect(refusal("flow2api:veo-3.1-fast", {
      prompt: "end frame only",
      refUrls: { last_frame: [IMAGE] },
      mode: "i2v",
    })).toContain("first_frame");

    const r2vPayload = build("flow2api:veo-3.1-fast", {
      prompt: "fox in snow",
      refUrls: { image: [IMAGE] },
      options: { aspect_ratio: "9:16" },
      mode: "r2v",
    });
    expect(flow2apiTargetModel("veo-3.1-fast", r2vPayload, "r2v")).toBe("veo-3.1-fast-r2v-8s-portrait");
    expect(flow2apiTargetModel("veo-3.1-fast", r2vPayload, "i2v")).toBe("veo-3.1-fast");
  });

  it("builds Omni 1.2 Flash video edits from one source clip plus reference images", () => {
    const edit = build("flow2api:omni-1.2-flash", {
      prompt: "replace the rider with the man in green",
      refUrls: { video: [VIDEO], image: [IMAGE] },
      options: { aspect_ratio: "9:16", duration: 12 },
      mode: "v2v",
    });
    expect(edit).toEqual({
      contents: [{
        role: "user",
        parts: [
          { inlineData: { mimeType: "video/mp4", data: VIDEO } },
          { inlineData: { mimeType: "image/png", data: IMAGE } },
          { text: "replace the rider with the man in green" },
        ],
      }],
      generationConfig: { aspectRatio: "9:16" },
    });
    expect(flow2apiTargetModel("omni-1.2-flash", edit, "v2v")).toBe("omni-1.2-flash");

    const omni = resolveModel("flow2api:omni-1.2-flash");
    expect(omni.entry.operations).toContain("edit_video");
    expect(omni.modes.map((mode) => mode.id)).toEqual(["t2v", "r2v", "v2v"]);

    expect(refusal("flow2api:omni-1.2-flash", {
      prompt: "edit without a clip",
      refUrls: { image: [IMAGE] },
      mode: "v2v",
    })).not.toBe("");
    expect(refusal("flow2api:omni-1.2-flash", {
      prompt: "two clips",
      refUrls: { video: [VIDEO, VIDEO] },
      mode: "v2v",
    })).not.toBe("");
    expect(refusal("flow2api:omni-1.2-flash", {
      prompt: "references take no video",
      refUrls: { video: [VIDEO], image: [IMAGE] },
      mode: "r2v",
    })).not.toBe("");
  });
});

describe("Flow2API end-to-end generation and dynamic defaults", () => {
  let server: Server;
  let baseURL: string;
  let png: Buffer;
  let mp4: Buffer;
  let recorded: RecordedRequest[];
  let nextFailure: { status: number; message: string } | null;
  let nextDelayMs: number;
  let restoreEndpoints: () => void;
  let savedEnv: Record<string, string | undefined>;
  let root: string;
  let client: Client;
  let engine: Engine;
  let bookId: string;

  beforeAll(async () => {
    png = await sharp({
      create: { width: 16, height: 16, channels: 3, background: { r: 40, g: 120, b: 220 } },
    }).png().toBuffer();

    const fixtureDir = await mkdtemp(join(tmpdir(), "videobook-flow2api-fixture-"));
    const mp4Path = join(fixtureDir, "clip.mp4");
    await runFfmpeg([
      "-y", "-f", "lavfi", "-i", "color=c=blue:s=64x64:d=1",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", mp4Path,
    ]);
    mp4 = await readFile(mp4Path);
    await rm(fixtureDir, { recursive: true, force: true });

    recorded = [];
    nextFailure = null;
    nextDelayMs = 0;
    server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/tmp/generated.mp4") {
        res.writeHead(200, { "Content-Type": "video/mp4" });
        res.end(mp4);
        return;
      }
      const raw = await readBody(req);
      let body: Record<string, unknown> | null = null;
      if (raw.length > 0) {
        try { body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>; } catch { body = null; }
      }
      recorded.push({
        method: req.method ?? "GET",
        path: url.pathname,
        apiKey: typeof req.headers["x-goog-api-key"] === "string" ? req.headers["x-goog-api-key"] : undefined,
        body,
      });

      if (nextDelayMs > 0) {
        const delayMs = nextDelayMs;
        nextDelayMs = 0;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (req.socket.destroyed) return;
      }

      if (nextFailure) {
        const failure = nextFailure;
        nextFailure = null;
        res.writeHead(failure.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { code: failure.status, message: failure.message, status: "FAILED" } }));
        return;
      }

      if (req.method === "POST" && /^\/v1beta\/models\/([^/:]+):generateContent$/u.test(url.pathname)) {
        const model = /^\/v1beta\/models\/([^/:]+):generateContent$/u.exec(url.pathname)![1]!;
        const isVideo = model.startsWith("omni-") || model.startsWith("veo-");
        res.writeHead(200, { "Content-Type": "application/json" });
        if (isVideo) {
          res.end(JSON.stringify({
            candidates: [{
              content: {
                role: "model",
                parts: [{ fileData: { mimeType: "video/mp4", fileUri: "/tmp/generated.mp4" } }],
              },
              finishReason: "STOP",
              index: 0,
            }],
            modelVersion: model,
          }));
          return;
        }
        res.end(JSON.stringify({
          candidates: [{
            content: {
              role: "model",
              parts: [{ inlineData: { mimeType: "image/png", data: png.toString("base64") } }],
            },
            finishReason: "STOP",
            index: 0,
          }],
          modelVersion: model,
        }));
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: 404, message: `unhandled ${req.method} ${url.pathname}` } }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, testBudget(30_000));

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  beforeEach(async () => {
    recorded = [];
    nextFailure = null;
    nextDelayMs = 0;
    savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
    process.env.FLOW2API_API_KEY = "sk-flow-stub-secret-key";
    process.env.FLOW2API_BASE_URL = baseURL;
    restoreEndpoints = configureProviderEndpoints({ flow2apiBaseURL: baseURL });

    root = await mkdtemp(join(tmpdir(), "videobook-flow2api-e2e-"));
    client = await createTestClient(root);
    engine = createEngineForTest(root);
    await engine.ready;
    bookId = engine.book.get().bookId;
  });

  afterEach(async () => {
    restoreEndpoints();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await client.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  async function seedBookImage(): Promise<string> {
    const created = await engine.artifacts.create({ kind: "image", label: "Seed" });
    if (!created.ok) throw new Error(created.error.message);
    const written = await engine.files.write(created.value.artifactId, "original.png", png);
    if (!written.ok) throw new Error(written.error.message);
    return created.value.artifactId;
  }

  async function seedBookVideo(): Promise<string> {
    const created = await engine.artifacts.create({ kind: "video", label: "Source clip" });
    if (!created.ok) throw new Error(created.error.message);
    const written = await engine.files.write(created.value.artifactId, "original.mp4", mp4);
    if (!written.ok) throw new Error(written.error.message);
    return created.value.artifactId;
  }

  function parseTool(result: { content?: unknown; isError?: unknown }): Record<string, unknown> {
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    const text = (result.content as Array<{ type: string; text: string }>)[0]!.text;
    return JSON.parse(text) as Record<string, unknown>;
  }

  it("switches default image, video, and image-edit models to Flow2API only when both key and base URL are set", async () => {
    const actionsWhenOn = listNotebookActions();
    expect(actionsWhenOn.find((action) => action.model === FLOW2API_DEFAULT_IMAGE_MODEL)).toMatchObject({
      isDefault: true,
      available: true,
    });
    expect(actionsWhenOn.find((action) => action.model === FLOW2API_DEFAULT_VIDEO_MODEL)).toMatchObject({
      isDefault: true,
      available: true,
    });
    expect(actionsWhenOn.find((action) => action.model === "kie:nano-banana-3")?.isDefault).toBeUndefined();

    expect(await applyGenerationRoutingDefaults("generate_image", { prompt: "a fox" })).toMatchObject({
      model: FLOW2API_DEFAULT_IMAGE_MODEL,
    });
    expect(await applyGenerationRoutingDefaults("generate_video", { prompt: "a river" })).toMatchObject({
      model: FLOW2API_DEFAULT_VIDEO_MODEL,
    });

    const editCatalogOn = parseTool(await client.callTool({
      name: "list_image_edit_models",
      arguments: { book_id: bookId },
    }));
    expect(editCatalogOn.default_model).toBe(FLOW2API_DEFAULT_IMAGE_EDIT_MODEL);
    expect((editCatalogOn.models as Array<{ id: string; available: boolean }>).find((m) => m.id === "flow2api:nano-banana-3")?.available).toBe(true);

    restoreEndpoints();
    restoreEndpoints = configureProviderEndpoints({});
    delete process.env.FLOW2API_BASE_URL;

    expect(modelListing(resolveModel("flow2api:nano-banana-3")).available).toBe(false);
    const actionsWhenOff = listNotebookActions();
    expect(actionsWhenOff.find((action) => action.model === "kie:nano-banana-3")?.isDefault).toBe(true);
    expect(actionsWhenOff.find((action) => action.model === FLOW2API_DEFAULT_IMAGE_MODEL)?.isDefault).toBeUndefined();
    expect(await applyGenerationRoutingDefaults("generate_image", { prompt: "a fox" })).toMatchObject({
      model: "kie:nano-banana-3",
    });
    const editCatalogOff = parseTool(await client.callTool({
      name: "list_image_edit_models",
      arguments: { book_id: bookId },
    }));
    expect(editCatalogOff.default_model).toBe("nano-banana-3");
  });

  it("refuses external URLs and missing env configuration before creating assets", async () => {
    const resolved = await resolveGenerationSource(engine, resolveModel("flow2api:nano-banana-3"), { image: [IMAGE] });
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) expect(resolved.error).toContain("takes media from this book, not a URL");

    restoreEndpoints();
    restoreEndpoints = configureProviderEndpoints({});
    delete process.env.FLOW2API_BASE_URL;
    const refused = await client.callTool({
      name: "generate_image",
      arguments: { book_id: bookId, model: "flow2api:nano-banana-3", prompt: "a red fox" },
    });
    expect(refused.isError).toBe(true);
    expect((refused.content as Array<{ text: string }>)[0]!.text).toContain("FLOW2API_BASE_URL");
    expect(recorded).toEqual([]);
  });

  it("generates and edits images via Flow2API with inline book media and records free usage", async () => {
    const gen = parseTool(await client.callTool({
      name: "generate_image",
      arguments: { book_id: bookId, model: "flow2api:nano-banana-3", prompt: "a red barn" },
    }));
    await waitForJob(String(gen.job_id), testBudget(30_000));
    expect((await engine.files.read(String(gen.asset_id), "original.png")).ok).toBe(true);

    const seedId = await seedBookImage();
    const edit = parseTool(await client.callTool({
      name: "generate_image",
      arguments: { book_id: bookId, model: "flow2api:nano-banana-3", prompt: "add snow", refs: { image: [seedId] } },
    }));
    await waitForJob(String(edit.job_id), testBudget(30_000));
    expect((await engine.files.read(String(edit.asset_id), "original.png")).ok).toBe(true);

    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({
      method: "POST",
      path: "/v1beta/models/nano-banana-3:generateContent",
      apiKey: "sk-flow-stub-secret-key",
    });
    const editParts = ((recorded[1]?.body?.contents as Array<{ parts: Array<Record<string, unknown>> }>)[0]!).parts;
    expect(editParts[0]).toEqual({ inlineData: { mimeType: "image/png", data: png.toString("base64") } });

    const usageRows = engine.usage.recent(10).filter((entry) => entry.provider === "flow2api");
    expect(usageRows.length).toBeGreaterThanOrEqual(2);
    expect(usageRows[0]).toMatchObject({ provider: "flow2api", status: "completed", basis: "free", costUsd: 0 });
  }, testBudget(30_000));

  it("generates Omni 1.2 Flash and Veo 3.1 R2V videos and downloads relative fileUri outputs", async () => {
    const seedId = await seedBookImage();
    const omni = parseTool(await client.callTool({
      name: "generate_video",
      arguments: {
        book_id: bookId,
        model: "flow2api:omni-1.2-flash",
        prompt: "waves crashing",
        options: { aspect_ratio: "9:16", duration: 10 },
      },
    }));
    await waitForJob(String(omni.job_id), testBudget(30_000));
    expect((await engine.files.read(String(omni.asset_id), "original.mp4")).ok).toBe(true);

    const veo = parseTool(await client.callTool({
      name: "generate_video",
      arguments: {
        book_id: bookId,
        model: "flow2api:veo-3.1-fast",
        prompt: "fox walks across snow",
        refs: { image: [seedId] },
        mode: "r2v",
        options: { aspect_ratio: "9:16" },
      },
    }));
    await waitForJob(String(veo.job_id), testBudget(30_000));
    expect((await engine.files.read(String(veo.asset_id), "original.mp4")).ok).toBe(true);

    expect(recorded.map((req) => req.path)).toEqual([
      "/v1beta/models/omni-1.2-flash:generateContent",
      "/v1beta/models/veo-3.1-fast-r2v-8s-portrait:generateContent",
    ]);
  }, testBudget(30_000));

  it("edits a book video with Omni 1.2 Flash, sending the clip and reference image inline", async () => {
    const videoId = await seedBookVideo();
    const imageId = await seedBookImage();
    const edit = parseTool(await client.callTool({
      name: "generate_video",
      arguments: {
        book_id: bookId,
        model: "flow2api:omni-1.2-flash",
        prompt: "same motion, replace the subject with the reference image",
        refs: { video: [videoId], image: [imageId] },
        mode: "v2v",
        options: { aspect_ratio: "9:16" },
      },
    }));
    await waitForJob(String(edit.job_id), testBudget(30_000));
    expect((await engine.files.read(String(edit.asset_id), "original.mp4")).ok).toBe(true);

    expect(recorded.map((req) => req.path)).toEqual(["/v1beta/models/omni-1.2-flash:generateContent"]);
    const body = recorded[0]!.body as {
      contents: Array<{ parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> }>;
      generationConfig: Record<string, unknown>;
    };
    const parts = body.contents[0]!.parts;
    expect(parts[0]!.inlineData).toEqual({ mimeType: "video/mp4", data: mp4.toString("base64") });
    expect(parts[1]!.inlineData).toEqual({ mimeType: "image/png", data: png.toString("base64") });
    expect(parts[2]!.text).toContain("replace the subject");
    expect(body.generationConfig).toEqual({ aspectRatio: "9:16" });
  }, testBudget(30_000));

  it.each([
    {
      detail: "视频生成失败: 提示词或参考素材触发了内容安全过滤，请重试",
      explanation: "Google's safety filter flagged the prompt or reference material.",
      advice: "Revise the prompt",
      categories: [],
    },
    {
      detail: "视频生成失败: Flow 上游拒绝视频生成：PUBLIC_ERROR_AUDIO_FILTERED，请重试",
      explanation: "Google's audio safety filter blocked the generated soundtrack.",
      advice: "without music or speech",
      categories: ["PUBLIC_ERROR_AUDIO_FILTERED"],
    },
    {
      detail: "PUBLIC_ERROR_PROMINENT_PEOPLE_FILTER_FAILED",
      explanation: "Google flagged a possible public figure",
      advice: "different reference image",
      categories: ["PUBLIC_ERROR_PROMINENT_PEOPLE_FILTER_FAILED"],
    },
    {
      detail: "视频生成失败: 提示词或参考素材触发了人物安全过滤，请重试",
      explanation: "Google flagged a possible public figure",
      advice: "different reference image",
      categories: [],
    },
    {
      detail: "视频生成失败: Flow 上游拒绝视频生成：PUBLIC_ERROR_SPEECH_EDIT，请重试",
      explanation: "Google refused to edit speech in this clip.",
      advice: "nobody is talking",
      categories: ["PUBLIC_ERROR_SPEECH_EDIT"],
    },
  ])("explains the Flow safety refusal $detail on the notebook card", async ({ detail, explanation, advice, categories }) => {
    nextFailure = { status: 502, message: `${detail} token=sk-flow-stub-secret-key` };
    const model = "flow2api:omni-1.2-flash";
    const notebook = await engine.notebooks.create("Flow refusal");
    if (!notebook.ok) throw new Error(notebook.error.message);
    const cell = engine.notebooks.createCell({ type: "generate_video", slot: { row: 0, column: 0 }, model });
    expect((await engine.notebooks.insertCell(notebook.value.id, cell)).ok).toBe(true);
    const gen = parseTool(await client.callTool({
      name: "generate_video",
      arguments: { book_id: bookId, model, prompt: "waves crashing" },
    }));
    await expect(waitForJob(String(gen.job_id), testBudget(30_000))).rejects.toThrow(explanation);
    const assetId = String(gen.asset_id);
    const card = notebookProviderFailureMessage(engine, { notebookId: notebook.value.id, cellId: cell.id, providerArtifactId: assetId });
    expect(card.startsWith(explanation)).toBe(true);
    expect(card).toContain(advice);
    expect(card).not.toMatch(/502|PUBLIC_ERROR|\p{Script=Han}|sk-flow/u);
    expect(engine.jobs.failures.read(assetId)).toMatchObject({ ok: true, value: { message: card, failCode: "content_policy_violation" } });
    expect(await engine.metadata.artifacts.read(assetId, "provider-refusal")).toMatchObject({
      ok: true, value: { providerMessage: `${detail} token=[redacted]`, categories },
    });
  }, testBudget(30_000));

  it.each([
    { status: 503, message: "No available Flow token" },
    { status: 502, message: "Flow 上游拒绝视频生成：PUBLIC_ERROR_UPSTREAM_TIMEOUT，请重试" },
  ])("preserves the Flow2API service error $message", async ({ status, message }) => {
    nextFailure = { status, message };
    const gen = parseTool(await client.callTool({
      name: "generate_image",
      arguments: { book_id: bookId, model: "flow2api:nano-banana-3", prompt: "a red fox" },
    }));
    const technical = `Flow2API nano-banana-3 failed (${status}): ${message}`;
    await expect(waitForJob(String(gen.job_id), testBudget(30_000))).rejects.toThrow(technical);
    expect(engine.jobs.failures.read(String(gen.asset_id))).toMatchObject({ ok: true, value: { message: technical } });
  }, testBudget(30_000));

  it("waits for a slow Flow2API answer until Videobook's own timeout, not a fetch default", async () => {
    const limitMs = testBudget(500);
    restoreEndpoints();
    restoreEndpoints = configureProviderEndpoints({ flow2apiBaseURL: baseURL, timeoutMs: limitMs });
    nextDelayMs = limitMs * 4;
    const gen = parseTool(await client.callTool({
      name: "generate_image",
      arguments: { book_id: bookId, model: "flow2api:nano-banana-3", prompt: "a slow fox" },
    }));
    await expect(waitForJob(String(gen.job_id), testBudget(30_000)))
      .rejects.toThrow(`Flow2API request timed out after ${limitMs}ms`);
    expect(recorded.map((req) => req.path)).toEqual(["/v1beta/models/nano-banana-3:generateContent"]);

    restoreEndpoints();
    restoreEndpoints = configureProviderEndpoints({ flow2apiBaseURL: baseURL, timeoutMs: limitMs * 8 });
    nextDelayMs = limitMs * 2;
    const slow = parseTool(await client.callTool({
      name: "generate_image",
      arguments: { book_id: bookId, model: "flow2api:nano-banana-3", prompt: "a patient fox" },
    }));
    await waitForJob(String(slow.job_id), testBudget(30_000));
    expect((await engine.files.read(String(slow.asset_id), "original.png")).ok).toBe(true);
  }, testBudget(30_000));
});
