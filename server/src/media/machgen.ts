import { z, type RefinementCtx, type ZodRawShape, type ZodType } from "zod";
import {
  MACHGEN_I2I_MAX_IMAGES,
  MACHGEN_IMAGE_SURFACES,
  MACHGEN_SPEECH_SURFACES,
  MACHGEN_VIDEO_GRIDS,
  MACHGEN_VIDEO_MODEL_TASK_TYPES,
  MACHGEN_VIDEO_RECAST,
  MACHGEN_VIDEO_SHARPEN,
  MACHGEN_VIDEO_UPSCALE,
  MachGenAudioConfigSchema,
  MachGenEditConfigSchema,
  MachGenGenerateRequestSchema,
  type MachGenSpeechSurface,
  type MachGenVideoGrid,
} from "@apicity/machgen/zod";
import type { WireSpec } from "./types.js";

type TaskType = "T2V" | "I2V" | "R2V";
type ReferenceKind = "image" | "video" | "audio";
type LastFrame = "none" | "with_first" | "alone";

interface MachGenModelFacts {
  audioToggle: boolean;
  seed: boolean;
  promptRequiredFor: readonly TaskType[];
  maxPromptChars?: number;
  references?: readonly ReferenceKind[];
  visualReference?: boolean;
  privateHeights?: readonly number[];
  videoConfig?: Readonly<Record<string, unknown>>;
  maxSecondsWithBothFrames?: number;
  maxSecondsAtHeight?: Readonly<Record<number, number>>;
  smartEditNeedsAdaptive?: boolean;
  adaptiveOperations?: readonly string[];
  multiShot?: boolean;
  operationCaps?: Readonly<Record<string, Readonly<Partial<Record<ReferenceKind, number>>>>>;
}

interface MachGenModelSpec extends MachGenModelFacts {
  taskTypes: readonly TaskType[];
  grids: Readonly<Partial<Record<TaskType, MachGenVideoGrid>>>;
  heights: readonly number[];
  durations: readonly number[];
  aspectRatios: readonly string[];
  lastFrame: LastFrame;
  references: readonly ReferenceKind[];
  referenceCaps: Readonly<Partial<Record<ReferenceKind, number>>>;
  referenceTotal?: number;
  visualReference: boolean;
}

export interface MachGenUpscaleSpec {
  model: string;
  taskType: "UPSCALE" | "SHARPEN";
  action: string;
  height: number;
  sourceModel: string;
  sourceHeights: readonly number[];
  minSeconds: number;
  maxSeconds: number;
}

type ImageConfig = Readonly<Record<string, number | string>>;

interface MachGenImageSpec {
  resolutions: readonly string[];
  configs: Readonly<Record<string, Readonly<Record<string, ImageConfig>>>>;
  quality: boolean;
  outputQuality?: boolean;
  seed: boolean;
}

const DEFAULT_DURATION_SECONDS = 5;
const MAX_REFERENCE_IMAGES = 9;
const MAX_REFERENCE_VIDEOS = 3;
const MAX_REFERENCE_AUDIOS = 3;
const MAX_SHOTS = 6;
const MAX_SHOT_PROMPT_CHARS = 512;
const ALL_TASKS: readonly TaskType[] = ["T2V", "I2V", "R2V"];
const TEXT_TASK: readonly TaskType[] = ["T2V"];
const ALL_REFERENCES: readonly ReferenceKind[] = ["image", "video", "audio"];
const SEED_FIELD = z.number().int().min(0).max(2_147_483_647).optional().describe("Seed for reproducible output");

const H3: MachGenModelFacts = { audioToggle: true, seed: true, promptRequiredFor: ALL_TASKS, maxPromptChars: 65535, privateHeights: [540, 1080] };
const SEEDANCE_20_TIER: MachGenModelFacts = { audioToggle: true, seed: true, promptRequiredFor: ALL_TASKS };
const VIDU_Q3: MachGenModelFacts = { audioToggle: true, seed: true, promptRequiredFor: TEXT_TASK, maxPromptChars: 5000 };
const VEO: MachGenModelFacts = { audioToggle: false, seed: true, promptRequiredFor: TEXT_TASK };
const PIXVERSE: MachGenModelFacts = { audioToggle: true, seed: true, promptRequiredFor: TEXT_TASK, maxPromptChars: 2048 };
const HAPPYHORSE: MachGenModelFacts = { audioToggle: false, seed: true, promptRequiredFor: TEXT_TASK, references: ["image"] };

const MACHGEN_MODEL_FACTS: Readonly<Record<string, MachGenModelFacts>> = {
  "Wan2.2-A14B": { audioToggle: false, seed: true, promptRequiredFor: TEXT_TASK },
  "LTX-2.3-Pro": { audioToggle: true, seed: true, promptRequiredFor: TEXT_TASK },
  "Vidu-Q3-Turbo": VIDU_Q3,
  "Vidu-Q3-Pro": VIDU_Q3,
  "MiniMax-H3": { ...H3, maxSecondsWithBothFrames: 15, maxSecondsAtHeight: { 1440: 15 } },
  "MiniMax-H3-Turbo": H3,
  "Seedance-2.5": { audioToggle: true, seed: false, promptRequiredFor: ["T2V", "R2V"], maxPromptChars: 25000, smartEditNeedsAdaptive: true },
  "Seedance-2.5-Flash": { audioToggle: true, seed: false, promptRequiredFor: ["T2V", "R2V"] },
  "Seedance-2.6": { audioToggle: true, seed: false, promptRequiredFor: ["T2V", "R2V"], maxPromptChars: 25000, smartEditNeedsAdaptive: true, adaptiveOperations: ["edit", "extend"] },
  "Seedance-2.0": { audioToggle: true, seed: true, promptRequiredFor: TEXT_TASK },
  "Seedance-2.0-Fast": SEEDANCE_20_TIER,
  "Seedance-2.0-Mini": SEEDANCE_20_TIER,
  "Kling-v3": { audioToggle: true, seed: false, promptRequiredFor: TEXT_TASK, maxPromptChars: 2500 },
  "Kling-o3": { audioToggle: true, seed: false, promptRequiredFor: TEXT_TASK, maxPromptChars: 2500, multiShot: true },
  "Vidu-Q3": { ...VIDU_Q3, promptRequiredFor: [] },
  "Vidu-Q4-Preview": { audioToggle: true, seed: true, promptRequiredFor: ["R2V"], maxPromptChars: 20000, visualReference: true },
  "Vidu-Q3-Pro-Fast": { ...VIDU_Q3, promptRequiredFor: [] },
  "Alibaba-Wan-3.0": { audioToggle: false, seed: true, promptRequiredFor: TEXT_TASK, videoConfig: { aspect_ratio: "adaptive", fps: 30, audio: true } },
  "Veo-3.1": VEO,
  "Veo-3.1-Fast": VEO,
  "Pixverse-V6": PIXVERSE,
  "Pixverse-C1": PIXVERSE,
  "HappyHorse-1.1": HAPPYHORSE,
  "HappyHorse-1.0": HAPPYHORSE,
  "Grok-Imagine-Video": { audioToggle: false, seed: false, promptRequiredFor: TEXT_TASK },
  "Grok-Imagine-Video-1.5": { audioToggle: false, seed: false, promptRequiredFor: [] },
  "Gemini-Omni-1.2-Flash": {
    audioToggle: false,
    seed: false,
    promptRequiredFor: ALL_TASKS,
    references: ["image", "video"],
    maxSecondsWithBothFrames: 10,
    operationCaps: { edit: { image: 2, video: 1 }, extend: { video: 1 } },
  },
  "Kling-v4": {
    audioToggle: false,
    seed: false,
    promptRequiredFor: ["R2V"],
    maxPromptChars: 26_000,
  },
  "Kling-v4.5-preview": { audioToggle: false, seed: false, promptRequiredFor: TEXT_TASK, maxPromptChars: 52_000 },
};

