import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FRONTIER, PRICING, type CostHints } from "@apicity/cost";
import { FAL_ENDPOINT_REQUEST_SCHEMAS } from "@apicity/fal/zod";
import { HappyWanVideoPrimeRequestSchema } from "@apicity/kie/zod";
import { MACHGEN_AUDIO_MODELS, MachGenGenerateRequestSchema } from "@apicity/machgen";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { modelFrontierRankings } from "./frontier.js";
import { MACHGEN_SPEECH_MODELS } from "./machgen.js";
import { modelFamily } from "./model-family.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";

const IMAGE = "https://example.test/fox.png";
const VIDEO = "https://example.test/harbor.mp4";
const GEORGE = "JBFqnCBsd6RMkjVDRZzb";
const SARAH = "933563129e564b19a115bedd57b7406a";
const MP3 = "mp3_44100_128";

function wire(id: string, input: WireRequestInput): Record<string, unknown> {
  const built = buildWireRequest(resolveModel(id), input);
  if (!built.ok) throw new Error(`${id}: ${built.error}`);
  return built.request;
}

function refusal(id: string, input: WireRequestInput): string {
  const built = buildWireRequest(resolveModel(id), input);
  return built.ok ? "" : built.error;
}

async function priced(id: string, input: WireRequestInput, hints: CostHints = {}) {
  const result = await estimateGeneration(resolveModel(id), input, hints);
  if (!result.ok) throw new Error(`${id}: ${result.error}`);
  return result.estimate;
}

function boards(id: string): Array<[string, number]> {
  return modelFrontierRankings(id).map(({ type, rank }) => [type, rank]);
}

function options(id: string): Record<string, { enumValues: Array<string | number>; minimum?: number; maximum?: number; defaultValue?: unknown }> {
  return Object.fromEntries(resolveModel(id).options.map((option) => [option.name, option]));
}

function familyOf(id: string): string {
  const model = resolveModel(id);
  return modelFamily(model).family.id;
}

