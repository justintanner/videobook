import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import type { Engine } from "videobook-engine";
import { createEngineForTest } from "../engine.js";
import {
  configureProviderPollDriverForTests,
  isProviderPollDriverActive,
  queue,
  resetProviderPollDriverForTests,
  setEngineRoot,
  setProviderPollTickHookForTests,
  stopBookQueue,
} from "../queue.js";
import { KIE_FAIL_PATIENCE_MS, pollPendingProviderTasks } from "./reconcile-project-work.js";
import { testBudget } from "../test-budget.js";

async function seedPendingTask(
  fs: Engine,
  taskType = "gpt_image",
  taskId = "synthetic-provider-task",
  meta: Record<string, unknown> = {},
): Promise<{ assetSlug: string; taskId: string }> {
  const asset = await fs.artifacts.create("img", "poll-seed");
  if (!asset.ok) throw new Error(asset.error.message);

  const lease = await fs.jobs.artifactWork.begin(asset.value.artifactId, {
    kind: "generate",
    ownerKind: "job",
    durationMs: 60_000,
  });
  if (!lease) throw new Error("assetWork.begin failed");

  const written = await fs.jobs.pending.write(
    {
      artifactId: asset.value.artifactId,
      taskId,
      taskType,
      meta: { prompt: "a test image", ...meta },
    },
    lease.ownerId,
  );
  if (!written.ok) throw new Error(written.error.message);
  if (!written.value) throw new Error("pending write lost lease");

  return { assetSlug: asset.value.artifactId, taskId };
}

const KIE_RECORD_INFO_FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "../fixtures/kie-record-info");
const CONNECT_TIMEOUT = "ConnectException: Operation timed out (Connection timed out)";

type RecordInfoBody = { code: number; msg: string; data: Record<string, unknown> };
type RecordInfoFixture = { taskId: string; polls: number; responses: Array<{ at: string; body: RecordInfoBody }> };

async function recordInfoFixture(taskId: string): Promise<RecordInfoFixture> {
  return JSON.parse(await readFile(join(KIE_RECORD_INFO_FIXTURES, `${taskId}.json`), "utf8")) as RecordInfoFixture;
}

