import type { Har } from "@apicity/har";
import { flushHarCaptures } from "../har-capture.js";
import { harDirectory } from "../har-settings.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/client";
import { MuseVideo20RequestSchema, SunoMusicGenerateRequestSchema, SunoSpeechRequestSchema, Wan22A14bSpeechToVideoTurboRequestSchema } from "@apicity/kie/zod";
import type { Engine } from "videobook-engine";
import { createTestClient } from "../test-client.js";
import { createEngineForTest } from "../engine.js";
import { pauseBookQueueForTests, resumeBookQueueForTests, waitForJob, type JobHandlerContext, type LeaseToken } from "../queue.js";
import { probeVideo, runFfmpeg } from "../ffmpeg.js";
import { pollPendingProviderTasks } from "../tools/reconcile-project-work.js";
import { generationSourceCostHints, runGenerateMedia, type GenerateMediaJob } from "../jobs/generate-media.js";
import { withBookContext } from "../book-context.js";
import { falAdapter } from "./adapters/fal.js";
import { resolveModel } from "./descriptor.js";
import { buildWireRequest } from "./request.js";
import { configureProviderEndpoints } from "./endpoints.js";
import { testBudget } from "../test-budget.js";

type RecordedRequest = { method: string; path: string; body: Buffer };

const ENV_KEYS = ["KIE_API_KEY", "FAL_API_KEY", "ELEVENLABS_API_KEY", "XAI_API_KEY", "APICITY_PAYGATE_SECRET"] as const;

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function sendJson(response: ServerResponse, value: unknown): void {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

function sendBytes(response: ServerResponse, bytes: Buffer, contentType: string): void {
  response.writeHead(200, { "content-type": contentType });
  response.end(bytes);
}

function toolJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const content = result.content as Array<{ type: string; text?: string }>;
  expect(result.isError, content[0]?.text).toBeFalsy();
  return JSON.parse(content[0]!.text!) as Record<string, unknown>;
}

function toolError(result: Awaited<ReturnType<Client["callTool"]>>): string {
  expect(result.isError).toBe(true);
  return (result.content as Array<{ text: string }>)[0]!.text;
}