describe("apicity 0.33.9 catalog adoption", () => {
  let restoreFal: () => void;

  beforeAll(() => {
    restoreFal = installFalDynamicEstimator(null);
  });

  afterAll(() => {
    restoreFal();
  });

  it("catalogs MachGen Eleven v4, Fish Audio S3 Pro and Fish Audio Drama 3 as speech and dialogue models", () => {
    expect(MACHGEN_AUDIO_MODELS).toEqual(["Eleven-v4", "Fish-S3-Pro", "Fish-Drama-3"]);
    expect(MACHGEN_SPEECH_MODELS).toEqual([
      "Eleven-v4", "Eleven-v4/dialogue",
      "Fish-S3-Pro", "Fish-S3-Pro/dialogue",
      "Fish-Drama-3", "Fish-Drama-3/dialogue",
    ]);
    for (const [id, operation, title, family] of [
      ["machgen:Eleven-v4", "speech", "Eleven v4 (MachGen)", "audio:eleven-v4"],
      ["machgen:Eleven-v4/dialogue", "dialogue", "Eleven v4 Dialogue (MachGen)", "audio:eleven-v4-dialogue"],
      ["machgen:Fish-S3-Pro", "speech", "Fish Audio S3 Pro (MachGen)", "audio:fish-audio-s3-pro"],
      ["machgen:Fish-S3-Pro/dialogue", "dialogue", "Fish Audio S3 Pro Dialogue (MachGen)", "audio:fish-audio-s3-pro-dialogue"],
      ["machgen:Fish-Drama-3", "speech", "Fish Audio Drama 3 (MachGen)", "audio:fish-audio-drama-3"],
      ["machgen:Fish-Drama-3/dialogue", "dialogue", "Fish Audio Drama 3 Dialogue (MachGen)", "audio:fish-audio-drama-3-dialogue"],
    ] as const) {
      const model = resolveModel(id);
      expect(model, id).toMatchObject({ provider: "machgen", media: "audio", title });
      expect(model.entry.operations, id).toEqual([operation]);
      expect(model.entry.hidden, id).toBeUndefined();
      expect(model.slots, id).toEqual([]);
      expect(familyOf(id), id).toBe(family);
      expect(boards(id), id).toEqual([]);
    }
    expect(MODEL_ENTRIES.filter((entry) => familyOf(entry.id) === "audio:eleven-v4").map((entry) => entry.id).sort()).toEqual([
      "kie:elevenlabs/text-to-speech-v4",
      "machgen:Eleven-v4",
      "wavespeed:elevenlabs/eleven-v4",
    ]);
  });

  it("offers each MachGen speech surface's own settings with a premade voice by default", () => {
    expect(Object.keys(options("machgen:Eleven-v4"))).toEqual(["voice_id", "stability", "similarity_boost", "apply_text_normalization"]);
    expect(Object.keys(options("machgen:Eleven-v4/dialogue"))).toEqual(["voice_id", "turns", "stability", "similarity_boost", "apply_text_normalization"]);
    const fishSettings = ["apply_text_normalization", "normalization_language", "temperature", "top_p", "repetition_penalty", "volume"];
    for (const model of ["Fish-S3-Pro", "Fish-Drama-3"]) {
      expect(Object.keys(options(`machgen:${model}`)), model).toEqual(["voice_id", "speed", ...fishSettings]);
      expect(Object.keys(options(`machgen:${model}/dialogue`)), model).toEqual(["voice_id", "turns", ...fishSettings]);
      expect(options(`machgen:${model}`).speed).toMatchObject({ minimum: 0.5, maximum: 2 });
      expect(options(`machgen:${model}`).voice_id?.defaultValue).toBe(SARAH);
    }
    expect(options("machgen:Eleven-v4").voice_id?.defaultValue).toBe(GEORGE);
    expect(options("machgen:Eleven-v4").apply_text_normalization?.enumValues).toEqual(["auto", "on", "off"]);
  });

  it("sends speech as a T2S task in mp3 and prices it by MachGen's characters or UTF-8 bytes", async () => {
    const eleven = wire("machgen:Eleven-v4", { prompt: "Hello there.", options: { stability: 0.4, apply_text_normalization: "on" } });
    expect(eleven).toEqual({
      model: "Eleven-v4",
      task_type: "T2S",
      prompt: "Hello there.",
      audio_config: { voice_id: GEORGE, stability: 0.4, apply_text_normalization: "on", output_format: MP3 },
    });
    expect(MachGenGenerateRequestSchema.safeParse(eleven).success).toBe(true);
    const fish = wire("machgen:Fish-S3-Pro", { prompt: "Hello there.", options: { voice_id: "custom-voice", speed: 1.5 } });
    expect(fish).toEqual({
      model: "Fish-S3-Pro",
      task_type: "T2S",
      prompt: "Hello there.",
      audio_config: { voice_id: "custom-voice", speed: 1.5, output_format: MP3 },
    });
    expect(MachGenGenerateRequestSchema.safeParse(fish).success).toBe(true);

    for (const [id, prompt, usd] of [
      ["machgen:Eleven-v4", "Hello there.", 12 * 0.00008],
      ["machgen:Fish-S3-Pro", "Hello there.", 12 * 0.000015],
      ["machgen:Fish-Drama-3", "Hello there.", 12 * 0.00005],
      ["machgen:Fish-Drama-3", "Grüße", 7 * 0.00005],
    ] as const) {
      const estimate = await priced(id, { prompt });
      expect(estimate.usd, `${id} ${prompt}`).toBeCloseTo(usd, 12);
      expect(estimate.warnings, id).toEqual([]);
    }

    expect(refusal("machgen:Eleven-v4", {})).toBe("machgen:Eleven-v4 requires a prompt");
    expect(refusal("machgen:Fish-S3-Pro", { prompt: "x", options: { speed: 3 } })).toMatch(/^Speed:/u);
    expect(refusal("machgen:Fish-S3-Pro", { prompt: "x".repeat(1001) })).toContain("Fish-S3-Pro T2S accepts at most 1000 characters; got 1001");
    expect(refusal("machgen:Eleven-v4", { prompt: "x".repeat(10_000) })).toBe("");
    expect(refusal("machgen:Eleven-v4", { prompt: "x", options: { speed: 1.2 } })).toContain("options.speed: not an option of machgen:Eleven-v4");
  });

  it("sends dialogue as a T2D task from one prompt or from turns, never both", async () => {
    const single = wire("machgen:Eleven-v4/dialogue", { prompt: "Hello there." });
    expect(single).toEqual({
      model: "Eleven-v4",
      task_type: "T2D",
      prompt: "",
      audio_config: { turns: [{ voice_id: GEORGE, text: "Hello there." }], output_format: MP3 },
    });
    expect(MachGenGenerateRequestSchema.safeParse(single).success).toBe(true);
    const turns = [{ voice_id: "a", text: "Hi" }, { voice_id: "b", text: "Hello" }];
    const conversation = wire("machgen:Fish-Drama-3/dialogue", { options: { turns, volume: -3 } });
    expect(conversation).toEqual({
      model: "Fish-Drama-3",
      task_type: "T2D",
      prompt: "",
      audio_config: { turns, volume: -3, output_format: MP3 },
    });
    expect(MachGenGenerateRequestSchema.safeParse(conversation).success).toBe(true);

    expect((await priced("machgen:Eleven-v4/dialogue", { options: { turns } })).usd).toBeCloseTo(7 * 0.00008, 12);
    expect((await priced("machgen:Fish-Drama-3/dialogue", { prompt: "Hello there." })).usd).toBeCloseTo(25 * 0.00005, 12);

    expect(refusal("machgen:Eleven-v4/dialogue", {})).toBe("Prompt: Required: the words to speak, or turns");
    expect(refusal("machgen:Eleven-v4/dialogue", { prompt: "x", options: { turns } })).toBe("Turns: give the dialogue as turns or as one prompt, not both");
    const many = Array.from({ length: 21 }, (_, index) => ({ voice_id: "a", text: `line ${index}` }));
    expect(refusal("machgen:Fish-S3-Pro/dialogue", { options: { turns: many } })).toMatch(/^Turns:/u);
    const voices = Array.from({ length: 11 }, (_, index) => ({ voice_id: `voice-${index}`, text: "Hi" }));
    expect(refusal("machgen:Eleven-v4/dialogue", { options: { turns: voices } })).toContain("accepts at most 10 distinct voices; got 11");
    expect(refusal("machgen:Eleven-v4/dialogue", { prompt: "x".repeat(2001) })).toContain("Eleven-v4 T2D accepts at most 2000 characters; got 2001");
  });

  it("keeps Kie HappyWan Prime at 1080P and prices its new 4K tier with and without HDR", async () => {
    expect(options("kie:happywan/video-prime")).toMatchObject({
      resolution: { enumValues: ["480P", "720P", "1080P", "4K"], defaultValue: "1080P" },
      dynamic_range: { enumValues: ["sdr", "hdr"], defaultValue: "sdr" },
    });
    expect(resolveModel("kie:happywan/video-prime").entry.pinnedDefaults).toEqual(["resolution"]);
    expect(options("kie:happywan/video")).not.toHaveProperty("dynamic_range");
    expect(options("kie:happywan/video").resolution?.enumValues).toEqual(["480P", "720P", "1080P"]);

    const request = wire("kie:happywan/video-prime", { prompt: "A red kite", mode: "t2v" });
    expect(request).toMatchObject({ model: "happywan/video-prime", input: { resolution: "1080P", dynamic_range: "sdr", duration: 12 } });
    expect(HappyWanVideoPrimeRequestSchema.safeParse(request).success).toBe(true);

    expect((await priced("kie:happywan/video-prime", { prompt: "A red kite", mode: "t2v" })).usd).toBeCloseTo(12 * 0.28, 9);
    expect((await priced("kie:happywan/video-prime", { prompt: "A red kite", mode: "t2v", options: { resolution: "4K", duration: 5 } })).usd).toBeCloseTo(5 * 0.51, 9);
    const hdr = await priced("kie:happywan/video-prime", { prompt: "A red kite", mode: "t2v", options: { resolution: "4K", dynamic_range: "hdr", duration: 5 } });
    expect(hdr.usd).toBeCloseTo(5 * 0.59, 9);
    expect(hdr.warnings).toEqual([]);

    expect(refusal("kie:happywan/video-prime", { prompt: "x", mode: "t2v", options: { dynamic_range: "hdr" } })).toContain('dynamic_range "hdr" is only supported when resolution is "4K"');
    expect(refusal("kie:happywan/video-prime", { prompt: "x", mode: "t2v", options: { resolution: "4K", aspect_ratio: "UHD" } })).toBe("");
    expect(refusal("kie:happywan/video-prime", { prompt: "x", mode: "t2v", options: { aspect_ratio: "DCI" } })).not.toBe("");
  });

  it("prices fal Krea 3 per image by size tier and reasoning level", async () => {
    expect(options("fal:krea/v3/text-to-image").reasoning_level?.enumValues).toEqual(["low", "medium", "high"]);
    const high = wire("fal:krea/v3/text-to-image", { prompt: "a fox", options: { image_size: "square_hd", reasoning_level: "high" } });
    expect(FAL_ENDPOINT_REQUEST_SCHEMAS["krea/v3/text-to-image"].safeParse(high).success).toBe(true);
    for (const [input, usd] of [
      [{ image_size: "square_hd" }, 0.03],
      [{ image_size: "square_hd", reasoning_level: "high" }, 0.05],
      [{ image_size: { width: 2048, height: 2048 } }, 0.06],
      [{ image_size: { width: 2048, height: 2048 }, reasoning_level: "high" }, 0.08],
    ] as const) {
      const estimate = await priced("fal:krea/v3/text-to-image", { prompt: "a fox", options: input });
      expect(estimate.usd, JSON.stringify(input)).toBeCloseTo(usd, 9);
      expect(estimate.warnings).toEqual([]);
    }
    const auto = await priced("fal:krea/v3/text-to-image", { prompt: "a fox" });
    expect(auto.usd).toBe(0);
    expect(auto.warnings.join(" ")).toContain("pass an explicit size to select the 1K ($0.03) or above-1K ($0.06) tier");
  });

  it("prices WaveSpeed Muse Video 2 at 0.08 USD per second", async () => {
    const cases: Array<[string, WireRequestInput]> = [
      ["wavespeed:meta/muse-video-2/text-to-video", { prompt: "a fox" }],
      ["wavespeed:meta/muse-video-2/reference-to-video", { prompt: "a fox", refUrls: { image: [IMAGE] } }],
      ["wavespeed:meta/muse-video-2/video-edit", { prompt: "a fox", refUrls: { video: [VIDEO] } }],
    ];
    for (const [id, input] of cases) {
      expect(PRICING.wavespeed[id.slice("wavespeed:".length)]).toMatchObject({ kind: "perUnit", unit: "seconds", rates: { "": 0.08 } });
      const estimate = await priced(id, input, { inputDurationSeconds: 6 });
      expect(estimate.usd, id).toBeCloseTo(12 * 0.08, 9);
      expect(estimate.warnings, id).toEqual([]);
    }
  });

  it("reads the 2026-12-18 and 2026-12-20 image boards, where GPT Image 2.5 Flare passes Nano Banana 3", () => {
    expect([FRONTIER.t2i.capturedOn, FRONTIER.i2i.capturedOn]).toEqual(["2026-12-18", "2026-12-20"]);
    for (const type of ["t2v", "i2v", "v2v", "r2v"] as const) expect(FRONTIER[type].capturedOn, type).toBe("2026-12-17");
    expect(boards("kie:gpt-image-2-5-flare-text-to-image")).toEqual([["t2i", 4]]);
    expect(boards("openai:gpt-image-2.5-flare")).toEqual([["t2i", 4], ["i2i", 5]]);
    expect(boards("wavespeed:openai/gpt-image-2.5-flare/edit")).toEqual([["i2i", 5]]);
    expect(boards("kie:nano-banana-3")).toEqual([["t2i", 5], ["i2i", 6]]);
    expect(boards("fal:google/nano-banana-3/edit")).toEqual([["i2i", 6]]);
    expect(boards("machgen:MAI-Image-2.7")).toEqual([["t2i", 6], ["i2i", 1]]);
  });

  it("leaves 0.33.9's speech-to-text and live endpoints and MachGen's multi-task n out of the catalog", () => {
    expect(PRICING.alibaba["qwen-audio-3.1-asr-flash-message"]).toBeDefined();
    expect(PRICING.google["gemini-3.5-transcribe-live"]).toBeDefined();
    expect(MODEL_ENTRIES.filter((entry) => /asr|transcribe/u.test(entry.id)).map((entry) => entry.id)).toEqual([]);
    for (const id of ["machgen:GPT-Image-2", "machgen:GPT-Image-2.6-Sunburst"]) {
      expect(wire(id, { prompt: "a fox" }), id).not.toHaveProperty("n");
      expect(Object.keys(options(id)), id).not.toContain("n");
    }
  });
});
