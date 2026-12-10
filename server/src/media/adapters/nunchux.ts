import { extname } from "node:path";
import {
  NunchuxGoogleInteractionsRequestSchema,
  NunchuxGoogleV2InteractionsRequestSchema,
  NunchuxVideosGenerationsRequestSchema,
  NunchuxOpenAiImagesEditsRequestSchema,
  NunchuxOpenAiImagesGenerationsRequestSchema,
  NunchuxSeedream55RequestSchema,
  type NunchuxGoogleInteractionsResponse,
} from "@apicity/nunchux";
import type { Engine } from "videobook-engine";
import { createNunchux } from "../../usage-providers.js";
import { requireApiKey } from "../../api-key.js";
import { uploadAssetFile } from "../../upload.js";
import { providerEndpoints } from "../endpoints.js";
import { isNunchuxGoogleV2Model, isNunchuxTaskModel, nunchuxDotPath, nunchuxFamily, type NunchuxPendingImagePart } from "../nunchux.js";
import { assetRef, readAssetRef } from "./asset-ref.js";
import { nonEmpty, writePendingTask } from "./pending.js";
import { MEDIA_TASK_TYPES, type ProviderAdapter, type ProviderOutput, type SubmitContext, type SubmitResult } from "./types.js";

const IMAGE_TIMEOUT_MS = 5 * 60_000;
const VIDEO_TIMEOUT_MS = 10 * 60_000;

const MIME_TYPES: Readonly<Record<string, string>> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
const EXTENSIONS: Readonly<Record<string, string>> = { "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp" };

export function nunchuxProvider(timeout = 60_000, baseURL = providerEndpoints().nunchuxBaseURL): ReturnType<typeof createNunchux> {
  return createNunchux({
    apiKey: requireApiKey("NUNCHUX_API_KEY"),
    timeout,
    ...(baseURL ? { baseURL } : {}),
  });
}

async function writeCostHints(context: SubmitContext): Promise<void> {
  if (Object.keys(context.costHints).length === 0) return;
  const written = await context.engine.metadata.artifacts.write(context.assetId, "generation-cost-hints", context.costHints);
  if (!written.ok) throw new Error(written.error.message);
}

async function inlineImage(engine: Engine, part: NunchuxPendingImagePart): Promise<{ type: "image"; data: string; mime_type: string }> {
  const { bytes, filename } = await readAssetRef(engine, part.ref);
  const mimeType = MIME_TYPES[extname(filename).toLowerCase()];
  if (!mimeType) throw new Error(`Nunchux takes JPEG, PNG or WebP images, not ${filename}`);
  return { type: "image", data: bytes.toString("base64"), mime_type: mimeType };
}

type NunchuxImageOutput = { bytes: Buffer; extension: string };

function imageOutputs(response: NunchuxGoogleInteractionsResponse): NunchuxImageOutput[] {
  return response.steps.flatMap((step) => step.content ?? []).flatMap((part) => {
    const extension = part.mime_type ? EXTENSIONS[part.mime_type] : undefined;
    return part.type === "image" && part.data && extension ? [{ bytes: Buffer.from(part.data, "base64"), extension }] : [];
  });
}

function modelText(response: NunchuxGoogleInteractionsResponse): string {
  return response.steps.flatMap((step) => step.content ?? []).flatMap((part) => part.type === "text" && part.text ? [part.text.trim()] : []).join(" ");
}

type NunchuxImageResult = { taskId: string; outputs: NunchuxImageOutput[] };

