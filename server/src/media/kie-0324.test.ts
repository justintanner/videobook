import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeEstimate, PRICING, type CostHints } from "@apicity/cost";
import {
  HappyWanVideoPrimeRequestSchema,
  HappyWanVideoRequestSchema,
  MediaGenerationRequestSchema,
} from "@apicity/kie/zod";
import { DEFAULT_CHAT_MODEL } from "../chat-models.js";
import { INTELLIGENCE_MODEL } from "../openai-intelligence.js";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { modelFrontierRankings } from "./frontier.js";
import { FRONTIER_CATALOG_GAPS } from "./frontier-gaps.js";
import { modelFamily } from "./model-family.js";
import { previewGeneration } from "./preview.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { buildWireRequest, modeSendsNoDuration, type WireRequestInput } from "./request.js";
import type { MediaRefs } from "./types.js";

const IMAGE = "https://example.test/image.png";
const IMAGE_2 = "https://example.test/image2.png";
const LAST = "https://example.test/last.png";
const VIDEO = "https://example.test/video.mp4";
const AUDIO = "https://example.test/audio.mp3";
const IMAGE_ID = "01890f1c-0000-7000-8000-0000000000aa";
const IMAGE_ID_2 = "01890f1c-0000-7000-8000-0000000000bb";
const VIDEO_ID = "01890f1c-0000-7000-8000-0000000000cc";
const AUDIO_ID = "01890f1c-0000-7000-8000-0000000000dd";
const FRAME_ID = "01890f1c-0000-7000-8000-0000000000ee";

const HAPPYWAN_MODELS = [
  {
    id: "kie:happywan/video",
    apiId: "happywan/video",
    title: "HappyWan",
    familyId: "video:happywan",
    schema: HappyWanVideoRequestSchema,
    resolutions: ["480P", "720P", "1080P"],
    aspectRatios: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
    primeOptions: {},
    primeInput: {},
    outputRates: { "480P": 0.05, "720P": 0.1, "1080P": 0.2 } as const,
    inputRates: { "480P": 0.05, "720P": 0.1, "1080P": 0.2 } as const,
  },
  {
    id: "kie:happywan/video-prime",
    apiId: "happywan/video-prime",
    title: "HappyWan Prime",
    familyId: "video:happywan-prime",
    schema: HappyWanVideoPrimeRequestSchema,
    resolutions: ["480P", "720P", "1080P", "4K"],
    aspectRatios: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "UHD", "DCI"],
    primeOptions: { dynamic_range: { enumValues: ["sdr", "hdr"], defaultValue: "sdr" } },
    primeInput: { dynamic_range: "sdr" },
    outputRates: { "480P": 0.068, "720P": 0.14, "1080P": 0.28 } as const,
    inputRates: { "480P": 0.0408, "720P": 0.084, "1080P": 0.168 } as const,
  },
] as const;

const ADOPTED_FROM_0324 = [
  "machgen:MAI-Image-2.7",
  "machgen:MAI-Image-2.7-Flash",
  "wavespeed:api.v3.blackForestLabs.flux3p1Image.edit",
  "wavespeed:api.v3.blackForestLabs.flux3p1Image.textToImage",
] as const;

function build(id: string, call: WireRequestInput): { model: string; input: Record<string, unknown> } {
  const built = buildWireRequest(resolveModel(id), call);
  if (!built.ok) throw new Error(built.error);
  return built.request as { model: string; input: Record<string, unknown> };
}

function refusal(id: string, call: WireRequestInput): string {
  const built = buildWireRequest(resolveModel(id), call);
  return built.ok ? "" : built.error;
}

function optionsOf(id: string): Record<string, { defaultValue?: unknown; enumValues: Array<string | number> }> {
  return Object.fromEntries(resolveModel(id).options.map((option) => [option.name, option]));
}

async function estimate(id: string, call: WireRequestInput, hints: CostHints = {}): Promise<{ usd: number; warnings: string[] }> {
  const result = await estimateGeneration(resolveModel(id), call, hints);
  if (!result.ok) throw new Error(result.error);
  return { usd: result.estimate.usd, warnings: result.estimate.warnings };
}

function repeat(url: string, count: number): string[] {
  return Array.from({ length: count }, () => url);
}

