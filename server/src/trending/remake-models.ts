import { getApiKey } from "../api-key.js";
import { FLOW2API_DEFAULT_IMAGE_MODEL, FLOW2API_DEFAULT_VIDEO_MODEL } from "../media/flow2api-config.js";
import { remakeEditPrompt, remakeFramePrompt, remakeReferencePrompt } from "./remake-plan.js";
import type { TrendingRemakeProvider, TrendingRemakeStepRecord } from "./types.js";

export type RemakeStepKind = "frame" | "edit";

export interface RemakeModel {
  provider: TrendingRemakeProvider;
  model: string;
  name: string;
  tool: "generate_image" | "generate_video";
  operation: string;
  mode?: string;
  options: Readonly<Record<string, string>>;
  sendsDuration: boolean;
  prompt: (character: string) => string;
}

const MODELS: Readonly<Record<RemakeStepKind, Readonly<Record<TrendingRemakeProvider, RemakeModel>>>> = {
  frame: {
    flow2api: {
      provider: "flow2api",
      model: FLOW2API_DEFAULT_IMAGE_MODEL,
      name: "Nano Banana 3",
      tool: "generate_image",
      operation: "edit_image",
      options: { aspect_ratio: "9:16", image_size: "2K" },
      sendsDuration: false,
      prompt: remakeFramePrompt,
    },
    kie: {
      provider: "kie",
      model: "kie:gpt-image-2-6/sunburst-image-to-image",
      name: "GPT Image 2.6 Sunburst",
      tool: "generate_image",
      operation: "edit_image",
      options: { aspect_ratio: "9:16", resolution: "2K" },
      sendsDuration: false,
      prompt: remakeFramePrompt,
    },
  },
  edit: {
    flow2api: {
      provider: "flow2api",
      model: FLOW2API_DEFAULT_VIDEO_MODEL,
      name: "Omni 1.2 Flash",
      tool: "generate_video",
      operation: "edit_video",
      mode: "v2v",
      options: { aspect_ratio: "9:16" },
      sendsDuration: false,
      prompt: remakeEditPrompt,
    },
    kie: {
      provider: "kie",
      model: "kie:minimax-h3/reference-to-video",
      name: "MiniMax H3",
      tool: "generate_video",
      operation: "reference_to_video",
      options: { aspect_ratio: "9:16", resolution: "2K" },
      sendsDuration: true,
      prompt: remakeReferencePrompt,
    },
  },
};

const MINIMAX_MIN_SECONDS = 4;
const MINIMAX_MAX_SECONDS = 15;

export function remakeModel(kind: RemakeStepKind, provider: TrendingRemakeProvider): RemakeModel {
  return MODELS[kind][provider];
}

export function stepModel(kind: RemakeStepKind, step: Pick<TrendingRemakeStepRecord, "provider">): RemakeModel {
  return remakeModel(kind, step.provider ?? "flow2api");
}

export function remakeModelOptions(model: RemakeModel, durationSeconds: number): Record<string, string | number> {
  if (!model.sendsDuration) return { ...model.options };
  const duration = Math.min(MINIMAX_MAX_SECONDS, Math.max(MINIMAX_MIN_SECONDS, Math.round(durationSeconds)));
  return { ...model.options, duration };
}

export function kieConfigured(): boolean {
  return Boolean(getApiKey("KIE_API_KEY"));
}
