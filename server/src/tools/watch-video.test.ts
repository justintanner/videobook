import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import type { Engine } from "videobook-engine";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createEngineForTest } from "../engine.js";
import { runFfmpeg } from "../ffmpeg.js";
import { startLiveTestServer } from "../live-session-test-server.js";
import type { LiveTestScript, LiveTestServer } from "../live-session-test-server.js";
import { DEFAULT_LIVE_REVIEW_QUESTION, liveReviewAsk } from "../live-video-review.js";
import { configureProviderEndpoints } from "../media/endpoints.js";
import { toolSpendsMoney } from "../paid-tools.js";
import { waitForBookQueuesIdleForTests } from "../queue.js";
import { testBudget } from "../test-budget.js";
import { createTestClient } from "../test-client.js";
import { LIVE_REVIEW } from "../vision-components.js";

type WatchAnswer = {
  asset_id: string;
  status: "completed" | "cached";
  model: string;
  question: string;
  start_seconds: number;
  duration_seconds: number;
  answer: string;
  heard?: string;
  billed_seconds: number;
  cost_usd: number | null;
  reading: string;
};

const SCRIPT: LiveTestScript = { answer: ["Shot one: ", "lips match. ", "Shot two: they do not."], heard: "la la la", billedSeconds: 21 };

function text(result: { content?: unknown }): string {
  return (result.content as Array<{ text: string }>)[0]!.text;
}

