import { isPreviewPlaceholderUrl, previewPlaceholderUrl } from "../preview-payload.js";
import { resolveModel, UnknownModelError } from "./descriptor.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { buildWireRequest } from "./request.js";
import { normalizeFieldRefs, normalizeRefParams, normalizeRefs } from "./refs.js";
import { isAlibabaTtsModel, isAlibabaVideoModel } from "./alibaba.js";
import { googleDotPath } from "./google.js";
import { flow2apiDotPath } from "./flow2api.js";
import { hasOpenAiImageSources, openaiImageDotPath } from "./openai.js";
import { wavespeedDotPath } from "./wavespeed.js";
import { nunchuxDotPath } from "./nunchux.js";
import { hasXaiImageSources, isKieSunoModel, isKieVeoModel, isXaiImageModel } from "./wire.js";
import { REF_ROLES, type MediaRefs, type ResolvedModel } from "./types.js";

export interface PreviewPlaceholder {
  path: string;
  reference: string;
  url: string;
}

export interface GenerationPreview {
  model: ResolvedModel;
  providerPath: string;
  payload: Record<string, unknown>;
  placeholders: PreviewPlaceholder[];
}

const ELEVENLABS_PATHS: Record<string, string> = {
  "text-to-speech": "elevenlabs.v1.textToSpeech(voice_id, request)",
  "sound-generation": "elevenlabs.v1.soundGeneration(request)",
  music: "elevenlabs.v1.music(request)",
  "video-to-music": "elevenlabs.v1.music.videoToMusic(request)",
};

function providerPath(model: ResolvedModel, request: Record<string, unknown>): string {
  switch (model.provider) {
    case "kie":
      if (isKieVeoModel(model.apiId)) return "kie.veo.post.api.v1.veo.generate(request, { otp })";
      if (isKieSunoModel(model.apiId)) return "kie.suno.post.api.v1.generate(request)";
      return "kie.post.api.v1.jobs.createTask(request, { otp })";
    case "fal":
      return "fal.post.v1.queue.submit()";
    case "xai":
      if (!isXaiImageModel(model.apiId)) return "xai.post.v1.videos.generations(request, { otp })";
      if (hasXaiImageSources(request)) return "xai.post.v1.images.edits(request, { otp })";
      return "xai.post.v1.images.generations(request, { otp })";
    case "alibaba":
      if (isAlibabaVideoModel(model.apiId)) return "alibaba.post.api.v1.services.aigc.videoGeneration.videoSynthesis(request)";
      if (isAlibabaTtsModel(model.apiId)) return "alibaba.post.api.v1.services.audio.tts.speechSynthesizer(request)";
      return "alibaba.post.api.v1.services.aigc.multimodalGeneration.generation(request)";
    case "elevenlabs":
      return ELEVENLABS_PATHS[model.apiId] ?? "elevenlabs";
    case "machgen":
      return "machgen.api.v0.generate(request)";
    case "wavespeed":
      return `wavespeed.${wavespeedDotPath(model.apiId)}(request)`;
    case "nunchux":
      return `nunchux.${nunchuxDotPath(model.apiId, Array.isArray(request.images))}(request)`;
    case "openai":
      return `openai.${openaiImageDotPath(hasOpenAiImageSources(request))}(request)`;
    case "google":
      return `google.${googleDotPath(model.apiId)}(request)`;
    case "flow2api":
      return `flow2api.${flow2apiDotPath(model.apiId)}(request)`;
  }
}

function placeholderRefs(refs: MediaRefs): MediaRefs {
  const placeholders: MediaRefs = {};
  for (const role of REF_ROLES) {
    const list = refs[role];
    if (list) placeholders[role] = list.map((ref) => /^https?:\/\//u.test(ref) ? ref : previewPlaceholderUrl(ref));
  }
  return placeholders;
}

function collectPlaceholders(value: unknown, path: string, found: PreviewPlaceholder[]): void {
  if (typeof value === "string") {
    if (isPreviewPlaceholderUrl(value)) {
      const reference = decodeURIComponent(new URL(value).pathname.slice(1));
      found.push({ path, reference: `@${reference}`, url: value });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectPlaceholders(item, `${path}[${index}]`, found));
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) collectPlaceholders(child, path ? `${path}.${key}` : key, found);
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function optionsOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function previewGeneration(args: Record<string, unknown>): { ok: true; preview: GenerationPreview } | { ok: false; error: string } {
  let model: ResolvedModel;
  try {
    model = resolveModel(String(args.model ?? ""));
  } catch (error) {
    return { ok: false, error: error instanceof UnknownModelError ? error.message : String(error) };
  }
  const refs = normalizeRefs(args.refs);
  const fieldRefs = normalizeFieldRefs(args.field_refs);
  const rawPrompt = stringOrUndefined(args.prompt);
  const fieldIds = Object.values(fieldRefs).flatMap((ids) => ids ?? []);
  const mode = stringOrUndefined(args.mode);
  const built = buildWireRequest(model, {
    prompt: rawPrompt === undefined ? undefined : applyPromptDialect(model.entry.dialect, rawPrompt, refs, fieldIds, mode),
    refUrls: placeholderRefs(refs),
    fieldUrls: Object.fromEntries(Object.entries(fieldRefs).map(([field, ids]) =>
      [field, (ids ?? []).map((ref) => /^https?:\/\//u.test(ref) ? ref : previewPlaceholderUrl(ref))])),
    refParams: normalizeRefParams(args.ref_params),
    options: optionsOf(args.options),
    mode,
  });
  if (!built.ok) return built;
  const payload = model.provider === "fal" ? { endpoint_id: model.apiId, input: built.request } : built.request;
  const placeholders: PreviewPlaceholder[] = [];
  collectPlaceholders(payload, "", placeholders);
  return { ok: true, preview: { model, providerPath: providerPath(model, built.request), payload, placeholders } };
}
