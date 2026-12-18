import {
  AlibabaSpeechSynthesizerFormatSchema,
  AlibabaSpeechSynthesizerRequestSchema,
  AlibabaSpeechSynthesizerSampleRateSchema,
  AlibabaVideoSynthesisRequestSchema,
} from "@apicity/alibaba/zod";
import { z, type RefinementCtx, type ZodObject, type ZodRawShape, type ZodType } from "zod";
import type { InputRules, ModeSpec, ModelEntry, WireSpec } from "./types.js";

type AnyObject = ZodObject<ZodRawShape>;
type Value = Record<string, unknown>;

interface AlibabaVideoModel {
  entry: Omit<ModelEntry, "id">;
  input: AnyObject;
  wrap: (value: Value) => Value;
}

const PROMPT = z.string().min(1).max(5000).describe("What to generate; name connected inputs by their slot, such as @image1");
const HAPPYWAN_PROMPT = z.string().min(1).max(20_000).describe("What to generate; name connected inputs by their slot, such as @image1");
const WAN_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4"] as const;
const HAPPYWAN_RATIOS = ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
const HAPPYWAN_PRIME_RATIOS = [...HAPPYWAN_RATIOS, "UHD", "DCI"] as const;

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

function checkWanFrames(value: Value, ctx: RefinementCtx): void {
  const first = text(value.first_frame_url);
  const last = text(value.last_frame_url);
  const refs = list(value.image_urls).length + list(value.video_urls).length + list(value.audio_urls).length;
  if (last && !first) addIssue(ctx, "last_frame_url", "A last frame needs a first frame");
  if ((first || last) && refs > 0) addIssue(ctx, "first_frame_url", "Frames can't be combined with reference media");
}

function checkHappyWanFrames(value: Value, ctx: RefinementCtx): void {
  const first = text(value.first_frame_url);
  const last = text(value.last_frame_url);
  const refs = list(value.image_urls).length + list(value.video_urls).length + list(value.audio_urls).length;
  if ((first || last) && refs > 0) addIssue(ctx, "first_frame_url", "Frames can't be combined with reference media");
}

function happywanInput(resolutions: readonly [string, ...string[]], ratios: readonly [string, ...string[]], hdr: boolean): AnyObject {
  return z.object({
    prompt: HAPPYWAN_PROMPT,
    first_frame_url: url("First frame image"),
    last_frame_url: url("Last frame image"),
    image_urls: urls(50, "Reference images, up to 50"),
    video_urls: urls(10, "Reference videos, up to 10 (2-45 seconds, 45 seconds total)"),
    audio_urls: urls(10, "Reference audio, up to 10 clips (2-45 seconds, 45 seconds total)"),
    resolution: z.enum(resolutions).default("1080P").describe("Output resolution"),
    ...(hdr ? { dynamic_range: z.enum(["sdr", "hdr"]).optional().describe("Dynamic range (hdr requires 4K)") } : {}),
    ratio: z.enum(ratios).optional().describe("Output aspect ratio"),
    duration: z.union([z.literal(-1), z.number().int().min(2).max(45)]).default(12).describe("Output seconds, 2-45, or -1 for automatic length"),
    audio: z.boolean().default(true).describe("Generate native audio with the video"),
    reference_task_type: z.enum(["auto", "reference", "edit", "extend"]).optional().describe("How to use reference videos: auto, reference, edit or extend"),
    return_last_frame: z.boolean().optional().describe("Return the final frame image"),
    output_format: z.enum(["mp4", "mov"]).optional().describe("Output container format"),
    prompt_extend: z.boolean().optional().describe("Allow DashScope to expand the prompt"),
    seed: z.number().int().min(0).max(2_147_483_647).optional().describe("Seed for reproducible output"),
  }).superRefine((value, ctx) => checkHappyWanFrames(value, ctx)) as unknown as AnyObject;
}

const HAPPYWAN_INPUT = happywanInput(["480P", "720P", "1080P"], HAPPYWAN_RATIOS, false);
const HAPPYWAN_PRIME_INPUT = happywanInput(["480P", "720P", "1080P", "4K"], HAPPYWAN_PRIME_RATIOS, true);

