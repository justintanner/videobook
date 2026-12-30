import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import { FRONTIER, PRICING, frontier, type CostHints } from "@apicity/cost";
import { FAL_ENDPOINT_REQUEST_SCHEMAS } from "@apicity/fal/zod";
import { createWaveSpeed } from "@apicity/wavespeed";
import {
  WaveSpeedGoogleLyria4MusicRequestSchema,
  WaveSpeedMetaMuseImage2TextToImageRequestSchema,
} from "@apicity/wavespeed/zod";
import { usageModelMeta } from "../apicity-rates.js";
import { closeEngineForTest, createEngineForTest } from "../engine.js";
import { listNotebookActions } from "../notebook-action-catalog.js";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { modelFrontierRankings } from "./frontier.js";
import { listModels } from "./listing.js";
import { modelFamily } from "./model-family.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { checkRefDurations } from "./refs.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";
import { wavespeedMethod } from "./wavespeed.js";
import type { Operation } from "./types.js";

const PROMPT = "A red lantern drifts across a twilight harbor";
const IMAGE = "https://example.test/lantern.png";
const LAST = "https://example.test/harbor.png";
const VIDEO = "https://example.test/harbor.mp4";
const AUDIO = "https://example.test/harbor.mp3";
const IMG_ID = "01890f1c-0000-7000-8000-000000000201";
const IMG_ID_2 = "01890f1c-0000-7000-8000-000000000202";

const FAL_KLING_T2V = "fal:kling/v4.5-preview/text-to-video";
const FAL_KLING_I2V = "fal:kling/v4.5-preview/image-to-video";
const WAVESPEED_MUSE = "wavespeed:meta/muse-image-2/text-to-image";
const WAVESPEED_LYRIA4 = "wavespeed:google/lyria-4/music";

interface NewModel {
  id: string;
  title: string;
  family: string;
  operations: readonly Operation[];
  slots: Readonly<Record<string, number>>;
  boards: ReadonlyArray<readonly [string, number]>;
}

