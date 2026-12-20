import { describe, expect, it } from "vitest";
import type { CostHints } from "@apicity/cost";
import {
  InfinitalkFromAudioRequestSchema,
  KlingAiAvatarProRequestSchema,
  KlingAiAvatarStandardRequestSchema,
  LongcatAvatar16RequestSchema,
  MediaGenerationRequestSchema,
  Wan22A14bSpeechToVideoTurboRequestSchema,
} from "@apicity/kie/zod";
import type { ZodType } from "zod";
import { estimateGeneration } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { modelFrontierRankings } from "./frontier.js";
import { listModels, modelListing } from "./listing.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";

const IMAGE = "https://example.test/portrait.png";
const AUDIO = "https://example.test/voice.mp3";
const REFS = { image: [IMAGE], audio: [AUDIO] };
const IMAGE_ID = "0198c2a0-0000-7000-8000-00000000000a";
const AUDIO_ID = "0198c2a0-0000-7000-8000-00000000000b";

const LIP_SYNC_MODELS: ReadonlyArray<{
  id: string;
  apiId: string;
  title: string;
  familyId: string;
  schema: ZodType;
}> = [
  {
    id: "kie:kling/ai-avatar-standard",
    apiId: "kling/ai-avatar-standard",
    title: "Kling AI Avatar",
    familyId: "video:kling-ai-avatar",
    schema: KlingAiAvatarStandardRequestSchema,
  },
  {
    id: "kie:kling/ai-avatar-pro",
    apiId: "kling/ai-avatar-pro",
    title: "Kling AI Avatar Pro",
    familyId: "video:kling-ai-avatar-pro",
    schema: KlingAiAvatarProRequestSchema,
  },
  {
    id: "kie:infinitalk/from-audio",
    apiId: "infinitalk/from-audio",
    title: "InfiniTalk",
    familyId: "video:infinitalk",
    schema: InfinitalkFromAudioRequestSchema,
  },
];

function build(id: string, input: WireRequestInput): { model: string; input: Record<string, unknown> } {
  const built = buildWireRequest(resolveModel(id), input);
  if (!built.ok) throw new Error(`${id}: ${built.error}`);
  return built.request as { model: string; input: Record<string, unknown> };
}

function refusal(id: string, input: WireRequestInput): string {
  const built = buildWireRequest(resolveModel(id), input);
  return built.ok ? "" : built.error;
}

async function estimate(id: string, input: WireRequestInput, hints: CostHints = {}) {
  const result = await estimateGeneration(resolveModel(id), input, hints);
  if (!result.ok) throw new Error(`${id}: ${result.error}`);
  return result.estimate;
}