const HAPPYWAN_MODES: readonly ModeSpec[] = [
  { id: "t2v", label: "Text to video", roles: [] },
  { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"], requireAny: ["first_frame", "last_frame"] },
  { id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] },
  { id: "v2v", label: "Edit video", roles: ["video", "image", "audio"], requireAny: ["video"], defaults: { reference_task_type: "edit", ratio: "adaptive", duration: -1 } },
  { id: "extend", label: "Extend video", roles: ["video"], requireAny: ["video"], defaults: { reference_task_type: "extend", ratio: "adaptive" } },
];

const HAPPYWAN_RULES: InputRules = {
  refDurationMs: {
    video: { minimum: 2_000, maximum: 45_000, maximumTotal: 45_000 },
    audio: { minimum: 2_000, maximum: 45_000, maximumTotal: 45_000 },
  },
};

function happywanRequest(model: string, value: Value): Value {
  const media = wanMedia(value);
  return {
    model,
    input: { prompt: value.prompt, ...(media.length > 0 ? { media } : {}) },
    parameters: {
      resolution: value.resolution,
      ...(text(value.dynamic_range) ? { dynamic_range: value.dynamic_range } : {}),
      ...(typeof value.duration === "number" ? { duration: value.duration } : {}),
      ...(text(value.ratio) ? { ratio: value.ratio } : {}),
      ...(typeof value.audio === "boolean" ? { audio: value.audio } : {}),
      ...(text(value.reference_task_type) ? { reference_task_type: value.reference_task_type } : {}),
      ...(typeof value.return_last_frame === "boolean" ? { return_last_frame: value.return_last_frame } : {}),
      ...(text(value.output_format) ? { output_format: value.output_format } : {}),
      ...(typeof value.prompt_extend === "boolean" ? { prompt_extend: value.prompt_extend } : {}),
      ...(typeof value.seed === "number" ? { seed: value.seed } : {}),
      watermark: false,
    },
  };
}

const WAN_30_INPUT = z.object({
  prompt: PROMPT,
  first_frame_url: url("First frame image"),
  last_frame_url: url("Last frame image; needs a first frame"),
  image_urls: urls(10, "Reference images, up to 10"),
  video_urls: urls(5, "Reference videos, up to 5"),
  audio_urls: urls(5, "Reference audio, up to 5 clips totaling 15 seconds"),
  resolution: z.enum(["480P", "720P", "1080P"]).default("1080P").describe("Output resolution"),
  ratio: z.enum(WAN_RATIOS).optional().describe("Output aspect ratio"),
  duration: z.number().int().min(2).max(30).default(5).describe("Output seconds, 2-30"),
  audio: z.boolean().default(true).describe("Generate native audio with the video"),
  prompt_extend: z.boolean().optional().describe("Allow DashScope to expand the prompt"),
  seed: z.number().int().min(0).max(2_147_483_647).optional().describe("Seed for reproducible output"),
}).superRefine((value, ctx) => checkWanFrames(value, ctx));

const HAPPYHORSE_EDIT_INPUT = z.object({
  prompt: PROMPT,
  video_url: z.string().min(1).describe("The video to edit (3-15 seconds)"),
  image_urls: urls(5, "Reference images, up to 5"),
  resolution: z.enum(["720P", "1080P"]).default("1080P").describe("Output resolution"),
  seed: z.number().int().min(0).max(2_147_483_647).optional().describe("Seed for reproducible output"),
});

function wanMedia(value: Value): Array<{ type: string; url: string }> {
  return [
    ...(text(value.first_frame_url) ? [{ type: "first_frame", url: text(value.first_frame_url)! }] : []),
    ...(text(value.last_frame_url) ? [{ type: "last_frame", url: text(value.last_frame_url)! }] : []),
    ...list(value.image_urls).map((ref) => ({ type: "reference_image", url: ref })),
    ...list(value.video_urls).map((ref) => ({ type: "reference_video", url: ref })),
    ...list(value.audio_urls).map((ref) => ({ type: "reference_audio", url: ref })),
  ];
}

