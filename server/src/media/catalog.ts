import { MiniMaxH3ReferenceClipDurationMs } from "@apicity/kie/zod";
import { ALIBABA_VIDEO_MODEL_ENTRIES } from "./alibaba.js";
import { GOOGLE_MODEL_ENTRIES } from "./google.js";
import { FLOW2API_MODEL_ENTRIES } from "./flow2api.js";
import { MACHGEN_DIALOGUE_SUFFIX, MACHGEN_GEMINI_UPSCALE, MACHGEN_RECAST, MACHGEN_TOPAZ_MODELS } from "./machgen.js";
import { OPENAI_IMAGE_MODEL_ENTRIES } from "./openai.js";
import { WAVESPEED_MODEL_ENTRIES } from "./wavespeed.js";
import { NUNCHUX_MODEL_ENTRIES } from "./nunchux.js";
import { H3_REFRAME_DESCRIPTION } from "./reframe-video.js";
import { SEED_AUDIO_15_DESCRIPTION } from "./seed-audio.js";
import type { InputLimit, InputRules, ItemParamSpec, ModeSpec, ModelEntry, Operation, PromptGuide, RefRole, RetiredModel } from "./types.js";

const SEEDANCE_MODES: readonly ModeSpec[] = [
  { id: "t2v", label: "Text to video", roles: [] },
  { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"], requireAny: ["first_frame", "last_frame"] },
  { id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] },
];

