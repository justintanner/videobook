import type { WaveSpeedPredictionResponse } from "@apicity/wavespeed";
import {
  WaveSpeedAceMusicAceMusicV1RequestSchema,
  WaveSpeedAlibabaHappyhorse1p0VideoEditRequestSchema,
  WaveSpeedAlibabaHappyhorse1p1ImageToVideoRequestSchema,
  WaveSpeedAlibabaHappyhorse1p1ReferenceToVideoRequestSchema,
  WaveSpeedAlibabaHappywanImageToVideoRequestSchema,
  WaveSpeedAlibabaHappywanMotionControlRequestSchema,
  WaveSpeedAlibabaHappywanPrimeImageToVideoRequestSchema,
  WaveSpeedAlibabaHappywanPrimeMotionControlRequestSchema,
  WaveSpeedAlibabaHappywanPrimeReferenceToVideoRequestSchema,
  WaveSpeedAlibabaHappywanPrimeTalkingAvatarRequestSchema,
  WaveSpeedAlibabaHappywanPrimeTextToVideoRequestSchema,
  WaveSpeedAlibabaHappywanPrimeVideoEditRequestSchema,
  WaveSpeedAlibabaHappywanPrimeVideoExtendRequestSchema,
  WaveSpeedAlibabaHappywanReferenceToVideoRequestSchema,
  WaveSpeedAlibabaHappywanTalkingAvatarRequestSchema,
  WaveSpeedAlibabaHappywanTextToVideoRequestSchema,
  WaveSpeedAlibabaHappywanVideoEditRequestSchema,
  WaveSpeedAlibabaHappywanVideoExtendRequestSchema,
  WaveSpeedAlibabaWan2p7VideoEditRequestSchema,
  WaveSpeedAlibabaWan3p0ImageToVideoRequestSchema,
  WaveSpeedAlibabaWan3p0PrimeImageToVideoRequestSchema,
  WaveSpeedAlibabaWan3p0PrimeReferenceToVideoRequestSchema,
  WaveSpeedAlibabaWan3p0PrimeTextToVideoRequestSchema,
  WaveSpeedAlibabaWan3p0PrimeVideoEditRequestSchema,
  WaveSpeedAlibabaWan3p0PrimeVideoExtendRequestSchema,
  WaveSpeedAlibabaWan3p0ReferenceToVideoRequestSchema,
  WaveSpeedAlibabaWan3p0TextToVideoRequestSchema,
  WaveSpeedAlibabaWan3p0VideoEditRequestSchema,
  WaveSpeedAlibabaWan3p0VideoExtendRequestSchema,
  WaveSpeedBlackForestLabsFlux3ImageToVideoRequestSchema,
  WaveSpeedBlackForestLabsFlux3TextToVideoRequestSchema,
  WaveSpeedBlackForestLabsFlux3p1ImageEditRequestSchema,
  WaveSpeedBlackForestLabsFlux3p1ImageTextToImageRequestSchema,
  WaveSpeedBlackForestLabsFlux3p1VideoImageToVideoRequestSchema,
  WaveSpeedBlackForestLabsFlux3p1VideoReferenceToVideoRequestSchema,
  WaveSpeedBlackForestLabsFlux3p1VideoTextToVideoRequestSchema,
  WaveSpeedBlackForestLabsFlux3p1VideoVideoEditRequestSchema,
  WaveSpeedBytedanceSeedance2p0ImageToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p0ReferenceToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p0TextToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p0VideoEditRequestSchema,
  WaveSpeedBytedanceSeedance2p5FlashImageToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p5FlashImageToVideoTurboRequestSchema,
  WaveSpeedBytedanceSeedance2p5FlashMotionControlRequestSchema,
  WaveSpeedBytedanceSeedance2p5FlashReferenceToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p5ImageToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p5ReferenceToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p5TextToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p5VideoEditRequestSchema,
  WaveSpeedBytedanceSeedance2p6FlashImageToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p6FlashReferenceToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p6FlashTextToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p6FlashVideoEditRequestSchema,
  WaveSpeedBytedanceSeedance2p6FlashVideoExtendRequestSchema,
  WaveSpeedBytedanceSeedance2p6ImageToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p6ReferenceToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p6TextToVideoRequestSchema,
  WaveSpeedBytedanceSeedance2p6VideoEditRequestSchema,
  WaveSpeedBytedanceSeedance2p6VideoExtendRequestSchema,
  WaveSpeedBytedanceSeedreamV5p5EditRequestSchema,
  WaveSpeedBytedanceSeedreamV5p5RequestSchema,
  WaveSpeedElevenlabsElevenV4RequestSchema,
  WaveSpeedElevenlabsElevenV4TurboRequestSchema,
  WaveSpeedElevenlabsMusicRequestSchema,
  WaveSpeedElevenlabsMusicV2RequestSchema,
  WaveSpeedGoogleGemini3p8FlashTextToSpeechRequestSchema,
  WaveSpeedGoogleGeminiOmni1p1FlashImageToVideoRequestSchema,
  WaveSpeedGoogleGeminiOmni1p1FlashReferenceToVideoRequestSchema,
  WaveSpeedGoogleGeminiOmni1p1FlashTextToVideoRequestSchema,
  WaveSpeedGoogleGeminiOmni1p1FlashVideoEditRequestSchema,
  WaveSpeedGoogleGeminiOmni1p2FlashReferenceToVideoRequestSchema,
  WaveSpeedGoogleGeminiOmni1p2FlashTextToVideoRequestSchema,
  WaveSpeedGoogleGeminiOmni1p2FlashVideoEditRequestSchema,
  WaveSpeedGoogleLyria3ProMusicRequestSchema,
  WaveSpeedGoogleLyria3p5MusicRequestSchema,
  WaveSpeedGoogleLyria4MusicRequestSchema,
  WaveSpeedGoogleNanoBanana2p1EditRequestSchema,
  WaveSpeedGoogleNanoBanana2p1TextToImageRequestSchema,
  WaveSpeedGoogleNanoBanana3EditRequestSchema,
  WaveSpeedGoogleNanoBanana3TextToImageRequestSchema,
  WaveSpeedGoogleNanoBanana3UpscaleRequestSchema,
  WaveSpeedHeygenVideo1p0ImageToVideoRequestSchema,
  WaveSpeedHeygenVideo1p0ReferenceToVideoRequestSchema,
  WaveSpeedHeygenVideo1p0TextToVideoRequestSchema,
  WaveSpeedHeygenVoiceRequestSchema,
  WaveSpeedHeygenVoiceTurboRequestSchema,
  WaveSpeedKwaivgiKlingImageV4p0EditRequestSchema,
  WaveSpeedKwaivgiKlingImageV4p0LongImageRequestSchema,
  WaveSpeedKwaivgiKlingImageV4p0TextToImageRequestSchema,
  WaveSpeedKwaivgiKlingV4p0FlashImageToVideoRequestSchema,
  WaveSpeedKwaivgiKlingV4p0FlashReferenceToVideoRequestSchema,
  WaveSpeedKwaivgiKlingV4p0FlashTextToVideoRequestSchema,
  WaveSpeedKwaivgiKlingV4p0FlashVideoEditRequestSchema,
  WaveSpeedKwaivgiKlingV4p0ImageToVideoRequestSchema,
  WaveSpeedKwaivgiKlingV4p0ReferenceToVideoRequestSchema,
  WaveSpeedKwaivgiKlingV4p0TextToVideoRequestSchema,
  WaveSpeedKwaivgiKlingV4p0VideoEditRequestSchema,
  WaveSpeedKwaivgiKlingV4p0VideoExtendRequestSchema,
  WaveSpeedKwaivgiKlingVideoO3ProVideoEditRequestSchema,
  WaveSpeedMetaMuseImage2TextToImageRequestSchema,
  WaveSpeedMetaMuseVideo2ReferenceToVideoRequestSchema,
  WaveSpeedMetaMuseVideo2TextToVideoRequestSchema,
  WaveSpeedMetaMuseVideo2VideoEditRequestSchema,
  WaveSpeedMicrosoftMaiImage2p7TextToImageRequestSchema,
  WaveSpeedMicrosoftMaiImage2p7EditRequestSchema,
  WaveSpeedMicrosoftMaiImage2p7FlashEditRequestSchema,
  WaveSpeedMicrosoftMaiImage2p7FlashTextToImageRequestSchema,
  WaveSpeedMinimaxH3HighspeedImageToVideoRequestSchema,
  WaveSpeedMinimaxH3HighspeedReferenceToVideoRequestSchema,
  WaveSpeedMinimaxH3HighspeedTextToVideoRequestSchema,
  WaveSpeedMinimaxH3ImageToVideoRequestSchema,
  WaveSpeedMinimaxH3LiteImageToVideoRequestSchema,
  WaveSpeedMinimaxH3LiteReferenceToVideoRequestSchema,
  WaveSpeedMinimaxH3LiteTextToVideoRequestSchema,
  WaveSpeedMinimaxH3ReferenceToVideoRequestSchema,
  WaveSpeedMinimaxH3TextToVideoRequestSchema,
  WaveSpeedMurekaAiMurekaV9GenerateBgmRequestSchema,
  WaveSpeedMurekaAiMurekaV9GenerateSongRequestSchema,
  WaveSpeedMurekaAiMurekaV9p5GenerateBgmRequestSchema,
  WaveSpeedMurekaAiMurekaV9p5GenerateSongRequestSchema,
  WaveSpeedMurekaAiMurekaV9p5PromptToSongRequestSchema,
  WaveSpeedMurekaAiMurekaV9p6GenerateBgmRequestSchema,
  WaveSpeedMurekaAiMurekaV9p6GenerateSongRequestSchema,
  WaveSpeedOpenaiGptImage2p5FlareEditRequestSchema,
  WaveSpeedOpenaiGptImage2p5FlareTextToImageRequestSchema,
  WaveSpeedOpenaiGptImage2p5SunburstEditRequestSchema,
  WaveSpeedOpenaiGptImage2p5SunburstTextToImageRequestSchema,
  WaveSpeedOpenaiGptImage2p6FlareEditRequestSchema,
  WaveSpeedOpenaiGptImage2p6FlareTextToImageRequestSchema,
  WaveSpeedOpenaiGptImage2p6SunburstEditRequestSchema,
  WaveSpeedOpenaiGptImage2p6SunburstTextToImageRequestSchema,
  WaveSpeedOpenaiGptImage2EditRequestSchema,
  WaveSpeedOpenaiGptImage2TextToImageRequestSchema,
  WaveSpeedPixversePixverseV7ImageToVideoRequestSchema,
  WaveSpeedPixversePixverseV7ReferenceToVideoRequestSchema,
  WaveSpeedPixversePixverseV7TextToVideoRequestSchema,
  WaveSpeedPrunaAiPVideo2ProImageToVideoRequestSchema,
  WaveSpeedRunwaymlAleph2RequestSchema,
  WaveSpeedSandAiMagi2ImageToVideoRequestSchema,
  WaveSpeedSandAiMagi2ReferenceToVideoRequestSchema,
  WaveSpeedSandAiMagi2TextToVideoRequestSchema,
  WaveSpeedSkyworkAiSkyreelsV4ImageToVideoRequestSchema,
  WaveSpeedSkyworkAiSkyreelsV4ReferenceToVideoRequestSchema,
  WaveSpeedSkyworkAiSkyreelsV4TextToVideoRequestSchema,
  WaveSpeedWavespeedAiMinimaxH3ImageToVideoRequestSchema,
  WaveSpeedWavespeedAiMinimaxH3ReferenceToVideoRequestSchema,
  WaveSpeedWavespeedAiMinimaxH3SingularityImageToVideoRequestSchema,
  WaveSpeedWavespeedAiMinimaxH3SingularityReferenceToVideoRequestSchema,
  WaveSpeedWavespeedAiMinimaxH3TextToVideoRequestSchema,
  WaveSpeedWavespeedAiMinimaxH3VideoEditRequestSchema,
  WaveSpeedXAiGrokImagineImageV2p0TextToImageRequestSchema,
  WaveSpeedXAiGrokImagineVideoV1p5ImageToVideoRequestSchema,
  WaveSpeedXAiGrokImagineVideoV1p5ReferenceToVideoRequestSchema,
} from "@apicity/wavespeed/zod";
import { z, type ZodObject, type ZodRawShape } from "zod";
import { storedImageFormats } from "./stored-image-formats.js";
import { OPERATIONS_BY_MEDIA, type InputLimit, type InputRules, type ItemParamSpec, type Media, type ModeSpec, type ModelEntry, type Operation, type PromptDialect, type PromptGuide, type RefRole, type WireSpec } from "./types.js";

