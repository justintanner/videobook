import { isFalDynamicPricingEndpoint, MODEL_DISPLAY, PRICING, type CostUnit, type ModelPricing } from "@apicity/cost";
import { tryResolveModel } from "./media/descriptor.js";

type ModelBilling = "plan" | "paid";

type ModelRate =
  | {
      kind: "tokens";
      inputUsdPerMillion: number;
      outputUsdPerMillion: number;
      cacheReadUsdPerMillion?: number;
      asOf: string;
    }
  | {
      kind: "perUnit";
      unit: CostUnit;
      minUsd: number;
      maxUsd: number;
      asOf: string;
    }
  | {
      kind: "dynamic";
    };

export interface UsageModelMeta {
  providerLabel: string;
  modelLabel: string;
  billing: ModelBilling;
  rate: ModelRate | null;
}

const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google Vertex AI",
  gemini: "Google AI Studio",
  xai: "xAI",
  kie: "Kie",
  kimicoding: "Kimi Coding",
  fal: "FAL",
  alibaba: "Alibaba",
  dashscope: "DashScope",
  elevenlabs: "ElevenLabs",
  machgen: "MachGen",
  wavespeed: "WaveSpeed",
  nunchux: "Nunchux",
  flow2api: "Flow2API",
};

const PLAN_PROVIDERS: ReadonlySet<string> = new Set(["kimicoding", "flow2api"]);

const MODEL_LABEL_OVERRIDES: Readonly<Record<string, string>> = {
  "gpt-6-astra": "GPT-6 Astra",
  "gpt-6.3-astra": "GPT-6.3 Astra",
  "gpt-6-3-astra": "GPT-6.3 Astra",
  "gpt-5.6-sol": "GPT-5.6 Sol",
  "gpt-5-6-sol": "GPT-5.6 Sol",
  "gemini-4-neon": "Gemini 4 Neon",
  k3: "Kimi K3",
};

function pricingProviderFor(provider: string): string {
  return provider === "gemini" ? "google" : provider;
}

function cleanRate(value: number): number {
  return Number(value.toFixed(10));
}

function usageProviderLabel(provider: string): string {
  const key = provider.trim().toLowerCase();
  if (!key) return "Provider";
  return PROVIDER_LABELS[key]
    ?? key.replaceAll("_", " ").replace(/^./u, (char) => char.toUpperCase());
}

function usageProviderBilling(provider: string): ModelBilling {
  return PLAN_PROVIDERS.has(provider.trim().toLowerCase()) ? "plan" : "paid";
}

export function lookupApicityRate(
  provider: string,
  model: string,
  billing: ModelBilling = usageProviderBilling(provider),
): ModelRate | null {
  if (billing === "plan") return null;
  const pricingProvider = pricingProviderFor(provider.trim().toLowerCase());
  if (pricingProvider === "fal" && isFalDynamicPricingEndpoint(model)) {
    return { kind: "dynamic" };
  }
  const table = (PRICING as unknown as Record<string, Record<string, ModelPricing> | undefined>)[pricingProvider];
  const entry = table?.[model];
  if (!entry) return null;
  if (entry.kind === "tokens") {
    return {
      kind: "tokens",
      inputUsdPerMillion: cleanRate(entry.rate.input),
      outputUsdPerMillion: cleanRate(entry.rate.output),
      ...(entry.rate.cacheRead !== undefined ? { cacheReadUsdPerMillion: cleanRate(entry.rate.cacheRead) } : {}),
      asOf: entry.source.asOf,
    };
  }
  const values = Object.values(entry.rates).filter((value) => Number.isFinite(value));
  if (values.length === 0) return null;
  return {
    kind: "perUnit",
    unit: entry.unit,
    minUsd: cleanRate(Math.min(...values)),
    maxUsd: cleanRate(Math.max(...values)),
    asOf: entry.source.asOf,
  };
}

function usageModelDisplayName(provider: string, model: string): string {
  const override = MODEL_LABEL_OVERRIDES[model];
  if (override) return override;
  const pricingProvider = pricingProviderFor(provider.trim().toLowerCase());
  const displayTable = (MODEL_DISPLAY as unknown as Record<string, Record<string, string> | undefined>)[pricingProvider];
  const fromApicity = displayTable?.[model];
  if (fromApicity) return fromApicity;
  const catalog = tryResolveModel(`${provider}:${model}`);
  if (catalog) {
    const suffix = ` (${usageProviderLabel(provider)})`;
    return catalog.title.endsWith(suffix) ? catalog.title.slice(0, -suffix.length) : catalog.title;
  }
  return model;
}

export function usageModelMeta(provider: string, model: string): UsageModelMeta {
  const billing = usageProviderBilling(provider);
  return {
    providerLabel: usageProviderLabel(provider),
    modelLabel: usageModelDisplayName(provider, model),
    billing,
    rate: lookupApicityRate(provider, model, billing),
  };
}