describe("kie 0.32.4 HappyWan catalog and adoption", () => {
  let restoreFal: () => void = () => undefined;
  beforeAll(() => {
    restoreFal = installFalDynamicEstimator(null);
  });
  afterAll(() => restoreFal());

  it.each(HAPPYWAN_MODELS)("exposes $id slots, modes, limits, family and pinned defaults", (spec) => {
    const model = resolveModel(spec.id);
    expect(model.title).toBe(spec.title);
    expect(modelFamily(model)).toEqual({ family: { id: spec.familyId, title: spec.title } });
    expect(model.entry.hidden).toBeUndefined();
    expect(model.entry.operations).toEqual([
      "text_to_video",
      "image_to_video",
      "reference_to_video",
      "edit_video",
      "extend_video",
    ]);
    expect(model.promptField).toBe("prompt");
    expect(model.promptRequired).toBe(false);
    expect(model.modes.map((mode) => mode.id)).toEqual(["t2v", "i2v", "r2v", "v2v", "extend"]);
    expect(model.slots.map((slot) => [slot.role, slot.field, slot.min, slot.max])).toEqual([
      ["first_frame", "first_frame_url", 0, 1],
      ["last_frame", "last_frame_url", 0, 1],
      ["image", "reference_image_urls", 0, 50],
      ["video", "reference_video_urls", 0, 10],
      ["audio", "reference_audio_urls", 0, 10],
    ]);
    expect(model.entry.rules).toEqual({
      refDurationMs: {
        video: { minimum: 2_000, maximum: 45_000, maximumTotal: 45_000 },
        audio: { minimum: 2_000, maximum: 45_000, maximumTotal: 45_000 },
      },
    });
    expect(optionsOf(spec.id)).toMatchObject({
      reference_task_type: { enumValues: ["auto", "reference", "edit", "extend"], defaultValue: "auto" },
      resolution: { enumValues: spec.resolutions, defaultValue: "1080P" },
      aspect_ratio: { enumValues: spec.aspectRatios, defaultValue: "9:16" },
      ...spec.primeOptions,
      duration: { defaultValue: 12 },
      audio: { defaultValue: true },
      output_format: { enumValues: ["mp4", "mov"], defaultValue: "mp4" },
      return_last_frame: { defaultValue: false },
      nsfw_checker: { defaultValue: false },
    });

    const request = build(spec.id, { prompt: "A red paper kite rises over a green hill" });
    expect(request).toEqual({
      model: spec.apiId,
      input: {
        prompt: "A red paper kite rises over a green hill",
        reference_task_type: "auto",
        resolution: "1080P",
        aspect_ratio: "9:16",
        duration: 12,
        audio: true,
        output_format: "mp4",
        return_last_frame: false,
        nsfw_checker: false,
        ...spec.primeInput,
      },
    });
    expect(spec.schema.safeParse(request).success).toBe(true);
    expect(MediaGenerationRequestSchema.safeParse(request).success).toBe(true);

    const preview = previewGeneration({ model: spec.id, prompt: "A red paper kite rises over a green hill" });
    expect(preview.ok && preview.preview.providerPath).toBe("kie.post.api.v1.jobs.createTask(request, { otp })");
    expect(modelFrontierRankings(spec.id).map(({ type, rank }) => [type, rank])).toEqual([["t2v", 4], ["i2v", 4], ["v2v", 2], ["r2v", 4]]);
  });

  it.each(HAPPYWAN_MODELS)("builds text, frame, reference, edit and extend requests for $id and enforces schema rules", (spec) => {
    const model = resolveModel(spec.id);
    const validCases: Array<{ call: WireRequestInput; expected: Record<string, unknown> }> = [
      {
        call: { refUrls: { first_frame: [IMAGE] }, mode: "i2v" },
        expected: { first_frame_url: IMAGE, reference_task_type: "auto", resolution: "1080P", aspect_ratio: "9:16", duration: 12 },
      },
      {
        call: { refUrls: { last_frame: [LAST] }, mode: "i2v" },
        expected: { last_frame_url: LAST, reference_task_type: "auto" },
      },
      {
        call: { prompt: "Smooth morph", refUrls: { first_frame: [IMAGE], last_frame: [LAST] }, mode: "i2v", options: { aspect_ratio: "adaptive", duration: -1 } },
        expected: { prompt: "Smooth morph", first_frame_url: IMAGE, last_frame_url: LAST, aspect_ratio: "adaptive", duration: -1 },
      },
      {
        call: {
          prompt: "Image1 moves like Video1 with Audio1",
          refUrls: { image: [IMAGE, IMAGE_2], video: [VIDEO], audio: [AUDIO] },
          mode: "r2v",
          options: { reference_task_type: "reference", output_format: "mov", return_last_frame: true, audio: false, nsfw_checker: true },
        },
        expected: {
          reference_image_urls: [IMAGE, IMAGE_2],
          reference_video_urls: [VIDEO],
          reference_audio_urls: [AUDIO],
          reference_task_type: "reference",
          output_format: "mov",
          return_last_frame: true,
          audio: false,
          nsfw_checker: true,
        },
      },
      {
        call: {
          prompt: "Make it snow in Video1",
          refUrls: { video: [VIDEO], image: [IMAGE] },
          mode: "v2v",
        },
        expected: {
          prompt: "Make it snow in Video1",
          reference_video_urls: [VIDEO],
          reference_image_urls: [IMAGE],
          reference_task_type: "edit",
          aspect_ratio: "adaptive",
          duration: -1,
        },
      },
      {
        call: {
          prompt: "Continue Video1: the kite climbs into the clouds",
          refUrls: { video: [VIDEO] },
          mode: "extend",
          options: { resolution: "720P", duration: 5 },
        },
        expected: {
          prompt: "Continue Video1: the kite climbs into the clouds",
          reference_video_urls: [VIDEO],
          reference_task_type: "extend",
          aspect_ratio: "adaptive",
          resolution: "720P",
          duration: 5,
        },
      },
      {
        call: {
          prompt: "a".repeat(20_000),
          options: { duration: 45 },
        },
        expected: { duration: 45 },
      },
      {
        call: {
          refUrls: { image: repeat(IMAGE, 50), video: repeat(VIDEO, 10), audio: repeat(AUDIO, 10) },
          mode: "r2v",
        },
        expected: {
          reference_image_urls: repeat(IMAGE, 50),
          reference_video_urls: repeat(VIDEO, 10),
          reference_audio_urls: repeat(AUDIO, 10),
        },
      },
    ];

    for (const { call, expected } of validCases) {
      const request = build(spec.id, call);
      expect(request.model).toBe(spec.apiId);
      expect(request.input).toMatchObject(expected);
      expect(spec.schema.safeParse(request).success).toBe(true);
      expect(MediaGenerationRequestSchema.safeParse(request).success).toBe(true);
    }

    expect(build(spec.id, { prompt: "Continue Video1", refUrls: { video: [VIDEO] }, mode: "extend" }).input)
      .toMatchObject({ reference_task_type: "extend", aspect_ratio: "adaptive", duration: 12 });

    expect(refusal(spec.id, {})).toContain("requires a prompt or at least one image, video or audio input");
    expect(refusal(spec.id, { prompt: "a".repeat(20_001) })).toMatch(/^Prompt:/u);
    expect(refusal(spec.id, { prompt: "x", options: { duration: 0 } })).toMatch(/^Duration:/u);
    expect(refusal(spec.id, { prompt: "x", options: { duration: 1 } })).toMatch(/^Duration:/u);
    expect(refusal(spec.id, { prompt: "x", options: { duration: 46 } })).toMatch(/^Duration:/u);
    expect(refusal(spec.id, { prompt: "x", options: { resolution: "1080p" } })).toMatch(/^Resolution:/u);
    expect(refusal(spec.id, { prompt: "x", refUrls: { first_frame: [IMAGE], image: [IMAGE_2] } })).toMatch(/can't be combined|does not accept/u);
    expect(refusal(spec.id, { prompt: "x", refUrls: { last_frame: [LAST], video: [VIDEO] } })).toMatch(/can't be combined|does not accept/u);
    expect(refusal(spec.id, { prompt: "x", refUrls: { image: repeat(IMAGE, 51) }, mode: "r2v" })).toMatch(/at most 50 image refs/u);
    expect(refusal(spec.id, { prompt: "x", refUrls: { video: repeat(VIDEO, 11) }, mode: "r2v" })).toMatch(/at most 10 video refs/u);
    expect(refusal(spec.id, { prompt: "x", refUrls: { audio: repeat(AUDIO, 11) }, mode: "r2v" })).toMatch(/at most 10 audio refs/u);
    expect(refusal(spec.id, { prompt: "x", refUrls: { image: [IMAGE] }, mode: "v2v" })).toMatch(/mode v2v needs one of: video/u);
    expect(refusal(spec.id, { prompt: "x", refUrls: { image: [IMAGE] }, mode: "extend" })).toMatch(/mode extend needs one of: video/u);
    expect(refusal(spec.id, { prompt: "x", refUrls: { video: [VIDEO] }, mode: "r2v", options: { reference_task_type: "edit", aspect_ratio: "16:9" } }))
      .toContain("supports only aspect_ratio \"adaptive\"");
    expect(refusal(spec.id, { prompt: "x", refUrls: { video: [VIDEO] }, mode: "r2v", options: { reference_task_type: "edit", duration: 10 } }))
      .toContain("supports only duration -1");
    expect(refusal(spec.id, { prompt: "x", refUrls: { video: [VIDEO] }, mode: "r2v", options: { reference_task_type: "extend", aspect_ratio: "9:16" } }))
      .toContain("supports only aspect_ratio \"adaptive\"");
    expect(refusal(spec.id, { prompt: "x", options: { reference_task_type: "edit", aspect_ratio: "adaptive", duration: -1 } }))
      .toContain("requires reference_video_urls");
    expect(build(spec.id, { prompt: "x", refUrls: { video: [VIDEO] }, mode: "v2v", options: { reference_task_type: "auto", aspect_ratio: "16:9", duration: 10 } }).input)
      .toMatchObject({ reference_task_type: "edit", aspect_ratio: "adaptive", duration: -1 });
    expect(build(spec.id, { prompt: "x", refUrls: { video: [VIDEO] }, mode: "extend", options: { reference_task_type: "auto", aspect_ratio: "9:16", duration: 10 } }).input)
      .toMatchObject({ reference_task_type: "extend", aspect_ratio: "adaptive", duration: 10 });

    expect(modeSendsNoDuration(model, { video: [VIDEO] }, "v2v")).toBe(true);
    for (const mode of ["t2v", "i2v", "r2v", "extend"]) {
      expect(modeSendsNoDuration(model, { video: [VIDEO] }, mode), mode).toBe(false);
    }

    const refs: MediaRefs = { image: [IMAGE_ID, IMAGE_ID_2], video: [VIDEO_ID], audio: [AUDIO_ID] };
    expect(applyPromptDialect(model.entry.dialect, "Continue @video1: @image2 hands @image1 over @audio1", refs))
      .toBe("Continue Video1: Image2 hands Image1 over Audio1");
    expect(applyPromptDialect(model.entry.dialect, "@firstframe fades into @lastframe", { first_frame: [FRAME_ID], last_frame: [IMAGE_ID] }))
      .toBe("the first frame fades into the last frame");
  });

  it.each(HAPPYWAN_MODELS)("prices $id output seconds and input video seconds across all resolutions with zero warnings", async (spec) => {
    expect(await estimate(spec.id, { prompt: "A kite over a hill" }))
      .toEqual({ usd: expect.closeTo(12 * spec.outputRates["1080P"], 9), warnings: [] });

    for (const resolution of ["480P", "720P", "1080P"] as const) {
      expect(await estimate(spec.id, { prompt: "A kite", options: { resolution, duration: 2 } }))
        .toEqual({ usd: expect.closeTo(2 * spec.outputRates[resolution], 9), warnings: [] });

      expect(await estimate(
        spec.id,
        { prompt: "Continue Video1", refUrls: { video: [VIDEO] }, mode: "extend", options: { resolution, duration: 5 } },
        { inputDurationSeconds: 10 },
      )).toEqual({
        usd: expect.closeTo(5 * spec.outputRates[resolution] + 10 * spec.inputRates[resolution], 9),
        warnings: [],
      });

      expect(await estimate(
        spec.id,
        { prompt: "Make it snow in Video1", refUrls: { video: [VIDEO] }, mode: "v2v", options: { resolution } },
        { inputDurationSeconds: 8 },
      )).toEqual({
        usd: expect.closeTo(8 * spec.outputRates[resolution] + 8 * spec.inputRates[resolution], 9),
        warnings: [],
      });
    }

    const autoLength = await estimate(spec.id, { prompt: "A kite", options: { duration: -1 } });
    expect(autoLength.usd).toBe(0);
    expect(autoLength.warnings.join(" ")).toContain("costHints.durationSeconds");

    const unknownInputVideo = await estimate(
      spec.id,
      { prompt: "Use Video1", refUrls: { video: [VIDEO] }, mode: "r2v", options: { duration: 5 } },
    );
    expect(unknownInputVideo.usd).toBe(0);
    expect(unknownInputVideo.warnings.join(" ")).toContain("costHints.inputDurationSeconds");
  });

  it("reflects Api City 0.32.4 pricing updates, HeyGen i2v frontier return and not-adopted gaps", async () => {
    expect(PRICING.kie["gpt-5-6-luna"]).toMatchObject({
      kind: "tokens",
      rate: { input: 0.1, output: 0.6, cacheRead: 0.01, cacheWrite: 0.125 },
    });
    const luna = computeEstimate({
      provider: "kie",
      payload: { model: "gpt-5-6-luna" },
      costHints: { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 },
    });
    expect(luna.warnings).toEqual([]);
    expect(luna.usd).toBeCloseTo(0.7, 9);
    expect(DEFAULT_CHAT_MODEL).not.toBe("gpt-5-6-luna");
    expect(INTELLIGENCE_MODEL).not.toBe("gpt-5-6-luna");

    for (const [resolution, rate] of [["720p", 0.17], ["1080p", 0.29], ["2K", 0.4], ["4K", 0.8]] as const) {
      expect(await estimate("fal:blackforestlabs/flux-3-max/text-to-video", { prompt: "A fox", options: { resolution, duration: 5 } }))
        .toEqual({ usd: expect.closeTo(5 * rate, 9), warnings: [] });
    }

    for (const gap of ADOPTED_FROM_0324) {
      expect(FRONTIER_CATALOG_GAPS, gap).not.toHaveProperty(gap);
    }
    expect(MODEL_ENTRIES.some((entry) => entry.id === "wavespeed:bytedance/seedream-v5.5/layer-decomposition")).toBe(false);
  });
});
