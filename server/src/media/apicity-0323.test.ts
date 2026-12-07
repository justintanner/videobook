import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FAL_ENDPOINT_REQUEST_SCHEMAS } from "@apicity/fal/zod";
import { NunchuxKlingImage4RequestSchema, NunchuxSeedream55RequestSchema } from "@apicity/nunchux";
import { createWaveSpeed } from "@apicity/wavespeed";
import {
  WaveSpeedBytedanceSeedreamV5p5RequestSchema,
  WaveSpeedKwaivgiKlingImageV4p0LongImageRequestSchema,
  WaveSpeedMicrosoftMaiImage2p7FlashTextToImageRequestSchema,
  WaveSpeedOpenaiGptImage2EditRequestSchema,
} from "@apicity/wavespeed/zod";
import type { CostHints } from "@apicity/cost";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { FRONTIER_CATALOG_GAPS } from "./frontier-gaps.js";
import { modelFrontierRankings } from "./frontier.js";
import { modelListing } from "./listing.js";
import { previewGeneration } from "./preview.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";
import { wavespeedMethod } from "./wavespeed.js";

const image = "https://example.test/product.png";
const style = "https://example.test/style.png";
const prompt = "A kite shop front page";
const IMAGE_REF = "22222222-2222-4222-8222-222222222222";
const IMAGE_REF_2 = "33333333-3333-4333-8333-333333333333";

const NEW_ENTRIES: Readonly<Record<string, { resolution: string; usd: number | null }>> = {
  "fal:blackforestlabs/flux-3.1/text-to-image": { resolution: "2k", usd: 0.06 },
  "fal:blackforestlabs/flux-3.1/edit-image": { resolution: "2k", usd: 0.06 },
  "fal:blackforestlabs/flux-3.1/fast/text-to-image": { resolution: "2k", usd: 0.04 },
  "fal:blackforestlabs/flux-3.1/fast/edit-image": { resolution: "2k", usd: 0.04 },
  "fal:bytedance/seedream/v5.5/text-to-image": { resolution: "auto_2K", usd: 0.0525 },
  "fal:microsoft/mai-image-2.7/flash/text-to-image": { resolution: "2K", usd: null },
  "fal:kling/v4/long-image": { resolution: "2K", usd: 0.596 },
  "wavespeed:openai/gpt-image-2/edit": { resolution: "2k", usd: 0.41 },
  "wavespeed:kwaivgi/kling-image-v4.0/long-image": { resolution: "2k", usd: 0.596 },
  "wavespeed:bytedance/seedream-v5.5": { resolution: "2k", usd: 0.035 },
  "wavespeed:microsoft/mai-image-2.7-flash/text-to-image": { resolution: "2k", usd: 0.041 },
  "nunchux:gpt-image-2.5-sunburst": { resolution: "1152x2048", usd: null },
  "nunchux:gpt-image-2.5-flare": { resolution: "1152x2048", usd: null },
  "nunchux:gpt-image-2": { resolution: "1152x2048", usd: null },
  "nunchux:dola-seedream-5-5-261028": { resolution: "2K", usd: 0.035 },
  "nunchux:klingai/image-generation/kling-image-4.0": { resolution: "2k", usd: 0.063 },
};

function call(id: string, input: WireRequestInput = {}): WireRequestInput {
  const model = resolveModel(id);
  const refUrls = input.refUrls ?? Object.fromEntries(model.slots.filter((slot) => slot.min > 0).map((slot) => [slot.role, [image]]));
  return { prompt, ...input, refUrls };
}

function build(id: string, input: WireRequestInput = {}) {
  return buildWireRequest(resolveModel(id), call(id, input));
}

function built(id: string, input: WireRequestInput = {}): Record<string, unknown> {
  const result = build(id, input);
  if (!result.ok) throw new Error(result.error);
  return result.request;
}

async function priced(id: string, input: WireRequestInput = {}, hints: CostHints = {}) {
  const result = await estimateGeneration(resolveModel(id), call(id, input), hints);
  if (!result.ok) throw new Error(result.error);
  return result.estimate;
}

async function quote(id: string, input: WireRequestInput = {}): Promise<number> {
  const estimate = await priced(id, input);
  expect(estimate.warnings, id).toEqual([]);
  return estimate.usd;
}

function option(id: string, name: string) {
  return modelListing(resolveModel(id)).options.find((field) => field.name === name);
}

function requestSize(request: Record<string, unknown>): unknown {
  const settings = request.settings as Record<string, unknown> | undefined;
  return request.resolution ?? request.size ?? request.image_size ?? settings?.resolution;
}