async function interact(apiId: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<NunchuxGoogleInteractionsResponse> {
  const google = nunchuxProvider(IMAGE_TIMEOUT_MS);
  return isNunchuxGoogleV2Model(apiId)
    ? google.v2.google.v1beta.interactions(NunchuxGoogleV2InteractionsRequestSchema.parse(body), signal)
    : google.v1.google.v1beta.interactions(NunchuxGoogleInteractionsRequestSchema.parse(body), signal);
}

async function generateImage(engine: Engine, apiId: string, request: Record<string, unknown>, signal?: AbortSignal): Promise<NunchuxImageResult> {
  const parts = Array.isArray(request.input) ? request.input as Array<Record<string, unknown>> : [];
  const input = await Promise.all(parts.map((part) => part.type === "image" ? inlineImage(engine, part as NunchuxPendingImagePart) : part));
  const response = await interact(apiId, { ...request, input }, signal);
  const outputs = imageOutputs(response);
  if (outputs.length === 0) {
    const reason = modelText(response);
    throw new Error(`Nunchux ${response.model} returned no image (status ${response.status})${reason ? `: ${reason}` : ""}`);
  }
  return { taskId: response.id, outputs };
}

async function inlineImageUrl(engine: Engine, ref: string): Promise<string> {
  if (!ref.startsWith("asset://")) return ref;
  const { bytes, filename } = await readAssetRef(engine, ref);
  const mimeType = MIME_TYPES[extname(filename).toLowerCase()];
  if (!mimeType) throw new Error(`Nunchux takes JPEG, PNG or WebP images, not ${filename}`);
  return `data:${mimeType};base64,${bytes.toString("base64")}`;
}

async function inlineImagePart(engine: Engine, part: unknown): Promise<unknown> {
  const ref = (part as { image_url?: unknown } | undefined)?.image_url;
  return typeof ref === "string" ? { image_url: await inlineImageUrl(engine, ref) } : part;
}

async function inlineGptImageRequest(engine: Engine, request: Record<string, unknown>): Promise<Record<string, unknown>> {
  const inlined: Record<string, unknown> = { ...request };
  if (Array.isArray(request.images)) inlined.images = await Promise.all(request.images.map((part) => inlineImagePart(engine, part)));
  for (const field of ["mask", "markup"]) {
    if (request[field] !== undefined) inlined[field] = await inlineImagePart(engine, request[field]);
  }
  return inlined;
}

async function generateGptImage(engine: Engine, apiId: string, request: Record<string, unknown>, signal?: AbortSignal): Promise<NunchuxImageResult> {
  const images = nunchuxProvider(IMAGE_TIMEOUT_MS).v2.openai.images;
  const body = await inlineGptImageRequest(engine, request);
  const response = Array.isArray(body.images)
    ? await images.edits(NunchuxOpenAiImagesEditsRequestSchema.parse(body), signal)
    : await images.generations(NunchuxOpenAiImagesGenerationsRequestSchema.parse(body), signal);
  const extension = typeof response.output_format === "string" ? response.output_format : String(request.output_format ?? "png");
  const outputs = response.data.flatMap((image) => image.b64_json ? [{ bytes: Buffer.from(image.b64_json, "base64"), extension }] : []);
  if (outputs.length === 0) throw new Error(`Nunchux ${apiId} returned no image`);
  const generationId = response.data.find((image) => image.generation_id)?.generation_id;
  return { taskId: generationId ?? `${apiId}-${response.created}`, outputs };
}

export function runNunchuxImage(engine: Engine, apiId: string, request: Record<string, unknown>, signal?: AbortSignal): Promise<NunchuxImageResult> {
  const family = nunchuxFamily(apiId);
  if (family === "google") return generateImage(engine, apiId, request, signal);
  if (family === "openai") return generateGptImage(engine, apiId, request, signal);
  throw new Error(`Nunchux ${apiId} runs as a task, not an image call`);
}

type NunchuxVideoResult = { taskId: string; outputs: ProviderOutput[] };

async function generateSeedream(engine: Engine, apiId: string, request: Record<string, unknown>, signal?: AbortSignal): Promise<NunchuxVideoResult> {
  const images = Array.isArray(request.image) ? await Promise.all(request.image.map((ref) => inlineImageUrl(engine, String(ref)))) : undefined;
  const body = NunchuxSeedream55RequestSchema.parse({ ...request, ...(images ? { image: images } : {}) });
  const response = await nunchuxProvider(IMAGE_TIMEOUT_MS).v2.bytedance.images.generations(body, signal);
  const outputs = response.data.flatMap((image): ProviderOutput[] => image.url ? [{ url: image.url }] : []);
  if (outputs.length === 0) throw new Error(`Nunchux ${apiId} returned no image`);
  return { taskId: `${apiId}-${response.created}`, outputs };
}

async function generateVideo(apiId: string, request: Record<string, unknown>, signal?: AbortSignal): Promise<NunchuxVideoResult> {
  const response = await nunchuxProvider(VIDEO_TIMEOUT_MS).v1.videos.generations(NunchuxVideosGenerationsRequestSchema.parse(request), signal);
  const outputs = response.data.flatMap((clip): ProviderOutput[] => {
    if (clip.url) return [{ url: clip.url }];
    return clip.b64_json ? [{ bytes: Buffer.from(clip.b64_json, "base64"), extension: "mp4" }] : [];
  });
  if (outputs.length === 0) throw new Error(`Nunchux ${apiId} returned no video`);
  return { taskId: `${apiId}-${response.created}-${response.seed}`, outputs };
}

type NunchuxTaskSubmit = (request: never, signal?: AbortSignal) => Promise<{ data?: { id?: string } }>;

function klingSubmit(client: ReturnType<typeof createNunchux>, apiId: string): NunchuxTaskSubmit {
  let current: unknown = client;
  for (const segment of nunchuxDotPath(apiId).split(".")) {
    current = current !== null && typeof current === "object" ? (current as Record<string, unknown>)[segment] : undefined;
  }
  if (typeof current !== "function") throw new Error(`Nunchux client has no method for ${apiId}`);
  return current as NunchuxTaskSubmit;
}

async function submitTask(request: Record<string, unknown>, context: SubmitContext): Promise<string | null> {
  const client = nunchuxProvider();
  const signal = context.ctx.signal;
  const family = nunchuxFamily(context.model.apiId);
  switch (family) {
    case "alibaba":
      return nonEmpty((await client.v1.alibaba.services.aigc.videoGeneration.videoSynthesis(request as never, signal)).output?.task_id);
    case "bytedance":
      return nonEmpty((await client.v1.bytedance.contents.generations.tasks(request as never, signal)).id);
    case "bytedance_v2":
      return nonEmpty((await client.v2.bytedance.contents.generations.tasks(request as never, signal)).id);
    case "kling":
    case "kling_flash":
    case "kling_image":
      return nonEmpty((await klingSubmit(client, context.model.apiId)(request as never, signal)).data?.id);
    case "minimax":
      return nonEmpty((await client.v1.minimax.v2.videoGeneration(request as never, signal)).task_id);
    case "bytedance_image":
    case "google":
    case "openai":
    case "videos":
      throw new Error(`Nunchux ${family} generation does not run as a task`);
  }
}

async function runSync(request: Record<string, unknown>, context: SubmitContext): Promise<NunchuxVideoResult> {
  const { apiId } = context.model;
  const family = nunchuxFamily(apiId);
  if (family === "videos") return generateVideo(apiId, request, context.ctx.signal);
  if (family === "bytedance_image") return generateSeedream(context.engine, apiId, request, context.ctx.signal);
  return runNunchuxImage(context.engine, apiId, request, context.ctx.signal);
}

async function submit(request: Record<string, unknown>, context: SubmitContext): Promise<SubmitResult> {
  await writeCostHints(context);
  if (!isNunchuxTaskModel(context.model.apiId)) {
    const { taskId, outputs } = await runSync(request, context);
    return { kind: "done", taskId, outputs };
  }
  const taskId = await submitTask(request, context);
  if (!taskId) throw new Error("Nunchux accepted the request without a task id");
  await writePendingTask(context, taskId, MEDIA_TASK_TYPES.nunchux, { nunchuxModel: context.model.apiId });
  return { kind: "pending", taskId };
}

const inlineImageAdapter: ProviderAdapter = {
  provider: "nunchux",
  envKey: "NUNCHUX_API_KEY",
  upload: async (_engine, assetId, filename) => assetRef(assetId, filename),
  uploadUrl: async (url) => {
    throw new Error(`Nunchux Nano Banana takes images from this book, not a URL: ${url}`);
  },
  submit,
};

const taskAdapter: ProviderAdapter = {
  provider: "nunchux",
  envKey: "NUNCHUX_API_KEY",
  upload: uploadAssetFile,
  uploadUrl: async (url) => url,
  submit,
};

const gptImageAdapter: ProviderAdapter = {
  ...inlineImageAdapter,
  uploadUrl: async (url) => url,
};

export function nunchuxAdapterFor(apiId: string): ProviderAdapter {
  const family = nunchuxFamily(apiId);
  if (family === "google") return inlineImageAdapter;
  return family === "openai" || family === "bytedance_image" ? gptImageAdapter : taskAdapter;
}
