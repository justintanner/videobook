import { resolveModel } from "./media/descriptor.js";
import { modelFamily, type ModelFamily } from "./media/model-family.js";
import type { ResolvedModel } from "./media/types.js";
import { DEFAULT_IMAGE_EDIT_MODEL_ID } from "./image-edit-default.js";
export { DEFAULT_IMAGE_EDIT_MODEL_ID } from "./image-edit-default.js";

export type ImageEditCapability = "semantic" | "regionReplace" | "wholeImage" | "exactMask";

const IMAGE_EDIT_ENV_KEYS = {
  kie: "KIE_API_KEY",
  fal: "FAL_API_KEY",
  machgen: "MACHGEN_API_KEY",
  wavespeed: "WAVESPEED_API_KEY",
  nunchux: "NUNCHUX_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_API_KEY",
  flow2api: "FLOW2API_API_KEY",
} as const;

export type ImageEditProvider = keyof typeof IMAGE_EDIT_ENV_KEYS;

const BARE_ID_PROVIDERS: ReadonlySet<ImageEditProvider> = new Set(["kie", "fal"]);

export interface ImageEditModelInfo {
  /** Provider model/endpoint identifier; the subject-edit adapter id. */
  readonly id: string;
  /** Media catalog model id this edit runs on. */
  readonly catalogModel: string;
  readonly label: string;
  readonly family: ModelFamily;
  readonly variant?: string;
  readonly provider: ImageEditProvider;
  readonly envKey: (typeof IMAGE_EDIT_ENV_KEYS)[ImageEditProvider];
  /** Max image inputs from the catalog model's image slot; null = unbounded. */
  readonly maxInputImages: number | null;
  readonly capabilities: Readonly<Record<ImageEditCapability, boolean>>;
}

const STANDARD_IMAGE_EDIT_CAPABILITIES = {
  semantic: true,
  regionReplace: true,
  wholeImage: true,
  exactMask: false,
} as const;

