import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEngine, type Engine, type UsageEntry, type UsageInput } from "videobook-engine";
import { bookUsageDef } from "./book-usage.js";
import { getAllToolDefs } from "./index.js";

const RUN = "01990000-0000-7000-8000-0000000000aa";
const CELL = "01990000-0000-7000-8000-0000000000bb";
const OTHER_CELL = "01990000-0000-7000-8000-0000000000cc";

describe("usage cost by notebook cell, run and job", () => {
  let rootDir: string;
  let engine: Engine;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "usage-cost-scopes-"));
    engine = createEngine({ rootDir, initialBookName: "usage-scopes", durableWrites: false });
    await engine.ready;
  });

  afterEach(async () => {
    engine.close();
    await rm(rootDir, { recursive: true, force: true });
  });

  function record(input: UsageInput): void {
    const written = engine.usage.record(input);
    if (!written.ok) throw new Error(written.error.message);
  }

  async function usage(args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const result = await bookUsageDef(engine).handler({ book_id: engine.book.get().bookId, ...args });
    return JSON.parse(result.content[0]!.text!) as Record<string, unknown>;
  }

  function seedRun(): void {
    record({ id: "a", provider: "machgen", model: "Seedance-2.5", activity: "video", status: "completed", basis: "reported", actualBasis: "stated", costUsd: 0.4, estimateUsd: 0.45, cellId: CELL, runId: RUN, createdAt: 1 });
    record({ id: "b", provider: "openai", model: "gpt-5.6", activity: "chat", status: "completed", basis: "estimated", actualBasis: "derived", costUsd: 0.41, estimateUsd: 0.42, inputTokens: 1200, outputTokens: 300, tokenBased: true, cellId: CELL, runId: RUN, createdAt: 2 });
    record({ id: "c", provider: "wavespeed", model: "runwayml/aleph-2", activity: "video", status: "pending", basis: "estimated", costUsd: 1.85, estimateUsd: 1.85, cellId: OTHER_CELL, runId: RUN, createdAt: 3 });
    record({ id: "d", provider: "openai", model: "gpt-5.6", activity: "chat", status: "completed", basis: "estimated", actualBasis: "derived", costUsd: 0.01, estimateUsd: 0.01, inputTokens: 10, outputTokens: 5, tokenBased: true, createdAt: 4 });
  }

  it("adds a cell's and a run's quoted estimates, actuals and calls beside the book totals", async () => {
    seedRun();
    const scoped = await usage({ scope: { cell_id: CELL, run_id: RUN } });
    expect(scoped.rollup).toMatchObject({ count: 4, pendingCount: 1, unsettled: 1, pendingEstimateUsd: 1.85 });
    expect(scoped.cell).toMatchObject({ id: CELL, totals: { count: 2, unsettled: 0, pendingCount: 0 } });
    const cell = scoped.cell as { totals: { actualUsd: number; settledEstimateUsd: number }; calls: UsageEntry[] };
    expect(cell.totals.actualUsd).toBeCloseTo(0.81, 9);
    expect(cell.totals.settledEstimateUsd).toBeCloseTo(0.87, 9);
    expect(cell.calls.map((call) => [call.id, call.actualBasis, call.estimateUsd])).toEqual([["a", "stated", 0.45], ["b", "derived", 0.42]]);
    const run = scoped.run as { id: string; totals: Record<string, number>; calls: UsageEntry[] };
    expect(run.id).toBe(RUN);
    expect(run.totals).toMatchObject({ count: 3, unsettled: 1, pendingCount: 1, pendingEstimateUsd: 1.85 });
    expect(run.calls.map((call) => call.id)).toEqual(["a", "b", "c"]);
    const book = await usage();
    expect(book).not.toHaveProperty("cell");
    expect(book).not.toHaveProperty("run");
    expect(book.recent).toHaveLength(4);
  });

  it("includes provider labels, model labels, billing modes, and Apicity rates in get_book_usage", async () => {
    record({ id: "openai-chat", provider: "openai", model: "gpt-6.3-astra", activity: "chat", status: "completed", basis: "estimated", costUsd: 0.02, inputTokens: 1000, outputTokens: 300, tokenBased: true, createdAt: 1 });
    record({ id: "kie-chat", provider: "kie", model: "gpt-6-3-astra", activity: "chat", status: "completed", basis: "estimated", costUsd: 0.006, inputTokens: 1000, outputTokens: 300, tokenBased: true, createdAt: 2 });
    record({ id: "gemini-chat", provider: "gemini", model: "gemini-4-neon", activity: "analysis", status: "completed", basis: "unknown", inputTokens: 1000, outputTokens: 200, tokenBased: true, createdAt: 3 });
    record({ id: "flow2api-img", provider: "flow2api", model: "nano-banana-3", activity: "images", status: "completed", basis: "free", costUsd: 0, createdAt: 4 });
    record({ id: "fal-dynamic", provider: "fal", model: "fal-ai/flux-2-flex", activity: "images", status: "completed", basis: "estimated", costUsd: 0.21, createdAt: 5 });
    record({ id: "fal-static", provider: "fal", model: "fal-ai/nano-banana", activity: "images", status: "completed", basis: "estimated", costUsd: 0.04, createdAt: 6 });

    const report = await usage();
    const models = report.models as Record<string, Record<string, unknown>>;
    expect(models["openai:gpt-6.3-astra"]).toMatchObject({
      providerLabel: "OpenAI",
      modelLabel: "GPT-6.3 Astra",
      billing: "plan-credits",
      rate: { kind: "tokens", inputUsdPerMillion: 8, outputUsdPerMillion: 40, cacheReadUsdPerMillion: 0.4 },
      allowance: { summary: expect.stringContaining("ChatGPT Pro") },
    });
    expect(models["kie:gpt-6-3-astra"]).toMatchObject({
      providerLabel: "Kie",
      modelLabel: "GPT-6.3 Astra",
      billing: "paid",
      rate: { kind: "tokens", inputUsdPerMillion: 2.4, outputUsdPerMillion: 12, cacheReadUsdPerMillion: 0.12 },
      allowance: null,
    });
    expect(models["gemini:gemini-4-neon"]).toMatchObject({
      providerLabel: "Google AI Studio",
      modelLabel: "Gemini 4 Neon",
      billing: "plan-credits",
      rate: { kind: "tokens", inputUsdPerMillion: 3, outputUsdPerMillion: 15, cacheReadUsdPerMillion: 0.15 },
      allowance: { summary: expect.stringContaining("Google AI Pro") },
    });
    expect(models["flow2api:nano-banana-3"]).toMatchObject({
      providerLabel: "Flow2API",
      modelLabel: "Nano Banana 3",
      billing: "plan",
      rate: null,
      allowance: null,
    });
    expect(models["fal:fal-ai/flux-2-flex"]).toMatchObject({
      providerLabel: "FAL",
      modelLabel: "Flux 2 Flex",
      billing: "paid",
      rate: { kind: "dynamic" },
    });
    expect(models["fal:fal-ai/nano-banana"]).toMatchObject({
      providerLabel: "FAL",
      modelLabel: "Nano Banana",
      billing: "paid",
      rate: { kind: "perUnit", unit: "images", minUsd: 0.0398, maxUsd: 0.0398 },
    });
  });

  it("splits a cell's totals by run so each take carries its own cost", async () => {
    seedRun();
    record({ id: "e", provider: "kie", model: "bytedance/seedance-2-5", activity: "video", status: "pending", basis: "estimated", costUsd: 1.71, estimateUsd: 1.71, cellId: CELL, runId: "run-later", createdAt: 5 });
    const scoped = await usage({ scope: { cell_id: CELL, run_id: RUN } });
    const cell = scoped.cell as { runs: Array<{ id: string; count: number; actualUsd: number; pendingCount: number; pendingEstimateUsd: number }> };
    expect(cell.runs.map((run) => run.id)).toEqual([RUN, "run-later"].sort());
    const settled = cell.runs.find((run) => run.id === RUN)!;
    expect(settled).toMatchObject({ count: 2, pendingCount: 0 });
    expect(settled.actualUsd).toBeCloseTo(0.81, 9);
    expect(cell.runs.find((run) => run.id === "run-later")).toMatchObject({ count: 1, pendingCount: 1, pendingEstimateUsd: 1.71 });
    expect(scoped.run).not.toHaveProperty("runs");
  });

  it("lists each job with the usage its own calls recorded", async () => {
    const generating = engine.jobs.queue.enqueue({ type: "generate_media", payload: { type: "generate_media" } }).job;
    const waveform = engine.jobs.queue.enqueue({ type: "extract_waveform", payload: { type: "extract_waveform" } }).job;
    record({ id: "a", provider: "openai", model: "gpt-5.6", activity: "chat", status: "completed", basis: "estimated", actualBasis: "derived", costUsd: 0.41, estimateUsd: 0.42, inputTokens: 1200, outputTokens: 300, tokenBased: true, jobId: generating.operationId });
    record({ id: "b", provider: "wavespeed", model: "runwayml/aleph-2", activity: "video", status: "pending", basis: "estimated", costUsd: 1.85, estimateUsd: 1.85, jobId: generating.operationId });
    record({ id: "c", provider: "fal", model: "minimax/h3-max/extend-video", activity: "video", status: "failed", basis: "free", costUsd: 0, units: 0, unit: "billable-units", actualBasis: "derived", warnings: ["fal answered HTTP 422 and billed 0 units: video_url: File size exceeds 52428800 bytes"], jobId: generating.operationId });
    const listJobs = getAllToolDefs(engine).find((definition) => definition.name === "list_jobs")!;
    const listed = JSON.parse((await listJobs.handler({ book_id: engine.book.get().bookId })).content[0]!.text!) as Array<{ id: number; usage?: Record<string, unknown>; notBilledCalls?: UsageEntry[] }>;
    const job = listed.find((candidate) => candidate.id === generating.id);
    expect(job?.usage).toMatchObject({
      id: generating.operationId, count: 3, pendingCount: 1, unsettled: 1, actualUsd: 0.41, settledEstimateUsd: 0.42, pendingEstimateUsd: 1.85,
    });
    expect(job?.notBilledCalls?.map((call) => [call.id, call.warnings])).toEqual([["c", ["fal answered HTTP 422 and billed 0 units: video_url: File size exceeds 52428800 bytes"]]]);
    expect(listed.find((candidate) => candidate.id === waveform.id)).not.toHaveProperty("usage");
    expect(listed.find((candidate) => candidate.id === waveform.id)).not.toHaveProperty("notBilledCalls");
  });
});
