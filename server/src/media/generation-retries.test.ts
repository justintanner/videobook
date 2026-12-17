import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import sharp from "sharp";
import type { Engine } from "videobook-engine";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createEngineForTest } from "../engine.js";
import { ProviderRefusalError } from "../provider-refusal.js";
import { waitForJob } from "../queue.js";
import { testBudget } from "../test-budget.js";
import { createTestClient } from "../test-client.js";
import { configureProviderEndpoints } from "./endpoints.js";
import { isTransientProviderFailure, retriesRefusal, submitWithRetries, type FailedAttempt } from "./transient-failure.js";

const ENV_KEYS = ["FLOW2API_API_KEY", "FLOW2API_BASE_URL", "KIE_API_KEY"] as const;
const FLOW_TIMEOUT = "Flow API text request failed: curl: (28) Operation timed out after 90000 milliseconds with 0 bytes received";
const FLOW_REFUSAL = "PUBLIC_ERROR_PROMINENT_PEOPLE_FILTER_FAILED: the request was blocked";

type ScriptedFailure = { status: number; message: string };

type Enqueued = { asset_id: string; job_id: string };

function text(result: { content?: unknown }): string {
  return (result.content as Array<{ text: string }>)[0]!.text;
}

async function drain(request: IncomingMessage): Promise<void> {
  for await (const chunk of request) void chunk;
}

describe("isTransientProviderFailure and retriesRefusal", () => {
  it("calls timeouts, dropped connections and a busy provider passing failures", () => {
    for (const message of [
      `Flow2API omni-1.2-flash failed (500): ${FLOW_TIMEOUT}`,
      "Flow2API request timed out after 1500000ms",
      "Flow2API nano-banana-3 failed (503): No available token",
      "Flow2API omni-1.2-flash failed (500): PUBLIC_ERROR_VIDEO_GENERATION_TIMED_OUT",
      "fetch failed",
      "read ECONNRESET",
      "socket hang up",
    ]) expect(isTransientProviderFailure(new Error(message)), message).toBe(true);
    expect(isTransientProviderFailure(new Error("Upload failed", { cause: new Error("connect ECONNREFUSED 127.0.0.1:9") }))).toBe(true);
  });

  it("does not call a refusal, a bad request or a sign-in failure passing", () => {
    const refusal = new ProviderRefusalError({ message: "Google flagged a possible public figure (timeout wording does not matter)", failCode: "content_policy_violation", categories: [] });
    expect(isTransientProviderFailure(refusal)).toBe(false);
    expect(isTransientProviderFailure(new Error("Generation failed", { cause: refusal }))).toBe(false);
    for (const message of [
      "Flow2API nano-banana-3 failed (400): image_size must be one of 1K, 2K, 4K",
      "Flow2API nano-banana-3 failed (401): User is not authenticated",
      "FLOW2API_API_KEY environment variable is not set",
    ]) expect(isTransientProviderFailure(new Error(message)), message).toBe(false);
  });

  it("allows retries only where an attempt is not charged", () => {
    expect(retriesRefusal("flow2api", 3)).toBeNull();
    expect(retriesRefusal("kie", 0)).toBeNull();
    expect(retriesRefusal("kie", 1)).toContain("With kie a second attempt can be charged again");
  });
});

describe("submitWithRetries", () => {
  it("sends again after a passing failure, records it, and reports the attempts", async () => {
    const failed: FailedAttempt[] = [];
    let calls = 0;
    const result = await submitWithRetries({
      retries: 2,
      delayMs: 5,
      signal: new AbortController().signal,
      submit: async () => {
        calls += 1;
        if (calls < 3) throw new Error(`Flow2API omni-1.2-flash failed (500): ${FLOW_TIMEOUT}`);
        return "video";
      },
      onFailedAttempt: async (attempt) => { failed.push(attempt); },
    });
    expect(result).toEqual({ value: "video", attempts: 3 });
    expect(failed.map((entry) => entry.attempt)).toEqual([1, 2]);
    expect(failed[0]!.error).toContain("Operation timed out");
    expect(Number.isNaN(Date.parse(failed[0]!.failedAt))).toBe(false);
  });

  it("gives up after the retries it was given and says how many attempts it made", async () => {
    let calls = 0;
    const attempt = submitWithRetries({
      retries: 1,
      delayMs: 5,
      signal: new AbortController().signal,
      submit: async () => {
        calls += 1;
        throw new Error("fetch failed");
      },
      onFailedAttempt: async () => undefined,
    });
    await expect(attempt).rejects.toThrow("fetch failed (after 2 attempts)");
    expect(calls).toBe(2);
  });

  it("never sends a refused request again, and keeps the refusal as the error", async () => {
    const refusal = new ProviderRefusalError({ message: "Refused", failCode: "content_policy_violation", categories: [] });
    let calls = 0;
    const attempt = submitWithRetries({
      retries: 3,
      delayMs: 5,
      signal: new AbortController().signal,
      submit: async () => {
        calls += 1;
        throw refusal;
      },
      onFailedAttempt: async () => undefined,
    });
    await expect(attempt).rejects.toBe(refusal);
    expect(calls).toBe(1);
  });

  it("stops waiting when the job is cancelled", async () => {
    const controller = new AbortController();
    const attempt = submitWithRetries({
      retries: 3,
      delayMs: 60_000,
      signal: controller.signal,
      submit: async () => { throw new Error("socket hang up"); },
      onFailedAttempt: async () => { controller.abort(new Error("Cancelled by the user")); },
    });
    await expect(attempt).rejects.toThrow("Cancelled by the user");
  });
});

