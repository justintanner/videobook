import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import { FRONTIER, modelDisplay, modelSlug, type CostHints } from "@apicity/cost";
import { FAL_ENDPOINT_REQUEST_SCHEMAS } from "@apicity/fal/zod";
import { VeoExtendRequestSchema, VeoGenerateRequestSchema } from "@apicity/kie/zod";
import { MACHGEN_IMAGE_SURFACES, MachGenGenerateRequestSchema } from "@apicity/machgen/zod";
import { usageModelMeta } from "../apicity-rates.js";
import { listNotebookActions } from "../notebook-action-catalog.js";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { modelFrontierRankings } from "./frontier.js";
import { listModels } from "./listing.js";
import { MACHGEN_IMAGE_SPECS } from "./machgen.js";
import { modelFamily } from "./model-family.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";
import type { Operation } from "./types.js";

const PROMPT = "A red lantern drifts across a twilight harbor";
const IMAGE = "https://example.test/lantern.png";
const LAST = "https://example.test/harbor.png";
const VIDEO = "https://example.test/harbor.mp4";
const IMG_ID = "01890f1c-0000-7000-8000-000000000101";
const IMG_ID_2 = "01890f1c-0000-7000-8000-000000000102";

const MACHGEN_KLING = "machgen:Kling-v4.5-preview";
const FAL_KLING = "fal:kling/v4.5-preview/reference-to-video";
const MACHGEN_MUSE = "machgen:Muse-Image-2.0";

interface NewModel {
  id: string;
  title: string;
  family: string;
  operations: readonly Operation[];
  slots: Readonly<Record<string, number>>;
  boards: ReadonlyArray<readonly [string, number]>;
}

const NEW_MODELS: readonly NewModel[] = [
  { id: MACHGEN_KLING, title: "Kling 4.5 Preview (MachGen)", family: "video:kling-4-5-preview", operations: ["text_to_video", "image_to_video"], slots: { first_frame: 1, last_frame: 1 }, boards: [["t2v", 1], ["i2v", 1]] },
  { id: FAL_KLING, title: "Kling 4.5 Preview", family: "video:kling-4-5-preview", operations: ["reference_to_video"], slots: { image: 9 }, boards: [["r2v", 1]] },
  { id: MACHGEN_MUSE, title: "Muse Image 2 (MachGen)", family: "image:muse-image-2", operations: ["text_to_image", "edit_image"], slots: { image: 10 }, boards: [["t2i", 8]] },
];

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