describe("generic media generation", () => {
  let fixtures: string;
  let png: Buffer;
  let mp4: Buffer;
  let mp3: Buffer;
  let longClip: string;
  let shortClip: string;
  let portraitClip: string;
  let server: Server;
  let baseURL: string;
  let requests: RecordedRequest[];
  let veoRecord: Record<string, unknown> = {};
  let kieRecordResultJson: string | null = null;
  let root: string;
  let engine: Engine;
  let client: Client;
  let restoreEndpoints: () => void;
  const originalEnv = new Map<string, string | undefined>();

  function route(path: string, response: ServerResponse): void {
    if (path === "/api/v1/jobs/createTask") return sendJson(response, { code: 200, msg: "success", data: { taskId: "kie-task-1" } });
    if (path === "/api/file-stream-upload") return sendJson(response, { code: 200, msg: "success", data: { downloadUrl: `${baseURL}/files/voice.mp3` } });
    if (path.startsWith("/api/v1/jobs/recordInfo")) {
      return sendJson(response, {
        code: 200,
        msg: "success",
        data: {
          taskId: "kie-task-1",
          state: "success",
          resultJson: kieRecordResultJson ?? JSON.stringify({ resultUrls: [`${baseURL}/files/out.png`] }),
        },
      });
    }
    if (path === "/api/v1/veo/generate") return sendJson(response, { code: 200, msg: "success", data: { taskId: "veo-task-1" } });
    if (path.startsWith("/api/v1/veo/record-info")) return sendJson(response, { code: 200, msg: "success", data: { taskId: "veo-task-1", ...veoRecord } });
    if (path === "/api/v1/generate" || path === "/api/v1/generate/sounds") return sendJson(response, { code: 200, msg: "success", data: { taskId: "suno-task-1" } });
    if (path.startsWith("/api/v1/generate/record-info")) {
      return sendJson(response, {
        code: 200,
        msg: "success",
        data: { taskId: "suno-task-1", status: "SUCCESS", response: { sunoData: [{ audioUrl: `${baseURL}/files/out.mp3` }] } },
      });
    }
    if (path === "/files/out.mp3") return sendBytes(response, mp3, "audio/mpeg");
    if (path === "/minimax/h3-max/relight" || path === "/pixverse/music-video/vibemv") return sendJson(response, { request_id: "fal-duration", status: "IN_QUEUE" });
    if (path === "/bytedance/seedream/v5/flash/text-to-image") return sendJson(response, { request_id: "fal-1", status: "IN_QUEUE" });
    if (path === "/bytedance/seedream/requests/fal-1/status") return sendJson(response, { status: "COMPLETED" });
    if (path === "/bytedance/seedream/requests/fal-1") return sendJson(response, { images: [{ url: `${baseURL}/files/out.png` }] });
    if (path === "/v1/sound-generation") return sendBytes(response, mp3, "audio/mpeg");
    if (path === "/files/out.png") return sendBytes(response, png, "image/png");
    response.writeHead(404).end();
  }

  beforeAll(async () => {
    fixtures = await mkdtemp(join(tmpdir(), "videobook-media-fixtures-"));
    portraitClip = join(fixtures, "portrait.mp4");
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=s=1536x2688:r=24:d=0.25", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", portraitClip]);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=c=red:s=64x64", "-frames:v", "1", join(fixtures, "red.png")]);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=c=blue:s=64x64:d=1", "-pix_fmt", "yuv420p", join(fixtures, "clip.mp4")]);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "libmp3lame", join(fixtures, "tone.mp3")]);
    longClip = join(fixtures, "long.mp4");
    shortClip = join(fixtures, "short.mp4");
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=c=green:s=64x64:d=17", "-pix_fmt", "yuv420p", longClip]);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=c=green:s=64x64:d=6", "-pix_fmt", "yuv420p", shortClip]);
    png = await readFile(join(fixtures, "red.png"));
    mp4 = await readFile(join(fixtures, "clip.mp4"));
    mp3 = await readFile(join(fixtures, "tone.mp3"));
    server = createServer((request, response) => {
      void readBody(request).then((body) => {
        requests.push({ method: request.method ?? "", path: request.url ?? "", body });
        route(request.url ?? "", response);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(fixtures, { recursive: true, force: true });
  });

  beforeEach(async () => {
    requests = [];
    kieRecordResultJson = null;
    root = await mkdtemp(join(tmpdir(), "videobook-generate-media-"));
    engine = createEngineForTest(root);
    client = await createTestClient(root);
    await pauseBookQueueForTests(engine.book.get().bookId);
    for (const key of ENV_KEYS) {
      originalEnv.set(key, process.env[key]);
      process.env[key] = `local-media-${key.toLowerCase()}`;
    }
    restoreEndpoints = configureProviderEndpoints({ kieBaseURL: baseURL, kieUploadBaseURL: baseURL, falQueueBaseURL: baseURL, elevenlabsBaseURL: baseURL, xaiBaseURL: baseURL });
  });

  afterEach(async () => {
    restoreEndpoints();
    await client.close();
    for (const key of ENV_KEYS) {
      const value = originalEnv.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  async function imageArtifact(): Promise<string> {
    const created = await engine.artifacts.create("img", "source image");
    if (!created.ok) throw new Error(created.error.message);
    expect((await engine.files.write(created.value.artifactId, "original.png", png)).ok).toBe(true);
    return created.value.artifactId;
  }

  async function ownerContext(assetId: string): Promise<JobHandlerContext> {
    const lease = await engine.jobs.artifactWork.begin(assetId, { kind: "generate", ownerKind: "job", durationMs: 60_000 });
    if (!lease) throw new Error("could not lease asset");
    let token: LeaseToken = { kind: "owner", ownerId: lease.ownerId };
    return {
      jobId: 1,
      signal: new AbortController().signal,
      setLease: (next) => { token = next; },
      getOwnerId: () => {
        if (token.kind !== "owner") throw new Error("lease handed off");
        return token.ownerId;
      },
      markAssetFailureHandled: () => {},
    };
  }

  async function probedVideoArtifact(file: string): Promise<string> {
    const created = await engine.artifacts.create("vid", "reference clip");
    if (!created.ok) throw new Error(created.error.message);
    expect((await engine.files.write(created.value.artifactId, "original.mp4", await readFile(file))).ok).toBe(true);
    const { duration, width, height } = await probeVideo(file);
    expect((await engine.metadata.artifacts.write(created.value.artifactId, "original", { duration, width, height })).ok).toBe(true);
    return created.value.artifactId;
  }

  function queuedJob(assetId: string): GenerateMediaJob {
    const job = engine.jobs.queue.list({ type: "generate_media" }).find((entry) => (entry.payload as GenerateMediaJob).assetId === assetId);
    if (!job) throw new Error(`no generate_media job for ${assetId}`);
    return job.payload as GenerateMediaJob;
  }

  async function completePending(): Promise<void> {
    const polled = await pollPendingProviderTasks(engine, engine.book.get().bookId);
    expect(polled.failed).toEqual([]);
    await resumeBookQueueForTests(engine.book.get().bookId);
    for (const completed of polled.completed) await waitForJob(completed.jobId, testBudget(30_000));
  }

  it("stops retired automation and preserves a manually approved queued generation", async () => {
    const accepted = toolJson(await client.callTool({
      name: "generate_image",
      arguments: { book_id: engine.book.get().bookId, model: "kie:flux-3/klein-text-to-image", prompt: "a fox" },
    }));
    const assetId = String(accepted.asset_id);
    const job = queuedJob(assetId);
    const automatic = { ...job, goalOrigin: { goalId: "retired", automation: { id: "automatic", reservationId: "reserved" } } };
    const manual = { ...job, goalOrigin: { goalId: "retired" } };
    const context = await ownerContext(assetId);
    await expect(runGenerateMedia(engine, automatic, context)).rejects.toThrow("retired goal");
    expect(requests).toHaveLength(0);
    expect(await runGenerateMedia(engine, manual, context)).toMatchObject({ status: "pending" });
    const saved = await engine.metadata.artifacts.read(assetId, "generation-request");
    expect(saved.ok && saved.value).toEqual(job);
    expect((await engine.metadata.artifacts.read(assetId, "goal-generation-lineage")).ok).toBe(false);
  });

  it("lists catalog models by media and operation", async () => {
    const all = toolJson(await client.callTool({ name: "list_generation_models", arguments: {} })) as { models: Array<{ id: string; media: string; operations: string[] }> };
    expect(all.models.some((model) => model.id === "kie:bytedance/seedance-2-5")).toBe(true);
    expect(all.models).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "kie:flux-3/klein-text-to-image", media: "image", operations: ["text_to_image"], family: { id: "image:flux-3-klein", title: "FLUX 3 Klein" } }),
      expect.objectContaining({ id: "kie:flux-3/klein-edit-image", media: "image", operations: ["edit_image"], family: { id: "image:flux-3-klein", title: "FLUX 3 Klein" } }),
    ]));
    const speech = toolJson(await client.callTool({ name: "list_generation_models", arguments: { media: "audio", operation: "speech" } })) as { models: Array<{ media: string; operations: string[] }> };
    expect(speech.models.length).toBeGreaterThan(5);
    for (const model of speech.models) expect(model).toMatchObject({ media: "audio", operations: expect.arrayContaining(["speech"]) });
    const seedance = all.models.find((model) => model.id === "kie:bytedance/seedance-2-5") as unknown as { options: Array<{ name: string; defaultValue?: unknown }>; modes: Array<{ id: string }> };
    expect(seedance.options).toEqual(expect.arrayContaining([expect.objectContaining({ name: "resolution", defaultValue: "1080p" })]));
    expect(seedance.modes.map((mode) => mode.id)).toEqual(["t2v", "i2v", "r2v", "v2v"]);
  });

  it("rejects bad generation calls before creating an artifact", async () => {
    const book_id = engine.book.get().bookId;
    const before = engine.artifacts.list().length;
    expect(toolError(await client.callTool({ name: "generate_image", arguments: { book_id, model: "generate_kie_nano_banana_2_1_image", prompt: "x" } }))).toMatch(/Unknown model/);
    expect(toolError(await client.callTool({ name: "generate_image", arguments: { book_id, model: "kie:bytedance/seedance-2-5", prompt: "x" } }))).toMatch(/generates video, not image/);
    expect(toolError(await client.callTool({ name: "generate_video", arguments: { book_id, model: "kie:bytedance/seedance-2-5", prompt: "x", options: { duration: 999 } } }))).toMatch(/Duration:/);
    expect(toolError(await client.callTool({ name: "generate_image", arguments: { book_id, model: "kie:nano-banana-2-1", prompt: "x", refs: { image: ["0198c2a0-0000-7000-8000-00000000dead"] } } }))).toMatch(/image ref/);
    expect(toolError(await client.callTool({ name: "generate_audio", arguments: { book_id, model: "kie:suno/generate", prompt: "x", operation: "speech" } }))).toMatch(/does not support speech/);
    expect(toolError(await client.callTool({ name: "generate_image", arguments: { book_id, model: "kie:nano-banana-2-1", prompt: "x", operation: "text_to_video" } }))).toMatch(/Input validation error/);
    const image = await imageArtifact();
    expect(toolError(await client.callTool({ name: "generate_video", arguments: { book_id, model: "kie:bytedance/seedance-2-5", prompt: "x", refs: { video: [image] } } }))).toMatch(/video ref must be a video artifact/);
    expect(engine.artifacts.list()).toHaveLength(before + 1);
  });

  it("refuses several outputs before creating an artifact or calling the provider, and again in a queued job", async () => {
    const book_id = engine.book.get().bookId;
    const model = "fal:bytedance/seedream/v5/flash/text-to-image";
    const image = await imageArtifact();
    const before = engine.artifacts.list().length;
    expect(toolError(await client.callTool({ name: "generate_image", arguments: { book_id, model, prompt: "a lighthouse", options: { num_images: 3 } } })))
      .toMatch(/keeps one output per generation, so num_images 3 would pay for 3 and save one\. Nothing was sent\. Run the generation 3 times/u);
    expect(toolError(await client.callTool({ name: "generate_image", arguments: { book_id, model: "kie:seedream/5-5-layer-decomposition", refs: { image: [image] } } })))
      .toMatch(/Use analyze_image_subjects/u);
    expect(engine.artifacts.list()).toHaveLength(before);
    const enqueued = toolJson(await client.callTool({ name: "generate_image", arguments: { book_id, model, prompt: "a lighthouse", options: { num_images: 1 } } }));
    const job = queuedJob(String(enqueued.asset_id));
    const context = await ownerContext(job.assetId);
    await expect(runGenerateMedia(engine, { ...job, options: { ...job.options, num_images: 3 } }, context)).rejects.toThrow("num_images 3 would pay for 3");
    expect(requests).toHaveLength(0);
    await runGenerateMedia(engine, job, context);
    const submitted = requests.filter((entry) => entry.path === `/${model.slice("fal:".length)}`);
    expect(submitted.map((entry) => (JSON.parse(entry.body.toString()) as { num_images: number }).num_images)).toEqual([1]);
  });

  it("validates Seedance edit sources before enqueueing and rechecks queued work", async () => {
    const book_id = engine.book.get().bookId;
    const model = "kie:bytedance/seedance-2-5";
    const source = await probedVideoArtifact(shortClip);
    const args = { book_id, model, prompt: "Edit @video1", mode: "v2v", options: { duration: 13, aspect_ratio: "9:16" } };
    const before = engine.artifacts.list().length;
    expect(toolError(await client.callTool({ name: "generate_video", arguments: { ...args, refs: { video: ["https://example.test/source.mp4"] } } })))
      .toContain("known duration");
    expect(engine.artifacts.list()).toHaveLength(before);
    const accepted = toolJson(await client.callTool({ name: "generate_video", arguments: { ...args, refs: { video: [source] } } }));
    const job = queuedJob(String(accepted.asset_id));
    await engine.metadata.artifacts.write(source.replace(/^@/, ""), "original", { duration: 31 });
    await expect(runGenerateMedia(engine, job, await ownerContext(job.assetId))).rejects.toThrow("between 4 and 30 seconds");
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["kie:nano-banana-2-1", "api.v1.jobs.createTask"],
    ["fal:bytedance/seedream/v5/flash/text-to-image", "v1.queue.submit"],
  ])("records submit-time schema refusals for %s under its catalog endpoint", async (model, endpoint) => {
    const previousHome = process.env.VIDEOBOOK_HOME;
    const previousMode = process.env.VIDEOBOOK_HAR_CAPTURE;
    process.env.VIDEOBOOK_HOME = root;
    process.env.VIDEOBOOK_HAR_CAPTURE = "all";
    try {
      const enqueued = toolJson(await client.callTool({ name: "generate_image", arguments: {
        book_id: engine.book.get().bookId, model, prompt: "a lighthouse",
      } }));
      const assetId = String(enqueued.asset_id);
      const job = queuedJob(assetId);
      const option = model.startsWith("kie:") ? "aspect_ratio" : "num_images";
      const invalid = { ...job, options: { ...job.options, [option]: { invalid: true } } };
      const context = await ownerContext(assetId);
      await expect(runGenerateMedia(engine, invalid, context)).rejects.toThrow(/Aspect ratio|Num images/);
      await flushHarCaptures();
      const index = await readFile(join(harDirectory(), "index.jsonl"), "utf8");
      const rows = index.trim().split("\n").map(line => JSON.parse(line) as { file: string });
      expect(rows).toHaveLength(1);
      const capture = JSON.parse(await readFile(join(harDirectory(), rows[0]!.file), "utf8")) as Har;
      expect(capture.log._apicity).toMatchObject({ endpoint, outcome: "local_error" });
      expect(capture.log.entries[0]?._apicity?.kind).toBe("local");
      expect(requests).toHaveLength(0);
      await runGenerateMedia(engine, job, context);
      await flushHarCaptures();
      const after = (await readFile(join(harDirectory(), "index.jsonl"), "utf8")).trim().split("\n");
      expect(after).toHaveLength(2);
      const successRow = JSON.parse(after[1]!) as { file: string };
      const success = JSON.parse(await readFile(join(harDirectory(), successRow.file), "utf8")) as Har;
      expect(success.log.entries).toHaveLength(1);
      expect(success.log.entries[0]?.request.method).toBe("POST");
    } finally {
      await flushHarCaptures();
      if (previousHome === undefined) delete process.env.VIDEOBOOK_HOME; else process.env.VIDEOBOOK_HOME = previousHome;
      if (previousMode === undefined) delete process.env.VIDEOBOOK_HAR_CAPTURE; else process.env.VIDEOBOOK_HAR_CAPTURE = previousMode;
    }
  });

  it.each([
    ["xai:grok-imagine-image-2.0", "v1.images.edits", "generate_image", { image: ["https://example.test/source.png"] }],
    ["xai:grok-imagine-image-2.0", "v1.images.generations", "generate_image", {}],
    ["xai:grok-imagine-video-1.5", "v1.videos.generations", "generate_video", { image: ["https://example.test/source.png"] }],
  ] as const)("records %s local failures under %s, the endpoint its xAI request posts to", async (model, endpoint, tool, refs) => {
    const previousHome = process.env.VIDEOBOOK_HOME;
    const previousMode = process.env.VIDEOBOOK_HAR_CAPTURE;
    process.env.VIDEOBOOK_HOME = root;
    process.env.VIDEOBOOK_HAR_CAPTURE = "all";
    try {
      const enqueued = toolJson(await client.callTool({ name: tool, arguments: {
        book_id: engine.book.get().bookId, model, prompt: "a lighthouse", refs,
      } }));
      const assetId = String(enqueued.asset_id);
      const job = queuedJob(assetId);
      const invalid = { ...job, options: { ...job.options, aspect_ratio: { invalid: true } } };
      await expect(runGenerateMedia(engine, invalid, await ownerContext(assetId))).rejects.toThrow(/Aspect ratio/);
      await flushHarCaptures();
      const index = await readFile(join(harDirectory(), "index.jsonl"), "utf8");
      const rows = index.trim().split("\n").map(line => JSON.parse(line) as { file: string });
      expect(rows).toHaveLength(1);
      const capture = JSON.parse(await readFile(join(harDirectory(), rows[0]!.file), "utf8")) as Har;
      expect(capture.log._apicity).toMatchObject({ provider: "xai", endpoint, outcome: "local_error" });
      expect(requests).toHaveLength(0);
    } finally {
      await flushHarCaptures();
      if (previousHome === undefined) delete process.env.VIDEOBOOK_HOME; else process.env.VIDEOBOOK_HOME = previousHome;
      if (previousMode === undefined) delete process.env.VIDEOBOOK_HAR_CAPTURE; else process.env.VIDEOBOOK_HAR_CAPTURE = previousMode;
    }
  });

  it("generates a kie image from a reference through submit, poll and completion", async () => {
    const source = `${baseURL}/files/out.png`;
    const enqueued = toolJson(await client.callTool({
      name: "generate_image",
      arguments: { book_id: engine.book.get().bookId, model: "kie:nano-banana-2-1", prompt: "@image1 in the snow", refs: { image: [source] }, options: { aspect_ratio: "16:9" } },
    }));
    const assetId = String(enqueued.asset_id);
    const job = queuedJob(assetId);
    expect(job).toMatchObject({ model: "kie:nano-banana-2-1", refs: { image: [source] } });
    await runGenerateMedia(engine, job, await ownerContext(assetId));
    const submitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as { model: string; input: Record<string, unknown> };
    expect(submitted).toMatchObject({
      model: "nano-banana-2-1",
      input: { prompt: "reference image 1 in the snow", aspect_ratio: "16:9", resolution: "2K", output_format: "jpg" },
    });
    expect(submitted.input.image_input).toEqual([source]);
    const pending = engine.jobs.pending.read(assetId);
    expect(pending.ok && pending.value).toMatchObject({ taskId: "kie-task-1", taskType: "media_kie", meta: { model: "kie:nano-banana-2-1", media: "image" } });
    await completePending();
    const manifest = await engine.files.manifest(assetId);
    expect(manifest.ok && manifest.value.files.map((file) => file.name)).toContain("original.png");
  });

  it.each(["text-to-image", "edit-image"])("generates a Klein %s image through KIE submit and completion", async (suffix) => {
    const model = `kie:flux-3/klein-${suffix}`;
    const source = `${baseURL}/files/out.png`;
    const refs = suffix === "edit-image" ? { image: [source] } : {};
    const enqueued = toolJson(await client.callTool({
      name: "generate_image",
      arguments: { book_id: engine.book.get().bookId, model, prompt: "a fox in snow", refs },
    }));
    const assetId = String(enqueued.asset_id);
    await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId));
    const submitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as { input: Record<string, unknown> };
    expect(submitted).toMatchObject({ model: `flux-3/klein-${suffix}`, input: { prompt: "a fox in snow", resolution: "2K", output_format: "png" } });
    expect(submitted.input.image_urls).toEqual(refs.image);
    const pending = engine.jobs.pending.read(assetId);
    expect(pending.ok && pending.value).toMatchObject({ taskType: "media_kie", meta: { model, media: "image" } });
    await completePending();
    const manifest = await engine.files.manifest(assetId);
    expect(manifest.ok && manifest.value.files.map((file) => file.name)).toContain("original.png");
  });

  it.each([
    ["kie:kling-4.0/reference-to-video", { image: ["a.png"], video: ["b.mp4"] }, { image_urls: ["a.png"], video_urls: ["b.mp4"] }, { duration: 12, resolution: "1080p", aspect_ratio: "9:16" }],
    ["kie:kling-4.0/keyframe-to-video", { first_frame: ["a.png"], image: ["b.png"], last_frame: ["c.png"] }, { first_frame_url: "a.png", keyframe_urls: ["b.png"], last_frame_url: "c.png" }, { duration: 12, resolution: "1080p" }],
    ["kie:pixverse-v6-max/text-to-video", {}, {}, { quality: "1080p", duration: 12, aspect_ratio: "9:16" }],
    ["kie:pixverse-v6-max/image-to-video", { image: ["a.png"] }, { image_urls: ["a.png"] }, { quality: "1080p", duration: 12 }],
    ["kie:omnihuman-2-0", { image: ["a.png"], audio: ["b.mp3"] }, { image_urls: ["a.png"], audio_url: "b.mp3" }, { enable_watermark: false }],
    ["kie:grok-imagine-video-1-5-preview", { image: ["a.png"], first_frame: ["b.png"] }, { image_urls: ["a.png"], first_frame_url: "b.png" }, { duration: 12, resolution: "1080p", nsfw_checker: false }],
    ["kie:bytedance/seedance-2-5", {}, {}, { duration: 12, resolution: "1080p", aspect_ratio: "9:16", generate_audio: true, nsfw_checker: false }],
  ] as const)("submits %s to KIE createTask with its catalog defaults", async (model, names, urlFields, fields) => {
    const url = (name: string) => `${baseURL}/files/${name}`;
    const refs = Object.fromEntries(Object.entries(names).map(([role, list]) => [role, list.map(url)]));
    const enqueued = toolJson(await client.callTool({
      name: "generate_video",
      arguments: { book_id: engine.book.get().bookId, model, prompt: "a presenter waves", refs },
    }));
    const assetId = String(enqueued.asset_id);
    await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId));
    const submitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as Record<string, unknown>;
    const placed = Object.fromEntries(Object.entries(urlFields).map(([field, value]) => [field, typeof value === "string" ? url(value) : value.map(url)]));
    expect(submitted).toMatchObject({ model: model.slice("kie:".length), input: { prompt: "a presenter waves", ...placed, ...fields } });
    const pending = engine.jobs.pending.read(assetId);
    expect(pending.ok && pending.value).toMatchObject({ taskId: "kie-task-1", taskType: "media_kie", meta: { model, media: "video" } });
  });

  it("submits the Grok Imagine 1.5 preview loop frame and timed keyframes to KIE createTask", async () => {
    const url = (name: string) => `${baseURL}/files/${name}`;
    const model = "kie:grok-imagine-video-1-5-preview";
    const enqueued = toolJson(await client.callTool({
      name: "generate_video",
      arguments: {
        book_id: engine.book.get().bookId, model, prompt: "a slow orbit",
        refs: { loop: url("loop.png"), keyframe: [url("k1.png"), url("k2.png")] },
        options: { duration: 6, keyframe_2_seconds: 4.5 },
      },
    }));
    const assetId = String(enqueued.asset_id);
    await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId));
    const submitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as { model: string; input: Record<string, unknown> };
    expect(submitted).toMatchObject({
      model: "grok-imagine-video-1-5-preview",
      input: {
        prompt: "a slow orbit",
        loop_url: url("loop.png"),
        image_urls: [url("loop.png")],
        keyframes: [{ url: url("k1.png"), timestamp_s: 2 }, { url: url("k2.png"), timestamp_s: 4.5 }],
        duration: 6,
      },
    });
    expect(submitted.input).not.toHaveProperty("first_frame_url");
    expect(submitted.input).not.toHaveProperty("last_frame_url");

    const refused = toolError(await client.callTool({
      name: "generate_video",
      arguments: {
        book_id: engine.book.get().bookId, model, prompt: "a slow orbit",
        refs: { image: url("a.png"), keyframe: [url("k1.png"), url("k2.png")] },
        options: { keyframe_1_seconds: 2, keyframe_2_seconds: 2.2 },
      },
    }));
    expect(refused).toContain("keyframes must be at least 1/3 second apart");
    expect(requests.filter((entry) => entry.path === "/api/v1/jobs/createTask")).toHaveLength(1);
  });

  it("completes a Seedance 2.5 draft on Kie with the draft's billed seconds", async () => {
    const draft = await engine.artifacts.create("video", "seedance draft");
    if (!draft.ok) throw new Error(draft.error.message);
    for (const [key, value] of Object.entries({
      "kie-task-id": { taskId: "kie-draft-1" },
      "generation-payload": { model: "bytedance/seedance-2-5", input: { prompt: "a boat", draft: true, resolution: "480p", duration: 6 } },
    })) expect((await engine.metadata.artifacts.write(draft.value.artifactId, key, value)).ok).toBe(true);
    const model = "kie:bytedance/seedance-2-5-draft";
    const enqueued = toolJson(await client.callTool({
      name: "generate_video",
      arguments: { book_id: engine.book.get().bookId, model, options: { draft_task_id: "kie-draft-1" } },
    }));
    const assetId = String(enqueued.asset_id);
    await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId));
    const submitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as Record<string, unknown>;
    expect(submitted).toMatchObject({ model: "bytedance/seedance-2-5-draft", input: { draft_task_id: "kie-draft-1", resolution: "1080p" } });
    const hints = await engine.metadata.artifacts.read(assetId, "generation-cost-hints");
    expect(hints.ok && hints.value).toEqual({ durationSeconds: 6, inputDurationSeconds: 0 });
    const pending = engine.jobs.pending.read(assetId);
    expect(pending.ok && pending.value).toMatchObject({ taskId: "kie-task-1", taskType: "media_kie", meta: { model, media: "video" } });
  });

  it("generates a fal image through the queue endpoints", async () => {
    const enqueued = toolJson(await client.callTool({
      name: "generate_image",
      arguments: { book_id: engine.book.get().bookId, model: "fal:bytedance/seedream/v5/flash/text-to-image", prompt: "a lighthouse" },
    }));
    const assetId = String(enqueued.asset_id);
    await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId));
    const submitted = JSON.parse(requests.find((entry) => entry.path === "/bytedance/seedream/v5/flash/text-to-image")!.body.toString()) as Record<string, unknown>;
    expect(submitted).toMatchObject({ prompt: "a lighthouse", image_size: "auto_2K", num_images: 1 });
    const payload = await engine.metadata.artifacts.read(assetId, "generation-payload");
    expect(payload.ok && payload.value).toMatchObject({ endpoint_id: "bytedance/seedream/v5/flash/text-to-image" });
    await completePending();
    const manifest = await engine.files.manifest(assetId);
    expect(manifest.ok && manifest.value.files.map((file) => file.name)).toContain("original.png");
  });

  it.each([
    { id: "fal:minimax/h3-max/relight", kind: "video" as const, duration: 6 },
    { id: "fal:pixverse/music-video/vibemv", kind: "audio" as const, duration: 12 },
  ])("prices $id usage from persisted source duration hints", async ({ id, kind, duration }) => {
    const source = await engine.artifacts.create(kind, "priced source");
    const output = await engine.artifacts.create("video", "priced output");
    if (!source.ok || !output.ok) throw new Error("Could not create usage fixtures");
    expect((await engine.metadata.artifacts.write(source.value.artifactId, "original", { duration })).ok).toBe(true);
    const refs = {
      urls: { [kind]: [`${baseURL}/source.${kind === "video" ? "mp4" : "mp3"}`], image: [`${baseURL}/files/out.png`] },
      sourceImageIds: [],
      sourceVideoIds: kind === "video" ? [source.value.artifactId] : [],
      sourceAudioIds: kind === "audio" ? [source.value.artifactId] : [],
    };
    const model = resolveModel(id);
    const built = buildWireRequest(model, { refUrls: refs.urls, options: {} });
    if (!built.ok) throw new Error(built.error);
    const hints = await generationSourceCostHints(engine, refs, { model: id });
    expect(hints).toEqual({ inputDurationSeconds: duration });
    const assetId = output.value.artifactId;
    const bookId = engine.book.get().bookId;
    const ctx = await ownerContext(assetId);
    await withBookContext({ engine, bookId, artifactId: assetId, operation: "generate_media" }, () =>
      falAdapter.submit(built.request, {
        engine, bookId, assetId, assetDir: "", ctx, model, meta: {}, costHints: hints,
      }));
    const persisted = await engine.metadata.artifacts.read(assetId, "generation-cost-hints");
    expect(persisted.ok && persisted.value).toEqual({ inputDurationSeconds: duration, durationSeconds: duration });
    const usage = engine.usage.recent(10).find(entry => entry.artifactId === assetId);
    expect(usage).toMatchObject({ provider: "fal", model: model.apiId, basis: "estimated", status: "pending", warnings: [] });
    expect(usage?.costUsd).toBeGreaterThan(0);
    expect(usage?.units).toBe(duration);
  });

  it("keeps audio duration fallback out of Kie paygate hints", async () => {
    const source = await engine.artifacts.create("audio", "source song");
    if (!source.ok) throw new Error(source.error.message);
    expect((await engine.metadata.artifacts.write(source.value.artifactId, "original", { duration: 12 })).ok).toBe(true);
    const refs = { urls: {}, sourceImageIds: [], sourceVideoIds: [] as string[], sourceAudioIds: [source.value.artifactId] };
    expect(await generationSourceCostHints(engine, refs, { model: "kie:bytedance/seedance-2-5" })).toEqual({});
    const video = await probedVideoArtifact(shortClip);
    refs.sourceVideoIds.push(video);
    expect(await generationSourceCostHints(engine, refs, { model: "kie:bytedance/seedance-2-5" }))
      .toEqual({ inputDurationSeconds: 6 });
    expect(await generationSourceCostHints(engine, refs, { model: "kie:bytedance/seedance-2-5", mode: "v2v" }))
      .toEqual({ inputDurationSeconds: 6, durationSeconds: 6 });
  });

  it.each([
    ["kie:omnihuman-1-5", {}, 6.008, 6.008 * 0.135],
    ["kie:omnihuman-2-0", {}, 7, 7 * 0.07],
    ["kie:kling/ai-avatar-standard", {}, 6.008, 6.008 * 0.0505],
    ["kie:kling/ai-avatar-pro", {}, 6.008, 6.008 * 0.101],
    ["kie:infinitalk/from-audio", {}, 6.008, 6.008 * 0.06],
    ["kie:infinitalk/from-audio", { resolution: "480p" }, 6.008, 6.008 * 0.015],
    ["kie:longcat/avatar-1-6", {}, 6.008, 6.008 * 0.06],
    ["kie:longcat/avatar-1-6", { resolution: "480p" }, 6.008, 6.008 * 0.03],
  ] as const)("prices %s (%j) from its driving audio through the queued job", async (model, options, units, usd) => {
    const voice = await engine.artifacts.create("audio", "driving voice");
    if (!voice.ok) throw new Error(voice.error.message);
    expect((await engine.files.write(voice.value.artifactId, "original.mp3", mp3)).ok).toBe(true);
    expect((await engine.metadata.artifacts.write(voice.value.artifactId, "original", { duration: 6.008 })).ok).toBe(true);
    const estimated = toolJson(await client.callTool({
      name: "estimate_cost",
      arguments: {
        calls: [{
          tool_name: "generate_video",
          input: {
            book_id: engine.book.get().bookId,
            model,
            prompt: "a presenter speaks",
            refs: { image: [`${baseURL}/files/out.png`], audio: [voice.value.artifactId] },
            options,
          },
        }],
      },
    }));
    expect((estimated as { estimate: { usd: number; warnings: string[] } }).estimate).toMatchObject({ usd: expect.closeTo(usd, 9), warnings: [] });
    const enqueued = toolJson(await client.callTool({
      name: "generate_video",
      arguments: { book_id: engine.book.get().bookId, model, prompt: "a presenter speaks", refs: { image: [`${baseURL}/files/out.png`], audio: [voice.value.artifactId] }, options },
    }));
    const assetId = String(enqueued.asset_id);
    await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId));
    const submitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as { model: string; input: Record<string, unknown> };
    expect(submitted).toMatchObject({ model: model.slice("kie:".length), input: { audio_url: `${baseURL}/files/voice.mp3`, ...options } });
    const hints = await engine.metadata.artifacts.read(assetId, "generation-cost-hints");
    expect(hints.ok && hints.value).toEqual({ durationSeconds: 6.008 });
    expect(engine.logs.read("generation-cost-estimate")).toEqual([]);
    const usage = engine.usage.recent(10).find((entry) => entry.artifactId === assetId);
    expect(usage).toMatchObject({ provider: "kie", model: model.slice("kie:".length), activity: "video", basis: "estimated", status: "pending", warnings: [], units });
    expect(usage?.costUsd).toBeCloseTo(usd);
  });

  it.each([
    [{}, 5, 5 * 0.12],
    [{ resolution: "480p", num_frames: 120 }, 7.5, 7.5 * 0.06],
  ] as const)("prices Wan 2.2 speech-to-video (%j) from its frames, not its driving audio, through the queued job", async (options, units, usd) => {
    const voice = await engine.artifacts.create("audio", "driving voice");
    if (!voice.ok) throw new Error(voice.error.message);
    expect((await engine.files.write(voice.value.artifactId, "original.mp3", mp3)).ok).toBe(true);
    expect((await engine.metadata.artifacts.write(voice.value.artifactId, "original", { duration: 6.008 })).ok).toBe(true);
    const model = "kie:wan/2-2-a14b-speech-to-video-turbo";
    const input = { book_id: engine.book.get().bookId, model, prompt: "a presenter speaks", refs: { image: [`${baseURL}/files/out.png`], audio: [voice.value.artifactId] }, options };
    const estimated = toolJson(await client.callTool({ name: "estimate_cost", arguments: { calls: [{ tool_name: "generate_video", input }] } }));
    expect((estimated as { estimate: { usd: number; warnings: string[] } }).estimate).toMatchObject({ usd: expect.closeTo(usd, 9), warnings: [] });
    const enqueued = toolJson(await client.callTool({ name: "generate_video", arguments: input }));
    const assetId = String(enqueued.asset_id);
    await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId));
    const submitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as { model: string; input: Record<string, unknown> };
    expect(submitted).toMatchObject({ model: "wan/2-2-a14b-speech-to-video-turbo", input: { prompt: "a presenter speaks", image_url: `${baseURL}/files/out.png`, audio_url: `${baseURL}/files/voice.mp3`, ...options } });
    expect(Wan22A14bSpeechToVideoTurboRequestSchema.safeParse(submitted).success).toBe(true);
    const usage = engine.usage.recent(10).find((entry) => entry.artifactId === assetId);
    expect(usage).toMatchObject({ provider: "kie", model: "wan/2-2-a14b-speech-to-video-turbo", activity: "video", basis: "estimated", status: "pending", warnings: [], units });
    expect(usage?.costUsd).toBeCloseTo(usd);
  });

  it("lists Kling AI Avatar, InfiniTalk and Wan 2.2 speech-to-video under lip_sync and refuses calls without a prompt", async () => {
    const listed = toolJson(await client.callTool({
      name: "list_generation_models",
      arguments: { media: "video", operation: "lip_sync" },
    })) as { models: Array<{ id: string; prompt: { field: string; required: boolean } | null }> };
    for (const model of ["kie:kling/ai-avatar-standard", "kie:kling/ai-avatar-pro", "kie:infinitalk/from-audio", "kie:wan/2-2-a14b-speech-to-video-turbo"]) {
      expect(listed.models.find((entry) => entry.id === model)).toMatchObject({ id: model, prompt: { field: "prompt", required: true } });
      const refused = toolError(await client.callTool({
        name: "generate_video",
        arguments: {
          book_id: engine.book.get().bookId,
          model,
          refs: { image: [`${baseURL}/files/out.png`], audio: [`${baseURL}/files/voice.mp3`] },
        },
      }));
      expect(refused).toBe(`${model} requires a prompt`);
    }
    expect(requests.filter((entry) => entry.path === "/api/v1/jobs/createTask")).toHaveLength(0);
  });

  it.each([
    { model: "kie:happyhorse/video-edit", prompt: "make it rain", options: { resolution: "720p" }, audio: false, hints: { inputDurationSeconds: 6, durationSeconds: 6 }, units: 12, usd: 12 * 0.14 },
    { model: "kie:kling-3.0/motion-control", prompt: "dance", options: { mode: "720p" }, audio: false, hints: { inputDurationSeconds: 6, durationSeconds: 6 }, units: 6, usd: 6 * 0.1135 },
    { model: "kie:volcengine/video-to-video-lip-sync", prompt: undefined, options: { mode: "lite" }, audio: true, hints: { durationSeconds: 4.5 }, units: 4.5, usd: 4.5 * 0.04 },
  ])("prices $model from the media its output length follows through the queued job", async ({ model, prompt, options, audio, hints, units, usd }) => {
    const refs: Record<string, string[]> = { video: [await probedVideoArtifact(shortClip)] };
    if (model === "kie:kling-3.0/motion-control") refs.image = [`${baseURL}/files/out.png`];
    if (audio) {
      const voice = await engine.artifacts.create("audio", "lip-sync voice");
      if (!voice.ok) throw new Error(voice.error.message);
      expect((await engine.files.write(voice.value.artifactId, "original.mp3", mp3)).ok).toBe(true);
      expect((await engine.metadata.artifacts.write(voice.value.artifactId, "original", { duration: 4.5 })).ok).toBe(true);
      refs.audio = [voice.value.artifactId];
    }
    const enqueued = toolJson(await client.callTool({
      name: "generate_video",
      arguments: { book_id: engine.book.get().bookId, model, ...(prompt ? { prompt } : {}), refs, options },
    }));
    const assetId = String(enqueued.asset_id);
    await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId));
    const submitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as { model: string; input: Record<string, unknown> };
    expect(submitted).toMatchObject({ model: model.slice("kie:".length), input: options });
    const persisted = await engine.metadata.artifacts.read(assetId, "generation-cost-hints");
    expect(persisted.ok && persisted.value).toEqual(hints);
    expect(engine.logs.read("generation-cost-estimate")).toEqual([]);
    const usage = engine.usage.recent(10).find((entry) => entry.artifactId === assetId);
    expect(usage).toMatchObject({ provider: "kie", model: model.slice("kie:".length), activity: "video", basis: "estimated", status: "pending", warnings: [], units });
    expect(usage?.costUsd).toBeCloseTo(usd);
  });

  it("prices a Kie Image Upscale of a book image from its stored size in the estimate, the queued job and its usage row", async () => {
    const book_id = engine.book.get().bookId;
    const model = "kie:kie/image-upscale";
    const source = await imageArtifact();
    expect((await engine.metadata.artifacts.write(source, "original", { width: 1024, height: 1536 })).ok).toBe(true);
    const input = { book_id, model, refs: { image: [source] }, options: { upscale_factor: "2" } };
    const estimated = toolJson(await client.callTool({ name: "estimate_cost", arguments: { calls: [{ tool_name: "generate_image", input }] } }));
    expect((estimated as { estimate: { usd: number; warnings: string[] } }).estimate).toMatchObject({ usd: expect.closeTo(0.02, 9), warnings: [] });
    const enqueued = toolJson(await client.callTool({ name: "generate_image", arguments: input }));
    const assetId = String(enqueued.asset_id);
    await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId));
    const submitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as { model: string; input: Record<string, unknown> };
    expect(submitted).toMatchObject({ model: "kie/image-upscale", input: { upscale_factor: "2", image_url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:/u) } });
    const persisted = await engine.metadata.artifacts.read(assetId, "generation-cost-hints");
    expect(persisted.ok && persisted.value).toEqual({ inputWidth: 1024, inputHeight: 1536 });
    const usage = engine.usage.recent(10).find((entry) => entry.artifactId === assetId);
    expect(usage).toMatchObject({ provider: "kie", model: "kie/image-upscale", basis: "estimated", status: "pending", warnings: [] });
    expect(usage?.costUsd).toBeCloseTo(0.02);
  });

  it("prices a Kie Gemini Omni video edit by its source video's length in the estimate, the paygate and the usage row", async () => {
    const book_id = engine.book.get().bookId;
    const input = { book_id, model: "kie:gemini-omni-video", prompt: "make it snow on @video1", refs: { video: [await probedVideoArtifact(shortClip)] }, options: { resolution: "720p" } };
    const estimated = toolJson(await client.callTool({ name: "estimate_cost", arguments: { calls: [{ tool_name: "generate_video", input }] } }));
    expect((estimated as { estimate: { usd: number; warnings: string[] } }).estimate).toMatchObject({ usd: expect.closeTo(6 * 0.045, 9), warnings: [] });
    const enqueued = toolJson(await client.callTool({ name: "generate_video", arguments: input }));
    const assetId = String(enqueued.asset_id);
    await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId));
    const submitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as { model: string; input: Record<string, unknown> };
    expect(submitted).toMatchObject({ model: "gemini-omni-video", input: { resolution: "720p", video_list: [{ url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:/u), start: 0, ends: 8 }] } });
    const persisted = await engine.metadata.artifacts.read(assetId, "generation-cost-hints");
    expect(persisted.ok && persisted.value).toEqual({ inputDurationSeconds: 6, durationSeconds: 6 });
    expect(engine.logs.read("generation-cost-estimate")).toEqual([]);
    const usage = engine.usage.recent(10).find((entry) => entry.artifactId === assetId);
    expect(usage).toMatchObject({ provider: "kie", model: "gemini-omni-video", activity: "video", basis: "estimated", status: "pending", warnings: [], units: 6 });
    expect(usage?.costUsd).toBeCloseTo(6 * 0.045);
  });

  it.each([
    ["kie:veo3", "Kie retired Veo 3 (Kie) on 2026-12-09; Veo 3.1 Lite (Kie) replaces it: use kie:veo3_lite."],
    ["kie:veo3_fast", "Kie retired Veo 3 Fast (Kie) on 2026-12-09; Veo 3.1 Lite (Kie) replaces it: use kie:veo3_lite."],
  ] as const)("refuses a new %s generation with its retirement message before creating work or calling the provider", async (model, message) => {
    const book_id = engine.book.get().bookId;
    const before = engine.artifacts.list().length;
    const calls = requests.length;
    expect(toolError(await client.callTool({ name: "generate_video", arguments: { book_id, model, prompt: "a lighthouse at dusk" } }))).toContain(message);
    const estimated = toolJson(await client.callTool({ name: "estimate_cost", arguments: { calls: [{ tool_name: "generate_video", input: { book_id, model, prompt: "a lighthouse at dusk" } }] } }));
    expect((estimated as { estimate: { usd: number; warnings: string[] } }).estimate).toMatchObject({ usd: 0, warnings: [message] });
    expect(engine.artifacts.list()).toHaveLength(before);
    expect(requests).toHaveLength(calls);
  });

  it.each([
    ["generate_image", "googleflow:nano-banana-2"],
    ["generate_video", "googleflow:omni-flash-1.2"],
    ["generate_video", "googleflow:omni-flash"],
  ] as const)("refuses %s with the removed Google Flow model %s as unknown before creating work or calling the provider", async (tool, model) => {
    const book_id = engine.book.get().bookId;
    const before = engine.artifacts.list().length;
    const calls = requests.length;
    expect(toolError(await client.callTool({ name: tool, arguments: { book_id, model, prompt: "a lighthouse at dusk" } })))
      .toContain(`Unknown model ${model}`);
    expect(engine.artifacts.list()).toHaveLength(before);
    expect(requests).toHaveLength(calls);
  });

  it("holds Kling 4.0 Flash reference videos to 20 s together before creating work", async () => {
    const book_id = engine.book.get().bookId;
    const model = "kie:kling-4.0/flash-reference-to-video";
    const long = await probedVideoArtifact(longClip);
    const short = await probedVideoArtifact(shortClip);
    const before = engine.artifacts.list().length;
    expect(toolError(await client.callTool({ name: "generate_video", arguments: { book_id, model, prompt: "@video1 then @video2", refs: { video: [long, short] } } })))
      .toMatch(/video refs total 23 s; kie:kling-4\.0\/flash-reference-to-video accepts at most 20 s of video references/u);
    expect(engine.artifacts.list()).toHaveLength(before);
    const accepted = toolJson(await client.callTool({ name: "generate_video", arguments: { book_id, model, prompt: "@video1 dances", refs: { video: [long] } } }));
    expect(queuedJob(String(accepted.asset_id)).refs).toEqual({ video: [long] });
  });

  it.each([
    { model: "kie:google/gemini-omni-flash-1-2", prompt: "make it snow on @video1", mode: "v2v", options: { duration: 12, resolution: "720p" }, sent: { prompt: "make it snow on <VIDEO_REF_0>", aspect_ratio: "auto", resolution: "720p" }, usd: 6 * 0.045 },
    { model: "kie:video/upscale", prompt: undefined, mode: undefined, options: { resolution: "2K" }, sent: { resolution: "2K" }, usd: 6 * 0.015 },
  ])("submits $model without a duration and prices the source video's seconds", async ({ model, prompt, mode, options, sent, usd }) => {
    const source = await probedVideoArtifact(shortClip);
    const enqueued = toolJson(await client.callTool({
      name: "generate_video",
      arguments: { book_id: engine.book.get().bookId, model, ...(prompt ? { prompt } : {}), ...(mode ? { mode } : {}), refs: { video: [source] }, options },
    }));
    const assetId = String(enqueued.asset_id);
    await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId));
    const submitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as { model: string; input: Record<string, unknown> };
    expect(submitted).toMatchObject({ model: model.slice("kie:".length), input: sent });
    expect(submitted.input).not.toHaveProperty("duration");
    const persisted = await engine.metadata.artifacts.read(assetId, "generation-cost-hints");
    expect(persisted.ok && persisted.value).toEqual({ inputDurationSeconds: 6, durationSeconds: 6 });
    const usage = engine.usage.recent(10).find((entry) => entry.artifactId === assetId);
    expect(usage).toMatchObject({ provider: "kie", model: model.slice("kie:".length), basis: "estimated", status: "pending", warnings: [] });
    expect(usage?.costUsd).toBeCloseTo(usd);
  });

  it.each([
    ["kie:suno/generate", "/api/v1/generate", 0.06],
    ["kie:suno/sounds-generate", "/api/v1/generate/sounds", 0.0125],
  ] as const)("records one priced audio usage row for a queued %s generation", async (model, path, usd) => {
    const enqueued = toolJson(await client.callTool({
      name: "generate_audio",
      arguments: { book_id: engine.book.get().bookId, model, prompt: "rain on a tin roof" },
    }));
    const assetId = String(enqueued.asset_id);
    expect(await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId))).toMatchObject({ status: "done" });
    const submitted = JSON.parse(requests.find((entry) => entry.path === path)!.body.toString()) as { model: string };
    expect(submitted.model).toBe("V5_5");
    expect(requests.some((entry) => entry.path === "/api/v1/generate/record-info?taskId=suno-task-1")).toBe(true);
    const usage = engine.usage.recent(20).filter((entry) => entry.artifactId === assetId);
    expect(usage).toEqual([expect.objectContaining({
      provider: "kie", model: submitted.model, activity: "audio", basis: "estimated", status: "completed", externalId: "suno-task-1", warnings: [],
    })]);
    expect(usage[0]?.costUsd).toBeCloseTo(usd);
  });

  it("keeps a queued Veo generation pending while it generates and fails it when generation fails", async () => {
    const bookId = engine.book.get().bookId;
    const enqueued = toolJson(await client.callTool({
      name: "generate_video",
      arguments: { book_id: bookId, model: "kie:veo3_lite", prompt: "a lighthouse at dusk" },
    }));
    const assetId = String(enqueued.asset_id);
    expect(await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId))).toMatchObject({ status: "pending", taskId: "veo-task-1" });
    veoRecord = { successFlag: 0 };
    const generating = await pollPendingProviderTasks(engine, bookId);
    expect(generating.failed).toEqual([]);
    expect(generating.pending).toEqual([expect.objectContaining({ assetId, state: "waiting" })]);
    veoRecord = { successFlag: 3, errorMessage: "The video could not be generated" };
    const failed = await pollPendingProviderTasks(engine, bookId);
    expect(failed.failed).toEqual([expect.objectContaining({ assetId, failMsg: "The video could not be generated" })]);
    expect(failed.pending).toEqual([]);
    const settled = await pollPendingProviderTasks(engine, bookId);
    expect([...settled.pending, ...settled.failed]).toEqual([]);
    expect(engine.usage.recent(20).find((entry) => entry.artifactId === assetId)).toMatchObject({ provider: "kie", model: "veo3_lite", status: "failed" });
  });

  it("writes synchronous ElevenLabs audio straight into the artifact", async () => {
    const enqueued = toolJson(await client.callTool({
      name: "generate_audio",
      arguments: { book_id: engine.book.get().bookId, model: "elevenlabs:sound-generation", prompt: "Glass shattering", options: { duration_seconds: 2 } },
    }));
    const assetId = String(enqueued.asset_id);
    const result = await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId));
    expect(result).toMatchObject({ status: "done" });
    expect(JSON.parse(requests.find((entry) => entry.path === "/v1/sound-generation")!.body.toString())).toMatchObject({ text: "Glass shattering", duration_seconds: 2 });
    const metadata = await engine.metadata.artifacts.read<Record<string, unknown>>(assetId, "original");
    expect(metadata.ok && metadata.value).toMatchObject({ model: "elevenlabs:sound-generation", prompt: "Glass shattering" });
    expect(metadata.ok && Number(metadata.value.duration)).toBeGreaterThan(0.5);
  });

  it("holds MiniMax H3 reference clips to the apicity duration window before creating or submitting work", async () => {
    const book_id = engine.book.get().bookId;
    const model = "kie:minimax-h3/reference-to-video";
    const long = await probedVideoArtifact(longClip);
    const short = await probedVideoArtifact(shortClip);
    const before = engine.artifacts.list().length;
    expect(toolError(await client.callTool({ name: "generate_video", arguments: { book_id, model, options: { duration: 6 }, prompt: "@video1 at dusk", refs: { video: [long] } } })))
      .toMatch(new RegExp(`video ref ${long} is 17 s; ${model} accepts 2-15 s per video reference`));
    expect(toolError(await client.callTool({ name: "generate_video", arguments: { book_id, model, options: { duration: 6 }, prompt: "@video1 @video2 @video3", refs: { video: [short, short, short] } } })))
      .toMatch(/video refs total 18 s; .* accepts at most 15 s of video references/);
    expect(engine.artifacts.list()).toHaveLength(before);

    const unknown = await engine.artifacts.create("vid", "clip without metadata");
    if (!unknown.ok) throw new Error(unknown.error.message);
    expect((await engine.files.write(unknown.value.artifactId, "original.mp4", await readFile(longClip))).ok).toBe(true);
    toolJson(await client.callTool({ name: "generate_video", arguments: { book_id, model, options: { duration: 6 }, prompt: "@video1 at dusk", refs: { video: [unknown.value.artifactId] } } }));
    const accepted = toolJson(await client.callTool({ name: "generate_video", arguments: { book_id, model, options: { duration: 6 }, prompt: "@video1 at dusk", refs: { video: [short] } } }));
    expect(queuedJob(String(accepted.asset_id)).refs).toEqual({ video: [short] });

    const stale = { ...queuedJob(String(accepted.asset_id)), refs: { video: [long] } };
    await expect(runGenerateMedia(engine, stale, await ownerContext(stale.assetId))).rejects.toThrow(/is 17 s; .* accepts 2-15 s/);
    expect(requests.filter((entry) => entry.path === "/api/v1/jobs/createTask")).toEqual([]);
  });

  it("keeps the video fixture available for reference-video models", async () => {
    const created = await engine.artifacts.create("vid", "clip");
    if (!created.ok) throw new Error(created.error.message);
    expect((await engine.files.write(created.value.artifactId, "original.mp4", mp4)).ok).toBe(true);
    const result = await client.callTool({
      name: "generate_video",
      arguments: { book_id: engine.book.get().bookId, model: "kie:kling-3.0/motion-control", prompt: "dance", refs: { video: [created.value.artifactId] } },
    });
    expect(toolError(result)).toMatch(/requires at least 1 image ref/);
  });

  it("measures fal H3 references before enqueue and execution, including missing or stale metadata", async () => {
    const book_id = engine.book.get().bookId;
    const model = "fal:minimax/h3-max/reference-to-video";
    const source = await probedVideoArtifact(longClip);
    await engine.metadata.artifacts.write(source, "original", { duration: 6 });
    const input = { book_id, model, prompt: "Follow @video1", options: { duration: 2 } };
    const before = engine.artifacts.list().length;
    const call = (refs: Record<string, string[]>) => client.callTool({ name: "generate_video", arguments: { ...input, refs } });
    expect(toolError(await call({ video: [source] }))).toMatch(/is 17 s; .* accepts 2-15 s/);
    expect(toolError(await call({ video: ["https://example.test/unchecked.mp4"] }))).toContain("Import the video reference");
    expect(engine.artifacts.list()).toHaveLength(before);
    await engine.files.writeFromPath(source, "original.mp4", shortClip);
    expect(toolError(await call({ video: [source, source, source] }))).toContain("refs total 18 s");
    const accepted = toolJson(await call({ video: [source] }));
    const job = queuedJob(String(accepted.asset_id));
    expect(job.refs.video).toEqual([source]);
    await engine.files.writeFromPath(source, "original.mp4", longClip);
    await expect(runGenerateMedia(engine, job, await ownerContext(job.assetId))).rejects.toThrow(/is 17 s/);
    expect(requests).toHaveLength(0);
  });

  it("rejects invalid H3 insertion windows before creating or uploading media", async () => {
    const book_id = engine.book.get().bookId;
    const source = await probedVideoArtifact(shortClip);
    const model = "fal:minimax/h3-max/insert-video";
    const before = engine.artifacts.list().length;
    for (const options of [
      { start_time: 14, resume_time: 6, duration: 13 },
      { start_time: 2, resume_time: 7, duration: 13 },
      { start_time: 7, resume_time: 8, duration: 13 },
      { start_time: "2", resume_time: "7", duration: "13" },
    ]) {
      const result = await client.callTool({ name: "generate_video", arguments: { book_id, model, refs: { video: [source] }, options } });
      expect(toolError(result)).toMatch(/Resume original|Replace from/);
    }
    expect(engine.artifacts.list()).toHaveLength(before);
    expect(engine.jobs.queue.list({ type: "generate_media" })).toHaveLength(0);
    const accepted = toolJson(await client.callTool({ name: "generate_video", arguments: {
      book_id, model, refs: { video: [source] }, options: { start_time: 2, resume_time: 4, duration: 13 },
    } }));
    const job = queuedJob(String(accepted.asset_id));
    await expect(runGenerateMedia(engine, { ...job, options: { ...job.options, start_time: 14 } }, await ownerContext(job.assetId)))
      .rejects.toThrow(/Replace from/);
    expect(requests).toHaveLength(0);
  });

  it("rejects H3 reframing into a filled canvas before creating work or uploading a retried job", async () => {
    const book_id = engine.book.get().bookId;
    const source = await probedVideoArtifact(portraitClip);
    const model = "fal:minimax/h3-max/reframe-video";
    const before = engine.artifacts.list().length;
    for (const options of [{}, { aspect_ratio: "9:16", resolution: "768p" }, { aspect_ratio: "9:16", resolution: "1080p" }]) {
      const result = await client.callTool({ name: "generate_video", arguments: { book_id, model, refs: { video: [source] }, options } });
      expect(toolError(result)).toContain("1536×2688 source fills the 9:16 canvas");
    }
    expect(engine.artifacts.list()).toHaveLength(before);
    expect(engine.jobs.queue.list({ type: "generate_media" })).toHaveLength(0);
    const estimate = toolJson(await client.callTool({ name: "estimate_cost", arguments: { calls: [{
      tool_name: "generate_video", input: { book_id, model, refs: { video: [source] } },
    }] } }));
    expect(JSON.stringify(estimate)).toContain("leaving no area to outpaint");
    const accepted = toolJson(await client.callTool({ name: "generate_video", arguments: {
      book_id, model, refs: { video: [source] }, options: { aspect_ratio: "16:9", resolution: "1080p" },
    } }));
    const job = queuedJob(String(accepted.asset_id));
    expect(job.options).toEqual({ aspect_ratio: "16:9", resolution: "1080p" });
    await expect(runGenerateMedia(engine, { ...job, options: {} }, await ownerContext(job.assetId)))
      .rejects.toThrow("leaving no area to outpaint");
    expect(requests).toHaveLength(0);
  });

  it("submits Kie Muse Video 2.0 i2v as reference_images with @Image1 and enforces the 30 s video reference cap", async () => {
    const book_id = engine.book.get().bookId;
    const model = "kie:muse/video-2-0";
    const image = await engine.artifacts.create("img", "first frame");
    if (!image.ok) throw new Error(image.error.message);
    expect((await engine.files.write(image.value.artifactId, "original.png", png)).ok).toBe(true);
    const long = await probedVideoArtifact(longClip);

    expect(toolError(await client.callTool({
      name: "generate_video",
      arguments: { book_id, model, mode: "v2v", prompt: "Blend @video1 and @video2", refs: { video: [long, long] } },
    }))).toContain("accepts at most 30 s of video references");

    const i2vInput = {
      book_id,
      model,
      mode: "i2v",
      prompt: "Slowly pan across the harbor",
      refs: { first_frame: [image.value.artifactId] },
      options: { ratio: "auto", duration: 10 },
    };
    const i2vEstimate = toolJson(await client.callTool({ name: "estimate_cost", arguments: { calls: [{ tool_name: "generate_video", input: i2vInput }] } }));
    expect((i2vEstimate as { estimate: { usd: number; warnings: string[] } }).estimate).toMatchObject({ usd: expect.closeTo(0.3, 9), warnings: [] });
    const i2vEnqueued = toolJson(await client.callTool({ name: "generate_video", arguments: i2vInput }));
    const i2vAssetId = String(i2vEnqueued.asset_id);
    await runGenerateMedia(engine, queuedJob(i2vAssetId), await ownerContext(i2vAssetId));
    const i2vSubmitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as { model: string; input: Record<string, unknown> };
    expect(i2vSubmitted).toMatchObject({
      model: "muse/video-2-0",
      input: {
        prompt: "Use @Image1 as the first frame. Slowly pan across the harbor",
        reference_images: [`${baseURL}/files/voice.mp3`],
        ratio: "auto",
        resolution: "720p",
        duration: 10,
      },
    });
    expect(MuseVideo20RequestSchema.safeParse(i2vSubmitted).success).toBe(true);
    const i2vUsage = engine.usage.recent(10).find((entry) => entry.artifactId === i2vAssetId);
    expect(i2vUsage).toMatchObject({ provider: "kie", model: "muse/video-2-0", units: 10, warnings: [] });
    expect(i2vUsage?.costUsd).toBeCloseTo(0.3, 9);
  });

  it("submits Kie Muse Video 2.0 extend as previous_video and rewrites @video1 to the previous video", async () => {
    const book_id = engine.book.get().bookId;
    const short = await probedVideoArtifact(shortClip);
    const extendEnqueued = toolJson(await client.callTool({
      name: "generate_video",
      arguments: {
        book_id,
        model: "kie:muse/video-2-0",
        mode: "extend",
        prompt: "Continue @video1 as rain begins",
        refs: { video: [short] },
        options: { duration: 6 },
      },
    }));
    const extendAssetId = String(extendEnqueued.asset_id);
    await runGenerateMedia(engine, queuedJob(extendAssetId), await ownerContext(extendAssetId));
    const extendSubmitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as { model: string; input: Record<string, unknown> };
    expect(extendSubmitted).toMatchObject({
      model: "muse/video-2-0",
      input: {
        prompt: "Continue the previous video as rain begins",
        previous_video: `${baseURL}/files/voice.mp3`,
        ratio: "16:9",
        resolution: "720p",
        duration: 6,
      },
    });
    expect(extendSubmitted.input).not.toHaveProperty("reference_videos");
    expect(MuseVideo20RequestSchema.safeParse(extendSubmitted).success).toBe(true);
  });

  it.each([
    {
      model: "kie:ai-music-api/generate",
      apiModel: "ai-music-api/generate",
      prompt: "Warm acoustic folk over twilight harbor waves",
      options: { model: "V6" },
      expectedInput: {
        custom_mode: false,
        instrumental: true,
        model: "V6",
        prompt: "Warm acoustic folk over twilight harbor waves",
      },
      schema: SunoMusicGenerateRequestSchema,
    },
    {
      model: "kie:ai-music-api/speech",
      apiModel: "ai-music-api/speech",
      prompt: "Welcome to the twilight harbor.",
      options: { model: "V6_1", vocalGender: "f", variety: 1, backgroundMusic: false },
      expectedInput: {
        customMode: true,
        model: "V6_1",
        script: "Welcome to the twilight harbor.",
        variety: 1,
        vocalGender: "f",
        backgroundMusic: false,
      },
      schema: SunoSpeechRequestSchema,
    },
  ])("reconciles $model through processKieTaskResult and complete_kie_task saving the first track audio_url", async ({
    model,
    apiModel,
    prompt,
    options,
    expectedInput,
    schema,
  }) => {
    const bookId = engine.book.get().bookId;
    kieRecordResultJson = JSON.stringify({
      code: 200,
      msg: "success",
      task_id: "kie-task-1",
      data: [
        {
          id: "track-1",
          audio_url: `${baseURL}/files/out.mp3`,
          stream_audio_url: `${baseURL}/files/stream-1.mp3`,
          image_url: `${baseURL}/files/out.png`,
          duration: 14.4,
        },
        {
          id: "track-2",
          audio_url: `${baseURL}/files/track-2.mp3`,
          stream_audio_url: `${baseURL}/files/stream-2.mp3`,
          image_url: `${baseURL}/files/out.png`,
          duration: 19.16,
        },
      ],
    });
    const enqueued = toolJson(await client.callTool({
      name: "generate_audio",
      arguments: { book_id: bookId, model, prompt, options },
    }));
    const assetId = String(enqueued.asset_id);
    expect(await runGenerateMedia(engine, queuedJob(assetId), await ownerContext(assetId))).toMatchObject({ status: "pending", taskId: "kie-task-1" });
    const submitted = JSON.parse(requests.find((entry) => entry.path === "/api/v1/jobs/createTask")!.body.toString()) as { model: string; input: Record<string, unknown> };
    expect(submitted).toEqual({ model: apiModel, input: expectedInput });
    expect(schema.safeParse(submitted).success).toBe(true);

    resumeBookQueueForTests(bookId);
    const polled = await pollPendingProviderTasks(engine, bookId);
    expect(polled.completed).toHaveLength(1);
    await waitForJob(polled.completed[0]!.jobId, testBudget(15_000));
    const original = await engine.files.read(assetId, "original.mp3");
    expect(original.ok).toBe(true);
    if (original.ok) expect(Buffer.from(original.value).equals(mp3)).toBe(true);
    const meta = await engine.metadata.artifacts.read<Record<string, unknown>>(assetId, "original");
    expect(meta.ok && meta.value).toMatchObject({
      model,
      download_url: `${baseURL}/files/out.mp3`,
    });
    expect(engine.jobs.pending.read(assetId)).toMatchObject({ ok: true, value: null });
    const usage = engine.usage.recent(10).find((entry) => entry.artifactId === assetId);
    expect(usage).toMatchObject({ provider: "kie", model: apiModel, activity: "audio", basis: "estimated", warnings: [] });
    expect(usage?.costUsd).toBeCloseTo(0.06, 9);
  });
});
