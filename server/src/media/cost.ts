import { createFal } from "../usage-providers.js";
import { dubVideoQuality, estimateDubCost } from "../dub-video.js";
import { getApiKey } from "../api-key.js";
import { quoteMachGenUpscale } from "./adapters/machgen.js";
import {
  computeEstimate,
  createFalEstimateCache,
  isFalDynamicPricingEndpoint,
  isMachGenQuotePriced,
  resolveFalDynamicEstimate,
  type CostEstimate,
  type CostHints,
  type EstimateRequest,
  type FalEstimateCache,
  type FalEstimateLike,
  type FalEstimator,
} from "@apicity/cost";
import { isAlibabaTtsModel, isAlibabaVideoModel } from "./alibaba.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";
import type { ResolvedModel } from "./types.js";

export {
  FAL_HISTORICAL_ESTIMATE_SOURCE,
  historicalAverageWarnings,
  LOWER_BOUND_ESTIMATE_SOURCE,
  lowerBoundWarnings,
} from "../usage-quote.js";

export type GenerationEstimate =
  | { ok: true; estimate: CostEstimate; request: Record<string, unknown> }
  | { ok: false; error: string };

const FAL_ESTIMATE_TTL_MS = 5 * 60 * 1000;

let falEstimateCache: FalEstimateCache = createFalEstimateCache({
  ttlMs: FAL_ESTIMATE_TTL_MS,
  maxEntries: 128,
});
let estimatorOverrideActive = false;
let estimatorOverride: FalEstimator | null = null;
let liveEstimatorKey: string | undefined;
let liveEstimator: FalEstimator | undefined;

function freshFalEstimateCache(): FalEstimateCache {
  return createFalEstimateCache({ ttlMs: FAL_ESTIMATE_TTL_MS, maxEntries: 128 });
}

export function installFalDynamicEstimator(estimator: FalEstimator | null): () => void {
  const previous = {
    active: estimatorOverrideActive,
    estimator: estimatorOverride,
    cache: falEstimateCache,
  };
  estimatorOverrideActive = true;
  estimatorOverride = estimator;
  falEstimateCache = freshFalEstimateCache();
  return () => {
    estimatorOverrideActive = previous.active;
    estimatorOverride = previous.estimator;
    falEstimateCache = previous.cache;
  };
}

function falAdminKey(): string | undefined {
  const value = process.env.FAL_ADMIN_API_KEY?.trim();
  return value ? value : undefined;
}

function falPricingEstimator(apiKey: string): FalEstimator {
  const estimate = createFal({ apiKey }).v1.models.pricing.estimate;
  return (request) => estimate(request);
}

function currentFalEstimator(): FalEstimator | null {
  if (estimatorOverrideActive) return estimatorOverride;
  const apiKey = falAdminKey();
  if (!apiKey) return null;
  if (liveEstimator && liveEstimatorKey === apiKey) return liveEstimator;
  liveEstimatorKey = apiKey;
  liveEstimator = falPricingEstimator(apiKey);
  return liveEstimator;
}

const unconfiguredFalPricing: FalEstimator = () => Promise.reject(new Error("FAL_ADMIN_API_KEY is not set"));

export async function estimateFalRequest(
  endpoint: string,
  payload: Record<string, unknown>,
  hints?: CostHints,
  unitQuantity?: number,
): Promise<CostEstimate> {
  const quality = dubVideoQuality(`fal:${endpoint}`);
  const durationSeconds = hints?.inputDurationSeconds;
  if (unitQuantity === undefined && quality && durationSeconds !== undefined && Number.isFinite(durationSeconds) && durationSeconds > 0) {
    return estimateDubCost({ durationSeconds, quality, languageCount: 1, dynamicDuration: payload.enable_dynamic_duration === true });
  }
  const estimator = currentFalEstimator();
  if (!estimator && unitQuantity === undefined) {
    return computeEstimate({
      provider: "fal",
      payload,
      endpoint,
      ...(hints ? { costHints: hints } : {}),
    });
  }
  return resolveFalDynamicEstimate(endpoint, payload, estimator ?? unconfiguredFalPricing, {
    ...(hints ? { hints } : {}),
    ...(unitQuantity !== undefined ? { unitQuantity } : { callQuantity: 1 }),
    cache: falEstimateCache,
  });
}

function validFalEstimate(answer: FalEstimateLike | undefined): answer is FalEstimateLike {
  if (!answer || typeof answer.total_cost !== "number" || !Number.isFinite(answer.total_cost) || answer.total_cost < 0) {
    return false;
  }
  return !answer.currency || answer.currency.toUpperCase() === "USD";
}