const KIE_SEEDANCE_26_MODES: readonly ModeSpec[] = [
  { id: "t2v", label: "Text to video", roles: [] },
  { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"], requireAny: ["first_frame", "last_frame"], defaults: { aspect_ratio: "adaptive" } },
  { id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"], defaults: { omni_reference_task_type: "reference" } },
  { id: "v2v", label: "Edit video", roles: ["video", "image", "audio"], requireAny: ["video"], fixed: { omni_reference_task_type: "edit", aspect_ratio: "adaptive", duration: -1 } },
  { id: "extend", label: "Extend video", roles: ["video", "image", "audio"], requireAny: ["video"], fixed: { omni_reference_task_type: "extend", aspect_ratio: "adaptive" } },
];

const KIE_SEEDANCE_26_CLIPS: InputRules = {
  refDurationMs: {
    video: { minimum: 2_000, maximum: 30_000, maximumTotal: 30_000 },
    audio: { minimum: 2_000, maximum: 30_000, maximumTotal: 30_000 },
  },
};

const SEED_AUDIO_15_MODES: readonly ModeSpec[] = [
  { id: "t2a", label: "Text to audio", roles: [] },
  { id: "reference-voices", label: "Reference voices", roles: ["audio"], requireAny: ["audio"] },
  { id: "scene-image", label: "Scene image", roles: ["image"], requireAny: ["image"] },
];

const SEED_AUDIO_15_CLIPS: InputRules = {
  refDurationMs: {
    audio: { minimum: 2_000, maximum: 30_000, maximumTotal: 180_000 },
  },
};

const KIE_SEEDANCE_26: Omit<ModelEntry, "id"> = {
  media: "video",
  operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video", "extend_video"],
  guide: "seedance25",
  dialect: "seedance",
  modes: KIE_SEEDANCE_26_MODES,
  defaults: { resolution: "1080p", generate_audio: true },
  pinnedDefaults: ["resolution"],
  rules: KIE_SEEDANCE_26_CLIPS,
  inputLimits: [{ kind: "requires", role: "last_frame", requires: "first_frame", message: "A last frame needs a first frame" }],
};

const FRAME_MODES: readonly ModeSpec[] = [
  { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"] },
];

const H3_MAX_REFERENCE_MODES: readonly ModeSpec[] = [
  { id: "default", label: "References", roles: ["image", "video", "audio", "first_frame", "last_frame"], requireAny: ["image", "video", "audio"] },
];

const FLUX_3_MAX_DEFAULTS: Record<string, unknown> = {
  aspect_ratio: "auto",
  duration: 5,
  generate_audio: true,
  resolution: "720p",
  reasoning_level: "high",
};

const FAL_SEEDANCE_REFERENCE_MODES: readonly ModeSpec[] = [
  { id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] },
  { id: "v2v", label: "Edit video", roles: ["video", "image", "audio"], requireAny: ["video"], fixed: { task: "editing", aspect_ratio: "auto", duration: "auto" } },
  { id: "extend", label: "Extend video", roles: ["video", "image", "audio"], requireAny: ["video"], fixed: { task: "extension", aspect_ratio: "auto" } },
];

const HAPPYWAN_MODES: readonly ModeSpec[] = [
  { id: "t2v", label: "Text to video", roles: [] },
  { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"], requireAny: ["first_frame", "last_frame"] },
  { id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] },
  { id: "v2v", label: "Edit video", roles: ["video", "image", "audio"], requireAny: ["video"], fixed: { reference_task_type: "edit", aspect_ratio: "adaptive", duration: -1 } },
  { id: "extend", label: "Extend video", roles: ["video", "image", "audio"], requireAny: ["video"], fixed: { reference_task_type: "extend", aspect_ratio: "adaptive" } },
];

const HAPPYWAN_CLIPS: InputRules = {
  refDurationMs: {
    video: { minimum: 2_000, maximum: 45_000, maximumTotal: 45_000 },
    audio: { minimum: 2_000, maximum: 45_000, maximumTotal: 45_000 },
  },
};

const MUSE_2_CLIPS: InputRules = {
  refDurationMs: {
    video: { minimum: 4_000, maximum: 30_000, maximumTotal: 30_000 },
  },
};

const KIE_MUSE_2_MODES: readonly ModeSpec[] = [
  { id: "t2v", label: "Text to video", roles: [] },
  { id: "i2v", label: "Image to video", roles: ["first_frame"], requireAny: ["first_frame"] },
  { id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] },
  { id: "v2v", label: "Edit video", roles: ["video", "image", "audio"], requireAny: ["video"] },
  { id: "extend", label: "Continue video", roles: ["video", "image", "audio"], requireAny: ["video"] },
];

const KIE_MUSE_2_CLIPS: InputRules = {
  refDurationMs: {
    video: { minimum: 0, maximum: 30_000, maximumTotal: 30_000 },
  },
};

const PIXVERSE_V7_CLIPS: InputRules = {
  refDurationMs: {
    video: { minimum: 3_000, maximum: 30_000, maximumTotal: 30_000 },
    audio: { minimum: 3_000, maximum: 30_000, maximumTotal: 30_000 },
  },
};

const PIXVERSE_V7_R2V_MODES: readonly ModeSpec[] = [
  { id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video"] },
];

const FLUX_31_VIDEO_DEFAULTS: Record<string, unknown> = { resolution: "1080p", duration: 12 };
const FLUX_31_VIDEO_PINNED = ["resolution"] as const;
const FLUX_31_VIDEO_LIMITS: readonly InputLimit[] = [{
  kind: "max",
  roles: [{ role: "image" }, { role: "video" }, { role: "audio" }],
  max: 8,
  message: "Reference images, videos and audio together can't exceed 8 files",
}];
const FLUX_31_VIDEO_R2V_MODES: readonly ModeSpec[] = [
  { id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] },
];

const FRAME_OR_LAST_MODES: readonly ModeSpec[] = [
  { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"], requireAny: ["first_frame", "last_frame"] },
];

const FAL_HAPPYWAN_R2V_MODES: readonly ModeSpec[] = [
  { id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] },
];

function falHappyWanEntries(prefix: string, family: string, extra: Partial<ModelEntry> = {}): ModelEntry[] {
  return [
    { id: `fal:${prefix}/text-to-video`, family, media: "video", operations: ["text_to_video"], ...extra },
    { id: `fal:${prefix}/image-to-video`, family, media: "video", operations: ["image_to_video"], dialect: "strip_frames", modes: FRAME_OR_LAST_MODES, ...extra },
    { id: `fal:${prefix}/reference-to-video`, family, media: "video", operations: ["reference_to_video"], dialect: "happywan", modes: FAL_HAPPYWAN_R2V_MODES, rules: HAPPYWAN_CLIPS, ...extra },
    { id: `fal:${prefix}/edit-video`, family, media: "video", operations: ["edit_video"], dialect: "happywan", refs: { video: ["video_url", "reference_video_urls"] }, rules: HAPPYWAN_CLIPS, outputLength: "video", ...extra },
    { id: `fal:${prefix}/extend-video`, family, media: "video", operations: ["extend_video"], dialect: "happywan", refs: { video: ["video_url", "reference_video_urls"] }, rules: HAPPYWAN_CLIPS, ...extra },
  ];
}

function falSeedance26Entries(prefix: string, family: string, extra: Partial<ModelEntry> = {}): ModelEntry[] {
  const shared = { family, media: "video", guide: "seedance25", dialect: "seedance", ...extra } as const;
  return [
    { id: `fal:${prefix}/text-to-video`, operations: ["text_to_video"], ...shared },
    { id: `fal:${prefix}/image-to-video`, operations: ["image_to_video"], refs: { first_frame: "image_url" }, modes: FRAME_MODES, ...shared },
    { id: `fal:${prefix}/reference-to-video`, operations: ["reference_to_video", "edit_video", "extend_video"], modes: FAL_SEEDANCE_REFERENCE_MODES, ...shared },
  ];
}

const GEMINI_OMNI_12_MODES: readonly ModeSpec[] = [
  { id: "t2v", label: "Text to video", roles: [] },
  { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"], requireAny: ["first_frame"], defaults: { duration: 10 } },
  { id: "r2v", label: "References", roles: ["image"], requireAny: ["image"] },
  { id: "v2v", label: "Edit video", roles: ["video", "image"], requireAny: ["video"], defaults: { aspect_ratio: "auto" }, omit: ["duration"] },
];

const GEMINI_OMNI_QUOTA: InputLimit = {
  kind: "max",
  roles: [{ role: "image" }, { role: "video", weight: 2 }],
  max: 7,
  message: "Images plus two per video can't exceed 7",
};

const KEEP_1080P_DEFAULT = { defaults: { resolution: "1080p" }, pinnedDefaults: ["resolution"] } as const;
const KEEP_1080P_UPPER_DEFAULT = { defaults: { resolution: "1080P" }, pinnedDefaults: ["resolution"] } as const;
const KIE_KLING_45_DEFAULTS = { defaults: { resolution: "1080p", duration: 12 }, pinnedDefaults: ["resolution", "duration"] } as const;

const KIE_VEO_RETIRED: RetiredModel = { by: "Kie", on: "2026-12-09", replacement: "kie:veo3_lite" };

const KLING_40_LONG_IMAGE_MODES: readonly ModeSpec[] = [
  { id: "ecommerce", label: "Product page", roles: ["image"], requireAny: ["image"], fixed: { skill: "ecommerce" } },
  { id: "webpage", label: "Webpage", roles: [], fixed: { skill: "webpage" } },
];

const KLING_40_FLASH_REFERENCE_CLIPS: InputRules = {
  refDurationMs: { video: { minimum: 0, maximum: 20_000, maximumTotal: 20_000 } },
};

const FAL_KLING_40_FLASH_CLIPS: InputRules = {
  refDurationMs: { video: { minimum: 3_000, maximum: 20_000, maximumTotal: 20_000 } },
};

const XAI_MODES: readonly ModeSpec[] = [
  { id: "i2v", label: "Image to video", roles: ["first_frame"] },
  { id: "r2v", label: "References", roles: ["image"], defaults: { duration: 10, resolution: "720p" }, controlLimits: { duration: { maximum: 10 } } },
  { id: "v2v", label: "Edit video", roles: ["video"], requireAny: ["video"] },
];

const XAI_15_MODES: readonly ModeSpec[] = [
  { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame", "keyframe"] },
  { id: "r2v", label: "References", roles: ["image"], defaults: { duration: 10, resolution: "720p" } },
  XAI_MODES[2]!,
];

const XAI_LITE_MODES: readonly ModeSpec[] = [XAI_MODES[0]!];

const GROK_PREVIEW_MODES: readonly ModeSpec[] = [
  { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame", "image", "keyframe"], requireAny: ["image"] },
  { id: "loop", label: "Loop", roles: ["loop", "image", "keyframe"], requireAny: ["loop"] },
];

const GROK_1080P_ONE_IMAGE: InputLimit = {
  kind: "max",
  roles: [{ role: "image" }],
  max: 1,
  when: { option: "resolution", equals: "1080p" },
  message: "1080p takes one reference image",
};

const XAI_KEYFRAME_TIME: ItemParamSpec = {
  name: "timestamp_s",
  label: "Time",
  valueType: "number",
  minimum: 0,
  exclusiveMinimum: true,
  unit: "s",
  computedDefault: "even_seconds",
};

const GROK_KEYFRAME_TIME: ItemParamSpec = {
  name: "timestamp_s",
  label: "Time",
  valueType: "number",
  minimum: 0,
  exclusiveMinimum: true,
  unit: "s",
  computedDefault: "even_seconds",
  legacyOptions: ["keyframe_1_seconds", "keyframe_2_seconds", "keyframe_3_seconds", "keyframe_4_seconds"],
};

const MACHGEN_FRAMES: ModeSpec = { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"], requireAny: ["first_frame"] };
const MACHGEN_FRAME_OR_LAST: ModeSpec = { ...MACHGEN_FRAMES, requireAny: ["first_frame", "last_frame"] };
const MACHGEN_FIRST_FRAME: ModeSpec = { ...MACHGEN_FRAMES, roles: ["first_frame"] };
const MACHGEN_MEDIA: readonly RefRole[] = ["image", "video", "audio"];
const MACHGEN_IMAGES: readonly RefRole[] = ["image"];

interface MachGenTasks {
  text?: boolean;
  frames?: ModeSpec;
  references?: readonly RefRole[];
  requireAny?: readonly RefRole[];
  referenceDefaults?: Record<string, unknown>;
  referenceControlLimits?: ModeSpec["controlLimits"];
}

function machgenOperations({ text = true, frames, references }: MachGenTasks): Operation[] {
  return [
    ...(text ? ["text_to_video" as const] : []),
    ...(frames ? ["image_to_video" as const] : []),
    ...(references ? ["reference_to_video" as const] : []),
  ];
}

function machgenReferenceMode({ references, requireAny = references, referenceDefaults, referenceControlLimits }: MachGenTasks): ModeSpec[] {
  if (!references) return [];
  return [{
    id: "r2v",
    label: "References",
    roles: references,
    ...(requireAny ? { requireAny } : {}),
    ...(referenceDefaults ? { defaults: referenceDefaults } : {}),
    ...(referenceControlLimits ? { controlLimits: referenceControlLimits } : {}),
  }];
}

function machgenModes(tasks: MachGenTasks): readonly ModeSpec[] | undefined {
  const { text = true, frames, references } = tasks;
  const modes: ModeSpec[] = [
    ...(text ? [{ id: "t2v", label: "Text to video", roles: [] }] : []),
    ...(frames ? [frames] : []),
    ...machgenReferenceMode(tasks),
  ];
  return modes.length === 1 && !references ? undefined : modes;
}

const FAL_H3_MAX_SOURCE_VIDEO: InputRules = { maxVideoRefBytes: 50 * 1024 * 1024 };
const FAL_H3_MAX_REFERENCES: InputRules = { refDurationMs: { video: { minimum: 2000, maximum: 15000, maximumTotal: 15000, measured: true } } };

function machgenClips(maximumSeconds: number): InputRules {
  const window = { minimum: 2000, maximum: maximumSeconds * 1000, maximumTotal: maximumSeconds * 1000 };
  return { refDurationMs: { video: window, audio: window } };
}

function machgenModel(apiId: string, title: string, tasks: MachGenTasks, extra: Partial<ModelEntry> = {}): ModelEntry {
  const modes = machgenModes(tasks);
  return {
    id: `machgen:${apiId}`,
    media: "video",
    operations: machgenOperations(tasks),
    title: `${title} (MachGen)`,
    dialect: "natural_strip_frames",
    ...(modes ? { modes } : {}),
    ...extra,
  };
}

function machgenImage(apiId: string, title: string, guide?: PromptGuide): ModelEntry {
  return {
    id: `machgen:${apiId}`,
    media: "image",
    operations: ["text_to_image", "edit_image"],
    title: `${title} (MachGen)`,
    ...(guide ? { guide } : {}),
    dialect: "natural",
  };
}

const MACHGEN_REFERENCE_MEDIA: MachGenTasks = { frames: MACHGEN_FRAMES, references: MACHGEN_MEDIA };
const MACHGEN_SEEDANCE_20: MachGenTasks = { ...MACHGEN_REFERENCE_MEDIA, requireAny: ["image", "video"] };
const MACHGEN_IMAGE_REFERENCES: MachGenTasks = { frames: MACHGEN_FIRST_FRAME, references: MACHGEN_IMAGES };
const MACHGEN_VIDU_Q3: MachGenTasks = { frames: MACHGEN_FRAMES, references: MACHGEN_IMAGES };

const SPEAKER = "Speaker 1";

function kieGeminiClassicTts(id: string, title: string): ModelEntry {
  return {
    id,
    media: "audio",
    operations: ["speech"],
    title,
    prompt: "dialogue_turns.0.text",
    aliases: {
      voice: "speakers.0.voice_name",
      accent: "speakers.0.accent",
      style: "speakers.0.style",
      pace: "speakers.0.pace",
    },
    defaults: {
      speakers: [{ speaker_id: SPEAKER, voice_name: "Kore", accent: "Neutral" }],
      dialogue_turns: [{ speaker_id: SPEAKER }],
    },
  };
}

function kieGemini38Tts(id: string, title: string): ModelEntry {
  return {
    id,
    media: "audio",
    operations: ["speech"],
    title,
    prompt: "dialogue_turns.0.text",
    aliases: { voice: "speakers.0.voice_name", style: "dialogue_turns.0.style" },
    defaults: {
      speakers: [{ speaker_id: SPEAKER, voice_name: "Fola" }],
      dialogue_turns: [{ speaker_id: SPEAKER }],
    },
  };
}

function machgenSpeech(apiId: string, title: string): ModelEntry[] {
  return [
    { id: `machgen:${apiId}`, media: "audio", operations: ["speech"], title: `${title} (MachGen)` },
    { id: `machgen:${apiId}${MACHGEN_DIALOGUE_SUFFIX}`, media: "audio", operations: ["dialogue"], title: `${title} Dialogue (MachGen)` },
  ];
}

function kieElevenLabsTts(id: string, title: string): ModelEntry {
  return { id, media: "audio", operations: ["speech"], title, defaults: { voice: "Rachel" } };
}

export const MODEL_ENTRIES: readonly ModelEntry[] = [
  { id: "kie:nano-banana-3", media: "image", operations: ["text_to_image", "edit_image"], guide: "nano_banana", dialect: "natural_numbered", defaults: { aspect_ratio: "9:16", resolution: "2K" }, pinnedDefaults: ["aspect_ratio", "resolution"] },
  { id: "kie:nano-banana-2-1", media: "image", operations: ["text_to_image", "edit_image"], dialect: "natural_numbered", defaults: { aspect_ratio: "9:16", resolution: "2K", output_format: "jpg" } },
  { id: "kie:flux-3/klein-text-to-image", media: "image", operations: ["text_to_image"], dialect: "natural", defaults: { resolution: "1K" } },
  { id: "kie:flux-3/klein-edit-image", media: "image", operations: ["edit_image"], dialect: "natural", defaults: { resolution: "1K" } },
  { id: "kie:nano-banana-pro", media: "image", operations: ["text_to_image", "edit_image"], guide: "nano_banana", dialect: "natural" },
  { id: "kie:gpt-image-2-5-flare-text-to-image", media: "image", operations: ["text_to_image"], guide: "gpt_image", dialect: "natural", defaults: { resolution: "2K" } },
  { id: "kie:gpt-image-2-5-flare-image-to-image", media: "image", operations: ["edit_image"], guide: "gpt_image", dialect: "natural", defaults: { resolution: "2K" } },
  { id: "kie:gpt-image-2-5-sunburst-text-to-image", media: "image", operations: ["text_to_image"], guide: "gpt_image", dialect: "natural", defaults: { resolution: "2K" } },
  { id: "kie:gpt-image-2-5-sunburst-image-to-image", media: "image", operations: ["edit_image"], guide: "gpt_image", dialect: "natural", defaults: { resolution: "2K" } },
  { id: "kie:gpt-image-2-6/sunburst-text-to-image", media: "image", operations: ["text_to_image"], guide: "gpt_image_26" },
  { id: "kie:gpt-image-2-6/sunburst-image-to-image", media: "image", operations: ["edit_image"], guide: "gpt_image_26", dialect: "natural" },
  { id: "kie:gpt-image-2-6/flare-text-to-image", media: "image", operations: ["text_to_image"], guide: "gpt_image_26" },
  { id: "kie:gpt-image-2-6/flare-image-to-image", media: "image", operations: ["edit_image"], guide: "gpt_image_26", dialect: "natural" },
  { id: "kie:gpt-image-2-6/economy-text-to-image", media: "image", operations: ["text_to_image"], guide: "gpt_image_26" },
  { id: "kie:gpt-image-2-6/economy-image-to-image", media: "image", operations: ["edit_image"], guide: "gpt_image_26", dialect: "natural" },
  { id: "kie:kling-4-0/image", media: "image", operations: ["text_to_image", "edit_image"], dialect: "kling4" },
  { id: "kie:grok-imagine-image-2-0/image-edit", media: "image", operations: ["edit_image"], guide: "grok_image", dialect: "natural" },
  { id: "kie:gpt-image-2-image-to-image", media: "image", operations: ["edit_image"], title: "GPT Image 2 Edit", dialect: "natural", hidden: true },
  { id: "kie:seedream/5-pro-image-to-image", media: "image", operations: ["edit_image"], dialect: "natural", hidden: true },
  { id: "kie:grok-imagine/text-to-image", media: "image", operations: ["text_to_image"], guide: "grok_image" },
  { id: "kie:grok-imagine/image-to-image", media: "image", operations: ["edit_image"], guide: "grok_image", dialect: "natural" },
  { id: "xai:grok-imagine-image-2.0", media: "image", operations: ["text_to_image", "edit_image"], guide: "grok_image", title: "Grok Imagine Image 2.0 (xAI)", dialect: "natural" },
  { id: "fal:microsoft/mai-image-2.7/text-to-image", family: "MAI Image 2.7", media: "image", operations: ["text_to_image"] },
  { id: "fal:microsoft/mai-image-2.7/edit", family: "MAI Image 2.7", media: "image", operations: ["edit_image"], dialect: "natural" },
  { id: "fal:microsoft/mai-image-2.7/flash/text-to-image", family: "MAI Image 2.7 Flash", media: "image", operations: ["text_to_image"] },
  { id: "fal:microsoft/mai-image-2.7/flash/edit", family: "MAI Image 2.7 Flash", media: "image", operations: ["edit_image"], dialect: "natural" },
  { id: "fal:krea/v3/text-to-image", media: "image", operations: ["text_to_image"], title: "Krea 3" },
  { id: "fal:krea/v3/edit", media: "image", operations: ["edit_image"], title: "Krea 3 Edit", dialect: "natural" },
  { id: "fal:openai/gpt-image-2.6/sunburst/text-to-image", media: "image", operations: ["text_to_image"], guide: "gpt_image_26" },
  { id: "fal:openai/gpt-image-2.6/sunburst/edit", media: "image", operations: ["edit_image"], guide: "gpt_image_26", dialect: "natural" },
  { id: "fal:openai/gpt-image-2.6/flare/text-to-image", media: "image", operations: ["text_to_image"], guide: "gpt_image_26" },
  { id: "fal:openai/gpt-image-2.6/flare/edit", media: "image", operations: ["edit_image"], guide: "gpt_image_26", dialect: "natural" },
  { id: "fal:openai/gpt-image-2", media: "image", operations: ["text_to_image"], guide: "gpt_image", title: "GPT Image 2", hidden: true },
  { id: "fal:openai/gpt-image-2/edit", media: "image", operations: ["edit_image"], guide: "gpt_image", title: "GPT Image 2 Edit", dialect: "natural", hidden: true },
  { id: "kie:qwen2/image-edit", media: "image", operations: ["edit_image"], dialect: "natural" },
  { id: "kie:qwen3/image-to-image", media: "image", operations: ["edit_image"], dialect: "natural" },
  { id: "kie:qwen2-1/text-to-image", media: "image", operations: ["text_to_image"], dialect: "natural" },
  { id: "kie:qwen2-1/image-to-image", media: "image", operations: ["edit_image"], dialect: "natural" },
  { id: "kie:seedream/5-lite-text-to-image", media: "image", operations: ["text_to_image"] },
  { id: "kie:seedream/5-lite-image-to-image", media: "image", operations: ["edit_image"], dialect: "natural" },
  { id: "kie:seedream/5-flash-text-to-image", media: "image", operations: ["text_to_image"] },
  { id: "kie:seedream/5-flash-image-to-image", media: "image", operations: ["edit_image"] },
  { id: "kie:seedream/5-flash-layer-decomposition", media: "image", operations: ["layer_image"], hidden: true },
  { id: "kie:seedream/5-5-text-to-image", media: "image", operations: ["text_to_image"] },
  { id: "kie:seedream/5-5-image-to-image", media: "image", operations: ["edit_image"], dialect: "natural" },
  { id: "kie:seedream/5-5-layer-decomposition", media: "image", operations: ["layer_image"], hidden: true },
  { id: "kie:minimax-h3/text-to-image", media: "image", operations: ["text_to_image"] },
  { id: "kie:minimax-h3/image-edit", media: "image", operations: ["edit_image"], dialect: "minimax_picture" },
  { id: "kie:muse/image-2-0", family: "Muse Image 2", media: "image", operations: ["text_to_image", "edit_image"], dialect: "muse_kie" },
  { id: "kie:kie/image-upscale", media: "image", operations: ["edit_image"] },
  { id: "kie:nano-banana-3-upscale", family: "Nano Banana 3 Upscale", media: "image", operations: ["edit_image"], title: "Nano Banana 3 Upscale (Kie)", defaults: { resolution: "2K" }, pinnedDefaults: ["resolution"] },
  { id: "alibaba:qwen-image-2.0-pro", media: "image", operations: ["text_to_image"], title: "Qwen Image 2.0 Pro (Alibaba)" },
  { id: "alibaba:qwen-image-edit-plus", media: "image", operations: ["edit_image"], title: "Qwen Image Edit Plus (Alibaba)" },
  { id: "fal:fal-ai/nano-banana", media: "image", operations: ["text_to_image"], guide: "nano_banana", hidden: true },
  { id: "fal:fal-ai/nano-banana/edit", media: "image", operations: ["edit_image"], guide: "nano_banana", hidden: true },
  { id: "fal:fal-ai/nano-banana-2", media: "image", operations: ["text_to_image"], guide: "nano_banana", hidden: true },
  { id: "fal:fal-ai/nano-banana-2/edit", media: "image", operations: ["edit_image"], guide: "nano_banana", hidden: true },
  { id: "fal:google/nano-banana-2-lite", media: "image", operations: ["text_to_image"], guide: "nano_banana", hidden: true },
  { id: "fal:google/nano-banana-lite/edit", media: "image", operations: ["edit_image"], guide: "nano_banana", hidden: true },
  { id: "fal:fal-ai/nano-banana-pro", media: "image", operations: ["text_to_image"], guide: "nano_banana", hidden: true },
  { id: "fal:fal-ai/nano-banana-pro/edit", media: "image", operations: ["edit_image"], guide: "nano_banana", hidden: true },
  { id: "fal:google/nano-banana-3", media: "image", operations: ["text_to_image"], guide: "nano_banana", hidden: true },
  { id: "fal:google/nano-banana-3/edit", media: "image", operations: ["edit_image"], guide: "nano_banana", hidden: true },
  { id: "fal:google/nano-banana-2.1", media: "image", operations: ["text_to_image"], guide: "nano_banana", hidden: true },
  { id: "fal:google/nano-banana-2.1/edit", media: "image", operations: ["edit_image"], guide: "nano_banana", hidden: true },
  { id: "fal:fal-ai/bytedance/seedream/v5/lite/text-to-image", media: "image", operations: ["text_to_image"], hidden: true },
  { id: "fal:fal-ai/bytedance/seedream/v5/lite/edit", media: "image", operations: ["edit_image"], hidden: true },
  { id: "fal:xai/grok-imagine-image", media: "image", operations: ["text_to_image"], guide: "grok_image", hidden: true },
  { id: "fal:xai/grok-imagine-image/edit", media: "image", operations: ["edit_image"], guide: "grok_image", hidden: true },
  { id: "fal:fal-ai/qwen-image", media: "image", operations: ["text_to_image"], hidden: true },
  { id: "fal:fal-ai/qwen-image-edit", media: "image", operations: ["edit_image"], hidden: true },
  { id: "fal:alibaba/qwen-image-3/edit", media: "image", operations: ["edit_image"] },
  { id: "fal:fal-ai/wan/v2.7/edit", media: "image", operations: ["edit_image"], rules: { maxPromptChars: 2000 }, hidden: true },
  { id: "fal:bria/fibo-edit-1.5/product-holding", media: "image", operations: ["edit_image"], prompt: "instruction", refs: { image: ["person_image_url", "product_image_urls"] } },
  { id: "fal:bria/fibo-edit-1.5/virtual-try-on", media: "image", operations: ["edit_image"], prompt: "instruction", refs: { image: ["person_image_url", "garment_image_urls"] } },
  { id: "fal:recraft/v4.1/flash/text-to-image", media: "image", operations: ["text_to_image"] },
  { id: "fal:bytedance/seedream/v5/flash/text-to-image", family: "Seedream 5 Flash", media: "image", operations: ["text_to_image"] },
  { id: "fal:bytedance/seedream/v5/flash/edit", family: "Seedream 5 Flash", media: "image", operations: ["edit_image"] },
  { id: "fal:bytedance/seedream/v5/flash/layerize", family: "Seedream 5 Flash Layers", media: "image", operations: ["layer_image"], hidden: true },
  { id: "fal:bytedance/seedream/v5.5/text-to-image", family: "Seedream 5.5", media: "image", operations: ["text_to_image"] },
  { id: "fal:bytedance/seedream/v5.5/edit", family: "Seedream 5.5", media: "image", operations: ["edit_image"], dialect: "natural" },
  { id: "fal:kling/v4/text-to-image", family: "Kling 4.0 Image", media: "image", operations: ["text_to_image"] },
  { id: "fal:kling/v4/image-to-image", family: "Kling 4.0 Image", media: "image", operations: ["edit_image"], dialect: "seedance" },
  { id: "fal:kling/v4/long-image", title: "Kling 4.0 Long Image", family: "Kling 4.0 Long Image", media: "image", operations: ["text_to_image", "edit_image"], dialect: "seedance", modes: KLING_40_LONG_IMAGE_MODES },
  { id: "fal:ideogram/v4.5", media: "image", operations: ["text_to_image"] },
  { id: "fal:ideogram/v4.5/edit", media: "image", operations: ["edit_image"], refs: { image: ["image_url", "reference_image_urls"] } },
  { id: "fal:blackforestlabs/flux-3/text-to-image", media: "image", operations: ["text_to_image"] },
  { id: "fal:blackforestlabs/flux-3/edit-image", media: "image", operations: ["edit_image"] },
  { id: "fal:blackforestlabs/flux-3.1/text-to-image", media: "image", operations: ["text_to_image"] },
  { id: "fal:blackforestlabs/flux-3.1/edit-image", media: "image", operations: ["edit_image"] },
  { id: "fal:blackforestlabs/flux-3.1/fast/text-to-image", media: "image", operations: ["text_to_image"] },
  { id: "fal:blackforestlabs/flux-3.1/fast/edit-image", media: "image", operations: ["edit_image"] },
  { id: "fal:bria/fibo-2/generate", media: "image", operations: ["text_to_image"] },
  { id: "fal:bria/fibo-2/edit", media: "image", operations: ["edit_image"], prompt: "instruction" },
  { id: "fal:fal-ai/flux-2-flex", media: "image", operations: ["text_to_image"] },
  { id: "fal:bria/guided-remove-background", media: "image", operations: ["edit_image"] },
  { id: "fal:bria/fibo-edit-1.5/expand", media: "image", operations: ["edit_image"] },
  { id: "fal:fal-ai/marigold-v2", media: "image", operations: ["edit_image"] },
  { id: "fal:meta/muse-image/text-to-image", family: "Muse Image", media: "image", operations: ["text_to_image"] },
  { id: "fal:meta/muse-image/edit", family: "Muse Image", media: "image", operations: ["edit_image"], dialect: "natural" },
  machgenImage("GPT-Image-2.5-Sunburst", "GPT Image 2.5 Sunburst", "gpt_image"),
  machgenImage("GPT-Image-2.5-Flare", "GPT Image 2.5 Flare", "gpt_image"),
  machgenImage("GPT-Image-2.6-Sunburst", "GPT Image 2.6 Sunburst", "gpt_image_26"),
  machgenImage("GPT-Image-2.6-Flare", "GPT Image 2.6 Flare", "gpt_image_26"),
  machgenImage("GPT-Image-2", "GPT Image 2", "gpt_image"),
  machgenImage("Nano-Banana-2.1", "Nano Banana 2.1", "nano_banana"),
  machgenImage("Nano-Banana-2", "Nano Banana 2", "nano_banana"),
  machgenImage("Seedream-5.5", "Seedream 5.5"),
  machgenImage("MAI-Image-2.7", "MAI Image 2.7"),
  machgenImage("MAI-Image-2.7-Flash", "MAI Image 2.7 Flash"),
  machgenImage("Muse-Image-2.0", "Muse Image 2"),

  {
    id: "kie:bytedance/seedance-2-5",
    media: "video",
    operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video"],
    guide: "seedance25",
    dialect: "seedance",
    modes: [...SEEDANCE_MODES, { id: "v2v", label: "Edit video", roles: ["video", "image", "audio"], requireAny: ["video"], fixed: { aspect_ratio: "adaptive", duration: -1 } }],
    defaults: { resolution: "1080p", aspect_ratio: "9:16", duration: 12, output_format: "mp4", generate_audio: true },
    pinnedDefaults: ["resolution"],
    frameOptions: { aspect_ratio: "adaptive" },
    inputLimits: [{ kind: "requires", role: "last_frame", requires: "first_frame", message: "A last frame needs a first frame" }],
  },
  {
    id: "kie:bytedance/seedance-2-5-draft",
    media: "video",
    operations: ["upscale_video"],
    title: "Seedance 2.5 Draft Complete",
    description: "Render the 1080p final of a Seedance 2.5 draft: a 480p kie:bytedance/seedance-2-5 run with draft on. Pass that run's Kie task id as draft_task_id.",
    defaults: { resolution: "1080p" },
  },
  { id: "kie:grok-imagine/image-to-video", family: "Grok Imagine Video", media: "video", operations: ["image_to_video"], guide: "grok_imagine", inputLimits: [GROK_1080P_ONE_IMAGE] },
  { id: "kie:grok-imagine/text-to-video", family: "Grok Imagine Video", media: "video", operations: ["text_to_video"], guide: "grok_imagine", defaults: { duration: 6, resolution: "480p" } },
  { id: "kie:grok-imagine-video-1-5-preview", media: "video", operations: ["image_to_video"], title: "Grok Imagine Video 1.5 Preview (Kie)", guide: "grok_imagine", dialect: "natural_strip_frames", modes: GROK_PREVIEW_MODES, itemParams: { keyframe: [GROK_KEYFRAME_TIME] }, inputLimits: [GROK_1080P_ONE_IMAGE] },
  { id: "kie:grok-imagine/extend", family: "Grok Imagine Video", media: "video", operations: ["extend_video"], hidden: true },
  { id: "kie:grok-imagine/upscale", media: "video", operations: ["upscale_video"], hidden: true },
  { id: "kie:topaz/video-upscale", media: "video", operations: ["upscale_video"], title: "Topaz Video Upscale (Kie)" },
  { id: "kie:video/upscale", media: "video", operations: ["upscale_video"], outputLength: "video" },
  { id: "kie:kling-3.0-omni/text-to-video", media: "video", operations: ["text_to_video"], guide: "kling30", dialect: "natural", defaults: { customize_multi_shots: false } },
  { id: "kie:kling-3.0-omni/image-to-video", media: "video", operations: ["image_to_video"], guide: "kling30", dialect: "natural", defaults: { aspect_ratio: "auto" }, pinnedDefaults: ["aspect_ratio"] },
  { id: "kie:kling-3.0-omni/reference-to-video", media: "video", operations: ["reference_to_video"], guide: "kling30", dialect: "natural", defaults: { audio: false } },
  {
    id: "kie:kling-3.0-omni/transformation",
    family: "Kling 3.0 Omni",
    media: "video",
    operations: ["edit_video"],
    guide: "kling30",
    dialect: "natural",
    modes: [
      { id: "v2v", label: "Edit video", roles: ["video"], requireAny: ["video"], defaults: { aspect_ratio: "auto" } },
      { id: "v2v_refs", label: "Edit with references", roles: ["video", "image"], requireAny: ["video"] },
    ],
  },
  { id: "kie:kling-3.0/motion-control", media: "video", operations: ["motion_control"], guide: "kling30", dialect: "natural", defaults: { mode: "720p" }, outputLength: "video" },
  { id: "kie:kling-4.0/reference-to-video", media: "video", operations: ["reference_to_video"], dialect: "kling4", defaults: { resolution: "1080p" }, pinnedDefaults: ["resolution"] },
  { id: "kie:kling-4.0/keyframe-to-video", media: "video", operations: ["image_to_video"], dialect: "kling4_keyframes", refs: { image: "keyframe_urls" }, defaults: { resolution: "1080p" }, pinnedDefaults: ["resolution"], inputLimits: [{ kind: "max", roles: [{ role: "first_frame" }, { role: "image" }, { role: "last_frame" }], max: { option: "duration", offset: 1, cap: 10 }, message: "Frames and keyframes together can't exceed the duration plus one, 10 at most" }] },
  { id: "kie:kling-4.0/flash-reference-to-video", media: "video", operations: ["reference_to_video"], dialect: "kling4", rules: KLING_40_FLASH_REFERENCE_CLIPS },
  { id: "kie:kling-4.0/flash-keyframe-to-video", media: "video", operations: ["image_to_video"], dialect: "kling4_keyframes" },
  { id: "kie:kling-4.5-preview/text-to-video", family: "Kling 4.5 Preview", media: "video", operations: ["text_to_video"], ...KIE_KLING_45_DEFAULTS },
  { id: "kie:kling-4.5-preview/image-to-video", family: "Kling 4.5 Preview", media: "video", operations: ["image_to_video"], dialect: "strip_frames", modes: FRAME_MODES, ...KIE_KLING_45_DEFAULTS },
  { id: "kie:kling-4.5-preview/reference-to-video", family: "Kling 4.5 Preview", media: "video", operations: ["reference_to_video"], dialect: "kling4", ...KIE_KLING_45_DEFAULTS },
  { id: "kie:gemini-omni-video", media: "video", operations: ["image_to_video", "edit_video"], dialect: "natural_source_video", defaults: { duration: "8" }, modes: [{ id: "i2v", label: "Image to video", roles: ["image"] }, { id: "v2v", label: "Edit video", roles: ["video", "image"], requireAny: ["video"] }], refItem: { video: { start: 0, ends: 8 } }, inputLimits: [GEMINI_OMNI_QUOTA], aliases: { clip_start: "video_list.0.start", clip_end: "video_list.0.ends" } },
  { id: "kie:google/gemini-omni-flash-1-2", media: "video", operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video"], dialect: "gemini_omni", modes: GEMINI_OMNI_12_MODES, ...KEEP_1080P_DEFAULT, inputLimits: [GEMINI_OMNI_QUOTA] },
  {
    id: "kie:google/gemini-omni-flash-1-2-extend",
    media: "video",
    operations: ["extend_video"],
    dialect: "natural",
    description: "Add 3-10 s to the end of a 360p or 720p Gemini Omni 1.2 Flash video Kie generated in this book, at most 15 s long, or of an earlier extend of one. Pass that run's Kie task id as task_id; only the added seconds bill.",
  },
  {
    id: "kie:bytedance/seedance-2-5-flash",
    media: "video",
    operations: ["text_to_video", "image_to_video", "reference_to_video"],
    guide: "seedance25",
    dialect: "seedance",
    modes: SEEDANCE_MODES,
    frameOptions: { aspect_ratio: "adaptive" },
    inputLimits: [{ kind: "requires", role: "last_frame", requires: "first_frame", message: "A last frame needs a first frame" }],
  },
  { id: "kie:bytedance/seedance-2-6", ...KIE_SEEDANCE_26 },
  { id: "kie:bytedance/seedance-2-6-flash", ...KIE_SEEDANCE_26 },
  { id: "kie:ltx/2-5-fast-text-to-video", family: "LTX 2.5 Fast", media: "video", operations: ["text_to_video"], defaults: { resolution: "1080p" }, pinnedDefaults: ["resolution"] },
  { id: "kie:ltx/2-5-fast-image-to-video", family: "LTX 2.5 Fast", media: "video", operations: ["image_to_video"], refs: { first_frame: "image_url" }, dialect: "strip_frames", defaults: { resolution: "1080p" }, pinnedDefaults: ["resolution"] },
  { id: "kie:ltx/2-5-fast-audio-to-video", family: "LTX 2.5 Fast", media: "video", operations: ["lip_sync"], refs: { first_frame: "image_url", audio: "audio_url" }, dialect: "strip_frames", outputLength: "audio", defaults: { resolution: "1080p" }, pinnedDefaults: ["resolution"] },
  { id: "kie:ltx/2-5-pro-text-to-video", family: "LTX 2.5 Pro", media: "video", operations: ["text_to_video"] },
  { id: "kie:ltx/2-5-pro-image-to-video", family: "LTX 2.5 Pro", media: "video", operations: ["image_to_video"], refs: { first_frame: "image_url" }, dialect: "strip_frames" },
  { id: "kie:wan/3-0-video", media: "video", operations: ["text_to_video", "image_to_video", "reference_to_video"], dialect: "seedance", modes: SEEDANCE_MODES },
  { id: "kie:wan/3-0-video-prime", family: "Wan 3.0 Prime", media: "video", operations: ["text_to_video", "image_to_video", "reference_to_video"], dialect: "seedance", modes: SEEDANCE_MODES },
  { id: "kie:happywan/video", media: "video", operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video", "extend_video"], dialect: "happywan", modes: HAPPYWAN_MODES, rules: HAPPYWAN_CLIPS },
  { id: "kie:happywan/video-prime", family: "HappyWan Prime", media: "video", operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video", "extend_video"], dialect: "happywan", modes: HAPPYWAN_MODES, rules: HAPPYWAN_CLIPS, ...KEEP_1080P_UPPER_DEFAULT },
  {
    id: "kie:muse/video-2-0",
    family: "Muse Video 2",
    media: "video",
    operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video", "extend_video"],
    refs: { video: "reference_videos", audio: "reference_audios" },
    dialect: "muse_kie",
    modes: KIE_MUSE_2_MODES,
    rules: KIE_MUSE_2_CLIPS,
  },
  { id: "kie:magi-2/image-to-video", family: "MAGI-2", media: "video", operations: ["image_to_video"], dialect: "strip_frames", modes: FRAME_MODES },
  { id: "kie:magi-2/reference-to-video", family: "MAGI-2", media: "video", operations: ["reference_to_video"], dialect: "natural", modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] }], rules: KIE_SEEDANCE_26_CLIPS },
  { id: "kie:happyhorse-1-1/text-to-video", media: "video", operations: ["text_to_video"] },
  { id: "kie:happyhorse-1-1/image-to-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames" },
  { id: "kie:happyhorse-1-1/reference-to-video", media: "video", operations: ["reference_to_video"], dialect: "brackets" },
  { id: "kie:happyhorse/video-edit", family: "HappyHorse 1.0", media: "video", operations: ["edit_video"], dialect: "happyhorse_edit", outputLength: "video" },
  { id: "kie:minimax-h3/text-to-video", media: "video", operations: ["text_to_video"] },
  { id: "kie:minimax-h3/image-to-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames" },
  { id: "kie:minimax-h3/reference-to-video", media: "video", operations: ["reference_to_video"], dialect: "natural", rules: { refDurationMs: MiniMaxH3ReferenceClipDurationMs } },
  { id: "kie:volcengine/video-to-video-lip-sync", media: "video", operations: ["lip_sync"], outputLength: "audio" },
  { id: "kie:omnihuman-1-5", media: "video", operations: ["image_to_video", "lip_sync"], dialect: "natural", outputLength: "audio" },
  { id: "kie:omnihuman-2-0", media: "video", operations: ["image_to_video", "lip_sync"], dialect: "natural", defaults: { enable_watermark: false }, outputLength: "audio" },
  { id: "kie:kling/ai-avatar-standard", media: "video", operations: ["lip_sync"], dialect: "natural", outputLength: "audio" },
  { id: "kie:kling/ai-avatar-pro", media: "video", operations: ["lip_sync"], dialect: "natural", outputLength: "audio" },
  { id: "kie:infinitalk/from-audio", media: "video", operations: ["lip_sync"], dialect: "natural", outputLength: "audio" },
  { id: "kie:longcat/avatar-1-6", media: "video", operations: ["lip_sync"], dialect: "natural", outputLength: "audio" },
  { id: "kie:wan/2-2-a14b-speech-to-video-turbo", title: "Wan 2.2 Speech to Video", media: "video", operations: ["lip_sync"], dialect: "natural" },
  { id: "kie:vidu-q4/image-to-video", media: "video", operations: ["image_to_video"], dialect: "natural_kinds" },
  { id: "kie:vidu-q4/reference-to-video", media: "video", operations: ["reference_to_video"], dialect: "natural_kinds" },
  { id: "kie:pixverse-v6-max/text-to-video", media: "video", operations: ["text_to_video"], defaults: { quality: "1080p" } },
  { id: "kie:pixverse-v6-max/image-to-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames", defaults: { quality: "1080p" } },
  { id: "kie:pixverse-v7/text-to-video", family: "PixVerse V7", media: "video", operations: ["text_to_video"], defaults: { quality: "1080p" }, pinnedDefaults: ["quality"] },
  { id: "kie:pixverse-v7/image-to-video", family: "PixVerse V7", media: "video", operations: ["image_to_video"], refs: { first_frame: "image_urls" }, dialect: "strip_frames", defaults: { quality: "1080p" }, pinnedDefaults: ["quality"] },
  { id: "kie:pixverse-v7/reference-to-video", family: "PixVerse V7", media: "video", operations: ["reference_to_video"], dialect: "pixverse", modes: PIXVERSE_V7_R2V_MODES, rules: PIXVERSE_V7_CLIPS, defaults: { quality: "1080p" }, pinnedDefaults: ["quality"] },
  { id: "kie:veo3_lite", media: "video", operations: ["text_to_video", "image_to_video"], title: "Veo 3.1 Lite (Kie)" },
  { id: "kie:veo3", media: "video", operations: ["text_to_video", "image_to_video"], title: "Veo 3 (Kie)", retired: KIE_VEO_RETIRED },
  { id: "kie:veo3_fast", media: "video", operations: ["text_to_video", "image_to_video"], title: "Veo 3 Fast (Kie)", retired: KIE_VEO_RETIRED },
  { id: "xai:grok-imagine-video", media: "video", operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video"], guide: "grok_imagine", title: "Grok Imagine Video (xAI)", dialect: "natural", refs: { first_frame: "image", last_frame: null, audio: null }, modes: XAI_MODES, defaults: { resolution: "720p" }, pinnedDefaults: ["resolution"] },
  { id: "xai:grok-imagine-video-1.5", media: "video", operations: ["text_to_video", "image_to_video", "reference_to_video", "edit_video"], guide: "grok_imagine", title: "Grok Imagine Video 1.5 (xAI)", dialect: "grok", refs: { first_frame: "image", last_frame: "last_frame", audio: null, keyframe: "keyframes" }, itemParams: { keyframe: [XAI_KEYFRAME_TIME] }, modes: XAI_15_MODES },
  { id: "xai:grok-imagine-video-1.5-lite", media: "video", operations: ["text_to_video", "image_to_video"], guide: "grok_imagine", title: "Grok Imagine Video 1.5 Lite (xAI)", dialect: "natural", refs: { first_frame: "image", last_frame: null, image: null, video: null, audio: null }, modes: XAI_LITE_MODES },
  { id: "fal:xai/grok-imagine-video/image-to-video", family: "Grok Imagine Video", media: "video", operations: ["image_to_video"], guide: "grok_imagine", hidden: true },
  { id: "fal:xai/grok-imagine-video/reference-to-video", family: "Grok Imagine Video", media: "video", operations: ["reference_to_video"], guide: "grok_imagine", hidden: true },
  { id: "fal:xai/grok-imagine-video/extend-video", family: "Grok Imagine Video", media: "video", operations: ["extend_video"], hidden: true },
  { id: "fal:xai/grok-imagine-video/edit-video", family: "Grok Imagine Video", media: "video", operations: ["edit_video"], guide: "grok_imagine", hidden: true },
  { id: "fal:xai/grok-imagine-video/v1.5/lite/image-to-video", family: "Grok Imagine Video 1.5 Lite", media: "video", operations: ["image_to_video"] },
  { id: "fal:xai/grok-imagine-video/v1.5/lite/text-to-video", family: "Grok Imagine Video 1.5 Lite", media: "video", operations: ["text_to_video"] },
  { id: "fal:alibaba/wan-3.0/text-to-video", media: "video", operations: ["text_to_video"], hidden: true },
  { id: "fal:alibaba/wan-3.0/image-to-video", media: "video", operations: ["image_to_video"], hidden: true },
  { id: "fal:alibaba/wan-3.0/reference-to-video", media: "video", operations: ["reference_to_video"], hidden: true },
  { id: "fal:alibaba/wan-3.0-prime/text-to-video", family: "Wan 3.0 Prime", media: "video", operations: ["text_to_video"], hidden: true },
  { id: "fal:alibaba/wan-3.0-prime/image-to-video", family: "Wan 3.0 Prime", media: "video", operations: ["image_to_video"], hidden: true },
  { id: "fal:alibaba/wan-3.0-prime/reference-to-video", family: "Wan 3.0 Prime", media: "video", operations: ["reference_to_video"], hidden: true },
  { id: "fal:kling/v4/text-to-video", family: "Kling 4.0", media: "video", operations: ["text_to_video"], dialect: "seedance", ...KEEP_1080P_DEFAULT },
  { id: "fal:kling/v4/image-to-video", family: "Kling 4.0", media: "video", operations: ["image_to_video"], dialect: "seedance", modes: FRAME_MODES, ...KEEP_1080P_DEFAULT },
  { id: "fal:kling/v4/reference-to-video", family: "Kling 4.0", media: "video", operations: ["reference_to_video"], dialect: "seedance", ...KEEP_1080P_DEFAULT },
  { id: "fal:kling/v4/video-to-video/edit", family: "Kling 4.0", media: "video", operations: ["edit_video"], dialect: "seedance", ...KEEP_1080P_DEFAULT },
  { id: "fal:kling/v4/flash/text-to-video", family: "Kling 4.0 Flash", media: "video", operations: ["text_to_video"], dialect: "seedance" },
  { id: "fal:kling/v4/flash/image-to-video", family: "Kling 4.0 Flash", media: "video", operations: ["image_to_video"], dialect: "seedance" },
  { id: "fal:kling/v4/flash/reference-to-video", family: "Kling 4.0 Flash", media: "video", operations: ["reference_to_video"], dialect: "seedance", rules: FAL_KLING_40_FLASH_CLIPS },
  { id: "fal:kling/v4/flash/video-to-video", family: "Kling 4.0 Flash", media: "video", operations: ["edit_video"], dialect: "seedance", refs: { video: ["video_url", "video_urls"] }, rules: FAL_KLING_40_FLASH_CLIPS },
  { id: "fal:kling/v4.5-preview/text-to-video", family: "Kling 4.5 Preview", media: "video", operations: ["text_to_video"], dialect: "seedance" },
  { id: "fal:kling/v4.5-preview/image-to-video", family: "Kling 4.5 Preview", media: "video", operations: ["image_to_video"], dialect: "kling45_frames", modes: FRAME_OR_LAST_MODES },
  { id: "fal:kling/v4.5-preview/reference-to-video", family: "Kling 4.5 Preview", media: "video", operations: ["reference_to_video"], dialect: "seedance" },
  { id: "fal:heygen/heygen-video/text-to-video", media: "video", operations: ["text_to_video"], dialect: "natural" },
  { id: "fal:heygen/heygen-video/image-to-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" } },
  { id: "fal:heygen/heygen-video/reference-to-video", media: "video", operations: ["reference_to_video"], dialect: "natural", modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video"] }] },
  ...[3, 4].map((version): ModelEntry => ({
    id: `fal:fal-ai/heygen/avatar${version}/digital-twin`,
    media: "video",
    operations: ["text_to_video"],
    dialect: "plain",
    prompt: "voice.prompt",
    defaults: { character: { avatar: "Abigail Office Front" }, voice: { voice: "Ivy" } },
    aliases: { avatar: "character.avatar", avatar_style: "character.avatar_style", voice: "voice.voice", voice_id: "voice.voice_id", speed: "voice.speed" },
  })),
  { id: "fal:fal-ai/heygen/avatar5/digital-twin", media: "video", operations: ["text_to_video"], dialect: "plain" },
  { id: "fal:fal-ai/heygen/avatar4/image-to-video", media: "video", operations: ["image_to_video", "lip_sync"], dialect: "plain", defaults: { voice: "Ivy" } },
  { id: "fal:fal-ai/heygen/v2/video-agent", media: "video", operations: ["text_to_video"], dialect: "plain" },
  { id: "fal:fal-ai/heygen/v3/video-agent", media: "video", operations: ["text_to_video"], dialect: "plain" },
  { id: "fal:blackforestlabs/flux-3-max/text-to-video", media: "video", operations: ["text_to_video"], title: "FLUX 3 Max", defaults: FLUX_3_MAX_DEFAULTS },
  { id: "fal:blackforestlabs/flux-3-max/image-to-video", family: "FLUX 3 Max", media: "video", operations: ["image_to_video"], title: "FLUX 3 Max Image", refs: { first_frame: "image_url" }, modes: FRAME_MODES, defaults: FLUX_3_MAX_DEFAULTS },
  { id: "fal:blackforestlabs/flux-3-max/keyframes-to-video", family: "FLUX 3 Max", variant: "Keyframes", media: "video", operations: ["image_to_video"], title: "FLUX 3 Max Keyframes", refs: { image: "keyframes" }, keyframeFps: 24, defaults: FLUX_3_MAX_DEFAULTS },
  { id: "fal:minimax/h3-max/reframe-video", media: "video", operations: ["edit_video"], description: H3_REFRAME_DESCRIPTION, rules: FAL_H3_MAX_SOURCE_VIDEO },
  { id: "fal:minimax/h3-max/insert-video", media: "video", operations: ["edit_video"], refs: { video: ["video_url", "reference_video_urls"] }, rules: FAL_H3_MAX_SOURCE_VIDEO },
  { id: "fal:minimax/h3-max/recast", media: "video", operations: ["edit_video"], rules: FAL_H3_MAX_SOURCE_VIDEO },
  { id: "fal:minimax/h3-max-turbo/extend-video", family: "H3 Max Turbo", media: "video", operations: ["extend_video"] },
  { id: "fal:minimax/h3-max/relight", media: "video", operations: ["edit_video"], rules: FAL_H3_MAX_SOURCE_VIDEO },
  { id: "fal:bytedance/seedance-2.5/us/text-to-video", family: "Seedance 2.5", variant: "US", media: "video", operations: ["text_to_video"], guide: "seedance25", dialect: "seedance", hidden: true, ...KEEP_1080P_DEFAULT },
  { id: "fal:bytedance/seedance-2.5/us/image-to-video", family: "Seedance 2.5", variant: "US", media: "video", operations: ["image_to_video"], guide: "seedance25", dialect: "seedance", refs: { first_frame: "image_url" }, modes: FRAME_MODES, hidden: true, ...KEEP_1080P_DEFAULT },
  { id: "fal:bytedance/seedance-2.5/us/reference-to-video", family: "Seedance 2.5", variant: "US", media: "video", operations: ["reference_to_video", "edit_video", "extend_video"], guide: "seedance25", dialect: "seedance", modes: FAL_SEEDANCE_REFERENCE_MODES, hidden: true, ...KEEP_1080P_DEFAULT },
  { id: "fal:bytedance/seedance-2.5/draft/complete", media: "video", operations: ["upscale_video"], title: "Seedance 2.5 Draft Complete", hidden: true, ...KEEP_1080P_DEFAULT },
  { id: "fal:bytedance/seedance-2.5/us/draft/complete", family: "Seedance 2.5 Draft Complete", variant: "US", media: "video", operations: ["upscale_video"], title: "Seedance 2.5 US Draft Complete", hidden: true, ...KEEP_1080P_DEFAULT },
  { id: "fal:bytedance/seedance-2.0/us/text-to-video", family: "Seedance 2.0", variant: "US", media: "video", operations: ["text_to_video"], guide: "seedance2", dialect: "seedance" },
  { id: "fal:bytedance/seedance-2.0/us/image-to-video", family: "Seedance 2.0", variant: "US", media: "video", operations: ["image_to_video"], guide: "seedance2", dialect: "seedance", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:bytedance/seedance-2.0/us/reference-to-video", family: "Seedance 2.0", variant: "US", media: "video", operations: ["reference_to_video"], guide: "seedance2", dialect: "seedance", modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video"] }] },
  { id: "fal:fal-ai/kling-video/o3/standard/image-to-video", media: "video", operations: ["image_to_video"], guide: "kling30", dialect: "strip_frames", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:fal-ai/kandinsky6-pro/text-to-video", media: "video", operations: ["text_to_video"] },
  { id: "fal:fal-ai/kandinsky6-pro/image-to-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames" },
  { id: "fal:topaz/upscale/video/precision", family: "Topaz Video Precision", media: "video", operations: ["upscale_video"], title: "Topaz Video Precision Upscale" },
  { id: "fal:blackforestlabs/flux-video-upscale", media: "video", operations: ["upscale_video"], title: "FLUX Video Upscale" },
  { id: "fal:fal-ai/vidu/q4/image-to-video", media: "video", operations: ["image_to_video"], dialect: "natural_kinds", hidden: true },
  { id: "fal:fal-ai/vidu/q4/reference-to-video", media: "video", operations: ["reference_to_video"], dialect: "vidu", hidden: true },
  { id: "fal:pixverse/music-video/vibemv", media: "video", operations: ["reference_to_video"], refs: { image: ["image_url", "style_image_url"] } },
  { id: "fal:pixelcut/looping-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames" },
  { id: "fal:mirelo-ai/sfx2.0/video-to-video", media: "video", operations: ["edit_video"], prompt: "text_prompt", defaults: { num_samples: 1 } },
  { id: "fal:topaz/upscale/image/precision", media: "image", operations: ["edit_image"], title: "Topaz Image Precision Upscale" },
  { id: "fal:alibaba/happy-horse/v1.1/text-to-video", family: "HappyHorse 1.1", media: "video", operations: ["text_to_video"] },
  { id: "fal:alibaba/happy-horse/v1.1/image-to-video", family: "HappyHorse 1.1", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" } },
  { id: "fal:alibaba/happy-horse/v1.1/reference-to-video", family: "HappyHorse 1.1", media: "video", operations: ["reference_to_video"], dialect: "natural" },
  { id: "fal:alibaba/happy-horse/text-to-video", media: "video", title: "HappyHorse 1.0 Text to Video", operations: ["text_to_video"] },
  { id: "fal:alibaba/happy-horse/image-to-video", media: "video", title: "HappyHorse 1.0 Image to Video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" } },
  { id: "fal:alibaba/happy-horse/reference-to-video", media: "video", title: "HappyHorse 1.0 Reference to Video", operations: ["reference_to_video"], dialect: "natural" },
  { id: "fal:alibaba/happy-horse/video-edit", family: "HappyHorse 1.0", title: "HappyHorse Video Edit", media: "video", operations: ["edit_video"], dialect: "happyhorse_edit", outputLength: "video" },
  { id: "fal:blackforestlabs/flux-3/text-to-video", media: "video", operations: ["text_to_video"], title: "FLUX 3" },
  { id: "fal:blackforestlabs/flux-3/text-to-video/draft", family: "FLUX 3 Draft", media: "video", operations: ["text_to_video"], title: "FLUX 3 Draft" },
  { id: "fal:blackforestlabs/flux-3/image-to-video", family: "FLUX 3", media: "video", operations: ["image_to_video"], title: "FLUX 3 Image", refs: { first_frame: "image_url" } },
  { id: "fal:blackforestlabs/flux-3/image-to-video/draft", family: "FLUX 3 Draft", media: "video", operations: ["image_to_video"], title: "FLUX 3 Image Draft", refs: { first_frame: "image_url" } },
  { id: "fal:blackforestlabs/flux-3/first-last-frame-to-video", family: "FLUX 3", variant: "First/Last Frame", media: "video", operations: ["image_to_video"], title: "FLUX 3 First/Last Frame", modes: FRAME_MODES },
  { id: "fal:blackforestlabs/flux-3/first-last-frame-to-video/draft", family: "FLUX 3 Draft", variant: "First/Last Frame", media: "video", operations: ["image_to_video"], title: "FLUX 3 First/Last Frame Draft", modes: FRAME_MODES },
  { id: "fal:blackforestlabs/flux-3/keyframes-to-video", family: "FLUX 3", variant: "Keyframes", media: "video", operations: ["image_to_video"], title: "FLUX 3 Keyframes", refs: { image: "keyframes" }, keyframeFps: 24 },
  { id: "fal:blackforestlabs/flux-3/keyframes-to-video/draft", family: "FLUX 3 Draft", variant: "Keyframes", media: "video", operations: ["image_to_video"], title: "FLUX 3 Keyframes Draft", refs: { image: "keyframes" }, keyframeFps: 24 },
  { id: "fal:blackforestlabs/flux-3/edit-video", media: "video", operations: ["edit_video"], title: "FLUX 3 Edit Video" },
  { id: "fal:blackforestlabs/flux-3/extend-video", media: "video", operations: ["extend_video"], title: "FLUX 3 Extend" },
  { id: "fal:blackforestlabs/flux-3/extend-video/draft", family: "FLUX 3 Draft", media: "video", operations: ["extend_video"], title: "FLUX 3 Extend Draft" },
  { id: "fal:bytedance/seedance-2.0/text-to-video", family: "Seedance 2.0", media: "video", operations: ["text_to_video"], guide: "seedance2", dialect: "seedance" },
  { id: "fal:bytedance/seedance-2.0/image-to-video", family: "Seedance 2.0", media: "video", operations: ["image_to_video"], guide: "seedance2", dialect: "seedance", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:bytedance/seedance-2.0/reference-to-video", family: "Seedance 2.0", media: "video", operations: ["reference_to_video"], guide: "seedance2", dialect: "seedance", modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video"] }] },
  { id: "fal:bytedance/seedance-2.0/fast/text-to-video", family: "Seedance 2.0 Fast", media: "video", operations: ["text_to_video"], guide: "seedance2", dialect: "seedance" },
  { id: "fal:bytedance/seedance-2.0/fast/image-to-video", family: "Seedance 2.0 Fast", media: "video", operations: ["image_to_video"], guide: "seedance2", dialect: "seedance", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:bytedance/seedance-2.0/fast/reference-to-video", family: "Seedance 2.0 Fast", media: "video", operations: ["reference_to_video"], guide: "seedance2", dialect: "seedance", modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video"] }] },
  { id: "fal:bytedance/seedance-2.0/mini/text-to-video", family: "Seedance 2.0 Mini", media: "video", operations: ["text_to_video"], guide: "seedance2", dialect: "seedance" },
  { id: "fal:bytedance/seedance-2.0/mini/image-to-video", family: "Seedance 2.0 Mini", media: "video", operations: ["image_to_video"], guide: "seedance2", dialect: "seedance", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:bytedance/seedance-2.0/mini/reference-to-video", family: "Seedance 2.0 Mini", media: "video", operations: ["reference_to_video"], guide: "seedance2", dialect: "seedance", modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video"] }] },
  { id: "fal:bytedance/seedance-2.5/flash/text-to-video", family: "Seedance 2.5 Flash", media: "video", operations: ["text_to_video"], guide: "seedance25", dialect: "seedance" },
  { id: "fal:bytedance/seedance-2.5/flash/image-to-video", family: "Seedance 2.5 Flash", media: "video", operations: ["image_to_video"], guide: "seedance25", dialect: "seedance", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:bytedance/seedance-2.5/flash/reference-to-video", family: "Seedance 2.5 Flash", media: "video", operations: ["reference_to_video", "edit_video", "extend_video"], guide: "seedance25", dialect: "seedance", modes: FAL_SEEDANCE_REFERENCE_MODES },
  { id: "fal:bytedance/seedance-2.5/text-to-video", media: "video", operations: ["text_to_video"], guide: "seedance25", dialect: "seedance", ...KEEP_1080P_DEFAULT },
  { id: "fal:bytedance/seedance-2.5/image-to-video", media: "video", operations: ["image_to_video"], guide: "seedance25", dialect: "seedance", refs: { first_frame: "image_url" }, modes: FRAME_MODES, ...KEEP_1080P_DEFAULT },
  { id: "fal:bytedance/seedance-2.5/reference-to-video", media: "video", operations: ["reference_to_video", "edit_video", "extend_video"], guide: "seedance25", dialect: "seedance", modes: FAL_SEEDANCE_REFERENCE_MODES, ...KEEP_1080P_DEFAULT },
  ...falSeedance26Entries("bytedance/seedance-2.6", "Seedance 2.6", KEEP_1080P_DEFAULT),
  ...falSeedance26Entries("bytedance/seedance-2.6/flash", "Seedance 2.6 Flash"),
  { id: "fal:fal-ai/heygen/v3/lipsync/precision", media: "video", operations: ["lip_sync"] },
  { id: "fal:fal-ai/heygen/v3/lipsync/speed", media: "video", operations: ["lip_sync"] },
  { id: "fal:fal-ai/kling-video/o3/4k/text-to-video", media: "video", operations: ["text_to_video"], guide: "kling30" },
  { id: "fal:fal-ai/kling-video/o3/4k/image-to-video", media: "video", operations: ["image_to_video"], guide: "kling30", dialect: "strip_frames", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:fal-ai/kling-video/o3/4k/reference-to-video", media: "video", operations: ["reference_to_video"], guide: "kling30", dialect: "seedance" },
  { id: "fal:fal-ai/kling-video/o3/pro/text-to-video", media: "video", operations: ["text_to_video"], guide: "kling30" },
  { id: "fal:fal-ai/kling-video/o3/pro/image-to-video", media: "video", operations: ["image_to_video"], guide: "kling30", dialect: "strip_frames", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:fal-ai/kling-video/o3/pro/reference-to-video", media: "video", operations: ["reference_to_video"], guide: "kling30", dialect: "seedance" },
  { id: "fal:fal-ai/kling-video/o3/pro/video-to-video/edit", media: "video", operations: ["edit_video"], guide: "kling30", dialect: "seedance" },
  { id: "fal:fal-ai/kling-video/o3/pro/video-to-video/reference", variant: "Video Reference", media: "video", operations: ["reference_to_video"], guide: "kling30", dialect: "seedance" },
  { id: "fal:fal-ai/kling-video/v3/pro/text-to-video", media: "video", operations: ["text_to_video"], guide: "kling30" },
  { id: "fal:fal-ai/kling-video/v3/pro/image-to-video", media: "video", operations: ["image_to_video"], guide: "kling30", dialect: "strip_frames", modes: FRAME_MODES },
  { id: "fal:fal-ai/kling-video/v3/standard/text-to-video", media: "video", operations: ["text_to_video"], guide: "kling30" },
  { id: "fal:fal-ai/kling-video/v3/standard/image-to-video", media: "video", operations: ["image_to_video"], guide: "kling30", dialect: "strip_frames", modes: FRAME_MODES },
  { id: "fal:fal-ai/kling-video/v3/turbo/pro/text-to-video", media: "video", operations: ["text_to_video"], guide: "kling30" },
  { id: "fal:fal-ai/kling-video/v3/turbo/pro/image-to-video", media: "video", operations: ["image_to_video"], guide: "kling30", dialect: "strip_frames", refs: { first_frame: "image_url" } },
  { id: "fal:fal-ai/kling-video/v3/turbo/standard/text-to-video", media: "video", operations: ["text_to_video"], guide: "kling30" },
  { id: "fal:fal-ai/kling-video/v3/turbo/standard/image-to-video", media: "video", operations: ["image_to_video"], guide: "kling30", dialect: "strip_frames", refs: { first_frame: "image_url" } },
  { id: "fal:fal-ai/veo3.1/image-to-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" } },
  { id: "fal:fal-ai/wan/v2.7/text-to-video", media: "video", operations: ["text_to_video"] },
  { id: "fal:fal-ai/wan/v2.7/image-to-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" } },
  { id: "fal:fal-ai/wan/v2.7/reference-to-video", media: "video", operations: ["reference_to_video"], dialect: "natural" },
  { id: "fal:fal-ai/wan/v2.7/edit-video", media: "video", operations: ["edit_video"], dialect: "natural" },
  { id: "fal:google/gemini-omni-flash/image-to-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" } },
  { id: "fal:google/gemini-omni-flash/reference-to-video", media: "video", operations: ["reference_to_video"], dialect: "gemini_omni" },
  { id: "fal:google/gemini-omni-flash/v1.1/text-to-video", media: "video", operations: ["text_to_video"] },
  { id: "fal:google/gemini-omni-flash/v1.1/image-to-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:google/gemini-omni-flash/v1.1/reference-to-video", media: "video", operations: ["reference_to_video"], dialect: "gemini_omni" },
  { id: "fal:google/gemini-omni-flash/v1.2/text-to-video", media: "video", operations: ["text_to_video"] },
  { id: "fal:google/gemini-omni-flash/v1.2/image-to-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" }, modes: FRAME_MODES, defaults: { duration: 10 }, pinnedDefaults: ["duration"] },
  { id: "fal:google/gemini-omni-flash/v1.2/reference-to-video", media: "video", operations: ["reference_to_video"], dialect: "gemini_omni" },
  { id: "fal:lightricks/ltx-2.5/text-to-video/fast", media: "video", operations: ["text_to_video"] },
  { id: "fal:lightricks/ltx-2.5/text-to-video/pro", media: "video", operations: ["text_to_video"] },
  { id: "fal:lightricks/ltx-2.5/image-to-video/fast", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:lightricks/ltx-2.5/image-to-video/pro", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:lightricks/ltx-2.5/audio-to-video/fast", media: "video", operations: ["lip_sync"] },
  { id: "fal:lightricks/ltx-2.5/audio-to-video/pro", media: "video", operations: ["lip_sync"] },
  { id: "fal:luma/agent/ray/v3.2/text-to-video", family: "Ray 3.2", media: "video", operations: ["text_to_video"] },
  { id: "fal:luma/agent/ray/v3.2/image-to-video", family: "Ray 3.2", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url", image: null }, modes: FRAME_MODES },
  { id: "fal:luma/agent/ray/v3.2/video-to-video", family: "Ray 3.2", media: "video", operations: ["edit_video"], dialect: "natural" },
  { id: "fal:luma/agent/ray/v3.2/reframe", media: "video", operations: ["edit_video"] },
  { id: "fal:minimax/h3/text-to-video", media: "video", operations: ["text_to_video"] },
  { id: "fal:minimax/h3/image-to-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:minimax/h3/reference-to-video", media: "video", operations: ["reference_to_video"], dialect: "natural" },
  { id: "fal:minimax/h3/text-to-video/lora", family: "MiniMax H3 LoRA", media: "video", operations: ["text_to_video"] },
  { id: "fal:minimax/h3/image-to-video/lora", family: "MiniMax H3 LoRA", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:minimax/h3/reference-to-video/lora", family: "MiniMax H3 LoRA", media: "video", operations: ["reference_to_video"], dialect: "natural" },
  { id: "fal:minimax/h3-max/text-to-video", media: "video", operations: ["text_to_video"] },
  { id: "fal:minimax/h3-max/image-to-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:minimax/h3-max/reference-to-video", media: "video", operations: ["reference_to_video"], dialect: "natural", refs: { image: "reference_image_urls", first_frame: "image_url" }, modes: H3_MAX_REFERENCE_MODES, rules: FAL_H3_MAX_REFERENCES },
  { id: "fal:minimax/h3-max/extend-video", media: "video", operations: ["extend_video"], rules: FAL_H3_MAX_SOURCE_VIDEO },
  { id: "fal:minimax/h3-max/3d-to-video", media: "video", operations: ["edit_video"], rules: FAL_H3_MAX_SOURCE_VIDEO },
  { id: "fal:minimax/h3-max/lip-sync/image-to-video", media: "video", operations: ["lip_sync"], refs: { first_frame: "image_url" } },
  { id: "fal:minimax/h3-max-turbo/text-to-video", family: "H3 Max Turbo", media: "video", operations: ["text_to_video"] },
  { id: "fal:minimax/h3-max-turbo/image-to-video", family: "H3 Max Turbo", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" }, modes: FRAME_MODES },
  { id: "fal:minimax/h3-max-turbo/reference-to-video", family: "H3 Max Turbo", media: "video", operations: ["reference_to_video"], dialect: "natural" },
  { id: "fal:nvidia/cosmos-3-super/image-to-video", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" } },
  { id: "fal:xai/grok-imagine-video/v1.5/text-to-video", media: "video", operations: ["text_to_video"], guide: "grok_imagine" },
  { id: "fal:xai/grok-imagine-video/v1.5/image-to-video", media: "video", operations: ["image_to_video"], guide: "grok_imagine", refs: { first_frame: "image_url" } },
  { id: "fal:xai/grok-imagine-video/v1.5/reference-to-video", media: "video", operations: ["reference_to_video"], guide: "grok_imagine", dialect: "grok" },
  { id: "fal:google/gemini-omni-flash", media: "video", operations: ["text_to_video"] },
  { id: "fal:google/gemini-omni-flash/edit", media: "video", operations: ["edit_video"], dialect: "natural" },
  { id: "fal:google/gemini-omni-flash/v1.1/edit", media: "video", operations: ["edit_video"], dialect: "natural" },
  { id: "fal:google/gemini-omni-flash/v1.2/edit", media: "video", operations: ["edit_video"], dialect: "natural" },
  { id: "fal:google/gemini-omni-flash/v1.2/extend", media: "video", operations: ["extend_video"] },
  { id: "fal:google/gemini-omni-flash/v1.2/upscale", media: "video", operations: ["upscale_video"] },
  { id: "fal:fal-ai/veo3.1", media: "video", operations: ["text_to_video"] },
  { id: "fal:minimax/h3-max/camera-controls", media: "video", operations: ["image_to_video"], dialect: "strip_frames", refs: { first_frame: "image_url" } },
  { id: "fal:fal-ai/heygen/v2/translate/precision", media: "video", operations: ["edit_video"] },
  { id: "fal:fal-ai/heygen/v2/translate/speed", media: "video", operations: ["edit_video"] },
  { id: "fal:fal-ai/heygen/v3/filler-word-removal", media: "video", operations: ["edit_video"] },
  { id: "fal:meta/muse-video-2/text-to-video", family: "Muse Video 2", media: "video", operations: ["text_to_video"] },
  { id: "fal:meta/muse-video-2/image-to-video", family: "Muse Video 2", media: "video", operations: ["image_to_video"], refs: { first_frame: "image_url" }, dialect: "strip_frames" },
  { id: "fal:meta/muse-video-2/reference-to-video", family: "Muse Video 2", media: "video", operations: ["reference_to_video"], dialect: "seedance", modes: [{ id: "r2v", label: "References", roles: ["image", "audio"], requireAny: ["image", "audio"] }] },
  { id: "fal:meta/muse-video-2/video-to-video", family: "Muse Video 2", media: "video", operations: ["edit_video"], dialect: "seedance", rules: MUSE_2_CLIPS },
  { id: "fal:meta/muse-video-2/continue-video", family: "Muse Video 2", media: "video", operations: ["extend_video"], dialect: "seedance", rules: MUSE_2_CLIPS },
  { id: "fal:pixverse/v7/text-to-video", family: "PixVerse V7", media: "video", operations: ["text_to_video"], ...KEEP_1080P_DEFAULT },
  { id: "fal:pixverse/v7/image-to-video", family: "PixVerse V7", media: "video", operations: ["image_to_video"], refs: { first_frame: "image_url" }, dialect: "strip_frames", ...KEEP_1080P_DEFAULT },
  { id: "fal:pixverse/v7/reference-to-video", family: "PixVerse V7", media: "video", operations: ["reference_to_video"], dialect: "pixverse", modes: PIXVERSE_V7_R2V_MODES, rules: PIXVERSE_V7_CLIPS, ...KEEP_1080P_DEFAULT },
  ...falHappyWanEntries("alibaba/happy-wan", "HappyWan"),
  ...falHappyWanEntries("alibaba/happy-wan/prime", "HappyWan Prime", KEEP_1080P_DEFAULT),
  ...falHappyWanEntries("alibaba/happy-wan/us/prime", "HappyWan Prime", { variant: "US" }),
  { id: "fal:blackforestlabs/flux-3.1/text-to-video", family: "FLUX 3.1 Video", media: "video", operations: ["text_to_video"], defaults: FLUX_31_VIDEO_DEFAULTS, pinnedDefaults: FLUX_31_VIDEO_PINNED },
  { id: "fal:blackforestlabs/flux-3.1/image-to-video", family: "FLUX 3.1 Video", media: "video", operations: ["image_to_video"], refs: { first_frame: "image_url" }, dialect: "strip_frames", defaults: FLUX_31_VIDEO_DEFAULTS, pinnedDefaults: FLUX_31_VIDEO_PINNED },
  { id: "fal:blackforestlabs/flux-3.1/reference-to-video", family: "FLUX 3.1 Video", media: "video", operations: ["reference_to_video", "edit_video"], dialect: "natural", modes: FLUX_31_VIDEO_R2V_MODES, inputLimits: FLUX_31_VIDEO_LIMITS, defaults: FLUX_31_VIDEO_DEFAULTS, pinnedDefaults: FLUX_31_VIDEO_PINNED },
  { id: "fal:blackforestlabs/flux-3.1/fast/text-to-video", family: "FLUX 3.1 Video (Fast)", media: "video", operations: ["text_to_video"], defaults: FLUX_31_VIDEO_DEFAULTS, pinnedDefaults: FLUX_31_VIDEO_PINNED },
  { id: "fal:blackforestlabs/flux-3.1/fast/image-to-video", family: "FLUX 3.1 Video (Fast)", media: "video", operations: ["image_to_video"], refs: { first_frame: "image_url" }, dialect: "strip_frames", defaults: FLUX_31_VIDEO_DEFAULTS, pinnedDefaults: FLUX_31_VIDEO_PINNED },
  { id: "fal:blackforestlabs/flux-3.1/fast/reference-to-video", family: "FLUX 3.1 Video (Fast)", media: "video", operations: ["reference_to_video", "edit_video"], dialect: "natural", modes: FLUX_31_VIDEO_R2V_MODES, inputLimits: FLUX_31_VIDEO_LIMITS, defaults: FLUX_31_VIDEO_DEFAULTS, pinnedDefaults: FLUX_31_VIDEO_PINNED },
  { id: "fal:sand-ai/magi-2/text-to-video", family: "MAGI-2", media: "video", operations: ["text_to_video"] },
  { id: "fal:sand-ai/magi-2/image-to-video", family: "MAGI-2", media: "video", operations: ["image_to_video"], refs: { first_frame: "image_url" }, dialect: "strip_frames", modes: FRAME_MODES },
  { id: "fal:sand-ai/magi-2/reference-to-video", family: "MAGI-2", media: "video", operations: ["reference_to_video"], dialect: "natural", modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] }] },
  machgenModel("Kling-v4", "Kling 4.0", { text: false, frames: MACHGEN_FRAME_OR_LAST, references: ["image", "video"] }, { family: "Kling 4.0", ...KEEP_1080P_DEFAULT }),
  machgenModel("Kling-v4.5-preview", "Kling 4.5 Preview", { frames: MACHGEN_FRAME_OR_LAST }),
  machgenModel("MiniMax-H3", "MiniMax H3", { frames: MACHGEN_FRAME_OR_LAST, references: MACHGEN_MEDIA }, { rules: machgenClips(15) }),
  machgenModel("Seedance-2.5", "Seedance 2.5", MACHGEN_REFERENCE_MEDIA, { guide: "seedance25", frameOptions: { aspect_ratio: "adaptive" }, rules: machgenClips(30) }),
  machgenModel("Seedance-2.5-Flash", "Seedance 2.5 Flash", MACHGEN_REFERENCE_MEDIA, { guide: "seedance25", frameOptions: { aspect_ratio: "adaptive" } }),
  machgenModel("Seedance-2.6", "Seedance 2.6", MACHGEN_REFERENCE_MEDIA, { guide: "seedance25", frameOptions: { aspect_ratio: "adaptive" }, rules: machgenClips(30), ...KEEP_1080P_DEFAULT }),
  machgenModel("Seedance-2.0", "Seedance 2.0", MACHGEN_SEEDANCE_20, { guide: "seedance2", rules: machgenClips(15) }),
  machgenModel("Alibaba-Wan-3.0", "Wan 3.0", MACHGEN_REFERENCE_MEDIA, { rules: machgenClips(15) }),
  machgenModel("HappyHorse-1.1", "HappyHorse 1.1", MACHGEN_IMAGE_REFERENCES),
  machgenModel("Grok-Imagine-Video-1.5", "Grok Imagine Video 1.5", { text: false, frames: MACHGEN_FIRST_FRAME }, { guide: "grok_imagine" }),
  machgenModel("MiniMax-H3-Turbo", "MiniMax H3 Turbo", { frames: MACHGEN_FRAME_OR_LAST, references: MACHGEN_MEDIA }, { rules: machgenClips(15) }),
  machgenModel("MiniMax-H3-Turbo/hyperflow", "Hyperflow H3", { frames: MACHGEN_FRAME_OR_LAST, references: MACHGEN_MEDIA }, { rules: machgenClips(15) }),
  machgenModel("MiniMax-H3-Turbo/pika_h3_flex", "Pika H3 Flex", { frames: MACHGEN_FRAME_OR_LAST, references: MACHGEN_MEDIA }, { rules: machgenClips(15) }),
  machgenModel("Seedance-2.0-Fast", "Seedance 2.0 Fast", MACHGEN_SEEDANCE_20, { guide: "seedance2", rules: machgenClips(15) }),
  machgenModel("Seedance-2.0-Mini", "Seedance 2.0 Mini", MACHGEN_SEEDANCE_20, { guide: "seedance2", rules: machgenClips(15) }),
  machgenModel("LTX-2.3-Pro", "LTX 2.3 Pro", { frames: MACHGEN_FRAMES }),
  machgenModel("Kling-v3", "Kling 3.0", { frames: MACHGEN_FRAMES }, { guide: "kling30" }),
  machgenModel("Kling-o3", "Kling 3.0 Omni", { references: MACHGEN_IMAGES }, { guide: "kling30" }),
  machgenModel("Veo-3.1", "Veo 3.1", {}),
  machgenModel("Veo-3.1-Fast", "Veo 3.1 Fast", {}),
  machgenModel("Pixverse-V6", "Pixverse V6", MACHGEN_IMAGE_REFERENCES),
  machgenModel("Pixverse-C1", "Pixverse C1", MACHGEN_IMAGE_REFERENCES),
  machgenModel("HappyHorse-1.0", "HappyHorse 1.0", MACHGEN_IMAGE_REFERENCES),
  machgenModel("Grok-Imagine-Video", "Grok Imagine Video", {}, { guide: "grok_imagine" }),
  machgenModel("Gemini-Omni-1.2-Flash", "Gemini Omni 1.2 Flash", { frames: { ...MACHGEN_FRAMES, defaults: { duration: 10 } }, references: ["image", "video"] }, { rules: machgenClips(15) }),
  machgenModel("Wan2.2-A14B", "Wan 2.2 A14B", { frames: MACHGEN_FIRST_FRAME }, { hidden: true }),
  machgenModel("Vidu-Q3-Turbo", "Vidu Q3 Turbo", MACHGEN_VIDU_Q3, { hidden: true }),
  machgenModel("Vidu-Q3-Pro", "Vidu Q3 Pro", { ...MACHGEN_VIDU_Q3, referenceDefaults: { resolution: "720p" }, referenceControlLimits: { resolution: { options: ["540p", "720p"] } } }, { hidden: true }),
  machgenModel("Vidu-Q3", "Vidu Q3", { text: false, references: MACHGEN_IMAGES }, { hidden: true }),
  machgenModel("Vidu-Q3-Pro-Fast", "Vidu Q3 Pro Fast", { text: false, frames: MACHGEN_FIRST_FRAME }, { hidden: true }),
  machgenModel("Vidu-Q4-Preview", "Vidu Q4 Preview", { text: false, frames: MACHGEN_FIRST_FRAME, references: ["image", "audio"], requireAny: ["image"] }, {
    hidden: true,
    rules: { refDurationMs: { audio: { minimum: 3000, maximum: 12000, maximumTotal: 36000 } } },
  }),
  {
    id: "machgen:MiniMax-H3/upscale",
    media: "video",
    operations: ["upscale_video"],
    title: "MiniMax H3 2K Regeneration (MachGen)",
    description: "Re-render a 5-15 s MiniMax H3 768p video MachGen generated at 1440p from its original prompt and inputs. Connect that video; MachGen bills its length twice, in and out.",
  },
  {
    id: "machgen:MiniMax-H3/sharpen",
    media: "video",
    operations: ["upscale_video"],
    title: "MiniMax H3 Sharpen (MachGen)",
    description: "Sharpen a 1-30 s MiniMax H3 480p or 768p video MachGen generated, keeping its length and height. Connect that video; MachGen bills its length once.",
  },
  {
    id: `machgen:${MACHGEN_RECAST}`,
    media: "video",
    operations: ["edit_video"],
    title: "MiniMax H3 Recast (MachGen)",
    family: "MiniMax H3 Recast",
    dialect: "natural",
    description: "Replace a person, head, outfit, object or background in a 1-30 s book video using one reference image at 768p.",
  },
  {
    id: `machgen:${MACHGEN_GEMINI_UPSCALE}`,
    media: "video",
    operations: ["upscale_video"],
    title: "Gemini Omni 1.2 Flash Upscale (MachGen)",
    description: "Re-render a book video at 720p, 1080p or 2160p, above its own short edge. MachGen upscales its own unedited output by task id and uploads any other, and bills the source's length once at the target's rate.",
    defaults: { resolution: "1080p" },
    pinnedDefaults: ["resolution"],
  },
  ...MACHGEN_TOPAZ_MODELS.map((apiId): ModelEntry => ({
    id: `machgen:${apiId}`,
    media: "video",
    operations: ["upscale_video"],
    title: `${apiId.replaceAll("-", " ")} (MachGen)`,
  })),
  ...WAVESPEED_MODEL_ENTRIES,
  ...NUNCHUX_MODEL_ENTRIES,
  ...ALIBABA_VIDEO_MODEL_ENTRIES,
  ...OPENAI_IMAGE_MODEL_ENTRIES,
  ...GOOGLE_MODEL_ENTRIES,
  ...FLOW2API_MODEL_ENTRIES,

  { id: "elevenlabs:text-to-speech", media: "audio", operations: ["speech"], title: "ElevenLabs Text to Speech", defaults: { model_id: "eleven_multilingual_v2" } },
  { id: "elevenlabs:sound-generation", media: "audio", operations: ["sfx"], title: "ElevenLabs Sound Effects" },
  { id: "elevenlabs:music", media: "audio", operations: ["music"], title: "ElevenLabs Music", defaults: { force_instrumental: true } },
  { id: "elevenlabs:video-to-music", media: "audio", operations: ["video_to_music"], title: "ElevenLabs Video to Music" },
  { id: "fal:mirelo-ai/sfx2.0/video-to-audio", media: "audio", operations: ["video_to_music"], title: "Mirelo SFX 2.0 Video to Audio", prompt: "text_prompt", defaults: { num_samples: 1 } },
  { id: "kie:elevenlabs/sound-effect-v2", media: "audio", operations: ["sfx"] },
  kieElevenLabsTts("kie:elevenlabs/text-to-speech-multilingual-v2", "ElevenLabs Multilingual v2 (Kie)"),
  kieElevenLabsTts("kie:elevenlabs/text-to-speech-turbo-2-5", "ElevenLabs Turbo 2.5 (Kie)"),
  kieElevenLabsTts("kie:elevenlabs/text-to-speech-v4", "Eleven v4 (Kie)"),
  kieElevenLabsTts("kie:elevenlabs/text-to-speech-v4-turbo", "Eleven v4 Turbo (Kie)"),
  {
    id: "kie:elevenlabs/text-to-dialogue-v3",
    media: "audio",
    operations: ["dialogue"],
    title: "ElevenLabs v3 Dialogue (Kie)",
    prompt: "dialogue.0.text",
    aliases: { voice: "dialogue.0.voice" },
    defaults: { dialogue: [{ voice: "Rachel" }] },
  },
  {
    id: "kie:bytedance/seed-audio-1-5-text-to-audio",
    media: "audio",
    operations: ["dialogue"],
    dialect: "natural",
    description: SEED_AUDIO_15_DESCRIPTION,
    modes: SEED_AUDIO_15_MODES,
    rules: SEED_AUDIO_15_CLIPS,
  },
  ...machgenSpeech("Eleven-v4", "Eleven v4"),
  ...machgenSpeech("Fish-S3-Pro", "Fish Audio S3 Pro"),
  ...machgenSpeech("Fish-Drama-3", "Fish Audio Drama 3"),
  kieGeminiClassicTts("kie:google/gemini-2-5-pro-tts", "Gemini 2.5 Pro TTS (Kie)"),
  kieGeminiClassicTts("kie:google/gemini-3-1-flash-tts", "Gemini 3.1 Flash TTS (Kie)"),
  kieGemini38Tts("kie:google/gemini-3-8-flash-tts", "Gemini 3.8 Flash TTS (Kie)"),
  kieGemini38Tts("kie:google/gemini-3-8-flash-lite-tts", "Gemini 3.8 Flash Lite TTS (Kie)"),
  { id: "kie:ai-music-api/generate", media: "audio", operations: ["music"], title: "Suno V6 (Kie)", family: "Suno V6", dialect: "plain", defaults: { custom_mode: false, instrumental: true, model: "V6" } },
  { id: "kie:ai-music-api/speech", media: "audio", operations: ["speech"], prompt: "script" },
  { id: "kie:suno/generate", media: "audio", operations: ["music"], title: "Suno (Kie)", defaults: { model: "V5_5", instrumental: true, customMode: false } },
  { id: "kie:suno/sounds-generate", media: "audio", operations: ["sfx"], title: "Suno Sounds (Kie)", defaults: { model: "V5_5" } },
  { id: "fal:elevenlabs/music/v2.5", media: "audio", operations: ["music"], defaults: { force_instrumental: true, output_format: "mp3_48000_192" } },
  { id: "fal:elevenlabs/music/v2", media: "audio", operations: ["music"], defaults: { force_instrumental: true, output_format: "mp3_48000_192" } },
  { id: "fal:fal-ai/elevenlabs/music", media: "audio", operations: ["music"], defaults: { force_instrumental: true, output_format: "mp3_44100_128" } },
  { id: "fal:minimax/music-3", media: "audio", operations: ["music"], defaults: { lyrics: "[Instrumental]" } },
  { id: "fal:fal-ai/minimax-music/v2.5", media: "audio", operations: ["music"], defaults: { is_instrumental: true } },
  { id: "fal:google/lyria-3.5", media: "audio", operations: ["music"] },
  { id: "fal:fal-ai/lyria3/pro", media: "audio", operations: ["music"] },
  { id: "fal:mureka/api/generate/song", media: "audio", operations: ["music"], defaults: { model: "mureka-9.5", output_format: "mp3" } },
  { id: "fal:mureka/api/generate/instrumental", media: "audio", operations: ["music"], defaults: { model: "mureka-9.5", output_format: "mp3" } },
  { id: "fal:mureka/v9.6/generate/song", media: "audio", operations: ["music"], defaults: { num_outputs: 1, output_format: "mp3" } },
  { id: "fal:mureka/v9.6/generate/instrumental", media: "audio", operations: ["music"], defaults: { num_outputs: 1, output_format: "mp3" } },
  { id: "fal:elevenlabs/tts/eleven-v4", media: "audio", operations: ["speech"], defaults: { voice: "Rachel", output_format: "mp3_44100_128" } },
  { id: "fal:elevenlabs/tts/eleven-v4-turbo", media: "audio", operations: ["speech"], defaults: { voice: "Rachel", output_format: "mp3_44100_128" } },
  { id: "fal:google/gemini-3.8-flash-tts", media: "audio", operations: ["speech"], defaults: { voice: "Kore" } },
  { id: "fal:google/gemini-3.8-flash-lite-tts", media: "audio", operations: ["speech"], defaults: { voice: "Kore" } },
  { id: "fal:alibaba/qwen-audio-3-tts", media: "audio", operations: ["speech"], defaults: { voice: "Cherry", language: "Auto" } },
  { id: "fal:alibaba/qwen-audio-3.1-tts/plus", media: "audio", operations: ["speech"] },
  { id: "fal:heygen/heygen-voice", media: "audio", operations: ["speech"] },
  { id: "fal:heygen/heygen-voice/turbo", media: "audio", operations: ["speech"] },
  { id: "fal:fal-ai/bytedance/seed-speech/tts/v2", media: "audio", operations: ["speech"], defaults: { output_format: "mp3" } },
];

const ENTRIES_BY_ID = new Map(MODEL_ENTRIES.map((entry) => [entry.id, entry]));

export function modelEntry(id: string): ModelEntry | undefined {
  return ENTRIES_BY_ID.get(id);
}
