import { z } from "zod";
import { computeEstimate, type CostEstimate, type CostHints, type EndpointEstimate } from "@apicity/cost";
import type { Engine } from "videobook-engine";
import type { ToolDef, ToolResult } from "./tool-def.js";
import { forecastLanguageCall, forecastMessagesCall } from "../cost.js";
import type { BookManager } from "../book-manager.js";
import { INTELLIGENCE_MODEL, OPENAI_ANALYSIS_TOOL } from "../openai-intelligence.js";
import { DEFAULT_CHAT_ROUTE_MODEL, chatModelSchema, resolveChatModel, type ChatRouteApi } from "../chat-models.js";
import { referenceVideoDuration } from "../reference-video-duration.js";
import { readImageSubjectMapRecord, resolveImageSubjectSource } from "../image-subject-map.js";
import { grokSegmentMapRequest, readGrokImagineImage2SourceTaskId, seedreamLayerDecompositionRequest } from "../jobs/image-subjects.js";
import { imageSubjectAnalysisJobIsActive, reuseImageSubjectAnalysis } from "./image-subjects.js";
import { previewPlaceholderUrl } from "../preview-payload.js";
import { defaultImageEditModelId } from "../media/flow2api-config.js";
import { findImageEditModel } from "../image-edit-models.js";
import { tryResolveModel } from "../media/descriptor.js";
import { estimateGeneration } from "../media/cost.js";
import { checkSeedanceEditSource, checkReframeVideoGeometry, normalizeRefParams, normalizeRefs } from "../media/refs.js";
import { kieTaskSourceCostHints } from "../media/kie-task-source.js";
import { resolveGenerationSource } from "../media/generation-source.js";
import { REF_ROLES, type MediaRefs, type ResolvedModel } from "../media/types.js";
import { ANALYZE_AUTO_EDIT_PROMPT, REFINE_AUTO_EDIT_PROMPT } from "../auto-edit/analysis.js";
import { currentBookContext } from "../book-context.js";
import {
  DUB_VIDEO_MAX_DURATION_SECONDS,
  dubLanguageCandidates,
  estimateDubCost,
  isDubVideoModel,
  resolveDubLanguages,
  type DubQuality,
} from "../dub-video.js";
import { resolveVideoAssetReference } from "./video-source-reference.js";

const GENERATION_TOOLS = new Set(["generate_image", "generate_video", "generate_audio"]);
const ANALYSIS_TOOLS = new Set(["analyze_video", "analyze_jokes", "describe_image", "suggest_cuts", "tag_assets", OPENAI_ANALYSIS_TOOL]);
const AUTO_EDIT_REFINEMENT_CUTOFF_SECONDS = 12;
const AUTO_EDIT_ANALYZE_MAX_OUTPUT_TOKENS = 2000;
const AUTO_EDIT_IMAGE_TOKEN_WARNING = "Text-only forecast; excludes image tokens for the sampled frames.";

const callItem = z.object({
  tool_name: z.string().describe("Tool whose cost to estimate: generate_image, generate_video, generate_audio, dub_video, edit_image_subjects, rewrite_prompt, chat or analysis"),
  input: z.record(z.string(), z.unknown()).describe("Same arguments object you'd pass to the tool"),
});

const schema = {
  calls: z
    .array(callItem)
    .min(1)
    .describe("One or more (tool_name, input) pairs. The result sums all entries."),
};

const FREE_ESTIMATE: CostEstimate = {
  usd: 0,
  currency: "USD",
  source: "free",
  breakdown: {},
  rateAsOf: null,
  warnings: [],
};

