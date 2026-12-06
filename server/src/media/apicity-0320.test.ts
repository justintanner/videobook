import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FRONTIER, PRICING, computeEstimate, type CostHints } from "@apicity/cost";
import {
  NunchuxBytedanceV2GenerationTasksRequestSchema,
  NunchuxKling4ImageToVideoRequestSchema,
  NunchuxKling4OmniVideoRequestSchema,
  NunchuxVideosGenerationsRequestSchema,
} from "@apicity/nunchux";
import { createWaveSpeed } from "@apicity/wavespeed";
import { INTELLIGENCE_MODEL } from "../openai-intelligence.js";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { FRONTIER_CATALOG_GAPS } from "./frontier-gaps.js";
import { modelFrontierRankings } from "./frontier.js";
import { modelListing } from "./listing.js";
import { MACHGEN_GEMINI_UPSCALE, machgenTaskUrl } from "./machgen.js";
import { previewGeneration } from "./preview.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";
import type { MediaRefs } from "./types.js";
import { wavespeedMethod } from "./wavespeed.js";

const image = "https://example.test/still.png";
const last = "https://example.test/end.png";
const video = "https://example.test/clip.mp4";
const audio = "https://example.test/audio.wav";
const prompt = "A kite lifts off";
const IMAGE_REF = "22222222-2222-4222-8222-222222222222";
const KEYFRAME_REF = "33333333-3333-4333-8333-333333333333";
const LAST_REF = "44444444-4444-4444-8444-444444444444";
const VIDEO_REF = "55555555-5555-4555-8555-555555555555";
const root = resolve(import.meta.dirname, "../../..");
const NUNCHUX_0322_IMAGE_GAPS = [
  "nunchux:dola-seedream-5-5-261028",
  "nunchux:gpt-image-2",
  "nunchux:gpt-image-2.5-flare",
  "nunchux:gpt-image-2.5-sunburst",
  "nunchux:v2.klingai.imageGeneration.klingImage4p0",
];

function withPrompt(id: string, call: WireRequestInput): WireRequestInput {
  return resolveModel(id).promptField ? { prompt, ...call } : call;
}

async function quote(id: string, call: WireRequestInput = {}, hints: CostHints = {}) {
  const result = await estimateGeneration(resolveModel(id), withPrompt(id, call), hints);
  if (!result.ok) throw new Error(result.error);
  expect(result.estimate.warnings, id).toEqual([]);
  return result;
}

function option(id: string, name: string) {
  return modelListing(resolveModel(id)).options.find((field) => field.name === name);
}

function build(id: string, call: WireRequestInput = {}) {
  return buildWireRequest(resolveModel(id), withPrompt(id, call));
}

function built(id: string, call: WireRequestInput = {}): Record<string, unknown> {
  const result = build(id, call);
  if (!result.ok) throw new Error(result.error);
  return result.request;
}

const NEW_ENTRIES = [
  "fal:bytedance/seedance-2.5/flash/text-to-video",
  "fal:kling/v4/flash/text-to-video",
  "fal:kling/v4/flash/image-to-video",
  "fal:kling/v4/flash/reference-to-video",
  "fal:kling/v4/flash/video-to-video",
  `machgen:${MACHGEN_GEMINI_UPSCALE}`,
  "nunchux:dreamina-seedance-2-5-flash-261115",
  "nunchux:nunchux-minimax-h3-fast-fl2va",
  "nunchux:nunchux-minimax-h3-fast-ref2va",
  "nunchux:klingai/text-to-video/kling-4.0",
  "nunchux:klingai/image-to-video/kling-4.0",
  "nunchux:klingai/omni-video/kling-4.0",
  "nunchux:klingai/text-to-video/kling-4.0-flash",
  "nunchux:klingai/image-to-video/kling-4.0-flash",
  "nunchux:klingai/omni-video/kling-4.0-flash",
  "wavespeed:sand-ai/magi-2/text-to-video",
  "wavespeed:sand-ai/magi-2/image-to-video",
  "wavespeed:sand-ai/magi-2/reference-to-video",
  "wavespeed:kwaivgi/kling-v4.0/text-to-video",
  "wavespeed:kwaivgi/kling-v4.0/image-to-video",
  "wavespeed:kwaivgi/kling-v4.0/reference-to-video",
  "wavespeed:kwaivgi/kling-v4.0/video-edit",
  "wavespeed:kwaivgi/kling-v4.0/video-extend",
  "wavespeed:kwaivgi/kling-v4.0-flash/text-to-video",
  "wavespeed:kwaivgi/kling-v4.0-flash/image-to-video",
  "wavespeed:kwaivgi/kling-v4.0-flash/reference-to-video",
  "wavespeed:kwaivgi/kling-v4.0-flash/video-edit",
  "wavespeed:alibaba/wan-3.0-prime/text-to-video",
  "wavespeed:alibaba/wan-3.0-prime/image-to-video",
  "wavespeed:alibaba/wan-3.0-prime/reference-to-video",
  "wavespeed:alibaba/wan-3.0-prime/video-edit",
] as const;

