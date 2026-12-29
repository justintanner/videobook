import { previewGeneration } from "./preview.js";
import { seedanceEditFailure } from "./seedance-edit.js";
import { describe, expect, it } from "vitest";
import { createKie } from "@apicity/kie";
import { MODEL_ENTRIES } from "./catalog.js";
import { resolveModel, UnknownModelError } from "./descriptor.js";
import { buildWireRequest, type RefParams } from "./request.js";
import { estimateGeneration } from "./cost.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { MACHGEN_GEMINI_UPSCALE, MACHGEN_RECAST, MACHGEN_TOPAZ_MODELS, machgenTaskUrl } from "./machgen.js";
import { OPERATIONS_BY_MEDIA, type MediaRefs, type ModeSpec, type Operation, type ResolvedModel } from "./types.js";

const SAMPLE_OPTIONS: Record<string, Record<string, unknown>> = {
  "fal:minimax/h3-max/insert-video": { start_time: 2, resume_time: 5 },
  "kie:grok-imagine/extend": { task_id: "task-1", extend_at: 1, extend_times: "6" },
  "kie:grok-imagine/upscale": { task_id: "task-1" },
  "elevenlabs:text-to-speech": { voice_id: "voice-1" },
  ...Object.fromEntries(["text-to-video", "image-to-video", "reference-to-video"].map((leaf) =>
    [`fal:minimax/h3/${leaf}/lora`, { loras: [{ path: "https://example.com/style.safetensors" }] }])),
  ...Object.fromEntries(MACHGEN_TOPAZ_MODELS.map((apiId) => [`machgen:${apiId}`, { source_seconds: 10 }])),
  [`machgen:${MACHGEN_GEMINI_UPSCALE}`]: { source_seconds: 10 },
  [`machgen:${MACHGEN_RECAST}`]: { source_seconds: 10 },
  "machgen:MiniMax-H3/sharpen": { source_height: 768 },
};

const SAMPLE_REFS: Record<string, MediaRefs> = {
  ...Object.fromEntries(MACHGEN_TOPAZ_MODELS.map((apiId) => [`machgen:${apiId}`, { video: [machgenTaskUrl("task-1", 10)] }])),
  [`machgen:${MACHGEN_GEMINI_UPSCALE}`]: { video: [machgenTaskUrl("task-1", 10)] },
  [`machgen:${MACHGEN_RECAST}`]: { video: [machgenTaskUrl("task-1", 10)], image: ["https://example.com/image0.png"] },
  "kie:grok-imagine/image-to-video": { image: ["https://example.com/image0.png"] },
  "machgen:MiniMax-H3/upscale": { video: [machgenTaskUrl("task-1", 10)] },
  "machgen:MiniMax-H3/sharpen": { video: [machgenTaskUrl("task-1", 10)] },
};

const RETIRED_ENTRIES = MODEL_ENTRIES.filter((entry) => entry.retired);
const RUNNABLE_ENTRIES = MODEL_ENTRIES.filter((entry) => !entry.retired && !entry.operations.includes("layer_image"));

const SAMPLE_REF_PARAMS: Record<string, RefParams> = {
  "wavespeed:runwayml/aleph-2": { keyframe: [{ timestamp_s: 2 }] },
};

const SAMPLE_PROMPTS: Record<string, string> = {
  "kie:bytedance/seed-audio-1-5-text-to-audio": 'A narrator says: "A red fox in snow."',
};

function sampleRefs(model: ResolvedModel, mode: ModeSpec): MediaRefs {
  const preset = SAMPLE_REFS[model.id];
  if (preset) return preset;
  const refs: MediaRefs = {};
  for (const slot of model.slots) {
    if (!mode.roles.includes(slot.role)) continue;
    const count = Math.max(slot.min, 1);
    refs[slot.role] = Array.from({ length: count }, (_, index) => `https://example.com/${slot.role}${index}.png`);
  }
  if (mode.id === "i2v" && !mode.requireAny?.includes("image")) delete refs.image;
  return refs;
}

