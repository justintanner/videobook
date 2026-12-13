import { extname } from "node:path";
import type { Engine } from "videobook-engine";
import { requireApiKey } from "../../api-key.js";
import { callFlow2ApiGenerateContent } from "../../usage-providers.js";
import { providerEndpoints } from "../endpoints.js";
import { flow2apiTargetModel, isFlow2ApiVideoModel } from "../flow2api.js";
import { requireFlow2ApiBaseURL } from "../flow2api-config.js";
import { assetRef, readAssetRef } from "./asset-ref.js";
import type { ProviderAdapter, ProviderOutput, SubmitContext, SubmitResult } from "./types.js";

const IMAGE_TIMEOUT_MS = 5 * 60_000;
const VIDEO_TIMEOUT_MS = 25 * 60_000;

const IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
};

const VIDEO_MIME_TYPES: Readonly<Record<string, string>> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

const OUTPUT_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

interface Flow2ApiPart {
  inlineData?: { mimeType?: string; data?: string };
  fileData?: { mimeType?: string; fileUri?: string };
}

interface Flow2ApiCandidate {
  content?: { parts?: Flow2ApiPart[] };
}

interface Flow2ApiResponse {
  responseId?: string;
  candidates?: Flow2ApiCandidate[];
}

async function inlineBookMedia(
  engine: Engine,
  ref: string,
  kind: "image" | "video",
): Promise<{ data: string; mimeType: string }> {
  if (!ref.startsWith("asset://")) {
    throw new Error(`Flow2API takes ${kind}s from this book, not a URL: ${ref}`);
  }
  const { bytes, filename } = await readAssetRef(engine, ref);
  const table = kind === "video" ? VIDEO_MIME_TYPES : IMAGE_MIME_TYPES;
  const mimeType = table[extname(filename).toLowerCase()];
  if (!mimeType) throw new Error(`Flow2API does not accept ${filename} as ${kind === "video" ? "a video" : "an image"}`);
  return { data: bytes.toString("base64"), mimeType };
}

async function hydrateContents(engine: Engine, request: Record<string, unknown>): Promise<Record<string, unknown>> {
  const contents = Array.isArray(request.contents)
    ? request.contents as Array<{ role?: string; parts?: Array<Record<string, unknown>> }>
    : [];
  const hydratedContents = await Promise.all(contents.map(async (entry) => ({
    ...entry,
    parts: await Promise.all((entry.parts ?? []).map(async (part) => {
      const inline = part.inlineData as { data?: unknown; mimeType?: unknown } | undefined;
      if (inline && typeof inline.data === "string" && inline.data.startsWith("asset://")) {
        const kind = typeof inline.mimeType === "string" && inline.mimeType.startsWith("video/") ? "video" : "image";
        const { data, mimeType } = await inlineBookMedia(engine, inline.data, kind);
        return { ...part, inlineData: { mimeType, data } };
      }
      return part;
    })),
  })));
  return { ...request, contents: hydratedContents };
}

function resolveFileUri(uri: string, baseURL: string): string {
  if (/^https?:\/\//iu.test(uri)) return uri;
  return new URL(uri, `${baseURL.replace(/\/+$/u, "")}/`).toString();
}

function parseOutputs(response: Flow2ApiResponse, baseURL: string): ProviderOutput[] {
  const outputs: ProviderOutput[] = [];
  for (const candidate of response.candidates ?? []) {
    for (const part of candidate.content?.parts ?? []) {
      const data = part.inlineData?.data;
      const mime = part.inlineData?.mimeType;
      if (typeof data === "string" && data.length > 0 && typeof mime === "string") {
        const extension = OUTPUT_EXTENSIONS[mime.toLowerCase()];
        if (extension) {
          outputs.push({ bytes: Buffer.from(data, "base64"), extension });
          continue;
        }
      }
      const fileUri = part.fileData?.fileUri;
      if (typeof fileUri === "string" && fileUri.trim().length > 0) {
        outputs.push({ url: resolveFileUri(fileUri.trim(), baseURL) });
      }
    }
  }
  return outputs;
}

interface Flow2ApiMediaResult {
  taskId: string;
  outputs: ProviderOutput[];
}

async function runFlow2ApiMedia(
  engine: Engine,
  apiId: string,
  request: Record<string, unknown>,
  options: { mode?: string; signal?: AbortSignal } = {},
): Promise<Flow2ApiMediaResult> {
  const apiKey = requireApiKey("FLOW2API_API_KEY");
  const baseURL = requireFlow2ApiBaseURL();
  const video = isFlow2ApiVideoModel(apiId);
  const timeoutMs = providerEndpoints().timeoutMs ?? (video ? VIDEO_TIMEOUT_MS : IMAGE_TIMEOUT_MS);
  const targetModel = flow2apiTargetModel(apiId, request, options.mode);
  const hydrated = await hydrateContents(engine, request);
  const raw = await callFlow2ApiGenerateContent({
    baseURL,
    apiKey,
    model: targetModel,
    request: hydrated,
    timeoutMs,
    signal: options.signal,
  });
  const response = raw as Flow2ApiResponse;
  const outputs = parseOutputs(response, baseURL);
  if (outputs.length === 0) {
    throw new Error(`Flow2API ${apiId} returned no ${video ? "video" : "image"}`);
  }
  return { taskId: response.responseId ?? `${targetModel}-${Date.now()}`, outputs };
}

export async function runFlow2ApiImage(
  engine: Engine,
  apiId: string,
  request: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ taskId: string; outputs: Array<{ bytes: Buffer; extension: string }> }> {
  const result = await runFlow2ApiMedia(engine, apiId, request, { signal });
  const outputs = await Promise.all(result.outputs.map(async (output) => {
    if ("bytes" in output) return output;
    const response = await fetch(output.url, { signal });
    if (!response.ok) {
      throw new Error(`Flow2API output download failed (${response.status})`);
    }
    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    const extension = OUTPUT_EXTENSIONS[contentType] ?? "png";
    return { bytes: Buffer.from(await response.arrayBuffer()), extension };
  }));
  return { taskId: result.taskId, outputs };
}

export function flow2apiAdapterFor(apiId: string): ProviderAdapter {
  return {
    provider: "flow2api",
    envKey: "FLOW2API_API_KEY",
    upload: async (_engine, assetId, filename) => assetRef(assetId, filename),
    uploadUrl: async (url) => {
      throw new Error(`Flow2API takes media from this book, not a URL: ${url}`);
    },
    submit: async (request, context: SubmitContext): Promise<SubmitResult> => {
      const result = await runFlow2ApiMedia(context.engine, apiId, request, {
        mode: context.mode,
        signal: context.ctx.signal,
      });
      return { kind: "done", taskId: result.taskId, outputs: result.outputs };
    },
  };
}
