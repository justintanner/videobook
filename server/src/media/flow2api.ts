import { z, type RefinementCtx, type ZodObject, type ZodRawShape, type ZodType } from "zod";
import type { ModeSpec, ModelEntry, WireSpec } from "./types.js";

type AnyObject = ZodObject<ZodRawShape>;
type Value = Record<string, unknown>;

interface Flow2ApiModel {
  video: boolean;
  entry: Omit<ModelEntry, "id">;
  input: AnyObject;
  wrap: (value: Value) => Value;
  request: ZodType;
}

const PROMPT = z.string().min(1).describe("What to generate; name connected inputs by their slot, such as @image1");

const IMAGE_ASPECT_RATIOS = [
  "1:1",
  "9:16",
  "16:9",
  "3:4",
  "4:3",
  "2:3",
  "3:2",
  "4:5",
  "5:4",
  "21:9",
  "1:4",
  "4:1",
  "1:8",
  "8:1",
] as const;

const IMAGE_SIZES = ["1K", "2K", "4K", "8K"] as const;
const THINKING_LEVELS = ["LOW", "MEDIUM", "HIGH"] as const;
const VIDEO_ASPECT_RATIOS = ["9:16", "16:9"] as const;
const VEO_DURATIONS = [4, 6, 8] as const;
const VEO_QUALITY_RESOLUTIONS = ["720p", "1080p", "4k"] as const;

const FLOW2API_PART_SCHEMA = z.union([
  z.object({ text: z.string().min(1) }),
  z.object({ inlineData: z.object({ mimeType: z.string().min(1), data: z.string().min(1) }) }),
]);

const FLOW2API_REQUEST_SCHEMA = z.object({
  contents: z.array(z.object({
    role: z.literal("user"),
    parts: z.array(FLOW2API_PART_SCHEMA).min(1),
  })).min(1),
  generationConfig: z.object({
    responseModalities: z.array(z.literal("IMAGE")).optional(),
    aspectRatio: z.string().min(1).optional(),
    imageSize: z.string().min(1).optional(),
    imageConfig: z.object({
      aspectRatio: z.string().min(1).optional(),
      imageSize: z.string().min(1).optional(),
    }).optional(),
    thinkingConfig: z.object({
      thinkingLevel: z.enum(THINKING_LEVELS),
    }).optional(),
    videoConfig: z.object({
      durationSeconds: z.number().int().min(3).max(15),
    }).optional(),
  }),
});

