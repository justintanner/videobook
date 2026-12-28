import { describe, expect, it } from "vitest";
import { frontier, type CostHints } from "@apicity/cost";
import { FAL_ENDPOINT_REQUEST_SCHEMAS } from "@apicity/fal/zod";
import { MediaGenerationRequestSchema, MuseVideo20RequestSchema } from "@apicity/kie/zod";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { FRONTIER_CATALOG_GAPS } from "./frontier-gaps.js";
import { modelFrontierRankings } from "./frontier.js";
import { listModels, modelListing } from "./listing.js";
import { modelFamily } from "./model-family.js";
import { previewGeneration } from "./preview.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";

const IMAGE = "https://example.test/portrait.png";
const VIDEO = "https://example.test/clip.mp4";
const VIDEO_2 = "https://example.test/clip-2.mp4";
const AUDIO = "https://example.test/voice.mp3";
const IMG_ID = "0198c2a0-0000-7000-8000-000000000101";
const VID_ID = "0198c2a0-0000-7000-8000-000000000102";
const VID_ID_2 = "0198c2a0-0000-7000-8000-000000000103";
const AUD_ID = "0198c2a0-0000-7000-8000-000000000104";
const HEYGEN_AVATAR_4 = "fal:fal-ai/heygen/avatar4/image-to-video";
const KIE_MUSE_2 = "kie:muse/video-2-0";

function wire(id: string, input: WireRequestInput): Record<string, unknown> {
  const built = buildWireRequest(resolveModel(id), input);
  if (!built.ok) throw new Error(`${id}: ${built.error}`);
  return built.request;
}

function refusal(id: string, input: WireRequestInput): string {
  const built = buildWireRequest(resolveModel(id), input);
  return built.ok ? "" : built.error;
}

async function priced(id: string, input: WireRequestInput, hints: CostHints = {}) {
  const result = await estimateGeneration(resolveModel(id), input, hints);
  if (!result.ok) throw new Error(`${id}: ${result.error}`);
  return result.estimate;
}