function unavailable(warning: string): CostEstimate {
  return { ...FREE_ESTIMATE, warnings: [warning] };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function placeholderRefs(refs: MediaRefs): MediaRefs {
  const placeholders: MediaRefs = {};
  for (const role of REF_ROLES) {
    const list = refs[role];
    if (list) placeholders[role] = list.map((ref) => ref.startsWith("http") ? ref : previewPlaceholderUrl(ref));
  }
  return placeholders;
}

async function sourceDuration(engine: Engine, refs: readonly string[]): Promise<number | undefined> {
  for (const ref of refs) {
    const meta = await engine.metadata.artifacts.read<{ duration?: unknown }>(ref.replace(/^@/, ""), "original");
    if (meta.ok && typeof meta.value?.duration === "number" && meta.value.duration > 0) return meta.value.duration;
  }
  return undefined;
}

async function mediaHints(engine: Engine, refs: MediaRefs, model: ResolvedModel): Promise<CostHints> {
  const audioSeconds = () => sourceDuration(engine, (refs.audio ?? []).filter((ref) => !ref.startsWith("http")));
  if (model.entry.outputLength === "audio") {
    const seconds = await audioSeconds();
    return seconds === undefined ? {} : { durationSeconds: seconds };
  }
  const videos = (refs.video ?? []).filter((ref) => !ref.startsWith("http"));
  const videoSeconds = await referenceVideoDuration(engine, videos, { probeMissing: isDubVideoModel(model.id) });
  if (videoSeconds !== undefined) return { inputDurationSeconds: videoSeconds };
  const seconds = await audioSeconds();
  return seconds === undefined ? {} : { inputDurationSeconds: seconds };
}

async function estimateMedia(engine: Engine, input: Record<string, unknown>): Promise<CostEstimate> {
  const modelId = text(input.model);
  const model = modelId ? tryResolveModel(modelId) : null;
  if (!model) return unavailable(`unknown model '${modelId ?? ""}'`);
  const refs = normalizeRefs(input.refs);
  const options = input.options !== null && typeof input.options === "object" && !Array.isArray(input.options)
    ? input.options as Record<string, unknown>
    : {};
  const sourceError = (await checkSeedanceEditSource(engine, model, refs, input.mode))
    ?? await checkReframeVideoGeometry(engine, model, refs, options);
  if (sourceError) return unavailable(sourceError);
  const source = await resolveGenerationSource(engine, model, refs, options);
  if (!source.ok) return unavailable(source.error);
  const hints = { ...await mediaHints(engine, refs, model), ...await kieTaskSourceCostHints(engine, model.id, options), ...source.costHints };
  const result = await estimateGeneration(model, {
    prompt: text(input.prompt),
    refUrls: placeholderRefs(source.refs),
    refParams: normalizeRefParams(input.ref_params),
    options: { ...options, ...source.options },
    mode: text(input.mode),
  }, hints);
  return result.ok ? result.estimate : unavailable(result.error);
}

async function estimateSubjectAnalysis(engine: Engine, input: Record<string, unknown>): Promise<CostEstimate> {
  const artifactId = text(input.artifact_id);
  if (!artifactId) return unavailable("Subject analysis requires an image artifact_id.");
  const source = await resolveImageSubjectSource(engine, artifactId);
  if (source.objectHash !== input.object_hash) return unavailable("The requested image version is stale.");
  const existing = await readImageSubjectMapRecord(engine, artifactId);
  const active = existing?.status === "analyzing" && imageSubjectAnalysisJobIsActive(engine, existing.jobId);
  if (reuseImageSubjectAnalysis(existing, source.objectHash, input.force === true, active)) return FREE_ESTIMATE;

  const url = previewPlaceholderUrl(artifactId);
  const layers = computeEstimate({
    provider: "kie",
    payload: seedreamLayerDecompositionRequest(url, source.width, source.height),
    costHints: { outputImages: 1 },
  });
  const sourceTaskId = await readGrokImagineImage2SourceTaskId(engine, artifactId);
  const segments = computeEstimate({
    provider: "kie",
    payload: grokSegmentMapRequest(sourceTaskId ? { task_id: sourceTaskId } : { image_url: url }),
  });
  const estimate = sumEstimates([layers, segments]);
  return {
    ...estimate,
    warnings: [...estimate.warnings, "Lower bound for one Seedream output image. Each additional layer is billed."],
    notes: [...(estimate.notes ?? []), `Includes one Grok segment map at ${segments.usd} USD.`],
  };
}

async function estimateImageEdit(input: Record<string, unknown>): Promise<CostEstimate> {
  if (input.model === "sharp/layer-composite" && input.operation === "remove") return { ...FREE_ESTIMATE };
  const editModel = findImageEditModel(text(input.model) ?? defaultImageEditModelId());
  const model = editModel ? tryResolveModel(editModel.catalogModel) : null;
  if (!model) return unavailable(`unknown image edit model '${String(input.model)}'`);
  const imageCount = Array.isArray(input.image_refs) && input.image_refs.length > 0 ? input.image_refs.length : 1;
  const result = await estimateGeneration(model, {
    prompt: text(input.prompt) ?? "edit",
    refUrls: { image: Array.from({ length: imageCount }, (_, index) => `https://example.test/edit-${index + 1}.png`) },
  });
  return result.ok ? result.estimate : unavailable(result.error);
}

const CHAT_ROUTE_FORECASTS: Partial<Record<ChatRouteApi, (model: string, input: string) => EndpointEstimate>> = {
  "openai-responses": forecastLanguageCall,
  "anthropic-messages": forecastMessagesCall,
};

function forecastChatCall(input: Record<string, unknown>, prompt: string): CostEstimate {
  const selection = chatModelSchema.safeParse(input.model);
  const route = resolveChatModel(selection.success ? selection.data : undefined);
  if (route.billing === "plan") {
    return { ...FREE_ESTIMATE, notes: [`${route.label} (${route.providerLabel}) runs on a usage plan with no per-call charge.`] };
  }
  const forecast = CHAT_ROUTE_FORECASTS[route.api];
  if (forecast) return forecast(route.model, prompt);
  const fallback = forecastLanguageCall(DEFAULT_CHAT_ROUTE_MODEL, prompt);
  return { ...fallback, notes: [...(fallback.notes ?? []), `Api City cannot forecast ${route.label} (${route.providerLabel}); this is the ${DEFAULT_CHAT_ROUTE_MODEL} forecast.`] };
}

function estimateLanguageCall(toolName: string, input: Record<string, unknown>): CostEstimate {
  const prompt = text(input.prompt) ?? text(input.text) ?? text(input.message) ?? "Analyze the connected input";
  const estimate = toolName === "chat" ? forecastChatCall(input, prompt) : forecastLanguageCall(INTELLIGENCE_MODEL, prompt);
  return { ...estimate, notes: [...(estimate.notes ?? []), "Forecast for one text call; excludes media tokens, tool calls and conversation history."] };
}

async function autoEditVideoDuration(engine: Engine, input: Record<string, unknown>): Promise<number | undefined> {
  if (typeof input.duration === "number" && Number.isFinite(input.duration) && input.duration > 0) {
    return input.duration;
  }
  const assetRef = text(input.asset_id);
  if (!assetRef) return undefined;
  try {
    const artifactId = resolveVideoAssetReference(engine, assetRef, text(input.notebook_id));
    const manifest = await engine.files.manifest(artifactId);
    const streams = engine.streams.list(artifactId);
    if (manifest.ok && streams.ok) {
      const videoFile = manifest.value.files.find((file) => file.name === "original.mp4") ?? manifest.value.files[0];
      const matching = videoFile
        ? streams.value.filter((stream) => stream.sourcePath === videoFile.name && stream.objectHash === videoFile.objectHash)
        : streams.value;
      const video = matching.find((stream) => stream.kind === "video" && stream.video);
      if (video && video.timeBase.denominator > 0) {
        const seconds = video.durationTicks * video.timeBase.numerator / video.timeBase.denominator;
        if (seconds > 0) return seconds;
      }
    }
    return await sourceDuration(engine, [artifactId]);
  } catch {
    return undefined;
  }
}

async function estimateAutoEdit(engine: Engine, input: Record<string, unknown>): Promise<CostEstimate> {
  if (text(input.op) !== "analyze") return { ...FREE_ESTIMATE };
  const duration = await autoEditVideoDuration(engine, input);
  const twoCalls = duration !== undefined && duration > AUTO_EDIT_REFINEMENT_CUTOFF_SECONDS;
  const first = forecastLanguageCall(INTELLIGENCE_MODEL, ANALYZE_AUTO_EDIT_PROMPT, AUTO_EDIT_ANALYZE_MAX_OUTPUT_TOKENS);
  const second = twoCalls
    ? forecastLanguageCall(INTELLIGENCE_MODEL, REFINE_AUTO_EDIT_PROMPT, AUTO_EDIT_ANALYZE_MAX_OUTPUT_TOKENS)
    : null;
  const calls = second ? [first, second] : [first];
  const usd = calls.reduce((total, entry) => total + entry.usd, 0);
  const warnings = [...new Set([...calls.flatMap((entry) => entry.warnings), AUTO_EDIT_IMAGE_TOKEN_WARNING])];
  return {
    usd,
    currency: first.currency,
    source: first.source,
    breakdown: second ? {} : first.breakdown,
    rateAsOf: first.rateAsOf,
    warnings,
    notes: [
      ...(first.notes ?? []),
      `Text-only forecast for ${second ? "two" : "one"} ${INTELLIGENCE_MODEL} call${second ? "s" : ""}; excludes image tokens.`,
    ],
  };
}

async function estimateDubVideo(engine: Engine, input: Record<string, unknown>): Promise<CostEstimate> {
  const rawQuality = input.quality;
  if (rawQuality !== undefined && rawQuality !== "speed" && rawQuality !== "precision") {
    return unavailable(`unknown dub_video quality '${String(rawQuality)}'`);
  }
  const quality: DubQuality = rawQuality ?? "speed";
  const rawLanguage = input.language;
  if (
    typeof rawLanguage !== "string"
    && !(Array.isArray(rawLanguage) && rawLanguage.every((entry) => typeof entry === "string"))
  ) {
    return unavailable("dub_video requires language");
  }
  const resolved = resolveDubLanguages(rawLanguage, dubLanguageCandidates(quality));
  if (!resolved.ok) return unavailable(resolved.error);

  const assetRef = text(input.asset_id);
  let durationSeconds: number | undefined;
  if (assetRef) {
    let artifactId: string;
    try {
      artifactId = resolveVideoAssetReference(
        engine,
        assetRef,
        text(input.notebook_id) ?? currentBookContext()?.notebookId,
      );
    } catch (cause) {
      return unavailable(cause instanceof Error ? cause.message : String(cause));
    }
    const artifact = engine.artifacts.get(artifactId);
    if (!artifact.ok) return unavailable(artifact.error.message);
    if (artifact.value.kind !== "video") {
      return unavailable(`dub_video requires video media; ${artifactId} is ${artifact.value.kind}`);
    }
    durationSeconds = await referenceVideoDuration(engine, [artifactId], { probeMissing: true });
  } else if (typeof input.duration === "number" && Number.isFinite(input.duration) && input.duration > 0) {
    durationSeconds = input.duration;
  } else {
    return unavailable("dub_video requires a video asset_id");
  }

  if (durationSeconds === undefined) {
    return unavailable("Could not determine source video duration for dub_video");
  }
  if (durationSeconds > DUB_VIDEO_MAX_DURATION_SECONDS) {
    return unavailable(
      `Source video is ${Math.round(durationSeconds * 10) / 10}s long, which exceeds HeyGen Translate's ${DUB_VIDEO_MAX_DURATION_SECONDS}s (8-minute) limit. Use trim_video to shorten it first.`,
    );
  }
  return estimateDubCost({
    durationSeconds,
    languageCount: resolved.languages.length,
    quality,
    dynamicDuration: input.dynamic_duration === true,
  });
}

async function estimateOne(engine: Engine, toolName: string, input: Record<string, unknown>): Promise<CostEstimate> {
  if (GENERATION_TOOLS.has(toolName)) return estimateMedia(engine, input);
  if (toolName === "dub_video") return estimateDubVideo(engine, input);
  if (toolName === "analyze_image_subjects") return estimateSubjectAnalysis(engine, input);
  if (toolName === "edit_image_subjects") return estimateImageEdit(input);
  if (toolName === "edit_video") return estimateAutoEdit(engine, input);
  if (toolName === "rewrite_prompt" || toolName === "chat" || ANALYSIS_TOOLS.has(toolName)) return estimateLanguageCall(toolName, input);
  return unavailable(`no cost adapter registered for tool '${toolName}'`);
}

function sumEstimates(estimates: CostEstimate[]): CostEstimate {
  if (estimates.length === 1) return estimates[0]!;
  const usd = estimates.reduce((acc, e) => acc + e.usd, 0);
  const warnings = estimates.flatMap((e) => e.warnings);
  const allFree = estimates.every((e) => e.source === "free");
  const sources = new Set(estimates.map((e) => e.source));
  return {
    usd,
    currency: "USD",
    source: allFree ? "free" : sources.size === 1 ? estimates[0]!.source : "tokens-heuristic+table",
    breakdown: {},
    rateAsOf: estimates.find((e) => e.rateAsOf)?.rateAsOf ?? null,
    warnings,
    notes: estimates.flatMap((estimate) => estimate.notes ?? []),
  };
}

export function estimateCostDef(engine: Engine, books?: BookManager): ToolDef {
  let injectedBookId: string | null = null;
  try {
    injectedBookId = engine.book.get().bookId;
  } catch {
    injectedBookId = null;
  }

  const estimateCall = async (call: { tool_name: string; input: Record<string, unknown> }) => {
    const bookId = call.input.book_id;
    if (typeof bookId !== "string" || !bookId || bookId === injectedBookId) {
      return estimateOne(engine, call.tool_name, call.input);
    }
    if (!books) throw new Error(`Book not found: ${bookId}`);
    const book = await books.ensure(bookId);
    if (!book.ok) throw new Error(book.error.message);
    return estimateOne(book.value.engine, call.tool_name, call.input);
  };

  return {
    name: "estimate_cost",
    description:
      "Estimate the USD cost of one or more generate_image, generate_video, generate_audio or dub_video calls, given as {tool_name, input}, before running them. Rewrite, chat and analysis use text-call forecasts that exclude media, tools and history. Dynamically billed fal models use fal's historical average per call when FAL_ADMIN_API_KEY is set, and that estimate warns that it ignores the request. MiniMax H3 Max models whose duration and resolution are known, and dub_video calls with a known source video duration, quote those seconds at the published per-second rate instead, as a lower bound with a warning, with or without the key. A MachGen Topaz upscale of a MachGen output uses MachGen's free quote when MACHGEN_API_KEY is set; a video MachGen must upload is quoted when its job submits. Without those keys, or without a published rate, the estimate is $0 with a warning.",
    schema,
    handler: async (args): Promise<ToolResult> => {
      const calls = args.calls as Array<{ tool_name: string; input: Record<string, unknown> }>;
      let estimates: CostEstimate[];
      try {
        estimates = await Promise.all(calls.map(estimateCall));
      } catch (cause) {
        return {
          isError: true,
          content: [{ type: "text", text: cause instanceof Error ? cause.message : String(cause) }],
        };
      }
      const total = sumEstimates(estimates);
      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify({
            estimate: total,
            per_call: estimates.map((e: CostEstimate, i: number) => ({ tool_name: calls[i]!.tool_name, estimate: e })),
          }),
        }],
      };
    },
  };
}
