import { currentBookContext } from "../book-context.js";
import { z } from "zod";
import type { CostEstimate } from "@apicity/cost";
import type { Engine } from "videobook-engine";
import { queue } from "../queue.js";
import { generationLabel } from "../artifact-label.js";
import { previewPlaceholderUrl } from "../preview-payload.js";
import { resolveModel, UnknownModelError } from "../media/descriptor.js";
import { buildWireRequest } from "../media/request.js";
import { checkFieldRefs, checkSeedanceEditSource, checkInsertVideoTiming, checkReframeVideoGeometry, checkRefDurations, checkRefs, normalizeFieldRefs, normalizeRefParams, normalizeRefs } from "../media/refs.js";
import { resolveGenerationSource } from "../media/generation-source.js";
import { providerEnvKey } from "../media/adapters/index.js";
import { flow2apiBaseURL } from "../media/flow2api-config.js";
import { listModels, modelListing } from "../media/listing.js";
import { MAX_GENERATION_RETRIES, retriesRefusal } from "../media/transient-failure.js";
import { OPERATIONS_BY_MEDIA, REF_ROLES, type FieldRefs, type Media, type MediaRefs, type Operation, type ResolvedModel } from "../media/types.js";
import type { GenerateMediaJob } from "../jobs/generate-media.js";
import type { ToolDef, ToolResult } from "./tool-def.js";

const ARTIFACT_KIND: Record<Media, "img" | "vid" | "aud"> = { image: "img", video: "vid", audio: "aud" };

const OPERATIONS = [
  ...OPERATIONS_BY_MEDIA.image,
  ...OPERATIONS_BY_MEDIA.video,
  ...OPERATIONS_BY_MEDIA.audio,
] as const satisfies readonly Operation[];

const refList = z.union([z.string(), z.array(z.string())]).optional();

function refsSchema() {
  return z.object({
    image: refList.describe("Reference images: artifact ids, @grid addresses resolved to ids, or https URLs"),
    first_frame: refList.describe("First frame image"),
    last_frame: refList.describe("Last frame image"),
    loop: refList.describe("Loop image the video starts and ends on"),
    keyframe: refList.describe("Mid-video keyframe images, in order"),
    video: refList.describe("Reference or source videos"),
    audio: refList.describe("Reference or driving audio"),
  }).optional().describe("Media inputs by role; each model accepts the roles list_generation_models reports");
}

const itemParamList = z.array(z.record(z.string(), z.number()).nullable()).optional();

function refParamsSchema() {
  return z.object({
    image: itemParamList,
    first_frame: itemParamList,
    last_frame: itemParamList,
    loop: itemParamList,
    keyframe: itemParamList,
    video: itemParamList,
    audio: itemParamList,
  }).optional().describe("Per-item values aligned with refs, such as keyframe times: {keyframe: [{timestamp_s: 2}, {timestamp_s: 5}]}. Each model lists its item params under inputs in list_generation_models");
}

function fieldRefsSchema() {
  return z.record(z.string(), z.array(z.string()).max(16)).optional()
    .describe("Media for request fields that have no role, keyed by field, such as {mask_url: [\"@a2\"]} or {target_audio_url: [artifact id]}. Each model lists them under inputs in list_generation_models");
}

function placeholderFieldRefs(fieldRefs: FieldRefs): FieldRefs {
  return Object.fromEntries(Object.entries(fieldRefs).map(([field, refs]) =>
    [field, (refs ?? []).map((ref) => ref.startsWith("http") ? ref : previewPlaceholderUrl(ref))]));
}