const EDIT_MODELS: ReadonlyArray<{ catalogModel: string; label: string }> = [
  { catalogModel: `kie:${DEFAULT_IMAGE_EDIT_MODEL_ID}`, label: "Nano Banana 3 Edit" },
  { catalogModel: "fal:google/nano-banana-3/edit", label: "Nano Banana 3 Edit" },
  { catalogModel: "wavespeed:google/nano-banana-3/edit", label: "Nano Banana 3 Edit" },
  { catalogModel: "nunchux:gemini-nano-banana-3", label: "Nano Banana 3 Edit" },
  { catalogModel: "google:gemini-nano-banana-3", label: "Nano Banana 3 Edit" },
  { catalogModel: "flow2api:nano-banana-3", label: "Nano Banana 3 Edit" },
  { catalogModel: "kie:nano-banana-2-1", label: "Nano Banana 2.1 Edit" },
  { catalogModel: "fal:google/nano-banana-2.1/edit", label: "Nano Banana 2.1 Edit" },
  { catalogModel: "wavespeed:google/nano-banana-2.1/edit", label: "Nano Banana 2.1 Edit" },
  { catalogModel: "machgen:Nano-Banana-2.1", label: "Nano Banana 2.1 Edit" },
  { catalogModel: "nunchux:gemini-nano-banana-2.1", label: "Nano Banana 2.1 Edit" },
  { catalogModel: "google:gemini-nano-banana-2.1", label: "Nano Banana 2.1 Edit" },
  { catalogModel: "flow2api:gemini-3.1-flash-image", label: "Nano Banana 2.1 Edit" },
  { catalogModel: "kie:flux-3/klein-edit-image", label: "FLUX 3 Klein Edit" },
  { catalogModel: "kie:seedream/5-pro-image-to-image", label: "Seedream 5 Pro" },
  { catalogModel: "kie:gpt-image-2-6/sunburst-image-to-image", label: "GPT Image 2.6 Sunburst" },
  { catalogModel: "fal:openai/gpt-image-2.6/sunburst/edit", label: "GPT Image 2.6 Sunburst" },
  { catalogModel: "wavespeed:openai/gpt-image-2.6-sunburst/edit", label: "GPT Image 2.6 Sunburst" },
  { catalogModel: "machgen:GPT-Image-2.6-Sunburst", label: "GPT Image 2.6 Sunburst" },
  { catalogModel: "nunchux:gpt-image-2.6-sunburst", label: "GPT Image 2.6 Sunburst" },
  { catalogModel: "openai:gpt-image-2.6-sunburst", label: "GPT Image 2.6 Sunburst" },
  { catalogModel: "kie:gpt-image-2-6/flare-image-to-image", label: "GPT Image 2.6 Flare" },
  { catalogModel: "fal:openai/gpt-image-2.6/flare/edit", label: "GPT Image 2.6 Flare" },
  { catalogModel: "wavespeed:openai/gpt-image-2.6-flare/edit", label: "GPT Image 2.6 Flare" },
  { catalogModel: "machgen:GPT-Image-2.6-Flare", label: "GPT Image 2.6 Flare" },
  { catalogModel: "nunchux:gpt-image-2.6-flare", label: "GPT Image 2.6 Flare" },
  { catalogModel: "openai:gpt-image-2.6-flare", label: "GPT Image 2.6 Flare" },
  { catalogModel: "kie:gpt-image-2-5-flare-image-to-image", label: "GPT Image 2.5 Flare" },
  { catalogModel: "wavespeed:openai/gpt-image-2.5-flare/edit", label: "GPT Image 2.5 Flare" },
  { catalogModel: "machgen:GPT-Image-2.5-Flare", label: "GPT Image 2.5 Flare" },
  { catalogModel: "nunchux:gpt-image-2.5-flare", label: "GPT Image 2.5 Flare" },
  { catalogModel: "openai:gpt-image-2.5-flare", label: "GPT Image 2.5 Flare" },
  { catalogModel: "kie:gpt-image-2-5-sunburst-image-to-image", label: "GPT Image 2.5 Sunburst" },
  { catalogModel: "wavespeed:openai/gpt-image-2.5-sunburst/edit", label: "GPT Image 2.5 Sunburst" },
  { catalogModel: "machgen:GPT-Image-2.5-Sunburst", label: "GPT Image 2.5 Sunburst" },
  { catalogModel: "nunchux:gpt-image-2.5-sunburst", label: "GPT Image 2.5 Sunburst" },
  { catalogModel: "openai:gpt-image-2.5-sunburst", label: "GPT Image 2.5 Sunburst" },
  { catalogModel: "kie:gpt-image-2-image-to-image", label: "GPT Image 2" },
  { catalogModel: "fal:openai/gpt-image-2/edit", label: "GPT Image 2" },
  { catalogModel: "wavespeed:openai/gpt-image-2/edit", label: "GPT Image 2" },
  { catalogModel: "machgen:GPT-Image-2", label: "GPT Image 2" },
  { catalogModel: "nunchux:gpt-image-2", label: "GPT Image 2" },
  { catalogModel: "openai:gpt-image-2", label: "GPT Image 2" },
  { catalogModel: "kie:nano-banana-pro", label: "Nano Banana Pro" },
  { catalogModel: "fal:fal-ai/nano-banana-pro/edit", label: "Nano Banana Pro" },
  { catalogModel: "flow2api:gemini-3.0-pro-image", label: "Nano Banana Pro" },
  { catalogModel: "fal:fal-ai/nano-banana-2/edit", label: "Nano Banana 2" },
  { catalogModel: "machgen:Nano-Banana-2", label: "Nano Banana 2" },
  { catalogModel: "fal:alibaba/qwen-image-3/edit", label: "Qwen 3.0 Edit" },
  { catalogModel: "fal:fal-ai/wan/v2.7/edit", label: "Wan 2.7 Edit" },
  { catalogModel: "fal:bria/fibo-2/edit", label: "Fibo 2 Edit" },
];

function imageSlotMax(model: ResolvedModel): number | null {
  return model.slots.find((slot) => slot.role === "image")?.max ?? null;
}

function isImageEditProvider(provider: string): provider is ImageEditProvider {
  return Object.hasOwn(IMAGE_EDIT_ENV_KEYS, provider);
}

function editModelInfo(entry: { catalogModel: string; label: string }): ImageEditModelInfo {
  const model = resolveModel(entry.catalogModel);
  const provider = model.provider;
  if (!isImageEditProvider(provider)) throw new Error(`No image edit adapter for ${model.id}`);
  return {
    id: BARE_ID_PROVIDERS.has(provider) ? model.apiId : model.id,
    catalogModel: model.id,
    label: entry.label,
    ...modelFamily(model),
    provider,
    envKey: IMAGE_EDIT_ENV_KEYS[provider],
    maxInputImages: imageSlotMax(model),
    capabilities: STANDARD_IMAGE_EDIT_CAPABILITIES,
  };
}

export const IMAGE_EDIT_MODELS: readonly ImageEditModelInfo[] = EDIT_MODELS.map(editModelInfo);

export const IMAGE_EDIT_MODEL_IDS = IMAGE_EDIT_MODELS.map((model) => model.id) as [string, ...string[]];

export function findImageEditModel(id: string): ImageEditModelInfo | undefined {
  return IMAGE_EDIT_MODELS.find((model) => model.id === id || model.catalogModel === id);
}
