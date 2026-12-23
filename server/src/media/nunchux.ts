import {
  NunchuxAlibabaVideoSynthesisRequestSchema,
  NunchuxBytedanceGenerationTasksRequestSchema,
  NunchuxBytedanceV2GenerationTasksRequestSchema,
  NunchuxGoogleInteractionsRequestSchema,
  NunchuxGoogleV2InteractionsRequestSchema,
  NunchuxKling4FlashImageToVideoRequestSchema,
  NunchuxKling4FlashOmniVideoRequestSchema,
  NunchuxKling4FlashTextToVideoRequestSchema,
  NunchuxKling4ImageToVideoRequestSchema,
  NunchuxKling4OmniVideoRequestSchema,
  NunchuxKling4TextToVideoRequestSchema,
  NunchuxKlingImage4RequestSchema,
  NunchuxMinimaxVideoGenerationRequestSchema,
  NunchuxOpenAiImagesEditsRequestSchema,
  NunchuxOpenAiImagesGenerationsRequestSchema,
  NunchuxSeedream55RequestSchema,
  NunchuxVideosGenerationsRequestSchema,
} from "@apicity/nunchux";
import { z, type RefinementCtx, type ZodObject, type ZodRawShape, type ZodType } from "zod";
import type { InputRules, ModeSpec, ModelEntry, RefRole, WireSpec } from "./types.js";

type AnyObject = ZodObject<ZodRawShape>;
type Value = Record<string, unknown>;

export type NunchuxFamily = "alibaba" | "bytedance" | "bytedance_v2" | "bytedance_image" | "google" | "kling" | "kling_flash" | "kling_image" | "minimax" | "openai" | "videos";

type KlingOperation = "textToVideo" | "imageToVideo" | "omniVideo";

const SUBMIT_DOT_PATHS: Readonly<Record<Exclude<NunchuxFamily, "kling" | "kling_flash" | "kling_image">, string>> = {
  alibaba: "v1.alibaba.services.aigc.videoGeneration.videoSynthesis",
  bytedance: "v1.bytedance.contents.generations.tasks",
  bytedance_v2: "v2.bytedance.contents.generations.tasks",
  bytedance_image: "v2.bytedance.images.generations",
  google: "v1.google.v1beta.interactions",
  minimax: "v1.minimax.v2.videoGeneration",
  openai: "v2.openai.images.generations",
  videos: "v1.videos.generations",
};

const OPENAI_EDIT_DOT_PATH = "v2.openai.images.edits";

const SYNC_FAMILIES: ReadonlySet<NunchuxFamily> = new Set(["bytedance_image", "google", "openai", "videos"]);

interface NunchuxModel {
  family: NunchuxFamily;
  dotPath?: string;
  entry: Omit<ModelEntry, "id">;
  input: AnyObject;
  wrap: (value: Value) => Value;
  request: ZodType;
}

const PROMPT = z.string().min(1).describe("What to generate; name connected inputs by their slot, such as @image1");

function url(description: string): ZodType {
  return z.string().min(1).optional().describe(description);
}

function urls(max: number, description: string): ZodType {
  return z.array(z.string().min(1)).max(max).optional().describe(description);
}