function toolError(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function textResult(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function placeholderRefs(refs: MediaRefs): MediaRefs {
  const placeholders: MediaRefs = {};
  for (const role of REF_ROLES) {
    const list = refs[role];
    if (list) placeholders[role] = list.map((ref) => ref.startsWith("http") ? ref : previewPlaceholderUrl(ref));
  }
  return placeholders;
}

function resolveFor(media: Media, raw: unknown): ResolvedModel | string {
  if (typeof raw !== "string" || raw.trim() === "") return "model is required; call list_generation_models";
  try {
    const model = resolveModel(raw.trim());
    return model.media === media ? model : `${model.id} generates ${model.media}, not ${media}`;
  } catch (error) {
    return error instanceof UnknownModelError ? error.message : String(error);
  }
}

function checkOperation(model: ResolvedModel, operation: unknown): string | null {
  if (typeof operation !== "string" || operation === "") return null;
  return model.entry.operations.includes(operation as Operation)
    ? null
    : `${model.id} does not support ${operation}; it supports ${model.entry.operations.join(", ")}`;
}

function optionsOf(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}

function optionalString(raw: unknown): string | undefined {
  return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
}

function retriesOf(raw: unknown): number {
  return typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? Math.min(raw, MAX_GENERATION_RETRIES) : 0;
}

export interface MediaGenerationOverrides {
  label?: string;
  metadata?: Record<string, Record<string, unknown>>;
  quotedEstimate?: CostEstimate;
}

export type EnqueueMediaResult =
  | { ok: true; assetId: string; jobId: string; model: string }
  | { ok: false; error: string };

export async function validateMediaGeneration(engine: Engine, model: ResolvedModel, args: Record<string, unknown>, refs: MediaRefs): Promise<string | null> {
  if (model.retired) return model.retired;
  const retries = retriesRefusal(model.provider, retriesOf(args.retries));
  if (retries) return retries;
  const envKey = providerEnvKey(model);
  if (!process.env[envKey]) return `${envKey} environment variable is not set`;
  if (model.provider === "flow2api" && !flow2apiBaseURL()) return "FLOW2API_BASE_URL environment variable is not set";
  const operationError = checkOperation(model, args.operation);
  if (operationError) return operationError;
  const source = await resolveGenerationSource(engine, model, refs, optionsOf(args.options));
  if (!source.ok) return source.error;
  const fieldRefs = normalizeFieldRefs(args.field_refs);
  const built = buildWireRequest(model, {
    prompt: optionalString(args.prompt),
    refUrls: placeholderRefs(source.refs),
    fieldUrls: placeholderFieldRefs(fieldRefs),
    refParams: normalizeRefParams(args.ref_params),
    options: { ...optionsOf(args.options), ...source.options },
    mode: optionalString(args.mode),
  });
  if (!built.ok) return built.error;
  return (await checkRefs(engine, refs))
    ?? (await checkFieldRefs(engine, model, fieldRefs))
    ?? (await checkInsertVideoTiming(engine, model, refs, optionsOf(args.options)))
    ?? (await checkReframeVideoGeometry(engine, model, refs, built.input))
    ?? (await checkSeedanceEditSource(engine, model, refs, args.mode))
    ?? checkRefDurations(engine, model, refs, fieldRefs);
}

export async function enqueueMediaGeneration(
  engine: Engine,
  model: ResolvedModel,
  args: Record<string, unknown>,
  refs: MediaRefs,
  overrides?: MediaGenerationOverrides,
): Promise<EnqueueMediaResult> {
  const prompt = optionalString(args.prompt);
  const label = overrides?.label ?? generationLabel(model.title, prompt);
  const created = await engine.artifacts.create(ARTIFACT_KIND[model.media], label);
  if (!created.ok) return { ok: false, error: `Failed to create ${model.media} asset: ${created.error.message}` };
  const { artifactId, path } = created.value;
  for (const [key, value] of Object.entries(overrides?.metadata ?? {})) {
    const written = await engine.metadata.artifacts.write(artifactId, key, value);
    if (!written.ok) return { ok: false, error: `Failed to write ${key} metadata: ${written.error.message}` };
  }
  const jobId = `generate-${model.media}-${artifactId}-${Date.now()}`;
  const refParams = normalizeRefParams(args.ref_params);
  const fieldRefs = normalizeFieldRefs(args.field_refs);
  const context = currentBookContext();
  const job: GenerateMediaJob = {
    type: "generate_media",
    ...(context?.runId ? { runId: context.runId } : {}),
    ...(context?.attemptId ? { generationId: context.attemptId } : {}),
    ...(context?.notebookId ? { notebookId: context.notebookId } : {}),
    ...(context?.cellId ? { cellId: context.cellId } : {}),
    model: model.id,
    bookId: String(args.book_id),
    assetId: artifactId,
    assetDir: path,
    ...(prompt !== undefined ? { prompt } : {}),
    refs,
    ...(Object.keys(fieldRefs).length > 0 ? { fieldRefs } : {}),
    ...(Object.keys(refParams).length > 0 ? { refParams } : {}),
    options: optionsOf(args.options),
    ...(optionalString(args.mode) ? { mode: optionalString(args.mode)! } : {}),
    ...(optionalString(args.replace_audio_with) ? { replaceAudioWith: optionalString(args.replace_audio_with)! } : {}),
    ...(overrides?.quotedEstimate ? { quotedEstimate: overrides.quotedEstimate } : {}),
    ...(model.media === "video" && args.transcribe === false ? { transcribe: false as const } : {}),
    ...(retriesOf(args.retries) > 0 ? { retries: retriesOf(args.retries) } : {}),
  };
  await queue.enqueue(jobId, job);
  return { ok: true, assetId: artifactId, jobId, model: model.id };
}

export async function runMediaGeneration(
  engine: Engine,
  media: Media,
  args: Record<string, unknown>,
  overrides?: MediaGenerationOverrides,
): Promise<ToolResult> {
  const model = resolveFor(media, args.model);
  if (typeof model === "string") return toolError(model);
  const refs = normalizeRefs(args.refs);
  const invalid = await validateMediaGeneration(engine, model, args, refs);
  if (invalid) return toolError(invalid);
  const enqueued = await enqueueMediaGeneration(engine, model, args, refs, overrides);
  if (!enqueued.ok) return toolError(enqueued.error);
  return textResult({ asset_id: enqueued.assetId, job_id: enqueued.jobId, model: enqueued.model, status: "enqueued" });
}

function generateDef(engine: Engine, media: Media): ToolDef {
  return {
    name: `generate_${media}`,
    description: `Generate ${media === "audio" ? "audio (speech, dialogue, music, sound effects)" : media === "image" ? "an image" : "a video"} with any catalog model. `
      + "Pick a model id from list_generation_models; options are validated against that model's apicity schema and omitted options use apicity defaults.",
    schema: {
      book_id: z.string().describe("Book id"),
      model: z.string().describe("Model id such as kie:nano-banana-3 or fal:fal-ai/nano-banana-pro; see list_generation_models"),
      prompt: z.string().optional().describe("Prompt; name inputs as @image1, @video1, @audio1, @firstframe or @lastframe"),
      refs: refsSchema(),
      field_refs: fieldRefsSchema(),
      ref_params: refParamsSchema(),
      mode: z.string().optional().describe("Input mode id for models with several (for example i2v or r2v)"),
      operation: z.enum(OPERATIONS_BY_MEDIA[media]).optional().describe("Optional check that the model supports this operation"),
      options: z.record(z.string(), z.unknown()).optional().describe("Model options from list_generation_models"),
      retries: z.number().int().min(0).max(MAX_GENERATION_RETRIES).optional()
        .describe("Times to send the same request again after a passing failure (a timeout, a dropped connection, a busy provider), never after a refusal. Only for providers that do not charge for an attempt (flow2api). Default 0"),
      ...(media === "video" ? {
        replace_audio_with: z.string().optional().describe("Audio artifact to splice over the generated video"),
        transcribe: z.boolean().optional().describe("false skips the automatic speech-to-text pass on the generated video, for footage with no speech"),
      } : {}),
    },
    handler: async (args) => runMediaGeneration(engine, media, args),
  };
}

function listDef(): ToolDef {
  return {
    name: "list_generation_models",
    description: "List the image, video and audio generation models with their input roles, modes and options, read from apicity",
    scope: "global",
    annotations: { readOnlyHint: true },
    schema: {
      media: z.enum(["image", "video", "audio"]).optional().describe("Only models that generate this media"),
      operation: z.enum(OPERATIONS).optional().describe("Only models that support this operation"),
      include_hidden: z.boolean().optional().describe("Include provider variants hidden from the picker"),
    },
    handler: async (args) => {
      const models = listModels({
        ...(typeof args.media === "string" ? { media: args.media as Media } : {}),
        ...(typeof args.operation === "string" ? { operation: args.operation as Operation } : {}),
        includeHidden: args.include_hidden === true,
      });
      return textResult({ models: models.map(modelListing) });
    },
  };
}

export function generateMediaDefs(engine: Engine): ToolDef[] {
  return [generateDef(engine, "image"), generateDef(engine, "video"), generateDef(engine, "audio"), listDef()];
}