const TASK_NAMES: Readonly<Record<TaskType, string>> = {
  T2V: "Text to video",
  I2V: "Image to video",
  R2V: "Reference to video",
};

const CAP_KEYS: Readonly<Record<ReferenceKind, "images" | "videos" | "audios">> = {
  image: "images",
  video: "videos",
  audio: "audios",
};

const REFERENCE_FIELDS: Readonly<Record<ReferenceKind, string>> = {
  image: "reference_image_urls",
  video: "reference_video_urls",
  audio: "reference_audio_urls",
};

const SOURCE_FIELDS: Readonly<Record<ReferenceKind, "src_image_urls" | "src_video_urls" | "src_audio_urls">> = {
  image: "src_image_urls",
  video: "src_video_urls",
  audio: "src_audio_urls",
};

function publishedTasks(apiId: string): TaskType[] {
  const published: Readonly<Record<string, readonly string[]>> = MACHGEN_VIDEO_MODEL_TASK_TYPES;
  const tasks = published[apiId] ?? [];
  return ALL_TASKS.filter((task) => tasks.includes(task));
}

function publishedGrids(apiId: string, tasks: readonly TaskType[]): Partial<Record<TaskType, MachGenVideoGrid>> {
  const grids = MACHGEN_VIDEO_GRIDS[apiId] ?? {};
  return Object.fromEntries(tasks.flatMap((task) => {
    const grid = grids[task];
    return grid ? [[task, grid]] : [];
  }));
}

function sortedUnion(lists: readonly (readonly number[])[]): number[] {
  return [...new Set(lists.flat())].sort((left, right) => left - right);
}

function offeredAspectRatios(grids: Partial<Record<TaskType, MachGenVideoGrid>>, facts: MachGenModelFacts): readonly string[] {
  if (facts.videoConfig?.aspect_ratio !== undefined) return [];
  return [grids.T2V, grids.R2V, grids.I2V]
    .map((grid) => grid?.aspectRatios ?? [])
    .find((ratios) => ratios.length > 0) ?? [];
}

function lastFrameOf(grid: MachGenVideoGrid | undefined): LastFrame {
  if (grid?.loneEndFrame) return "alone";
  return grid?.endFrame ? "with_first" : "none";
}

function acceptedReferences(grid: MachGenVideoGrid | undefined, facts: MachGenModelFacts): readonly ReferenceKind[] {
  if (!grid) return [];
  return facts.references ?? ALL_REFERENCES.filter((kind) => grid.references?.[CAP_KEYS[kind]] !== 0);
}

function referenceCaps(grid: MachGenVideoGrid | undefined): Partial<Record<ReferenceKind, number>> {
  return Object.fromEntries(ALL_REFERENCES.flatMap((kind) => {
    const cap = grid?.references?.[CAP_KEYS[kind]];
    return cap === undefined ? [] : [[kind, cap]];
  }));
}

function machgenSpec(apiId: string, facts: MachGenModelFacts): MachGenModelSpec {
  const taskTypes = publishedTasks(apiId);
  const grids = publishedGrids(apiId, taskTypes);
  const all = Object.values(grids);
  const total = grids.R2V?.references?.total;
  return {
    ...facts,
    taskTypes,
    grids,
    heights: sortedUnion(all.map((grid) => grid.heights)).filter((height) => !facts.privateHeights?.includes(height)),
    durations: sortedUnion(all.map((grid) => grid.durations)),
    aspectRatios: offeredAspectRatios(grids, facts),
    lastFrame: lastFrameOf(grids.I2V),
    references: acceptedReferences(grids.R2V, facts),
    referenceCaps: referenceCaps(grids.R2V),
    ...(total === undefined ? {} : { referenceTotal: total }),
    visualReference: facts.visualReference ?? grids.R2V?.visualReference ?? false,
  };
}

export const MACHGEN_MODELS: Readonly<Record<string, MachGenModelSpec>> = Object.fromEntries(
  Object.entries(MACHGEN_MODEL_FACTS).map(([apiId, facts]) => [apiId, machgenSpec(apiId, facts)]),
);

const GPT_IMAGE_TIERS: readonly string[] = ["1024p", "1080p", "2048p", "4096p"];

const GPT_IMAGE_SIZES: Readonly<Record<string, Readonly<Record<string, readonly [number, number]>>>> = {
  "1:1": { "1024p": [1280, 1280], "2048p": [2048, 2048] },
  "16:9": { "1024p": [1280, 720], "1080p": [1920, 1088], "2048p": [2048, 1152], "4096p": [3840, 2160] },
  "21:9": { "1024p": [1280, 544], "1080p": [1920, 816], "2048p": [2048, 880], "4096p": [3840, 1648] },
  "9:16": { "1024p": [720, 1280], "1080p": [1088, 1920], "2048p": [1152, 2048], "4096p": [2160, 3840] },
  "4:3": { "1024p": [1280, 960], "2048p": [2048, 1536] },
  "3:4": { "1024p": [960, 1280], "2048p": [1536, 2048] },
  "3:2": { "1024p": [1280, 848], "2048p": [2048, 1360] },
  "2:3": { "1024p": [848, 1280], "2048p": [1360, 2048] },
};