async function withKieRecordInfo(
  answer: (taskId: string) => RecordInfoBody,
  run: (baseURL: string) => Promise<void>,
): Promise<void> {
  const server = createServer((request, response) => {
    request.resume();
    const taskId = new URL(request.url ?? "/", "http://127.0.0.1").searchParams.get("taskId") ?? "";
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(answer(taskId)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing HTTP address");
  const previousKey = process.env.KIE_API_KEY;
  process.env.KIE_API_KEY = "local-poll-key";
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    if (previousKey === undefined) delete process.env.KIE_API_KEY;
    else process.env.KIE_API_KEY = previousKey;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function pendingCreatedAt(fs: Engine, assetId: string): number {
  const pending = fs.jobs.pending.read(assetId);
  if (!pending.ok || !pending.value) throw new Error(`No pending task for ${assetId}`);
  return pending.value.createdAt;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withFalQueue(
  respond: (request: IncomingMessage, response: ServerResponse) => void,
  run: (baseURL: string) => Promise<void>,
): Promise<void> {
  const server = createServer((request, response) => {
    request.resume();
    respond(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing HTTP address");
  const previousKey = process.env.FAL_API_KEY;
  process.env.FAL_API_KEY = "local-poll-key";
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    if (previousKey === undefined) delete process.env.FAL_API_KEY;
    else process.env.FAL_API_KEY = previousKey;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function falHttp(code: number, body: unknown, response: ServerResponse): void {
  response.writeHead(code, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

describe("pollPendingProviderTasks", () => {
  let fs: Engine;
  let tempDir: string;
  let bookId: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "vb-poll-provider-"));
    fs = createEngineForTest(tempDir);
    await fs.ready;
    await setEngineRoot(tempDir, fs);
    bookId = fs.book.get().bookId;
  });

  afterEach(async () => {
    resetProviderPollDriverForTests();
    await queue.stop();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("is a no-op when the book has no pending tasks", async () => {
    const result = await pollPendingProviderTasks(fs, bookId);
    expect(result.pending).toEqual([]);
    expect(result.completed).toEqual([]);
    expect(result.failed).toEqual([]);

    const stillPending = await fs.jobs.pending.findAll();
    expect(stillPending.ok).toBe(true);
    if (stillPending.ok) expect(stillPending.value).toEqual([]);
  });

  it.each([
    { endpoint: "minimax/h3-max/insert-video", field: "start_time", message: "Start time must be within the source video", guidance: "" },
    { endpoint: "minimax/h3-max/reframe-video", field: "video_url", message: "Canvas and source_scale leave no area to outpaint",
      guidance: ". Choose a different aspect ratio to expand the surroundings, or use a video editing model to change the existing picture." },
  ])("keeps actionable Fal validation details for $endpoint on the failed artifact", async ({ endpoint, field, message, guidance }) => {
    const { assetSlug } = await seedPendingTask(fs, "fal_media", "invalid-input", { falEndpointId: endpoint });
    const server = createServer((request, response) => {
      request.resume();
      const status = request.url?.endsWith("/status");
      response.writeHead(status ? 200 : 422, { "content-type": "application/json" });
      response.end(JSON.stringify(status ? { status: "COMPLETED" } : {
        detail: [{ loc: ["body", field], msg: message }],
      }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing HTTP address");
    const previousKey = process.env.FAL_API_KEY;
    process.env.FAL_API_KEY = "local-poll-key";
    try {
      const result = await pollPendingProviderTasks(fs, bookId, { falQueueBaseURL: `http://127.0.0.1:${address.port}` });
      const expected = `Fal API error: 422: ${field}: ${message}${guidance}`;
      expect(result.failed[0]?.failMsg).toBe(expected);
      const failure = fs.jobs.failures.read(assetSlug);
      expect(failure.ok && failure.value?.message).toBe(expected);
    } finally {
      if (previousKey === undefined) delete process.env.FAL_API_KEY;
      else process.env.FAL_API_KEY = previousKey;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it.each([
    { phase: "status", code: 429 },
    { phase: "result", code: 429 },
  ])("leaves a fal task pending when the $phase poll answers $code", async ({ phase, code }) => {
    const { assetSlug } = await seedPendingTask(fs, "fal_media", "fal-throttled", { falEndpointId: "minimax/h3-max/extend-video" });
    await withFalQueue((request, response) => {
      const isStatus = request.url?.endsWith("/status") ?? false;
      if (phase === "status" && isStatus) {
        falHttp(code, { message: "throttled" }, response);
        return;
      }
      if (phase === "result" && !isStatus) {
        falHttp(code, { message: "throttled" }, response);
        return;
      }
      falHttp(200, { status: "COMPLETED" }, response);
    }, async (baseURL) => {
      const result = await pollPendingProviderTasks(fs, bookId, { falQueueBaseURL: baseURL });
      expect(result.completed).toEqual([]);
      expect(result.failed).toEqual([expect.objectContaining({ assetId: assetSlug, failMsg: `Fal API error: ${code}` })]);
      expect(fs.jobs.pending.read(assetSlug)).toMatchObject({ ok: true, value: expect.objectContaining({ taskId: "fal-throttled" }) });
      expect(fs.jobs.failures.read(assetSlug)).toMatchObject({ ok: true, value: null });
    });
  });

  it.each([
    { phase: "status", code: 400 },
    { phase: "result", code: 404 },
  ])("fails a fal task when the $phase poll answers $code", async ({ phase, code }) => {
    const { assetSlug } = await seedPendingTask(fs, "fal_media", "fal-rejected", { falEndpointId: "minimax/h3-max/extend-video" });
    await withFalQueue((request, response) => {
      const isStatus = request.url?.endsWith("/status") ?? false;
      if ((phase === "status" && isStatus) || (phase === "result" && !isStatus)) {
        falHttp(code, { message: "rejected" }, response);
        return;
      }
      falHttp(200, { status: "COMPLETED" }, response);
    }, async (baseURL) => {
      const result = await pollPendingProviderTasks(fs, bookId, { falQueueBaseURL: baseURL });
      const expected = `Fal API error: ${code}`;
      expect(result.failed).toEqual([expect.objectContaining({ assetId: assetSlug, failMsg: expected })]);
      expect(fs.jobs.pending.read(assetSlug)).toMatchObject({ ok: true, value: null });
      const failure = fs.jobs.failures.read(assetSlug);
      expect(failure.ok && failure.value?.message).toBe(expected);
    });
  });

  it("polls a throttled fal result again on the next reconcile pass", async () => {
    const { assetSlug } = await seedPendingTask(fs, "fal_media", "fal-retry", { falEndpointId: "minimax/h3-max/extend-video" });
    let resultCode = 429;
    await withFalQueue((request, response) => {
      if (request.url?.endsWith("/status")) {
        falHttp(200, { status: "COMPLETED" }, response);
        return;
      }
      falHttp(resultCode, { detail: [{ loc: ["body", "video_url"], msg: "Invalid video" }] }, response);
    }, async (baseURL) => {
      const throttled = await pollPendingProviderTasks(fs, bookId, { falQueueBaseURL: baseURL });
      expect(throttled.failed).toEqual([expect.objectContaining({ assetId: assetSlug, failMsg: expect.stringContaining("Fal API error: 429") })]);
      expect(fs.jobs.pending.read(assetSlug)).toMatchObject({ ok: true, value: expect.objectContaining({ taskId: "fal-retry" }) });
      expect(fs.jobs.failures.read(assetSlug)).toMatchObject({ ok: true, value: null });

      resultCode = 422;
      const rejected = await pollPendingProviderTasks(fs, bookId, { falQueueBaseURL: baseURL });
      const expected = "Fal API error: 422: video_url: Invalid video";
      expect(rejected.failed).toEqual([expect.objectContaining({ assetId: assetSlug, failMsg: expected })]);
      expect(fs.jobs.pending.read(assetSlug)).toMatchObject({ ok: true, value: null });
      const failure = fs.jobs.failures.read(assetSlug);
      expect(failure.ok && failure.value?.message).toBe(expected);
    });
  });

  it.each([
    { taskType: "media_removed", meta: {} },
    { taskType: "seedance2_video", meta: { model: "retired:video-model" } },
    { taskType: "googleflow_media", meta: { model: "googleflow:omni-flash-1.2", apiModel: "omni-flash-1.2" } },
    { taskType: "googleflow_media", meta: {} },
  ])("does not poll unsupported $taskType records through Kie", async ({ taskType, meta }) => {
    const { assetSlug } = await seedPendingTask(fs, taskType, "unsupported-task", meta);
    let requests = 0;
    const server = createServer((request, response) => {
      requests += 1;
      request.resume();
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: 200, data: { taskId: "unsupported-task", state: "waiting" } }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing HTTP address");
    const previousKey = process.env.KIE_API_KEY;
    process.env.KIE_API_KEY = "local-poll-key";
    try {
      const result = await pollPendingProviderTasks(fs, bookId, { kieBaseURL: `http://127.0.0.1:${address.port}` });
      expect(requests).toBe(0);
      expect(result.completed).toEqual([]);
      expect(result.failed).toEqual([]);
      const pending = fs.jobs.pending.read(assetSlug);
      expect(pending.ok && pending.value?.taskId).toBe("unsupported-task");
    } finally {
      if (previousKey === undefined) delete process.env.KIE_API_KEY;
      else process.env.KIE_API_KEY = previousKey;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("ages out stale non-completing tasks via injectable timeout", async () => {
    const { assetSlug } = await seedPendingTask(fs);
    const before = await fs.jobs.pending.findAll();
    expect(before.ok).toBe(true);
    if (!before.ok) return;
    expect(before.value).toHaveLength(1);

    const result = await pollPendingProviderTasks(fs, bookId, {
      timeoutMs: 1_000,
      nowMs: Date.now() + 60_000,
    });

    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.assetId).toBe(assetSlug);
    expect(result.failed[0]?.failMsg).toMatch(/timed out/i);
    expect(result.pending).toEqual([]);
    expect(result.completed).toEqual([]);

    const after = await fs.jobs.pending.findAll();
    expect(after.ok).toBe(true);
    if (after.ok) expect(after.value).toEqual([]);
  });

  it.each([
    { taskId: "c59a5d14db265d5ca1c42c99f638af30", taskType: "isolate_vocals", meta: {} },
    { taskId: "213d43371b777336386dbbc39905bf98", taskType: "isolate_vocals", meta: {} },
    { taskId: "ca3ab6abab0f7a350c4d6aed75f25bca", taskType: "media_kie", meta: { model: "kie:infinitalk/from-audio" } },
  ])("fails Kie task $taskId with Kie's message once it has answered fail 500 without a completeTime for two minutes", async ({ taskId, taskType, meta }) => {
    const fixture = await recordInfoFixture(taskId);
    const [waiting, firstFail, lastFail] = fixture.responses;
    expect([waiting.body.data.state, firstFail.body.data.state, lastFail.body.data.state]).toEqual(["waiting", "fail", "fail"]);
    expect(firstFail.body.data).toMatchObject({ failCode: "500", failMsg: CONNECT_TIMEOUT, completeTime: null });
    const { assetSlug } = await seedPendingTask(fs, taskType, taskId, meta);
    const createdAt = pendingCreatedAt(fs, assetSlug);
    const at = (iso: string) => createdAt + Date.parse(iso) - Date.parse(waiting.at);
    let body = waiting.body;
    await withKieRecordInfo(() => body, async (kieBaseURL) => {
      const waited = await pollPendingProviderTasks(fs, bookId, { kieBaseURL, nowMs: at(waiting.at) });
      expect(waited.pending).toEqual([expect.objectContaining({ assetId: assetSlug, state: "waiting" })]);

      body = firstFail.body;
      const failedAt = at(firstFail.at);
      const firstAnswer = await pollPendingProviderTasks(fs, bookId, { kieBaseURL, nowMs: failedAt });
      expect(firstAnswer.pending).toEqual([expect.objectContaining({ assetId: assetSlug, state: "fail" })]);
      expect(firstAnswer.failed).toEqual([]);
      const patient = await pollPendingProviderTasks(fs, bookId, { kieBaseURL, nowMs: failedAt + KIE_FAIL_PATIENCE_MS - 1_000 });
      expect(patient.failed).toEqual([]);
      expect(fs.jobs.pending.read(assetSlug)).toMatchObject({ ok: true, value: expect.objectContaining({ taskId }) });

      body = lastFail.body;
      const settled = await pollPendingProviderTasks(fs, bookId, { kieBaseURL, nowMs: failedAt + KIE_FAIL_PATIENCE_MS });
      expect(settled.pending).toEqual([]);
      expect(settled.failed).toEqual([expect.objectContaining({ assetId: assetSlug, failMsg: CONNECT_TIMEOUT })]);
      expect(failedAt + KIE_FAIL_PATIENCE_MS).toBeLessThan(at(lastFail.at) - 25 * 60_000);
    });
    expect(fs.jobs.pending.read(assetSlug)).toMatchObject({ ok: true, value: null });
    expect(fs.jobs.failures.read(assetSlug)).toMatchObject({ ok: true, value: expect.objectContaining({ message: CONNECT_TIMEOUT, failCode: "500" }) });
  });

  it("puts Kie's last fail answer, not 'without reaching success or fail state', into the 30-minute timeout error", async () => {
    const fixture = await recordInfoFixture("ca3ab6abab0f7a350c4d6aed75f25bca");
    const failBody = fixture.responses[1].body;
    const waitingBody = fixture.responses[0].body;
    const failing = await seedPendingTask(fs, "media_kie", fixture.taskId, { model: "kie:infinitalk/from-audio" });
    const waiting = await seedPendingTask(fs, "media_kie", "kie-still-waiting", { model: "kie:infinitalk/from-audio" });
    const createdAt = Math.max(pendingCreatedAt(fs, failing.assetSlug), pendingCreatedAt(fs, waiting.assetSlug));
    let failNow = false;
    await withKieRecordInfo((taskId) => taskId === fixture.taskId && failNow
      ? failBody
      : { ...waitingBody, data: { ...waitingBody.data, taskId } }, async (kieBaseURL) => {
      const early = await pollPendingProviderTasks(fs, bookId, { kieBaseURL, nowMs: createdAt + 20 * 60_000 });
      expect(early.failed).toEqual([]);
      failNow = true;
      const lateFail = await pollPendingProviderTasks(fs, bookId, { kieBaseURL, nowMs: createdAt + 29.4 * 60_000 });
      expect(lateFail.failed).toEqual([]);
      const expired = await pollPendingProviderTasks(fs, bookId, { kieBaseURL, nowMs: createdAt + 30.6 * 60_000 });
      expect(expired.failed).toEqual(expect.arrayContaining([
        expect.objectContaining({ assetId: failing.assetSlug, failMsg: `Task timed out after 31m; Kie's last answer was fail (500): ${CONNECT_TIMEOUT}` }),
        expect.objectContaining({ assetId: waiting.assetSlug, failMsg: "Task timed out after 31m without reaching success or fail state" }),
      ]));
    });
    expect(fs.jobs.failures.read(failing.assetSlug)).toMatchObject({ ok: true, value: expect.objectContaining({ failCode: "500", message: expect.stringContaining(CONNECT_TIMEOUT) }) });
    expect(fs.jobs.failures.read(waiting.assetSlug)).toMatchObject({ ok: true, value: expect.objectContaining({ message: "Task timed out after 31m without reaching success or fail state" }) });
  });

  it("fails a Kie 500 that carries a completeTime on its first fail answer", async () => {
    const fixture = await recordInfoFixture("95fed3716770b8d6a2e72445fa1d9b4c");
    const failBody = fixture.responses[1].body;
    expect(failBody.data).toMatchObject({ state: "fail", failCode: "500", completeTime: 1797747445316 });
    const { assetSlug } = await seedPendingTask(fs, "media_kie", fixture.taskId, { model: "kie:volcengine/video-to-video-lip-sync" });
    await withKieRecordInfo(() => failBody, async (kieBaseURL) => {
      const result = await pollPendingProviderTasks(fs, bookId, { kieBaseURL });
      expect(result.failed).toEqual([expect.objectContaining({ assetId: assetSlug, failMsg: "The server is busy, please try again later" })]);
    });
    expect(fs.jobs.failures.read(assetSlug)).toMatchObject({ ok: true, value: expect.objectContaining({ message: "The server is busy, please try again later", failCode: "500" }) });
  });

  it("treats a Kie state of failed like fail", async () => {
    const { assetSlug } = await seedPendingTask(fs, "media_kie", "kie-failed-state", { model: "kie:infinitalk/from-audio" });
    await withKieRecordInfo((taskId) => ({ code: 200, msg: "success", data: { taskId, state: "failed", failCode: "422", failMsg: "Invalid audio" } }), async (kieBaseURL) => {
      const result = await pollPendingProviderTasks(fs, bookId, { kieBaseURL });
      expect(result.failed).toEqual([expect.objectContaining({ assetId: assetSlug, failMsg: "Invalid audio" })]);
    });
    expect(fs.jobs.pending.read(assetSlug)).toMatchObject({ ok: true, value: null });
  });

  it("driver ticks poller when pending rows exist and stopBookQueue halts it", async () => {
    configureProviderPollDriverForTests({
      intervalMs: 50,
      timeoutMs: 1,
    });
    // Restart runner so the timer picks up the short interval
    await stopBookQueue(bookId);
    await setEngineRoot(tempDir, fs);

    expect(isProviderPollDriverActive(bookId)).toBe(true);

    let ticks = 0;
    setProviderPollTickHookForTests(() => {
      ticks += 1;
    });

    await seedPendingTask(fs, "gpt_image", "driver-lifecycle-task");
    // Allow createdAt to exceed 1ms timeout, then wait for at least one tick
    await sleep(120);

    const deadline = Date.now() + testBudget(3_000);
    while (Date.now() < deadline) {
      const pending = await fs.jobs.pending.findAll();
      if (pending.ok && pending.value.length === 0 && ticks >= 1) break;
      await sleep(40);
    }

    expect(ticks).toBeGreaterThanOrEqual(1);
    const agedOut = await fs.jobs.pending.findAll();
    expect(agedOut.ok).toBe(true);
    if (agedOut.ok) expect(agedOut.value).toEqual([]);

    const ticksAtStop = ticks;
    await stopBookQueue(bookId);
    expect(isProviderPollDriverActive(bookId)).toBe(false);

    await sleep(200);
    expect(ticks).toBe(ticksAtStop);
  });

  it("settles a Seedance task when recordInfo reports success outside a job", async () => {
    const { assetSlug } = await seedPendingTask(fs, "seedance2_video", "seedance-task");
    fs.usage.record({
      id: "seedance-poll", provider: "kie", model: "bytedance/seedance-2-5", activity: "video",
      status: "pending", basis: "estimated", costUsd: 5.7, units: 10, unit: "seconds",
      externalId: "seedance-task", artifactId: assetSlug, tokenBased: false,
    });
    const server: Server = createServer((request, response) => {
      request.resume();
      request.on("end", () => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({
          code: 200,
          data: {
            taskId: "seedance-task",
            state: "success",
            resultJson: JSON.stringify({ resultUrls: ["https://example.test/clip.mp4"] }),
          },
        }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing HTTP address");
    const previousKey = process.env.KIE_API_KEY;
    process.env.KIE_API_KEY = "local-poll-key";
    try {
      const result = await pollPendingProviderTasks(fs, bookId, { kieBaseURL: `http://127.0.0.1:${address.port}` });
      expect(result.completed.map((entry) => entry.assetId)).toEqual([assetSlug]);
      expect(fs.usage.find("kie", "seedance-task")?.status).toBe("completed");
      expect(fs.usage.summary().totals).toMatchObject({ pendingCount: 0, estimatedUsd: 5.7 });
    } finally {
      if (previousKey === undefined) delete process.env.KIE_API_KEY;
      else process.env.KIE_API_KEY = previousKey;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