function sizeAtMost2K(size: string): boolean {
  const pixels = /^(\d+)x(\d+)$/u.exec(size);
  if (pixels) return Math.max(Number(pixels[1]), Number(pixels[2])) <= 2048;
  return /(^|_)(1k|1\.5k|2k)$/iu.test(size);
}

describe("apicity 0.32.3 image endpoints", () => {
  let restore: () => void = () => undefined;
  beforeAll(() => {
    restore = installFalDynamicEstimator(null);
  });
  afterAll(() => restore());

  it("catalogs the new image endpoints and keeps the WaveSpeed Kling image set out as a gap", () => {
    for (const id of Object.keys(NEW_ENTRIES)) expect(MODEL_ENTRIES.some((entry) => entry.id === id), id).toBe(true);
    const sdk = createWaveSpeed({ apiKey: "offline" });
    for (const id of Object.keys(NEW_ENTRIES).filter((entry) => entry.startsWith("wavespeed:"))) {
      expect(wavespeedMethod(sdk, id.slice("wavespeed:".length)), id).toBeTypeOf("function");
    }
    expect(sdk.api.v3.kwaivgi.klingImageV4p0.imageSet).toBeTypeOf("function");
    expect(MODEL_ENTRIES.filter((entry) => entry.id.includes("image-set"))).toEqual([]);
    expect(FRONTIER_CATALOG_GAPS["wavespeed:api.v3.kwaivgi.klingImageV4p0.imageSet"]).toContain("returns 2 to 10 images");
  });

  it.each(Object.entries(NEW_ENTRIES))("keeps the default request of %s at or below 2K and prices it", async (id, expected) => {
    const request = built(id);
    expect(requestSize(request), id).toBe(expected.resolution);
    expect(sizeAtMost2K(expected.resolution), id).toBe(true);
    const estimate = await priced(id);
    if (expected.usd === null) {
      expect(estimate.usd, id).toBe(0);
      expect(estimate.warnings, id).toEqual([expect.stringMatching(/tokens/u)]);
      return;
    }
    expect(estimate.warnings, id).toEqual([]);
    expect(estimate.usd, id).toBeCloseTo(expected.usd, 9);
  });

  it("offers FLUX 3.1 at 1k, 2k and 4k with a 2k default and its own price per tier", async () => {
    for (const id of ["fal:blackforestlabs/flux-3.1/text-to-image", "fal:blackforestlabs/flux-3.1/fast/edit-image"]) {
      expect(option(id, "resolution"), id).toMatchObject({ enumValues: ["1k", "2k", "4k"], defaultValue: "2k" });
      expect(FAL_ENDPOINT_REQUEST_SCHEMAS[id.slice("fal:".length) as keyof typeof FAL_ENDPOINT_REQUEST_SCHEMAS].safeParse(built(id)).success, id).toBe(true);
    }
    expect(await quote("fal:blackforestlabs/flux-3.1/text-to-image", { options: { resolution: "4k" } })).toBeGreaterThan(0.06);
    expect(await quote("fal:blackforestlabs/flux-3.1/fast/text-to-image", { options: { resolution: "1k" } })).toBeCloseTo(0.015, 9);
    expect(built("fal:blackforestlabs/flux-3.1/text-to-image")).not.toHaveProperty("bounding_boxes");
    expect(resolveModel("fal:blackforestlabs/flux-3.1/edit-image").slots).toEqual([expect.objectContaining({ role: "image", min: 1, max: 10 })]);
  });

  it("builds fal Kling 4.0 long images as a webpage without inputs and a product page from one to three photos", async () => {
    const id = "fal:kling/v4/long-image";
    expect(resolveModel(id).modes.map((mode) => mode.id)).toEqual(["ecommerce", "webpage"]);
    expect(built(id)).toMatchObject({ skill: "webpage", resolution: "2K" });
    const product = built(id, { refUrls: { image: [image, image] }, options: { length: "short" } });
    expect(product).toMatchObject({ skill: "ecommerce", image_urls: [image, image], length: "short" });
    expect(FAL_ENDPOINT_REQUEST_SCHEMAS["kling/v4/long-image"].safeParse(product).success).toBe(true);
    expect(await quote(id, { refUrls: { image: [image, image] }, options: { length: "short" } })).toBeCloseTo(0.282 + 2 * 0.003, 9);
    expect(build(id, { refUrls: { image: Array.from({ length: 4 }, () => image) } })).toMatchObject({ ok: false });
    const references = { fieldUrls: { style_image_url: [style], subject_image_url: [style] } };
    expect(built(id, references)).toMatchObject({ skill: "webpage", style_image_url: style, subject_image_url: style });
    expect(await quote(id, references)).toBeCloseTo(0.596 + 2 * 0.003, 9);
    expect(build(id, { refUrls: { image: [image] }, fieldUrls: { style_image_url: [style] } }))
      .toMatchObject({ ok: false, error: expect.stringContaining("requires the webpage skill") });
    expect(resolveModel(id).fieldSlots.map((slot) => [slot.field, slot.label])).toEqual([["style_image_url", "Style image"], ["subject_image_url", "Subject image"]]);
    expect(applyPromptDialect(resolveModel(id).entry.dialect, "@image1 next to @image2", { image: [IMAGE_REF, IMAGE_REF_2] })).toBe("@Image1 next to @Image2");
  });

  it("builds WaveSpeed Kling 4.0 long images with a required page type and its references named <<<image_n>>>", async () => {
    const id = "wavespeed:kwaivgi/kling-image-v4.0/long-image";
    expect(resolveModel(id).entry.operations).toEqual(["text_to_image", "edit_image"]);
    expect(built(id)).toEqual({ prompt, page_type: "webpage", resolution: "2k" });
    expect(built(id, { refUrls: { image: [image] } })).toEqual({ prompt, page_type: "ecommerce", images: [image], resolution: "2k" });
    expect(built(id, { mode: "webpage", refUrls: { image: [image] } })).toMatchObject({ page_type: "webpage", images: [image] });
    expect(build(id, { mode: "ecommerce", refUrls: {} })).toMatchObject({ ok: false, error: expect.stringContaining("needs one of: image") });
    expect(WaveSpeedKwaivgiKlingImageV4p0LongImageRequestSchema.safeParse(built(id, { refUrls: { image: [image] } })).success).toBe(true);
    expect(await quote(id, { refUrls: { image: [image] }, options: { length: "long", resolution: "1k" } })).toBeCloseTo(0.784 + 0.003, 9);
    expect(applyPromptDialect(resolveModel(id).entry.dialect, "@image1 on a shelf", { image: [IMAGE_REF] })).toBe("<<<image_1>>> on a shelf");
  });

  it("adds WaveSpeed GPT Image 2 edits, Seedream 5.5 and MAI Image 2.7 Flash text-to-image", async () => {
    const edit = "wavespeed:openai/gpt-image-2/edit";
    expect(resolveModel(edit)).toMatchObject({ title: "GPT Image 2 Edit (WaveSpeed)", slots: [expect.objectContaining({ role: "image", min: 1, max: 16 })] });
    expect(WaveSpeedOpenaiGptImage2EditRequestSchema.safeParse(built(edit)).success).toBe(true);
    expect(option(edit, "quality")).toMatchObject({ enumValues: ["low", "medium", "high"], defaultValue: "high" });
    const seedream = "wavespeed:bytedance/seedream-v5.5";
    expect(resolveModel(seedream)).toMatchObject({ title: "Seedream 5.5 (WaveSpeed)", entry: { operations: ["text_to_image"] } });
    expect(WaveSpeedBytedanceSeedreamV5p5RequestSchema.safeParse(built(seedream)).success).toBe(true);
    expect(option(seedream, "resolution")).toMatchObject({ enumValues: ["1k", "1.5k", "2k", "3k"], defaultValue: "2k" });
    const flash = "wavespeed:microsoft/mai-image-2.7-flash/text-to-image";
    expect(WaveSpeedMicrosoftMaiImage2p7FlashTextToImageRequestSchema.safeParse(built(flash)).success).toBe(true);
    expect(await quote(flash, { options: { resolution: "1k" } })).toBeLessThan(0.041);
  });

  it("gives Nunchux GPT Image 2.5 and GPT Image 2 the 2.6 request without markup or complexity, and caps GPT Image 2 at medium quality", () => {
    for (const id of ["nunchux:gpt-image-2.5-sunburst", "nunchux:gpt-image-2.5-flare", "nunchux:gpt-image-2"]) {
      const model = resolveModel(id);
      expect(model.entry.guide, id).toBe("gpt_image");
      expect(model.fieldSlots.map((slot) => slot.field), id).toEqual(["mask_url"]);
      expect(option(id, "complexity"), id).toBeUndefined();
      expect(built(id, { refUrls: { image: [image] }, options: { aspect_ratio: "16:9", resolution: "1K" } }), id)
        .toMatchObject({ model: id.slice("nunchux:".length), images: [{ image_url: image }], size: "1536x864" });
    }
    expect(option("nunchux:gpt-image-2.5-flare", "quality")).toMatchObject({ enumValues: ["low", "medium", "high"], defaultValue: "high" });
    expect(option("nunchux:gpt-image-2", "quality")).toMatchObject({ enumValues: ["low", "medium"], defaultValue: "medium" });
    expect(build("nunchux:gpt-image-2", { options: { quality: "high" } })).toMatchObject({ ok: false });
    expect(option("nunchux:gpt-image-2.6-flare", "complexity")).toBeDefined();
    expect(resolveModel("nunchux:gpt-image-2.6-flare").fieldSlots.map((slot) => slot.field)).toEqual(["mask_url", "markup"]);
  });

  it("sends Nunchux Seedream 5.5 without a watermark and prices each edited image", async () => {
    const id = "nunchux:dola-seedream-5-5-261028";
    const request = built(id, { refUrls: { image: [image, image] }, options: { resolution: "1.5K" } });
    expect(request).toEqual({ model: "dola-seedream-5-5-261028", prompt, image: [image, image], size: "1.5K", output_format: "png", background: "auto", watermark: false, response_format: "url" });
    expect(NunchuxSeedream55RequestSchema.safeParse(request).success).toBe(true);
    expect(await quote(id, { refUrls: { image: [image, image] }, options: { resolution: "1.5K" } })).toBeCloseTo(0.02 + 2 * 0.008, 9);
    expect(build(id, { refUrls: { image: Array.from({ length: 11 }, () => image) } })).toMatchObject({ ok: false });
    expect(build(id, { options: { background: "transparent", output_format: "jpeg" } })).toMatchObject({ ok: false, error: expect.stringContaining("needs png") });
    const preview = previewGeneration({ model: id, prompt });
    expect(preview.ok && preview.preview.providerPath).toBe("nunchux.v2.bytedance.images.generations(request)");
  });

  it("names Nunchux Kling Image 4.0 references by id, keeps one image per request and prices each reference", async () => {
    const id = "nunchux:klingai/image-generation/kling-image-4.0";
    const request = built(id, { refUrls: { image: [image, style] }, options: { resolution: "4k", aspect_ratio: "auto" } });
    expect(request).toEqual({
      contents: [{ type: "prompt", text: prompt }, { type: "refer_image", url: image, id: "image_1" }, { type: "refer_image", url: style, id: "image_2" }],
      settings: { resolution: "4k", aspect_ratio: "auto" },
    });
    expect(NunchuxKlingImage4RequestSchema.safeParse(request).success).toBe(true);
    expect(option(id, "n")).toBeUndefined();
    expect(option(id, "series_amount")).toBeUndefined();
    expect(await quote(id, { refUrls: { image: [image, style] }, options: { resolution: "4k" } })).toBeCloseTo(0.094 + 2 * 0.003, 9);
    expect(build(id, { refUrls: { image: Array.from({ length: 11 }, () => image) } })).toMatchObject({ ok: false });
    expect(applyPromptDialect(resolveModel(id).entry.dialect, "@image1 beside @image2", { image: [IMAGE_REF, IMAGE_REF_2] })).toBe("@image_1 beside @image_2");
    const preview = previewGeneration({ model: id, prompt });
    expect(preview.ok && preview.preview.providerPath).toBe("nunchux.v2.klingai.imageGeneration.klingImage4p0(request)");
  });

  it("ranks the newly mapped board rows", () => {
    const boards = (id: string) => modelFrontierRankings(id).map(({ type, rank }) => `${type}#${rank}`);
    expect(boards("fal:blackforestlabs/flux-3.1/text-to-image")).toEqual(["t2i#7"]);
    expect(boards("fal:blackforestlabs/flux-3.1/fast/edit-image")).toEqual(["i2i#9"]);
    expect(boards("nunchux:gpt-image-2.5-sunburst")).toEqual(["t2i#2", "i2i#4"]);
    expect(boards("nunchux:klingai/image-generation/kling-image-4.0")).toEqual(["t2i#9", "i2i#6"]);
    expect(boards("nunchux:dola-seedream-5-5-261028")).toEqual(["i2i#10"]);
    expect(boards("wavespeed:kwaivgi/kling-image-v4.0/long-image")).toEqual(["t2i#9", "i2i#6"]);
  });
});