function list(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function addIssue(ctx: RefinementCtx, path: string, message: string): void {
  ctx.addIssue({ code: "custom", message, path: path ? [path] : [] });
}

function referenceCount(value: Value): number {
  return list(value.image_urls).length + list(value.video_urls).length + list(value.audio_urls).length;
}

function checkFrames(value: Value, ctx: RefinementCtx): void {
  const first = text(value.first_frame_url);
  const last = text(value.last_frame_url);
  if (last && !first) addIssue(ctx, "last_frame_url", "A last frame needs a first frame");
  if ((first || last) && referenceCount(value) > 0) addIssue(ctx, "first_frame_url", "Frames can't be combined with reference media");
}

const FRAME_FIELDS: ZodRawShape = {
  first_frame_url: url("First frame image"),
  last_frame_url: url("Last frame image; needs a first frame"),
};

const TEXT_MODE: ModeSpec = { id: "t2v", label: "Text to video", roles: [] };
const FRAMES_MODE: ModeSpec = { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"], requireAny: ["first_frame"] };

function referencesMode(roles: readonly RefRole[], extra: Partial<ModeSpec> = {}): ModeSpec {
  return { id: "r2v", label: "References", roles, requireAny: roles, ...extra };
}

const WAN_30_INPUT = z.object({
  prompt: PROMPT,
  ...FRAME_FIELDS,
  image_urls: urls(10, "Reference images, up to 10"),
  video_urls: urls(5, "Reference videos"),
  audio_urls: urls(5, "Reference audio, up to 5 clips totaling 15 seconds"),
  resolution: z.enum(["480P", "720P", "1080P"]).default("1080P").describe("Output resolution"),
  duration: z.number().int().min(2).max(30).default(5).describe("Output seconds, 2-30"),
}).superRefine((value, ctx) => checkFrames(value, ctx));

function alibabaMedia(value: Value): Array<{ type: string; url: string }> {
  return [
    ...(text(value.first_frame_url) ? [{ type: "first_frame", url: text(value.first_frame_url)! }] : []),
    ...(text(value.last_frame_url) ? [{ type: "last_frame", url: text(value.last_frame_url)! }] : []),
    ...(text(value.video_url) ? [{ type: "video", url: text(value.video_url)! }] : []),
    ...list(value.image_urls).map((ref) => ({ type: "reference_image", url: ref })),
    ...list(value.video_urls).map((ref) => ({ type: "reference_video", url: ref })),
    ...list(value.audio_urls).map((ref) => ({ type: "reference_audio", url: ref })),
  ];
}

function alibabaRequest(model: string, value: Value): Value {
  const media = alibabaMedia(value);
  return {
    model,
    input: { prompt: value.prompt, ...(media.length > 0 ? { media } : {}) },
    parameters: {
      resolution: value.resolution,
      ...(typeof value.duration === "number" ? { duration: value.duration } : {}),
      watermark: false,
    },
  };
}

function alibabaEditInput(resolutions: readonly [string, ...string[]], minSeconds: number, maxSeconds: number): AnyObject {
  return z.object({
    prompt: PROMPT,
    video_url: z.string().min(1).describe("The video to edit"),
    resolution: z.enum(resolutions).default(resolutions.at(-1)!).describe("Output resolution"),
    duration: z.number().int().min(minSeconds).max(maxSeconds).optional()
      .describe(`Output seconds, ${minSeconds}-${maxSeconds}; omit to follow the source video`),
  });
}

const EDIT_MODE: ModeSpec = { id: "v2v", label: "Edit video", roles: ["video"], requireAny: ["video"] };

function alibabaModel(model: string, input: AnyObject, entry: Omit<ModelEntry, "id">): NunchuxModel {
  return {
    family: "alibaba",
    entry,
    input,
    wrap: (value) => alibabaRequest(model, value),
    request: NunchuxAlibabaVideoSynthesisRequestSchema,
  };
}

function wan30Model(model: string, title: string): NunchuxModel {
  return alibabaModel(model, WAN_30_INPUT, {
    media: "video",
    operations: ["text_to_video", "image_to_video", "reference_to_video"],
    title,
    dialect: "natural_strip_frames",
    modes: [TEXT_MODE, FRAMES_MODE, referencesMode(["image", "video", "audio"])],
    rules: { refDurationMs: { audio: { minimum: 0, maximum: 15_000, maximumTotal: 15_000 } } },
  });
}

function contentItems(value: Value, wrapUrl: (url: string) => Value): Value[] {
  const frame = (role: string, ref: string | null) => ref ? [{ type: "image_url", role, image_url: wrapUrl(ref) }] : [];
  return [
    { type: "text", text: value.prompt },
    ...frame("first_frame", text(value.first_frame_url)),
    ...frame("last_frame", text(value.last_frame_url)),
    ...list(value.image_urls).map((ref) => ({ type: "image_url", role: "reference_image", image_url: wrapUrl(ref) })),
    ...list(value.video_urls).map((ref) => ({ type: "video_url", role: "reference_video", video_url: wrapUrl(ref) })),
    ...list(value.audio_urls).map((ref) => ({ type: "audio_url", role: "reference_audio", audio_url: wrapUrl(ref) })),
  ];
}

interface SeedanceLimits {
  images: number;
  videos: number;
  audios: number;
  maxSeconds: number;
  resolutions?: readonly [string, ...string[]];
  defaultResolution?: string;
}

const SEEDANCE_RESOLUTIONS = ["480p", "720p"] as const;

function seedanceInput(limits: SeedanceLimits): AnyObject {
  return z.object({
    prompt: PROMPT,
    ...FRAME_FIELDS,
    image_urls: urls(limits.images, `Reference images, up to ${limits.images}`),
    video_urls: urls(limits.videos, `Reference videos, up to ${limits.videos}`),
    audio_urls: urls(limits.audios, `Reference audio clips of up to 30 seconds, up to ${limits.audios}`),
    duration: z.number().int().min(4).max(limits.maxSeconds).default(5).describe(`Output length in whole seconds, 4-${limits.maxSeconds}`),
    resolution: z.enum(limits.resolutions ?? SEEDANCE_RESOLUTIONS).default("720p").describe("Output resolution"),
    generate_audio: z.boolean().default(true).describe("Generate a soundtrack with the video"),
  }).superRefine((value, ctx) => checkFrames(value, ctx));
}

function seedanceModel(model: string, title: string, guide: ModelEntry["guide"], limits: SeedanceLimits, v2 = false): NunchuxModel {
  return {
    family: v2 ? "bytedance_v2" : "bytedance",
    entry: {
      media: "video",
      operations: ["text_to_video", "image_to_video", "reference_to_video"],
      title,
      guide,
      dialect: "natural_strip_frames",
      modes: [TEXT_MODE, FRAMES_MODE, referencesMode(["image", "video", "audio"])],
      ...(limits.resolutions ? { pinnedDefaults: ["resolution"] } : {}),
      ...(limits.defaultResolution ? { defaults: { resolution: limits.defaultResolution } } : {}),
    },
    input: seedanceInput(limits),
    wrap: (value) => ({
      model,
      content: contentItems(value, (ref) => ({ url: ref })),
      duration: value.duration,
      resolution: value.resolution,
      generate_audio: value.generate_audio,
    }),
    request: v2 ? NunchuxBytedanceV2GenerationTasksRequestSchema : NunchuxBytedanceGenerationTasksRequestSchema,
  };
}

const MINIMAX_MAX_FILES = 12;
const MINIMAX_ASPECTS = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;

const MINIMAX_INPUT = z.object({
  prompt: z.string().min(1).max(7000).describe("What to generate, up to 7,000 characters"),
  ...FRAME_FIELDS,
  image_urls: urls(9, "Reference images, up to 9"),
  video_urls: urls(3, "Reference clips of 2-15 seconds each, 15 seconds in total, up to 3"),
  audio_urls: urls(1, "One reference audio track"),
  resolution: z.enum(["768P", "2K"]).default("2K").describe("Output tier"),
  duration: z.number().int().min(4).max(15).default(5).describe("Clip length in whole seconds, 4-15"),
  aspect_ratio: z.enum(MINIMAX_ASPECTS).optional().describe("Aspect ratio of a text-to-video clip; frames and references keep their source shape"),
}).superRefine((value, ctx) => {
  const record = value as Value;
  checkFrames(record, ctx);
  if (referenceCount(record) > MINIMAX_MAX_FILES) addIssue(ctx, "image_urls", `References can't exceed ${MINIMAX_MAX_FILES} files in all`);
  const media = referenceCount(record) > 0 || text(record.first_frame_url) !== null;
  if (!media && !text(record.aspect_ratio)) addIssue(ctx, "aspect_ratio", "Choose an aspect ratio for text-to-video");
});

function minimaxRequest(value: Value): Value {
  const content = contentItems(value, (ref) => ({ url: ref }));
  return {
    model: "MiniMax-H3",
    content,
    resolution: value.resolution,
    duration: value.duration,
    ...(content.length === 1 && text(value.aspect_ratio) ? { ratio: value.aspect_ratio } : {}),
  };
}

const MINIMAX_CLIPS: InputRules = { refDurationMs: { video: { minimum: 2000, maximum: 15_000, maximumTotal: 15_000 } } };

const H3_FAST_MODELS = {
  frames: "nunchux-minimax-h3-fast-fl2va",
  references: "nunchux-minimax-h3-fast-ref2va",
} as const;

const H3_FAST_EDGES: Readonly<Record<string, number>> = { "480p": 480, "768p": 768 };

function h3FastInput(references: boolean): AnyObject {
  const media: ZodRawShape = references
    ? {
      image_urls: urls(9, "Reference images, up to 9"),
      video_urls: urls(3, "Reference clips of 2-15 seconds each, 15 seconds in total, up to 3"),
      audio_urls: urls(3, "Reference audio tracks, up to 3"),
    }
    : FRAME_FIELDS;
  return z.object({
    prompt: PROMPT,
    ...media,
    tier: z.enum(["radical_speed", "radical_value"]).default("radical_speed").describe("radical_speed renders faster; radical_value costs less"),
    resolution: z.enum(["480p", "768p"]).default("768p").describe("Short edge of the output"),
    duration: z.number().int().min(4).max(15).default(5).describe("Clip length in whole seconds, 4-15; Nunchux bills the requested length"),
    aspect_ratio: z.enum(MINIMAX_ASPECTS).optional().describe("Aspect ratio of a text-to-video clip; frames and references keep their source shape"),
    prompt_expansion: z.enum(["off", "fast", "standard", "balanced", "quality"]).optional().describe("Let Nunchux rewrite the prompt; omit to keep it as written"),
  });
}

function h3FastRefs(value: Value): Value[] {
  const item = (role: string, ref: string | null) => ref ? [{ role, url: ref }] : [];
  return [
    ...item("first_frame", text(value.first_frame_url)),
    ...item("last_frame", text(value.last_frame_url)),
    ...list(value.image_urls).map((ref) => ({ role: "reference_image", url: ref })),
    ...list(value.video_urls).map((ref) => ({ role: "reference_video", url: ref })),
    ...list(value.audio_urls).map((ref) => ({ role: "reference_audio", url: ref })),
  ];
}

function h3FastRequest(model: string, value: Value): Value {
  const refs = h3FastRefs(value);
  const aspect = refs.length === 0 ? text(value.aspect_ratio) : null;
  return {
    model,
    prompt: value.prompt,
    tier: value.tier,
    duration: value.duration,
    ...(refs.length > 0 ? { refs } : {}),
    extra: { short_edge: H3_FAST_EDGES[String(value.resolution)], ...(aspect ? { aspect_ratio: aspect } : {}) },
    ...(text(value.prompt_expansion) ? { prompt_expansion: value.prompt_expansion } : {}),
    response_format: "url",
  };
}

function h3FastModel(references: boolean): NunchuxModel {
  const model = references ? H3_FAST_MODELS.references : H3_FAST_MODELS.frames;
  return {
    family: "videos",
    entry: references
      ? {
        media: "video",
        operations: ["reference_to_video"],
        title: "MiniMax H3 Fast References (Nunchux)",
        family: "MiniMax H3 Fast",
        dialect: "natural_strip_frames",
        modes: [referencesMode(["image", "video", "audio"], { omit: ["aspect_ratio"] })],
        rules: MINIMAX_CLIPS,
      }
      : {
        media: "video",
        operations: ["text_to_video", "image_to_video"],
        title: "MiniMax H3 Fast (Nunchux)",
        family: "MiniMax H3 Fast",
        dialect: "natural_strip_frames",
        modes: [TEXT_MODE, { ...FRAMES_MODE, requireAny: ["first_frame", "last_frame"], omit: ["aspect_ratio"] }],
      },
    input: h3FastInput(references),
    wrap: (value) => h3FastRequest(model, value),
    request: NunchuxVideosGenerationsRequestSchema,
  };
}

const KLING_ASPECTS = ["21:9", "16:9", "9:16", "1:1", "4:3", "3:4"] as const;
const KLING_FRAME_LIMIT = 10;
const KLING_FRAME_LIMIT_MESSAGE = `The first frame, keyframes and last frame together can't exceed ${KLING_FRAME_LIMIT} images`;

interface KlingTier {
  family: "kling" | "kling_flash";
  version: string;
  pathPrefix: string;
  method: string;
  maxSeconds: number;
  resolutions: readonly [string, ...string[]] | null;
  videoClips: InputRules;
}

const KLING_40: KlingTier = {
  family: "kling",
  version: "Kling 4.0",
  pathPrefix: "v1.klingai",
  method: "kling4p0",
  maxSeconds: 30,
  resolutions: ["720p", "1080p"],
  videoClips: { refDurationMs: { video: { minimum: 3_000, maximum: 30_000, maximumTotal: 180_000 } } },
};

const KLING_40_FLASH: KlingTier = {
  family: "kling_flash",
  version: "Kling 4.0 Flash",
  pathPrefix: "v2.klingai",
  method: "kling4p0Flash",
  maxSeconds: 20,
  resolutions: null,
  videoClips: { refDurationMs: { video: { minimum: 0, maximum: 20_000, maximumTotal: 20_000 } } },
};

function klingSettingsFields(tier: KlingTier, followsSource = false): ZodRawShape {
  const seconds = z.number().int().min(3).max(tier.maxSeconds);
  return {
    ...(tier.resolutions ? { resolution: z.enum(tier.resolutions).default(tier.resolutions.at(-1)!).describe("Output resolution") } : {}),
    duration: followsSource
      ? seconds.optional().describe(`Output seconds, 3-${tier.maxSeconds}; an edit without one follows the base video`)
      : seconds.default(10).describe(`Output seconds, 3-${tier.maxSeconds}`),
  };
}

function klingSettings(value: Value, extra: Value = {}): Value {
  const settings: Value = {
    ...(text(value.resolution) ? { resolution: value.resolution } : {}),
    ...(typeof value.duration === "number" ? { duration: value.duration } : {}),
    ...extra,
  };
  return Object.keys(settings).length > 0 ? { settings } : {};
}

function klingModel(tier: KlingTier, operation: KlingOperation, entry: Omit<ModelEntry, "id" | "media" | "family">, input: AnyObject, wrap: (value: Value) => Value, request: ZodType): NunchuxModel {
  return {
    family: tier.family,
    dotPath: `${tier.pathPrefix}.${operation}.${tier.method}`,
    entry: { media: "video", family: tier.version, ...entry },
    input,
    wrap,
    request,
  };
}

function klingTextModel(tier: KlingTier): NunchuxModel {
  const input = z.object({
    prompt: PROMPT,
    ...klingSettingsFields(tier),
    aspect_ratio: z.enum(KLING_ASPECTS).optional().describe("Output aspect ratio; Nunchux defaults to 16:9"),
  });
  const wrap = (value: Value) => ({ prompt: value.prompt, ...klingSettings(value, text(value.aspect_ratio) ? { aspect_ratio: value.aspect_ratio } : {}) });
  const request = tier.family === "kling" ? NunchuxKling4TextToVideoRequestSchema : NunchuxKling4FlashTextToVideoRequestSchema;
  return klingModel(tier, "textToVideo", { operations: ["text_to_video"], title: `${tier.version} (Nunchux)`, dialect: "natural" }, input, wrap, request);
}

function klingFrame(type: string, ref: string, id: string): Value {
  return { type, url: ref, id };
}

function klingFramesInput(tier: KlingTier): AnyObject {
  if (tier.family === "kling_flash") {
    return z.object({ prompt: PROMPT, first_frame_url: z.string().min(1).describe("First frame image"), ...klingSettingsFields(tier) });
  }
  return z.object({
    prompt: PROMPT,
    ...FRAME_FIELDS,
    keyframe_urls: urls(KLING_FRAME_LIMIT - 1, "Middle frames, in order, between the first and last frames"),
    ...klingSettingsFields(tier),
  }).superRefine((value, ctx) => {
    const record = value as Value;
    const frames = (text(record.first_frame_url) ? 1 : 0) + list(record.keyframe_urls).length + (text(record.last_frame_url) ? 1 : 0);
    if (frames === 0) addIssue(ctx, "first_frame_url", "Connect a first frame, a keyframe or a last frame");
    if (frames > KLING_FRAME_LIMIT) addIssue(ctx, "keyframe_urls", KLING_FRAME_LIMIT_MESSAGE);
  });
}

function klingFramesRequest(value: Value): Value {
  const first = text(value.first_frame_url);
  const last = text(value.last_frame_url);
  return {
    contents: [
      { type: "prompt", text: value.prompt },
      ...(first ? [klingFrame("first_frame", first, "first_frame")] : []),
      ...list(value.keyframe_urls).map((ref, index) => klingFrame("middle_frame", ref, `keyframe_${index + 1}`)),
      ...(last ? [klingFrame("last_frame", last, "last_frame")] : []),
    ],
    ...klingSettings(value),
  };
}

function klingFramesModel(tier: KlingTier): NunchuxModel {
  const flash = tier.family === "kling_flash";
  const entry: Omit<ModelEntry, "id" | "media" | "family"> = flash
    ? { operations: ["image_to_video"], title: `${tier.version} Image (Nunchux)`, dialect: "kling4_keyframes", refs: { first_frame: "first_frame_url" } }
    : {
      operations: ["image_to_video"],
      title: `${tier.version} Image (Nunchux)`,
      dialect: "kling4_keyframes",
      refs: { first_frame: "first_frame_url", image: "keyframe_urls", last_frame: "last_frame_url" },
      modes: [{ id: "i2v", label: "Frames", roles: ["first_frame", "image", "last_frame"], requireAny: ["first_frame", "image", "last_frame"] }],
      inputLimits: [{ kind: "max", roles: [{ role: "first_frame" }, { role: "image" }, { role: "last_frame" }], max: KLING_FRAME_LIMIT, message: KLING_FRAME_LIMIT_MESSAGE }],
    };
  const request = flash ? NunchuxKling4FlashImageToVideoRequestSchema : NunchuxKling4ImageToVideoRequestSchema;
  return klingModel(tier, "imageToVideo", entry, klingFramesInput(tier), klingFramesRequest, request);
}

const KLING_OMNI_IMAGES = 10;
const KLING_OMNI_VIDEOS = 5;
const KLING_OMNI_INPUTS = 15;

function klingOmniInput(tier: KlingTier): AnyObject {
  return z.object({
    prompt: PROMPT,
    image_urls: urls(KLING_OMNI_IMAGES, `Reference images, up to ${KLING_OMNI_IMAGES}`),
    video_urls: urls(KLING_OMNI_VIDEOS + 1, `Videos; with base_video the first is edited and up to ${KLING_OMNI_VIDEOS} more guide it`),
    base_video: z.boolean().default(false).describe("Edit the first video and keep any others as references"),
    ...klingSettingsFields(tier, tier.family === "kling"),
    aspect_ratio: z.enum(tier.family === "kling" ? ["adaptive", ...KLING_ASPECTS] : KLING_ASPECTS).optional()
      .describe(tier.family === "kling" ? "Output aspect ratio; adaptive follows the prompt and inputs" : "Output aspect ratio; Nunchux defaults to 16:9"),
    audio: z.enum(["native", "original"]).optional().describe("native generates sound; original keeps the soundtrack of an input video"),
  }).superRefine((value, ctx) => {
    const record = value as Value;
    const videos = list(record.video_urls).length;
    const base = record.base_video === true;
    if (base && videos === 0) addIssue(ctx, "video_urls", "Editing needs a video");
    if (videos - (base ? 1 : 0) > KLING_OMNI_VIDEOS) addIssue(ctx, "video_urls", `Up to ${KLING_OMNI_VIDEOS} reference videos`);
    if (list(record.image_urls).length + videos > KLING_OMNI_INPUTS) addIssue(ctx, "image_urls", `Images and videos together can't exceed ${KLING_OMNI_INPUTS}`);
  });
}

function klingOmniRequest(value: Value): Value {
  const base = value.base_video === true;
  return {
    contents: [
      { type: "prompt", text: value.prompt },
      ...list(value.image_urls).map((ref, index) => klingFrame("refer_image", ref, `image_${index + 1}`)),
      ...list(value.video_urls).map((ref, index) => klingFrame(base && index === 0 ? "base_video" : "feature_video", ref, `video_${index + 1}`)),
    ],
    ...klingSettings(value, {
      ...(text(value.aspect_ratio) ? { aspect_ratio: value.aspect_ratio } : {}),
      ...(text(value.audio) ? { audio: value.audio } : {}),
    }),
  };
}

function klingOmniModel(tier: KlingTier): NunchuxModel {
  const entry: Omit<ModelEntry, "id" | "media" | "family"> = {
    operations: ["reference_to_video", "edit_video"],
    title: `${tier.version} Omni (Nunchux)`,
    dialect: "kling4",
    modes: [
      referencesMode(["image", "video"], { defaults: { base_video: false } }),
      { id: "v2v", label: "Edit video", roles: ["video", "image"], requireAny: ["video"], defaults: { base_video: true }, ...(tier.family === "kling" ? { omit: ["duration"] } : {}) },
    ],
    rules: tier.videoClips,
  };
  const request = tier.family === "kling" ? NunchuxKling4OmniVideoRequestSchema : NunchuxKling4FlashOmniVideoRequestSchema;
  return klingModel(tier, "omniVideo", entry, klingOmniInput(tier), klingOmniRequest, request);
}

function klingModels(tier: KlingTier, suffix: string): Record<string, NunchuxModel> {
  return {
    [`klingai/text-to-video/${suffix}`]: klingTextModel(tier),
    [`klingai/image-to-video/${suffix}`]: klingFramesModel(tier),
    [`klingai/omni-video/${suffix}`]: klingOmniModel(tier),
  };
}

const NANO_BANANA_ASPECTS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9", "1:8", "8:1", "1:4", "4:1"] as const;

const NANO_BANANA_INPUT = z.object({
  prompt: PROMPT,
  image_urls: urls(14, "Images to edit, up to 14"),
  aspect_ratio: z.enum(NANO_BANANA_ASPECTS).optional().describe("Output aspect ratio; an edit without one keeps the first image's shape"),
  resolution: z.enum(["1K", "2K", "4K"]).default("2K").describe("Output size"),
});

const PendingImagePartSchema = z.object({ type: z.literal("image"), ref: z.string().min(1) });

const PENDING_INTERACTION_INPUT = z.array(z.union([z.object({ type: z.literal("text"), text: z.string() }), PendingImagePartSchema])).min(1);

const NunchuxPendingInteractionsRequestSchema = z.object({ ...NunchuxGoogleInteractionsRequestSchema.shape, input: PENDING_INTERACTION_INPUT });

const NunchuxPendingV2InteractionsRequestSchema = z.object({ ...NunchuxGoogleV2InteractionsRequestSchema.shape, input: PENDING_INTERACTION_INPUT });

export type NunchuxPendingImagePart = z.infer<typeof PendingImagePartSchema>;

const NANO_BANANA_3_MODEL = "gemini-nano-banana-3";
const GOOGLE_V2_DOT_PATH = "v2.google.v1beta.interactions";

function nanoBananaRequest(model: string, value: Value): Value {
  return {
    model,
    input: [{ type: "text", text: value.prompt }, ...list(value.image_urls).map((ref) => ({ type: "image", ref }))],
    response_format: {
      type: "image",
      image_size: value.resolution,
      ...(text(value.aspect_ratio) ? { aspect_ratio: value.aspect_ratio } : {}),
    },
  };
}

export function isNunchuxGoogleV2Model(apiId: string): boolean {
  return nunchuxModel(apiId)?.dotPath === GOOGLE_V2_DOT_PATH;
}

const GPT_IMAGE_SIZES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "1:1": { "1K": "1024x1024", "2K": "2048x2048", "4K": "2880x2880" },
  "16:9": { "1K": "1536x864", "2K": "2048x1152", "4K": "3840x2160" },
  "9:16": { "1K": "864x1536", "2K": "1152x2048", "4K": "2160x3840" },
  "4:3": { "1K": "1152x864", "2K": "2048x1536", "4K": "3264x2448" },
  "3:4": { "1K": "864x1152", "2K": "1536x2048", "4K": "2448x3264" },
  "3:2": { "1K": "1536x1024", "2K": "2448x1632", "4K": "3504x2336" },
  "2:3": { "1K": "1024x1536", "2K": "1632x2448", "4K": "2336x3504" },
  "21:9": { "1K": "1680x720", "2K": "2688x1152", "4K": "3808x1632" },
};

const GPT_IMAGE_ASPECTS = Object.keys(GPT_IMAGE_SIZES) as [string, ...string[]];

interface GptImageVersion {
  guide: "gpt_image" | "gpt_image_26";
  qualities: readonly [string, ...string[]];
  v26: boolean;
}

const GPT_IMAGE_26: GptImageVersion = { guide: "gpt_image_26", qualities: ["low", "medium", "high"], v26: true };
const GPT_IMAGE_25: GptImageVersion = { guide: "gpt_image", qualities: ["low", "medium", "high"], v26: false };
const GPT_IMAGE_2: GptImageVersion = { guide: "gpt_image", qualities: ["low", "medium"], v26: false };

function gptImageInput(version: GptImageVersion): AnyObject {
  const top = version.qualities.at(-1)!;
  return z.object({
    prompt: z.string().min(1).max(32_000).describe("What to generate or how to change the images, up to 32,000 characters; name connected inputs by their slot, such as @image1"),
    image_urls: urls(16, "Images to edit, up to 16"),
    mask_url: url("Mask over the first image; its transparent areas may change"),
    ...(version.v26 ? { markup: url("Markup PNG laid over the first image, with the same dimensions") } : {}),
    aspect_ratio: z.enum(GPT_IMAGE_ASPECTS).default("1:1").describe("Output aspect ratio"),
    resolution: z.enum(["1K", "2K", "4K"]).default("2K").describe("Output size"),
    quality: z.enum(version.qualities).default(top).describe(`Rendering quality; ${top} is the top setting Nunchux offers`),
    ...(version.v26 ? { complexity: z.enum(["low", "medium", "high"]).optional().describe("Planning effort, separate from quality; omit for OpenAI's default") } : {}),
    output_format: z.enum(["png", "jpeg", "webp"]).default("png").describe("Output format"),
    background: z.enum(["auto", "opaque", "transparent"]).default("auto").describe("Background; transparent needs png or webp"),
  }).superRefine((value, ctx) => {
    const record = value as Value;
    if (record.background === "transparent" && record.output_format === "jpeg") addIssue(ctx, "background", "A transparent background needs png or webp output");
    if (text(record.mask_url) && text(record.markup)) addIssue(ctx, "markup", "can't be combined with a mask");
    if ((text(record.mask_url) || text(record.markup)) && list(record.image_urls).length === 0) addIssue(ctx, "image_urls", "A mask or markup needs an image to edit");
  });
}

function gptImageRequest(model: string, value: Value): Value {
  const images = list(value.image_urls);
  const mask = text(value.mask_url);
  const markup = text(value.markup);
  return {
    model,
    prompt: value.prompt,
    ...(images.length > 0 ? { images: images.map((ref) => ({ image_url: ref })) } : {}),
    ...(mask ? { mask: { image_url: mask } } : {}),
    ...(markup ? { markup: { image_url: markup } } : {}),
    size: GPT_IMAGE_SIZES[String(value.aspect_ratio)]?.[String(value.resolution)],
    quality: value.quality,
    ...(text(value.complexity) ? { complexity: value.complexity } : {}),
    output_format: value.output_format,
    background: value.background,
  };
}

const INLINE_PLACEHOLDER = "data:image/png;base64,AA==";

function placeholderImage(part: unknown): unknown {
  const ref = (part as { image_url?: unknown } | undefined)?.image_url;
  return typeof ref === "string" && ref.length > 0 ? { image_url: INLINE_PLACEHOLDER } : part;
}

function forwardIssues(schema: ZodType, value: unknown, ctx: RefinementCtx): void {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) ctx.addIssue({ code: "custom", message: issue.message, path: issue.path });
  }
}