const SAMPLE: Readonly<Record<string, string>> = { image, video, audio };

function defaultRefs(id: string): MediaRefs {
  const model = resolveModel(id);
  if (model.provider === "machgen") return { video: [machgenTaskUrl("task-1", 5)] };
  const required = model.modes[0]?.requireAny?.[0];
  return Object.fromEntries(model.slots
    .filter((slot) => slot.min > 0 || slot.role === required)
    .map((slot) => [slot.role, Array.from({ length: Math.max(1, slot.min) }, () => SAMPLE[slot.kind]!)]));
}

function requestHeight(request: Record<string, unknown>): number | null {
  const settings = request.settings as Record<string, unknown> | undefined;
  const extra = request.extra as Record<string, unknown> | undefined;
  const config = request.video_config as Record<string, unknown> | undefined;
  const resolution = request.resolution ?? settings?.resolution;
  if (typeof resolution === "string") return /^4k$/iu.test(resolution) ? 2160 : Number(/^(\d+)p$/u.exec(resolution)?.[1]);
  if (typeof extra?.short_edge === "number") return extra.short_edge;
  return typeof config?.height === "number" ? config.height : null;
}

describe("apicity 0.32.0", () => {
  let restore: () => void = () => undefined;
  beforeAll(() => {
    restore = installFalDynamicEstimator(null);
  });
  afterAll(() => restore());

  it("catalogs the new endpoints, keeps the two spicy WaveSpeed variants out and adds no other entry", () => {
    for (const id of NEW_ENTRIES) expect(MODEL_ENTRIES.some((entry) => entry.id === id), id).toBe(true);
    const sdk = createWaveSpeed({ apiKey: "offline" }).api.v3.alibaba;
    expect(sdk.wan3p0.imageToVideoSpicy).toBeTypeOf("function");
    expect(sdk.wan3p0Prime.imageToVideoSpicy).toBeTypeOf("function");
    expect(MODEL_ENTRIES.filter((entry) => /spicy/iu.test(entry.id))).toEqual([]);
  });

  it.each(NEW_ENTRIES)("keeps the default request of %s at or below 2K", async (id) => {
    const machgen = id.startsWith("machgen:");
    const call = { refUrls: defaultRefs(id), mode: resolveModel(id).modes[0]!.id, ...(machgen ? { options: { source_seconds: 5 } } : {}) };
    const { request, estimate } = await quote(id, call, { inputDurationSeconds: 5, durationSeconds: 5 });
    expect(requestHeight(request) ?? 0, id).toBeLessThanOrEqual(1440);
    expect(estimate.usd, id).toBeGreaterThan(0);
  });

  it.each([
    "wavespeed:kwaivgi/kling-v4.0/text-to-video",
    "wavespeed:kwaivgi/kling-v4.0/image-to-video",
    "wavespeed:kwaivgi/kling-v4.0/reference-to-video",
    "wavespeed:kwaivgi/kling-v4.0/video-edit",
    "wavespeed:kwaivgi/kling-v4.0/video-extend",
    `machgen:${MACHGEN_GEMINI_UPSCALE}`,
  ])("offers the 4K tier of %s with its own estimate and defaults to 1080p", (id) => {
    const resolution = option(id, "resolution");
    expect(resolution).toMatchObject({ defaultValue: "1080p" });
    expect(resolution?.enumValues.some((value) => value === "4k" || value === "2160p")).toBe(true);
  });

  it("wires and prices the WaveSpeed MAGI-2, Kling 4.0, Kling 4.0 Flash and Wan 3.0 Prime endpoints", async () => {
    const sdk = createWaveSpeed({ apiKey: "offline" });
    for (const id of NEW_ENTRIES.filter((entry) => entry.startsWith("wavespeed:"))) {
      expect(wavespeedMethod(sdk, id.slice("wavespeed:".length)), id).toBeTypeOf("function");
    }
    expect((await quote("wavespeed:sand-ai/magi-2/text-to-video", { options: { duration: 5 } })).estimate.usd).toBeCloseTo(5 * 0.08, 9);
    expect(built("wavespeed:sand-ai/magi-2/image-to-video", { refUrls: { first_frame: [image], last_frame: [last] } })).toMatchObject({ image, last_image: last });
    expect(built("wavespeed:sand-ai/magi-2/reference-to-video", { refUrls: { image: [image], video: [video], audio: [audio] } }))
      .toMatchObject({ images: [image], videos: [video], audios: [audio] });
    const kling = "wavespeed:kwaivgi/kling-v4.0/text-to-video";
    for (const [options, usd] of [
      [{ resolution: "720p" }, 5 * 0.157], [{}, 5 * 0.235], [{ resolution: "1080p", dynamic_range: "hdr" }, 5 * 0.282], [{ resolution: "4k" }, 5 * 0.549],
    ] as const) {
      expect((await quote(kling, { options: { duration: 5, ...options } })).estimate.usd).toBeCloseTo(usd, 9);
    }
    expect(build(kling, { options: { resolution: "720p", dynamic_range: "hdr" } })).toMatchObject({ ok: false, error: expect.stringContaining("HDR requires 1080p or 4k") });
    expect((await quote("wavespeed:kwaivgi/kling-v4.0/video-edit", { refUrls: { video: [video] } }, { inputDurationSeconds: 5 })).estimate.usd).toBeCloseTo(5 * 0.282, 9);
    expect(built("wavespeed:kwaivgi/kling-v4.0/video-extend", { refUrls: { video: [video], last_frame: [last] }, options: { duration: 5 } }))
      .toMatchObject({ video, last_image: last, duration: 5, resolution: "1080p" });
    expect(resolveModel("wavespeed:kwaivgi/kling-v4.0/video-extend")).toMatchObject({ title: "Kling 4.0 Extend (WaveSpeed)", entry: { operations: ["extend_video"] } });
    expect((await quote("wavespeed:kwaivgi/kling-v4.0-flash/text-to-video", { options: { duration: 5 } })).estimate.usd).toBeCloseTo(5 * 0.094, 9);
    expect(option("wavespeed:kwaivgi/kling-v4.0-flash/text-to-video", "duration")).toMatchObject({ maximum: 20 });
    expect((await quote("wavespeed:alibaba/wan-3.0-prime/text-to-video", { options: { duration: 5 } })).estimate.usd).toBeCloseTo(5 * 0.3, 9);
    expect((await quote("wavespeed:alibaba/wan-3.0-prime/text-to-video", { options: { duration: 5, resolution: "720p" } })).estimate.usd).toBeCloseTo(5 * 0.15, 9);
    expect(build("wavespeed:alibaba/wan-3.0-prime/reference-to-video", { mode: "r2v" })).toMatchObject({ ok: false, error: expect.stringContaining("needs one of: image, video, audio") });
  });

  it("holds the WaveSpeed Kling 4.0 frame and reference caps before submitting", () => {
    const frames = "wavespeed:kwaivgi/kling-v4.0/image-to-video";
    expect(build(frames, { refUrls: { first_frame: [image], keyframe: Array.from({ length: 8 }, () => image), last_frame: [last] } }).ok).toBe(true);
    expect(build(frames, { refUrls: { first_frame: [image], keyframe: Array.from({ length: 9 }, () => image), last_frame: [last] } }))
      .toMatchObject({ ok: false, error: expect.stringContaining("ten-image limit") });
    expect(resolveModel(frames).entry.inputLimits).toEqual([expect.objectContaining({ max: 10, message: "The first frame, keyframes and last frame together can't exceed 10 images" })]);
    const references = "wavespeed:kwaivgi/kling-v4.0/reference-to-video";
    const sixteen = { image: Array.from({ length: 10 }, () => image), video: Array.from({ length: 5 }, () => video), audio: [audio] };
    expect(build(references, { refUrls: sixteen })).toMatchObject({ ok: false, error: expect.stringContaining("At most 15 reference images, videos and audio files") });
    expect(resolveModel(references).entry.inputLimits).toEqual([expect.objectContaining({ max: 15, message: "Reference images, videos and audio together can't exceed 15 files" })]);
    expect(build(references, { options: { keep_original_sound: true } })).toMatchObject({ ok: false, error: expect.stringContaining("requires a reference video") });
    expect(resolveModel(references).entry.rules?.refDurationMs?.audio).toEqual({ minimum: 5_000, maximum: 30_000, maximumTotal: 90_000 });
    expect(applyPromptDialect(resolveModel(references).entry.dialect, "@image1 dances to @audio1", { image: [IMAGE_REF], audio: [VIDEO_REF] })).toBe("@Image1 dances to @Audio1");
  });

  it("wires and prices the fal Seedance 2.5 Flash text-to-video and Kling 4.0 Flash endpoints", async () => {
    const flash = await quote("fal:bytedance/seedance-2.5/flash/text-to-video", { options: { duration: "5", resolution: "720p", aspect_ratio: "16:9" } });
    expect(flash.estimate.usd).toBeCloseTo(1.5246, 9);
    expect((await quote("fal:kling/v4/flash/text-to-video", { options: { duration: 5 } })).estimate.usd).toBeCloseTo(5 * 0.094, 9);
    expect(option("fal:kling/v4/flash/text-to-video", "resolution")?.enumValues).toEqual(["720p"]);
    expect(built("fal:kling/v4/flash/video-to-video", { refUrls: { video: [video, last] } })).toMatchObject({ video_url: video, video_urls: [last] });
    expect(build("fal:kling/v4/flash/video-to-video", { refUrls: {} })).toMatchObject({ ok: false });
    expect(resolveModel("fal:kling/v4/flash/reference-to-video").entry.rules?.refDurationMs?.video).toEqual({ minimum: 3_000, maximum: 20_000, maximumTotal: 20_000 });
  });

  it("sends Nunchux Seedance 2.5 Flash to the v2 task path and offers 1080p on Seedance 2.0 without changing its 720p default", async () => {
    const flash = built("nunchux:dreamina-seedance-2-5-flash-261115", { refUrls: { first_frame: [image] }, options: { duration: 5, resolution: "480p" } });
    expect(NunchuxBytedanceV2GenerationTasksRequestSchema.safeParse(flash).success).toBe(true);
    expect(resolveModel("nunchux:dreamina-seedance-2-5-flash-261115").slots.map((slot) => [slot.role, slot.max]))
      .toEqual([["first_frame", 1], ["last_frame", 1], ["image", 10], ["video", 5], ["audio", 5]]);
    const preview = previewGeneration({ model: "nunchux:dreamina-seedance-2-5-flash-261115", prompt });
    expect(preview.ok && preview.preview.providerPath).toBe("nunchux.v2.bytedance.contents.generations.tasks(request)");
    const seedance = "nunchux:dreamina-seedance-2-0-260128";
    expect(option(seedance, "resolution")).toMatchObject({ enumValues: ["480p", "720p", "1080p"], defaultValue: "720p" });
    expect(built(seedance)).toMatchObject({ resolution: "720p" });
    expect((await quote(seedance, { options: { duration: 5, resolution: "720p" } }, { aspectRatio: "16:9" })).estimate.usd).toBeCloseTo(0.7623, 9);
    expect((await quote(seedance, { options: { duration: 5, resolution: "1080p" } }, { aspectRatio: "16:9" })).estimate.usd).toBeCloseTo(1.8866925, 9);
  });

  it("generates Nunchux MiniMax H3 Fast in one call by tier and short edge", async () => {
    const frames = "nunchux:nunchux-minimax-h3-fast-fl2va";
    const text = built(frames, { options: { duration: 5, aspect_ratio: "16:9" } });
    expect(text).toEqual({ model: "nunchux-minimax-h3-fast-fl2va", prompt, tier: "radical_speed", duration: 5, extra: { short_edge: 768, aspect_ratio: "16:9" }, response_format: "url" });
    expect(NunchuxVideosGenerationsRequestSchema.safeParse(text).success).toBe(true);
    expect(built(frames, { mode: "i2v", refUrls: { last_frame: [last] } })).toMatchObject({ refs: [{ role: "last_frame", url: last }], extra: { short_edge: 768 } });
    expect((await quote(frames, { options: { duration: 5 } })).estimate.usd).toBeCloseTo(5 * 0.03, 9);
    expect((await quote(frames, { options: { duration: 5, tier: "radical_value", resolution: "480p" } })).estimate.usd).toBeCloseTo(5 * 0.018, 9);
    const references = "nunchux:nunchux-minimax-h3-fast-ref2va";
    expect(built(references, { refUrls: { image: [image], video: [video], audio: [audio] } }).refs).toEqual([
      { role: "reference_image", url: image }, { role: "reference_video", url: video }, { role: "reference_audio", url: audio },
    ]);
    expect(build(references, { refUrls: { image: Array.from({ length: 10 }, () => image) } })).toMatchObject({ ok: false });
    expect(resolveModel(references).entry.rules?.refDurationMs?.video).toEqual({ minimum: 2000, maximum: 15_000, maximumTotal: 15_000 });
  });

  it("names Nunchux Kling 4.0 inputs by id so the prompt can reference them, and prices each path by its endpoint", async () => {
    const frames = "nunchux:klingai/image-to-video/kling-4.0";
    const framed = built(frames, { mode: "i2v", refUrls: { first_frame: [image], image: [last], last_frame: [last] }, options: { duration: 5 } });
    expect(framed).toEqual({
      contents: [
        { type: "prompt", text: prompt },
        { type: "first_frame", url: image, id: "first_frame" },
        { type: "middle_frame", url: last, id: "keyframe_1" },
        { type: "last_frame", url: last, id: "last_frame" },
      ],
      settings: { resolution: "1080p", duration: 5 },
    });
    expect(NunchuxKling4ImageToVideoRequestSchema.safeParse(framed).success).toBe(true);
    expect(applyPromptDialect(resolveModel(frames).entry.dialect, "@firstframe turns to @image1 then @lastframe", { first_frame: [IMAGE_REF], image: [KEYFRAME_REF], last_frame: [LAST_REF] }))
      .toBe("@first_frame turns to @keyframe_1 then @last_frame");
    expect(build(frames, { mode: "i2v", refUrls: { first_frame: [image], image: Array.from({ length: 9 }, () => image), last_frame: [last] } }))
      .toMatchObject({ ok: false, error: expect.stringContaining("can't exceed 10 images") });
    const omni = "nunchux:klingai/omni-video/kling-4.0";
    const edit = built(omni, { mode: "v2v", refUrls: { video: [video, video], image: [image] } });
    expect(edit).toMatchObject({
      contents: [
        { type: "prompt", text: prompt },
        { type: "refer_image", url: image, id: "image_1" },
        { type: "base_video", url: video, id: "video_1" },
        { type: "feature_video", url: video, id: "video_2" },
      ],
    });
    expect((edit.settings as Record<string, unknown>).duration).toBeUndefined();
    expect(NunchuxKling4OmniVideoRequestSchema.safeParse(edit).success).toBe(true);
    expect(applyPromptDialect(resolveModel(omni).entry.dialect, "@image1 walks into @video1", { image: [IMAGE_REF], video: [VIDEO_REF] })).toBe("@image_1 walks into @video_1");
    expect(build(omni, { mode: "r2v", refUrls: { image: [image] }, options: { audio: "original" } })).toMatchObject({ ok: false, error: expect.stringContaining("Original audio requires an input video") });
    expect((await quote("nunchux:klingai/text-to-video/kling-4.0", { options: { duration: 5 } })).estimate.usd).toBeCloseTo(5 * 0.2355, 9);
    expect((await quote("nunchux:klingai/text-to-video/kling-4.0", { options: { duration: 5, resolution: "720p" } })).estimate.usd).toBeCloseTo(5 * 0.157, 9);
    expect((await quote(omni, { mode: "v2v", refUrls: { video: [video] } }, { inputDurationSeconds: 5 })).estimate.usd).toBeCloseTo(5 * 0.1413, 9);
    expect((await quote("nunchux:klingai/text-to-video/kling-4.0-flash", { options: { duration: 5 } })).estimate.usd).toBeCloseTo(5 * 0.094, 9);
    expect((await quote("nunchux:klingai/omni-video/kling-4.0-flash", { mode: "v2v", refUrls: { video: [video] }, options: { duration: 5 } }, { inputDurationSeconds: 5 })).estimate.usd)
      .toBeCloseTo(5 * 0.063, 9);
    const preview = previewGeneration({ model: "nunchux:klingai/omni-video/kling-4.0-flash", prompt });
    expect(preview.ok && preview.preview.providerPath).toBe("nunchux.v2.klingai.omniVideo.kling4p0Flash(request)");
  });

  it("offers WaveSpeed MiniMax H3 prompt expansion and Seedance 2.5 output format at unchanged prices", async () => {
    const edit = "wavespeed:wavespeed-ai/minimax-h3/video-edit";
    expect(option(edit, "enable_prompt_expansion")).toMatchObject({ valueType: "boolean" });
    const expanded = await quote(edit, { refUrls: { video: [video] }, options: { enable_prompt_expansion: true } }, { inputDurationSeconds: 5 });
    expect(expanded.request).toMatchObject({ enable_prompt_expansion: true });
    expect(expanded.estimate.usd).toBeCloseTo((await quote(edit, { refUrls: { video: [video] } }, { inputDurationSeconds: 5 })).estimate.usd, 9);
    for (const id of ["text-to-video", "image-to-video", "reference-to-video", "video-edit"].map((leaf) => `wavespeed:bytedance/seedance-2.5/${leaf}`)) {
      expect(option(id, "output_format"), id).toMatchObject({ enumValues: ["mp4", "mov"] });
      expect(option(id, "output_format"), id).not.toHaveProperty("defaultValue");
    }
    const mov = await quote("wavespeed:bytedance/seedance-2.5/text-to-video", { options: { duration: 5, output_format: "mov" } });
    expect(mov.request).toMatchObject({ output_format: "mov", resolution: "4k" });
    expect(mov.estimate.usd).toBeCloseTo((await quote("wavespeed:bytedance/seedance-2.5/text-to-video", { options: { duration: 5 } })).estimate.usd, 9);
  });

  it("prices MachGen Gemini Omni 1.2 Flash reference images and offers its upscale at the list rates", async () => {
    const omni = "machgen:Gemini-Omni-1.2-Flash";
    const text = await quote(omni, { mode: "t2v", options: { duration: 5, resolution: "720p" } });
    const frame = await quote(omni, { mode: "i2v", refUrls: { first_frame: [image] }, options: { duration: 5, resolution: "720p" } });
    expect(text.estimate.usd).toBeCloseTo(5 * 0.069504, 9);
    expect(frame.estimate.usd).toBeCloseTo(5 * 0.069504 + 0.00168, 9);
    const upscale = `machgen:${MACHGEN_GEMINI_UPSCALE}`;
    const source = { refUrls: { video: [machgenTaskUrl("task-1", 8)] }, options: { source_seconds: 8 } };
    const standard = await quote(upscale, source, { inputDurationSeconds: 8 });
    expect(standard.request).toEqual({ model: "Gemini-Omni-1.2-Flash", task_type: "UPSCALE", prompt: "", video_config: { height: 1080, duration_secs: 8 }, src_task_ids: ["task-1"] });
    expect(standard.estimate.usd).toBeCloseTo(8 * 0.034752, 9);
    expect((await quote(upscale, { ...source, options: { ...source.options, resolution: "2160p" } }, { inputDurationSeconds: 8 })).estimate.usd).toBeCloseTo(8 * 0.139008, 9);
  });

  it("keeps the WaveSpeed Wan 3.0 list rates through its promotion", async () => {
    expect((await quote("wavespeed:alibaba/wan-3.0/text-to-video", { options: { duration: 5 } })).estimate.usd).toBeCloseTo(5 * 0.2, 9);
  });

  it("prices GPT-5.6 Sol at the Standard rates and states the research judge's Standard-rate cost", () => {
    expect(INTELLIGENCE_MODEL).toBe("gpt-5.6-sol");
    const sol = (tokens: CostHints) => computeEstimate({ provider: "openai", payload: { model: "gpt-5.6-sol" }, costHints: { cacheReadInputTokens: 0, cacheWriteInputTokens: 0, ...tokens } });
    expect(PRICING.openai["gpt-5.6-sol"]).toMatchObject({
      rate: { input: 5, cacheRead: 0.5, cacheWrite: 6.25, output: 30 },
      longContext: { aboveInputTokens: 272_000, rate: { input: 10, cacheRead: 1, cacheWrite: 12.5, output: 45 } },
    });
    const check = sol({ inputTokens: 720, outputTokens: 120 });
    expect(check.warnings).toEqual([]);
    expect(check.usd).toBeCloseTo(720 * 5 / 1e6 + 120 * 30 / 1e6, 12);
    expect(sol({ inputTokens: 300_000, outputTokens: 1000 }).usd).toBeCloseTo(300_000 * 10 / 1e6 + 1000 * 45 / 1e6, 12);
    const perCheck = `$${check.usd.toFixed(4)}`;
    const researchGuide = readFileSync(resolve(root, "docs/research-books.md"), "utf8");
    const reference = readFileSync(resolve(root, "docs/command-reference.md"), "utf8");
    expect(researchGuide).toContain(`that is about ${perCheck} per check, so 40 checks a day cost about $8.60 over a 30-day month and 120 about $26`);
    expect(reference).toContain(`costs about ${perCheck} at the Standard rates in force since 2026-12-01, using the token counts measured in Thailand research on 2026-11-27`);
    expect(check.usd * 40 * 30).toBeCloseTo(8.64, 9);
    expect(check.usd * 120 * 30).toBeCloseTo(25.92, 9);
    for (const text of [researchGuide, reference]) expect(text).not.toContain("0.0053");
  });

  it("reads the 2026-12-04 video boards, ranks Kling 4.0, MAGI-2 and Nunchux Wan 3.0 Prime and leaves only the new Nunchux image models as gaps", () => {
    for (const type of ["t2v", "i2v", "v2v", "r2v"] as const) expect(FRONTIER[type].capturedOn).toBe("2026-12-04");
    const boards = (id: string) => modelFrontierRankings(id).map(({ type, rank }) => [type, rank]);
    expect(boards("wavespeed:sand-ai/magi-2/text-to-video")).toEqual([["t2v", 7]]);
    expect(boards("wavespeed:sand-ai/magi-2/image-to-video")).toEqual([["i2v", 1]]);
    expect(boards("wavespeed:sand-ai/magi-2/reference-to-video")).toEqual([["r2v", 3]]);
    for (const id of ["fal:kling/v4/image-to-video", "fal:kling/v4/flash/image-to-video", "wavespeed:kwaivgi/kling-v4.0/image-to-video", "wavespeed:kwaivgi/kling-v4.0-flash/image-to-video", "nunchux:klingai/image-to-video/kling-4.0"]) {
      expect(boards(id), id).toEqual([["i2v", 6]]);
    }
    for (const id of ["fal:kling/v4/reference-to-video", "fal:kling/v4/flash/reference-to-video", "wavespeed:kwaivgi/kling-v4.0/reference-to-video", "nunchux:klingai/omni-video/kling-4.0-flash"]) {
      expect(boards(id), id).toEqual([["r2v", 10]]);
    }
    expect(boards("wavespeed:alibaba/wan-3.0-prime/text-to-video")).toEqual([["t2v", 1]]);
    expect(boards("nunchux:wan3.0-video-prime")).toEqual([["t2v", 1], ["r2v", 1]]);
    expect(Object.keys(FRONTIER_CATALOG_GAPS).filter((key) => key.startsWith("nunchux:")).sort()).toEqual(NUNCHUX_0322_IMAGE_GAPS);
  });
});