function list(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function addIssue(ctx: RefinementCtx, path: string, message: string): void {
  ctx.addIssue({ code: "custom", message, path: path ? [path] : [] });
}

function imageInput(options: { allowThinking?: boolean } = {}): AnyObject {
  const shape: Record<string, ZodType> = {
    prompt: PROMPT,
    images: z.array(z.string().min(1)).max(14).optional().describe("Reference or edit images, up to 14"),
    aspect_ratio: z.enum(IMAGE_ASPECT_RATIOS).default("9:16").describe("Output aspect ratio"),
    image_size: z.enum(IMAGE_SIZES).default("2K").describe("Output image size (1K/2K: Free+; 4K: Ult or Ultra; 8K: Ultra)"),
  };
  if (options.allowThinking) {
    shape.thinking_level = z.enum(THINKING_LEVELS).optional().describe("Model thinking effort");
  }
  return z.object(shape) as unknown as AnyObject;
}

function imageRequest(value: Value): Value {
  const parts: Array<Record<string, unknown>> = [
    ...list(value.images).map((ref) => ({ inlineData: { mimeType: "image/png", data: ref } })),
    { text: String(value.prompt) },
  ];
  return {
    contents: [{ role: "user", parts }],
    generationConfig: {
      responseModalities: ["IMAGE"],
      imageConfig: {
        aspectRatio: value.aspect_ratio,
        imageSize: value.image_size,
      },
      ...(typeof value.thinking_level === "string" ? { thinkingConfig: { thinkingLevel: value.thinking_level } } : {}),
    },
  };
}

const OMNI_INPUT = z.object({
  prompt: PROMPT,
  images: z.array(z.string().min(1)).max(3).optional().describe("Reference images, up to 3"),
  videos: z.array(z.string().min(1)).max(1).optional()
    .describe("Source video to edit, one clip; the output keeps its length"),
  aspect_ratio: z.enum(VIDEO_ASPECT_RATIOS).default("9:16").describe("Output aspect ratio"),
  duration: z.number().int().min(3).max(15).default(8).describe("Output length in whole seconds, 3-15 (11-15s requires Plus+)"),
}) as unknown as AnyObject;

function omniRequest(value: Value): Value {
  const videos = list(value.videos);
  const parts: Array<Record<string, unknown>> = [
    ...videos.map((ref) => ({ inlineData: { mimeType: "video/mp4", data: ref } })),
    ...list(value.images).map((ref) => ({ inlineData: { mimeType: "image/png", data: ref } })),
    { text: String(value.prompt) },
  ];
  // An edit keeps its source clip's length, so it never sends a duration.
  const sendsDuration = typeof value.duration === "number" && videos.length === 0;
  return {
    contents: [{ role: "user", parts }],
    generationConfig: {
      aspectRatio: value.aspect_ratio,
      ...(sendsDuration ? { videoConfig: { durationSeconds: value.duration } } : {}),
    },
  };
}

function checkVeoFrames(value: Value, ctx: RefinementCtx, allowReferences: boolean): void {
  const hasFirst = text(value.first_frame) !== null;
  const hasLast = text(value.last_frame) !== null;
  const hasImages = allowReferences && list(value.images).length > 0;
  if (hasLast && !hasFirst) addIssue(ctx, "last_frame", "last_frame requires first_frame");
  if ((hasFirst || hasLast) && hasImages) {
    addIssue(ctx, "images", "Reference images cannot be combined with first_frame/last_frame");
  }
}

function veoInput(options: { allowReferences: boolean; allowResolution?: boolean }): AnyObject {
  const shape: Record<string, ZodType> = {
    prompt: PROMPT,
    first_frame: z.string().min(1).optional().describe("First frame image"),
    last_frame: z.string().min(1).optional().describe("Last frame image; requires first_frame"),
    ...(options.allowReferences
      ? { images: z.array(z.string().min(1)).max(3).optional().describe("Reference images, up to 3") }
      : {}),
    aspect_ratio: z.enum(VIDEO_ASPECT_RATIOS).default("9:16").describe("Output aspect ratio"),
    duration: z.union([z.literal(VEO_DURATIONS[0]), z.literal(VEO_DURATIONS[1]), z.literal(VEO_DURATIONS[2])])
      .default(8)
      .describe("Output length in seconds (4, 6, or 8)"),
    ...(options.allowResolution
      ? { resolution: z.enum(VEO_QUALITY_RESOLUTIONS).default("720p").describe("Output resolution (720p, 1080p, or 4k)") }
      : {}),
  };
  return z.object(shape).superRefine((value, ctx) => checkVeoFrames(value, ctx, options.allowReferences)) as unknown as AnyObject;
}

function veoRequest(value: Value): Value {
  const firstFrame = text(value.first_frame);
  const lastFrame = text(value.last_frame);
  const frameRefs = firstFrame ? (lastFrame ? [firstFrame, lastFrame] : [firstFrame]) : [];
  const refs = frameRefs.length > 0 ? frameRefs : list(value.images);
  const parts: Array<Record<string, unknown>> = [
    ...refs.map((ref) => ({ inlineData: { mimeType: "image/png", data: ref } })),
    { text: String(value.prompt) },
  ];
  const resolution = text(value.resolution);
  return {
    contents: [{ role: "user", parts }],
    generationConfig: {
      aspectRatio: value.aspect_ratio,
      ...(resolution && resolution !== "720p" ? { imageSize: resolution } : {}),
      ...(typeof value.duration === "number" ? { videoConfig: { durationSeconds: value.duration } } : {}),
    },
  };
}

// Flow2API's Omni edit (justintanner/flow2api feat/omni-video-edit) restyles one
// source clip, optionally guided by reference images; the output keeps the
// clip's length, so duration is not sent.
const OMNI_MODES: readonly ModeSpec[] = [
  { id: "t2v", label: "Text to video", roles: [] },
  { id: "r2v", label: "References", roles: ["image"], requireAny: ["image"] },
  { id: "v2v", label: "Edit video", roles: ["video", "image"], requireAny: ["video"], omit: ["duration"] },
];

const VEO_MODES: readonly ModeSpec[] = [
  { id: "t2v", label: "Text to video", roles: [] },
  { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"], requireAny: ["first_frame"] },
  { id: "r2v", label: "References", roles: ["image"], requireAny: ["image"], omit: ["duration"] },
];

const VEO_QUALITY_MODES: readonly ModeSpec[] = [
  { id: "t2v", label: "Text to video", roles: [] },
  { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"], requireAny: ["first_frame"] },
];

const FLOW2API_MODELS: Readonly<Record<string, Flow2ApiModel>> = {
  "nano-banana-3": {
    video: false,
    entry: {
      media: "image",
      operations: ["text_to_image", "edit_image"],
      title: "Nano Banana 3 (Flow2API)",
      family: "Nano Banana 3",
      guide: "nano_banana",
      dialect: "natural",
      defaults: { aspect_ratio: "9:16", image_size: "2K" },
      pinnedDefaults: ["aspect_ratio", "image_size"],
    },
    input: imageInput(),
    wrap: imageRequest,
    request: FLOW2API_REQUEST_SCHEMA,
  },
  "gemini-3.1-flash-image": {
    video: false,
    entry: {
      media: "image",
      operations: ["text_to_image", "edit_image"],
      title: "Nano Banana 2.1 (Flow2API)",
      family: "Nano Banana 2.1",
      guide: "nano_banana",
      dialect: "natural",
      defaults: { aspect_ratio: "9:16", image_size: "2K" },
      pinnedDefaults: ["aspect_ratio", "image_size"],
    },
    input: imageInput({ allowThinking: true }),
    wrap: imageRequest,
    request: FLOW2API_REQUEST_SCHEMA,
  },
  "gemini-3.1-flash-lite-image": {
    video: false,
    entry: {
      media: "image",
      operations: ["text_to_image", "edit_image"],
      title: "Nano Banana 2 Lite (Flow2API)",
      family: "Nano Banana 2 Lite",
      guide: "nano_banana",
      dialect: "natural",
      defaults: { aspect_ratio: "9:16", image_size: "2K" },
      pinnedDefaults: ["aspect_ratio", "image_size"],
    },
    input: imageInput(),
    wrap: imageRequest,
    request: FLOW2API_REQUEST_SCHEMA,
  },
  "gemini-3.0-pro-image": {
    video: false,
    entry: {
      media: "image",
      operations: ["text_to_image", "edit_image"],
      title: "Nano Banana Pro (Flow2API)",
      family: "Nano Banana Pro",
      guide: "nano_banana",
      dialect: "natural",
      defaults: { aspect_ratio: "9:16", image_size: "2K" },
      pinnedDefaults: ["aspect_ratio", "image_size"],
    },
    input: imageInput(),
    wrap: imageRequest,
    request: FLOW2API_REQUEST_SCHEMA,
  },
  "omni-1.2-flash": {
    video: true,
    entry: {
      media: "video",
      operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video"],
      title: "Gemini Omni 1.2 Flash (Flow2API)",
      family: "Gemini Omni 1.2 Flash",
      dialect: "natural",
      modes: OMNI_MODES,
      defaults: { aspect_ratio: "9:16", duration: 8 },
      pinnedDefaults: ["aspect_ratio", "duration"],
    },
    input: OMNI_INPUT,
    wrap: omniRequest,
    request: FLOW2API_REQUEST_SCHEMA,
  },
  "veo-3.1-fast": {
    video: true,
    entry: {
      media: "video",
      operations: ["text_to_video", "image_to_video", "reference_to_video"],
      title: "Veo 3.1 Fast (Flow2API)",
      family: "Veo 3.1 Fast",
      dialect: "natural",
      modes: VEO_MODES,
      defaults: { aspect_ratio: "9:16", duration: 8 },
      pinnedDefaults: ["aspect_ratio", "duration"],
    },
    input: veoInput({ allowReferences: true }),
    wrap: veoRequest,
    request: FLOW2API_REQUEST_SCHEMA,
  },
  "veo-3.1-quality": {
    video: true,
    entry: {
      media: "video",
      operations: ["text_to_video", "image_to_video"],
      title: "Veo 3.1 Quality (Flow2API)",
      family: "Veo 3.1 Quality",
      dialect: "natural",
      modes: VEO_QUALITY_MODES,
      defaults: { aspect_ratio: "9:16", duration: 8, resolution: "720p" },
      pinnedDefaults: ["aspect_ratio", "duration", "resolution"],
    },
    input: veoInput({ allowReferences: false, allowResolution: true }),
    wrap: veoRequest,
    request: FLOW2API_REQUEST_SCHEMA,
  },
  "veo-3.1-lite": {
    video: true,
    entry: {
      media: "video",
      operations: ["text_to_video", "image_to_video", "reference_to_video"],
      title: "Veo 3.1 Lite (Flow2API)",
      family: "Veo 3.1 Lite",
      dialect: "natural",
      modes: VEO_MODES,
      defaults: { aspect_ratio: "9:16", duration: 8 },
      pinnedDefaults: ["aspect_ratio", "duration"],
    },
    input: veoInput({ allowReferences: true }),
    wrap: veoRequest,
    request: FLOW2API_REQUEST_SCHEMA,
  },
};

export function isFlow2ApiVideoModel(apiId: string): boolean {
  return Boolean(Object.hasOwn(FLOW2API_MODELS, apiId) && FLOW2API_MODELS[apiId]!.video);
}

export function flow2apiDotPath(apiId: string): string {
  return `v1beta.models.${apiId}.generateContent`;
}

export function flow2apiTargetModel(apiId: string, request: Record<string, unknown>, mode?: string): string {
  if (mode !== "r2v" || (apiId !== "veo-3.1-fast" && apiId !== "veo-3.1-lite")) return apiId;
  const genConfig = request.generationConfig as { aspectRatio?: unknown } | undefined;
  const orientation = genConfig?.aspectRatio === "9:16" ? "portrait" : "landscape";
  return `${apiId}-r2v-8s-${orientation}`;
}

export function flow2apiWire(apiId: string): WireSpec | null {
  const model = Object.hasOwn(FLOW2API_MODELS, apiId) ? FLOW2API_MODELS[apiId] : undefined;
  if (!model) return null;
  return {
    input: model.input,
    fixed: {},
    wrap: model.wrap,
    request: model.request,
  };
}

export const FLOW2API_MODEL_ENTRIES: readonly ModelEntry[] = Object.entries(FLOW2API_MODELS)
  .map(([apiId, model]) => ({ id: `flow2api:${apiId}`, ...model.entry }));