function repeat(url: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${url}?i=${index + 1}`);
}

describe("apicity 0.33.12 lip-sync catalog", () => {
  it("lists every lip_sync model, LongCat Avatar 1.6, Wan 2.2 speech-to-video and HeyGen Avatar 4 included", () => {
    expect(listModels({ media: "video", operation: "lip_sync", includeHidden: true }).map((model) => model.id)).toEqual([
      "kie:ltx/2-5-fast-audio-to-video",
      "kie:volcengine/video-to-video-lip-sync",
      "kie:omnihuman-1-5",
      "kie:omnihuman-2-0",
      "kie:kling/ai-avatar-standard",
      "kie:kling/ai-avatar-pro",
      "kie:infinitalk/from-audio",
      "kie:longcat/avatar-1-6",
      "kie:wan/2-2-a14b-speech-to-video-turbo",
      HEYGEN_AVATAR_4,
      "fal:fal-ai/heygen/v3/lipsync/precision",
      "fal:fal-ai/heygen/v3/lipsync/speed",
      "fal:lightricks/ltx-2.5/audio-to-video/fast",
      "fal:lightricks/ltx-2.5/audio-to-video/pro",
      "fal:minimax/h3-max/lip-sync/image-to-video",
      "wavespeed:alibaba/happywan/talking-avatar",
      "wavespeed:alibaba/happywan-prime/talking-avatar",
    ]);
    expect(MODEL_ENTRIES.some((entry) => entry.id === "fal:creatify/boreal")).toBe(false);
    expect(() => resolveModel("fal:creatify/boreal")).toThrow(/Unknown model/);
  });

  it("offers HeyGen Avatar 4 for lip sync: its audio_url replaces the voice and the prompt", () => {
    const row = modelListing(resolveModel(HEYGEN_AVATAR_4));
    expect(row).toMatchObject({
      operations: ["image_to_video", "lip_sync"],
      prompt: { field: "prompt", required: false },
      refs: [{ role: "image", min: 1, max: 1 }, { role: "audio", min: 0, max: 1 }],
      hidden: false,
    });
    const synced = wire(HEYGEN_AVATAR_4, { refUrls: { image: [IMAGE], audio: [AUDIO] } });
    expect(synced).toEqual({
      image_url: IMAGE,
      voice: "Ivy",
      audio_url: AUDIO,
      talking_style: "stable",
      resolution: "1080p",
      aspect_ratio: "9:16",
      caption: false,
      enable_safety_checker: true,
    });
    expect(FAL_ENDPOINT_REQUEST_SCHEMAS["fal-ai/heygen/avatar4/image-to-video"].safeParse(synced).success).toBe(true);
    const spoken = wire(HEYGEN_AVATAR_4, { prompt: "Welcome back", refUrls: { image: [IMAGE] } });
    expect(spoken).toMatchObject({ image_url: IMAGE, prompt: "Welcome back", voice: "Ivy" });
    expect(spoken).not.toHaveProperty("audio_url");
    const refused = buildWireRequest(resolveModel(HEYGEN_AVATAR_4), { refUrls: { audio: [AUDIO] } });
    expect(refused).toEqual({ ok: false, error: `${HEYGEN_AVATAR_4} requires at least 1 image ref` });
  });

  it("adopts Kie Muse Video 2.0 on the T2V (#2), I2V (#4) and R2V (#2) boards across t2v, i2v, r2v, v2v and extend", async () => {
    expect(frontier("t2v").filter((row) => row.provider === "kie" && row.modelId === "muse/video-2-0"))
      .toEqual([expect.objectContaining({ model: "Muse Video 2 (720p)", rank: 2 })]);
    expect(frontier("i2v").filter((row) => row.provider === "kie" && row.modelId === "muse/video-2-0"))
      .toEqual([expect.objectContaining({ model: "Muse Video 2 (720p)", rank: 4 })]);
    expect(frontier("r2v").filter((row) => row.provider === "kie" && row.modelId === "muse/video-2-0"))
      .toEqual([expect.objectContaining({ model: "Muse Video 2 (720p)", rank: 2 })]);
    expect(MODEL_ENTRIES.some((entry) => entry.id === KIE_MUSE_2)).toBe(true);
    expect(FRONTIER_CATALOG_GAPS).not.toHaveProperty(KIE_MUSE_2);

    const model = resolveModel(KIE_MUSE_2);
    const listing = modelListing(model);
    expect(modelFamily(model)).toEqual({ family: { id: "video:muse-video-2", title: "Muse Video 2" } });
    expect(modelFrontierRankings(KIE_MUSE_2)).toEqual([
      expect.objectContaining({ type: "t2v", rank: 2 }),
      expect.objectContaining({ type: "i2v", rank: 4 }),
      expect.objectContaining({ type: "r2v", rank: 2 }),
    ]);
    expect(listing).toMatchObject({
      id: KIE_MUSE_2,
      title: "Muse Video 2",
      provider: "kie",
      media: "video",
      operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video", "extend_video"],
      prompt: { field: "prompt", required: true },
      refs: [
        { role: "first_frame", min: 0, max: 1 },
        { role: "image", min: 0, max: 20 },
        { role: "video", min: 0, max: 5 },
        { role: "audio", min: 0, max: 5 },
      ],
      hidden: false,
    });
    expect(listing.modes.map((mode) => mode.id)).toEqual(["t2v", "i2v", "r2v", "v2v", "extend"]);
    expect(listing.options.map((option) => option.name)).toEqual(["ratio", "resolution", "duration", "nsfw_checker"]);
    expect(listing.options.find((option) => option.name === "ratio")).toMatchObject({
      defaultValue: "16:9",
      enumValues: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto"],
    });
    expect(listing.options.find((option) => option.name === "resolution")).toMatchObject({
      defaultValue: "720p",
      enumValues: ["720p"],
    });

    const validCases: ReadonlyArray<{ call: WireRequestInput; expected: Record<string, unknown>; absent?: string[] }> = [
      {
        call: { prompt: "A red lantern drifts across a harbor", mode: "t2v" },
        expected: { prompt: "A red lantern drifts across a harbor", ratio: "16:9", resolution: "720p", duration: 12 },
        absent: ["reference_images", "reference_videos", "reference_audios", "previous_video", "images", "aspect_ratio", "watermark"],
      },
      {
        call: { prompt: "A red lantern drifts across a harbor", mode: "t2v", options: { ratio: "auto", duration: 10, nsfw_checker: false } },
        expected: { ratio: "auto", resolution: "720p", duration: 10, nsfw_checker: false },
      },
      {
        call: { prompt: "Slowly pan right", refUrls: { first_frame: [IMAGE] }, mode: "i2v" },
        expected: { prompt: "Use @Image1 as the first frame. Slowly pan right", reference_images: [IMAGE], ratio: "16:9", resolution: "720p", duration: 12 },
        absent: ["first_frame_url"],
      },
      {
        call: { prompt: "Use @Image1 as the first frame and pan right", refUrls: { first_frame: [IMAGE] }, mode: "i2v" },
        expected: { prompt: "Use @Image1 as the first frame and pan right", reference_images: [IMAGE] },
        absent: ["first_frame_url"],
      },
      {
        call: {
          prompt: "@Image1 walks with @Video1 to @Audio1",
          refUrls: { image: repeat(IMAGE, 20), video: repeat(VIDEO, 5), audio: repeat(AUDIO, 5) },
          mode: "r2v",
          options: { duration: 4 },
        },
        expected: {
          prompt: "@Image1 walks with @Video1 to @Audio1",
          reference_images: repeat(IMAGE, 20),
          reference_videos: repeat(VIDEO, 5),
          reference_audios: repeat(AUDIO, 5),
          duration: 4,
        },
      },
      {
        call: {
          prompt: "Restyle @Video1 into watercolor",
          refUrls: { video: [VIDEO] },
          mode: "v2v",
          options: { duration: 30 },
        },
        expected: { prompt: "Restyle @Video1 into watercolor", reference_videos: [VIDEO], duration: 30 },
        absent: ["previous_video"],
      },
      {
        call: {
          prompt: "Continue the previous video as rain starts",
          refUrls: { video: [VIDEO] },
          mode: "extend",
          options: { duration: -1 },
        },
        expected: { prompt: "Continue the previous video as rain starts", previous_video: VIDEO, duration: -1 },
        absent: ["reference_videos"],
      },
      {
        call: {
          prompt: "Continue the previous video with @Image1 matching @Video1 and @Audio1",
          refUrls: { video: [VIDEO, VIDEO_2], image: [IMAGE], audio: [AUDIO] },
          mode: "extend",
        },
        expected: {
          previous_video: VIDEO,
          reference_videos: [VIDEO_2],
          reference_images: [IMAGE],
          reference_audios: [AUDIO],
        },
      },
    ];

    for (const { call, expected, absent } of validCases) {
      const request = wire(KIE_MUSE_2, call) as { model: string; input: Record<string, unknown> };
      expect(request.model).toBe("muse/video-2-0");
      expect(request.input).toMatchObject(expected);
      for (const key of absent ?? []) expect(request.input).not.toHaveProperty(key);
      expect(MuseVideo20RequestSchema.safeParse(request).success).toBe(true);
      expect(MediaGenerationRequestSchema.safeParse(request).success).toBe(true);
    }

    expect(refusal(KIE_MUSE_2, { mode: "t2v" })).toBe(`${KIE_MUSE_2} requires a prompt`);
    expect(refusal(KIE_MUSE_2, { prompt: "   ", mode: "t2v" })).toBe(`${KIE_MUSE_2} requires a prompt`);
    expect(refusal(KIE_MUSE_2, { prompt: "a fox", mode: "i2v" })).toContain("needs one of: first_frame");
    expect(refusal(KIE_MUSE_2, { prompt: "a fox", mode: "r2v" })).toContain("needs one of: image, video, audio");
    expect(refusal(KIE_MUSE_2, { prompt: "a fox", refUrls: { image: [IMAGE] }, mode: "v2v" })).toContain("needs one of: video");
    expect(refusal(KIE_MUSE_2, { prompt: "a fox", refUrls: { image: [IMAGE] }, mode: "extend" })).toContain("needs one of: video");
    expect(refusal(KIE_MUSE_2, { prompt: "a fox", refUrls: { first_frame: [IMAGE], image: [IMAGE] } }))
      .toContain("can't be combined with a first frame");
    expect(refusal(KIE_MUSE_2, { prompt: "a fox", refUrls: { image: repeat(IMAGE, 21) }, mode: "r2v" })).toContain("at most 20 image refs");
    expect(refusal(KIE_MUSE_2, { prompt: "a fox", refUrls: { video: repeat(VIDEO, 6) }, mode: "r2v" })).toContain("at most 5 video refs");
    expect(refusal(KIE_MUSE_2, { prompt: "a fox", refUrls: { audio: repeat(AUDIO, 6) }, mode: "r2v" })).toContain("at most 5 audio refs");
    for (const forbidden of ["images", "aspect_ratio", "watermark"]) {
      expect(refusal(KIE_MUSE_2, { prompt: "a fox", options: { [forbidden]: "x" } }), forbidden)
        .toContain(`options.${forbidden}: not an option of ${KIE_MUSE_2}`);
    }
    expect(refusal(KIE_MUSE_2, { prompt: "a fox", options: { resolution: "1080p" } })).toMatch(/^Resolution:/u);
    expect(refusal(KIE_MUSE_2, { prompt: "a fox", options: { duration: 3 } })).toMatch(/^Duration:/u);
    expect(refusal(KIE_MUSE_2, { prompt: "a fox", options: { duration: 31 } })).toMatch(/^Duration:/u);
    expect(refusal(KIE_MUSE_2, { prompt: "a fox", options: { duration: -2 } })).toMatch(/^Duration:/u);
    expect(refusal(KIE_MUSE_2, { prompt: "@Image1 waves", mode: "t2v" })).toContain("reference_images has 0 items");
    expect(refusal(KIE_MUSE_2, { prompt: "@Image2 waves", refUrls: { image: [IMAGE] }, mode: "r2v" })).toContain("reference_images has 1 item");
    expect(refusal(KIE_MUSE_2, { prompt: "@Audio2 plays", refUrls: { audio: [AUDIO] }, mode: "r2v" })).toContain("reference_audios has 1 item");
    expect(refusal(KIE_MUSE_2, { prompt: "Continue @Video1", refUrls: { video: [VIDEO] }, mode: "extend" }))
      .toContain('call previous_video "the previous video", not @Video1');

    expect(applyPromptDialect(model.entry.dialect, "Use @firstframe as the first frame", { first_frame: [IMG_ID] }, [], "i2v"))
      .toBe("Use @Image1 as the first frame");
    expect(applyPromptDialect(model.entry.dialect, "@image1 dances with @video1 to @audio1", { image: [IMG_ID], video: [VID_ID], audio: [AUD_ID] }, [], "r2v"))
      .toBe("@Image1 dances with @Video1 to @Audio1");
    expect(applyPromptDialect(model.entry.dialect, "Continue @video1 with @image1 like @video2 to @audio1", { video: [VID_ID, VID_ID_2], image: [IMG_ID], audio: [AUD_ID] }, [], "extend"))
      .toBe("Continue the previous video with @Image1 like @Video1 to @Audio1");

    const extendPreview = previewGeneration({
      model: KIE_MUSE_2,
      mode: "extend",
      prompt: "Continue @video1 as the harbor lights come on",
      refs: { video: [VID_ID] },
    });
    expect(extendPreview.ok).toBe(true);
    if (extendPreview.ok) {
      expect(extendPreview.preview.payload).toMatchObject({
        model: "muse/video-2-0",
        input: {
          prompt: "Continue the previous video as the harbor lights come on",
          previous_video: `http://url.resolved.later.for/${VID_ID}`,
        },
      });
      expect(MuseVideo20RequestSchema.safeParse(extendPreview.preview.payload).success).toBe(true);
    }

    expect(await priced(KIE_MUSE_2, { prompt: "a fox" })).toMatchObject({ usd: expect.closeTo(12 * 0.03, 9), warnings: [] });
    expect(await priced(KIE_MUSE_2, { prompt: "a fox", options: { duration: 10 } })).toMatchObject({ usd: expect.closeTo(0.3, 9), warnings: [] });
    expect(await priced(KIE_MUSE_2, { prompt: "a fox", options: { duration: 30 } })).toMatchObject({ usd: expect.closeTo(0.9, 9), warnings: [] });
    expect(await priced(KIE_MUSE_2, { prompt: "a fox", options: { duration: -1 } }, { durationSeconds: 8 }))
      .toMatchObject({ usd: expect.closeTo(0.24, 9), warnings: [] });
    const unhintedAuto = await priced(KIE_MUSE_2, { prompt: "a fox", options: { duration: -1 } });
    expect(unhintedAuto.usd).toBe(0);
    expect(unhintedAuto.warnings.join(" ")).toContain("costHints.durationSeconds");
  });
});