const NEW_MODELS: readonly NewModel[] = [
  { id: FAL_KLING_T2V, title: "Kling 4.5 Preview", family: "video:kling-4-5-preview", operations: ["text_to_video"], slots: {}, boards: [["t2v", 1]] },
  { id: FAL_KLING_I2V, title: "Kling 4.5 Preview", family: "video:kling-4-5-preview", operations: ["image_to_video"], slots: { first_frame: 1, last_frame: 1 }, boards: [["i2v", 1]] },
  { id: WAVESPEED_MUSE, title: "Muse Image 2 (WaveSpeed)", family: "image:muse-image-2", operations: ["text_to_image"], slots: {}, boards: [["t2i", 8]] },
  { id: WAVESPEED_LYRIA4, title: "Lyria 4 (WaveSpeed)", family: "audio:lyria-4", operations: ["music"], slots: { audio: 1 }, boards: [] },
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

describe("apicity 0.34.2 adoption", () => {
  let restoreFal: () => void;

  beforeAll(() => {
    restoreFal = installFalDynamicEstimator(null);
  });

  afterAll(() => {
    restoreFal();
  });

  describe("inventory and limits", () => {
    it("sees WaveSpeed elevenlabs/scribe-v3 back in the SDK while keeping both Scribe routes out of the generation catalog", () => {
      const elevenlabs = createWaveSpeed({ apiKey: "offline" }).api.v3.elevenlabs as unknown as Record<string, unknown>;
      expect(typeof elevenlabs.scribeV3).toBe("function");
      expect(elevenlabs.scribeV2).toBeUndefined();
      expect(MODEL_ENTRIES.filter((entry) => /scribe/iu.test(entry.id))).toEqual([]);
    });

    it.each([
      ["wavespeed:elevenlabs/eleven-v4", 0.12],
      ["wavespeed:elevenlabs/eleven-v4-turbo", 0.06],
    ] as const)("%s enforces the 10,000 code-point text limit", async (id, perThousand) => {
      expect(wire(id, { prompt: "x".repeat(10_000) })).toMatchObject({ text: "x".repeat(10_000) });
      expect(refusal(id, { prompt: "x".repeat(10_001) })).toMatch(/^Text: .*10000 characters/u);
      expect((await quote(id, { prompt: "x".repeat(10_000) })).usd).toBeCloseTo(10 * perThousand, 9);
    });
  });

  describe("moved rates", () => {
    it("halves fal pixelcut/looping-video to 0.04 / 0.08 / 0.16 USD per second and reflects it in usage rates", async () => {
      for (const [resolution, rate] of [["480p", 0.04], ["768p", 0.08], ["1080p", 0.16]] as const) {
        const estimate = await quote("fal:pixelcut/looping-video", { refUrls: { image: [IMAGE] }, options: { resolution, duration: 5 } });
        expect(estimate.usd, resolution).toBeCloseTo(5 * rate, 9);
        expect(estimate.warnings, resolution).toEqual([]);
      }
      expect(usageModelMeta("fal", "pixelcut/looping-video").rate).toMatchObject({
        kind: "perUnit",
        unit: "seconds",
        minUsd: 0.04,
        maxUsd: 0.16,
      });
    });

    it("reads the updated KIE Seedance 2.6 Flash, V1 Pro and V1 Pro Fast live-feed rates", async () => {
      const id = "kie:bytedance/seedance-2-6-flash";
      for (const [resolution, plain, withVideo] of [["720p", 0.11, 0.066], ["1080p", 0.226, 0.136]] as const) {
        const options = { resolution, duration: 5 };
        expect((await quote(id, { mode: "t2v", options })).usd, `${resolution} plain`).toBeCloseTo(5 * plain, 9);
        expect((await quote(id, { mode: "extend", refUrls: { video: [VIDEO] }, options }, { inputDurationSeconds: 7 })).usd, `${resolution} video`)
          .toBeCloseTo(12 * withVideo, 9);
      }
      expect(usageModelMeta("kie", "bytedance/seedance-2-6-flash").rate).toMatchObject({
        kind: "perUnit",
        unit: "seconds",
        minUsd: 0.066,
        maxUsd: 0.226,
      });
      expect(PRICING.kie["bytedance/v1-pro-text-to-video"]).toMatchObject({
        rates: { "480p": 0.0231, "720p": 0.0513, "1080p": 0.1163 },
      });
      expect(PRICING.kie["bytedance/v1-pro-image-to-video"]).toMatchObject({
        rates: { "480p": 0.0231, "720p": 0.0513, "1080p": 0.1163 },
      });
      expect(PRICING.kie["bytedance/v1-pro-fast-image-to-video"]).toMatchObject({
        rates: { "5|720p": 0.1026, "10|720p": 0.2052, "5|1080p": 0.23255, "10|1080p": 0.4651 },
      });
    });
  });

  describe("frontier boards", () => {
    it("reads the 2026-12-24 image/video boards, the 2026-12-25 speech-to-text board and the 2026-12-28/29 refreshes", () => {
      for (const type of ["t2i", "t2v", "i2v", "v2v", "r2v", "s2s"] as const) {
        expect(FRONTIER[type].capturedOn, type).toBe("2026-12-24");
      }
      for (const type of ["i2i", "music-vocal", "music-instrumental"] as const) {
        expect(FRONTIER[type].capturedOn, type).toBe("2026-12-28");
      }
      for (const type of ["tts", "tts-clone"] as const) {
        expect(FRONTIER[type].capturedOn, type).toBe("2026-12-29");
      }
      expect(FRONTIER.stt.capturedOn).toBe("2026-12-25");
      expect(FRONTIER.stt.entries[0]).toMatchObject({ rank: 1, model: "Seed ASR 2.5" });
      expect(frontier("stt").some((row) => row.rank === 1)).toBe(false);
      expect(FRONTIER.stt.entries.some((entry) => entry.model === "Gemini Transcribe 1")).toBe(false);
    });

    it("ranks Dreamina Seedance 2.6 across the shipped routes and returns fal Seedance 2.5 US t2v to hidden", () => {
      const boards = (id: string) => modelFrontierRankings(id).map(({ type, rank }) => [type, rank]);
      expect(boards("kie:bytedance/seedance-2-6")).toEqual([["t2v", 3], ["i2v", 2], ["v2v", 3], ["r2v", 3]]);
      expect(boards("machgen:Seedance-2.6")).toEqual([["t2v", 3], ["i2v", 2], ["v2v", 3], ["r2v", 3]]);
      expect(boards("nunchux:dreamina-seedance-2-6-261215")).toEqual([["t2v", 3], ["i2v", 2], ["r2v", 3]]);
      expect(boards("fal:bytedance/seedance-2.6/text-to-video")).toEqual([["t2v", 3]]);
      expect(boards("wavespeed:bytedance/seedance-2.6/text-to-video")).toEqual([["t2v", 3]]);
      expect(listModels().some((model) => model.id === "fal:bytedance/seedance-2.5/us/text-to-video")).toBe(false);
      expect(listModels().some((model) => model.id === "fal:bytedance/seedance-2.5/us/image-to-video")).toBe(true);
    });
  });

  describe("new models", () => {
    it.each(NEW_MODELS)("offers $id with its operations, inputs, family and board ranks", ({ id, title, family, operations, slots, boards }) => {
      const model = resolveModel(id);
      expect(model).toMatchObject({ title, entry: { operations } });
      expect(modelFamily(model).family.id).toBe(family);
      expect(Object.fromEntries(model.slots.map((slot) => [slot.role, slot.max]))).toEqual(slots);
      expect(listModels().some((listed) => listed.id === id)).toBe(true);
      expect(listNotebookActions().some((action) => action.model === id)).toBe(true);
      expect(modelFrontierRankings(id).map(({ type, rank }) => [type, rank])).toEqual(boards);
    });

    it("sends fal Kling 4.5 text-to-video within its duration, resolution, aspect and prompt limits and prices it per second", async () => {
      const defaults = wire(FAL_KLING_T2V);
      expect(defaults).toEqual({
        prompt: PROMPT,
        duration: 12,
        resolution: "1080p",
        aspect_ratio: "9:16",
        enable_safety_checker: true,
      });
      expect(FAL_SCHEMAS["kling/v4.5-preview/text-to-video"]!.safeParse(defaults).success).toBe(true);
      expect(option(FAL_KLING_T2V, "duration")).toMatchObject({ minimum: 3, maximum: 45, defaultValue: 12 });
      expect(option(FAL_KLING_T2V, "resolution")).toMatchObject({ enumValues: ["480p", "1080p"], defaultValue: "1080p" });
      expect(option(FAL_KLING_T2V, "aspect_ratio")).toMatchObject({
        enumValues: ["auto", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
        defaultValue: "9:16",
      });
      expect(refusal(FAL_KLING_T2V, { prompt: "" })).toMatch(/requires a prompt/u);
      expect(refusal(FAL_KLING_T2V, { prompt: "x".repeat(52_000) })).toBe("");
      expect(refusal(FAL_KLING_T2V, { prompt: "x".repeat(52_001) })).toMatch(/^Prompt: /u);
      for (const duration of [2, 46]) expect(refusal(FAL_KLING_T2V, { options: { duration } }), String(duration)).toMatch(/^Duration: /u);
      expect(refusal(FAL_KLING_T2V, { options: { resolution: "720p" } })).toMatch(/^Resolution: /u);
      for (const [resolution, rate] of [["480p", 0.066], ["1080p", 0.246]] as const) {
        const estimate = await quote(FAL_KLING_T2V, { options: { resolution, duration: 10 } });
        expect(estimate.usd, resolution).toBeCloseTo(10 * rate, 9);
        expect(estimate.warnings, resolution).toEqual([]);
      }
    });

    it("sends fal Kling 4.5 image-to-video from first frame, last frame alone or both, requires prompt for end frame, rewrites frame mentions and prices per second", async () => {
      const schema = FAL_SCHEMAS["kling/v4.5-preview/image-to-video"]!;
      const startOnly = wire(FAL_KLING_I2V, { prompt: "", refUrls: { first_frame: [IMAGE] } });
      expect(startOnly).toEqual({
        start_image_url: IMAGE,
        duration: 12,
        resolution: "1080p",
        enable_safety_checker: true,
      });
      expect(schema.safeParse(startOnly).success).toBe(true);
      const endOnly = wire(FAL_KLING_I2V, { refUrls: { last_frame: [LAST] }, options: { resolution: "480p", duration: 3 } });
      expect(endOnly).toEqual({
        prompt: PROMPT,
        end_image_url: LAST,
        duration: 3,
        resolution: "480p",
        enable_safety_checker: true,
      });
      expect(schema.safeParse(endOnly).success).toBe(true);
      const both = wire(FAL_KLING_I2V, { refUrls: { first_frame: [IMAGE], last_frame: [LAST] }, options: { duration: 45 } });
      expect(both).toEqual({
        prompt: PROMPT,
        start_image_url: IMAGE,
        end_image_url: LAST,
        duration: 45,
        resolution: "1080p",
        enable_safety_checker: true,
      });
      expect(schema.safeParse(both).success).toBe(true);
      expect(resolveModel(FAL_KLING_I2V).options.map((item) => item.name)).not.toContain("aspect_ratio");
      expect(refusal(FAL_KLING_I2V, { refUrls: {} })).toMatch(/needs one of: first_frame, last_frame/u);
      expect(refusal(FAL_KLING_I2V, { prompt: "", refUrls: { last_frame: [LAST] } })).toMatch(/requires prompt when end_image_url is set/u);
      expect(refusal(FAL_KLING_I2V, { prompt: "", refUrls: { first_frame: [IMAGE], last_frame: [LAST] } })).toMatch(/requires prompt when end_image_url is set/u);
      for (const duration of [2, 46]) expect(refusal(FAL_KLING_I2V, { options: { duration }, refUrls: { first_frame: [IMAGE] } }), String(duration)).toMatch(/^Duration: /u);
      expect(applyPromptDialect(
        resolveModel(FAL_KLING_I2V).entry.dialect,
        "Transition from @firstframe to @lastframe",
        { first_frame: [IMG_ID], last_frame: [IMG_ID_2] },
      )).toBe("Transition from @image_1 to @image_2");
      for (const [resolution, rate] of [["480p", 0.066], ["1080p", 0.246]] as const) {
        const estimate = await quote(FAL_KLING_I2V, { refUrls: { first_frame: [IMAGE] }, options: { resolution, duration: 10 } });
        expect(estimate.usd, resolution).toBeCloseTo(10 * rate, 9);
        expect(estimate.warnings, resolution).toEqual([]);
      }
    });

    it("sends WaveSpeed Muse Image 2 across its published aspect ratios, sizes and formats at 0.01 USD per image", async () => {
      const client = createWaveSpeed({ apiKey: "offline" });
      expect(typeof wavespeedMethod(client, "meta/muse-image-2/text-to-image")).toBe("function");
      const defaults = wire(WAVESPEED_MUSE);
      expect(defaults).toEqual({ prompt: PROMPT, aspect_ratio: "9:16", resolution: "2k" });
      expect(WaveSpeedMetaMuseImage2TextToImageRequestSchema.safeParse(defaults).success).toBe(true);
      const ratios = ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9", "9:21", "4:1", "1:4"];
      expect(option(WAVESPEED_MUSE, "aspect_ratio")).toMatchObject({ enumValues: ratios, defaultValue: "9:16" });
      expect(option(WAVESPEED_MUSE, "resolution")).toMatchObject({ enumValues: ["1k", "2k"], defaultValue: "2k" });
      expect(option(WAVESPEED_MUSE, "output_format")).toMatchObject({ enumValues: ["jpeg", "png", "webp"] });
      for (const aspect_ratio of ratios) {
        const req = wire(WAVESPEED_MUSE, { options: { aspect_ratio, resolution: "1k", output_format: "png" } });
        expect(WaveSpeedMetaMuseImage2TextToImageRequestSchema.safeParse(req).success, aspect_ratio).toBe(true);
      }
      expect(refusal(WAVESPEED_MUSE, { prompt: "" })).toMatch(/requires a prompt/u);
      expect(refusal(WAVESPEED_MUSE, { refUrls: { image: [IMAGE] } })).toMatch(/does not accept image refs/u);
      for (const resolution of ["1k", "2k"] as const) {
        const estimate = await quote(WAVESPEED_MUSE, { options: { resolution } });
        expect(estimate.usd, resolution).toBeCloseTo(0.01, 9);
        expect(estimate.warnings, resolution).toEqual([]);
      }
    });

    it("sends WaveSpeed Lyria 4 music with optional 3 s+ reference audio and mp3/wav output at 0.125 USD per generation", async () => {
      const client = createWaveSpeed({ apiKey: "offline" });
      expect(typeof wavespeedMethod(client, "google/lyria-4/music")).toBe("function");
      const plain = wire(WAVESPEED_LYRIA4);
      expect(plain).toEqual({ prompt: PROMPT });
      expect(WaveSpeedGoogleLyria4MusicRequestSchema.safeParse(plain).success).toBe(true);
      const styled = wire(WAVESPEED_LYRIA4, { refUrls: { audio: [AUDIO] }, options: { output_format: "wav" } });
      expect(styled).toEqual({ prompt: PROMPT, audio: AUDIO, output_format: "wav" });
      expect(WaveSpeedGoogleLyria4MusicRequestSchema.safeParse(styled).success).toBe(true);
      expect(option(WAVESPEED_LYRIA4, "output_format")).toMatchObject({ enumValues: ["mp3", "wav"] });
      expect(refusal(WAVESPEED_LYRIA4, { prompt: "" })).toMatch(/requires a prompt/u);
      expect(refusal(WAVESPEED_LYRIA4, { prompt: "x".repeat(20_000) })).toBe("");
      expect(refusal(WAVESPEED_LYRIA4, { prompt: "x".repeat(20_001) })).toMatch(/^Prompt: /u);
      expect(resolveModel(WAVESPEED_LYRIA4).entry.rules?.refDurationMs?.audio).toEqual({ minimum: 3_000 });
      for (const call of [{}, { refUrls: { audio: [AUDIO] }, options: { output_format: "wav" } }]) {
        const estimate = await quote(WAVESPEED_LYRIA4, call);
        expect(estimate.usd).toBeCloseTo(0.125, 9);
        expect(estimate.warnings).toEqual([]);
      }

      const dir = await mkdtemp(join(tmpdir(), "vb-lyria4-"));
      const engine = createEngineForTest(dir);
      try {
        const shortAudio = await engine.artifacts.create("audio", "short");
        if (!shortAudio.ok) throw new Error(shortAudio.error.message);
        await engine.files.write(shortAudio.value.artifactId, "original.mp3", Buffer.from("short"));
        await engine.metadata.artifacts.write(shortAudio.value.artifactId, "original", { duration: 2.1 });

        const longAudio = await engine.artifacts.create("audio", "long");
        if (!longAudio.ok) throw new Error(longAudio.error.message);
        await engine.files.write(longAudio.value.artifactId, "original.mp3", Buffer.from("long"));
        await engine.metadata.artifacts.write(longAudio.value.artifactId, "original", { duration: 120 });

        const model = resolveModel(WAVESPEED_LYRIA4);
        expect(await checkRefDurations(engine, model, { audio: [shortAudio.value.artifactId] }))
          .toMatch(/requires at least 3 s per audio reference/u);
        expect(await checkRefDurations(engine, model, { audio: [longAudio.value.artifactId] })).toBeNull();
      } finally {
        closeEngineForTest(dir, engine);
        await rm(dir, { recursive: true, force: true, maxRetries: 3 });
      }
    });
  });
});