describe("kie Kling AI Avatar and InfiniTalk lip_sync models", () => {
  it("lists all three models under video lip_sync with image and audio refs and required prompt", () => {
    const listed = listModels({ media: "video", operation: "lip_sync" }).map(modelListing);
    for (const spec of LIP_SYNC_MODELS) {
      const row = listed.find((candidate) => candidate.id === spec.id);
      expect(row, spec.id).toMatchObject({
        id: spec.id,
        title: spec.title,
        family: { id: spec.familyId, title: spec.title },
        provider: "kie",
        media: "video",
        operations: ["lip_sync"],
        prompt: { field: "prompt", required: true },
        refs: [
          { role: "image", min: 1, max: 1 },
          { role: "audio", min: 1, max: 1 },
        ],
        hidden: false,
      });
      expect(row?.inputs.map((input) => [input.role, input.fields.map((field) => field.path)])).toEqual([
        ["image", ["image_url"]],
        ["audio", ["audio_url"]],
      ]);
      expect(resolveModel(spec.id).entry.outputLength).toBe("audio");
      expect(modelFrontierRankings(spec.id)).toEqual([]);
    }

    const avatarStandard = listed.find((candidate) => candidate.id === "kie:kling/ai-avatar-standard");
    const avatarPro = listed.find((candidate) => candidate.id === "kie:kling/ai-avatar-pro");
    const infinitalk = listed.find((candidate) => candidate.id === "kie:infinitalk/from-audio");
    expect(avatarStandard?.options).toEqual([]);
    expect(avatarPro?.options).toEqual([]);
    expect(infinitalk?.options).toMatchObject([
      { name: "resolution", valueType: "string", required: false, enumValues: ["480p", "720p"], defaultValue: "720p" },
      { name: "seed", valueType: "integer", required: false, enumValues: [], minimum: 10000, maximum: 1000000 },
    ]);
  });

  it.each(LIP_SYNC_MODELS)("$id builds a createTask request validated by its @apicity/kie schema", ({ id, apiId, schema }) => {
    const request = build(id, { prompt: "A presenter speaks naturally", refUrls: REFS });
    expect(request.model).toBe(apiId);
    expect(request.input).toMatchObject({
      image_url: IMAGE,
      audio_url: AUDIO,
      prompt: "A presenter speaks naturally",
    });
    expect(schema.safeParse(request).success).toBe(true);
    expect(MediaGenerationRequestSchema.safeParse(request).success).toBe(true);
    expect(applyPromptDialect(resolveModel(id).entry.dialect, "@image1 speaks along to @audio1", { image: [IMAGE_ID], audio: [AUDIO_ID] }))
      .toBe("reference image 1 speaks along to reference audio 1");
  });

  it.each(LIP_SYNC_MODELS)("$id refuses calls without a prompt and enforces ref and prompt bounds", ({ id }) => {
    expect(refusal(id, { refUrls: REFS })).toBe(`${id} requires a prompt`);
    expect(refusal(id, { prompt: "", refUrls: REFS })).toBe(`${id} requires a prompt`);
    expect(refusal(id, { prompt: "   ", refUrls: REFS })).toBe(`${id} requires a prompt`);
    expect(refusal(id, { prompt: "x".repeat(5001), refUrls: REFS })).toContain("<=5000 characters");
    expect(refusal(id, { prompt: "speak", refUrls: { audio: [AUDIO] } })).toBe(`${id} requires at least 1 image ref`);
    expect(refusal(id, { prompt: "speak", refUrls: { image: [IMAGE] } })).toBe(`${id} requires at least 1 audio ref`);
    expect(refusal(id, { prompt: "speak", refUrls: { image: [IMAGE, IMAGE], audio: [AUDIO] } })).toBe(`${id} accepts at most 1 image ref`);
    expect(refusal(id, { prompt: "speak", refUrls: { image: [IMAGE], audio: [AUDIO, AUDIO] } })).toBe(`${id} accepts at most 1 audio ref`);
  });

  it("supports InfiniTalk resolution and seed options and enforces schema limits", () => {
    const id = "kie:infinitalk/from-audio";
    expect(build(id, { prompt: "A presenter speaks", refUrls: REFS })).toEqual({
      model: "infinitalk/from-audio",
      input: { image_url: IMAGE, audio_url: AUDIO, prompt: "A presenter speaks", resolution: "720p" },
    });
    const low = build(id, { prompt: "A presenter speaks", refUrls: REFS, options: { resolution: "480p", seed: 42000 } });
    expect(low).toEqual({
      model: "infinitalk/from-audio",
      input: { image_url: IMAGE, audio_url: AUDIO, prompt: "A presenter speaks", resolution: "480p", seed: 42000 },
    });
    expect(InfinitalkFromAudioRequestSchema.safeParse(low).success).toBe(true);
    expect(refusal(id, { prompt: "speak", refUrls: REFS, options: { resolution: "1080p" } })).toMatch(/^Resolution:/u);
    expect(refusal(id, { prompt: "speak", refUrls: REFS, options: { seed: 9999 } })).toMatch(/^Seed:/u);
    expect(refusal(id, { prompt: "speak", refUrls: REFS, options: { seed: 1000001 } })).toMatch(/^Seed:/u);
    expect(refusal(id, { prompt: "speak", refUrls: REFS, options: { seed: 12345.5 } })).toMatch(/^Seed:/u);
    expect(refusal("kie:kling/ai-avatar-standard", { prompt: "speak", refUrls: REFS, options: { resolution: "720p" } }))
      .toContain("options.resolution: not an option of kie:kling/ai-avatar-standard");
  });

  it.each<[string, Record<string, unknown>, number, number]>([
    ["kie:kling/ai-avatar-standard", {}, 6.5, 6.5 * 0.0505],
    ["kie:kling/ai-avatar-pro", {}, 6.5, 6.5 * 0.101],
    ["kie:infinitalk/from-audio", {}, 6.5, 6.5 * 0.06],
    ["kie:infinitalk/from-audio", { resolution: "480p" }, 6.5, 6.5 * 0.015],
  ])("prices %s (%j) from @apicity/cost using the audio duration hint", async (id, options, seconds, usd) => {
    const priced = await estimate(id, { prompt: "A presenter speaks", refUrls: REFS, options }, { durationSeconds: seconds });
    expect(priced.warnings).toEqual([]);
    expect(priced.usd).toBeCloseTo(usd, 9);
    const missingDuration = await estimate(id, { prompt: "A presenter speaks", refUrls: REFS, options });
    expect(missingDuration.usd).toBe(0);
    expect(missingDuration.warnings.join(" ")).toContain("costHints.durationSeconds");
  });
});

