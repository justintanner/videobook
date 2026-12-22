import { isFalDynamicPricingEndpoint, MODEL_DISPLAY, PRICING, type CostUnit, type ModelPricing } from "@apicity/cost";
import { tryResolveModel } from "./media/descriptor.js";

export type ModelBilling = "plan" | "plan-credits" | "paid";

export interface PlanAllowance {
  summary: string;
  detail: string;
  docsUrl?: string;
}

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
  allowance: PlanAllowance | null;
}

const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google Vertex AI",
  gemini: "Google AI Studio",
  xai: "xAI",
  kie: "Kie",
  fal: "FAL",
  alibaba: "Alibaba",
  dashscope: "DashScope",
  elevenlabs: "ElevenLabs",
  machgen: "MachGen",
  wavespeed: "WaveSpeed",
  nunchux: "Nunchux",
  flow2api: "Flow2API",
};

const PLAN_PROVIDERS: ReadonlySet<string> = new Set(["flow2api"]);

const PLAN_CREDIT_ALLOWANCES: Readonly<Record<string, PlanAllowance>> = {
  openai: {
    summary: "ChatGPT Pro $100–$500/mo · Business up to $500/mo",
    detail: "Eligible ChatGPT Pro ($100/$200/$500) and Business ($20–$100/seat, up to $500/mo) plans include monthly API credits (no rollover); opt-in data sharing also adds 250K–1M daily tokens.",
    docsUrl: "https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions",
  },
  gemini: {
    summary: "Google AI Pro $10/mo · Ultra 5x $40/mo · Ultra 20x $100/mo",
    detail: "Eligible Google AI Pro ($10/mo), Ultra 5x ($40/mo), and Ultra 20x ($100/mo) plans include monthly Gemini API credits claimed in Google AI Studio (12-month validity).",
    docsUrl: "https://aistudio.google.com/docs/google-ai-plans#claim-api-credits",
  },
  anthropic: {
    summary: "Claude Max $100/mo · Ultra $200/mo · Team up to $500/mo",
    detail: "Eligible Claude Max ($100/mo), Ultra ($200/mo), and Team ($20–$100/seat, up to $500/mo) plans include monthly Claude API credits (no rollover; Pro excluded).",
    docsUrl: "https://support.anthropic.com/en/articles/11090124-monthly-api-credits-for-max-ultra-and-team-plans",
  },
  elevenlabs: {
    summary: "Monthly plan credits (10K–600K+/mo) + PAYG overflow",
    detail: "ElevenLabs subscriptions include a monthly credit allowance shared across web and API (Starter 30K, Creator 121K, Pro 600K), with pay-as-you-go overflow.",
    docsUrl: "https://elevenlabs.io/pricing",
  },
};

const MODEL_LABEL_OVERRIDES: Readonly<Record<string, string>> = {
  "gpt-6-astra": "GPT-6 Astra",
  "gpt-6.3-astra": "GPT-6.3 Astra",
  "gpt-6-3-astra": "GPT-6.3 Astra",
  "gpt-5.6-sol": "GPT-5.6 Sol",
  "gpt-5-6-sol": "GPT-5.6 Sol",
  "gemini-4-neon": "Gemini 4 Neon",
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

export function lookupPlanAllowance(provider: string): PlanAllowance | null {
  return PLAN_CREDIT_ALLOWANCES[provider.trim().toLowerCase()] ?? null;
}

export function providerBillingFor(provider: string): ModelBilling {
  const key = provider.trim().toLowerCase();
  if (PLAN_PROVIDERS.has(key)) return "plan";
  if (Object.hasOwn(PLAN_CREDIT_ALLOWANCES, key)) return "plan-credits";
  return "paid";
}

export function lookupApicityRate(
  provider: string,
  model: string,
  billing: ModelBilling = providerBillingFor(provider),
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
  const billing = providerBillingFor(provider);
  return {
    providerLabel: usageProviderLabel(provider),
    modelLabel: usageModelDisplayName(provider, model),
    billing,
    rate: lookupApicityRate(provider, model, billing),
    allowance: lookupPlanAllowance(provider),
  };
}