const GPT_IMAGE_PENDING_REQUEST = z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
  const checked: Value = {
    ...value,
    ...(Array.isArray(value.images) ? { images: value.images.map(placeholderImage) } : {}),
    ...(value.mask !== undefined ? { mask: placeholderImage(value.mask) } : {}),
    ...(value.markup !== undefined ? { markup: placeholderImage(value.markup) } : {}),
  };
  forwardIssues(Array.isArray(value.images) ? NunchuxOpenAiImagesEditsRequestSchema : NunchuxOpenAiImagesGenerationsRequestSchema, checked, ctx);
});

function gptImageModel(model: string, title: string, version: GptImageVersion): NunchuxModel {
  return {
    family: "openai",
    entry: { media: "image", operations: ["text_to_image", "edit_image"], title, guide: version.guide, dialect: "natural" },
    input: gptImageInput(version),
    wrap: (value) => gptImageRequest(model, value),
    request: GPT_IMAGE_PENDING_REQUEST,
  };
}

const SEEDREAM_55_MODEL = "dola-seedream-5-5-261028";

const SEEDREAM_55_INPUT = z.object({
  prompt: PROMPT,
  image_urls: urls(10, "Images to edit, up to 10"),
  resolution: z.enum(["1K", "1.5K", "2K"]).default("2K").describe("Output size; describe the shape in the prompt"),
  output_format: z.enum(["png", "jpeg"]).default("png").describe("Output format"),
  background: z.enum(["auto", "opaque", "transparent"]).default("auto").describe("Background; transparent needs png"),
}).superRefine((value, ctx) => {
  if (value.background === "transparent" && value.output_format === "jpeg") addIssue(ctx, "background", "A transparent background needs png output");
});

