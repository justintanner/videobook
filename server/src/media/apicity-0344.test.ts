import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import { FRONTIER, frontier, type CostHints } from "@apicity/cost";
import { FAL_ENDPOINT_REQUEST_SCHEMAS } from "@apicity/fal/zod";
import {
  Kling45PreviewImageToVideoRequestSchema,
  Kling45PreviewReferenceToVideoRequestSchema,
  Kling45PreviewTextToVideoRequestSchema,
  Magi2ImageToVideoRequestSchema,
  MediaGenerationRequestSchema,
} from "@apicity/kie/zod";
import {
  WaveSpeedAlibabaHappywanPrimeImageToVideoRequestSchema,
  WaveSpeedAlibabaHappywanPrimeReferenceToVideoRequestSchema,
  WaveSpeedAlibabaHappywanPrimeTextToVideoRequestSchema,
} from "@apicity/wavespeed/zod";
import { usageModelMeta } from "../apicity-rates.js";
import { listNotebookActions } from "../notebook-action-catalog.js";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { modelFrontierRankings } from "./frontier.js";
import { FRONTIER_CATALOG_GAPS } from "./frontier-gaps.js";
import { listModels } from "./listing.js";
import { modelFamily } from "./model-family.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";
import type { Operation } from "./types.js";

const PROMPT = "A red lantern drifts across a twilight harbor";
const IMAGE = "https://example.test/lantern.png";
const LAST = "https://example.test/harbor.png";
const IMG_ID = "01890f1c-0000-7000-8000-000000000301";
const IMG_ID_2 = "01890f1c-0000-7000-8000-000000000302";

const KIE_KLING_T2V = "kie:kling-4.5-preview/text-to-video";
const KIE_KLING_I2V = "kie:kling-4.5-preview/image-to-video";
const KIE_KLING_R2V = "kie:kling-4.5-preview/reference-to-video";
const KIE_MAGI_I2V = "kie:magi-2/image-to-video";

interface NewModel {
  id: string;
  title: string;
  family: string;
  operations: readonly Operation[];
  slots: Readonly<Record<string, number>>;
  boards: ReadonlyArray<readonly [string, number]>;
}

const NEW_MODELS: readonly NewModel[] = [
  { id: KIE_KLING_T2V, title: "Kling 4.5 Preview", family: "video:kling-4-5-preview", operations: ["text_to_video"], slots: {}, boards: [["t2v", 1]] },
  { id: KIE_KLING_I2V, title: "Kling 4.5 Preview", family: "video:kling-4-5-preview", operations: ["image_to_video"], slots: { first_frame: 1, last_frame: 1 }, boards: [["i2v", 1]] },
  { id: KIE_KLING_R2V, title: "Kling 4.5 Preview", family: "video:kling-4-5-preview", operations: ["reference_to_video"], slots: { image: 9 }, boards: [["r2v", 1]] },
  { id: KIE_MAGI_I2V, title: "MAGI-2", family: "video:magi-2", operations: ["image_to_video"], slots: { first_frame: 1, last_frame: 1 }, boards: [["i2v", 7]] },
];

const FAL_SCHEMAS = FAL_ENDPOINT_REQUEST_SCHEMAS as unknown as Record<string, ZodType | undefined>;

function build(id: string, call: Partial<WireRequestInput> = {}) {
  return buildWireRequest(resolveModel(id), { prompt: PROMPT, ...call });
}

function wire(id: string, call: Partial<WireRequestInput> = {}): Record<string, unknown> {
  const built = build(id, call);
  if (!built.ok) throw new Error(`${id}: ${built.error}`);
  return built.request;
}

function refusal(id: string, call: Partial<WireRequestInput>): string {
  const built = build(id, call);
  return built.ok ? "" : built.error;
}

function option(id: string, name: string) {
  return resolveModel(id).options.find((candidate) => candidate.name === name);
}

async function quote(id: string, call: Partial<WireRequestInput> = {}, hints: CostHints = {}) {
  const result = await estimateGeneration(resolveModel(id), { prompt: PROMPT, ...call }, hints);
  if (!result.ok) throw new Error(`${id}: ${result.error}`);
  return result.estimate;
}