function wanRequest(model: string, value: Value): Value {
  const media = wanMedia(value);
  return {
    model,
    input: { prompt: value.prompt, ...(media.length > 0 ? { media } : {}) },
    parameters: {
      resolution: value.resolution,
      ...(typeof value.duration === "number" ? { duration: value.duration } : {}),
      ...(text(value.ratio) ? { ratio: value.ratio } : {}),
      ...(typeof value.audio === "boolean" ? { audio: value.audio } : {}),
      ...(typeof value.prompt_extend === "boolean" ? { prompt_extend: value.prompt_extend } : {}),
      ...(typeof value.seed === "number" ? { seed: value.seed } : {}),
      watermark: false,
    },
  };
}

function happyhorseEditRequest(value: Value): Value {
  const media: Array<{ type: string; url: string }> = [
    { type: "video", url: String(value.video_url) },
    ...list(value.image_urls).map((ref) => ({ type: "reference_image", url: ref })),
  ];
  return {
    model: "happyhorse-1.0-video-edit",
    input: { prompt: value.prompt, media },
    parameters: {
      resolution: value.resolution,
      ...(typeof value.seed === "number" ? { seed: value.seed } : {}),
      watermark: false,
    },
  };
}

const WAN_30_MODES: readonly ModeSpec[] = [
  { id: "t2v", label: "Text to video", roles: [] },
  { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"], requireAny: ["first_frame"] },
  { id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] },
  { id: "v2v", label: "Edit video", roles: ["video", "image", "audio"], requireAny: ["video"] },
];

const WAN_30_RULES: InputRules = {
  refDurationMs: { audio: { minimum: 0, maximum: 15_000, maximumTotal: 15_000 } },
};

const ALIBABA_VIDEO_MODELS: Readonly<Record<string, AlibabaVideoModel>> = {
  "wan3.0-video": {
    entry: {
      media: "video",
      operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video"],
      title: "Wan 3.0 (Alibaba)",
      family: "Wan 3.0",
      dialect: "natural_strip_frames",
      modes: WAN_30_MODES,
      rules: WAN_30_RULES,
    },
    input: WAN_30_INPUT,
    wrap: (value) => wanRequest("wan3.0-video", value),
  },
  "wan3.0-video-prime": {
    entry: {
      media: "video",
      operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video"],
      title: "Wan 3.0 Prime (Alibaba)",
      family: "Wan 3.0 Prime",
      dialect: "natural_strip_frames",
      modes: WAN_30_MODES,
      rules: WAN_30_RULES,
    },
    input: WAN_30_INPUT,
    wrap: (value) => wanRequest("wan3.0-video-prime", value),
  },
  "happywan": {
    entry: {
      media: "video",
      operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video", "extend_video"],
      title: "HappyWan (Alibaba)",
      family: "HappyWan",
      dialect: "happywan",
      modes: HAPPYWAN_MODES,
      rules: HAPPYWAN_RULES,
    },
    input: HAPPYWAN_INPUT,
    wrap: (value) => happywanRequest("happywan", value),
  },
  "happywan-prime": {
    entry: {
      media: "video",
      operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video", "extend_video"],
      title: "HappyWan Prime (Alibaba)",
      family: "HappyWan Prime",
      dialect: "happywan",
      modes: HAPPYWAN_MODES,
      rules: HAPPYWAN_RULES,
      defaults: { resolution: "1080P" },
      pinnedDefaults: ["resolution"],
    },
    input: HAPPYWAN_PRIME_INPUT,
    wrap: (value) => happywanRequest("happywan-prime", value),
  },
  "happyhorse-1.0-video-edit": {
    entry: {
      media: "video",
      operations: ["edit_video"],
      title: "HappyHorse 1.0 Video Edit (Alibaba)",
      family: "HappyHorse 1.0",
      dialect: "happyhorse_edit",
      outputLength: "video",
      modes: [{ id: "v2v", label: "Edit video", roles: ["video", "image"], requireAny: ["video"] }],
    },
    input: HAPPYHORSE_EDIT_INPUT,
    wrap: happyhorseEditRequest,
  },
};