function seedreamRequest(value: Value): Value {
  const images = list(value.image_urls);
  return {
    model: SEEDREAM_55_MODEL,
    prompt: value.prompt,
    ...(images.length > 0 ? { image: images } : {}),
    size: value.resolution,
    output_format: value.output_format,
    background: value.background,
    watermark: false,
    response_format: "url",
  };
}

const SEEDREAM_PENDING_REQUEST = z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
  const checked: Value = Array.isArray(value.image) ? { ...value, image: value.image.map(() => INLINE_PLACEHOLDER) } : value;
  forwardIssues(NunchuxSeedream55RequestSchema, checked, ctx);
});

const KLING_IMAGE_REFERENCES = 10;
const KLING_IMAGE_PLACEHOLDER = "https://example.com/reference.png";

const KLING_IMAGE_INPUT = z.object({
  prompt: PROMPT,
  image_urls: urls(KLING_IMAGE_REFERENCES, `Reference images, up to ${KLING_IMAGE_REFERENCES}`),
  resolution: z.enum(["2k", "4k", "8k"]).default("2k").describe("Output resolution"),
  aspect_ratio: z.enum(["auto", "21:9", "16:9", "3:2", "4:3", "1:1", "3:4", "2:3", "9:16"]).optional().describe("Output aspect ratio; Nunchux defaults to auto"),
});

