import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Client } from "@modelcontextprotocol/client";
import type { CostEstimate } from "@apicity/cost";
import type { Engine } from "videobook-engine";
import { createTestClient } from "../test-client.js";
import { createEngineForTest } from "../engine.js";
import { LIGHTNING_SCENE_MODEL } from "../lightning-defaults.js";
import { queue } from "../queue.js";
import { forecastLanguageCall, forecastMessagesCall } from "../cost.js";

type TextContent = Array<{ type: string; text: string }>;

interface EstimatePayload {
  estimate: CostEstimate;
  per_call: Array<{ tool_name: string; estimate: CostEstimate }>;
}

function parse(result: { content: unknown }): EstimatePayload {
  const content = result.content as TextContent;
  return JSON.parse(content[0]!.text) as EstimatePayload;
}

describe("estimate_cost tool", () => {
  let client: Client;
  let tempDir: string;

  beforeAll(async () => {
    await queue.start();
  });

  afterAll(async () => {
    await queue.stop();
  });

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videocity-estimate-cost-test-"));
    client = await createTestClient(tempDir);
  });

  afterEach(async () => {
    await client?.close();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  async function estimate(calls: Array<{ tool_name: string; input: Record<string, unknown> }>): Promise<EstimatePayload> {
    return parse(await client.callTool({ name: "estimate_cost", arguments: { calls } }));
  }

  async function videoWithDuration(engine: Engine, duration: number): Promise<string> {
    const asset = await engine.artifacts.create("video", `reference-${duration}`);
    if (!asset.ok) throw new Error(asset.error.message);
    await engine.metadata.artifacts.write(asset.value.artifactId, "original", { duration });
    return `@${asset.value.artifactId}`;
  }

  it("returns a $0 estimate with a warning for an unmapped tool or unknown model", async () => {
    const payload = await estimate([
      { tool_name: "this_tool_does_not_exist", input: {} },
      { tool_name: "generate_video", input: { model: "kie:not-a-model", prompt: "x" } },
    ]);
    expect(payload.estimate.usd).toBe(0);
    expect(payload.per_call[0]!.estimate.warnings.join(" ")).toContain("no cost adapter registered");
    expect(payload.per_call[1]!.estimate.warnings.join(" ")).toContain("unknown model");
  });

  it("quotes MachGen Seedance 2.5 at the selected 2160p rate before generation", async () => {
    const source = await videoWithDuration(createEngineForTest(tempDir), 4);
    const input = { model: "machgen:Seedance-2.5", prompt: "pan", options: { resolution: "2160p", duration: 5 } };
    const payload = await estimate([
      { tool_name: "generate_video", input },
      { tool_name: "generate_video", input: { ...input, refs: { video: [source] } } },
    ]);
    expect(payload.estimate.warnings).toEqual([]);
    expect(payload.per_call[0]!.estimate.usd).toBeCloseTo(5 * 0.913680, 9);
    expect(payload.per_call[1]!.estimate.usd).toBeCloseTo((5 + 4) * 0.563760, 9);
  });

  it("validates edit source duration and bills source-length output", async () => {
    const engine = createEngineForTest(tempDir);
    for (const duration of [3.99, 4, 8, 30, 30.01]) {
      const source = await videoWithDuration(engine, duration);
      const payload = await estimate([{ tool_name: "generate_video", input: {
        model: "kie:bytedance/seedance-2-5", prompt: "edit", mode: "v2v", refs: { video: [source] },
        options: { duration: 13, aspect_ratio: "9:16" },
      } }]);
      if (duration >= 4 && duration <= 30) {
        expect(payload.estimate.warnings).toEqual([]);
        expect(payload.estimate.breakdown.units).toBe(duration * 2);
      } else {
        expect(payload.estimate.warnings.join(" ")).toContain("between 4 and 30 seconds");
      }
    }
    const unknown = await estimate([{ tool_name: "generate_video", input: {
      model: "kie:bytedance/seedance-2-5", prompt: "edit", mode: "v2v", refs: { video: ["https://example.test/source.mp4"] },
    } }]);
    expect(unknown.estimate.warnings.join(" ")).toContain("known duration");
  });

  it("prices a per-second video model from its duration option", async () => {
    const five = await estimate([{ tool_name: "generate_video", input: { model: "kie:bytedance/seedance-2-5", prompt: "x", options: { duration: 5, resolution: "720p" } } }]);
    const ten = await estimate([{ tool_name: "generate_video", input: { model: "kie:bytedance/seedance-2-5", prompt: "x", options: { duration: 10, resolution: "720p" } } }]);
    expect(five.estimate.warnings).toEqual([]);
    expect(five.estimate.breakdown.units).toBe(5);
    expect(ten.estimate.usd).toBeCloseTo(five.estimate.usd * 2, 6);
  });

  it("uses catalog defaults when options are omitted", async () => {
    const payload = await estimate([{ tool_name: "generate_video", input: { model: "kie:bytedance/seedance-2-5", prompt: "x" } }]);
    expect(payload.estimate.breakdown.units).toBe(12);
    expect(payload.estimate.usd).toBeGreaterThan(0);
  });

  it("includes every reference video's duration in reference pricing", async () => {
    const engine = createEngineForTest(tempDir);
    const refs = [await videoWithDuration(engine, 3), await videoWithDuration(engine, 7)];
    const payload = await estimate([{
      tool_name: "generate_video",
      input: {
        book_id: engine.book.get().bookId,
        model: "kie:bytedance/seedance-2-5",
        prompt: "x",
        mode: "r2v",
        refs: { video: refs },
        options: { duration: 5, resolution: "1080p" },
      },
    }]);
    expect(payload.estimate.warnings).toEqual([]);
    expect(payload.estimate.breakdown.units).toBe(15);
  });

  it("reports unavailable reference-video pricing when the source duration is unknown", async () => {
    const payload = await estimate([{
      tool_name: "generate_video",
      input: { model: "kie:bytedance/seedance-2-5", prompt: "x", mode: "r2v", refs: { video: ["https://example.test/source.mp4"] }, options: { duration: 5 } },
    }]);
    expect(payload.estimate.usd).toBe(0);
    expect(payload.estimate.warnings.join(" ")).toContain("inputDurationSeconds");
  });

  it("bills an input-length model from its source video's duration", async () => {
    const engine = createEngineForTest(tempDir);
    const motion = await videoWithDuration(engine, 30);
    const image = await engine.artifacts.create("img", "character");
    if (!image.ok) throw new Error(image.error.message);
    const payload = await estimate([{
      tool_name: "generate_video",
      input: {
        book_id: engine.book.get().bookId,
        model: "kie:kling-3.0/motion-control",
        prompt: "dance",
        refs: { image: [image.value.artifactId], video: [motion] },
      },
    }]);
    expect(payload.estimate.breakdown.units).toBe(30);
    expect(payload.estimate.usd).toBeGreaterThan(0);
  });

  it("bills lip sync from its audio, which the output follows, rather than its source video", async () => {
    const engine = createEngineForTest(tempDir);
    const video = await videoWithDuration(engine, 30);
    const audio = await engine.artifacts.create("audio", "voice");
    if (!audio.ok) throw new Error(audio.error.message);
    await engine.metadata.artifacts.write(audio.value.artifactId, "original", { duration: 12 });
    const payload = await estimate([{
      tool_name: "generate_video",
      input: {
        book_id: engine.book.get().bookId,
        model: "kie:volcengine/video-to-video-lip-sync",
        refs: { video: [video], audio: [`@${audio.value.artifactId}`] },
        options: { mode: "lite" },
      },
    }]);
    expect(payload.estimate.warnings).toEqual([]);
    expect(payload.estimate.breakdown.units).toBe(12);
    expect(payload.estimate.usd).toBeCloseTo(12 * 0.04);
  });

  it("prices image models on kie and fal", async () => {
    const payload = await estimate([
      { tool_name: "generate_image", input: { model: "kie:nano-banana-2-1", prompt: "a cat" } },
      { tool_name: "generate_image", input: { model: "fal:fal-ai/nano-banana-2", prompt: "a cat" } },
    ]);
    for (const call of payload.per_call) {
      expect(call.estimate.usd).toBeGreaterThan(0);
      expect(call.estimate.warnings).toEqual([]);
    }
    expect(payload.estimate.usd).toBeCloseTo(payload.per_call[0]!.estimate.usd + payload.per_call[1]!.estimate.usd, 6);
  });

  it("quotes Kie Nano Banana 3 defaults at $0.03, Kie Gemini Omni 1.2 Flash 1080p at $0.60, and Vertex NB3 with a token warning", async () => {
    expect(LIGHTNING_SCENE_MODEL).toBe("kie:nano-banana-3");
    const payload = await estimate([
      { tool_name: "generate_image", input: { model: "kie:nano-banana-2-1", prompt: "a cat" } },
      { tool_name: "generate_image", input: { model: LIGHTNING_SCENE_MODEL, prompt: "a cat" } },
      { tool_name: "edit_image_subjects", input: { model: "nano-banana-2-1", prompt: "a cat" } },
      { tool_name: "edit_image_subjects", input: { prompt: "a cat" } },
      { tool_name: "generate_image", input: { model: "google:gemini-nano-banana-3", prompt: "a cat" } },
      { tool_name: "generate_video", input: { model: "kie:google/gemini-omni-flash-1-2", prompt: "a cat" } },
    ]);
    expect(payload.per_call[0]!.estimate).toMatchObject({ usd: 0.03, warnings: [] });
    expect(payload.per_call[1]!.estimate).toMatchObject({ usd: 0.03, warnings: [] });
    expect(payload.per_call[2]!.estimate).toMatchObject({ usd: 0.03, warnings: [] });
    expect(payload.per_call[3]!.estimate).toMatchObject({ usd: 0.03, warnings: [] });
    expect(payload.per_call[4]!.estimate).toMatchObject({ usd: 0, warnings: [expect.stringContaining("gemini-nano-banana-3")] });
    expect(payload.per_call[5]!.estimate).toMatchObject({ usd: expect.closeTo(0.6, 6), warnings: [] });
  });

  it("prices speech by character count", async () => {
    const short = await estimate([{ tool_name: "generate_audio", input: { model: "kie:elevenlabs/text-to-speech-turbo-2-5", prompt: "x".repeat(1000) } }]);
    const long = await estimate([{ tool_name: "generate_audio", input: { model: "kie:elevenlabs/text-to-speech-turbo-2-5", prompt: "x".repeat(2000) } }]);
    expect(short.estimate.usd).toBeGreaterThan(0);
    expect(long.estimate.usd).toBeCloseTo(short.estimate.usd * 2, 6);
  });

  it("forecasts rewrite tokens and prices image subject edits", async () => {
    const payload = await estimate([
      { tool_name: "rewrite_prompt", input: { prompt: "x".repeat(400) } },
      { tool_name: "edit_image_subjects", input: { model: "nano-banana-2-1", image_refs: ["a", "b"] } },
      { tool_name: "edit_image_subjects", input: { model: "sharp/layer-composite", operation: "remove" } },
    ]);
    expect(payload.per_call[0]!.estimate.source).toBe("tokens-heuristic+table");
    expect(payload.per_call[0]!.estimate.breakdown.inputTokens).toBe(100);
    expect(payload.per_call[0]!.estimate.usd).toBeGreaterThan(0);
    expect(payload.per_call[0]!.estimate.warnings.join(" ")).toContain("Forecast");
    expect(payload.per_call[1]!.estimate.usd).toBeGreaterThan(0);
    expect(payload.per_call[2]!.estimate.usd).toBe(0);
  });

  it("forecasts chat and analysis text calls and prices ElevenLabs catalog speech", async () => {
    const payload = await estimate([
      { tool_name: "chat", input: { message: "Plan a short video" } },
      { tool_name: "analyze_video", input: {} },
      { tool_name: "generate_audio", input: { model: "elevenlabs:text-to-speech", prompt: "Hello world", options: { voice_id: "test-voice" } } },
    ]);
    for (const entry of payload.per_call.slice(0, 2)) {
      expect(entry.estimate.usd).toBeGreaterThan(0);
      expect(entry.estimate.warnings.join(" ")).toContain("Forecast");
    }
    expect(payload.per_call[2]!.estimate.usd).toBeGreaterThan(0);
  });

  it("forecasts the chat call on the chosen Astra route", async () => {
    const message = "Plan a short video";
    const payload = await estimate([
      { tool_name: "chat", input: { message } },
      { tool_name: "chat", input: { message, model: "openai:gpt-6.3-astra" } },
      { tool_name: "chat", input: { message, model: "anthropic:claude-fable-5-2" } },
      { tool_name: "chat", input: { message, model: "kie:gpt-6-3-astra" } },
      { tool_name: "chat", input: { message, model: "kimicoding:k3" } },
    ]);
    const [astra, astra63, fable, kie, kimi] = payload.per_call.map((entry) => entry.estimate);
    expect(astra!.usd).toBeCloseTo(forecastLanguageCall("gpt-6-astra", message).usd, 9);
    expect(astra63!.usd).toBeGreaterThan(0);
    expect(astra63!.usd).toBeCloseTo(forecastLanguageCall("gpt-6.3-astra", message).usd, 9);
    expect(fable!.usd).toBeGreaterThan(0);
    expect(fable!.usd).toBeCloseTo(forecastMessagesCall("claude-fable-5-2", message).usd, 9);
    expect(kie!.usd).toBeCloseTo(astra!.usd, 9);
    expect(kie!.notes).toContain("Api City cannot forecast Astra 6.3 (Kie); this is the gpt-6-astra forecast.");
    expect(kimi).toMatchObject({ usd: 0, source: "free" });
    expect(kimi!.notes).toContain("Kimi K3 (Kimi Coding) runs on a usage plan with no per-call charge.");
  });

  it("returns the model's validation error for invalid options", async () => {
    const payload = await estimate([{ tool_name: "generate_video", input: { model: "kie:bytedance/seedance-2-5", prompt: "x", options: { duration: 999 } } }]);
    expect(payload.estimate.usd).toBe(0);
    expect(payload.estimate.warnings.join(" ")).toContain("Duration");
  });

  it("prices edit_video analyze with one or two text-forecast calls plus an image-token warning, while get and render are free", async () => {
    const engine = createEngineForTest(tempDir);
    const shortClip = await videoWithDuration(engine, 9);
    const longClip = await videoWithDuration(engine, 40);
    const bookId = engine.book.get().bookId;

    const payload = await estimate([
      { tool_name: "edit_video", input: { book_id: bookId, asset_id: shortClip, op: "get" } },
      { tool_name: "edit_video", input: { book_id: bookId, asset_id: shortClip, op: "render" } },
      { tool_name: "edit_video", input: { book_id: bookId, asset_id: shortClip, op: "analyze" } },
      { tool_name: "edit_video", input: { book_id: bookId, asset_id: longClip, op: "analyze" } },
    ]);

    expect(payload.per_call[0]!.estimate.usd).toBe(0);
    expect(payload.per_call[0]!.estimate.source).toBe("free");
    expect(payload.per_call[1]!.estimate.usd).toBe(0);
    expect(payload.per_call[1]!.estimate.source).toBe("free");
    expect(payload.per_call[2]!.estimate.usd).toBeGreaterThan(0);
    expect(payload.per_call[2]!.estimate.warnings.join(" ")).toContain("excludes image tokens");
    expect(payload.per_call[3]!.estimate.usd).toBeGreaterThan(payload.per_call[2]!.estimate.usd);
    expect(payload.per_call[3]!.estimate.warnings.join(" ")).toContain("excludes image tokens");
  });

  it("quotes dub_video at speed and precision tiers as a per-second lower bound", async () => {
    const engine = createEngineForTest(tempDir);
    const clip = await videoWithDuration(engine, 7.1);
    const longClip = await videoWithDuration(engine, 481);
    const bookId = engine.book.get().bookId;

    const payload = await estimate([
      { tool_name: "dub_video", input: { book_id: bookId, asset_id: clip, language: "thai, japanese" } },
      { tool_name: "dub_video", input: { book_id: bookId, asset_id: clip, language: ["Spanish", "spanish"], quality: "precision", dynamic_duration: true } },
      { tool_name: "dub_video", input: { book_id: bookId, asset_id: longClip, language: "thai" } },
      { tool_name: "dub_video", input: { book_id: bookId, asset_id: clip, language: "klingon" } },
    ]);

    expect(payload.per_call[0]!.estimate.usd).toBeCloseTo(8 * 0.05 * 2, 6);
    expect(payload.per_call[0]!.estimate.breakdown).toEqual({ units: 16, unit: "seconds", perUnitUsd: 0.05 });
    expect(payload.per_call[0]!.estimate.warnings[0]).toContain("this estimate is a lower bound");

    expect(payload.per_call[1]!.estimate.usd).toBeCloseTo(8 * 0.1 * 1, 6);
    expect(payload.per_call[1]!.estimate.breakdown).toEqual({ units: 8, unit: "seconds", perUnitUsd: 0.1 });
    expect(payload.per_call[1]!.estimate.warnings[0]).toContain("dynamic_duration");
    expect(payload.per_call[1]!.estimate.warnings[0]).toContain("this estimate is a lower bound");

    expect(payload.per_call[2]!.estimate.usd).toBe(0);
    expect(payload.per_call[2]!.estimate.warnings.join(" ")).toContain("trim_video");

    expect(payload.per_call[3]!.estimate.usd).toBe(0);
    expect(payload.per_call[3]!.estimate.warnings.join(" ")).toContain("klingon");
  });
});