type AnyObject = ZodObject<ZodRawShape>;

export type WaveSpeedSubmit = (request: Record<string, unknown>, signal?: AbortSignal) => Promise<WaveSpeedPredictionResponse>;

interface WaveSpeedEndpoint {
  family: string;
  dotPath: string;
  schema: AnyObject;
  operation?: Operation;
  input?: AnyObject;
  wrap?: (input: Record<string, unknown>) => Record<string, unknown>;
  entry?: Partial<Pick<ModelEntry, "operations" | "itemParams" | "inputLimits" | "refs" | "modes" | "rules" | "defaults" | "pinnedDefaults" | "prompt" | "dialect" | "outputLength" | "title">>;
}

type EndpointExtras = Omit<WaveSpeedEndpoint, "family" | "dotPath" | "schema">;

function endpoint(family: string, path: string, schema: unknown, extras: EndpointExtras = {}): WaveSpeedEndpoint {
  return { family, dotPath: `api.v3.${path}`, schema: schema as AnyObject, ...extras };
}

const ALEPH_KEYFRAME_MAX = 5;
const ALEPH_KEYFRAME_LIMIT = `First, last and timed keyframes together can't exceed ${ALEPH_KEYFRAME_MAX}`;

const ALEPH_KEYFRAME_TIME: ItemParamSpec = {
  name: "timestamp_s",
  label: "Time",
  valueType: "number",
  minimum: 0,
  exclusiveMinimum: true,
  unit: "s",
};

const AlephInputSchema = WaveSpeedRunwaymlAleph2RequestSchema
  .omit({ keyframe_images: true, keyframe_positions: true })
  .extend({
    first_frame: z.string().optional().describe("Keyframe image for the first frame of the edited video."),
    last_frame: z.string().optional().describe("Keyframe image for the last frame of the edited video."),
    keyframes: z.array(z.object({ url: z.string(), timestamp_s: z.number().positive().optional() }))
      .max(ALEPH_KEYFRAME_MAX)
      .optional()
      .describe("Keyframe images, each at a time in seconds into the source video."),
  })
  .superRefine((value, ctx) => {
    const keyframes = value.keyframes ?? [];
    if (keyframes.length + (value.first_frame ? 1 : 0) + (value.last_frame ? 1 : 0) > ALEPH_KEYFRAME_MAX) {
      ctx.addIssue({ code: "custom", path: ["keyframes"], message: ALEPH_KEYFRAME_LIMIT });
    }
    keyframes.forEach((keyframe, index) => {
      if (keyframe.timestamp_s === undefined) {
        ctx.addIssue({ code: "custom", path: ["keyframes"], message: `set keyframe ${index + 1}'s time in seconds` });
      }
    });
  });

function alephRequest(input: Record<string, unknown>): Record<string, unknown> {
  const { first_frame: first, last_frame: last, keyframes, ...request } = input as z.infer<typeof AlephInputSchema>;
  const placed = [
    ...(first ? [{ image: first, position: "first" }] : []),
    ...(keyframes ?? []).map((keyframe) => ({ image: keyframe.url, position: String(keyframe.timestamp_s) })),
    ...(last ? [{ image: last, position: "last" }] : []),
  ];
  if (placed.length === 0) return request;
  return { ...request, keyframe_images: placed.map((keyframe) => keyframe.image), keyframe_positions: placed.map((keyframe) => keyframe.position) };
}

const ALEPH: EndpointExtras = {
  operation: "edit_video",
  input: AlephInputSchema as unknown as AnyObject,
  wrap: alephRequest,
  entry: {
    itemParams: { keyframe: [ALEPH_KEYFRAME_TIME] },
    inputLimits: [{
      kind: "max",
      roles: [{ role: "first_frame" }, { role: "last_frame" }, { role: "keyframe" }],
      max: ALEPH_KEYFRAME_MAX,
      message: ALEPH_KEYFRAME_LIMIT,
    }],
  },
};

function gptImage26Input(schema: unknown): AnyObject {
  return storedImageFormats((schema as AnyObject).omit({ frame_count: true, frame_duration_ms: true }));
}

function markupWithoutMask(schema: AnyObject): AnyObject {
  return schema.superRefine((value, ctx) => {
    const record = value as Record<string, unknown>;
    if (record.markup_image && record.mask_image) {
      ctx.addIssue({ code: "custom", path: ["markup_image"], message: "can't be combined with a mask" });
    }
  }) as unknown as AnyObject;
}

const GPT_IMAGE_26: EndpointExtras = { input: gptImage26Input(WaveSpeedOpenaiGptImage2p6SunburstTextToImageRequestSchema) };
const GPT_IMAGE_26_FLARE: EndpointExtras = { input: gptImage26Input(WaveSpeedOpenaiGptImage2p6FlareTextToImageRequestSchema) };
const GPT_IMAGE_26_EDIT: EndpointExtras = { input: markupWithoutMask(gptImage26Input(WaveSpeedOpenaiGptImage2p6SunburstEditRequestSchema)) };
const GPT_IMAGE_26_FLARE_EDIT: EndpointExtras = { input: markupWithoutMask(gptImage26Input(WaveSpeedOpenaiGptImage2p6FlareEditRequestSchema)) };

function withoutMaskImage(schema: unknown): AnyObject {
  return z.object(Object.fromEntries(Object.entries((schema as AnyObject).shape).filter(([name]) => name !== "mask_image")));
}

function fastWithoutSound(schema: AnyObject): AnyObject {
  return schema.superRefine((value, ctx) => {
    const record = value as Record<string, unknown>;
    if (record.mode === "fast" && record.sound === true) {
      ctx.addIssue({ code: "custom", path: ["sound"], message: "fast mode can't generate sound" });
    }
  }) as unknown as AnyObject;
}

