import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FRONTIER, FRONTIER_TYPES, frontier, type CostHints } from "@apicity/cost";
import { NanoBanana3RequestSchema } from "@apicity/kie/zod";
import { NANO_BANANA_3_MODEL, NANO_BANANA_3_OPTIONS } from "../trending/remake-config.js";
import { estimateTranscriptionPass } from "../trending/remake-preflight.js";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { FRONTIER_CATALOG_GAPS } from "./frontier-gaps.js";
import { IMAGE_VIDEO_FRONTIER_TYPES, frontierCatalogId, modelFrontierRankings } from "./frontier.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";

const prompt = "A paper lantern on a quiet street";
const image = "https://example.test/lantern.png";
const mask = "https://example.test/lantern-mask.png";
const video = "https://example.test/street.mp4";
const NB3_DEFAULTS = { aspect_ratio: "9:16", resolution: "2K", background: "auto", output_format: "auto" };

function wire(id: string, input: WireRequestInput) {
  const built = buildWireRequest(resolveModel(id), input);
  if (!built.ok) throw new Error(built.error);
  return built;
}

async function priced(id: string, input: WireRequestInput, hints: CostHints = {}) {
  const result = await estimateGeneration(resolveModel(id), input, hints);
  if (!result.ok) throw new Error(result.error);
  return result.estimate;
}

function boards(id: string): Array<[string, number]> {
  return modelFrontierRankings(id).map(({ type, rank }) => [type, rank]);
}