const ALIBABA_TTS_INPUT = z.object({
  text: z.string().min(1).describe("The text to speak"),
  voice: z.string().min(1).describe("System voice name or cloned/designed voice id"),
  format: AlibabaSpeechSynthesizerFormatSchema.default("mp3").describe("Audio output format"),
  sample_rate: AlibabaSpeechSynthesizerSampleRateSchema.optional().describe("Sample rate in Hz"),
  volume: z.number().int().min(0).max(100).optional().describe("Output volume, 0-100"),
  rate: z.number().min(0.5).max(2).optional().describe("Speaking speed, 0.5-2.0"),
  pitch: z.number().min(0.5).max(2).optional().describe("Pitch multiplier, 0.5-2.0"),
  instruction: z.string().optional().describe("Natural-language speaking instruction"),
  language_hints: z.array(z.string()).optional().describe("Language hint codes, e.g. [\"en\"]"),
  seed: z.number().int().min(0).max(65535).optional().describe("Seed for reproducible output"),
}) as unknown as AnyObject;

function alibabaTtsRequest(model: string, value: Value): Value {
  const input: Value = {
    text: value.text,
    voice: value.voice,
    ...(text(value.format) ? { format: value.format } : {}),
    ...(typeof value.sample_rate === "number" ? { sample_rate: value.sample_rate } : {}),
    ...(typeof value.volume === "number" ? { volume: value.volume } : {}),
    ...(typeof value.rate === "number" ? { rate: value.rate } : {}),
    ...(typeof value.pitch === "number" ? { pitch: value.pitch } : {}),
    ...(text(value.instruction) ? { instruction: value.instruction } : {}),
    ...(Array.isArray(value.language_hints) ? { language_hints: value.language_hints } : {}),
    ...(typeof value.seed === "number" ? { seed: value.seed } : {}),
  };
  return { model, input };
}

const ALIBABA_TTS_MODELS: Readonly<Record<string, Omit<ModelEntry, "id">>> = {
  "qwen-audio-3.1-tts-plus": {
    media: "audio",
    operations: ["speech"],
    title: "Qwen-Audio-3.1-TTS-Plus (Alibaba)",
    family: "Qwen-Audio-3.1-TTS-Plus",
    dialect: "plain",
    prompt: "text",
    defaults: { voice: "longanhuan_v3.1", format: "mp3" },
  },
  "qwen-audio-3.1-tts-flash": {
    media: "audio",
    operations: ["speech"],
    title: "Qwen-Audio-3.1-TTS-Flash (Alibaba)",
    family: "Qwen-Audio-3.1-TTS-Flash",
    dialect: "plain",
    prompt: "text",
    defaults: { voice: "Cherry", format: "mp3" },
  },
};

export function isAlibabaVideoModel(apiId: string): boolean {
  return Object.hasOwn(ALIBABA_VIDEO_MODELS, apiId);
}

export function isAlibabaTtsModel(apiId: string): boolean {
  return Object.hasOwn(ALIBABA_TTS_MODELS, apiId);
}

export function alibabaVideoWire(apiId: string): WireSpec | null {
  if (Object.hasOwn(ALIBABA_TTS_MODELS, apiId)) {
    return {
      input: ALIBABA_TTS_INPUT,
      fixed: {},
      wrap: (value) => alibabaTtsRequest(apiId, value),
      request: AlibabaSpeechSynthesizerRequestSchema,
    };
  }
  const model = Object.hasOwn(ALIBABA_VIDEO_MODELS, apiId) ? ALIBABA_VIDEO_MODELS[apiId] : undefined;
  if (!model) return null;
  return {
    input: model.input,
    fixed: {},
    wrap: model.wrap,
    request: AlibabaVideoSynthesisRequestSchema,
  };
}

export const ALIBABA_VIDEO_MODEL_ENTRIES: readonly ModelEntry[] = [
  ...Object.entries(ALIBABA_VIDEO_MODELS).map(([apiId, model]) => ({ id: `alibaba:${apiId}`, ...model.entry })),
  ...Object.entries(ALIBABA_TTS_MODELS).map(([apiId, entry]) => ({ id: `alibaba:${apiId}`, ...entry })),
];
