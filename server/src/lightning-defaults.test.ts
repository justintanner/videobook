import { describe, expect, it } from "vitest";
import { resolveModel } from "./media/descriptor.js";
import { buildWireRequest } from "./media/request.js";
import {
  finishingIdentityKey,
  freshPostLanguage,
  freshPostTags,
  LIGHTNING_SCENE_MODEL,
  LIGHTNING_SCENE_OPTIONS,
  LIGHTNING_VIDEO_MODEL,
  LIGHTNING_VIDEO_OPTIONS,
  LIGHTNING_WATERMARK_PROFILE,
  preservedPrompt,
  submittedGenerationPrompt,
  suggestedColdOpen,
  watermarkProfileFor,
  watermarkWindowsFor,
  X_WATERMARK_PROFILE,
} from "./lightning-defaults.js";

describe("lightning defaults", () => {
  function defaults(model: string): Record<string, unknown> {
    return Object.fromEntries(resolveModel(model).options.map((option) => [option.name, option.defaultValue]));
  }

  it("defaults the Kie Gemini Omni 1.2 Flash catalog model to the lightning video profile and keeps Google Vertex and Seedance defaults", () => {
    expect(LIGHTNING_VIDEO_MODEL).toBe("kie:google/gemini-omni-flash-1-2");
    expect(defaults(LIGHTNING_VIDEO_MODEL)).toMatchObject(LIGHTNING_VIDEO_OPTIONS);
    expect(defaults(LIGHTNING_VIDEO_MODEL)).toMatchObject({
      aspect_ratio: "9:16",
      resolution: "1080p",
      duration: 12,
    });
    expect(defaults("google:gemini-omni-1.2-flash")).toMatchObject({
      aspect_ratio: "9:16",
      resolution: "4k",
      duration: 15,
    });
    expect(defaults("kie:bytedance/seedance-2-5")).toMatchObject({
      resolution: "1080p",
      aspect_ratio: "9:16",
      duration: 12,
      output_format: "mp4",
      generate_audio: true,
    });
  });

  it("pins Kie Gemini Omni 1.2 Flash resolution to 1080p across t2v, i2v, r2v, and v2v modes", () => {
    const model = resolveModel(LIGHTNING_VIDEO_MODEL);
    expect(model.entry.pinnedDefaults).toEqual(["resolution"]);
    const t2v = buildWireRequest(model, { prompt: "a fox runs", mode: "t2v" });
    const i2v = buildWireRequest(model, {
      prompt: "animate the frame",
      mode: "i2v",
      refUrls: { first_frame: ["https://example.test/start.png"] },
    });
    const r2v = buildWireRequest(model, {
      prompt: "keep the subject",
      mode: "r2v",
      refUrls: { image: ["https://example.test/ref.png"] },
    });
    const v2v = buildWireRequest(model, {
      prompt: "make it snow",
      mode: "v2v",
      refUrls: { video: ["https://example.test/source.mp4"] },
    });
    expect(t2v.ok && t2v.request).toMatchObject({
      model: "google/gemini-omni-flash-1-2",
      input: { aspect_ratio: "9:16", duration: 12, resolution: "1080p" },
    });
    expect(i2v.ok && i2v.request).toMatchObject({
      model: "google/gemini-omni-flash-1-2",
      input: { aspect_ratio: "9:16", duration: 10, resolution: "1080p" },
    });
    expect(r2v.ok && r2v.request).toMatchObject({
      model: "google/gemini-omni-flash-1-2",
      input: { aspect_ratio: "9:16", duration: 12, resolution: "1080p" },
    });
    expect(v2v.ok && v2v.request).toMatchObject({
      model: "google/gemini-omni-flash-1-2",
      input: { aspect_ratio: "auto", resolution: "1080p" },
    });
    expect(v2v.ok ? (v2v.request.input as Record<string, unknown>) : {}).not.toHaveProperty("duration");
  });

  it("defaults the Kie Nano Banana 3 catalog model to the lightning scene profile and keeps Google Vertex and 2.1 defaults", () => {
    expect(LIGHTNING_SCENE_MODEL).toBe("kie:nano-banana-3");
    expect(defaults(LIGHTNING_SCENE_MODEL)).toMatchObject(LIGHTNING_SCENE_OPTIONS);
    expect(defaults(LIGHTNING_SCENE_MODEL)).toEqual({
      aspect_ratio: "9:16",
      resolution: "2K",
      background: "auto",
      output_format: "auto",
    });
    expect(defaults("google:gemini-nano-banana-3")).toEqual({
      aspect_ratio: "9:16",
      image_size: "8K",
      output_format: "png",
      thinking_level: "HIGH",
    });
    expect(defaults("google:gemini-nano-banana-2.1")).toEqual({
      aspect_ratio: "9:16",
      image_size: "2K",
      output_format: "png",
      thinking_level: undefined,
    });
    expect(defaults("kie:nano-banana-2-1")).toEqual({
      aspect_ratio: "9:16",
      resolution: "2K",
      output_format: "jpg",
    });
  });

  it("uses the submitted prompt and ignores a disagreeing resolved prompt", () => {
    expect(submittedGenerationPrompt({
      dispatchedPrompt: "short submitted",
      cellPrompt: "slot text",
      resolvedPrompt: "old cinematic paragraph that must not win",
    })).toBe("short submitted");
    expect(submittedGenerationPrompt({
      dispatchedPrompt: "",
      cellPrompt: "slot text",
      resolvedPrompt: "old cinematic paragraph",
    })).toBe("slot text");
    expect(submittedGenerationPrompt({
      dispatchedPrompt: "  ",
      cellPrompt: "",
      resolvedPrompt: "old cinematic paragraph",
    })).toBe("");
  });

  it("preserves authored prompts and clamps generated ones", () => {
    const long = "one two three four five";
    expect(preservedPrompt(long, 3, true)).toBe(long);
    expect(preservedPrompt(long, 3, false)).toBe("one two three");
  });

  it("suggests a 2.3 second cold open and clamps it to the clip", () => {
    expect(suggestedColdOpen(13)).toEqual({ startSeconds: 0, endSeconds: 2.3 });
    expect(suggestedColdOpen(1)).toEqual({ startSeconds: 0, endSeconds: 1 });
  });

  it("places the handle on the opening and the QR on the ending of the real duration", () => {
    expect(watermarkWindowsFor(LIGHTNING_WATERMARK_PROFILE, 13)).toEqual({
      handleStartSeconds: 0,
      handleEndSeconds: 3,
      qrStartSeconds: 10.7,
      qrEndSeconds: 13,
    });
    expect(watermarkWindowsFor(LIGHTNING_WATERMARK_PROFILE, 2)).toEqual({
      handleStartSeconds: 0,
      handleEndSeconds: 2,
      qrStartSeconds: 0,
      qrEndSeconds: 2,
    });
    expect(watermarkWindowsFor(X_WATERMARK_PROFILE, 13)).toEqual({
      handleStartSeconds: 0,
      handleEndSeconds: 13,
      qrStartSeconds: 0,
      qrEndSeconds: 13,
    });
  });

  it("lets a saved profile override lightning and keeps X isolated", () => {
    expect(watermarkProfileFor("tiktok", { handleOpacity: 0.9 }).handle).toBe("jtbkk");
    expect(watermarkProfileFor("tiktok", { handleOpacity: 0.9 }).handleOpacity).toBe(0.9);
    expect(watermarkProfileFor("x", { handle: "jtbkk" }).platform).toBe("x");
    expect(watermarkProfileFor("x", null).handle).toBe("justinwtanner");
    expect(watermarkProfileFor("x", null).handleOpacity).toBe(0.5);
  });

  it("changes finishing identity when the source, range, or profile changes", () => {
    const profile = LIGHTNING_WATERMARK_PROFILE;
    const base = finishingIdentityKey({
      sourceObjectHash: "abc",
      startSeconds: 0,
      endSeconds: 2.3,
      profile,
    });
    expect(finishingIdentityKey({
      sourceObjectHash: "abc",
      startSeconds: 0,
      endSeconds: 2.3,
      profile,
    })).toBe(base);
    expect(finishingIdentityKey({
      sourceObjectHash: "def",
      startSeconds: 0,
      endSeconds: 2.3,
      profile,
    })).not.toBe(base);
    expect(finishingIdentityKey({
      sourceObjectHash: "abc",
      startSeconds: 1,
      endSeconds: 2.3,
      profile,
    })).not.toBe(base);
    expect(finishingIdentityKey({
      sourceObjectHash: "abc",
      startSeconds: 0,
      endSeconds: 2.3,
      profile: { ...profile, handleOpacity: 0.9 },
    })).not.toBe(base);
    expect(base).not.toContain("qrStartSeconds");
    expect(finishingIdentityKey({
      sourceObjectHash: "abc",
      startSeconds: 0,
      endSeconds: 2.3,
      profile,
      qrStartSeconds: null,
      qrEndSeconds: null,
    })).toBe(base);
    expect(finishingIdentityKey({
      sourceObjectHash: "abc",
      startSeconds: 0,
      endSeconds: 2.3,
      profile: { ...profile, qrStartSeconds: null, qrEndSeconds: null },
    })).toBe(base);
    const qrWindow = finishingIdentityKey({
      sourceObjectHash: "abc",
      startSeconds: 0,
      endSeconds: 2.3,
      profile,
      qrStartSeconds: 1.2,
      qrEndSeconds: 3.5,
    });
    expect(qrWindow).not.toBe(base);
    expect(finishingIdentityKey({
      sourceObjectHash: "abc",
      startSeconds: 0,
      endSeconds: 2.3,
      profile: { ...profile, qrStartSeconds: 1.2, qrEndSeconds: 3.5 },
    })).toBe(qrWindow);
    expect(finishingIdentityKey({
      sourceObjectHash: "abc",
      startSeconds: 0,
      endSeconds: 2.3,
      profile,
      qrStartSeconds: 1.2,
      qrEndSeconds: 4,
    })).not.toBe(qrWindow);
  });

  it("adds the watermark template hash to the finishing identity only when a template exists", () => {
    const input = { sourceObjectHash: "abc", startSeconds: 0, endSeconds: 2.3, profile: LIGHTNING_WATERMARK_PROFILE };
    const base = finishingIdentityKey(input);
    expect(finishingIdentityKey({ ...input, watermarkTemplate: null })).toBe(base);
    expect(base).not.toContain("watermarkTemplate");
    const templated = finishingIdentityKey({ ...input, watermarkTemplate: "f00d" });
    expect(templated).not.toBe(base);
    expect(JSON.parse(templated)).toMatchObject({ watermarkTemplate: "f00d" });
    expect(finishingIdentityKey({ ...input, watermarkTemplate: "beef" })).not.toBe(templated);
  });

  it("uses Thai and the lightning tags only for a fresh TikTok post", () => {
    expect(freshPostLanguage("tiktok", undefined)).toBe("th");
    expect(freshPostLanguage("tiktok", "en")).toBe("en");
    expect(freshPostLanguage("x", undefined)).toBe("en");
    expect(freshPostTags("tiktok", undefined)).toEqual(["fyp", "bkk"]);
    expect(freshPostTags("tiktok", ["city"])).toEqual(["city"]);
    expect(freshPostTags("x", undefined)).toBeUndefined();
  });
});