function flashVideoInput(schema: typeof WaveSpeedBytedanceSeedance2p5FlashImageToVideoRequestSchema | typeof WaveSpeedBytedanceSeedance2p5FlashReferenceToVideoRequestSchema): AnyObject {
  return schema.superRefine((value, ctx) => {
    if (value.output_format === "mov" && (value.resolution === "1080p" || value.resolution === "4k")) {
      ctx.addIssue({ code: "custom", path: ["output_format"], message: "MOV requires 480p or 720p" });
    }
  }) as unknown as AnyObject;
}

const MUREKA_FILE_IDS = ["reference_id", "vocal_id", "melody_id"] as const;

function durationWithoutFileIds(schema: AnyObject): AnyObject {
  const fileIds = MUREKA_FILE_IDS.filter((fileId) => fileId in schema.shape);
  const message = `Duration cannot be combined with ${fileIds.slice(0, -1).join(", ")} or ${fileIds.at(-1)}.`;
  return schema.superRefine((value, ctx) => {
    const record = value as Record<string, unknown>;
    if (record.duration !== undefined && fileIds.some((fileId) => record[fileId])) {
      ctx.addIssue({ code: "custom", path: ["duration"], message });
    }
  }) as unknown as AnyObject;
}

const MUREKA_SONG: EndpointExtras = { operation: "music", entry: { prompt: "lyrics" } };
const MUREKA_95_SONG: EndpointExtras = {
  ...MUREKA_SONG,
  input: durationWithoutFileIds(WaveSpeedMurekaAiMurekaV9p5GenerateSongRequestSchema as unknown as AnyObject),
};
const MUREKA_95_PROMPT_TO_SONG: EndpointExtras = {
  operation: "music",
  input: durationWithoutFileIds(WaveSpeedMurekaAiMurekaV9p5PromptToSongRequestSchema as unknown as AnyObject),
};

const SEEDANCE_REFERENCE_WINDOW = { minimum: 0, maximum: 30_000, maximumTotal: 30_000 };
const SEEDANCE_REFERENCE_CLIPS: InputRules = { refDurationMs: { video: SEEDANCE_REFERENCE_WINDOW, audio: SEEDANCE_REFERENCE_WINDOW } };
const SEEDANCE_FLASH_REFERENCES: EndpointExtras = {
  input: flashVideoInput(WaveSpeedBytedanceSeedance2p5FlashReferenceToVideoRequestSchema),
  entry: { rules: SEEDANCE_REFERENCE_CLIPS },
};

const SKYREELS_V4: EndpointExtras = { input: fastWithoutSound(WaveSpeedSkyworkAiSkyreelsV4TextToVideoRequestSchema as unknown as AnyObject) };

const SKYREELS_V4_IMAGE: EndpointExtras = {
  input: fastWithoutSound(WaveSpeedSkyworkAiSkyreelsV4ImageToVideoRequestSchema as unknown as AnyObject),
  entry: {
    refs: { first_frame: "image", last_frame: "last_image", image: null, video: null, audio: null, loop: null, keyframe: "images" },
    modes: [{ id: "i2v", label: "Frames", roles: ["first_frame", "last_frame", "keyframe"], requireAny: ["first_frame"] }],
  },
};

const WAN_PRIME_REFERENCES: EndpointExtras = {
  entry: { modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] }] },
};

const KEEP_1080P: EndpointExtras = { entry: { defaults: { resolution: "1080p" }, pinnedDefaults: ["resolution"] } };

const SEEDANCE_26_TEXT: EndpointExtras = {
  entry: { ...KEEP_1080P.entry, rules: SEEDANCE_REFERENCE_CLIPS },
};

const SEEDANCE_26_REFERENCES: EndpointExtras = {
  entry: {
    ...SEEDANCE_26_TEXT.entry,
    modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] }],
  },
};

const KLING_4_FRAME_LIMIT = "The first frame, keyframes and last frame together can't exceed 10 images";

const KLING_4_FRAMES: EndpointExtras = {
  entry: {
    ...KEEP_1080P.entry,
    modes: [{ id: "i2v", label: "Frames", roles: ["first_frame", "last_frame", "keyframe"], requireAny: ["first_frame"] }],
    inputLimits: [{ kind: "max", roles: [{ role: "first_frame" }, { role: "keyframe" }, { role: "last_frame" }], max: 10, message: KLING_4_FRAME_LIMIT }],
  },
};

const KLING_4_REFERENCE_LIMIT: InputLimit = {
  kind: "max",
  roles: [{ role: "image" }, { role: "video" }, { role: "audio" }],
  max: 15,
  message: "Reference images, videos and audio together can't exceed 15 files",
};

const KLING_4_AUDIO_CLIPS = { minimum: 5_000, maximum: 30_000, maximumTotal: 90_000 };

const KLING_4_REFERENCES: EndpointExtras = {
  entry: { ...KEEP_1080P.entry, inputLimits: [KLING_4_REFERENCE_LIMIT], rules: { refDurationMs: { audio: KLING_4_AUDIO_CLIPS } } },
};

const KLING_IMAGE_LONG: EndpointExtras = {
  operation: "text_to_image",
  entry: {
    operations: ["text_to_image", "edit_image"],
    modes: [
      { id: "ecommerce", label: "Product page", roles: ["image"], requireAny: ["image"], fixed: { page_type: "ecommerce" } },
      { id: "webpage", label: "Webpage", roles: ["image"], fixed: { page_type: "webpage" } },
    ],
  },
};

const KLING_4_EDIT: EndpointExtras = {
  entry: { ...KEEP_1080P.entry, rules: { refDurationMs: { audio: KLING_4_AUDIO_CLIPS } } },
};

const HAPPYWAN_CLIP_WINDOW = { minimum: 2_000, maximum: 45_000, maximumTotal: 45_000 };
const HAPPYWAN_RULES = { refDurationMs: { video: HAPPYWAN_CLIP_WINDOW, audio: HAPPYWAN_CLIP_WINDOW } };
const HAPPYWAN_FRAMES: EndpointExtras = {
  entry: { modes: [{ id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"], requireAny: ["first_frame", "last_frame"] }] },
};
const HAPPYWAN_REFERENCES: EndpointExtras = {
  entry: {
    modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] }],
    rules: HAPPYWAN_RULES,
  },
};
const HAPPYWAN_EDIT: EndpointExtras = { entry: { outputLength: "video", rules: HAPPYWAN_RULES } };
const HAPPYWAN_EXTEND: EndpointExtras = { entry: { rules: HAPPYWAN_RULES } };
const HAPPYWAN_MOTION: EndpointExtras = {
  operation: "motion_control",
  entry: { outputLength: "video", rules: { refDurationMs: { video: HAPPYWAN_CLIP_WINDOW } } },
};
const HAPPYWAN_AVATAR: EndpointExtras = {
  operation: "lip_sync",
  entry: { outputLength: "audio", rules: { refDurationMs: { audio: HAPPYWAN_CLIP_WINDOW } } },
};
const HAPPYWAN_PRIME_FRAMES: EndpointExtras = { entry: { ...KEEP_1080P.entry, ...HAPPYWAN_FRAMES.entry } };
const HAPPYWAN_PRIME_REFERENCES: EndpointExtras = { entry: { ...KEEP_1080P.entry, ...HAPPYWAN_REFERENCES.entry } };
const HAPPYWAN_PRIME_EDIT: EndpointExtras = { entry: { ...KEEP_1080P.entry, ...HAPPYWAN_EDIT.entry } };
const HAPPYWAN_PRIME_EXTEND: EndpointExtras = { entry: { ...KEEP_1080P.entry, ...HAPPYWAN_EXTEND.entry } };
const HAPPYWAN_PRIME_MOTION: EndpointExtras = { operation: "motion_control", entry: { ...KEEP_1080P.entry, ...HAPPYWAN_MOTION.entry } };
const HAPPYWAN_PRIME_AVATAR: EndpointExtras = { operation: "lip_sync", entry: { ...KEEP_1080P.entry, ...HAPPYWAN_AVATAR.entry } };

const MUSE_2_EDIT: EndpointExtras = {
  entry: {
    outputLength: "video",
    rules: { refDurationMs: { video: { minimum: 4_000, maximum: 30_000, maximumTotal: 30_000 } } },
  },
};

const PIXVERSE_V7_CLIPS = { minimum: 3_000, maximum: 30_000, maximumTotal: 30_000 };

function pixverseV7R2vRequest(input: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(input.images)) return input;
  return {
    ...input,
    images: input.images.map((item, index) => (
      item !== null && typeof item === "object" && !("ref_name" in item)
        ? { ...(item as Record<string, unknown>), ref_name: `image${index + 1}` }
        : item
    )),
  };
}

const PIXVERSE_V7_REFERENCES: EndpointExtras = {
  wrap: pixverseV7R2vRequest,
  entry: {
    ...KEEP_1080P.entry,
    modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video"] }],
    rules: { refDurationMs: { video: PIXVERSE_V7_CLIPS, audio: PIXVERSE_V7_CLIPS } },
  },
};

const Flux31VideoReferenceInputSchema = WaveSpeedBlackForestLabsFlux3p1VideoReferenceToVideoRequestSchema.superRefine((value, ctx) => {
  const record = value as Record<string, unknown>;
  const count = (field: string) => Array.isArray(record[field]) ? record[field].length : 0;
  if (count("images") + count("videos") + count("audios") > 8) {
    ctx.addIssue({ code: "custom", path: ["images"], message: "Reference images, videos and audio together can't exceed 8 files" });
  }
}) as unknown as AnyObject;

