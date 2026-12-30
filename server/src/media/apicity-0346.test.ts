import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import { FRONTIER, frontier, type CostHints } from "@apicity/cost";
import { FAL_ENDPOINT_REQUEST_SCHEMAS } from "@apicity/fal/zod";
import {
  BytedanceSeedAudio15TextToAudioRequestSchema,
  Magi2ReferenceToVideoRequestSchema,
  MediaGenerationRequestSchema,
  MuseImage20RequestSchema,
  SunoMusicModelSchema,
  SunoSpeechModelSchema,
  SunoSpeechRequestSchema,
  SunoSpeechTaskResultJsonSchema,
} from "@apicity/kie/zod";
import { createXai } from "@apicity/xai";
import { WaveSpeedAceMusicAceMusicV1RequestSchema } from "@apicity/wavespeed/zod";
import { usageModelMeta } from "../apicity-rates.js";
import { listNotebookActions } from "../notebook-action-catalog.js";
import { MODEL_ENTRIES } from "./catalog.js";
import { providerResultUrls } from "./complete.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { frontierCatalogId, modelFrontierRankings } from "./frontier.js";
import { FRONTIER_CATALOG_GAPS } from "./frontier-gaps.js";
import { listModels, modelListing } from "./listing.js";
import { modelFamily } from "./model-family.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";
import { SEED_AUDIO_15_DESCRIPTION } from "./seed-audio.js";
import type { Operation } from "./types.js";

const PROMPT = "A red lantern drifts across a twilight harbor";
const DIALOGUE_PROMPT = 'A narrator whispers over gentle rain: "The harbor is quiet tonight."';
const IMAGE = "https://example.test/lantern.png";
const IMAGE_2 = "https://example.test/harbor.png";
const VIDEO = "https://example.test/harbor.mp4";
const AUDIO = "https://example.test/voice.mp3";
const IMG_ID = "01890f1c-0000-7000-8000-000000000401";
const IMG_ID_2 = "01890f1c-0000-7000-8000-000000000402";
const VID_ID = "01890f1c-0000-7000-8000-000000000403";
const AUD_ID = "01890f1c-0000-7000-8000-000000000404";

const KIE_MUSE_IMAGE = "kie:muse/image-2-0";
const KIE_MAGI_R2V = "kie:magi-2/reference-to-video";
const KIE_SUNO_GENERATE = "kie:ai-music-api/generate";
const KIE_SUNO_SPEECH = "kie:ai-music-api/speech";
const KIE_SEED_AUDIO = "kie:bytedance/seed-audio-1-5-text-to-audio";
const FAL_MUREKA_SONG = "fal:mureka/v9.6/generate/song";
const FAL_MUREKA_INSTRUMENTAL = "fal:mureka/v9.6/generate/instrumental";
const WAVESPEED_ACE_MUSIC = "wavespeed:ace-music/ace-music-v1";

interface NewModel {
  id: string;
  title: string;
  family: string;
  operations: readonly Operation[];
  slots: Readonly<Record<string, number>>;
  boards: ReadonlyArray<readonly [string, number]>;
}