function klingImageRequest(value: Value): Value {
  return {
    contents: [
      { type: "prompt", text: value.prompt },
      ...list(value.image_urls).map((ref, index) => klingFrame("refer_image", ref, `image_${index + 1}`)),
    ],
    settings: { resolution: value.resolution, ...(text(value.aspect_ratio) ? { aspect_ratio: value.aspect_ratio } : {}) },
  };
}

function httpsReference(item: unknown): unknown {
  const record = item as Value;
  return record?.type === "refer_image" && typeof record.url === "string" && !record.url.startsWith("https://") ? { ...record, url: KLING_IMAGE_PLACEHOLDER } : item;
}

const KLING_IMAGE_PENDING_REQUEST = z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
  const checked: Value = Array.isArray(value.contents) ? { ...value, contents: value.contents.map(httpsReference) } : value;
  forwardIssues(NunchuxKlingImage4RequestSchema, checked, ctx);
});

const NUNCHUX_MODELS: Readonly<Record<string, NunchuxModel>> = {
  "gpt-image-2.6-sunburst": gptImageModel("gpt-image-2.6-sunburst", "GPT Image 2.6 Sunburst (Nunchux)", GPT_IMAGE_26),
  "gpt-image-2.6-flare": gptImageModel("gpt-image-2.6-flare", "GPT Image 2.6 Flare (Nunchux)", GPT_IMAGE_26),
  "gpt-image-2.5-sunburst": gptImageModel("gpt-image-2.5-sunburst", "GPT Image 2.5 Sunburst (Nunchux)", GPT_IMAGE_25),
  "gpt-image-2.5-flare": gptImageModel("gpt-image-2.5-flare", "GPT Image 2.5 Flare (Nunchux)", GPT_IMAGE_25),
  "gpt-image-2": gptImageModel("gpt-image-2", "GPT Image 2 (Nunchux)", GPT_IMAGE_2),
  [SEEDREAM_55_MODEL]: {
    family: "bytedance_image",
    entry: { media: "image", operations: ["text_to_image", "edit_image"], title: "Seedream 5.5 (Nunchux)", family: "Seedream 5.5", dialect: "natural" },
    input: SEEDREAM_55_INPUT,
    wrap: seedreamRequest,
    request: SEEDREAM_PENDING_REQUEST,
  },
  "klingai/image-generation/kling-image-4.0": {
    family: "kling_image",
    dotPath: "v2.klingai.imageGeneration.klingImage4p0",
    entry: { media: "image", operations: ["text_to_image", "edit_image"], title: "Kling 4.0 Image (Nunchux)", family: "Kling 4.0 Image", dialect: "kling4" },
    input: KLING_IMAGE_INPUT,
    wrap: klingImageRequest,
    request: KLING_IMAGE_PENDING_REQUEST,
  },
  [NANO_BANANA_3_MODEL]: {
    family: "google",
    dotPath: GOOGLE_V2_DOT_PATH,
    entry: { media: "image", operations: ["text_to_image", "edit_image"], title: "Nano Banana 3 (Nunchux)", guide: "nano_banana", dialect: "natural" },
    input: NANO_BANANA_INPUT,
    wrap: (value) => nanoBananaRequest(NANO_BANANA_3_MODEL, value),
    request: NunchuxPendingV2InteractionsRequestSchema,
  },
  "gemini-nano-banana-2.1": {
    family: "google",
    entry: { media: "image", operations: ["text_to_image", "edit_image"], title: "Nano Banana 2.1 (Nunchux)", guide: "nano_banana", dialect: "natural" },
    input: NANO_BANANA_INPUT,
    wrap: (value) => nanoBananaRequest("gemini-nano-banana-2.1", value),
    request: NunchuxPendingInteractionsRequestSchema,
  },
  "wan3.0-video": wan30Model("wan3.0-video", "Wan 3.0 (Nunchux)"),
  "wan3.0-video-prime": wan30Model("wan3.0-video-prime", "Wan 3.0 Prime (Nunchux)"),
  "wan2.7-videoedit": alibabaModel("wan2.7-videoedit", alibabaEditInput(["720P", "1080P"], 2, 10), {
    media: "video",
    operations: ["edit_video"],
    title: "Wan 2.7 Edit (Nunchux)",
    dialect: "natural_strip_frames",
    modes: [EDIT_MODE],
    rules: { refDurationMs: { video: { minimum: 2000, maximum: 10_000, maximumTotal: 10_000 } } },
    outputLength: "video",
  }),
  "happyhorse-1.0-video-edit": alibabaModel("happyhorse-1.0-video-edit", alibabaEditInput(["720P", "1080P"], 3, 15), {
    media: "video",
    operations: ["edit_video"],
    title: "HappyHorse 1.0 Edit (Nunchux)",
    dialect: "happyhorse_edit",
    modes: [EDIT_MODE],
    outputLength: "video",
  }),
  "dreamina-seedance-2-6-261215": seedanceModel("dreamina-seedance-2-6-261215", "Seedance 2.6 (Nunchux)", "seedance25", { images: 30, videos: 10, audios: 10, maxSeconds: 30, resolutions: ["720p", "1080p", "4k"], defaultResolution: "1080p" }, true),
  "dreamina-seedance-2-6-flash-261215": seedanceModel("dreamina-seedance-2-6-flash-261215", "Seedance 2.6 Flash (Nunchux)", "seedance25", { images: 10, videos: 5, audios: 5, maxSeconds: 30, resolutions: ["720p", "1080p"], defaultResolution: "1080p" }, true),
  "dreamina-seedance-2-5-260628": seedanceModel("dreamina-seedance-2-5-260628", "Seedance 2.5 (Nunchux)", "seedance25", { images: 30, videos: 10, audios: 10, maxSeconds: 30 }),
  "dreamina-seedance-2-5-flash-261115": seedanceModel("dreamina-seedance-2-5-flash-261115", "Seedance 2.5 Flash (Nunchux)", "seedance25", { images: 10, videos: 5, audios: 5, maxSeconds: 30 }, true),
  "dreamina-seedance-2-0-260128": seedanceModel("dreamina-seedance-2-0-260128", "Seedance 2.0 (Nunchux)", "seedance2", { images: 9, videos: 3, audios: 3, maxSeconds: 15, resolutions: ["480p", "720p", "1080p"] }),
  [H3_FAST_MODELS.frames]: h3FastModel(false),
  [H3_FAST_MODELS.references]: h3FastModel(true),
  ...klingModels(KLING_40, "kling-4.0"),
  ...klingModels(KLING_40_FLASH, "kling-4.0-flash"),
  "MiniMax-H3": {
    family: "minimax",
    entry: {
      media: "video",
      operations: ["text_to_video", "image_to_video", "reference_to_video"],
      title: "MiniMax H3 (Nunchux)",
      dialect: "natural_strip_frames",
      modes: [
        TEXT_MODE,
        { ...FRAMES_MODE, omit: ["aspect_ratio"] },
        referencesMode(["image", "video", "audio"], { omit: ["aspect_ratio"] }),
      ],
      rules: MINIMAX_CLIPS,
    },
    input: MINIMAX_INPUT,
    wrap: minimaxRequest,
    request: NunchuxMinimaxVideoGenerationRequestSchema,
  },
};

