import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import { FRONTIER, modelDisplay, modelSlug } from "@apicity/cost";
import { FAL_ENDPOINT_REQUEST_SCHEMAS } from "@apicity/fal/zod";
import { VeoExtendRequestSchema, VeoGenerateRequestSchema } from "@apicity/kie/zod";
import { MachGenGenerateRequestSchema } from "@apicity/machgen/zod";
import { usageModelMeta } from "../apicity-rates.js";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { listModels } from "./listing.js";
import { MACHGEN_IMAGE_SPECS } from "./machgen.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";

const PROMPT = "A red lantern drifts across a twilight harbor";
const IMAGE = "https://example.test/lantern.png";
const VIDEO = "https://example.test/harbor.mp4";

const WITHDRAWN_FAL_ENDPOINTS = [
  "creatify/boreal",
  "fal-ai/gpt-image-1.5",
  "fal-ai/gpt-image-1.5/edit",
  "fal-ai/kandinsky6-lite/text-to-video",
  "fal-ai/kandinsky6-lite/image-to-video",
  "fal-ai/kandinsky6-vsr",
  "fal-ai/kandinsky6-vsr/lite",
  "microsoft/mai-image-2.5-pro",
  "microsoft/mai-image-2.5-pro/edit",
  "minimax/h3-max/styles/16bit-pixel",
  "minimax/h3-max/styles/hand-drawn",
  "minimax/h3-max/styles/low-poly",
  "minimax/h3-max/styles/retro-toon-70s",
  "minimax/h3-max/styles/vhs",
  "nvidia/cosmos-3-super/text-to-image",
  "fal-ai/flux-3-action/so101",
] as const;

const KEPT_FAL_ENDPOINTS = [
  "fal-ai/kandinsky6-pro/text-to-video",
  "fal-ai/kandinsky6-pro/image-to-video",
  "nvidia/cosmos-3-super/image-to-video",
  "microsoft/mai-image-2.7/text-to-image",
  "microsoft/mai-image-2.7/edit",
] as const;

const RETIRED_VEO = [
  ["veo3", "Veo 3", "Kie retired Veo 3 (Kie) on 2026-12-09; Veo 3.1 Lite (Kie) replaces it: use kie:veo3_lite."],
  ["veo3_fast", "Veo 3 Fast", "Kie retired Veo 3 Fast (Kie) on 2026-12-09; Veo 3.1 Lite (Kie) replaces it: use kie:veo3_lite."],
] as const;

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

async function quote(id: string, call: Partial<WireRequestInput> = {}) {
  const result = await estimateGeneration(resolveModel(id), { prompt: PROMPT, ...call });
  if (!result.ok) throw new Error(`${id}: ${result.error}`);
  return result.estimate;
}

function many(url: string, count: number): string[] {
  return Array.from({ length: count }, () => url);
}