export async function estimateFalBilledUnits(
  endpoint: string,
  unitQuantity: number,
): Promise<CostEstimate | null> {
  if (isFalDynamicPricingEndpoint(endpoint)) {
    return estimateFalRequest(endpoint, {}, undefined, unitQuantity);
  }
  if (!Number.isFinite(unitQuantity) || unitQuantity < 0.000001) return null;
  const estimator = currentFalEstimator();
  if (!estimator) return null;
  const cacheKey = `${endpoint}\u0000unit_price\u0000${unitQuantity}`;
  let answer = await falEstimateCache.get(cacheKey);
  if (!answer) {
    try {
      answer = await estimator({
        estimate_type: "unit_price",
        endpoints: { [endpoint]: { unit_quantity: unitQuantity } },
      });
    } catch {
      return null;
    }
    if (!validFalEstimate(answer)) return null;
    await falEstimateCache.set(cacheKey, answer);
  }
  if (!validFalEstimate(answer)) return null;
  return {
    usd: answer.total_cost,
    currency: "USD",
    source: "per-unit-table",
    breakdown: {},
    rateAsOf: null,
    warnings: [],
  };
}

function costProvider(model: ResolvedModel): EstimateRequest["provider"] {
  if (model.provider === "flow2api") throw new Error("Flow2API does not use Apicity per-call pricing");
  return model.provider;
}

function costPayload(model: ResolvedModel, request: Record<string, unknown>, input: Record<string, unknown>): Record<string, unknown> {
  return model.provider === "fal" ? input : request;
}

function numeric(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function durationHint(input: Record<string, unknown>): CostHints {
  const seconds = numeric(input.duration) ?? numeric(input.duration_seconds)
    ?? (numeric(input.music_length_ms) !== undefined ? numeric(input.music_length_ms)! / 1000 : undefined);
  return seconds !== undefined && seconds > 0 ? { durationSeconds: seconds } : {};
}

export function generationCostHints(input: Record<string, unknown>, hints: CostHints): CostHints {
  const combined = { ...durationHint(input), ...hints };
  return combined.durationSeconds === undefined && combined.inputDurationSeconds !== undefined
    ? { ...combined, durationSeconds: combined.inputDurationSeconds }
    : combined;
}

const KIE_EDITS_BILLING_INPUT_LENGTH: ReadonlySet<string> = new Set(["gemini-omni-video", "google/gemini-omni-flash-1-1"]);

export function editBillsInputVideoLength(model: ResolvedModel): boolean {
  return model.provider === "kie" && KIE_EDITS_BILLING_INPUT_LENGTH.has(model.apiId);
}

function inputVideoLengthHints(model: ResolvedModel, input: Record<string, unknown>, hints: CostHints): CostHints | null {
  if (!editBillsInputVideoLength(model) || !Array.isArray(input.video_list) || input.video_list.length === 0) return null;
  const seconds = hints.durationSeconds ?? hints.inputDurationSeconds;
  const rest: CostHints = { ...hints };
  delete rest.durationSeconds;
  return seconds === undefined ? rest : { ...rest, durationSeconds: seconds };
}

function quotableMachGenUpscale(model: ResolvedModel, payload: Record<string, unknown>): boolean {
  return model.provider === "machgen"
    && isMachGenQuotePriced(payload)
    && Array.isArray(payload.src_task_ids) && payload.src_task_ids.length > 0
    && getApiKey("MACHGEN_API_KEY") !== null;
}

async function estimateWireRequest(
  model: ResolvedModel,
  request: Record<string, unknown>,
  input: Record<string, unknown>,
  hints: CostHints = {},
): Promise<CostEstimate> {
  const payload = costPayload(model, request, input);
  const baseHints = inputVideoLengthHints(model, input, hints) ?? generationCostHints(input, hints);
  const costHints = model.provider === "alibaba" && (isAlibabaVideoModel(model.apiId) || isAlibabaTtsModel(model.apiId))
    ? { alibabaDeploymentScope: "International" as const, ...baseHints }
    : baseHints;
  if (model.provider === "fal") return estimateFalRequest(model.apiId, payload, costHints);
  if (model.provider === "flow2api") {
    return {
      usd: 0,
      currency: "USD",
      source: "free",
      breakdown: {},
      rateAsOf: null,
      warnings: [],
    };
  }
  if (quotableMachGenUpscale(model, payload)) return quoteMachGenUpscale(payload, costHints);
  return computeEstimate({
    provider: costProvider(model),
    payload,
    endpoint: model.apiId,
    costHints,
  });
}

export async function estimateGeneration(
  model: ResolvedModel,
  call: WireRequestInput,
  hints: CostHints = {},
): Promise<GenerationEstimate> {
  const built = buildWireRequest(model, call);
  if (!built.ok) return built;
  try {
    return {
      ok: true,
      estimate: await estimateWireRequest(model, built.request, built.input, hints),
      request: built.request,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