const NANO_BANANA_HEIGHTS: Readonly<Record<string, number>> = { "1K": 1024, "2K": 2048, "4K": 4096 };
const NANO_BANANA_ASPECT_RATIOS: readonly string[] = ["16:9", "21:9", "3:2", "4:3", "1:1", "4:5", "3:4", "2:3", "9:16"];

function sizeConfigs(sizes: typeof GPT_IMAGE_SIZES): MachGenImageSpec["configs"] {
  return Object.fromEntries(Object.entries(sizes).map(([aspect, tiers]) => [aspect, Object.fromEntries(
    Object.entries(tiers).map(([tier, [width, height]]) => [tier, { width, height }]),
  )]));
}

function heightConfigs(): MachGenImageSpec["configs"] {
  return Object.fromEntries(NANO_BANANA_ASPECT_RATIOS.map((aspect) => [aspect, Object.fromEntries(
    Object.entries(NANO_BANANA_HEIGHTS).map(([tier, height]) => [tier, { height, aspect_ratio: aspect }]),
  )]));
}

const SEEDREAM_TIERS: readonly string[] = ["1K", "2K"];

const SEEDREAM_SIZES: Readonly<Record<string, Readonly<Record<string, readonly [number, number]>>>> = {
  "1:1": { "1K": [1024, 1024], "2K": [2048, 2048] },
  "16:9": { "1K": [1280, 720], "2K": [2560, 1440] },
  "9:16": { "1K": [720, 1280], "2K": [1440, 2560] },
  "4:3": { "1K": [1152, 864], "2K": [2304, 1728] },
  "3:4": { "1K": [864, 1152], "2K": [1728, 2304] },
  "3:2": { "1K": [1248, 832], "2K": [2496, 1664] },
  "2:3": { "1K": [832, 1248], "2K": [1664, 2496] },
  "21:9": { "1K": [1568, 672], "2K": [3024, 1296] },
};

const MUSE_IMAGE_SIZES: typeof GPT_IMAGE_SIZES = Object.fromEntries(
  Object.entries(MACHGEN_IMAGE_SURFACES["Muse-Image-2.0"].T2I.sizes ?? {}).map(([aspect, pairs]) => (
    [aspect, Object.fromEntries(SEEDREAM_TIERS.map((tier, index) => [tier, pairs[index]!]))]
  )),
);

const GPT_IMAGE: MachGenImageSpec = { resolutions: GPT_IMAGE_TIERS, configs: sizeConfigs(GPT_IMAGE_SIZES), quality: false, seed: false };
const NANO_BANANA: MachGenImageSpec = { resolutions: Object.keys(NANO_BANANA_HEIGHTS), configs: heightConfigs(), quality: false, seed: false };

export const MACHGEN_IMAGE_SPECS: Readonly<Record<string, MachGenImageSpec>> = {
  "GPT-Image-2": { ...GPT_IMAGE, quality: true },
  "GPT-Image-2.5-Sunburst": GPT_IMAGE,
  "GPT-Image-2.5-Flare": GPT_IMAGE,
  "GPT-Image-2.6-Sunburst": { ...GPT_IMAGE, outputQuality: true },
  "GPT-Image-2.6-Flare": { ...GPT_IMAGE, outputQuality: true },
  "Nano-Banana-2": { ...NANO_BANANA, seed: true },
  "Nano-Banana-2.1": NANO_BANANA,
  "Seedream-5.5": { resolutions: SEEDREAM_TIERS, configs: sizeConfigs(SEEDREAM_SIZES), quality: false, seed: false },
  "MAI-Image-2.7": { resolutions: SEEDREAM_TIERS, configs: sizeConfigs(SEEDREAM_SIZES), quality: false, seed: false },
  "MAI-Image-2.7-Flash": { resolutions: SEEDREAM_TIERS, configs: sizeConfigs(SEEDREAM_SIZES), quality: false, seed: false },
  "Muse-Image-2.0": { resolutions: SEEDREAM_TIERS, configs: sizeConfigs(MUSE_IMAGE_SIZES), quality: false, seed: false },
};

const OPTIMIZATION_LEVELS: Readonly<Record<string, string>> = { high: "STANDARD", low: "EXPRESS" };

const MACHGEN_UPSCALES: Readonly<Record<string, MachGenUpscaleSpec>> = {
  "MiniMax-H3/upscale": {
    model: "MiniMax-H3",
    taskType: "UPSCALE",
    action: "re-renders",
    height: MACHGEN_VIDEO_UPSCALE["MiniMax-H3"]?.heights[0] ?? 1440,
    sourceModel: "MiniMax-H3",
    sourceHeights: [768],
    minSeconds: 5,
    maxSeconds: 15,
  },
  "MiniMax-H3/sharpen": {
    model: "MiniMax-H3",
    taskType: "SHARPEN",
    action: "sharpens",
    height: 0,
    sourceModel: "MiniMax-H3",
    sourceHeights: MACHGEN_VIDEO_SHARPEN["MiniMax-H3"]?.heights ?? [480, 768],
    minSeconds: 1,
    maxSeconds: 30,
  },
};