describe("watch_video tool", () => {
  let dir = "";
  let client: Client;
  let engine: Engine;
  let bookId = "";
  let clip = "";
  let longClip = "";
  let live: LiveTestServer;
  let restoreEndpoints: () => void;
  let savedKey: string | undefined;

  async function addAsset(kind: "video" | "image", label: string, filename: string, fixture: string): Promise<string> {
    const asset = await engine.artifacts.create(kind, label);
    if (!asset.ok) throw new Error(asset.error.message);
    const written = await engine.files.write(asset.value.artifactId, filename, await readFile(fixture));
    if (!written.ok) throw new Error(written.error.message);
    await waitForBookQueuesIdleForTests();
    return asset.value.artifactId;
  }

  async function watch(args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
    const result = await client.callTool({ name: "watch_video", arguments: { book_id: bookId, ...args } });
    return { isError: result.isError === true, text: text(result) };
  }

  async function watched(args: Record<string, unknown>): Promise<WatchAnswer> {
    const result = await watch(args);
    expect(result.isError, result.text).toBe(false);
    return JSON.parse(result.text) as WatchAnswer;
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "videobook-watch-video-"));
    clip = join(dir, "clip.mp4");
    longClip = join(dir, "long.mp4");
    await runFfmpeg([
      "-y", "-f", "lavfi", "-i", "testsrc=size=320x568:rate=24:duration=3", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=3",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", clip,
    ]);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=black:size=160x90:rate=2:duration=200", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-an", longClip]);
    engine = createEngineForTest(dir);
    bookId = engine.book.get().bookId;
    client = await createTestClient(dir);
  }, testBudget(90_000));

  beforeEach(async () => {
    live = await startLiveTestServer(SCRIPT);
    restoreEndpoints = configureProviderEndpoints({ openaiBaseURL: live.baseURL });
    savedKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "offline-live-key";
  });

  afterEach(async () => {
    await waitForBookQueuesIdleForTests();
    restoreEndpoints();
    await live.close();
    if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = savedKey;
  });

  afterAll(async () => {
    await client?.close();
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("spends money and says what it costs", async () => {
    expect(toolSpendsMoney("watch_video")).toBe(true);
    const tool = (await client.listTools()).tools.find((entry) => entry.name === "watch_video");
    expect(tool?.description).toContain("0.07 USD a minute, about 0.08 USD for a 30 s clip");
    expect(tool?.description).toContain("at most 180 s per call");
  });

  it("plays the part to GPT-Live, returns its answer, records the billed seconds and reuses the answer", async () => {
    const assetId = await addAsset("video", "Take", "original.mp4", clip);
    const first = await watched({ asset_id: assetId, question: "Do the lips match?", start: "0.5s", end: 2.5 });
    expect(first).toMatchObject({
      asset_id: assetId, status: "completed", model: "gpt-live-1.2", question: "Do the lips match?", start_seconds: 0.5, duration_seconds: 2,
      answer: "Shot one: lips match. Shot two: they do not.", heard: "la la la", billed_seconds: 21,
    });
    expect(first.cost_usd).toBeCloseTo(21 * 0.07 / 60, 6);
    expect(first.reading).toContain("an opinion to check");
    const session = live.sessions[0]!;
    expect(session.clientEvents[0]).toMatchObject({ type: "session.instructions.append", content: liveReviewAsk("Do the lips match?") });
    expect(session.videoPacketsAtFirstAsk).toBeGreaterThan(40);

    const usage = engine.usage.find("openai", session.id);
    expect(usage).toMatchObject({ model: "gpt-live-1.2", activity: "analysis", status: "completed", basis: "estimated", artifactId: assetId, units: 21, unit: "seconds", actualBasis: "derived" });
    expect(usage?.costUsd).toBeCloseTo(0.0245, 6);
    expect(usage?.estimateUsd).toBeCloseTo(42 * 0.07 / 60, 6);
    expect((await engine.files.read(assetId, LIVE_REVIEW.sidecar)).ok).toBe(true);

    const again = await watched({ asset_id: `@${assetId}`, question: "Do the lips match?", start: 0.5, end: 2.5 });
    expect(again).toMatchObject({ status: "cached", answer: first.answer, billed_seconds: 21 });
    expect(live.sessions).toHaveLength(1);

    const forced = await watched({ asset_id: assetId, question: "Do the lips match?", start: 0.5, end: 2.5, force: true });
    expect(forced.status).toBe("completed");
    expect(live.sessions).toHaveLength(2);
    expect(engine.usage.find("openai", live.sessions[1]!.id)?.costUsd).toBeCloseTo(0.0245, 6);
  }, testBudget(180_000));

  it("asks the default question about the whole video", async () => {
    const assetId = await addAsset("video", "Whole take", "original.mp4", clip);
    const answer = await watched({ asset_id: assetId });
    expect(answer).toMatchObject({ status: "completed", question: DEFAULT_LIVE_REVIEW_QUESTION, start_seconds: 0 });
    expect(answer.duration_seconds).toBeCloseTo(3, 0);
    expect(live.sessions[0]!.config.instructions).toContain(DEFAULT_LIVE_REVIEW_QUESTION);
  }, testBudget(120_000));

  it("refuses what it cannot watch before any session starts", async () => {
    const imageId = await addAsset("image", "Still", "original.png", clip);
    const longId = await addAsset("video", "Long", "original.mp4", longClip);
    const clipId = await addAsset("video", "Short", "original.mp4", clip);
    expect((await watch({ asset_id: imageId })).text).toContain("watch_video only accepts video assets, got image asset");
    expect((await watch({ asset_id: longId })).text).toContain("watches at most 180 s per call; this part is 200 s. Give start and end to pick a part.");
    expect((await watch({ asset_id: clipId, start: 2, end: 1 })).text).toContain("end (1 s) must be after start (2 s)");
    expect((await watch({ asset_id: clipId, start: 9 })).text).toContain("start must be between 0 and the video's");
    delete process.env.OPENAI_API_KEY;
    const keyless = await watch({ asset_id: clipId });
    expect(keyless).toMatchObject({ isError: true, text: "Watch video failed: OPENAI_API_KEY is not set" });
    expect(live.sessions).toHaveLength(0);
  }, testBudget(120_000));

  it("watches a part of a long video", async () => {
    const longId = await addAsset("video", "Long part", "original.mp4", longClip);
    const answer = await watched({ asset_id: longId, start: "1:00", end: "1:02" });
    expect(answer).toMatchObject({ status: "completed", start_seconds: 60, duration_seconds: 2 });
  }, testBudget(120_000));
});
