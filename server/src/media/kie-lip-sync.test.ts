import { describe, expect, it } from "vitest";
import type { CostHints } from "@apicity/cost";
import {
  InfinitalkFromAudioRequestSchema,
  KlingAiAvatarProRequestSchema,
  KlingAiAvatarStandardRequestSchema,
  MediaGenerationRequestSchema,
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
