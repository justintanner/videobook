import type { ZodObject, ZodRawShape, ZodType } from "zod";

export type ProviderId = "kie" | "fal" | "xai" | "alibaba" | "elevenlabs" | "machgen" | "wavespeed" | "nunchux" | "openai" | "google" | "flow2api";

export type Media = "image" | "video" | "audio";

export type Operation =
  | "text_to_image"
  | "edit_image"
  | "layer_image"
  | "text_to_video"
  | "image_to_video"
  | "reference_to_video"
  | "edit_video"
  | "extend_video"
  | "upscale_video"
  | "lip_sync"
  | "motion_control"
  | "speech"
  | "dialogue"
  | "music"
  | "sfx"
  | "video_to_music";

export const OPERATIONS_BY_MEDIA = {
  image: ["text_to_image", "edit_image", "layer_image"],
  video: ["text_to_video", "image_to_video", "reference_to_video", "edit_video", "extend_video", "upscale_video", "lip_sync", "motion_control"],
  audio: ["speech", "dialogue", "music", "sfx", "video_to_music"],
} as const satisfies Record<Media, readonly [Operation, ...Operation[]]>;

export type RefRole = "image" | "video" | "audio" | "first_frame" | "last_frame" | "loop" | "keyframe";

export const REF_ROLES: readonly RefRole[] = ["first_frame", "last_frame", "image", "video", "audio", "loop", "keyframe"];

export type PromptDialect =
  | "plain"
  | "natural"
  | "natural_numbered"
  | "natural_kinds"
  | "natural_source_video"
  | "natural_strip_frames"
  | "seedance"
  | "seedance_spaced"
  | "strip_frames"
  | "brackets"
  | "vidu"
  | "kling4"
  | "kling4_keyframes"
  | "kling45_frames"
  | "kling_omni"
  | "gemini_omni"
  | "grok"
  | "happyhorse_edit"
  | "happywan"
  | "minimax_picture"
  | "muse_kie"
  | "pixverse";

export type PromptGuide =
  | "nano_banana"
  | "gpt_image"
  | "kling30"
  | "grok_imagine"
  | "grok_image"
  | "seedance2"
  | "seedance25"
  | "gpt_image_26"
  | "minimax_h3";

export type ModeOptionValue = string | number | boolean;

export interface ModeControlConstraint {
  maximum?: number;
  options?: readonly ModeOptionValue[];
}

export interface ModeSpec {
  id: string;
  label: string;
  roles: readonly RefRole[];
  requireAny?: readonly RefRole[];
  defaults?: Record<string, unknown>;
  fixed?: Readonly<Record<string, ModeOptionValue>>;
  omit?: readonly string[];
  controlLimits?: Readonly<Record<string, ModeControlConstraint>>;
}

export interface RefDurationWindowMs {
  minimum: number;
  maximum?: number;
  maximumTotal?: number;
  measured?: boolean;
}

export interface InputRules {
  maxPromptChars?: number;
  refDurationMs?: Partial<Record<"video" | "audio", RefDurationWindowMs>>;
  maxVideoRefBytes?: number;
}

export type SlotKind = "image" | "video" | "audio";

export interface ItemParamSpec {
  name: string;
  label: string;
  valueType: "number" | "integer";
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: boolean;
  unit?: string;
  defaultValue?: number;
  computedDefault?: "even_seconds";
  legacyOptions?: readonly string[];
}

export type InputLimitBound = number | { option: string; offset: number; cap: number };

export type InputLimit =
  | {
      kind: "max";
      roles: readonly { role: RefRole; weight?: number }[];
      max: InputLimitBound;
      when?: { option: string; equals: string | number | boolean };
      message: string;
    }
  | { kind: "requires"; role: RefRole; requires: RefRole; message: string };

export interface RetiredModel {
  by: string;
  on: string;
  replacement: string;
}

export interface ModelEntry {
  id: string;
  media: Media;
  operations: readonly Operation[];
  title?: string;
  family?: string;
  variant?: string;
  description?: string;
  prompt?: string | null;
  refs?: Partial<Record<RefRole, string | readonly string[] | null>>;
  aliases?: Record<string, string>;
  defaults?: Record<string, unknown>;
  pinnedDefaults?: readonly string[];
  keyframeFps?: number;
  refItem?: Partial<Record<RefRole, Record<string, unknown>>>;
  itemParams?: Partial<Record<RefRole, readonly ItemParamSpec[]>>;
  inputLimits?: readonly InputLimit[];
  dialect?: PromptDialect;
  guide?: PromptGuide;
  modes?: readonly ModeSpec[];
  frameOptions?: Record<string, unknown>;
  rules?: InputRules;
  outputLength?: "audio" | "video";
  hidden?: boolean;
  retired?: RetiredModel;
}

export interface ParsedModelId {
  id: string;
  provider: ProviderId;
  apiId: string;
}

export interface WireSpec {
  input: ZodObject<ZodRawShape>;
  fixed: Record<string, unknown>;
  wrap: (input: Record<string, unknown>, mode?: string) => Record<string, unknown>;
  request: ZodType;
}

export interface SlotField {
  path: string;
  label: string;
  multi: boolean;
  max: number | null;
  urlObject: boolean;
  urlPath?: string;
  keyframe?: boolean;
}

export interface SlotSpec {
  role: RefRole;
  kind: SlotKind;
  label: string;
  field: string;
  fields: SlotField[];
  multi: boolean;
  min: number;
  max: number | null;
  itemParams: readonly ItemParamSpec[];
}

export interface FieldSlotSpec {
  target: string;
  field: string;
  kind: SlotKind;
  label: string;
  fields: SlotField[];
  multi: boolean;
  min: number;
  max: number | null;
}

export type FieldRefs = Partial<Record<string, string[]>>;

export type OptionValueType = "string" | "number" | "integer" | "boolean" | "json";

export interface OptionSpec {
  name: string;
  path: string;
  valueType: OptionValueType;
  required: boolean;
  enumValues: Array<string | number>;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  defaultValue?: unknown;
  description: string;
}

export interface ResolvedModel {
  entry: ModelEntry;
  id: string;
  provider: ProviderId;
  apiId: string;
  media: Media;
  title: string;
  wire: WireSpec;
  promptField: string | null;
  promptRequired: boolean;
  slots: SlotSpec[];
  fieldSlots: FieldSlotSpec[];
  options: OptionSpec[];
  modes: ModeSpec[];
  retired?: string;
}

export type MediaRefs = Partial<Record<RefRole, string[]>>;
