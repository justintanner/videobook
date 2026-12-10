import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FRONTIER, computeEstimate, type CostHints } from "@apicity/cost";
import { FAL_ENDPOINT_REQUEST_SCHEMAS } from "@apicity/fal/zod";
import { GoogleGenerateContentRequestSchema } from "@apicity/google/zod";
import { NanoBanana3RequestSchema, VeoGenerateRequestSchema } from "@apicity/kie/zod";
import { NunchuxGoogleV2InteractionsRequestSchema } from "@apicity/nunchux";
import {
  WaveSpeedGoogleNanoBanana3EditRequestSchema,
  WaveSpeedGoogleNanoBanana3TextToImageRequestSchema,
} from "@apicity/wavespeed/zod";
import type { ZodType } from "zod";
import { DEFAULT_IMAGE_EDIT_MODEL_ID } from "../image-edit-default.js";
import { IMAGE_EDIT_MODELS } from "../image-edit-models.js";
import { LIGHTNING_SCENE_MODEL } from "../lightning-defaults.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { FRONTIER_CATALOG_GAPS } from "./frontier-gaps.js";
import { modelFrontierRankings } from "./frontier.js";
import { listModels, modelListing } from "./listing.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";

const prompt = "A paper lantern on a quiet street";
const image = "https://example.test/lantern.png";
const video = "https://example.test/clip.mp4";

const NANO_BANANA_3: Readonly<Record<string, { schema: ZodType; wire: "request" | "input"; size: [string, string]; usd: number | null }>> = {
  "kie:nano-banana-3": { schema: NanoBanana3RequestSchema, wire: "request", size: ["input.resolution", "2K"], usd: 0.03 },
  "fal:google/nano-banana-3": { schema: FAL_ENDPOINT_REQUEST_SCHEMAS["google/nano-banana-3"] as ZodType, wire: "input", size: ["resolution", "2K"], usd: null },
  "fal:google/nano-banana-3/edit": { schema: FAL_ENDPOINT_REQUEST_SCHEMAS["google/nano-banana-3/edit"] as ZodType, wire: "input", size: ["resolution", "2K"], usd: null },
  "wavespeed:google/nano-banana-3/text-to-image": { schema: WaveSpeedGoogleNanoBanana3TextToImageRequestSchema, wire: "request", size: ["resolution", "2k"], usd: 0.07 },
  "wavespeed:google/nano-banana-3/edit": { schema: WaveSpeedGoogleNanoBanana3EditRequestSchema, wire: "request", size: ["resolution", "2k"], usd: 0.075 },
  "nunchux:gemini-nano-banana-3": { schema: NunchuxGoogleV2InteractionsRequestSchema, wire: "request", size: ["response_format.image_size", "2K"], usd: 0.0504 },
  "google:gemini-nano-banana-3": { schema: GoogleGenerateContentRequestSchema, wire: "request", size: ["generationConfig.imageConfig.imageSize", "2K"], usd: null },
};

function at(value: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], value);
}

function call(id: string, input: WireRequestInput = {}): WireRequestInput {
  const model = resolveModel(id);
  const refUrls = input.refUrls ?? (model.entry.operations.includes("text_to_image") || model.media !== "image"
    ? Object.fromEntries(model.slots.filter((slot) => slot.min > 0).map((slot) => [slot.role, [image]]))
    : { image: [image] });
  return { prompt, ...input, refUrls };
}

function wire(id: string, input: WireRequestInput = {}) {
  const built = buildWireRequest(resolveModel(id), call(id, input));
  if (!built.ok) throw new Error(built.error);
  return built;
}

async function priced(id: string, input: WireRequestInput = {}, hints: CostHints = {}) {
  const result = await estimateGeneration(resolveModel(id), call(id, input), hints);
  if (!result.ok) throw new Error(result.error);
  return result.estimate;
}

function boards(id: string): Array<[string, number]> {
  return modelFrontierRankings(id).map(({ type, rank }) => [type, rank]);
}

