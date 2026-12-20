import { describe, expect, it } from "vitest";
import { frontier } from "@apicity/cost";
import { FAL_ENDPOINT_REQUEST_SCHEMAS } from "@apicity/fal/zod";
import { MODEL_ENTRIES } from "./catalog.js";
import { resolveModel } from "./descriptor.js";
import { FRONTIER_CATALOG_GAPS } from "./frontier-gaps.js";
import { listModels, modelListing } from "./listing.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";

const IMAGE = "https://example.test/portrait.png";
const AUDIO = "https://example.test/voice.mp3";
const HEYGEN_AVATAR_4 = "fal:fal-ai/heygen/avatar4/image-to-video";

function wire(id: string, input: WireRequestInput): Record<string, unknown> {
  const built = buildWireRequest(resolveModel(id), input);
  if (!built.ok) throw new Error(`${id}: ${built.error}`);
  return built.request;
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
      "fal:creatify/boreal",
      "fal:fal-ai/heygen/v3/lipsync/precision",
      "fal:fal-ai/heygen/v3/lipsync/speed",
      "fal:lightricks/ltx-2.5/audio-to-video/fast",
      "fal:lightricks/ltx-2.5/audio-to-video/pro",
      "fal:minimax/h3-max/lip-sync/image-to-video",
      "wavespeed:alibaba/happywan/talking-avatar",
      "wavespeed:alibaba/happywan-prime/talking-avatar",
    ]);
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

  it("records Kie's Muse Video 2.0 board endpoint as a catalog gap until it is adopted", () => {
    expect(frontier("i2v").filter((row) => row.provider === "kie" && row.modelId === "muse/video-2-0"))
      .toEqual([expect.objectContaining({ model: "Muse Video 2 (720p)" })]);
    expect(MODEL_ENTRIES.some((entry) => entry.id === "kie:muse/video-2-0")).toBe(false);
    expect(FRONTIER_CATALOG_GAPS["kie:muse/video-2-0"]).toContain("fal:meta/muse-video-2/image-to-video");
    expect(MODEL_ENTRIES.some((entry) => entry.id === "fal:meta/muse-video-2/image-to-video")).toBe(true);
  });
});