const NEW_MODELS: readonly NewModel[] = [
  { id: KIE_MUSE_IMAGE, title: "Muse Image 2", family: "image:muse-image-2", operations: ["text_to_image", "edit_image"], slots: { image: 10 }, boards: [["t2i", 8]] },
  { id: KIE_MAGI_R2V, title: "MAGI-2", family: "video:magi-2", operations: ["reference_to_video"], slots: { image: 10, video: 5, audio: 5 }, boards: [["r2v", 10]] },
  { id: KIE_SUNO_SPEECH, title: "Suno Speech", family: "audio:suno-speech", operations: ["speech"], slots: {}, boards: [] },
  { id: KIE_SEED_AUDIO, title: "Seed Audio 1.5 Text to Audio", family: "audio:seed-audio-1-5-text-to-audio", operations: ["dialogue"], slots: { image: 1, audio: 6 }, boards: [] },
  { id: FAL_MUREKA_SONG, title: "Mureka V9.6", family: "audio:mureka-v9-6", operations: ["music"], slots: {}, boards: [] },
  { id: FAL_MUREKA_INSTRUMENTAL, title: "Mureka V9.6 Instrumental", family: "audio:mureka-v9-6-instrumental", operations: ["music"], slots: {}, boards: [] },
  { id: WAVESPEED_ACE_MUSIC, title: "ACE Music v1 (WaveSpeed)", family: "audio:ace-music-v1", operations: ["music"], slots: {}, boards: [] },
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

function many(url: string, count: number): string[] {
  return Array.from({ length: count }, () => url);
}

describe("apicity 0.34.6 adoption", () => {
  let restoreFal: () => void;

  beforeAll(() => {
    restoreFal = installFalDynamicEstimator(null);
  });

  afterAll(() => {
    restoreFal();
  });

  describe("changes under existing catalog models", () => {
    it("prices MachGen Kling-v4.5-preview at the raised 0.066 USD/s (480p) and 0.246 USD/s (1080p) rates", async () => {
      for (const [resolution, rate] of [["480p", 0.066], ["1080p", 0.246]] as const) {
        const estimate = await quote("machgen:Kling-v4.5-preview", { options: { resolution, duration: 10 } });
        expect(estimate.usd, resolution).toBeCloseTo(10 * rate, 9);
        expect(estimate.warnings, resolution).toEqual([]);
      }
      expect(usageModelMeta("machgen", "Kling-v4.5-preview").rate).toMatchObject({
        kind: "perUnit",
        unit: "seconds",
        minUsd: 0.066,
        maxUsd: 0.246,
      });
    });

    it("adds V6_1 and V6_1_WILD to kie:ai-music-api/generate while keeping V6 as the default", async () => {
      expect(SunoMusicModelSchema.options).toEqual(["V6", "V6_MINI", "V6_WILD", "V6_1", "V6_1_WILD"]);
      expect(option(KIE_SUNO_GENERATE, "model")).toMatchObject({
        defaultValue: "V6",
        description: expect.stringMatching(/V6_1.*V6_1_WILD/u),
      });
      const defaultReq = wire(KIE_SUNO_GENERATE);
      expect(defaultReq).toMatchObject({
        model: "ai-music-api/generate",
        input: { custom_mode: false, instrumental: true, model: "V6", prompt: PROMPT },
      });
      expect(refusal(KIE_SUNO_GENERATE, { options: { model: "not-a-version" } })).toMatch(/^Model: /u);
      for (const version of ["V6_1", "V6_1_WILD"] as const) {
        const simple = wire(KIE_SUNO_GENERATE, { options: { model: version } });
        expect(MediaGenerationRequestSchema.safeParse(simple).success, version).toBe(true);
        expect(simple).toMatchObject({ model: "ai-music-api/generate", input: { model: version } });
        const standardPrice = await quote(KIE_SUNO_GENERATE, { options: { model: version } });
        expect(standardPrice.usd, `${version} standard`).toBeCloseTo(0.06, 9);
        expect(standardPrice.warnings, `${version} standard`).toEqual([]);

        const maxPrice = await quote(KIE_SUNO_GENERATE, {
          options: { model: version, custom_mode: true, max_mode: true, style: "acoustic folk", title: "Harbor" },
        });
        expect(maxPrice.usd, `${version} max`).toBeCloseTo(0.12, 9);
        expect(maxPrice.warnings, `${version} max`).toEqual([]);
      }
    });

    it("refuses line-break API keys without quoting the key and blocks traversal path segments", async () => {
      const secret = "sk-secret-key-do-not-quote";
      const badKeyClient = createXai({ apiKey: `${secret}\nX-Evil: 1`, baseURL: "http://127.0.0.1:1" });
      await expect(badKeyClient.get.v1.models()).rejects.toSatisfy((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        return message.includes("Authorization") && !message.includes(secret);
      });

      const traversalClient = createXai({ apiKey: "test-key", baseURL: "http://127.0.0.1:1" });
      await expect(traversalClient.get.v1.files.content("..")).rejects.toThrow(/path segment/u);
    });
  });

  describe("frontier boards", () => {
    it("reads the 2026-12-28 boards, ranks new KIE image/video rows and keeps non-catalog gaps intact", () => {
      for (const type of ["i2i", "music-vocal", "music-instrumental"] as const) {
        expect(FRONTIER[type].capturedOn, type).toBe("2026-12-28");
      }
      expect(FRONTIER.tts.capturedOn).toBe("2026-12-29");
      expect(modelFrontierRankings(KIE_MUSE_IMAGE).map(({ type, rank }) => [type, rank])).toEqual([["t2i", 8]]);
      expect(modelFrontierRankings(KIE_MAGI_R2V).map(({ type, rank }) => [type, rank])).toEqual([["r2v", 10]]);
      expect(frontier("music-vocal").some((row) => row.rank === 1 && frontierCatalogId(row) === FAL_MUREKA_SONG)).toBe(true);
      expect(frontier("music-vocal").some((row) => row.rank === 2 && frontierCatalogId(row) === WAVESPEED_ACE_MUSIC)).toBe(true);
      expect(frontier("music-instrumental").some((row) => row.rank === 3 && frontierCatalogId(row) === FAL_MUREKA_INSTRUMENTAL)).toBe(true);
      expect(FRONTIER_CATALOG_GAPS["bach:Bach-1.0-Pro"]).toMatch(/Bach/u);
      const ids = new Set(MODEL_ENTRIES.map((entry) => entry.id));
      expect(ids.has("kie:nvidia/nemotron-3-5-transcribe")).toBe(false);
      expect(ids.has("bach:Bach-1.0-Pro")).toBe(false);
      for (const { id } of NEW_MODELS) {
        expect(FRONTIER_CATALOG_GAPS).not.toHaveProperty(id);
      }
    });
  });

  describe("new catalog models", () => {
    it.each(NEW_MODELS)("offers $id with its operations, inputs, family and board ranks", ({ id, title, family, operations, slots, boards }) => {
      const model = resolveModel(id);
      expect(model).toMatchObject({ title, entry: { operations } });
      expect(modelFamily(model).family.id).toBe(family);
      expect(Object.fromEntries(model.slots.map((slot) => [slot.role, slot.max]))).toEqual(slots);
      expect(listModels().some((listed) => listed.id === id)).toBe(true);
      expect(listNotebookActions().some((action) => action.model === id)).toBe(true);
      expect(modelFrontierRankings(id).map(({ type, rank }) => [type, rank])).toEqual(boards);
    });

    it("wires and prices kie:muse/image-2-0 for text-to-image and 1-10 image edits with @ImageN mentions at 0.005 USD", async () => {
      const t2i = wire(KIE_MUSE_IMAGE);
      expect(t2i).toEqual({
        model: "muse/image-2-0",
        input: {
          prompt: PROMPT,
          aspect_ratio: "9:16",
          resolution: "2K",
          output_format: "webp",
        },
      });
      expect(MuseImage20RequestSchema.safeParse(t2i).success).toBe(true);
      expect(MediaGenerationRequestSchema.safeParse(t2i).success).toBe(true);

      const edit = wire(KIE_MUSE_IMAGE, {
        prompt: "Place @Image1 in @Image2 at dusk",
        refUrls: { image: [IMAGE, IMAGE_2] },
        options: { resolution: "1K", output_format: "png", image_size: "1280x720" },
      });
      expect(edit).toEqual({
        model: "muse/image-2-0",
        input: {
          prompt: "Place @Image1 in @Image2 at dusk",
          images: [IMAGE, IMAGE_2],
          aspect_ratio: "9:16",
          resolution: "1K",
          image_size: "1280x720",
          output_format: "png",
        },
      });
      expect(MuseImage20RequestSchema.safeParse(edit).success).toBe(true);
      expect(wire(KIE_MUSE_IMAGE, { refUrls: { image: many(IMAGE, 10) } })).toMatchObject({ model: "muse/image-2-0" });
      expect(refusal(KIE_MUSE_IMAGE, { refUrls: { image: many(IMAGE, 11) } })).toMatch(/at most 10 image refs/u);
      expect(refusal(KIE_MUSE_IMAGE, { prompt: "Put @Image2 in the scene", refUrls: { image: [IMAGE] } }))
        .toContain("prompt names @Image2");
      expect(refusal(KIE_MUSE_IMAGE, { prompt: "   " })).toMatch(/requires a prompt/u);
      expect(refusal(KIE_MUSE_IMAGE, { prompt: "x".repeat(32_001) })).toMatch(/^Prompt: /u);
      expect(refusal(KIE_MUSE_IMAGE, { options: { image_size: "100x100" } })).toMatch(/^Image size: /u);
      expect(applyPromptDialect(
        resolveModel(KIE_MUSE_IMAGE).entry.dialect,
        "Combine @image1 and @image2",
        { image: [IMG_ID, IMG_ID_2] },
      )).toBe("Combine @Image1 and @Image2");

      for (const call of [
        { options: { resolution: "1K" } },
        { options: { resolution: "2K" } },
        { refUrls: { image: [IMAGE, IMAGE_2] }, options: { resolution: "2K" } },
      ]) {
        const estimate = await quote(KIE_MUSE_IMAGE, call);
        expect(estimate.usd).toBeCloseTo(0.005, 9);
        expect(estimate.warnings).toEqual([]);
      }
    });

    it("wires and prices kie:magi-2/reference-to-video across 4-30 s at 1080p for 0.088 USD/s without billing reference media", async () => {
      const model = resolveModel(KIE_MAGI_R2V);
      expect(model.entry.rules?.refDurationMs).toEqual({
        video: { minimum: 2_000, maximum: 30_000, maximumTotal: 30_000 },
        audio: { minimum: 2_000, maximum: 30_000, maximumTotal: 30_000 },
      });
      const request = wire(KIE_MAGI_R2V, {
        refUrls: { image: [IMAGE], video: [VIDEO], audio: [AUDIO] },
        options: { duration: 10, aspect_ratio: "16:9", generate_audio: false, seed: 7 },
      });
      expect(request).toEqual({
        model: "magi-2/reference-to-video",
        input: {
          prompt: PROMPT,
          reference_image_urls: [IMAGE],
          reference_video_urls: [VIDEO],
          reference_audio_urls: [AUDIO],
          duration: 10,
          aspect_ratio: "16:9",
          resolution: "1080p",
          generate_audio: false,
          seed: 7,
        },
      });
      expect(Magi2ReferenceToVideoRequestSchema.safeParse(request).success).toBe(true);
      expect(MediaGenerationRequestSchema.safeParse(request).success).toBe(true);

      const defaults = wire(KIE_MAGI_R2V, { refUrls: { image: [IMAGE] } });
      expect(defaults).toMatchObject({
        model: "magi-2/reference-to-video",
        input: { duration: 12, aspect_ratio: "9:16", resolution: "1080p", generate_audio: true },
      });
      expect(wire(KIE_MAGI_R2V, { refUrls: { image: many(IMAGE, 10), video: many(VIDEO, 5), audio: many(AUDIO, 5) } }))
        .toMatchObject({ model: "magi-2/reference-to-video" });
      expect(refusal(KIE_MAGI_R2V, { refUrls: {} })).toMatch(/needs one of: image, video, audio/u);
      expect(refusal(KIE_MAGI_R2V, { refUrls: { image: many(IMAGE, 11) } })).toMatch(/at most 10 image refs/u);
      expect(refusal(KIE_MAGI_R2V, { refUrls: { video: many(VIDEO, 6) } })).toMatch(/at most 5 video refs/u);
      expect(refusal(KIE_MAGI_R2V, { refUrls: { audio: many(AUDIO, 6) } })).toMatch(/at most 5 audio refs/u);
      for (const duration of [3, 31]) {
        expect(refusal(KIE_MAGI_R2V, { refUrls: { image: [IMAGE] }, options: { duration } }), String(duration)).toMatch(/^Duration: /u);
      }
      expect(refusal(KIE_MAGI_R2V, { prompt: "x".repeat(15_001), refUrls: { image: [IMAGE] } })).toMatch(/^Prompt: /u);
      expect(applyPromptDialect(
        model.entry.dialect,
        "Animate @image1 matching @video1 and @audio1",
        { image: [IMG_ID], video: [VID_ID], audio: [AUD_ID] },
      )).toBe("Animate reference image 1 matching the source video and reference audio 1");

      const estimate = await quote(
        KIE_MAGI_R2V,
        { refUrls: { image: [IMAGE], video: [VIDEO], audio: [AUDIO] }, options: { duration: 10, generate_audio: false } },
        { inputDurationSeconds: 25 },
      );
      expect(estimate.usd).toBeCloseTo(0.88, 9);
      expect(estimate.warnings).toEqual([]);
    });

    it("wires kie:ai-music-api/speech in Advanced script mode (customMode true) at flat 0.06 USD and extracts track audio URLs", async () => {
      const model = resolveModel(KIE_SUNO_SPEECH);
      expect(model.promptField).toBe("script");
      expect(model.promptRequired).toBe(true);
      expect(option(KIE_SUNO_SPEECH, "customMode")).toBeUndefined();
      expect(option(KIE_SUNO_SPEECH, "prompt")).toBeUndefined();
      expect(SunoSpeechModelSchema.options).toEqual(["V6_MINI", "V6", "V6_WILD", "V6_1", "V6_1_WILD"]);
      expect(option(KIE_SUNO_SPEECH, "variety")).toMatchObject({ valueType: "integer", minimum: 0, maximum: 4 });
      expect(option(KIE_SUNO_SPEECH, "vocalGender")).toMatchObject({ enumValues: ["f", "m", "F", "M"] });
      expect(option(KIE_SUNO_SPEECH, "backgroundMusic")).toMatchObject({ valueType: "boolean" });

      const minimal = wire(KIE_SUNO_SPEECH, { prompt: "Good evening, harbor watch." });
      expect(minimal).toEqual({
        model: "ai-music-api/speech",
        input: {
          customMode: true,
          script: "Good evening, harbor watch.",
        },
      });
      expect(SunoSpeechRequestSchema.safeParse(minimal).success).toBe(true);
      expect(MediaGenerationRequestSchema.safeParse(minimal).success).toBe(true);

      const styled = wire(KIE_SUNO_SPEECH, {
        prompt: "Line one.\nLine two.",
        options: {
          model: "V6_1",
          tone: "calm documentary narrator",
          variety: 2,
          vocalGender: "f",
          backgroundMusic: false,
        },
      });
      expect(styled).toEqual({
        model: "ai-music-api/speech",
        input: {
          customMode: true,
          model: "V6_1",
          script: "Line one.\nLine two.",
          tone: "calm documentary narrator",
          variety: 2,
          vocalGender: "f",
          backgroundMusic: false,
        },
      });
      expect(SunoSpeechRequestSchema.safeParse(styled).success).toBe(true);
      expect(MediaGenerationRequestSchema.safeParse(styled).success).toBe(true);

      expect(refusal(KIE_SUNO_SPEECH, { prompt: "   " })).toMatch(/requires a prompt/u);
      expect(refusal(KIE_SUNO_SPEECH, { prompt: "x".repeat(5_001) })).toMatch(/^Script: /u);
      expect(refusal(KIE_SUNO_SPEECH, { options: { tone: "x".repeat(1_001) } })).toMatch(/^Tone: /u);
      for (const variety of [-1, 5]) {
        expect(refusal(KIE_SUNO_SPEECH, { options: { variety } }), String(variety)).toMatch(/^Variety: /u);
      }
      expect(refusal(KIE_SUNO_SPEECH, { options: { vocalGender: "female" } })).toMatch(/^VocalGender: /u);
      expect(refusal(KIE_SUNO_SPEECH, { options: { customMode: false } })).toMatch(/not an option/u);
      expect(refusal(KIE_SUNO_SPEECH, { options: { prompt: "scene description" } })).toMatch(/not an option/u);

      for (const call of [
        { prompt: "Short." },
        { prompt: "x".repeat(4_000), options: { model: "V6_1_WILD", backgroundMusic: true } },
      ]) {
        const estimate = await quote(KIE_SUNO_SPEECH, call, { durationSeconds: 120 });
        expect(estimate.usd).toBeCloseTo(0.06, 9);
        expect(estimate.warnings).toEqual([]);
      }
      expect(usageModelMeta("kie", "ai-music-api/speech").rate).toMatchObject({
        kind: "perUnit",
        unit: "generations",
        minUsd: 0.06,
        maxUsd: 0.06,
      });

      const envelope = SunoSpeechTaskResultJsonSchema.parse({
        code: 200,
        msg: "success",
        task_id: "suno-speech-1",
        data: [
          { id: "t1", audio_url: "https://example.test/speech-1.mp3", image_url: "https://example.test/cover-1.jpg", duration: 14.4 },
          { id: "t2", audio_url: "https://example.test/speech-2.mp3", image_url: "https://example.test/cover-2.jpg", duration: 19.16 },
        ],
      });
      expect(providerResultUrls([], envelope)).toEqual([
        "https://example.test/speech-1.mp3",
        "https://example.test/speech-2.mp3",
      ]);
    });

    it("wires, documents in plain words and prices kie:bytedance/seed-audio-1-5-text-to-audio as dialogue with mutually exclusive voices or scene image", async () => {
      const model = resolveModel(KIE_SEED_AUDIO);
      expect(model.entry.operations).toEqual(["dialogue"]);
      expect(model.entry.operations).not.toContain("speech");
      expect(model.entry.description).toBe(SEED_AUDIO_15_DESCRIPTION);
      expect(modelListing(model).description).toContain("quotes");
      expect(model.entry.rules?.refDurationMs).toEqual({
        audio: { minimum: 2_000, maximum: 30_000, maximumTotal: 180_000 },
      });

      const textOnly = wire(KIE_SEED_AUDIO, { prompt: DIALOGUE_PROMPT, mode: "t2a" });
      expect(textOnly).toEqual({
        model: "bytedance/seed-audio-1-5-text-to-audio",
        input: { prompt: DIALOGUE_PROMPT, output_format: "mp3" },
      });
      expect(BytedanceSeedAudio15TextToAudioRequestSchema.safeParse(textOnly).success).toBe(true);
      expect(MediaGenerationRequestSchema.safeParse(textOnly).success).toBe(true);

      const withVoices = wire(KIE_SEED_AUDIO, {
        prompt: DIALOGUE_PROMPT,
        mode: "reference-voices",
        refUrls: { audio: many(AUDIO, 6) },
        options: { output_format: "wav" },
      });
      expect(withVoices).toMatchObject({
        model: "bytedance/seed-audio-1-5-text-to-audio",
        input: { reference_audio_urls: many(AUDIO, 6), output_format: "wav" },
      });
      expect(BytedanceSeedAudio15TextToAudioRequestSchema.safeParse(withVoices).success).toBe(true);

      const withImage = wire(KIE_SEED_AUDIO, {
        prompt: 'A traveler says: 「Welcome aboard.」',
        mode: "scene-image",
        refUrls: { image: [IMAGE] },
      });
      expect(withImage).toMatchObject({
        model: "bytedance/seed-audio-1-5-text-to-audio",
        input: { reference_image_url: IMAGE, output_format: "mp3" },
      });
      expect(BytedanceSeedAudio15TextToAudioRequestSchema.safeParse(withImage).success).toBe(true);

      expect(refusal(KIE_SEED_AUDIO, { prompt: "Soft rain and distant thunder", mode: "t2a" }))
        .toContain("exact words to be spoken in quotes");
      expect(refusal(KIE_SEED_AUDIO, { prompt: DIALOGUE_PROMPT, refUrls: { audio: [AUDIO], image: [IMAGE] } }))
        .toContain("cannot combine reference_audio_urls with reference_image_url");
      expect(refusal(KIE_SEED_AUDIO, { prompt: DIALOGUE_PROMPT, mode: "reference-voices", refUrls: { audio: many(AUDIO, 7) } }))
        .toMatch(/at most 6 audio refs/u);
      expect(refusal(KIE_SEED_AUDIO, { prompt: DIALOGUE_PROMPT, mode: "scene-image", refUrls: { image: [IMAGE, IMAGE_2] } }))
        .toMatch(/at most 1 image ref/u);
      expect(refusal(KIE_SEED_AUDIO, { prompt: DIALOGUE_PROMPT, mode: "reference-voices", refUrls: { image: [IMAGE] } }))
        .toMatch(/does not accept image refs/u);
      expect(refusal(KIE_SEED_AUDIO, { prompt: DIALOGUE_PROMPT, mode: "scene-image", refUrls: { audio: [AUDIO] } }))
        .toMatch(/does not accept audio refs/u);

      const priced = await quote(KIE_SEED_AUDIO, { prompt: DIALOGUE_PROMPT, mode: "t2a" }, { durationSeconds: 10 });
      expect(priced.usd).toBeCloseTo(0.0225, 9);
      expect(priced.warnings).toEqual([]);
      const unhinted = await quote(KIE_SEED_AUDIO, { prompt: DIALOGUE_PROMPT, mode: "t2a" });
      expect(unhinted.usd).toBe(0);
      expect(unhinted.warnings.length).toBeGreaterThan(0);
      expect(usageModelMeta("kie", "bytedance/seed-audio-1-5-text-to-audio").rate).toMatchObject({
        kind: "perUnit",
        unit: "seconds",
        minUsd: 0.00225,
        maxUsd: 0.00225,
      });
    });

    it("enforces num_outputs 1 and 0.50 USD prompt-only cost safety on fal Mureka V9.6 song and instrumental", async () => {
      const songSchema = FAL_SCHEMAS["mureka/v9.6/generate/song"]!;
      const instSchema = FAL_SCHEMAS["mureka/v9.6/generate/instrumental"]!;
      expect(option(FAL_MUREKA_SONG, "model")).toBeUndefined();
      expect(option(FAL_MUREKA_INSTRUMENTAL, "model")).toBeUndefined();
      expect(option(FAL_MUREKA_SONG, "num_outputs")).toMatchObject({ defaultValue: 1, minimum: 1, maximum: 1 });
      expect(option(FAL_MUREKA_INSTRUMENTAL, "num_outputs")).toMatchObject({ defaultValue: 1, minimum: 1, maximum: 1 });

      const songPromptOnly = wire(FAL_MUREKA_SONG);
      expect(songPromptOnly).toEqual({
        prompt: PROMPT,
        num_outputs: 1,
        output_format: "mp3",
        enable_safety_checker: true,
      });
      expect(songSchema.safeParse(songPromptOnly).success).toBe(true);
      const promptOnlyEstimate = await quote(FAL_MUREKA_SONG);
      expect(promptOnlyEstimate.usd).toBeCloseTo(0.5, 9);
      expect(promptOnlyEstimate.warnings).toEqual([]);

      const songWithLyrics = wire(FAL_MUREKA_SONG, { options: { lyrics: "[Verse]\nLanterns over calm water", duration: 180 } });
      expect(songWithLyrics).toMatchObject({
        prompt: PROMPT,
        lyrics: "[Verse]\nLanterns over calm water",
        num_outputs: 1,
        duration: 180,
      });
      expect(songSchema.safeParse(songWithLyrics).success).toBe(true);
      const lyricsEstimate = await quote(FAL_MUREKA_SONG, { options: { lyrics: "[Verse]\nLanterns over calm water" } });
      expect(lyricsEstimate.usd).toBeCloseTo(0.15, 9);
      expect(lyricsEstimate.warnings).toEqual([]);

      const instDefault = wire(FAL_MUREKA_INSTRUMENTAL);
      expect(instDefault).toEqual({
        prompt: PROMPT,
        num_outputs: 1,
        output_format: "mp3",
        enable_safety_checker: true,
      });
      expect(instSchema.safeParse(instDefault).success).toBe(true);
      const instEstimate = await quote(FAL_MUREKA_INSTRUMENTAL);
      expect(instEstimate.usd).toBeCloseTo(0.15, 9);
      expect(instEstimate.warnings).toEqual([]);

      for (const id of [FAL_MUREKA_SONG, FAL_MUREKA_INSTRUMENTAL]) {
        for (const count of [2, 3]) {
          expect(refusal(id, { options: { num_outputs: count } }), `${id} x${count}`).toContain("keeps one output per generation");
        }
      }
      expect(refusal(FAL_MUREKA_SONG, { options: { lyrics: "Hello", styles: ["pop"] } }))
        .toContain("Styles cannot be used when lyrics is provided");
      expect(refusal(FAL_MUREKA_SONG, { prompt: "x".repeat(1_025), options: { lyrics: "Hello" } }))
        .toContain("1,024 characters");
      expect(refusal(FAL_MUREKA_INSTRUMENTAL, { prompt: "", options: { instrumental_id: "inst-1", duration: 180 } }))
        .toContain("Duration cannot be combined with instrumental_id");
    });

    it("wires and prices wavespeed:ace-music/ace-music-v1 for vocal and instrumental songs at 0.15 USD", async () => {
      const instrumental = wire(WAVESPEED_ACE_MUSIC);
      expect(instrumental).toEqual({ prompt: PROMPT });
      expect(WaveSpeedAceMusicAceMusicV1RequestSchema.safeParse(instrumental).success).toBe(true);

      const vocal = wire(WAVESPEED_ACE_MUSIC, {
        options: { lyrics: "[Verse]\nLanterns glow on the tide", duration: 120, output_format: "flac" },
      });
      expect(vocal).toEqual({
        prompt: PROMPT,
        lyrics: "[Verse]\nLanterns glow on the tide",
        duration: 120,
        output_format: "flac",
      });
      expect(WaveSpeedAceMusicAceMusicV1RequestSchema.safeParse(vocal).success).toBe(true);

      expect(option(WAVESPEED_ACE_MUSIC, "duration")).toMatchObject({ valueType: "integer", minimum: 30, maximum: 360 });
      expect(option(WAVESPEED_ACE_MUSIC, "output_format")).toMatchObject({ enumValues: ["mp3", "wav", "flac"] });
      for (const duration of [29, 361]) {
        expect(refusal(WAVESPEED_ACE_MUSIC, { options: { duration } }), String(duration)).toMatch(/^Duration: /u);
      }
      expect(refusal(WAVESPEED_ACE_MUSIC, { prompt: "" })).toMatch(/requires a prompt/u);
      expect(refusal(WAVESPEED_ACE_MUSIC, { prompt: "x".repeat(2_001) })).toMatch(/^Prompt: /u);
      expect(refusal(WAVESPEED_ACE_MUSIC, { options: { lyrics: "x".repeat(5_001) } })).toMatch(/^Lyrics: /u);

      const estimate = await quote(WAVESPEED_ACE_MUSIC);
      expect(estimate.usd).toBeCloseTo(0.15, 9);
      expect(estimate.warnings).toEqual([]);
    });
  });
});