function nunchuxModel(apiId: string): NunchuxModel | undefined {
  return Object.hasOwn(NUNCHUX_MODELS, apiId) ? NUNCHUX_MODELS[apiId] : undefined;
}

export function nunchuxFamily(apiId: string): NunchuxFamily {
  const found = nunchuxModel(apiId);
  if (!found) throw new Error(`Unknown Nunchux model ${apiId}`);
  return found.family;
}

export function isNunchuxTaskModel(apiId: string): boolean {
  const family = nunchuxModel(apiId)?.family;
  return family !== undefined && !SYNC_FAMILIES.has(family);
}

export function nunchuxDotPath(apiId: string, edit = false): string {
  const found = nunchuxModel(apiId);
  if (!found) throw new Error(`Unknown Nunchux model ${apiId}`);
  if (found.dotPath) return found.dotPath;
  if (found.family === "openai" && edit) return OPENAI_EDIT_DOT_PATH;
  if (found.family === "kling" || found.family === "kling_flash" || found.family === "kling_image") throw new Error(`Nunchux ${apiId} has no submit path`);
  return SUBMIT_DOT_PATHS[found.family];
}

const HTTPS_IMAGE_FAMILIES: ReadonlySet<NunchuxFamily> = new Set(["bytedance_image", "kling_image", "openai"]);

export function nunchuxNeedsHttpsImages(apiId: string): boolean {
  const family = nunchuxModel(apiId)?.family;
  return family !== undefined && HTTPS_IMAGE_FAMILIES.has(family);
}

export function isNunchuxSeedance(apiId: string): boolean {
  const family = nunchuxModel(apiId)?.family;
  return family === "bytedance" || family === "bytedance_v2";
}

export function nunchuxWire(apiId: string): WireSpec | null {
  const found = nunchuxModel(apiId);
  if (!found) return null;
  return { input: found.input, fixed: {}, wrap: found.wrap, request: found.request };
}

export const NUNCHUX_MODEL_ENTRIES: readonly ModelEntry[] = Object.entries(NUNCHUX_MODELS)
  .map(([apiId, found]) => ({ id: `nunchux:${apiId}`, ...found.entry }));