describe("kie LongCat Avatar 1.6 and Wan 2.2 speech-to-video lip_sync models", () => {
  const LONGCAT = "kie:longcat/avatar-1-6";
  const WAN_SPEECH = "kie:wan/2-2-a14b-speech-to-video-turbo";

  it("lists both models under video lip_sync with one image and one audio ref", () => {
    const listed = listModels({ media: "video", operation: "lip_sync" }).map(modelListing);
    const longcat = listed.find((candidate) => candidate.id === LONGCAT);
    const wan = listed.find((candidate) => candidate.id === WAN_SPEECH);
    for (const row of [longcat, wan]) {
      expect(row?.refs).toEqual([
        { role: "image", min: 1, max: 1 },
        { role: "audio", min: 1, max: 1 },
      ]);
      expect(row?.inputs.map((input) => [input.role, input.fields.map((field) => field.path)])).toEqual([
        ["image", ["image_url"]],
        ["audio", ["audio_url"]],
      ]);
    }
    expect(longcat).toMatchObject({
      title: "LongCat Avatar 1.6",
      family: { id: "video:longcat-avatar-1-6", title: "LongCat Avatar 1.6" },
      provider: "kie",
      media: "video",
      operations: ["lip_sync"],
      prompt: { field: "prompt", required: false },
      hidden: false,
    });
    expect(longcat?.options).toMatchObject([
      { name: "resolution", valueType: "string", required: false, enumValues: ["480p", "720p"], defaultValue: "720p" },
      { name: "seed", valueType: "integer", required: false, minimum: 0, maximum: 2147483647 },
      { name: "nsfw_checker", valueType: "boolean", required: false },
    ]);
    expect(resolveModel(LONGCAT).entry.outputLength).toBe("audio");
    expect(wan).toMatchObject({
      title: "Wan 2.2 Speech to Video",
      family: { id: "video:wan-2-2-speech-to-video", title: "Wan 2.2 Speech to Video" },
      provider: "kie",
      media: "video",
      operations: ["lip_sync"],
      prompt: { field: "prompt", required: true },
      hidden: false,
    });
    expect(wan?.options.map((option) => option.name)).toEqual([
      "num_frames", "frames_per_second", "resolution", "negative_prompt", "seed", "num_inference_steps", "guidance_scale", "shift", "nsfw_checker",
    ]);
    expect(wan?.options).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "num_frames", defaultValue: 80, minimum: 40, maximum: 120 }),
      expect.objectContaining({ name: "frames_per_second", defaultValue: 16, minimum: 4, maximum: 60 }),
      expect.objectContaining({ name: "resolution", enumValues: ["480p", "580p", "720p"], defaultValue: "720p" }),
    ]));
    expect(resolveModel(WAN_SPEECH).entry.outputLength).toBeUndefined();
    expect(modelFrontierRankings(LONGCAT)).toEqual([]);
    expect(modelFrontierRankings(WAN_SPEECH)).toEqual([]);
  });

  it("builds LongCat requests that validate against LongcatAvatar16RequestSchema, with or without a prompt", () => {
    const bare = build(LONGCAT, { refUrls: REFS });
    expect(bare).toEqual({ model: "longcat/avatar-1-6", input: { image_url: IMAGE, audio_url: AUDIO, resolution: "720p" } });
    const full = build(LONGCAT, {
      prompt: "The singer sways, slow push in",
      refUrls: REFS,
      options: { resolution: "480p", seed: 7, nsfw_checker: true },
    });
    expect(full).toEqual({
      model: "longcat/avatar-1-6",
      input: { image_url: IMAGE, audio_url: AUDIO, prompt: "The singer sways, slow push in", resolution: "480p", seed: 7, nsfw_checker: true },
    });
    expect(applyPromptDialect(resolveModel(LONGCAT).entry.dialect, "@image1 sings along to @audio1", { image: [IMAGE_ID], audio: [AUDIO_ID] }))
      .toBe("reference image 1 sings along to reference audio 1");
    for (const request of [bare, full, build(LONGCAT, { prompt: "", refUrls: REFS })]) {
      expect(LongcatAvatar16RequestSchema.safeParse(request).success).toBe(true);
      expect(MediaGenerationRequestSchema.safeParse(request).success).toBe(true);
    }
  });

  it("refuses LongCat calls missing a ref or outside the schema limits", () => {
    expect(refusal(LONGCAT, { refUrls: { audio: [AUDIO] } })).toBe(`${LONGCAT} requires at least 1 image ref`);
    expect(refusal(LONGCAT, { refUrls: { image: [IMAGE] } })).toBe(`${LONGCAT} requires at least 1 audio ref`);
    expect(refusal(LONGCAT, { refUrls: { image: [IMAGE, IMAGE], audio: [AUDIO] } })).toBe(`${LONGCAT} accepts at most 1 image ref`);
    expect(refusal(LONGCAT, { prompt: "x".repeat(2001), refUrls: REFS })).toContain("<=2000 characters");
    expect(refusal(LONGCAT, { refUrls: REFS, options: { resolution: "1080p" } })).toMatch(/^Resolution:/u);
    expect(refusal(LONGCAT, { refUrls: REFS, options: { seed: -1 } })).toMatch(/^Seed:/u);
    expect(refusal(LONGCAT, { refUrls: REFS, options: { seed: 2147483648 } })).toMatch(/^Seed:/u);
  });

  it("builds Wan 2.2 speech-to-video requests that validate against its @apicity/kie schema", () => {
    const request = build(WAN_SPEECH, { prompt: "The presenter says the line", refUrls: REFS });
    expect(request).toEqual({
      model: "wan/2-2-a14b-speech-to-video-turbo",
      input: {
        prompt: "The presenter says the line",
        image_url: IMAGE,
        audio_url: AUDIO,
        num_frames: 80,
        frames_per_second: 16,
        resolution: "720p",
        num_inference_steps: 27,
        guidance_scale: 3.5,
        shift: 5,
        nsfw_checker: false,
      },
    });
    const tuned = build(WAN_SPEECH, {
      prompt: "A presenter speaks",
      refUrls: REFS,
      options: { resolution: "480p", num_frames: 120, frames_per_second: 24, negative_prompt: "blur", seed: 3, num_inference_steps: 40, guidance_scale: 4.2, shift: 1.5 },
    });
    expect(applyPromptDialect(resolveModel(WAN_SPEECH).entry.dialect, "@image1 says the line in @audio1", { image: [IMAGE_ID], audio: [AUDIO_ID] }))
      .toBe("reference image 1 says the line in reference audio 1");
    for (const built of [request, tuned]) {
      expect(Wan22A14bSpeechToVideoTurboRequestSchema.safeParse(built).success).toBe(true);
      expect(MediaGenerationRequestSchema.safeParse(built).success).toBe(true);
    }
  });

  it("refuses Wan 2.2 speech-to-video calls without a prompt, a ref, or inside the schema limits", () => {
    expect(refusal(WAN_SPEECH, { refUrls: REFS })).toBe(`${WAN_SPEECH} requires a prompt`);
    expect(refusal(WAN_SPEECH, { prompt: "  ", refUrls: REFS })).toBe(`${WAN_SPEECH} requires a prompt`);
    expect(refusal(WAN_SPEECH, { prompt: "speak", refUrls: { audio: [AUDIO] } })).toBe(`${WAN_SPEECH} requires at least 1 image ref`);
    expect(refusal(WAN_SPEECH, { prompt: "speak", refUrls: { image: [IMAGE] } })).toBe(`${WAN_SPEECH} requires at least 1 audio ref`);
    expect(refusal(WAN_SPEECH, { prompt: "x".repeat(5001), refUrls: REFS })).toContain("<=5000 characters");
    expect(refusal(WAN_SPEECH, { prompt: "speak", refUrls: REFS, options: { num_frames: 82 } })).toBe("Num frames: must be a multiple of 4");
    expect(refusal(WAN_SPEECH, { prompt: "speak", refUrls: REFS, options: { num_frames: 124 } })).toMatch(/^Num frames:/u);
    expect(refusal(WAN_SPEECH, { prompt: "speak", refUrls: REFS, options: { frames_per_second: 61 } })).toMatch(/^Frames per second:/u);
    expect(refusal(WAN_SPEECH, { prompt: "speak", refUrls: REFS, options: { guidance_scale: 3.55 } })).toBe("Guidance scale: must be in increments of 0.1");
    expect(refusal(WAN_SPEECH, { prompt: "speak", refUrls: REFS, options: { resolution: "1080p" } })).toMatch(/^Resolution:/u);
  });

  it.each<[string, Record<string, unknown>, number, number]>([
    [LONGCAT, {}, 6.5, 6.5 * 0.06],
    [LONGCAT, { resolution: "480p" }, 6.5, 6.5 * 0.03],
  ])("prices %s (%j) from @apicity/cost using the audio duration hint", async (id, options, seconds, usd) => {
    const priced = await estimate(id, { refUrls: REFS, options }, { durationSeconds: seconds });
    expect(priced.warnings).toEqual([]);
    expect(priced.usd).toBeCloseTo(usd, 9);
    const missingDuration = await estimate(id, { refUrls: REFS, options });
    expect(missingDuration.usd).toBe(0);
    expect(missingDuration.warnings.join(" ")).toContain("costHints.durationSeconds");
  });

  it.each<[Record<string, unknown>, number, number]>([
    [{}, 5, 0.12],
    [{ resolution: "480p" }, 5, 0.06],
    [{ resolution: "580p", num_frames: 120, frames_per_second: 24 }, 5, 0.09],
    [{ num_frames: 120 }, 7.5, 0.12],
  ])("prices Wan 2.2 speech-to-video (%j) from its frames and frame rate", async (options, seconds, rate) => {
    const priced = await estimate(WAN_SPEECH, { prompt: "A presenter speaks", refUrls: REFS, options }, { durationSeconds: 60 });
    expect(priced.warnings).toEqual([]);
    expect(priced.breakdown).toMatchObject({ units: seconds, unit: "seconds" });
    expect(priced.usd).toBeCloseTo(seconds * rate, 9);
  });
});
