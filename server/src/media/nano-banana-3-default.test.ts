import { describe, expect, it } from "vitest";
import { CHAT_DEFAULT_MODELS } from "../chat-generation-routing.js";
import { DEFAULT_IMAGE_EDIT_MODEL_ID, IMAGE_EDIT_MODELS, findImageEditModel } from "../image-edit-models.js";
import { imageEditAdapter } from "../jobs/_image-edit-adapter.js";
import { LIGHTNING_SCENE_MODEL } from "../lightning-defaults.js";
import { DEFAULT_IMAGE_MODEL } from "../notebook-action-catalog.js";
import { estimateGeneration } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import type { WireRequestInput } from "./request.js";

const prompt = "A paper lantern on a quiet street";
const image = "https://example.test/lantern.png";

async function quote(id: string, call: Omit<WireRequestInput, "prompt"> = {}) {
  const result = await estimateGeneration(resolveModel(id), { prompt, ...call });
  if (!result.ok) throw new Error(result.error);
  return { usd: result.estimate.usd, warnings: result.estimate.warnings, request: result.request };
}

describe("Nano Banana 3 as the default image model", () => {
  it("resolves the scene, notebook, chat and image editor defaults to Nano Banana 3 on Kie", () => {
    expect(LIGHTNING_SCENE_MODEL).toBe("kie:nano-banana-3");
    expect(DEFAULT_IMAGE_MODEL).toBe("kie:nano-banana-3");
    expect(CHAT_DEFAULT_MODELS.generate_image).toBe("kie:nano-banana-3");
    expect(DEFAULT_IMAGE_EDIT_MODEL_ID).toBe("nano-banana-3");
    expect(findImageEditModel(DEFAULT_IMAGE_EDIT_MODEL_ID)?.catalogModel).toBe("kie:nano-banana-3");
    expect(IMAGE_EDIT_MODELS[0]?.catalogModel).toBe("kie:nano-banana-3");
    expect(findImageEditModel("google:gemini-nano-banana-3")?.catalogModel).toBe("google:gemini-nano-banana-3");
    expect(findImageEditModel("nano-banana-2-1")?.catalogModel).toBe("kie:nano-banana-2-1");
  });

  it("quotes default Kie Nano Banana 3 at $0.03 and preserves Vertex NB3 and Kie 2.1 behavior", async () => {
    for (const refUrls of [{}, { image: [image] }]) {
      const inputs = refUrls.image ? { image_input: refUrls.image } : {};
      const kie21 = await quote("kie:nano-banana-2-1", { refUrls });
      const kie3 = await quote(LIGHTNING_SCENE_MODEL, { refUrls });
      const vertex3 = await quote("google:gemini-nano-banana-3", { refUrls });
      expect(kie21).toEqual({
        usd: 0.03,
        warnings: [],
        request: { model: "nano-banana-2-1", input: { prompt, ...inputs, aspect_ratio: "9:16", resolution: "2K", output_format: "jpg" } },
      });
      expect(kie3).toEqual({
        usd: 0.03,
        warnings: [],
        request: { model: "nano-banana-3", input: { prompt, ...inputs, aspect_ratio: "9:16", resolution: "2K", background: "auto", output_format: "auto" } },
      });
      expect(vertex3).toMatchObject({
        usd: 0,
        warnings: [expect.stringContaining("gemini-nano-banana-3")],
        request: {
          contents: [{
            role: "user",
            parts: [
              ...(refUrls.image ? [{ inlineData: { mimeType: "image/png", data: image } }] : []),
              { text: prompt },
            ],
          }],
          generationConfig: {
            responseModalities: ["IMAGE"],
            imageConfig: {
              aspectRatio: "9:16",
              imageSize: "8K",
              imageOutputOptions: { mimeType: "image/png" },
            },
            thinkingConfig: { thinkingLevel: "HIGH" },
          },
        },
      });
    }
  });

  it("pins the default to 9:16 at 2K and still honours a size the user picks", async () => {
    expect(resolveModel(LIGHTNING_SCENE_MODEL).entry.pinnedDefaults).toEqual(["aspect_ratio", "resolution"]);
    const picked = await quote(LIGHTNING_SCENE_MODEL, { options: { resolution: "8K", aspect_ratio: "16:9" } });
    expect(picked.usd).toBeCloseTo(0.09, 9);
    expect(picked.request).toMatchObject({ input: { resolution: "8K", aspect_ratio: "16:9" } });
  });

  it("sends the image editor's default edit to Kie Nano Banana 3 and a stored Nano Banana 2.1 edit, both asking for PNG", () => {
    const input = { prompt, imageUrls: [image], width: 1080, height: 1920 };
    const stored = imageEditAdapter("nano-banana-2-1");
    const fresh = imageEditAdapter(DEFAULT_IMAGE_EDIT_MODEL_ID);
    if (!stored || !fresh) throw new Error("Missing Nano Banana edit adapters");
    expect(stored.buildRegionRequest(input)).toEqual({
      model: "nano-banana-2-1",
      input: { prompt, image_input: [image], aspect_ratio: "9:16", resolution: "2K", output_format: "png" },
    });
    expect(fresh.buildRegionRequest(input)).toEqual({
      model: "nano-banana-3",
      input: { prompt, image_input: [image], aspect_ratio: "9:16", resolution: "2K", background: "auto", output_format: "png" },
    });
  });
});