describe("generate tools with retries against a Flow2API stand-in", () => {
  let server: Server;
  let baseURL = "";
  let png: Buffer;
  let requests = 0;
  let failures: ScriptedFailure[] = [];
  let restoreEndpoints: () => void;
  let savedEnv: Record<string, string | undefined>;
  let root = "";
  let client: Client;
  let engine: Engine;
  let bookId = "";

  async function generate(args: Record<string, unknown>): Promise<Enqueued> {
    const result = await client.callTool({ name: "generate_image", arguments: { book_id: bookId, model: "flow2api:nano-banana-3", prompt: "a red barn", ...args } });
    expect(result.isError, text(result)).toBeFalsy();
    return JSON.parse(text(result)) as Enqueued;
  }

  function jobOf(enqueued: Enqueued): { state: string; result: Record<string, unknown> | null; error: string | null } {
    const [job] = engine.jobs.queue.list({ type: "generate_media", artifactId: enqueued.asset_id });
    return { state: job!.state, result: (job!.result ?? null) as Record<string, unknown> | null, error: job!.error?.message ?? null };
  }

  beforeAll(async () => {
    png = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 40, g: 120, b: 220 } } }).png().toBuffer();
    server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
      await drain(request);
      requests += 1;
      const failure = failures.shift();
      response.writeHead(failure?.status ?? 200, { "Content-Type": "application/json" });
      if (failure) {
        response.end(JSON.stringify({ error: { code: failure.status, message: failure.message, status: "FAILED" } }));
        return;
      }
      response.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ inlineData: { mimeType: "image/png", data: png.toString("base64") } }] } }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, testBudget(30_000));

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(async () => {
    requests = 0;
    failures = [];
    savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
    process.env.FLOW2API_API_KEY = "sk-flow-stub-secret-key";
    process.env.FLOW2API_BASE_URL = baseURL;
    delete process.env.KIE_API_KEY;
    restoreEndpoints = configureProviderEndpoints({ flow2apiBaseURL: baseURL });
    root = await mkdtemp(join(tmpdir(), "videobook-generation-retries-"));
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

  it("sends the request again after a timeout and finishes the image", async () => {
    failures = [{ status: 500, message: FLOW_TIMEOUT }];
    const enqueued = await generate({ retries: 1 });
    await waitForJob(enqueued.job_id, testBudget(60_000));
    expect(requests).toBe(2);
    expect((await engine.files.read(enqueued.asset_id, "original.png")).ok).toBe(true);
    expect(jobOf(enqueued)).toMatchObject({ state: "done", result: { success: true, attempts: 2 } });
    const attempts = await engine.metadata.artifacts.read<{ failed: FailedAttempt[] }>(enqueued.asset_id, "generation-attempts");
    expect(attempts.ok && attempts.value.failed).toMatchObject([{ attempt: 1, error: expect.stringContaining("Operation timed out after 90000 milliseconds") }]);
    const request = await engine.metadata.artifacts.read<{ retries?: number }>(enqueued.asset_id, "generation-request");
    expect(request.ok && request.value.retries).toBe(1);
  }, testBudget(120_000));

  it("tries once by default, as before", async () => {
    failures = [{ status: 500, message: FLOW_TIMEOUT }];
    const enqueued = await generate({});
    await expect(waitForJob(enqueued.job_id, testBudget(60_000))).rejects.toThrow();
    expect(requests).toBe(1);
    expect(jobOf(enqueued).error).toContain("Operation timed out");
    expect(jobOf(enqueued).error).not.toContain("attempts");
  }, testBudget(120_000));

  it("does not send a refused request again", async () => {
    failures = [{ status: 500, message: FLOW_REFUSAL }];
    const enqueued = await generate({ retries: 3 });
    await expect(waitForJob(enqueued.job_id, testBudget(60_000))).rejects.toThrow();
    expect(requests).toBe(1);
    expect(jobOf(enqueued).error).toContain("possible public figure");
  }, testBudget(120_000));

  it("gives up after its retries and says how many attempts were made", async () => {
    failures = [{ status: 500, message: FLOW_TIMEOUT }, { status: 503, message: "No available token" }];
    const enqueued = await generate({ retries: 1 });
    await expect(waitForJob(enqueued.job_id, testBudget(60_000))).rejects.toThrow();
    expect(requests).toBe(2);
    expect(jobOf(enqueued).error).toContain("No available token (after 2 attempts)");
  }, testBudget(120_000));

  it("refuses retries on a provider that charges, before any asset or key check", async () => {
    const assets = engine.artifacts.list().length;
    const result = await client.callTool({ name: "generate_image", arguments: { book_id: bookId, model: "kie:nano-banana-3", prompt: "a red barn", retries: 2 } });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("With kie a second attempt can be charged again, so send it yourself with retry_job.");
    expect(engine.artifacts.list()).toHaveLength(assets);
    expect(requests).toBe(0);
  });
});