async function quote(id: string, call: Partial<WireRequestInput> = {}, hints: CostHints = {}) {
  const result = await estimateGeneration(resolveModel(id), { prompt: PROMPT, ...call }, hints);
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
    ] as const)("%s takes 10,000 characters, counted as code points, and names the limit when it refuses more", async (id, perThousand) => {
      expect(wire(id, { prompt: "x".repeat(10_000) })).toMatchObject({ text: "x".repeat(10_000) });
      expect(refusal(id, { prompt: "🎬".repeat(10_000) })).toBe("");
      expect(refusal(id, { prompt: "x".repeat(10_001) })).toMatch(/^Text: .*10000 characters/u);
      expect(refusal(id, { prompt: "🎬".repeat(10_001) })).toMatch(/^Text: .*10000 characters/u);
      const estimate = await quote(id, { prompt: "x".repeat(10_000) });
      expect(estimate.usd).toBeCloseTo(10 * perThousand, 9);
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

  it("caps the new song count at the one song a generation keeps and leaves out Nano Banana 3's pixel size", () => {
    for (const id of ["fal:mureka/api/generate/song", "fal:mureka/api/generate/instrumental"]) {
      expect(resolveModel(id).options.find((option) => option.name === "num_outputs")?.maximum, id).toBe(1);
      expect(refusal(id, { options: { num_outputs: 3 } }), id).toMatch(/num_outputs 3 would pay for 3 and save one/u);
      expect(wire(id), id).toMatchObject({ num_outputs: 1 });
    }
    const edit = "fal:google/nano-banana-3/edit";
    expect(resolveModel(edit).options.map((option) => option.name)).not.toContain("image_size");
    expect(wire(edit, { refUrls: { image: [IMAGE] } })).not.toHaveProperty("image_size");
  });

  describe("new models", () => {
    function option(id: string, name: string) {
      return resolveModel(id).options.find((candidate) => candidate.name === name);
    }

    function machgenWire(id: string, call: Partial<WireRequestInput> = {}): Record<string, unknown> {
      const request = wire(id, call);
      expect(MachGenGenerateRequestSchema.safeParse(request).success).toBe(true);
      return request;
    }

    it.each(NEW_MODELS)("offers $id with its operations, inputs, family and board ranks", ({ id, title, family, operations, slots, boards }) => {
      const model = resolveModel(id);
      expect(model).toMatchObject({ title, entry: { operations } });
      expect(modelFamily(model).family.id).toBe(family);
      expect(Object.fromEntries(model.slots.map((slot) => [slot.role, slot.max]))).toEqual(slots);
      expect(listModels().some((listed) => listed.id === id)).toBe(true);
      expect(listNotebookActions().some((action) => action.model === id)).toBe(true);
      expect(modelFrontierRankings(id).map(({ type, rank }) => [type, rank])).toEqual(boards);
    });

    it("sends MachGen Kling 4.5 text, a first frame, a last frame alone and both frames", () => {
      const settings = { resolution: "1080p", duration: 45, aspect_ratio: "21:9" };
      expect(machgenWire(MACHGEN_KLING, { options: settings })).toEqual({
        model: "Kling-v4.5-preview", task_type: "T2V", prompt: PROMPT,
        video_config: { height: 1080, duration_secs: 45, aspect_ratio: "21:9" },
      });
      const frames = { model: "Kling-v4.5-preview", task_type: "I2V", prompt: PROMPT, video_config: { height: 480, duration_secs: 3 } };
      const options = { resolution: "480p", duration: 3 };
      expect(machgenWire(MACHGEN_KLING, { options, refUrls: { first_frame: [IMAGE] } })).toEqual({ ...frames, src_image_urls: [IMAGE] });
      expect(machgenWire(MACHGEN_KLING, { options, refUrls: { last_frame: [LAST] } })).toEqual({ ...frames, src_image_urls: [LAST], keyframe_indices: [-1] });
      expect(machgenWire(MACHGEN_KLING, { options, refUrls: { first_frame: [IMAGE], last_frame: [LAST] } })).toEqual({ ...frames, src_image_urls: [IMAGE, LAST] });
    });

    it("holds MachGen Kling 4.5 to its lengths, resolutions, prompt size and inputs", () => {
      expect(option(MACHGEN_KLING, "resolution")).toMatchObject({ enumValues: ["480p", "1080p"], defaultValue: "1080p" });
      expect(resolveModel(MACHGEN_KLING).options.map(({ name }) => name).sort()).toEqual(["aspect_ratio", "duration", "resolution"]);
      for (const duration of [-1, 3, 45]) expect(refusal(MACHGEN_KLING, { options: { duration } }), String(duration)).toBe("");
      for (const duration of [2, 46]) expect(refusal(MACHGEN_KLING, { options: { duration } }), String(duration)).toMatch(/^Duration: /u);
      expect(refusal(MACHGEN_KLING, { options: { resolution: "720p" } })).toMatch(/^Resolution: /u);
      expect(refusal(MACHGEN_KLING, { prompt: "x".repeat(52_000) })).toBe("");
      expect(refusal(MACHGEN_KLING, { prompt: "x".repeat(52_001) })).toMatch(/52000/u);
      expect(refusal(MACHGEN_KLING, { prompt: "ก".repeat(22_001) })).toMatch(/prompt/iu);
      expect(refusal(MACHGEN_KLING, { prompt: "" })).toMatch(/prompt/iu);
      expect(refusal(MACHGEN_KLING, { prompt: "", refUrls: { first_frame: [IMAGE] } })).toBe("");
      expect(refusal(MACHGEN_KLING, { refUrls: { image: [IMAGE] } })).toMatch(/does not accept image refs/u);
    });

    it("sends fal Kling 4.5 one to nine reference images and names them as fal does", () => {
      const options = { resolution: "480p", duration: 45, aspect_ratio: "auto" };
      const request = wire(FAL_KLING, { options, refUrls: { image: [IMAGE, LAST] } });
      expect(request).toEqual({ prompt: PROMPT, image_urls: [IMAGE, LAST], resolution: "480p", duration: 45, aspect_ratio: "auto", enable_safety_checker: true });
      expect(FAL_SCHEMAS["kling/v4.5-preview/reference-to-video"]!.safeParse(request).success).toBe(true);
      expect(option(FAL_KLING, "duration")).toMatchObject({ minimum: 3, maximum: 45 });
      expect(option(FAL_KLING, "resolution")).toMatchObject({ enumValues: ["480p", "1080p"], defaultValue: "1080p" });
      expect(refusal(FAL_KLING, { refUrls: { image: many(IMAGE, 9) } })).toBe("");
      expect(refusal(FAL_KLING, { refUrls: { image: many(IMAGE, 10) } })).toMatch(/at most 9 image refs/u);
      expect(refusal(FAL_KLING, {})).toMatch(/at least 1 image ref/u);
      for (const duration of [2, 46]) expect(refusal(FAL_KLING, { options: { duration }, refUrls: { image: [IMAGE] } }), String(duration)).toMatch(/^Duration: /u);
      expect(applyPromptDialect(resolveModel(FAL_KLING).entry.dialect, "@image2 follows @image1", { image: [IMG_ID, IMG_ID_2] })).toBe("@Image2 follows @Image1");
    });

    it("prices Kling 4.5 by the second and says why a length the model chooses has no price", async () => {
      const refUrls = { image: [IMAGE] };
      for (const [resolution, machgen, fal] of [["480p", 0.066, 0.066], ["1080p", 0.246, 0.246]] as const) {
        const options = { resolution, duration: 10 };
        expect((await quote(MACHGEN_KLING, { options })).usd, resolution).toBeCloseTo(10 * machgen, 9);
        expect((await quote(FAL_KLING, { options, refUrls })).usd, resolution).toBeCloseTo(10 * fal, 9);
      }
      const open = await quote(MACHGEN_KLING, { options: { duration: -1 } });
      expect(open).toMatchObject({ usd: 0, warnings: [expect.stringContaining("generated length")] });
    });

    it("sends MachGen Muse Image 2 only the sizes it publishes, one image at one price", async () => {
      const sizes = MACHGEN_IMAGE_SURFACES["Muse-Image-2.0"].T2I.sizes!;
      expect(option(MACHGEN_MUSE, "aspect_ratio")).toMatchObject({ enumValues: Object.keys(sizes), defaultValue: "9:16" });
      expect(option(MACHGEN_MUSE, "resolution")).toMatchObject({ enumValues: ["1K", "2K"], defaultValue: "2K" });
      for (const [aspect_ratio, pairs] of Object.entries(sizes)) {
        for (const [index, resolution] of ["1K", "2K"].entries()) {
          const [width, height] = pairs[index]!;
          expect(machgenWire(MACHGEN_MUSE, { options: { aspect_ratio, resolution } }), `${aspect_ratio} ${resolution}`)
            .toEqual({ model: "Muse-Image-2.0", task_type: "T2I", prompt: PROMPT, image_config: { width, height } });
        }
      }
      expect(machgenWire(MACHGEN_MUSE, { refUrls: { image: many(IMAGE, 10) } })).toMatchObject({ task_type: "I2I", src_image_urls: many(IMAGE, 10) });
      expect(refusal(MACHGEN_MUSE, { refUrls: { image: many(IMAGE, 11) } })).toMatch(/at most 10 image refs/u);
      expect((await quote(MACHGEN_MUSE)).usd).toBeCloseTo(0.005, 9);
      expect((await quote(MACHGEN_MUSE, { refUrls: { image: [IMAGE] } })).usd).toBeCloseTo(0.005, 9);
    });
  });

  it("reads the 2026-12-24 image and video boards and the 2026-12-28 image-editing board", () => {
    for (const type of ["t2i", "t2v", "i2v", "v2v", "r2v"] as const) expect(FRONTIER[type].capturedOn, type).toBe("2026-12-24");
    expect(FRONTIER.i2i.capturedOn).toBe("2026-12-28");
  });
});