const MACHGEN_TASK_URL = /^https:\/\/api\.machgen\.ai\/api\/v0\/assets\/([^/?#]+)#t=0,(\d+)$/u;

export function machgenUpscale(apiId: string): MachGenUpscaleSpec | null {
  return MACHGEN_UPSCALES[apiId] ?? null;
}

export function machgenTaskUrl(taskId: string, seconds: number): string {
  return `https://api.machgen.ai/api/v0/assets/${encodeURIComponent(taskId)}#t=0,${seconds}`;
}

function parseTaskUrl(value: unknown): { taskId: string; seconds: number } | null {
  const match = typeof value === "string" ? MACHGEN_TASK_URL.exec(value) : null;
  return match ? { taskId: decodeURIComponent(match[1]!), seconds: Number(match[2]) } : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function list(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => text(item) !== null) : [];
}

function resolutionLabel(height: number): string {
  return `${height}p`;
}

function heightOf(value: Record<string, unknown>): number | undefined {
  const match = typeof value.resolution === "string" ? /^(\d+)p$/u.exec(value.resolution) : null;
  return match ? Number(match[1]) : undefined;
}

function referencesOf(spec: MachGenModelSpec, value: Record<string, unknown>): Record<ReferenceKind, string[]> {
  const found: Record<ReferenceKind, string[]> = { image: [], video: [], audio: [] };
  for (const kind of spec.references) found[kind] = list(value[REFERENCE_FIELDS[kind]]);
  return found;
}

function hasFrames(value: Record<string, unknown>): boolean {
  return text(value.first_frame_url) !== null || text(value.last_frame_url) !== null;
}

function taskTypeOf(spec: MachGenModelSpec, value: Record<string, unknown>): TaskType {
  if (hasFrames(value)) return "I2V";
  const references = referencesOf(spec, value);
  return ALL_REFERENCES.some((kind) => references[kind].length > 0) ? "R2V" : "T2V";
}

function gridAspect(grid: MachGenVideoGrid | undefined, aspect: string): string | null | undefined {
  const allowed = grid?.aspectRatios;
  if (allowed === undefined || allowed.includes(aspect)) return aspect;
  if (allowed.length === 0) return null;
  return allowed.includes("adaptive") ? "adaptive" : undefined;
}

function secondsList(durations: readonly number[]): string {
  return durations.map((seconds) => seconds === -1 ? "-1" : String(seconds)).join(", ");
}

function promptField(spec: MachGenModelSpec): ZodType {
  const prompt = spec.maxPromptChars === undefined ? z.string() : z.string().max(spec.maxPromptChars);
  return spec.taskTypes.every((task) => spec.promptRequiredFor.includes(task)) ? prompt.min(1) : prompt.optional();
}

function secondsField(seconds: readonly number[]): ZodType {
  const first = seconds[0]!;
  const last = seconds[seconds.length - 1]!;
  if (seconds.length > 1 && last - first + 1 === seconds.length) return z.number().int().min(first).max(last);
  const [only, second, ...rest] = seconds.map((value) => z.literal(value));
  return second === undefined ? only! : z.union([only!, second, ...rest]);
}

function durationDescription(seconds: readonly number[], smart: boolean): string {
  const first = seconds[0]!;
  const last = seconds[seconds.length - 1]!;
  const range = last - first + 1 === seconds.length ? `${first}-${last}` : seconds.join(", ");
  return smart ? `Seconds (${range}); -1 lets the model choose the length` : `Seconds (${range})`;
}

function durationField(spec: MachGenModelSpec): ZodType {
  const seconds = spec.durations.filter((value) => value > 0);
  const smart = spec.durations.includes(-1);
  const field = smart ? z.union([z.literal(-1), secondsField(seconds)]) : secondsField(seconds);
  const fallback = seconds.includes(DEFAULT_DURATION_SECONDS) ? DEFAULT_DURATION_SECONDS : seconds[0]!;
  return field.default(fallback).describe(durationDescription(seconds, smart));
}

function frameFields(spec: MachGenModelSpec): ZodRawShape {
  if (!spec.taskTypes.includes("I2V")) return {};
  const first = z.string().min(1);
  return {
    first_frame_url: spec.taskTypes.length === 1 ? first : first.optional(),
    ...(spec.lastFrame === "none" ? {} : { last_frame_url: z.string().min(1).optional() }),
  };
}

const DEFAULT_REFERENCE_CAPS: Readonly<Record<ReferenceKind, number>> = {
  image: MAX_REFERENCE_IMAGES,
  video: MAX_REFERENCE_VIDEOS,
  audio: MAX_REFERENCE_AUDIOS,
};

function referenceField(spec: MachGenModelSpec, kind: ReferenceKind): ZodType {
  return z.array(z.string()).max(spec.referenceCaps[kind] ?? DEFAULT_REFERENCE_CAPS[kind]).optional();
}

function referenceFields(spec: MachGenModelSpec): ZodRawShape {
  return Object.fromEntries(spec.references.map((kind) => [REFERENCE_FIELDS[kind], referenceField(spec, kind)]));
}

function settingFields(spec: MachGenModelSpec): ZodRawShape {
  const labels = spec.heights.map(resolutionLabel);
  const [firstAspect, ...otherAspects] = spec.aspectRatios;
  return {
    duration: durationField(spec),
    resolution: z.enum(labels as [string, ...string[]]).default(labels[labels.length - 1]!).describe("Output resolution"),
    ...(firstAspect === undefined ? {} : {
      aspect_ratio: z.enum([firstAspect, ...otherAspects]).default(firstAspect).describe("Output aspect ratio"),
    }),
    ...(spec.audioToggle ? { generate_audio: z.boolean().default(true).describe("Generate a soundtrack with the video") } : {}),
    ...(spec.seed ? { seed: SEED_FIELD } : {}),
  };
}

function videoOperationFields(spec: MachGenModelSpec): ZodRawShape {
  const [first, ...rest] = spec.grids.R2V?.operations ?? [];
  if (first === undefined || rest.length === 0) return {};
  return {
    reference_video_operation: z.enum([first, ...rest]).optional()
      .describe("What to do with the reference video: reference it, edit it, or extend it"),
  };
}

function shotFields(spec: MachGenModelSpec): ZodRawShape {
  if (!spec.multiShot) return {};
  return {
    shot_type: z.enum(["intelligence", "customize"]).optional()
      .describe("Multi-shot video: intelligence lets the model plan the shots; customize takes multi_prompt and shot_durations"),
    multi_prompt: z.array(z.string().min(1).max(MAX_SHOT_PROMPT_CHARS)).min(1).max(MAX_SHOTS).optional()
      .describe(`Customize: one prompt per shot, in order (up to ${MAX_SHOTS} shots of ${MAX_SHOT_PROMPT_CHARS} characters)`),
    shot_durations: z.array(z.number().int().min(1)).min(1).max(MAX_SHOTS).optional()
      .describe("Customize: seconds per shot, adding up to duration"),
  };
}

function addIssue(ctx: RefinementCtx, path: string, message: string): void {
  ctx.addIssue({ code: "custom", message, path: path ? [path] : [] });
}

function checkSettings(spec: MachGenModelSpec, value: Record<string, unknown>, task: TaskType, ctx: RefinementCtx): void {
  if (!spec.taskTypes.includes(task)) addIssue(ctx, "", `${task} is not supported; use ${spec.taskTypes.join(", ")}`);
  if (spec.promptRequiredFor.includes(task) && text(value.prompt) === null) addIssue(ctx, "prompt", "Required");
  const height = heightOf(value);
  const limit = height === undefined ? undefined : spec.maxSecondsAtHeight?.[height];
  if (limit !== undefined && typeof value.duration === "number" && value.duration > limit) {
    addIssue(ctx, "duration", `${String(value.resolution)} allows at most ${limit} seconds`);
  }
}

function checkGrid(spec: MachGenModelSpec, value: Record<string, unknown>, task: TaskType, ctx: RefinementCtx): void {
  const grid = spec.grids[task];
  if (!grid) return;
  const height = heightOf(value);
  if (height !== undefined && !grid.heights.includes(height)) {
    const offered = grid.heights.filter((allowed) => spec.heights.includes(allowed)).map(resolutionLabel);
    addIssue(ctx, "resolution", `${TASK_NAMES[task]} offers ${offered.join(", ")}`);
  }
  if (typeof value.duration === "number" && !grid.durations.includes(value.duration)) {
    addIssue(ctx, "duration", `${TASK_NAMES[task]} offers ${secondsList(grid.durations)} seconds`);
  }
  const aspect = text(value.aspect_ratio);
  if (aspect !== null && gridAspect(grid, aspect) === undefined) {
    addIssue(ctx, "aspect_ratio", `${TASK_NAMES[task]} offers ${(grid.aspectRatios ?? []).join(", ")}`);
  }
}

function checkFrames(spec: MachGenModelSpec, value: Record<string, unknown>, ctx: RefinementCtx): void {
  if (!hasFrames(value)) return;
  const references = referencesOf(spec, value);
  for (const kind of ALL_REFERENCES) {
    if (references[kind].length > 0) addIssue(ctx, REFERENCE_FIELDS[kind], "cannot be combined with first_frame_url or last_frame_url");
  }
  if (text(value.first_frame_url) === null && spec.lastFrame !== "alone") addIssue(ctx, "last_frame_url", "last_frame_url requires first_frame_url");
  const both = text(value.first_frame_url) !== null && text(value.last_frame_url) !== null;
  const limit = spec.maxSecondsWithBothFrames;
  if (both && limit !== undefined && typeof value.duration === "number" && value.duration > limit) {
    addIssue(ctx, "duration", `a first and last frame allow at most ${limit} seconds`);
  }
}

function visualKinds(spec: MachGenModelSpec): ReferenceKind[] {
  return spec.references.filter((kind) => kind !== "audio");
}

function checkOperationCaps(
  spec: MachGenModelSpec,
  references: Record<ReferenceKind, string[]>,
  operation: string | null,
  ctx: RefinementCtx,
): void {
  const caps = operation && references.video.length > 0 ? spec.operationCaps?.[operation] : undefined;
  for (const kind of ALL_REFERENCES) {
    const cap = caps?.[kind];
    if (cap !== undefined && references[kind].length > cap) {
      addIssue(ctx, REFERENCE_FIELDS[kind], `${operation} takes at most ${cap} reference ${kind}${cap === 1 ? "" : "s"}`);
    }
  }
}

function checkReferences(spec: MachGenModelSpec, value: Record<string, unknown>, task: TaskType, ctx: RefinementCtx): void {
  if (task !== "R2V") return;
  const references = referencesOf(spec, value);
  if (spec.visualReference && visualKinds(spec).every((kind) => references[kind].length === 0)) {
    addIssue(ctx, "", `reference-to-video needs at least one reference ${visualKinds(spec).join(" or ")}`);
  }
  const total = ALL_REFERENCES.reduce((sum, kind) => sum + references[kind].length, 0);
  if (spec.referenceTotal !== undefined && total > spec.referenceTotal) {
    addIssue(ctx, "", `reference-to-video takes at most ${spec.referenceTotal} references in all`);
  }
  const operation = text(value.reference_video_operation);
  checkOperationCaps(spec, references, operation, ctx);
  if (operation && references.video.length > 0 && spec.adaptiveOperations?.includes(operation) && value.aspect_ratio !== "adaptive") {
    addIssue(ctx, "aspect_ratio", `${operation} needs the adaptive aspect ratio`);
    return;
  }
  if (spec.smartEditNeedsAdaptive && value.duration === -1 && references.video.length > 0 && value.aspect_ratio !== "adaptive") {
    addIssue(ctx, "aspect_ratio", "-1 duration with a reference video edits that video and needs the adaptive aspect ratio");
  }
}

function checkShots(spec: MachGenModelSpec, value: Record<string, unknown>, ctx: RefinementCtx): void {
  if (!spec.multiShot) return;
  const prompts = Array.isArray(value.multi_prompt) ? value.multi_prompt : null;
  const durations = Array.isArray(value.shot_durations) ? value.shot_durations as number[] : null;
  if (value.shot_type !== "customize") {
    if (prompts || durations) addIssue(ctx, "shot_type", "multi_prompt and shot_durations need shot_type customize");
    return;
  }
  if (!prompts) addIssue(ctx, "multi_prompt", "Required with shot_type customize");
  if (!durations) addIssue(ctx, "shot_durations", "Required with shot_type customize");
  if (!prompts || !durations) return;
  if (durations.length !== prompts.length) addIssue(ctx, "shot_durations", `needs one entry for each of the ${prompts.length} shots`);
  const sum = durations.reduce((total, seconds) => total + seconds, 0);
  if (sum !== value.duration) addIssue(ctx, "shot_durations", `add up to ${sum} seconds; set duration to ${sum}`);
}

function machgenInput(spec: MachGenModelSpec): WireSpec["input"] {
  return z.object({
    prompt: promptField(spec),
    ...frameFields(spec),
    ...referenceFields(spec),
    ...settingFields(spec),
    ...shotFields(spec),
    ...videoOperationFields(spec),
  }).superRefine((value, ctx) => {
    const record = value as Record<string, unknown>;
    const task = taskTypeOf(spec, record);
    checkSettings(spec, record, task, ctx);
    checkGrid(spec, record, task, ctx);
    checkFrames(spec, record, ctx);
    checkReferences(spec, record, task, ctx);
    checkShots(spec, record, ctx);
  });
}

function frameSources(value: Record<string, unknown>): Record<string, unknown> {
  const first = text(value.first_frame_url);
  const last = text(value.last_frame_url);
  if (first === null && last !== null) return { src_image_urls: [last], keyframe_indices: [-1] };
  return { src_image_urls: [first, last].filter((url): url is string => url !== null) };
}

function referenceSources(spec: MachGenModelSpec, value: Record<string, unknown>): Record<string, unknown> {
  const references = referencesOf(spec, value);
  const operation = text(value.reference_video_operation);
  return {
    ...Object.fromEntries(ALL_REFERENCES
      .filter((kind) => references[kind].length > 0)
      .map((kind) => [SOURCE_FIELDS[kind], references[kind]])),
    ...(operation && references.video.length > 0 ? { reference_video_operation: operation } : {}),
  };
}

function shotConfig(value: Record<string, unknown>): Record<string, unknown> {
  if (value.shot_type === "intelligence") return { shot_type: "intelligence" };
  if (value.shot_type !== "customize") return {};
  return { shot_type: "customize", multi_prompt: value.multi_prompt, shot_durations: value.shot_durations };
}

function videoConfig(spec: MachGenModelSpec, value: Record<string, unknown>, task: TaskType): Record<string, unknown> {
  const aspect = text(value.aspect_ratio);
  const sent = aspect === null ? null : gridAspect(spec.grids[task], aspect);
  return {
    height: heightOf(value),
    duration_secs: value.duration,
    ...(sent ? { aspect_ratio: sent } : {}),
    ...(typeof value.generate_audio === "boolean" ? { audio: value.generate_audio } : {}),
    ...shotConfig(value),
    ...spec.videoConfig,
  };
}

function machgenRequest(apiId: string, spec: MachGenModelSpec, value: Record<string, unknown>): Record<string, unknown> {
  const task = taskTypeOf(spec, value);
  return {
    model: apiId,
    task_type: task,
    prompt: typeof value.prompt === "string" ? value.prompt : "",
    video_config: videoConfig(spec, value, task),
    ...(typeof value.seed === "number" ? { seed: value.seed } : {}),
    ...(task === "I2V" ? frameSources(value) : {}),
    ...(task === "R2V" ? referenceSources(spec, value) : {}),
  };
}

function imageConfig(spec: MachGenImageSpec, value: Record<string, unknown>): ImageConfig | undefined {
  return spec.configs[String(value.aspect_ratio)]?.[String(value.resolution)];
}

function outputQualities(apiId: string): [string, ...string[]] {
  const surfaces = MACHGEN_IMAGE_SURFACES[apiId as keyof typeof MACHGEN_IMAGE_SURFACES];
  const offered = surfaces.T2I.qualities.filter((quality) => quality !== "auto" && surfaces.I2I.qualities.includes(quality));
  return offered as [string, ...string[]];
}

function imageInput(apiId: string, spec: MachGenImageSpec): WireSpec["input"] {
  const [firstAspect, ...otherAspects] = Object.keys(spec.configs) as [string, ...string[]];
  const [firstResolution, ...otherResolutions] = spec.resolutions as [string, ...string[]];
  return z.object({
    prompt: z.string().min(1),
    image_urls: MachGenGenerateRequestSchema.shape.src_image_urls.unwrap().max(MACHGEN_I2I_MAX_IMAGES[apiId]!).optional(),
    aspect_ratio: z.enum([firstAspect, ...otherAspects]).default("1:1").describe("Output aspect ratio"),
    resolution: z.enum([firstResolution, ...otherResolutions]).default(firstResolution).describe("Output resolution"),
    ...(spec.quality ? { quality: z.enum(["high", "low"]).default("high").describe("Image quality: high is MachGen's STANDARD level, low its far cheaper EXPRESS level") } : {}),
    ...(spec.outputQuality ? { quality: z.enum(outputQualities(apiId)).default("high").describe("Rendering quality; with the size it sets the output tokens MachGen bills") } : {}),
    ...(spec.seed ? { seed: SEED_FIELD } : {}),
  }).superRefine((value, ctx) => {
    if (imageConfig(spec, value)) return;
    const offered = spec.resolutions.filter((resolution) => spec.configs[value.aspect_ratio]?.[resolution]);
    addIssue(ctx, "resolution", `${value.aspect_ratio} offers ${offered.join(", ")}`);
  });
}

function imageRequest(apiId: string, spec: MachGenImageSpec, value: Record<string, unknown>): Record<string, unknown> {
  const sources = list(value.image_urls);
  const level = spec.quality && typeof value.quality === "string" ? OPTIMIZATION_LEVELS[value.quality] : undefined;
  const output = spec.outputQuality && typeof value.quality === "string" ? { quality: value.quality } : undefined;
  return {
    model: apiId,
    task_type: sources.length > 0 ? "I2I" : "T2I",
    prompt: typeof value.prompt === "string" ? value.prompt : "",
    image_config: imageConfig(spec, value),
    ...(level ? { optimization_level: level } : {}),
    ...(output ? { image_output: output } : {}),
    ...(typeof value.seed === "number" ? { seed: value.seed } : {}),
    ...(sources.length > 0 ? { src_image_urls: sources } : {}),
  };
}

type SpeechTask = "T2S" | "T2D";

interface MachGenSpeechTarget {
  model: string;
  task: SpeechTask;
  surface: MachGenSpeechSurface;
}

export const MACHGEN_DIALOGUE_SUFFIX = "/dialogue";

const SPEECH_OUTPUT_FORMAT = "mp3_44100_128";
const SPEECH_OWN_FIELDS: ReadonlySet<string> = new Set(["voice_id", "turns", "output_format"]);

const MACHGEN_SPEECH_VOICES: Readonly<Record<string, string>> = {
  "Eleven-v4": "JBFqnCBsd6RMkjVDRZzb",
  "Fish-S3-Pro": "933563129e564b19a115bedd57b7406a",
  "Fish-Drama-3": "933563129e564b19a115bedd57b7406a",
};

const SPEECH_SETTING_DESCRIPTIONS: Readonly<Record<string, string>> = {
  stability: "Voice stability, 0-1: lower is more expressive",
  similarity_boost: "How closely to hold to the voice, 0-1",
  apply_text_normalization: "Spell out numbers and abbreviations: auto, on or off",
  normalization_language: "Language code for text normalization, such as en or ja",
  temperature: "Sampling temperature, 0-1",
  top_p: "Nucleus sampling, 0.01-1",
  repetition_penalty: "Repetition penalty, 0-2",
  volume: "Volume change in dB, -20 to 20",
};

export const MACHGEN_SPEECH_MODELS: readonly string[] = Object.entries(MACHGEN_SPEECH_SURFACES).flatMap(([model, surfaces]) => [
  ...(surfaces.T2S ? [model] : []),
  ...(surfaces.T2D ? [`${model}${MACHGEN_DIALOGUE_SUFFIX}`] : []),
]);

function speechTarget(apiId: string): MachGenSpeechTarget | null {
  const task: SpeechTask = apiId.endsWith(MACHGEN_DIALOGUE_SUFFIX) ? "T2D" : "T2S";
  const model = task === "T2D" ? apiId.slice(0, -MACHGEN_DIALOGUE_SUFFIX.length) : apiId;
  const surface = Object.hasOwn(MACHGEN_SPEECH_SURFACES, model) ? MACHGEN_SPEECH_SURFACES[model]?.[task] : undefined;
  return surface ? { model, task, surface } : null;
}

function speechSetting(field: string, surface: MachGenSpeechSurface): ZodType {
  if (field === "speed" && surface.speedRange) {
    const [low, high] = surface.speedRange;
    return z.number().min(low).max(high).optional().describe(`Speaking speed, ${low}-${high}`);
  }
  const shape: Readonly<Record<string, ZodType>> = MachGenAudioConfigSchema.shape;
  return shape[field]!.describe(SPEECH_SETTING_DESCRIPTIONS[field] ?? field);
}

function speechSettingFields(surface: MachGenSpeechSurface): string[] {
  return surface.fields.filter((field) => !SPEECH_OWN_FIELDS.has(field));
}

function speechSettings(surface: MachGenSpeechSurface): ZodRawShape {
  return Object.fromEntries(speechSettingFields(surface).map((field) => [field, speechSetting(field, surface)]));
}

function voiceField(target: MachGenSpeechTarget): ZodType {
  const speaks = target.task === "T2S" ? "the voice that speaks the prompt" : "the voice that speaks the prompt when no turns are given";
  const field = z.string().min(1).describe(`MachGen voice id from its ${target.model} voice library: ${speaks}`);
  const voice = MACHGEN_SPEECH_VOICES[target.model];
  return voice ? field.default(voice) : field;
}

function speechInput(target: MachGenSpeechTarget): WireSpec["input"] {
  return z.object({
    prompt: z.string().min(1).describe(`The words to speak, up to ${target.surface.maxChars} characters`),
    voice_id: voiceField(target),
    ...speechSettings(target.surface),
  });
}

function turnsField(surface: MachGenSpeechSurface): ZodType {
  const turns = z.array(z.object({ voice_id: z.string().min(1), text: z.string().min(1) })).min(1);
  const voices = surface.maxVoices === undefined ? "" : ` and ${surface.maxVoices} voices`;
  return (surface.maxTurns === undefined ? turns : turns.max(surface.maxTurns)).optional()
    .describe(`The dialogue in order, one { voice_id, text } per line: up to ${surface.maxChars} characters${voices} in all`);
}

function dialogueInput(target: MachGenSpeechTarget): WireSpec["input"] {
  return z.object({
    prompt: z.string().optional().describe("Words for a single speaker in voice_id; leave it empty when turns carry the dialogue"),
    voice_id: voiceField(target),
    turns: turnsField(target.surface),
    ...speechSettings(target.surface),
  }).superRefine((value, ctx) => {
    const record = value as Record<string, unknown>;
    const prompt = text(record.prompt);
    const turns = Array.isArray(record.turns) ? record.turns : [];
    if (prompt === null && turns.length === 0) addIssue(ctx, "prompt", "Required: the words to speak, or turns");
    if (prompt !== null && turns.length > 0) addIssue(ctx, "turns", "give the dialogue as turns or as one prompt, not both");
  });
}

function speechRequest(target: MachGenSpeechTarget, value: Record<string, unknown>): Record<string, unknown> {
  const settings = Object.fromEntries(speechSettingFields(target.surface)
    .filter((field) => value[field] !== undefined)
    .map((field) => [field, value[field]]));
  if (target.task === "T2S") {
    return {
      model: target.model,
      task_type: "T2S",
      prompt: String(value.prompt),
      audio_config: { voice_id: value.voice_id, ...settings, output_format: SPEECH_OUTPUT_FORMAT },
    };
  }
  const turns = Array.isArray(value.turns) && value.turns.length > 0 ? value.turns : [{ voice_id: value.voice_id, text: value.prompt }];
  return {
    model: target.model,
    task_type: "T2D",
    prompt: "",
    audio_config: { turns, ...settings, output_format: SPEECH_OUTPUT_FORMAT },
  };
}

export function machgenUpscaleRequirement(upscale: MachGenUpscaleSpec): string {
  const heights = upscale.sourceHeights.map(resolutionLabel).join(" or ");
  return `MachGen ${upscale.action} only its own ${upscale.sourceModel} ${heights} videos of ${upscale.minSeconds}-${upscale.maxSeconds} s`;
}

function upscaleVideoField(upscale: MachGenUpscaleSpec): z.ZodString {
  const target = upscale.taskType === "SHARPEN" ? "sharpen at its own length and height" : `re-render at ${resolutionLabel(upscale.height)}`;
  return z.string().min(1).describe(`The ${upscale.sourceModel} video to ${target}`);
}

function sourceHeightField(upscale: MachGenUpscaleSpec): ZodRawShape {
  if (upscale.taskType !== "SHARPEN") return {};
  return { source_height: z.number().int().positive().optional().describe("Height of the source video; filled from the connected book video") };
}

function upscaleInput(upscale: MachGenUpscaleSpec): WireSpec["input"] {
  return z.object({
    video_url: upscaleVideoField(upscale),
    ...sourceHeightField(upscale),
  }).superRefine((value, ctx) => {
    const source = parseTaskUrl(value.video_url);
    if (!source) addIssue(ctx, "video_url", `connect a video from this book; ${machgenUpscaleRequirement(upscale)}`);
    else if (source.seconds < upscale.minSeconds || source.seconds > upscale.maxSeconds) {
      addIssue(ctx, "video_url", `the source is ${source.seconds} s; ${machgenUpscaleRequirement(upscale)}`);
    }
  });
}

function upscaleHeight(upscale: MachGenUpscaleSpec, value: Record<string, unknown>): unknown {
  return upscale.taskType === "SHARPEN" ? value.source_height : upscale.height;
}

function upscaleRequest(upscale: MachGenUpscaleSpec, value: Record<string, unknown>): Record<string, unknown> {
  const source = parseTaskUrl(value.video_url);
  return {
    model: upscale.model,
    task_type: upscale.taskType,
    prompt: "",
    video_config: { height: upscaleHeight(upscale, value), duration_secs: source?.seconds },
    src_task_ids: [source?.taskId ?? String(value.video_url)],
  };
}

export const MACHGEN_TOPAZ_MODELS: readonly string[] = Object.keys(MACHGEN_VIDEO_UPSCALE).filter((apiId) => apiId.startsWith("Topaz-"));

export const MACHGEN_GEMINI_UPSCALE = "Gemini-Omni-1.2-Flash/upscale";
export const MACHGEN_RECAST = "MiniMax-H3/recast";

export function machgenRecast(apiId: string): boolean {
  return apiId === MACHGEN_RECAST;
}

function recastInput(): WireSpec["input"] {
  const recast = MACHGEN_VIDEO_RECAST["MiniMax-H3"];
  const minSeconds = recast.durations[0] ?? 1;
  const maxSeconds = recast.durations[recast.durations.length - 1] ?? 30;
  return z.object({
    prompt: z.string().min(1).max(recast.maxPromptChars).describe("How to replace the subject in the source video"),
    video_url: z.string().min(1).describe("A 1-30 s video from this book to recast"),
    image_url: z.string().min(1).describe("Reference image of the replacement subject"),
    scope: MachGenEditConfigSchema.shape.scope.default("person").describe("What to replace in the source video"),
    target: MachGenEditConfigSchema.shape.target.describe("Optional description of the subject as it appears in the source video"),
    source_seconds: z.number().int().min(minSeconds).max(maxSeconds).optional().describe("Whole seconds of the source video; filled from the connected book video"),
  }).superRefine((value, ctx) => {
    if (value.source_seconds === undefined) addIssue(ctx, "video_url", "connect a video from this book so its length is known");
  });
}

function recastRequest(value: Record<string, unknown>): Record<string, unknown> {
  const source = parseTaskUrl(value.video_url);
  const target = text(value.target);
  return {
    model: "MiniMax-H3",
    task_type: "RECAST",
    prompt: String(value.prompt),
    video_config: { height: MACHGEN_VIDEO_RECAST["MiniMax-H3"].heights[0] ?? 768, duration_secs: value.source_seconds },
    edit_config: { scope: value.scope, ...(target ? { target } : {}) },
    ...(source ? { src_task_ids: [source.taskId] } : { src_video_urls: [String(value.video_url)] }),
    src_image_urls: [String(value.image_url)],
  };
}

interface MachGenSourceUpscale {
  model: string;
  fallback?: string;
}

const MACHGEN_SOURCE_UPSCALES: Readonly<Record<string, MachGenSourceUpscale>> = {
  ...Object.fromEntries(MACHGEN_TOPAZ_MODELS.map((apiId) => [apiId, { model: apiId }])),
  [MACHGEN_GEMINI_UPSCALE]: { model: "Gemini-Omni-1.2-Flash", fallback: "1080p" },
};

export function machgenSourceUpscale(apiId: string): boolean {
  return Object.hasOwn(MACHGEN_SOURCE_UPSCALES, apiId);
}

function topazInput(apiId: string): WireSpec["input"] {
  const source = MACHGEN_SOURCE_UPSCALES[apiId]!;
  const upscale = MACHGEN_VIDEO_UPSCALE[source.model]!;
  const labels = upscale.heights.map(resolutionLabel) as [string, ...string[]];
  const fallback = source.fallback ?? (labels.includes("2160p") ? "2160p" : labels[labels.length - 1]!);
  const engines = upscale.engines as [string, ...string[]] | undefined;
  return z.object({
    video_url: z.string().min(1).describe("A video from this book: MachGen upscales its own unedited output by task id and uploads any other"),
    resolution: z.enum(labels).default(fallback).describe("Target short-edge resolution; must exceed the source's short edge"),
    ...(engines?.length ? { engine: z.enum(engines).optional().describe("Topaz enhancement model") } : {}),
    source_seconds: z.number().int().positive().optional().describe("Whole seconds of the source video; filled from the connected book video"),
  }).superRefine((value, ctx) => {
    if (value.source_seconds === undefined) addIssue(ctx, "video_url", "connect a video from this book so its length is known");
  });
}

function topazRequest(apiId: string, value: Record<string, unknown>): Record<string, unknown> {
  const engine = text(value.engine);
  const source = parseTaskUrl(value.video_url);
  return {
    model: MACHGEN_SOURCE_UPSCALES[apiId]!.model,
    task_type: "UPSCALE",
    prompt: "",
    video_config: { height: heightOf(value), duration_secs: value.source_seconds },
    ...(source ? { src_task_ids: [source.taskId] } : { src_video_urls: [String(value.video_url)] }),
    ...(engine ? { upscale_config: { engine } } : {}),
  };
}

interface MachGenAdapterVariant {
  model: string;
  adapter: string;
}

const MACHGEN_ADAPTER_VARIANTS: Readonly<Record<string, MachGenAdapterVariant>> = {
  "MiniMax-H3-Turbo/hyperflow": { model: "MiniMax-H3-Turbo", adapter: "hyperflow" },
  "MiniMax-H3-Turbo/pika_h3_flex": { model: "MiniMax-H3-Turbo", adapter: "pika_h3_flex" },
};

export const MACHGEN_ADAPTER_MODELS: readonly string[] = Object.keys(MACHGEN_ADAPTER_VARIANTS);

export function machgenWire(apiId: string): WireSpec | null {
  if (machgenRecast(apiId)) {
    return { input: recastInput(), fixed: {}, wrap: recastRequest, request: MachGenGenerateRequestSchema };
  }
  if (machgenSourceUpscale(apiId)) {
    return { input: topazInput(apiId), fixed: {}, wrap: (value) => topazRequest(apiId, value), request: MachGenGenerateRequestSchema };
  }
  const upscale = MACHGEN_UPSCALES[apiId];
  if (upscale) {
    return { input: upscaleInput(upscale), fixed: {}, wrap: (value) => upscaleRequest(upscale, value), request: MachGenGenerateRequestSchema };
  }
  const speech = speechTarget(apiId);
  if (speech) {
    const input = speech.task === "T2S" ? speechInput(speech) : dialogueInput(speech);
    return { input, fixed: {}, wrap: (value) => speechRequest(speech, value), request: MachGenGenerateRequestSchema };
  }
  const image = MACHGEN_IMAGE_SPECS[apiId];
  if (image) {
    return { input: imageInput(apiId, image), fixed: {}, wrap: (value) => imageRequest(apiId, image, value), request: MachGenGenerateRequestSchema };
  }
  const variant = MACHGEN_ADAPTER_VARIANTS[apiId];
  const model = variant?.model ?? apiId;
  const spec = MACHGEN_MODELS[model];
  if (!spec) return null;
  return {
    input: machgenInput(spec),
    fixed: {},
    wrap: (value) => ({ ...machgenRequest(model, spec, value), ...(variant ? { adapter: variant.adapter } : {}) }),
    request: MachGenGenerateRequestSchema,
  };
}