function requiredOptions(model: ResolvedModel): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  for (const option of model.options) {
    if (!option.required) continue;
    options[option.name] = option.enumValues[0]
      ?? (option.valueType === "number" || option.valueType === "integer" ? option.minimum ?? 1 : "value");
  }
  return { ...options, ...SAMPLE_OPTIONS[model.id] };
}

const KIE_MEDIA_TYPES = createKie({ apiKey: "" }).modelInputSchemas as Record<string, { type: string } | undefined>;

describe("media catalog contract", () => {
  it("declares only operations of each model's own media", () => {
    for (const entry of MODEL_ENTRIES) {
      const allowed: readonly Operation[] = OPERATIONS_BY_MEDIA[entry.media];
      expect(entry.operations.filter((operation) => !allowed.includes(operation)), entry.id).toEqual([]);
    }
  });

  it("has unique model ids", () => {
    const ids = MODEL_ENTRIES.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(MODEL_ENTRIES.map((entry) => [entry.id]))("%s resolves against apicity", (id) => {
    const model = resolveModel(id);
    expect(model.title.length).toBeGreaterThan(0);
    for (const mode of model.modes) {
      for (const role of mode.roles) {
        expect(model.slots.map((slot) => slot.role)).toContain(role);
      }
    }
    const kieType = model.provider === "kie" ? KIE_MEDIA_TYPES[model.apiId]?.type : undefined;
    if (kieType) expect(kieType).toBe(model.media);
  });

  it.each(RETIRED_ENTRIES.map((entry) => [entry.id]))("%s refuses every mode and every estimate with its retirement message", async (id) => {
    const model = resolveModel(id);
    expect(model.retired).toMatch(/^(Kie|Google) retired .+ on 2026-12-0\d; .+ replaces it: use [a-z]+:\S+\.$/u);
    for (const mode of model.modes) {
      const call = { prompt: "a red fox in snow", refUrls: sampleRefs(model, mode), options: requiredOptions(model), mode: mode.id };
      expect(buildWireRequest(model, call), `${id} mode ${mode.id}`).toEqual({ ok: false, error: model.retired });
      expect(await estimateGeneration(model, call), `${id} mode ${mode.id}`).toEqual({ ok: false, error: model.retired });
    }
  });

  it.each(RUNNABLE_ENTRIES.map((entry) => [entry.id]))("%s builds a valid request for every mode", (id) => {
    const model = resolveModel(id);
    const prompt = SAMPLE_PROMPTS[id] ?? "a red fox in snow";
    for (const mode of model.modes) {
      const built = buildWireRequest(model, {
        prompt: model.promptField ? prompt : undefined,
        refUrls: sampleRefs(model, mode),
        refParams: SAMPLE_REF_PARAMS[id],
        options: requiredOptions(model),
        mode: mode.id,
      });
      expect(built, `${id} mode ${mode.id}`).toMatchObject({ ok: true });
    }
  });

  it.each(RUNNABLE_ENTRIES.map((entry) => [entry.id]))("%s has a cost estimate path", async (id) => {
    const model = resolveModel(id);
    const mode = model.modes[0]!;
    const prompt = SAMPLE_PROMPTS[id] ?? "a red fox in snow";
    const result = await estimateGeneration(model, {
      prompt: model.promptField ? prompt : undefined,
      refUrls: sampleRefs(model, mode),
      refParams: SAMPLE_REF_PARAMS[id],
      options: requiredOptions(model),
      mode: mode.id,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.estimate.usd).toBeGreaterThanOrEqual(0);
  });
});

describe("media request building", () => {
  it("fills catalog and apicity defaults for a minimal seedance request", () => {
    const built = buildWireRequest(resolveModel("kie:bytedance/seedance-2-5"), { prompt: "a cat" });
    expect(built).toMatchObject({
      ok: true,
      request: {
        model: "bytedance/seedance-2-5",
        input: { prompt: "a cat", resolution: "1080p", aspect_ratio: "9:16", duration: 12, generate_audio: true, return_last_frame: false },
      },
    });
  });

  it("forces adaptive aspect ratio when seedance gets a frame", () => {
    const built = buildWireRequest(resolveModel("kie:bytedance/seedance-2-5"), {
      prompt: "a cat",
      refUrls: { first_frame: ["https://example.com/a.png"] },
      options: { aspect_ratio: "16:9" },
      mode: "i2v",
    });
    expect(built).toMatchObject({ ok: true, request: { input: { first_frame_url: "https://example.com/a.png", aspect_ratio: "adaptive" } } });
  });

  it("writes nested prompts and aliased options", () => {
    const built = buildWireRequest(resolveModel("kie:google/gemini-3-8-flash-tts"), {
      prompt: "Hello there",
      options: { voice: "Kore", style: "warm" },
    });
    expect(built).toMatchObject({
      ok: true,
      request: {
        input: {
          speakers: [{ speaker_id: "Speaker 1", voice_name: "Kore" }],
          dialogue_turns: [{ speaker_id: "Speaker 1", text: "Hello there", style: "warm" }],
        },
      },
    });
  });

  it("spreads one role over several provider fields", () => {
    const built = buildWireRequest(resolveModel("fal:bria/fibo-edit-1.5/product-holding"), {
      prompt: "hold it",
      refUrls: { image: ["https://example.com/person.png", "https://example.com/p1.png", "https://example.com/p2.png"] },
    });
    expect(built).toMatchObject({
      ok: true,
      request: {
        instruction: "hold it",
        person_image_url: "https://example.com/person.png",
        product_image_urls: ["https://example.com/p1.png", "https://example.com/p2.png"],
      },
    });
  });

  it("wraps reference URLs in provider objects", () => {
    const xai = buildWireRequest(resolveModel("xai:grok-imagine-video"), {
      prompt: "move",
      refUrls: { first_frame: ["https://example.com/a.png"] },
    });
    expect(xai).toMatchObject({ ok: true, request: { model: "grok-imagine-video", image: { url: "https://example.com/a.png" } } });
  });

  it("rejects refs, options and prompts the model cannot take", () => {
    const seedance = resolveModel("kie:bytedance/seedance-2-5");
    expect(buildWireRequest(seedance, { prompt: "x", options: { colour: "red" } })).toMatchObject({ ok: false, error: expect.stringContaining("options.colour") });
    expect(buildWireRequest(seedance, { prompt: "x", options: { first_frame_url: "u" } })).toMatchObject({ ok: false, error: expect.stringContaining("refs") });
    expect(buildWireRequest(seedance, { prompt: "x", options: { duration: 999 } })).toMatchObject({ ok: false, error: expect.stringContaining("Duration:") });
    const nano = resolveModel("kie:nano-banana-2-1");
    expect(buildWireRequest(nano, { prompt: "x", refUrls: { video: ["u"] } })).toMatchObject({ ok: false, error: expect.stringContaining("video") });
    expect(buildWireRequest(nano, { prompt: "x", refUrls: { image: Array.from({ length: 11 }, () => "u") } })).toMatchObject({ ok: false, error: expect.stringContaining("at most 10") });
    expect(buildWireRequest(nano, {})).toMatchObject({ ok: false, error: expect.stringContaining("requires a prompt") });
  });

  it("sets the Seedance US task from the chosen mode", () => {
    const model = resolveModel("fal:bytedance/seedance-2.5/us/reference-to-video");
    const video = { video: ["https://example.com/clip.mp4"] };
    expect(buildWireRequest(model, { prompt: "x", refUrls: video })).toMatchObject({ ok: true, request: { task: "reference" } });
    expect(buildWireRequest(model, { prompt: "x", refUrls: video, mode: "v2v" })).toMatchObject({ ok: true, request: { task: "editing" } });
    expect(buildWireRequest(model, { prompt: "x", refUrls: video, mode: "extend" })).toMatchObject({ ok: true, request: { task: "extension" } });
    expect(buildWireRequest(model, { prompt: "x", refUrls: { image: ["https://example.com/a.png"] }, mode: "v2v" }))
      .toMatchObject({ ok: false, error: expect.stringContaining("needs one of: video") });
  });

  it("sends start images as first frames and keeps catalog request defaults", () => {
    expect(buildWireRequest(resolveModel("fal:bytedance/seedance-2.0/us/image-to-video"), {
      prompt: "x",
      refUrls: { first_frame: ["https://example.com/a.png"], last_frame: ["https://example.com/b.png"] },
    })).toMatchObject({ ok: true, request: { image_url: "https://example.com/a.png", end_image_url: "https://example.com/b.png" } });
    expect(buildWireRequest(resolveModel("fal:mirelo-ai/sfx2.0/video-to-video"), {
      prompt: "rain on a tin roof",
      refUrls: { video: ["https://example.com/clip.mp4"] },
    })).toMatchObject({ ok: true, request: { text_prompt: "rain on a tin roof", num_samples: 1 } });
    expect(buildWireRequest(resolveModel("fal:pixverse/music-video/vibemv"), {
      refUrls: { audio: ["https://example.com/song.mp3"], image: ["https://example.com/hero.png", "https://example.com/style.png"] },
      options: { style: "Custom" },
    })).toMatchObject({ ok: true, request: { image_url: "https://example.com/hero.png", style_image_url: "https://example.com/style.png" } });
  });

  it("requires a source image for Bria guided background removal", () => {
    const model = resolveModel("fal:bria/guided-remove-background");
    expect(buildWireRequest(model, {})).toMatchObject({ ok: false, error: expect.stringContaining("requires at least 1 image ref") });
    expect(buildWireRequest(model, { refUrls: { image: ["https://example.com/a.png"] } }))
      .toMatchObject({ ok: true, request: { image_url: "https://example.com/a.png" } });
  });

  it("coerces numeric option strings", () => {
    const built = buildWireRequest(resolveModel("kie:bytedance/seedance-2-5"), { prompt: "x", options: { duration: "13" } });
    expect(built).toMatchObject({ ok: true, request: { input: { duration: 13 } } });
  });

  it("wires the fal 0.16.3 models and prices them from the cost rows", async () => {
    const text = resolveModel("fal:blackforestlabs/flux-3-max/text-to-video");
    const image = resolveModel("fal:blackforestlabs/flux-3-max/image-to-video");
    const keyframes = resolveModel("fal:blackforestlabs/flux-3-max/keyframes-to-video");
    const fibo = resolveModel("fal:bria/fibo-2/generate");
    const fiboEdit = resolveModel("fal:bria/fibo-2/edit");
    const reframe = resolveModel("fal:minimax/h3-max/reframe-video");

    expect(text.options.map((option) => option.name)).toEqual(expect.arrayContaining(["generate_audio", "duration", "resolution"]));
    expect(text.slots.map((slot) => slot.role)).toEqual([]);
    expect(image.slots.map((slot) => slot.role)).toEqual(["first_frame", "last_frame"]);
    expect(keyframes.slots.find((slot) => slot.role === "image")).toMatchObject({ min: 1, max: 10 });
    expect(fiboEdit.slots.find((slot) => slot.role === "image")).toMatchObject({ min: 1, max: 4 });
    expect(fibo.promptField).toBe("prompt");
    expect(fiboEdit.promptField).toBe("instruction");
    expect(reframe.entry.operations).toEqual(["edit_video"]);
    expect(reframe.slots.find((slot) => slot.role === "video")).toMatchObject({ min: 1, max: 1 });

    expect(buildWireRequest(text, { prompt: "a red fox" })).toMatchObject({
      ok: true,
      request: { prompt: "a red fox", duration: 12, resolution: "4K", generate_audio: true, aspect_ratio: "9:16", reasoning_level: "high" },
    });
    expect(buildWireRequest(image, {
      prompt: "a red fox",
      refUrls: { first_frame: ["https://example.com/start.png"], last_frame: ["https://example.com/end.png"] },
    })).toMatchObject({
      ok: true,
      request: { image_url: "https://example.com/start.png", end_image_url: "https://example.com/end.png", generate_audio: true },
    });
    expect(buildWireRequest(keyframes, {
      prompt: "a red fox",
      refUrls: { image: ["https://example.com/a.png", "https://example.com/b.png"] },
    })).toMatchObject({
      ok: true,
      request: {
        keyframes: [
          { image_url: "https://example.com/a.png", frame_index: 0 },
          { image_url: "https://example.com/b.png", frame_index: 288 },
        ],
      },
    });
    expect(buildWireRequest(keyframes, {
      prompt: "a red fox",
      refUrls: { image: ["https://example.com/a.png", "https://example.com/b.png", "https://example.com/c.png"] },
      options: { duration: 10 },
    })).toMatchObject({
      ok: true,
      request: {
        duration: 10,
        keyframes: [
          { image_url: "https://example.com/a.png", frame_index: 0 },
          { image_url: "https://example.com/b.png", frame_index: 120 },
          { image_url: "https://example.com/c.png", frame_index: 240 },
        ],
      },
    });
    const structured = buildWireRequest(fibo, {
      prompt: "a red fox",
      options: { vgl: { short_description: "a red fox in snow", objects: [] } },
    });
    expect(structured).toMatchObject({
      ok: true,
      request: { prompt: "a red fox", vgl: { short_description: "a red fox in snow" } },
    });
    expect(buildWireRequest(fiboEdit, {
      prompt: "make the sky orange",
      refUrls: { image: ["https://example.com/a.png", "https://example.com/b.png", "https://example.com/c.png", "https://example.com/d.png"] },
    })).toMatchObject({
      ok: true,
      request: { instruction: "make the sky orange", image_urls: [
        "https://example.com/a.png",
        "https://example.com/b.png",
        "https://example.com/c.png",
        "https://example.com/d.png",
      ] },
    });
    expect(buildWireRequest(fiboEdit, {
      prompt: "too many",
      refUrls: { image: Array.from({ length: 5 }, (_, index) => `https://example.com/${index}.png`) },
    })).toMatchObject({ ok: false, error: expect.stringContaining("at most 4") });
    expect(buildWireRequest(reframe, {
      prompt: "extend the room",
      refUrls: { video: ["https://example.com/clip.mp4"] },
      options: { aspect_ratio: "9:16", resolution: "480p" },
    })).toMatchObject({
      ok: true,
      request: { prompt: "extend the room", video_url: "https://example.com/clip.mp4", aspect_ratio: "9:16", resolution: "480p" },
    });

    const textCost = await estimateGeneration(text, { prompt: "a red fox", options: { duration: 5, resolution: "720p" } });
    const hdCost = await estimateGeneration(text, { prompt: "a red fox", options: { duration: 10, resolution: "1080p" } });
    const silent = await estimateGeneration(text, { prompt: "a red fox", options: { duration: 5, resolution: "720p", generate_audio: false } });
    const fiboCost = await estimateGeneration(fibo, { prompt: "a red fox" });
    const editCost = await estimateGeneration(fiboEdit, {
      prompt: "make the sky orange",
      refUrls: { image: ["https://example.com/a.png"] },
    });
    expect(textCost.ok && hdCost.ok && silent.ok && fiboCost.ok && editCost.ok).toBe(true);
    if (textCost.ok) expect(textCost.estimate.usd).toBeCloseTo(5 * 0.17);
    if (hdCost.ok) expect(hdCost.estimate.usd).toBeCloseTo(10 * 0.29);
    if (silent.ok) expect(silent.estimate.usd).toBeCloseTo(5 * 0.17);
    if (fiboCost.ok) expect(fiboCost.estimate.usd).toBeCloseTo(0.04);
    if (editCost.ok) expect(editCost.estimate.usd).toBeCloseTo(0.04);
  });

  it("names unknown models", () => {
    expect(() => resolveModel("kie:not-a-model")).toThrow(UnknownModelError);
    expect(() => resolveModel("generate_kie_seedance_2_5_video")).toThrow(/list_generation_models/);
  });
});

describe("prompt dialects", () => {
  const image = "0198c2a0-0000-7000-8000-000000000001";
  const frame = "0198c2a0-0000-7000-8000-000000000002";

  it("expands slot tokens before the model dialect", () => {
    const refs: MediaRefs = { image: [image], first_frame: [frame] };
    expect(applyPromptDialect("seedance", "@firstframe walks to @image1", refs)).toBe("walks to @Image1");
    expect(applyPromptDialect("natural", `put @${image} here`, { image: [image] })).toBe("put reference image 1 here");
    expect(applyPromptDialect("brackets", "@image1 dances", { image: [image] })).toBe("[Image 1] dances");
  });
});

describe("Seedance 2.5 edit mode", () => {
  const model = resolveModel("kie:bytedance/seedance-2-5");
  const refs = { video: ["https://example.test/source.mp4"], image: ["https://example.test/owner.png"] };

  it("overrides stale settings consistently in previews and wire requests", () => {
    const options = { duration: 13, aspect_ratio: "9:16", resolution: "720p" };
    const built = buildWireRequest(model, { prompt: "Animate the owner", mode: "v2v", refUrls: refs, options });
    expect(built).toMatchObject({ ok: true, input: { duration: -1, aspect_ratio: "adaptive", resolution: "720p" } });
    const preview = previewGeneration({ model: model.id, prompt: "Animate the owner", mode: "v2v", refs, options });
    expect(preview.ok && preview.preview.payload).toEqual(built.ok && built.request);
    expect(buildWireRequest(model, { prompt: "x", mode: "r2v", refUrls: refs, options }))
      .toMatchObject({ ok: true, input: options });
    expect(buildWireRequest(model, { prompt: "x", refUrls: refs, options }))
      .toMatchObject({ ok: true, input: options });
  });

  it("requires one source and leaves Wan modes unchanged", () => {
    expect(buildWireRequest(model, { prompt: "x", mode: "v2v" }).ok).toBe(false);
    expect(buildWireRequest(model, { prompt: "x", mode: "v2v", refUrls: { video: [...refs.video, ...refs.video] } }).ok).toBe(false);
    expect(resolveModel("kie:wan/3-0-video").modes.map((mode) => mode.id)).toEqual(["t2v", "i2v", "r2v"]);
  });

  it("prices source-length output and input instead of the lightning default", async () => {
    const estimate = await estimateGeneration(model, { prompt: "x", mode: "v2v", refUrls: refs }, { inputDurationSeconds: 8 });
    expect(estimate).toMatchObject({ ok: true, estimate: { breakdown: { units: 16 }, warnings: [] } });
  });

  it("makes provider-classified editing failures actionable without rewriting unrelated failures", () => {
    const message = "Seedance identified your task as video editing; ratio must be adaptive; duration must be -1";
    expect(seedanceEditFailure(model.id, message)).toContain("Select Edit video (mode v2v)");
    expect(seedanceEditFailure(model.id, "Unavailable")).toBe("Unavailable");
    expect(seedanceEditFailure("kie:wan/3-0-video", message)).toBe(message);
  });
});

describe("FLUX 3 Klein", () => {
  for (const suffix of ["text-to-image", "edit-image"]) {
    const id = `kie:flux-3/klein-${suffix}`;
    const refUrls = suffix === "edit-image" ? { image: ["https://example.com/source.png"] } : {};

    it(`${id} exposes defaults and validates dimensions and image counts`, () => {
      const model = resolveModel(id);
      expect(model.entry.hidden).not.toBe(true);
      expect(model.title).toContain("FLUX 3 Klein");
      expect(buildWireRequest(model, { prompt: "a fox", refUrls })).toMatchObject({
        ok: true,
        input: { resolution: "2K", aspect_ratio: "9:16", num_images: 1, output_format: "png" },
      });
      for (const options of [{ width: 512 }, { width: 128, height: 512 }, { num_images: 2 }]) {
        expect(buildWireRequest(model, { prompt: "a fox", refUrls, options }).ok).toBe(false);
      }
      expect(buildWireRequest(model, { prompt: "a fox", refUrls, options: { width: 1024, height: 768 } }).ok).toBe(true);
      if (suffix === "edit-image") {
        expect(buildWireRequest(model, { prompt: "a fox" }).ok).toBe(false);
        expect(buildWireRequest(model, { prompt: "a fox", refUrls: { image: Array<string>(11).fill("https://example.com/source.png") } }).ok).toBe(false);
      }
    });

    it.each([["1K", 0.008], ["2K", 0.0125], ["4K", 0.0325]] as const)(`${id} prices %s per output image`, async (resolution, usd) => {
      const result = await estimateGeneration(resolveModel(id), { prompt: "a fox", refUrls, options: { resolution, num_images: 1 } });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.estimate.usd).toBeCloseTo(usd);
        expect(result.estimate.warnings).toEqual([]);
      }
    });
  }
});