const FLUX_31_VIDEO_REFERENCES: EndpointExtras = {
  input: Flux31VideoReferenceInputSchema,
  entry: {
    ...KEEP_1080P.entry,
    modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] }],
    inputLimits: [{
      kind: "max",
      roles: [{ role: "image" }, { role: "video" }, { role: "audio" }],
      max: 8,
      message: "Reference images, videos and audio together can't exceed 8 files",
    }],
  },
};

const MINIMAX_H3_TIER_REFERENCES: EndpointExtras = {
  entry: { modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video"] }] },
};

const MINIMAX_H3_OPEN_REFERENCES: EndpointExtras = {
  entry: { modes: [{ id: "r2v", label: "References", roles: ["image", "video", "audio"], requireAny: ["image", "video", "audio"] }] },
};

const SEEDANCE_FLASH_MOTION: EndpointExtras = {
  operation: "motion_control",
  entry: { outputLength: "video", rules: { refDurationMs: { video: { minimum: 4_000, maximum: 30_000, maximumTotal: 30_000 } } } },
};

const WAVESPEED_ENDPOINTS: Readonly<Record<string, WaveSpeedEndpoint>> = {
  "openai/gpt-image-2.6-sunburst/text-to-image": endpoint("GPT Image 2.6 Sunburst", "openai.gptImage2p6Sunburst.textToImage", WaveSpeedOpenaiGptImage2p6SunburstTextToImageRequestSchema, GPT_IMAGE_26),
  "openai/gpt-image-2.6-sunburst/edit": endpoint("GPT Image 2.6 Sunburst", "openai.gptImage2p6Sunburst.edit", WaveSpeedOpenaiGptImage2p6SunburstEditRequestSchema, GPT_IMAGE_26_EDIT),
  "openai/gpt-image-2.6-flare/text-to-image": endpoint("GPT Image 2.6 Flare", "openai.gptImage2p6Flare.textToImage", WaveSpeedOpenaiGptImage2p6FlareTextToImageRequestSchema, GPT_IMAGE_26_FLARE),
  "openai/gpt-image-2.6-flare/edit": endpoint("GPT Image 2.6 Flare", "openai.gptImage2p6Flare.edit", WaveSpeedOpenaiGptImage2p6FlareEditRequestSchema, GPT_IMAGE_26_FLARE_EDIT),
  "openai/gpt-image-2.5-sunburst/text-to-image": endpoint("GPT Image 2.5 Sunburst", "openai.gptImage2p5Sunburst.textToImage", WaveSpeedOpenaiGptImage2p5SunburstTextToImageRequestSchema),
  "openai/gpt-image-2.5-sunburst/edit": endpoint("GPT Image 2.5 Sunburst", "openai.gptImage2p5Sunburst.edit", WaveSpeedOpenaiGptImage2p5SunburstEditRequestSchema),
  "openai/gpt-image-2.5-flare/text-to-image": endpoint("GPT Image 2.5 Flare", "openai.gptImage2p5Flare.textToImage", WaveSpeedOpenaiGptImage2p5FlareTextToImageRequestSchema),
  "openai/gpt-image-2.5-flare/edit": endpoint("GPT Image 2.5 Flare", "openai.gptImage2p5Flare.edit", WaveSpeedOpenaiGptImage2p5FlareEditRequestSchema),
  "openai/gpt-image-2/text-to-image": endpoint("GPT Image 2", "openai.gptImage2.textToImage", WaveSpeedOpenaiGptImage2TextToImageRequestSchema),
  "openai/gpt-image-2/edit": endpoint("GPT Image 2", "openai.gptImage2.edit", WaveSpeedOpenaiGptImage2EditRequestSchema),
  "kwaivgi/kling-image-v4.0/text-to-image": endpoint("Kling 4.0 Image", "kwaivgi.klingImageV4p0.textToImage", WaveSpeedKwaivgiKlingImageV4p0TextToImageRequestSchema),
  "kwaivgi/kling-image-v4.0/edit": endpoint("Kling 4.0 Image", "kwaivgi.klingImageV4p0.edit", WaveSpeedKwaivgiKlingImageV4p0EditRequestSchema),
  "kwaivgi/kling-image-v4.0/long-image": endpoint("Kling 4.0 Long Image", "kwaivgi.klingImageV4p0.longImage", WaveSpeedKwaivgiKlingImageV4p0LongImageRequestSchema, KLING_IMAGE_LONG),
  "google/nano-banana-3/text-to-image": endpoint("Nano Banana 3", "google.nanoBanana3.textToImage", WaveSpeedGoogleNanoBanana3TextToImageRequestSchema),
  "google/nano-banana-3/edit": endpoint("Nano Banana 3", "google.nanoBanana3.edit", WaveSpeedGoogleNanoBanana3EditRequestSchema, { input: withoutMaskImage(WaveSpeedGoogleNanoBanana3EditRequestSchema) }),
  "google/nano-banana-3/upscale": endpoint("Nano Banana 3 Upscale", "google.nanoBanana3.upscale", WaveSpeedGoogleNanoBanana3UpscaleRequestSchema, { operation: "edit_image", entry: { title: "Nano Banana 3 Upscale (WaveSpeed)" } }),
  "google/nano-banana-2.1/text-to-image": endpoint("Nano Banana 2.1", "google.nanoBanana2p1.textToImage", WaveSpeedGoogleNanoBanana2p1TextToImageRequestSchema),
  "google/nano-banana-2.1/edit": endpoint("Nano Banana 2.1", "google.nanoBanana2p1.edit", WaveSpeedGoogleNanoBanana2p1EditRequestSchema),
  "x-ai/grok-imagine-image-v2.0/text-to-image": endpoint("Grok Imagine Image 2.0", "xAi.grokImagineImageV2p0.textToImage", WaveSpeedXAiGrokImagineImageV2p0TextToImageRequestSchema),
  "bytedance/seedream-v5.5": endpoint("Seedream 5.5", "bytedance.seedreamV5p5", WaveSpeedBytedanceSeedreamV5p5RequestSchema, { operation: "text_to_image" }),
  "bytedance/seedream-v5.5/edit": endpoint("Seedream 5.5", "bytedance.seedreamV5p5.edit", WaveSpeedBytedanceSeedreamV5p5EditRequestSchema),
  "black-forest-labs/flux-3.1-image/text-to-image": endpoint("FLUX 3.1 Image", "blackForestLabs.flux3p1Image.textToImage", WaveSpeedBlackForestLabsFlux3p1ImageTextToImageRequestSchema),
  "black-forest-labs/flux-3.1-image/edit": endpoint("FLUX 3.1 Image", "blackForestLabs.flux3p1Image.edit", WaveSpeedBlackForestLabsFlux3p1ImageEditRequestSchema, { input: withoutMaskImage(WaveSpeedBlackForestLabsFlux3p1ImageEditRequestSchema) }),
  "meta/muse-image-2/text-to-image": endpoint("Muse Image 2", "meta.museImage2.textToImage", WaveSpeedMetaMuseImage2TextToImageRequestSchema),
  "meta/muse-video-2/text-to-video": endpoint("Muse Video 2", "meta.museVideo2.textToVideo", WaveSpeedMetaMuseVideo2TextToVideoRequestSchema),
  "meta/muse-video-2/reference-to-video": endpoint("Muse Video 2", "meta.museVideo2.referenceToVideo", WaveSpeedMetaMuseVideo2ReferenceToVideoRequestSchema),
  "meta/muse-video-2/video-edit": endpoint("Muse Video 2", "meta.museVideo2.videoEdit", WaveSpeedMetaMuseVideo2VideoEditRequestSchema, MUSE_2_EDIT),
  "pixverse/pixverse-v7/text-to-video": endpoint("PixVerse V7", "pixverse.pixverseV7.textToVideo", WaveSpeedPixversePixverseV7TextToVideoRequestSchema, KEEP_1080P),
  "pixverse/pixverse-v7/image-to-video": endpoint("PixVerse V7", "pixverse.pixverseV7.imageToVideo", WaveSpeedPixversePixverseV7ImageToVideoRequestSchema, KEEP_1080P),
  "pixverse/pixverse-v7/reference-to-video": endpoint("PixVerse V7", "pixverse.pixverseV7.referenceToVideo", WaveSpeedPixversePixverseV7ReferenceToVideoRequestSchema, PIXVERSE_V7_REFERENCES),
  "bytedance/seedance-2.5/text-to-video": endpoint("Seedance 2.5", "bytedance.seedance2p5.textToVideo", WaveSpeedBytedanceSeedance2p5TextToVideoRequestSchema),
  "bytedance/seedance-2.5-flash/image-to-video": endpoint("Seedance 2.5 Flash", "bytedance.seedance2p5Flash.imageToVideo", WaveSpeedBytedanceSeedance2p5FlashImageToVideoRequestSchema, { input: flashVideoInput(WaveSpeedBytedanceSeedance2p5FlashImageToVideoRequestSchema) }),
  "bytedance/seedance-2.5-flash/image-to-video-turbo": endpoint("Seedance 2.5 Flash Turbo", "bytedance.seedance2p5Flash.imageToVideoTurbo", WaveSpeedBytedanceSeedance2p5FlashImageToVideoTurboRequestSchema, { operation: "image_to_video" }),
  "bytedance/seedance-2.5-flash/motion-control": endpoint("Seedance 2.5 Flash", "bytedance.seedance2p5Flash.motionControl", WaveSpeedBytedanceSeedance2p5FlashMotionControlRequestSchema, SEEDANCE_FLASH_MOTION),
  "bytedance/seedance-2.5-flash/reference-to-video": endpoint("Seedance 2.5 Flash", "bytedance.seedance2p5Flash.referenceToVideo", WaveSpeedBytedanceSeedance2p5FlashReferenceToVideoRequestSchema, SEEDANCE_FLASH_REFERENCES),
  "bytedance/seedance-2.5/image-to-video": endpoint("Seedance 2.5", "bytedance.seedance2p5.imageToVideo", WaveSpeedBytedanceSeedance2p5ImageToVideoRequestSchema),
  "bytedance/seedance-2.5/reference-to-video": endpoint("Seedance 2.5", "bytedance.seedance2p5.referenceToVideo", WaveSpeedBytedanceSeedance2p5ReferenceToVideoRequestSchema),
  "bytedance/seedance-2.5/video-edit": endpoint("Seedance 2.5", "bytedance.seedance2p5.videoEdit", WaveSpeedBytedanceSeedance2p5VideoEditRequestSchema),
  "bytedance/seedance-2.6/text-to-video": endpoint("Seedance 2.6", "bytedance.seedance2p6.textToVideo", WaveSpeedBytedanceSeedance2p6TextToVideoRequestSchema, SEEDANCE_26_TEXT),
  "bytedance/seedance-2.6/image-to-video": endpoint("Seedance 2.6", "bytedance.seedance2p6.imageToVideo", WaveSpeedBytedanceSeedance2p6ImageToVideoRequestSchema, KEEP_1080P),
  "bytedance/seedance-2.6/reference-to-video": endpoint("Seedance 2.6", "bytedance.seedance2p6.referenceToVideo", WaveSpeedBytedanceSeedance2p6ReferenceToVideoRequestSchema, SEEDANCE_26_REFERENCES),
  "bytedance/seedance-2.6/video-edit": endpoint("Seedance 2.6", "bytedance.seedance2p6.videoEdit", WaveSpeedBytedanceSeedance2p6VideoEditRequestSchema, KEEP_1080P),
  "bytedance/seedance-2.6/video-extend": endpoint("Seedance 2.6", "bytedance.seedance2p6.videoExtend", WaveSpeedBytedanceSeedance2p6VideoExtendRequestSchema, KEEP_1080P),
  "bytedance/seedance-2.6-flash/text-to-video": endpoint("Seedance 2.6 Flash", "bytedance.seedance2p6Flash.textToVideo", WaveSpeedBytedanceSeedance2p6FlashTextToVideoRequestSchema, SEEDANCE_26_TEXT),
  "bytedance/seedance-2.6-flash/image-to-video": endpoint("Seedance 2.6 Flash", "bytedance.seedance2p6Flash.imageToVideo", WaveSpeedBytedanceSeedance2p6FlashImageToVideoRequestSchema, KEEP_1080P),
  "bytedance/seedance-2.6-flash/reference-to-video": endpoint("Seedance 2.6 Flash", "bytedance.seedance2p6Flash.referenceToVideo", WaveSpeedBytedanceSeedance2p6FlashReferenceToVideoRequestSchema, SEEDANCE_26_REFERENCES),
  "bytedance/seedance-2.6-flash/video-edit": endpoint("Seedance 2.6 Flash", "bytedance.seedance2p6Flash.videoEdit", WaveSpeedBytedanceSeedance2p6FlashVideoEditRequestSchema, KEEP_1080P),
  "bytedance/seedance-2.6-flash/video-extend": endpoint("Seedance 2.6 Flash", "bytedance.seedance2p6Flash.videoExtend", WaveSpeedBytedanceSeedance2p6FlashVideoExtendRequestSchema, KEEP_1080P),
  "bytedance/seedance-2.0/text-to-video": endpoint("Seedance 2.0", "bytedance.seedance2p0.textToVideo", WaveSpeedBytedanceSeedance2p0TextToVideoRequestSchema),
  "bytedance/seedance-2.0/image-to-video": endpoint("Seedance 2.0", "bytedance.seedance2p0.imageToVideo", WaveSpeedBytedanceSeedance2p0ImageToVideoRequestSchema),
  "bytedance/seedance-2.0/reference-to-video": endpoint("Seedance 2.0", "bytedance.seedance2p0.referenceToVideo", WaveSpeedBytedanceSeedance2p0ReferenceToVideoRequestSchema),
  "bytedance/seedance-2.0/video-edit": endpoint("Seedance 2.0", "bytedance.seedance2p0.videoEdit", WaveSpeedBytedanceSeedance2p0VideoEditRequestSchema),
  "minimax/h3/text-to-video": endpoint("MiniMax H3", "minimax.h3.textToVideo", WaveSpeedMinimaxH3TextToVideoRequestSchema),
  "microsoft/mai-image-2.7/text-to-image": endpoint("MAI Image 2.7", "microsoft.maiImage2p7.textToImage", WaveSpeedMicrosoftMaiImage2p7TextToImageRequestSchema),
  "microsoft/mai-image-2.7/edit": endpoint("MAI Image 2.7", "microsoft.maiImage2p7.edit", WaveSpeedMicrosoftMaiImage2p7EditRequestSchema),
  "microsoft/mai-image-2.7-flash/text-to-image": endpoint("MAI Image 2.7 Flash", "microsoft.maiImage2p7Flash.textToImage", WaveSpeedMicrosoftMaiImage2p7FlashTextToImageRequestSchema),
  "microsoft/mai-image-2.7-flash/edit": endpoint("MAI Image 2.7 Flash", "microsoft.maiImage2p7Flash.edit", WaveSpeedMicrosoftMaiImage2p7FlashEditRequestSchema),
  "minimax/h3/image-to-video": endpoint("MiniMax H3", "minimax.h3.imageToVideo", WaveSpeedMinimaxH3ImageToVideoRequestSchema),
  "minimax/h3/reference-to-video": endpoint("MiniMax H3", "minimax.h3.referenceToVideo", WaveSpeedMinimaxH3ReferenceToVideoRequestSchema),
  "minimax/h3-highspeed/text-to-video": endpoint("MiniMax H3 Highspeed", "minimax.h3Highspeed.textToVideo", WaveSpeedMinimaxH3HighspeedTextToVideoRequestSchema),
  "minimax/h3-highspeed/image-to-video": endpoint("MiniMax H3 Highspeed", "minimax.h3Highspeed.imageToVideo", WaveSpeedMinimaxH3HighspeedImageToVideoRequestSchema),
  "minimax/h3-highspeed/reference-to-video": endpoint("MiniMax H3 Highspeed", "minimax.h3Highspeed.referenceToVideo", WaveSpeedMinimaxH3HighspeedReferenceToVideoRequestSchema, MINIMAX_H3_TIER_REFERENCES),
  "minimax/h3-lite/text-to-video": endpoint("MiniMax H3 Lite", "minimax.h3Lite.textToVideo", WaveSpeedMinimaxH3LiteTextToVideoRequestSchema),
  "minimax/h3-lite/image-to-video": endpoint("MiniMax H3 Lite", "minimax.h3Lite.imageToVideo", WaveSpeedMinimaxH3LiteImageToVideoRequestSchema),
  "minimax/h3-lite/reference-to-video": endpoint("MiniMax H3 Lite", "minimax.h3Lite.referenceToVideo", WaveSpeedMinimaxH3LiteReferenceToVideoRequestSchema, MINIMAX_H3_TIER_REFERENCES),
  "wavespeed-ai/minimax-h3/text-to-video": endpoint("MiniMax H3 Open", "wavespeedAi.minimaxH3.textToVideo", WaveSpeedWavespeedAiMinimaxH3TextToVideoRequestSchema),
  "wavespeed-ai/minimax-h3/image-to-video": endpoint("MiniMax H3 Open", "wavespeedAi.minimaxH3.imageToVideo", WaveSpeedWavespeedAiMinimaxH3ImageToVideoRequestSchema),
  "wavespeed-ai/minimax-h3/reference-to-video": endpoint("MiniMax H3 Open", "wavespeedAi.minimaxH3.referenceToVideo", WaveSpeedWavespeedAiMinimaxH3ReferenceToVideoRequestSchema, MINIMAX_H3_OPEN_REFERENCES),
  "wavespeed-ai/minimax-h3/video-edit": endpoint("MiniMax H3", "wavespeedAi.minimaxH3.videoEdit", WaveSpeedWavespeedAiMinimaxH3VideoEditRequestSchema),
  "wavespeed-ai/minimax-h3-singularity/image-to-video": endpoint("MiniMax H3 Singularity", "wavespeedAi.minimaxH3Singularity.imageToVideo", WaveSpeedWavespeedAiMinimaxH3SingularityImageToVideoRequestSchema),
  "wavespeed-ai/minimax-h3-singularity/reference-to-video": endpoint("MiniMax H3 Singularity", "wavespeedAi.minimaxH3Singularity.referenceToVideo", WaveSpeedWavespeedAiMinimaxH3SingularityReferenceToVideoRequestSchema, MINIMAX_H3_OPEN_REFERENCES),
  "alibaba/happywan/text-to-video": endpoint("HappyWan", "alibaba.happywan.textToVideo", WaveSpeedAlibabaHappywanTextToVideoRequestSchema),
  "alibaba/happywan/image-to-video": endpoint("HappyWan", "alibaba.happywan.imageToVideo", WaveSpeedAlibabaHappywanImageToVideoRequestSchema, HAPPYWAN_FRAMES),
  "alibaba/happywan/reference-to-video": endpoint("HappyWan", "alibaba.happywan.referenceToVideo", WaveSpeedAlibabaHappywanReferenceToVideoRequestSchema, HAPPYWAN_REFERENCES),
  "alibaba/happywan/video-edit": endpoint("HappyWan", "alibaba.happywan.videoEdit", WaveSpeedAlibabaHappywanVideoEditRequestSchema, HAPPYWAN_EDIT),
  "alibaba/happywan/video-extend": endpoint("HappyWan", "alibaba.happywan.videoExtend", WaveSpeedAlibabaHappywanVideoExtendRequestSchema, HAPPYWAN_EXTEND),
  "alibaba/happywan/motion-control": endpoint("HappyWan", "alibaba.happywan.motionControl", WaveSpeedAlibabaHappywanMotionControlRequestSchema, HAPPYWAN_MOTION),
  "alibaba/happywan/talking-avatar": endpoint("HappyWan", "alibaba.happywan.talkingAvatar", WaveSpeedAlibabaHappywanTalkingAvatarRequestSchema, HAPPYWAN_AVATAR),
  "alibaba/happywan-prime/text-to-video": endpoint("HappyWan Prime", "alibaba.happywanPrime.textToVideo", WaveSpeedAlibabaHappywanPrimeTextToVideoRequestSchema, KEEP_1080P),
  "alibaba/happywan-prime/image-to-video": endpoint("HappyWan Prime", "alibaba.happywanPrime.imageToVideo", WaveSpeedAlibabaHappywanPrimeImageToVideoRequestSchema, HAPPYWAN_PRIME_FRAMES),
  "alibaba/happywan-prime/reference-to-video": endpoint("HappyWan Prime", "alibaba.happywanPrime.referenceToVideo", WaveSpeedAlibabaHappywanPrimeReferenceToVideoRequestSchema, HAPPYWAN_PRIME_REFERENCES),
  "alibaba/happywan-prime/video-edit": endpoint("HappyWan Prime", "alibaba.happywanPrime.videoEdit", WaveSpeedAlibabaHappywanPrimeVideoEditRequestSchema, HAPPYWAN_PRIME_EDIT),
  "alibaba/happywan-prime/video-extend": endpoint("HappyWan Prime", "alibaba.happywanPrime.videoExtend", WaveSpeedAlibabaHappywanPrimeVideoExtendRequestSchema, HAPPYWAN_PRIME_EXTEND),
  "alibaba/happywan-prime/motion-control": endpoint("HappyWan Prime", "alibaba.happywanPrime.motionControl", WaveSpeedAlibabaHappywanPrimeMotionControlRequestSchema, HAPPYWAN_PRIME_MOTION),
  "alibaba/happywan-prime/talking-avatar": endpoint("HappyWan Prime", "alibaba.happywanPrime.talkingAvatar", WaveSpeedAlibabaHappywanPrimeTalkingAvatarRequestSchema, HAPPYWAN_PRIME_AVATAR),
  "alibaba/wan-3.0/text-to-video": endpoint("Wan 3.0", "alibaba.wan3p0.textToVideo", WaveSpeedAlibabaWan3p0TextToVideoRequestSchema),
  "alibaba/wan-3.0/image-to-video": endpoint("Wan 3.0", "alibaba.wan3p0.imageToVideo", WaveSpeedAlibabaWan3p0ImageToVideoRequestSchema),
  "alibaba/wan-3.0/reference-to-video": endpoint("Wan 3.0", "alibaba.wan3p0.referenceToVideo", WaveSpeedAlibabaWan3p0ReferenceToVideoRequestSchema),
  "alibaba/wan-3.0/video-edit": endpoint("Wan 3.0", "alibaba.wan3p0.videoEdit", WaveSpeedAlibabaWan3p0VideoEditRequestSchema),
  "alibaba/wan-3.0/video-extend": endpoint("Wan 3.0", "alibaba.wan3p0.videoExtend", WaveSpeedAlibabaWan3p0VideoExtendRequestSchema),
  "alibaba/wan-3.0-prime/text-to-video": endpoint("Wan 3.0 Prime", "alibaba.wan3p0Prime.textToVideo", WaveSpeedAlibabaWan3p0PrimeTextToVideoRequestSchema),
  "alibaba/wan-3.0-prime/image-to-video": endpoint("Wan 3.0 Prime", "alibaba.wan3p0Prime.imageToVideo", WaveSpeedAlibabaWan3p0PrimeImageToVideoRequestSchema),
  "alibaba/wan-3.0-prime/reference-to-video": endpoint("Wan 3.0 Prime", "alibaba.wan3p0Prime.referenceToVideo", WaveSpeedAlibabaWan3p0PrimeReferenceToVideoRequestSchema, WAN_PRIME_REFERENCES),
  "alibaba/wan-3.0-prime/video-edit": endpoint("Wan 3.0 Prime", "alibaba.wan3p0Prime.videoEdit", WaveSpeedAlibabaWan3p0PrimeVideoEditRequestSchema),
  "alibaba/wan-3.0-prime/video-extend": endpoint("Wan 3.0 Prime", "alibaba.wan3p0Prime.videoExtend", WaveSpeedAlibabaWan3p0PrimeVideoExtendRequestSchema),
  "alibaba/wan-2.7/video-edit": endpoint("Wan 2.7", "alibaba.wan2p7.videoEdit", WaveSpeedAlibabaWan2p7VideoEditRequestSchema),
  "alibaba/happyhorse-1.1/image-to-video": endpoint("HappyHorse 1.1", "alibaba.happyhorse1p1.imageToVideo", WaveSpeedAlibabaHappyhorse1p1ImageToVideoRequestSchema),
  "alibaba/happyhorse-1.1/reference-to-video": endpoint("HappyHorse 1.1", "alibaba.happyhorse1p1.referenceToVideo", WaveSpeedAlibabaHappyhorse1p1ReferenceToVideoRequestSchema),
  "alibaba/happyhorse-1.0/video-edit": endpoint("HappyHorse 1.0", "alibaba.happyhorse1p0.videoEdit", WaveSpeedAlibabaHappyhorse1p0VideoEditRequestSchema),
  "google/gemini-omni-1.1-flash/text-to-video": endpoint("Gemini Omni 1.1 Flash", "google.geminiOmni1p1Flash.textToVideo", WaveSpeedGoogleGeminiOmni1p1FlashTextToVideoRequestSchema),
  "google/gemini-omni-1.1-flash/image-to-video": endpoint("Gemini Omni 1.1 Flash", "google.geminiOmni1p1Flash.imageToVideo", WaveSpeedGoogleGeminiOmni1p1FlashImageToVideoRequestSchema),
  "google/gemini-omni-1.1-flash/reference-to-video": endpoint("Gemini Omni 1.1 Flash", "google.geminiOmni1p1Flash.referenceToVideo", WaveSpeedGoogleGeminiOmni1p1FlashReferenceToVideoRequestSchema),
  "google/gemini-omni-1.1-flash/video-edit": endpoint("Gemini Omni 1.1 Flash", "google.geminiOmni1p1Flash.videoEdit", WaveSpeedGoogleGeminiOmni1p1FlashVideoEditRequestSchema),
  "google/gemini-omni-1.2-flash/text-to-video": endpoint("Gemini Omni 1.2 Flash", "google.geminiOmni1p2Flash.textToVideo", WaveSpeedGoogleGeminiOmni1p2FlashTextToVideoRequestSchema),
  "google/gemini-omni-1.2-flash/reference-to-video": endpoint("Gemini Omni 1.2 Flash", "google.geminiOmni1p2Flash.referenceToVideo", WaveSpeedGoogleGeminiOmni1p2FlashReferenceToVideoRequestSchema),
  "google/gemini-omni-1.2-flash/video-edit": endpoint("Gemini Omni 1.2 Flash", "google.geminiOmni1p2Flash.videoEdit", WaveSpeedGoogleGeminiOmni1p2FlashVideoEditRequestSchema),
  "black-forest-labs/flux-3/text-to-video": endpoint("FLUX 3", "blackForestLabs.flux3.textToVideo", WaveSpeedBlackForestLabsFlux3TextToVideoRequestSchema),
  "black-forest-labs/flux-3/image-to-video": endpoint("FLUX 3", "blackForestLabs.flux3.imageToVideo", WaveSpeedBlackForestLabsFlux3ImageToVideoRequestSchema),
  "black-forest-labs/flux-3.1-video/text-to-video": endpoint("FLUX 3.1 Video", "blackForestLabs.flux3p1Video.textToVideo", WaveSpeedBlackForestLabsFlux3p1VideoTextToVideoRequestSchema, KEEP_1080P),
  "black-forest-labs/flux-3.1-video/image-to-video": endpoint("FLUX 3.1 Video", "blackForestLabs.flux3p1Video.imageToVideo", WaveSpeedBlackForestLabsFlux3p1VideoImageToVideoRequestSchema, KEEP_1080P),
  "black-forest-labs/flux-3.1-video/reference-to-video": endpoint("FLUX 3.1 Video", "blackForestLabs.flux3p1Video.referenceToVideo", WaveSpeedBlackForestLabsFlux3p1VideoReferenceToVideoRequestSchema, FLUX_31_VIDEO_REFERENCES),
  "black-forest-labs/flux-3.1-video/video-edit": endpoint("FLUX 3.1 Video", "blackForestLabs.flux3p1Video.videoEdit", WaveSpeedBlackForestLabsFlux3p1VideoVideoEditRequestSchema, KEEP_1080P),
  "heygen/video-1.0/text-to-video": endpoint("HeyGen Video", "heygen.video1p0.textToVideo", WaveSpeedHeygenVideo1p0TextToVideoRequestSchema),
  "heygen/video-1.0/image-to-video": endpoint("HeyGen Video", "heygen.video1p0.imageToVideo", WaveSpeedHeygenVideo1p0ImageToVideoRequestSchema),
  "heygen/video-1.0/reference-to-video": endpoint("HeyGen Video", "heygen.video1p0.referenceToVideo", WaveSpeedHeygenVideo1p0ReferenceToVideoRequestSchema),
  "skywork-ai/skyreels-v4/text-to-video": endpoint("SkyReels V4", "skyworkAi.skyreelsV4.textToVideo", WaveSpeedSkyworkAiSkyreelsV4TextToVideoRequestSchema, SKYREELS_V4),
  "skywork-ai/skyreels-v4/reference-to-video": endpoint("SkyReels V4", "skyworkAi.skyreelsV4.referenceToVideo", WaveSpeedSkyworkAiSkyreelsV4ReferenceToVideoRequestSchema, { input: fastWithoutSound(WaveSpeedSkyworkAiSkyreelsV4ReferenceToVideoRequestSchema as unknown as AnyObject) }),
  "skywork-ai/skyreels-v4/image-to-video": endpoint("SkyReels V4", "skyworkAi.skyreelsV4.imageToVideo", WaveSpeedSkyworkAiSkyreelsV4ImageToVideoRequestSchema, SKYREELS_V4_IMAGE),
  "pruna-ai/p-video-2-pro/image-to-video": endpoint("P-Video 2 Pro", "prunaAi.pVideo2Pro.imageToVideo", WaveSpeedPrunaAiPVideo2ProImageToVideoRequestSchema),
  "x-ai/grok-imagine-video-v1.5/image-to-video": endpoint("Grok Imagine Video 1.5", "xAi.grokImagineVideoV1p5.imageToVideo", WaveSpeedXAiGrokImagineVideoV1p5ImageToVideoRequestSchema),
  "x-ai/grok-imagine-video-v1.5/reference-to-video": endpoint("Grok Imagine Video 1.5", "xAi.grokImagineVideoV1p5.referenceToVideo", WaveSpeedXAiGrokImagineVideoV1p5ReferenceToVideoRequestSchema),
  "kwaivgi/kling-v4.0/text-to-video": endpoint("Kling 4.0", "kwaivgi.klingV4p0.textToVideo", WaveSpeedKwaivgiKlingV4p0TextToVideoRequestSchema, KEEP_1080P),
  "kwaivgi/kling-v4.0/image-to-video": endpoint("Kling 4.0", "kwaivgi.klingV4p0.imageToVideo", WaveSpeedKwaivgiKlingV4p0ImageToVideoRequestSchema, KLING_4_FRAMES),
  "kwaivgi/kling-v4.0/reference-to-video": endpoint("Kling 4.0", "kwaivgi.klingV4p0.referenceToVideo", WaveSpeedKwaivgiKlingV4p0ReferenceToVideoRequestSchema, KLING_4_REFERENCES),
  "kwaivgi/kling-v4.0/video-edit": endpoint("Kling 4.0", "kwaivgi.klingV4p0.videoEdit", WaveSpeedKwaivgiKlingV4p0VideoEditRequestSchema, KLING_4_EDIT),
  "kwaivgi/kling-v4.0/video-extend": endpoint("Kling 4.0", "kwaivgi.klingV4p0.videoExtend", WaveSpeedKwaivgiKlingV4p0VideoExtendRequestSchema, KEEP_1080P),
  "kwaivgi/kling-v4.0-flash/text-to-video": endpoint("Kling 4.0 Flash", "kwaivgi.klingV4p0Flash.textToVideo", WaveSpeedKwaivgiKlingV4p0FlashTextToVideoRequestSchema),
  "kwaivgi/kling-v4.0-flash/image-to-video": endpoint("Kling 4.0 Flash", "kwaivgi.klingV4p0Flash.imageToVideo", WaveSpeedKwaivgiKlingV4p0FlashImageToVideoRequestSchema),
  "kwaivgi/kling-v4.0-flash/reference-to-video": endpoint("Kling 4.0 Flash", "kwaivgi.klingV4p0Flash.referenceToVideo", WaveSpeedKwaivgiKlingV4p0FlashReferenceToVideoRequestSchema),
  "kwaivgi/kling-v4.0-flash/video-edit": endpoint("Kling 4.0 Flash", "kwaivgi.klingV4p0Flash.videoEdit", WaveSpeedKwaivgiKlingV4p0FlashVideoEditRequestSchema),
  "sand-ai/magi-2/text-to-video": endpoint("MAGI-2", "sandAi.magi2.textToVideo", WaveSpeedSandAiMagi2TextToVideoRequestSchema),
  "sand-ai/magi-2/image-to-video": endpoint("MAGI-2", "sandAi.magi2.imageToVideo", WaveSpeedSandAiMagi2ImageToVideoRequestSchema),
  "sand-ai/magi-2/reference-to-video": endpoint("MAGI-2", "sandAi.magi2.referenceToVideo", WaveSpeedSandAiMagi2ReferenceToVideoRequestSchema),
  "kwaivgi/kling-video-o3-pro/video-edit": endpoint("Kling o3 Pro", "kwaivgi.klingVideoO3Pro.videoEdit", WaveSpeedKwaivgiKlingVideoO3ProVideoEditRequestSchema),
  "runwayml/aleph-2": endpoint("Runway Aleph 2", "runwayml.aleph2", WaveSpeedRunwaymlAleph2RequestSchema, ALEPH),
  "elevenlabs/eleven-v4": endpoint("Eleven v4", "elevenlabs.elevenV4", WaveSpeedElevenlabsElevenV4RequestSchema, { operation: "speech", entry: { defaults: { voice_id: "Alicia" } } }),
  "elevenlabs/eleven-v4-turbo": endpoint("Eleven v4 Turbo", "elevenlabs.elevenV4Turbo", WaveSpeedElevenlabsElevenV4TurboRequestSchema, { operation: "speech", entry: { defaults: { voice_id: "Alicia" } } }),
  "google/gemini-3.8-flash/text-to-speech": endpoint("Gemini 3.8 Flash TTS", "google.gemini3p8Flash.textToSpeech", WaveSpeedGoogleGemini3p8FlashTextToSpeechRequestSchema, { operation: "speech", entry: { defaults: { voice: "Kore" } } }),
  "heygen/voice": endpoint("HeyGen Voice", "heygen.voice", WaveSpeedHeygenVoiceRequestSchema, { operation: "speech", entry: { defaults: { voice: "Jonah" } } }),
  "heygen/voice/turbo": endpoint("HeyGen Voice Turbo", "heygen.voice.turbo", WaveSpeedHeygenVoiceTurboRequestSchema, { operation: "speech", entry: { defaults: { voice: "Jonah" } } }),
  "elevenlabs/music": endpoint("Eleven Music", "elevenlabs.music", WaveSpeedElevenlabsMusicRequestSchema, { operation: "music", entry: { defaults: { force_instrumental: true } } }),
  "elevenlabs/music-v2": endpoint("Eleven Music v2", "elevenlabs.musicV2", WaveSpeedElevenlabsMusicV2RequestSchema, { operation: "music", entry: { defaults: { music_length_ms: 30_000, force_instrumental: true } } }),
  "google/lyria-3-pro/music": endpoint("Lyria 3 Pro", "google.lyria3Pro.music", WaveSpeedGoogleLyria3ProMusicRequestSchema, { operation: "music" }),
  "google/lyria-3.5/music": endpoint("Google Lyria 3.5", "google.lyria3p5.music", WaveSpeedGoogleLyria3p5MusicRequestSchema, { operation: "music" }),
  "google/lyria-4/music": endpoint("Lyria 4", "google.lyria4.music", WaveSpeedGoogleLyria4MusicRequestSchema, { operation: "music", entry: { rules: { refDurationMs: { audio: { minimum: 3_000 } } } } }),
  "ace-music/ace-music-v1": endpoint("ACE Music v1", "aceMusic.aceMusicV1", WaveSpeedAceMusicAceMusicV1RequestSchema, { operation: "music" }),
  "mureka-ai/mureka-v9/generate-bgm": endpoint("Mureka V9 Instrumental", "murekaAi.murekaV9.generateBgm", WaveSpeedMurekaAiMurekaV9GenerateBgmRequestSchema, { operation: "music" }),
  "mureka-ai/mureka-v9/generate-song": endpoint("Mureka V9 Song", "murekaAi.murekaV9.generateSong", WaveSpeedMurekaAiMurekaV9GenerateSongRequestSchema, MUREKA_SONG),
  "mureka-ai/mureka-v9.5/generate-bgm": endpoint("Mureka V9.5 Instrumental", "murekaAi.murekaV9p5.generateBgm", WaveSpeedMurekaAiMurekaV9p5GenerateBgmRequestSchema, { operation: "music" }),
  "mureka-ai/mureka-v9.5/generate-song": endpoint("Mureka V9.5 Song", "murekaAi.murekaV9p5.generateSong", WaveSpeedMurekaAiMurekaV9p5GenerateSongRequestSchema, MUREKA_95_SONG),
  "mureka-ai/mureka-v9.5/prompt-to-song": endpoint("Mureka V9.5 Prompt to Song", "murekaAi.murekaV9p5.promptToSong", WaveSpeedMurekaAiMurekaV9p5PromptToSongRequestSchema, MUREKA_95_PROMPT_TO_SONG),
  "mureka-ai/mureka-v9.6/generate-bgm": endpoint("Mureka V9.6 Instrumental", "murekaAi.murekaV9p6.generateBgm", WaveSpeedMurekaAiMurekaV9p6GenerateBgmRequestSchema, { operation: "music" }),
  "mureka-ai/mureka-v9.6/generate-song": endpoint("Mureka V9.6 Song", "murekaAi.murekaV9p6.generateSong", WaveSpeedMurekaAiMurekaV9p6GenerateSongRequestSchema, MUREKA_SONG),
};

const OPERATION_BY_TASK: Readonly<Record<string, Operation>> = {
  "text-to-image": "text_to_image",
  edit: "edit_image",
  "text-to-video": "text_to_video",
  "image-to-video": "image_to_video",
  "reference-to-video": "reference_to_video",
  "video-edit": "edit_video",
  "video-extend": "extend_video",
};

const TITLE_SUFFIX: Readonly<Record<Operation, string>> = {
  text_to_image: "",
  edit_image: " Edit",
  layer_image: "",
  text_to_video: "",
  image_to_video: " Image",
  reference_to_video: " References",
  edit_video: " Edit",
  extend_video: " Extend",
  upscale_video: "",
  lip_sync: " Talking Avatar",
  motion_control: " Motion Control",
  speech: "",
  dialogue: "",
  music: "",
  sfx: "",
  video_to_music: "",
};

const FRAME_MODES: readonly ModeSpec[] = [
  { id: "i2v", label: "Frames", roles: ["first_frame", "last_frame"], requireAny: ["first_frame"] },
];

function wavespeedEndpoint(apiId: string): WaveSpeedEndpoint | undefined {
  return Object.hasOwn(WAVESPEED_ENDPOINTS, apiId) ? WAVESPEED_ENDPOINTS[apiId] : undefined;
}

export function wavespeedDotPath(apiId: string): string {
  const found = wavespeedEndpoint(apiId);
  if (!found) throw new Error(`Unknown WaveSpeed model ${apiId}`);
  return found.dotPath;
}

export function wavespeedWire(apiId: string): WireSpec | null {
  const found = wavespeedEndpoint(apiId);
  if (!found) return null;
  return { input: found.input ?? found.schema, fixed: {}, wrap: found.wrap ?? ((value) => value), request: found.schema };
}

export function wavespeedMethod(client: object, apiId: string): WaveSpeedSubmit {
  let current: unknown = client;
  for (const segment of wavespeedDotPath(apiId).split(".")) {
    current = current !== null && typeof current === "object" ? (current as Record<string, unknown>)[segment] : undefined;
  }
  if (typeof current !== "function") throw new Error(`WaveSpeed client has no method for ${apiId}`);
  return current as WaveSpeedSubmit;
}

function operationFor(apiId: string, found: WaveSpeedEndpoint): Operation {
  const operation = found.operation ?? OPERATION_BY_TASK[apiId.split("/").at(-1)!];
  if (!operation) throw new Error(`WaveSpeed model ${apiId} has no known task`);
  return operation;
}

function field(shape: ZodRawShape, name: string): string | null {
  return name in shape ? name : null;
}

function refsFor(shape: ZodRawShape, media: Media): Partial<Record<RefRole, string | null>> {
  if (media !== "video") {
    return {
      first_frame: null,
      last_frame: null,
      image: field(shape, "reference_images") ?? field(shape, "images") ?? field(shape, "image"),
      video: null,
      audio: field(shape, "reference_audios") ?? field(shape, "audios") ?? field(shape, "reference_audio") ?? field(shape, "audio"),
      loop: null,
      keyframe: null,
    };
  }
  return {
    first_frame: field(shape, "image") ?? field(shape, "first_frame"),
    last_frame: field(shape, "last_image") ?? field(shape, "last_frame"),
    image: field(shape, "reference_images") ?? field(shape, "images"),
    video: field(shape, "video") ?? field(shape, "reference_videos") ?? field(shape, "ref_videos") ?? field(shape, "videos"),
    audio: field(shape, "reference_audios") ?? field(shape, "audios") ?? field(shape, "audio"),
    loop: null,
    keyframe: field(shape, "keyframes"),
  };
}

function mediaOf(operation: Operation): Media {
  if ((OPERATIONS_BY_MEDIA.image as readonly Operation[]).includes(operation)) return "image";
  if ((OPERATIONS_BY_MEDIA.audio as readonly Operation[]).includes(operation)) return "audio";
  return "video";
}

function guideFor(apiId: string): PromptGuide | undefined {
  if (apiId.startsWith("openai/gpt-image-2.6-")) return "gpt_image_26";
  if (apiId.startsWith("openai/gpt-image-")) return "gpt_image";
  if (apiId.startsWith("google/nano-banana-")) return "nano_banana";
  if (apiId.startsWith("x-ai/grok-imagine-image")) return "grok_image";
  if (/^bytedance\/seedance-2\.[56](?:-flash)?\//u.test(apiId)) return "seedance25";
  if (apiId.startsWith("bytedance/seedance-2.0/")) return "seedance2";
  if (apiId.startsWith("x-ai/grok-imagine-video")) return "grok_imagine";
  if (apiId.startsWith("kwaivgi/kling-video-o3")) return "kling30";
  return undefined;
}

const SEEDANCE_SPACED_REFERENCES: ReadonlySet<string> = new Set([
  "bytedance/seedance-2.5-flash/reference-to-video",
  "bytedance/seedance-2.6/reference-to-video",
  "bytedance/seedance-2.6-flash/reference-to-video",
]);

function dialectFor(apiId: string, media: Media, refs: Partial<Record<RefRole, string | null>>): PromptDialect {
  if (media === "audio") return "plain";
  if (apiId === "kwaivgi/kling-image-v4.0/edit" || apiId === "kwaivgi/kling-image-v4.0/long-image") return "kling_omni";
  if (media === "image") return "natural";
  if (apiId.startsWith("meta/muse-video-2/")) return "seedance";
  if (apiId === "pixverse/pixverse-v7/reference-to-video") return "pixverse";
  if (apiId === "wavespeed-ai/minimax-h3/reference-to-video" || apiId === "wavespeed-ai/minimax-h3-singularity/reference-to-video") return "minimax_picture";
  if (apiId.startsWith("alibaba/happywan") && (refs.image || refs.video || refs.audio)) return "happywan";
  if (SEEDANCE_SPACED_REFERENCES.has(apiId)) return "seedance_spaced";
  if (apiId.startsWith("bytedance/")) return "seedance";
  if (apiId.startsWith("kwaivgi/kling-video-o3")) return "kling_omni";
  if (apiId.startsWith("kwaivgi/kling-v4.0")) return "seedance";
  if (apiId.startsWith("google/gemini-omni-") && apiId.endsWith("/reference-to-video")) return "gemini_omni";
  if (apiId === "x-ai/grok-imagine-video-v1.5/reference-to-video") return "grok";
  if (apiId.startsWith("alibaba/happyhorse-") && refs.video) return "happyhorse_edit";
  if (apiId.startsWith("alibaba/happyhorse-") && refs.image) return "brackets";
  return refs.image || refs.video || refs.audio ? "natural_strip_frames" : "strip_frames";
}

function wavespeedModel(apiId: string, found: WaveSpeedEndpoint): ModelEntry {
  const operation = operationFor(apiId, found);
  const media = mediaOf(operation);
  const refs = refsFor((found.input ?? found.schema).shape, media);
  const guide = guideFor(apiId);
  return {
    id: `wavespeed:${apiId}`,
    media,
    operations: [operation],
    title: `${found.family}${TITLE_SUFFIX[operation]} (WaveSpeed)`,
    family: found.family,
    dialect: dialectFor(apiId, media, refs),
    refs,
    ...(guide ? { guide } : {}),
    ...(operation === "image_to_video" && refs.last_frame ? { modes: FRAME_MODES } : {}),
    ...found.entry,
  };
}

export const WAVESPEED_MODEL_ENTRIES: readonly ModelEntry[] = Object.entries(WAVESPEED_ENDPOINTS)
  .map(([apiId, found]) => wavespeedModel(apiId, found));