describe("apicity 0.34.4 adoption", () => {
  let restoreFal: () => void;

  beforeAll(() => {
    restoreFal = installFalDynamicEstimator(null);
  });

  afterAll(() => {
    restoreFal();
  });

  describe("changes under existing catalog models", () => {
    it.each([
      ["wavespeed:elevenlabs/eleven-v4", 0.12],
      ["wavespeed:elevenlabs/eleven-v4-turbo", 0.06],
    ] as const)("%s restores the 10,000 code-point text limit", async (id, perThousand) => {
      expect(wire(id, { prompt: "x".repeat(10_000) })).toMatchObject({ text: "x".repeat(10_000) });
      expect(refusal(id, { prompt: "🎬".repeat(10_000) })).toBe("");
      expect(refusal(id, { prompt: "x".repeat(10_001) })).toMatch(/^Text: .*10000 characters/u);
      expect(refusal(id, { prompt: "🎬".repeat(10_001) })).toMatch(/^Text: .*10000 characters/u);
      const estimate = await quote(id, { prompt: "x".repeat(10_000) });
      expect(estimate.usd).toBeCloseTo(10 * perThousand, 9);
      expect(estimate.warnings).toEqual([]);
    });

    it("offers optional 120-300 s duration on fal Mureka instrumental and refuses combining it with instrumental_id", () => {
      const id = "fal:mureka/api/generate/instrumental";
      const schema = FAL_SCHEMAS["mureka/api/generate/instrumental"]!;
      expect(option(id, "duration")).toMatchObject({
        valueType: "integer",
        required: false,
        minimum: 120,
        maximum: 300,
      });
      const plain = wire(id);
      expect(plain).not.toHaveProperty("duration");
      expect(schema.safeParse(plain).success).toBe(true);
      const timed = wire(id, { options: { duration: 180 } });
      expect(timed).toMatchObject({ prompt: PROMPT, duration: 180 });
      expect(schema.safeParse(timed).success).toBe(true);
      for (const bad of [119, 301]) {
        expect(refusal(id, { options: { duration: bad } }), String(bad)).toMatch(/^Duration: /u);
      }
      expect(refusal(id, { prompt: "", options: { instrumental_id: "inst-1", duration: 180 } }))
        .toContain("Duration cannot be combined with instrumental_id");
    });

    const happywanCases: ReadonlyArray<readonly [string, WireRequestInput["refUrls"], ZodType]> = [
      ["wavespeed:alibaba/happywan-prime/text-to-video", {}, WaveSpeedAlibabaHappywanPrimeTextToVideoRequestSchema],
      ["wavespeed:alibaba/happywan-prime/image-to-video", { first_frame: [IMAGE] }, WaveSpeedAlibabaHappywanPrimeImageToVideoRequestSchema],
      ["wavespeed:alibaba/happywan-prime/reference-to-video", { image: [IMAGE] }, WaveSpeedAlibabaHappywanPrimeReferenceToVideoRequestSchema],
    ];
    it.each(happywanCases)("%s offers dynamic_range (hdr at 4k only, 0.59 USD/s) and keeps default SDR pricing", async (id, refUrls, schema) => {
      expect(option(id, "dynamic_range")).toMatchObject({
        valueType: "string",
        required: false,
        enumValues: ["sdr", "hdr"],
      });
      const defaults = wire(id, { refUrls });
      expect(defaults).toMatchObject({ resolution: "1080p", duration: 12 });
      expect(defaults).not.toHaveProperty("dynamic_range");
      expect(schema.safeParse(defaults).success).toBe(true);
      const defaultEstimate = await quote(id, { refUrls });
      expect(defaultEstimate.usd).toBeCloseTo(12 * 0.28, 9);
      expect(defaultEstimate.warnings).toEqual([]);

      const hdr = wire(id, { refUrls, options: { resolution: "4k", dynamic_range: "hdr", duration: 5 } });
      expect(hdr).toMatchObject({ resolution: "4k", dynamic_range: "hdr", duration: 5 });
      expect(schema.safeParse(hdr).success).toBe(true);
      const hdrEstimate = await quote(id, { refUrls, options: { resolution: "4k", dynamic_range: "hdr", duration: 5 } });
      expect(hdrEstimate.usd).toBeCloseTo(5 * 0.59, 9);
      expect(hdrEstimate.warnings).toEqual([]);

      const sdr4k = await quote(id, { refUrls, options: { resolution: "4k", dynamic_range: "sdr", duration: 5 } });
      expect(sdr4k.usd).toBeCloseTo(5 * 0.51, 9);
      expect(sdr4k.warnings).toEqual([]);

      expect(refusal(id, { refUrls, options: { resolution: "1080p", dynamic_range: "hdr" } }))
        .toContain("HDR requires 4k resolution");
      expect(usageModelMeta("wavespeed", id.slice("wavespeed:".length)).rate).toMatchObject({
        kind: "perUnit",
        unit: "seconds",
        minUsd: 0.07,
        maxUsd: 0.59,
      });
    });

    it("keeps dynamic_range off the other WaveSpeed HappyWan Prime routes", () => {
      for (const suffix of ["video-edit", "video-extend", "motion-control", "talking-avatar"] as const) {
        expect(option(`wavespeed:alibaba/happywan-prime/${suffix}`, "dynamic_range"), suffix).toBeUndefined();
      }
    });
  });

  describe("frontier boards", () => {
    it("reads the 2026-12-29 tts-clone board, maps kie:muse/video-2-0 on t2v/i2v/r2v and records Bach and Alibaba US gaps", () => {
      expect(FRONTIER["tts-clone"].capturedOn).toBe("2026-12-29");
      expect(modelFrontierRankings("kie:muse/video-2-0").map(({ type, rank }) => [type, rank])).toEqual([
        ["t2v", 2],
        ["i2v", 4],
        ["r2v", 2],
      ]);
      expect(frontier("i2v")).toContainEqual(expect.objectContaining({
        provider: "bach",
        modelId: "Bach-1.0-Pro",
        dotPath: "api.vdr.video.v2",
        rank: 8,
      }));
      expect(frontier("t2v")).toContainEqual(expect.objectContaining({
        provider: "alibaba",
        modelId: "happywan-prime-us",
        rank: 5,
      }));
      expect(FRONTIER_CATALOG_GAPS["bach:Bach-1.0-Pro"]).toMatch(/Bach is a new Api City 0\.34\.4 provider/u);
      expect(FRONTIER_CATALOG_GAPS["alibaba:happywan-prime-us"]).toMatch(/US workspace/u);
      for (const { id } of NEW_MODELS) {
        expect(FRONTIER_CATALOG_GAPS).not.toHaveProperty(id);
      }
    });
  });

  describe("new Kie video models", () => {
    it.each(NEW_MODELS)("offers $id with its operations, inputs, family and board ranks", ({ id, title, family, operations, slots, boards }) => {
      const model = resolveModel(id);
      expect(model).toMatchObject({ title, entry: { operations } });
      expect(modelFamily(model).family.id).toBe(family);
      expect(Object.fromEntries(model.slots.map((slot) => [slot.role, slot.max]))).toEqual(slots);
      expect(listModels().some((listed) => listed.id === id)).toBe(true);
      expect(listNotebookActions().some((action) => action.model === id)).toBe(true);
      expect(modelFrontierRankings(id).map(({ type, rank }) => [type, rank])).toEqual(boards);
    });

    const klingDefaultsCases: ReadonlyArray<readonly [string, Partial<WireRequestInput>]> = [
      [KIE_KLING_T2V, {}],
      [KIE_KLING_I2V, { refUrls: { first_frame: [IMAGE] } }],
      [KIE_KLING_R2V, { refUrls: { image: [IMAGE] } }],
    ];
    it.each(klingDefaultsCases)("%s always sends resolution and duration when called with no options to avoid unpinned 30 s 1080p billing", async (id, call) => {
      const model = resolveModel(id);
      expect(model.entry.pinnedDefaults).toEqual(["resolution", "duration"]);
      const request = wire(id, call) as { model: string; input: Record<string, unknown> };
      expect(request.input.resolution).toBe("1080p");
      expect(request.input.duration).toBe(12);
      expect(request.input.draft).toBe(false);
      expect(MediaGenerationRequestSchema.safeParse(request).success).toBe(true);
      const estimate = await quote(id, call);
      expect(estimate.usd).toBeCloseTo(12 * 0.221, 9);
      expect(estimate.warnings).toEqual([]);
    });

    it("wires and prices kie:kling-4.5-preview/text-to-video within its aspect, duration, draft and prompt limits", async () => {
      const defaults = wire(KIE_KLING_T2V);
      expect(defaults).toEqual({
        model: "kling-4.5-preview/text-to-video",
        input: {
          prompt: PROMPT,
          aspect_ratio: "9:16",
          resolution: "1080p",
          duration: 12,
          draft: false,
        },
      });
      expect(Kling45PreviewTextToVideoRequestSchema.safeParse(defaults).success).toBe(true);
      expect(option(KIE_KLING_T2V, "aspect_ratio")).toMatchObject({
        enumValues: ["auto", "16:9", "9:16", "1:1", "21:9", "4:3", "3:4"],
        defaultValue: "9:16",
      });
      expect(option(KIE_KLING_T2V, "resolution")).toMatchObject({ enumValues: ["480p", "1080p"], defaultValue: "1080p" });
      expect(option(KIE_KLING_T2V, "duration")).toMatchObject({ minimum: 3, maximum: 45, defaultValue: 12 });
      expect(option(KIE_KLING_T2V, "draft")).toMatchObject({ valueType: "boolean", defaultValue: false });
      expect(refusal(KIE_KLING_T2V, { prompt: "" })).toMatch(/requires a prompt/u);
      expect(refusal(KIE_KLING_T2V, { prompt: "x".repeat(52_000) })).toBe("");
      expect(refusal(KIE_KLING_T2V, { prompt: "x".repeat(52_001) })).toMatch(/^Prompt: /u);
      expect(refusal(KIE_KLING_T2V, { prompt: "あ".repeat(20_000) })).toBe("");
      expect(refusal(KIE_KLING_T2V, { prompt: "あ".repeat(20_001) })).toMatch(/^Prompt: /u);
      for (const duration of [2, 46]) {
        expect(refusal(KIE_KLING_T2V, { options: { duration } }), String(duration)).toMatch(/^Duration: /u);
      }
      expect(refusal(KIE_KLING_T2V, { options: { resolution: "720p" } })).toMatch(/^Resolution: /u);
      expect(refusal(KIE_KLING_T2V, { options: { draft: true } })).toContain('draft true makes a 480p draft');
      const draftReq = wire(KIE_KLING_T2V, { options: { draft: true, resolution: "480p", duration: 5 } });
      expect(Kling45PreviewTextToVideoRequestSchema.safeParse(draftReq).success).toBe(true);
      for (const [resolution, rate] of [["480p", 0.059], ["1080p", 0.221]] as const) {
        const estimate = await quote(KIE_KLING_T2V, { options: { resolution, duration: 10 } });
        expect(estimate.usd, resolution).toBeCloseTo(10 * rate, 9);
        expect(estimate.warnings, resolution).toEqual([]);
      }
      expect(usageModelMeta("kie", "kling-4.5-preview/text-to-video").rate).toMatchObject({
        kind: "perUnit",
        unit: "seconds",
        minUsd: 0.059,
        maxUsd: 0.221,
      });
    });

    it("wires and prices kie:kling-4.5-preview/image-to-video requiring first_frame_url with optional last_frame_url and prompt", async () => {
      const startNoPrompt = wire(KIE_KLING_I2V, { prompt: "", refUrls: { first_frame: [IMAGE] } });
      expect(startNoPrompt).toEqual({
        model: "kling-4.5-preview/image-to-video",
        input: {
          first_frame_url: IMAGE,
          resolution: "1080p",
          duration: 12,
          draft: false,
        },
      });
      expect(Kling45PreviewImageToVideoRequestSchema.safeParse(startNoPrompt).success).toBe(true);
      const both = wire(KIE_KLING_I2V, {
        refUrls: { first_frame: [IMAGE], last_frame: [LAST] },
        options: { resolution: "480p", duration: 3, draft: true },
      });
      expect(both).toEqual({
        model: "kling-4.5-preview/image-to-video",
        input: {
          prompt: PROMPT,
          first_frame_url: IMAGE,
          last_frame_url: LAST,
          resolution: "480p",
          duration: 3,
          draft: true,
        },
      });
      expect(Kling45PreviewImageToVideoRequestSchema.safeParse(both).success).toBe(true);
      expect(resolveModel(KIE_KLING_I2V).options.map((item) => item.name)).not.toContain("aspect_ratio");
      expect(refusal(KIE_KLING_I2V, { refUrls: {} })).toMatch(/requires at least 1 first_frame ref/u);
      expect(refusal(KIE_KLING_I2V, { refUrls: { last_frame: [LAST] } })).toMatch(/requires at least 1 first_frame ref/u);
      expect(refusal(KIE_KLING_I2V, { refUrls: { first_frame: [IMAGE] }, options: { draft: true } }))
        .toContain('draft true makes a 480p draft');
      for (const [resolution, rate] of [["480p", 0.059], ["1080p", 0.221]] as const) {
        const estimate = await quote(KIE_KLING_I2V, { refUrls: { first_frame: [IMAGE] }, options: { resolution, duration: 8 } });
        expect(estimate.usd, resolution).toBeCloseTo(8 * rate, 9);
        expect(estimate.warnings, resolution).toEqual([]);
      }
    });

    it("wires and prices kie:kling-4.5-preview/reference-to-video with 1-9 image_urls, @image_N mentions and fixed aspect ratios without auto", async () => {
      const defaults = wire(KIE_KLING_R2V, { prompt: "Have @image_1 walk with @image_2", refUrls: { image: [IMAGE, LAST] } });
      expect(defaults).toEqual({
        model: "kling-4.5-preview/reference-to-video",
        input: {
          prompt: "Have @image_1 walk with @image_2",
          image_urls: [IMAGE, LAST],
          aspect_ratio: "9:16",
          resolution: "1080p",
          duration: 12,
          draft: false,
        },
      });
      expect(Kling45PreviewReferenceToVideoRequestSchema.safeParse(defaults).success).toBe(true);
      expect(option(KIE_KLING_R2V, "aspect_ratio")).toMatchObject({
        enumValues: ["16:9", "9:16", "1:1", "21:9", "4:3", "3:4"],
        defaultValue: "9:16",
      });
      expect(option(KIE_KLING_R2V, "aspect_ratio")?.enumValues).not.toContain("auto");
      expect(refusal(KIE_KLING_R2V, { refUrls: { image: [IMAGE] }, options: { aspect_ratio: "auto" } })).toMatch(/^Aspect ratio: /u);
      expect(refusal(KIE_KLING_R2V, { refUrls: {} })).toMatch(/requires at least 1 image ref/u);
      expect(refusal(KIE_KLING_R2V, { refUrls: { image: Array.from({ length: 10 }, () => IMAGE) } })).toMatch(/at most 9 image refs/u);
      expect(wire(KIE_KLING_R2V, { refUrls: { image: Array.from({ length: 9 }, () => IMAGE) } })).toMatchObject({
        model: "kling-4.5-preview/reference-to-video",
      });
      expect(refusal(KIE_KLING_R2V, { prompt: "x".repeat(20_001), refUrls: { image: [IMAGE] } })).toMatch(/^Prompt: /u);
      expect(refusal(KIE_KLING_R2V, { prompt: "Show @image_2", refUrls: { image: [IMAGE] } })).toContain("past image_urls");
      expect(refusal(KIE_KLING_R2V, { prompt: "Plain text without tag", refUrls: { image: [IMAGE] }, options: { draft: true, resolution: "480p" } }))
        .toContain("must mention @image_1");
      expect(wire(KIE_KLING_R2V, { prompt: "Show @image_1", refUrls: { image: [IMAGE] }, options: { draft: true, resolution: "480p", duration: 5 } }))
        .toMatchObject({ input: { draft: true, resolution: "480p", duration: 5 } });
      expect(applyPromptDialect(
        resolveModel(KIE_KLING_R2V).entry.dialect,
        "Pair @image1 with @image2",
        { image: [IMG_ID, IMG_ID_2] },
      )).toBe("Pair @image_1 with @image_2");
      for (const [resolution, rate] of [["480p", 0.059], ["1080p", 0.221]] as const) {
        const estimate = await quote(KIE_KLING_R2V, { refUrls: { image: [IMAGE] }, options: { resolution, duration: 6 } });
        expect(estimate.usd, resolution).toBeCloseTo(6 * rate, 9);
        expect(estimate.warnings, resolution).toEqual([]);
      }
    });

    it("wires and prices kie:magi-2/image-to-video across 4-30 s at 1080p for 0.088 USD/s", async () => {
      const defaults = wire(KIE_MAGI_I2V, { refUrls: { first_frame: [IMAGE] } });
      expect(defaults).toEqual({
        model: "magi-2/image-to-video",
        input: {
          first_frame_url: IMAGE,
          prompt: PROMPT,
          duration: 12,
          resolution: "1080p",
          generate_audio: true,
        },
      });
      expect(Magi2ImageToVideoRequestSchema.safeParse(defaults).success).toBe(true);
      expect(MediaGenerationRequestSchema.safeParse(defaults).success).toBe(true);
      const both = wire(KIE_MAGI_I2V, {
        refUrls: { first_frame: [IMAGE], last_frame: [LAST] },
        options: { duration: 30, generate_audio: false, seed: 42 },
      });
      expect(both).toEqual({
        model: "magi-2/image-to-video",
        input: {
          first_frame_url: IMAGE,
          last_frame_url: LAST,
          prompt: PROMPT,
          duration: 30,
          resolution: "1080p",
          generate_audio: false,
          seed: 42,
        },
      });
      expect(Magi2ImageToVideoRequestSchema.safeParse(both).success).toBe(true);
      expect(option(KIE_MAGI_I2V, "duration")).toMatchObject({ minimum: 4, maximum: 30, defaultValue: 12 });
      expect(option(KIE_MAGI_I2V, "resolution")).toMatchObject({ enumValues: ["1080p"], defaultValue: "1080p" });
      expect(option(KIE_MAGI_I2V, "generate_audio")).toMatchObject({ valueType: "boolean", defaultValue: true });
      expect(resolveModel(KIE_MAGI_I2V).options.map((item) => item.name)).not.toContain("aspect_ratio");
      expect(refusal(KIE_MAGI_I2V, { refUrls: {} })).toMatch(/requires at least 1 first_frame ref/u);
      expect(refusal(KIE_MAGI_I2V, { refUrls: { last_frame: [LAST] } })).toMatch(/requires at least 1 first_frame ref/u);
      expect(refusal(KIE_MAGI_I2V, { prompt: "", refUrls: { first_frame: [IMAGE] } })).toMatch(/requires a prompt/u);
      expect(refusal(KIE_MAGI_I2V, { prompt: "x".repeat(15_001), refUrls: { first_frame: [IMAGE] } })).toMatch(/^Prompt: /u);
      for (const duration of [3, 31]) {
        expect(refusal(KIE_MAGI_I2V, { refUrls: { first_frame: [IMAGE] }, options: { duration } }), String(duration)).toMatch(/^Duration: /u);
      }
      expect(refusal(KIE_MAGI_I2V, { refUrls: { first_frame: [IMAGE] }, options: { resolution: "720p" } })).toMatch(/^Resolution: /u);
      for (const duration of [4, 12, 30]) {
        const estimate = await quote(KIE_MAGI_I2V, { refUrls: { first_frame: [IMAGE] }, options: { duration } });
        expect(estimate.usd, String(duration)).toBeCloseTo(duration * 0.088, 9);
        expect(estimate.warnings, String(duration)).toEqual([]);
      }
      expect(usageModelMeta("kie", "magi-2/image-to-video").rate).toMatchObject({
        kind: "perUnit",
        unit: "seconds",
        minUsd: 0.088,
        maxUsd: 0.088,
      });
      expect(MODEL_ENTRIES.some((entry) => entry.id === KIE_MAGI_I2V)).toBe(true);
    });
  });
});