describe("apicity 0.32.5", () => {
  let restoreFal: () => void;

  beforeAll(() => {
    restoreFal = installFalDynamicEstimator(null);
  });

  afterAll(() => {
    restoreFal();
  });

  it.each(Object.entries(NANO_BANANA_3))("offers Nano Banana 3 as %s with a request its provider schema accepts", async (id, expected) => {
    const model = resolveModel(id);
    expect(modelListing(model)).toMatchObject({ family: { id: "image:nano-banana-3", title: "Nano Banana 3" }, hidden: false });
    expect(model.entry.guide).toBe("nano_banana");
    const built = wire(id);
    const sent = built[expected.wire];
    expect(expected.schema.safeParse(sent).success).toBe(true);
    expect(at(sent, expected.size[0])).toBe(expected.size[1]);
    const estimate = await priced(id);
    if (expected.usd === null) {
      expect(estimate.usd).toBe(0);
      expect(estimate.warnings).toHaveLength(1);
    } else {
      expect(estimate.usd).toBeCloseTo(expected.usd, 9);
      expect(estimate.warnings).toEqual([]);
    }
  });

  it("builds Kie Nano Banana 3 from text and from up to 14 images, sending its new background option at auto by default", async () => {
    const id = "kie:nano-banana-3";
    const options = Object.fromEntries(resolveModel(id).options.map((option) => [option.name, option]));
    expect(options.resolution).toMatchObject({ defaultValue: "2K", enumValues: ["1K", "2K", "4K", "8K"] });
    expect(options.background).toMatchObject({ defaultValue: "auto", enumValues: ["auto", "transparent", "opaque"] });
    expect(wire(id).request).toEqual({ model: "nano-banana-3", input: { prompt, aspect_ratio: "9:16", resolution: "2K", background: "auto" } });
    const edit = wire(id, { refUrls: { image: [image, image] }, options: { background: "transparent", resolution: "8K" } }).request;
    expect(edit).toEqual({ model: "nano-banana-3", input: { prompt, image_input: [image, image], aspect_ratio: "9:16", resolution: "8K", background: "transparent" } });
    expect(NanoBanana3RequestSchema.safeParse(edit).success).toBe(true);
    expect(buildWireRequest(resolveModel(id), call(id, { refUrls: { image: Array.from({ length: 15 }, () => image) } })).ok).toBe(false);
    for (const [resolution, usd] of [["1K", 0.02], ["2K", 0.03], ["4K", 0.045], ["8K", 0.09]] as const) {
      const estimate = await priced(id, { options: { resolution } });
      expect(estimate.usd, resolution).toBeCloseTo(usd, 9);
      expect(estimate.warnings, resolution).toEqual([]);
    }
  });

  it("keeps 8K to Nano Banana 3 on Google Vertex and leaves Nano Banana 2.1 at 4K", () => {
    const sizes = (id: string) => resolveModel(id).options.find((option) => option.name === "image_size")?.enumValues;
    expect(sizes("google:gemini-nano-banana-3")).toEqual(["1K", "2K", "4K", "8K"]);
    expect(sizes("google:gemini-nano-banana-2.1")).toEqual(["1K", "2K", "4K"]);
    expect(buildWireRequest(resolveModel("google:gemini-nano-banana-2.1"), { prompt, options: { image_size: "8K" } }).ok).toBe(false);
  });

  it("adds Nano Banana 3 to the image editor on all five providers and keeps Nano Banana 2.1 as every default", () => {
    expect(IMAGE_EDIT_MODELS.filter((model) => model.label === "Nano Banana 3 Edit").map((model) => model.catalogModel)).toEqual([
      "kie:nano-banana-3",
      "fal:google/nano-banana-3/edit",
      "wavespeed:google/nano-banana-3/edit",
      "nunchux:gemini-nano-banana-3",
      "google:gemini-nano-banana-3",
    ]);
    expect(IMAGE_EDIT_MODELS.find((model) => model.catalogModel === "kie:nano-banana-3")).toMatchObject({ id: "nano-banana-3", maxInputImages: 14 });
    expect(DEFAULT_IMAGE_EDIT_MODEL_ID).toBe("nano-banana-2-1");
    expect(LIGHTNING_SCENE_MODEL).toBe("kie:nano-banana-2-1");
  });

  it("offers Kie Veo 3.1 Lite at its per-video prices", async () => {
    const id = "kie:veo3_lite";
    expect(listModels().some((model) => model.id === id)).toBe(true);
    expect(resolveModel(id).title).toBe("Veo 3.1 Lite (Kie)");
    const request = wire(id).request;
    expect(request).toEqual({ prompt, model: "veo3_lite", aspectRatio: "9:16", resolution: "4k", duration: 8 });
    expect(VeoGenerateRequestSchema.safeParse(request).success).toBe(true);
    for (const [resolution, usd] of [["720p", 0.15], ["1080p", 0.175], ["4k", 0.75]] as const) {
      const estimate = await priced(id, { options: { resolution } });
      expect(estimate.usd, resolution).toBeCloseTo(usd, 9);
      expect(estimate.warnings, resolution).toEqual([]);
    }
    expect(wire(id, { refUrls: { image: [image] } }).request).toMatchObject({ model: "veo3_lite", imageUrls: [image] });
  });

  it("prices the retired Google Flow Omni Flash payload at its new rates, as stored books still carry it", () => {
    const wrap = resolveModel("googleflow:omni-flash").wire.wrap;
    const generation = wrap({ prompt, aspectRatio: "portrait", resolution: "720p", duration: 8 });
    const quote = (payload: Record<string, unknown>, costHints: CostHints = {}) => {
      const estimate = computeEstimate({ provider: "googleflow", endpoint: "omni-flash", payload, costHints });
      return { usd: estimate.usd, warnings: estimate.warnings.length };
    };
    expect(quote(generation)).toEqual({ usd: expect.closeTo(0.48, 9), warnings: 0 });
    const edit = wrap({ prompt, aspectRatio: "portrait", resolution: "720p", referenceVideo_1: video });
    expect(quote(edit)).toEqual({ usd: expect.closeTo(1.2, 9), warnings: 1 });
    expect(quote(edit, { durationSeconds: 8 })).toEqual({ usd: expect.closeTo(0.48, 9), warnings: 0 });
    expect(quote({ ...edit, endFrameIndex_1: 192 })).toEqual({ usd: expect.closeTo(0.48, 9), warnings: 0 });
  });

  it("quotes a Google Flow Omni 1.2 edit by the source length it is given and the 15 s bound without one", async () => {
    const id = "googleflow:omni-flash-1.2";
    const edit = { refUrls: { video: [video] }, mode: "v2v" };
    expect(await priced(id, edit, { inputDurationSeconds: 8 })).toMatchObject({ usd: expect.closeTo(0.48, 9), warnings: [] });
    const bound = await priced(id, edit);
    expect(bound.usd).toBeCloseTo(1.2, 9);
    expect(bound.warnings).toEqual([expect.stringContaining("an upper bound")]);
  });

  it("bills a Kie Gemini Omni edit by its source video's length and fails closed without it", async () => {
    const id = "kie:gemini-omni-video";
    const edit = { refUrls: { video: [video] }, mode: "v2v", options: { resolution: "720p" } };
    expect(await priced(id, edit, { inputDurationSeconds: 5 })).toMatchObject({ usd: expect.closeTo(5 * 0.045, 9), warnings: [] });
    expect(await priced(id, edit, { durationSeconds: 5, inputDurationSeconds: 5 })).toMatchObject({ usd: expect.closeTo(5 * 0.045, 9), warnings: [] });
    const unknown = await priced(id, edit);
    expect(unknown.usd).toBe(0);
    expect(unknown.warnings).toEqual([expect.stringContaining("bills the input video's length")]);
    expect(await priced(id, { refUrls: { image: [image] }, mode: "i2v", options: { resolution: "720p", duration: "4" } }))
      .toMatchObject({ usd: expect.closeTo(4 * 0.045, 9), warnings: [] });
    expect(await priced(id, { refUrls: { image: [image] }, mode: "i2v" })).toMatchObject({ usd: expect.closeTo(10 * 0.11, 9), warnings: [] });
  });

  it("pins the default quotes the 0.32.5 rate tables moved", async () => {
    for (const [id, input, hints, usd] of [
      ["fal:heygen/heygen-video/text-to-video", {}, {}, 0.9],
      ["fal:heygen/heygen-video/image-to-video", { refUrls: { first_frame: [image] } }, {}, 0.9],
      ["fal:heygen/heygen-video/reference-to-video", { refUrls: { image: [image] } }, {}, 1.14],
      ["wavespeed:alibaba/wan-3.0-prime/text-to-video", {}, {}, 3.36],
      ["wavespeed:alibaba/wan-3.0-prime/video-edit", { refUrls: { video: [video] } }, { inputDurationSeconds: 8 }, 4.48],
      ["fal:minimax/h3-max/insert-video", { refUrls: { video: [video] }, options: { start_time: 2, resume_time: 4 } }, { inputDurationSeconds: 8 }, 0.4],
    ] as const satisfies ReadonlyArray<readonly [string, WireRequestInput, CostHints, number]>) {
      expect((await priced(id, input, hints)).usd, id).toBeCloseTo(usd, 9);
    }
  });

  it("reads the 2026-12-09 boards, ranks Nano Banana 3 on every provider and records the fal MAGI-2 gap", () => {
    for (const type of ["t2i", "i2i", "t2v", "i2v", "v2v", "r2v"] as const) expect(FRONTIER[type].capturedOn, type).toBe("2026-12-09");
    for (const id of ["kie:nano-banana-3", "nunchux:gemini-nano-banana-3", "google:gemini-nano-banana-3"]) expect(boards(id), id).toEqual([["t2i", 4], ["i2i", 5]]);
    for (const id of ["fal:google/nano-banana-3", "wavespeed:google/nano-banana-3/text-to-image"]) expect(boards(id), id).toEqual([["t2i", 4]]);
    for (const id of ["fal:google/nano-banana-3/edit", "wavespeed:google/nano-banana-3/edit"]) expect(boards(id), id).toEqual([["i2i", 5]]);
    for (const id of ["kie:nano-banana-2-1", "fal:google/nano-banana-2.1", "google:gemini-nano-banana-2.1", "nunchux:gemini-nano-banana-2.1"]) expect(boards(id), id).toEqual([]);
    expect(listModels().some((model) => model.id === "fal:google/nano-banana-2.1")).toBe(false);
    expect(FRONTIER_CATALOG_GAPS["fal:sandAi.magi2.imageToVideo"]).toContain("WaveSpeed");
    expect(FRONTIER_CATALOG_GAPS).not.toHaveProperty("wavespeed:api.v3.bytedance.seedreamV5p5.layerDecomposition");
  });
});