describe("apicity 0.33.0", () => {
  let restoreFal: () => void;

  beforeAll(() => {
    restoreFal = installFalDynamicEstimator(null);
  });

  afterAll(() => {
    restoreFal();
  });

  it("ranks models only on the six image and video boards, which all score by Elo", () => {
    const imageVideo = new Set<string>(IMAGE_VIDEO_FRONTIER_TYPES);
    expect(FRONTIER_TYPES.map(({ type }) => type).filter((type) => !imageVideo.has(type)))
      .toEqual(["stt", "stt-streaming", "tts", "tts-clone", "s2s", "music-vocal", "music-instrumental"]);
    for (const type of IMAGE_VIDEO_FRONTIER_TYPES) {
      expect(FRONTIER[type].metric.key, type).toBe("elo");
      expect(FRONTIER[type].capturedOn, type).toBe("2026-12-12");
      expect(frontier(type).every((row) => row.elo === row.score), type).toBe(true);
    }
    for (const type of ["stt", "stt-streaming", "s2s"] as const) {
      expect(frontier(type).every((row) => row.elo === undefined), type).toBe(true);
    }
    for (const [type, id, rank] of [
      ["tts", "fal:elevenlabs/tts/eleven-v4-turbo", 2],
      ["tts", "kie:google/gemini-3-8-flash-tts", 8],
      ["music-vocal", "fal:elevenlabs/music/v2.5", 9],
    ] as const) {
      expect(frontier(type).some((row) => row.rank === rank && frontierCatalogId(row) === id), id).toBe(true);
      expect(modelFrontierRankings(id), id).toEqual([]);
    }
  });

  it("shows the 2026-12-11 rank moves as they stand on the 2026-12-12 boards", () => {
    for (const id of ["kie:nano-banana-3", "nunchux:gemini-nano-banana-3", "google:gemini-nano-banana-3"]) expect(boards(id), id).toEqual([["t2i", 5], ["i2i", 5]]);
    expect(boards("kie:gpt-image-2-5-flare-text-to-image")).toEqual([["t2i", 4]]);
    expect(boards("kie:bytedance/seedance-2-5")).toEqual([["t2v", 7], ["i2v", 3], ["v2v", 3], ["r2v", 4]]);
    expect(boards("wavespeed:sand-ai/magi-2/image-to-video")).toEqual([["i2v", 2]]);
    expect(boards("kie:google/gemini-omni-flash-1-2")).toEqual([["t2v", 9], ["v2v", 2], ["r2v", 6]]);
    expect(boards("fal:heygen/heygen-video/text-to-video")).toEqual([]);
    expect(boards("fal:heygen/heygen-video/image-to-video")).toEqual([["i2v", 9]]);
    expect(boards("fal:heygen/heygen-video/reference-to-video")).toEqual([["r2v", 10]]);
    for (const id of ["fal:minimax/h3-max/text-to-video", "fal:minimax/h3-max-turbo/text-to-video"]) expect(boards(id), id).toEqual([["t2v", 10]]);
    for (const id of ["fal:minimax/h3-max/reference-to-video", "fal:minimax/h3-max-turbo/reference-to-video"]) expect(boards(id), id).toEqual([["r2v", 7]]);
  });

  it("records the new image and video board rows it does not catalog and wires none of the 0.33.0 additions", () => {
    expect(FRONTIER_CATALOG_GAPS["agnes:agnes-video-3.0-preview"]).toContain("Api City 0.33.0");
    expect(FRONTIER_CATALOG_GAPS["fal:sandAi.magi2.referenceToVideo"]).toContain("WaveSpeed");
    expect(FRONTIER_CATALOG_GAPS["googleflow:nano-banana-3"]).toContain("not a catalog provider");
    const ids = new Set(MODEL_ENTRIES.map((entry) => entry.id));
    for (const id of [
      "agnes:agnes-video-3.0-preview",
      "fal:sand-ai/magi-2/text-to-video",
      "fal:sand-ai/magi-2/reference-to-video",
      "kie:nano-banana-3-layer-decomposition",
      "kie:ai-music-api/generate",
      "kie:elevenlabs/text-to-speech-v4",
      "kie:elevenlabs/text-to-speech-v4-turbo",
      "fal:alibaba/qwen-audio-3.1-tts/plus",
      "alibaba:qwen-audio-3.1-tts-plus",
      "alibaba:fun-asr-realtime",
      "google:gemini-transcribe-live-1",
      "xai:grok-voice-3.0",
      "wavespeed:google/nano-banana-3/layer-decomposition",
      "wavespeed:google/nano-banana-3/text-to-vector",
      "wavespeed:google/nano-banana-3/upscale",
      "wavespeed:elevenlabs/eleven-v4",
      "wavespeed:elevenlabs/eleven-v4-turbo",
      "wavespeed:elevenlabs/scribe-v3",
      "wavespeed:heygen/voice",
      "wavespeed:mureka-ai/mureka-v9.5/generate-bgm",
    ]) {
      expect(ids.has(id), id).toBe(false);
    }
  });

  it("sends Kie Nano Banana 3 output_format auto, takes a video and a mask, and keeps its per-image prices", async () => {
    const id = "kie:nano-banana-3";
    const model = resolveModel(id);
    expect(model.options.find((option) => option.name === "output_format"))
      .toMatchObject({ defaultValue: "auto", enumValues: ["auto", "png", "jpeg", "jpg", "webp"] });
    expect(model.slots.map((slot) => [slot.role, slot.field, slot.min, slot.max])).toEqual([["image", "image_input", 0, 14], ["video", "video_url", 0, 1]]);
    expect(model.fieldSlots.map((slot) => [slot.field, slot.kind, slot.max])).toEqual([["mask_url", "image", 1]]);

    expect(wire(id, { prompt }).request).toEqual({ model: "nano-banana-3", input: { prompt, ...NB3_DEFAULTS } });
    const withVideo = wire(id, { prompt, refUrls: { image: [image], video: [video] } }).request;
    expect(withVideo).toEqual({ model: "nano-banana-3", input: { prompt, image_input: [image], ...NB3_DEFAULTS, video_url: video } });
    expect(NanoBanana3RequestSchema.safeParse(withVideo).success).toBe(true);

    const masked = { prompt, refUrls: { image: [image] }, fieldUrls: { mask_url: [mask] } };
    expect(buildWireRequest(model, masked)).toEqual({ ok: false, error: "Aspect ratio: aspect_ratio must be auto when mask_url is set" });
    const maskedAuto = wire(id, { ...masked, options: { aspect_ratio: "auto" } }).request;
    expect(maskedAuto).toEqual({ model: "nano-banana-3", input: { prompt, image_input: [image], ...NB3_DEFAULTS, aspect_ratio: "auto", mask_url: mask } });
    expect(NanoBanana3RequestSchema.safeParse(maskedAuto).success).toBe(true);
    expect(buildWireRequest(model, { ...masked, refUrls: { image: [image], video: [video] }, options: { aspect_ratio: "auto" } }))
      .toEqual({ ok: false, error: "Mask url: mask_url cannot be combined with video_url" });

    for (const [resolution, usd] of [["1K", 0.02], ["2K", 0.03], ["4K", 0.045], ["8K", 0.09]] as const) {
      for (const input of [
        { prompt, options: { resolution } },
        { prompt, refUrls: { image: [image], video: [video] }, options: { resolution } },
        { ...masked, options: { resolution, aspect_ratio: "auto" } },
      ]) {
        const estimate = await priced(id, input);
        expect(estimate.usd, resolution).toBeCloseTo(usd, 9);
        expect(estimate.warnings, resolution).toEqual([]);
      }
    }
  });

  it("keeps the nightly remake keyframe at 9:16 2K for $0.03 with output_format auto", async () => {
    const input = { prompt, refUrls: { image: [image, image] }, options: { ...NANO_BANANA_3_OPTIONS } };
    expect(wire(NANO_BANANA_3_MODEL, input).request).toEqual({ model: "nano-banana-3", input: { prompt, image_input: [image, image], ...NB3_DEFAULTS } });
    expect((await priced(NANO_BANANA_3_MODEL, input)).usd).toBeCloseTo(0.03, 9);
  });

  it("leaves the WaveSpeed Nano Banana 3 Edit mask out, since it needs an unset aspect ratio", () => {
    const model = resolveModel("wavespeed:google/nano-banana-3/edit");
    expect(model.fieldSlots).toEqual([]);
    expect(model.options.map((option) => option.name)).not.toContain("mask_image");
    expect(wire("wavespeed:google/nano-banana-3/edit", { prompt, refUrls: { image: [image] } }).request)
      .toEqual({ prompt, images: [image], aspect_ratio: "9:16", resolution: "2k" });
  });

  it("prices fal H3 Max Turbo reference-to-video at the 2026-12-11 card", async () => {
    const id = "fal:minimax/h3-max-turbo/reference-to-video";
    for (const [resolution, rate] of [["480P", 0.025], ["768P", 0.04], ["1080P", 0.08]] as const) {
      const estimate = await priced(id, { prompt, refUrls: { image: [image] }, options: { resolution } });
      expect(estimate.usd, resolution).toBeCloseTo(12 * rate, 9);
      expect(estimate.warnings, resolution).toEqual([expect.stringContaining("$0.024 per 1,000")]);
    }
    expect((await priced(id, { prompt, refUrls: { image: [image] } })).usd).toBeCloseTo(0.96, 9);
  });

  it("prices ElevenLabs Scribe v2 transcription at $0.20 an hour", () => {
    expect(estimateTranscriptionPass(3600)).toMatchObject({ usd: expect.closeTo(0.2, 9), warnings: [] });
  });

  it("sends fal's new safety checker default on the fal ElevenLabs and Gemini 3.8 audio models", () => {
    for (const id of ["fal:elevenlabs/music/v2.5", "fal:elevenlabs/tts/eleven-v4", "fal:elevenlabs/tts/eleven-v4-turbo", "fal:google/gemini-3.8-flash-tts", "fal:google/gemini-3.8-flash-lite-tts"]) {
      expect(resolveModel(id).options.find((option) => option.name === "enable_safety_checker"), id).toMatchObject({ defaultValue: true });
      expect(wire(id, { prompt }).input, id).toMatchObject({ enable_safety_checker: true });
    }
  });
});