describe("apicity 0.34.0 adoption", () => {
  let restoreFal: () => void;

  beforeAll(() => {
    restoreFal = installFalDynamicEstimator(null);
  });

  afterAll(() => {
    restoreFal();
  });

  describe("removals", () => {
    it("catalogs no fal endpoint that 0.34.0 withdrew and keeps the ones with similar names", () => {
      const ids = new Set(MODEL_ENTRIES.map((entry) => entry.id));
      for (const endpoint of WITHDRAWN_FAL_ENDPOINTS) {
        expect(FAL_SCHEMAS[endpoint], endpoint).toBeUndefined();
        expect(ids.has(`fal:${endpoint}`), endpoint).toBe(false);
      }
      for (const endpoint of KEPT_FAL_ENDPOINTS) {
        expect(FAL_SCHEMAS[endpoint], endpoint).toBeDefined();
        expect(ids.has(`fal:${endpoint}`), endpoint).toBe(true);
      }
    });

    it.each(RETIRED_VEO)("shows the retired kie:%s row from the catalog alone and never builds or prices it", async (apiId, label, message) => {
      const id = `kie:${apiId}`;
      expect(VeoGenerateRequestSchema.safeParse({ prompt: PROMPT, model: apiId }).success).toBe(false);
      expect(() => modelSlug("kie", apiId as never)).toThrow();
      expect(() => modelDisplay("kie", apiId as never)).toThrow();
      const model = resolveModel(id);
      expect(model).toMatchObject({ title: `${label} (Kie)`, retired: message });
      expect(model.options.map((option) => option.name)).toEqual(resolveModel("kie:veo3_lite").options.map((option) => option.name));
      expect(listModels().some((listed) => listed.id === id)).toBe(false);
      expect(usageModelMeta("kie", apiId)).toMatchObject({ modelLabel: label, rate: null });
      for (const mode of model.modes) {
        expect(build(id, { mode: mode.id })).toEqual({ ok: false, error: message });
        expect(await estimateGeneration(model, { prompt: PROMPT, mode: mode.id })).toEqual({ ok: false, error: message });
      }
    });

    it("still sends Kie Veo 3.1 Lite, the only Veo id Kie keeps", async () => {
      const request = wire("kie:veo3_lite");
      expect(request).toMatchObject({ model: "veo3_lite", prompt: PROMPT });
      expect(VeoGenerateRequestSchema.safeParse(request).success).toBe(true);
      expect(VeoExtendRequestSchema.shape.model.safeParse("fast").success).toBe(false);
      expect((await quote("kie:veo3_lite", { options: { resolution: "720p" } })).usd).toBeCloseTo(0.15, 9);
    });

    it("catalogs neither WaveSpeed Scribe route", () => {
      expect(MODEL_ENTRIES.filter((entry) => /scribe/iu.test(entry.id))).toEqual([]);
    });
  });

  describe("narrowed limits", () => {
    it.each([
      ["wavespeed:elevenlabs/eleven-v4", 0.12],
      ["wavespeed:elevenlabs/eleven-v4-turbo", 0.06],
    ] as const)("%s takes 5,000 characters, counted as code points, and names the limit when it refuses more", async (id, perThousand) => {
      expect(wire(id, { prompt: "x".repeat(5_000) })).toMatchObject({ text: "x".repeat(5_000) });
      expect(refusal(id, { prompt: "🎬".repeat(5_000) })).toBe("");
      expect(refusal(id, { prompt: "x".repeat(5_001) })).toMatch(/^Text: .*5000 characters/u);
      expect(refusal(id, { prompt: "🎬".repeat(5_001) })).toMatch(/^Text: .*5000 characters/u);
      const estimate = await quote(id, { prompt: "x".repeat(5_000) });
      expect(estimate.usd).toBeCloseTo(5 * perThousand, 9);
      expect(estimate.warnings).toEqual([]);
    });

    it("sends no source video on any MachGen image task, where MachGen takes at most three", () => {
      const task = { model: "GPT-Image-2.6-Flare", task_type: "I2I", prompt: PROMPT, src_image_urls: [IMAGE], image_config: { width: 1024, height: 1024 } };
      const tooMany = MachGenGenerateRequestSchema.safeParse({ ...task, src_video_urls: many(VIDEO, 4) });
      expect(tooMany.error?.issues.map((issue) => issue.message)).toContain("I2I accepts at most 3 source videos; got 4");
      for (const apiId of Object.keys(MACHGEN_IMAGE_SPECS)) {
        const id = `machgen:${apiId}`;
        expect(resolveModel(id).slots.map((slot) => slot.role), id).toEqual(["image"]);
        expect(refusal(id, { refUrls: { image: [IMAGE], video: many(VIDEO, 4) } }), id).not.toBe("");
        for (const refUrls of [{}, { image: [IMAGE] }]) expect(wire(id, { refUrls }), id).not.toHaveProperty("src_video_urls");
      }
    });
  });

  it("offers neither a song count, because a generation keeps one song, nor Nano Banana 3's pixel size", () => {
    for (const id of ["fal:mureka/api/generate/song", "fal:mureka/api/generate/instrumental"]) {
      expect(resolveModel(id).options.map((option) => option.name), id).not.toContain("num_outputs");
      expect(refusal(id, { options: { num_outputs: 3 } }), id).toMatch(/num_outputs/u);
      expect(wire(id), id).toMatchObject({ num_outputs: 1 });
    }
    const edit = "fal:google/nano-banana-3/edit";
    expect(resolveModel(edit).options.map((option) => option.name)).not.toContain("image_size");
    expect(wire(edit, { refUrls: { image: [IMAGE] } })).not.toHaveProperty("image_size");
  });

  it("reads the 2026-12-23 image and video boards and the 2026-12-17 video-editing board", () => {
    for (const type of ["t2i", "i2i", "t2v", "i2v", "r2v"] as const) expect(FRONTIER[type].capturedOn, type).toBe("2026-12-23");
    expect(FRONTIER.v2v.capturedOn).toBe("2026-12-17");
  });
});
