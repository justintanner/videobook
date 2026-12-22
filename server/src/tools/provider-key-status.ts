import { createElevenLabs, createKie, createOpenAi, createXai } from "../usage-providers.js";
import { type ElevenLabsUserSubscriptionResponse } from "@apicity/elevenlabs";
import { lookupPlanAllowance, providerBillingFor, type ModelBilling, type PlanAllowance } from "../apicity-rates.js";
import { isPlaceholderApiKey } from "../api-key.js";
import { providerEndpoints } from "../media/endpoints.js";
import { readPublishedBalances, type PublishedBalance } from "../published-balances.js";
import { readXaiCredits } from "../xai-credits.js";
import {
  getDefaultSecretStore,
  isSecretEnvKey,
  maskEnvValue,
  type ManagedEnvKey,
  type SecretSource,
  type SecretStore,
} from "../env-secrets.js";
import type { ToolDef } from "./tool-def.js";

type KeyStatus = "configured" | "missing" | "placeholder";
type LookupStatus = "ok" | "missing_key" | "placeholder_key" | "error" | "unavailable";
type ProviderGroup =
  | "kie"
  | "elevenlabs"
  | "openai"
  | "anthropic"
  | "xai"
  | "x"
  | "fal"
  | "dashscope"
  | "machgen"
  | "wavespeed"
  | "nunchux"
  | "google"
  | "flow2api"
  | "b2";
type ProviderBilling = ModelBilling;
type LiveLookup = "kie-credits" | "elevenlabs-credits" | "openai-tokens" | "xai-tokens";

interface CreditLookupResult {
  value: number;
  message: string | null;
}

interface CreditsInfo {
  status: LookupStatus;
  value: number | null;
  unit: "credits" | "USD";
  estimatedRemainingUsd?: number;
  fetchedAt: string | null;
  message: string | null;
}

interface TokenLookupInfo {
  status: LookupStatus;
  value: number | null;
  unit: "tokens";
  model: string | null;
  fetchedAt: string | null;
  message: string | null;
}

interface ProviderKeyInfo {
  envKey: ManagedEnvKey;
  provider: ProviderGroup;
  label: string;
  billing: ProviderBilling | null;
  allowance: PlanAllowance | null;
  keyStatus: KeyStatus;
  maskedKey: string | null;
  secret: boolean;
  source: SecretSource;
  editable: boolean;
  credits: CreditsInfo;
  tokenLookup: TokenLookupInfo;
}

interface ProviderKeyStatusResponse {
  providers: ProviderKeyInfo[];
  balances: PublishedBalance[];
}

interface KeyRegistryEntry {
  provider: ProviderGroup;
  billingProvider?: string;
  label: string;
  live?: LiveLookup;
}

const KEY_REGISTRY: Record<ManagedEnvKey, KeyRegistryEntry> = {
  KIE_API_KEY: { provider: "kie", label: "Kie", live: "kie-credits" },
  ELEVENLABS_API_KEY: { provider: "elevenlabs", label: "ElevenLabs", live: "elevenlabs-credits" },
  OPENAI_API_KEY: { provider: "openai", label: "OpenAI", live: "openai-tokens" },
  XAI_API_KEY: { provider: "xai", label: "xAI", live: "xai-tokens" },
  XAI_MANAGEMENT_API_KEY: { provider: "xai", label: "xAI management key" },
  ANTHROPIC_API_KEY: { provider: "anthropic", label: "Anthropic" },
  X_CLIENT_ID: { provider: "x", label: "X OAuth" },
  X_CLIENT_SECRET: { provider: "x", label: "X OAuth" },
  FAL_API_KEY: { provider: "fal", label: "FAL" },
  FAL_ADMIN_API_KEY: { provider: "fal", label: "FAL admin" },
  DASHSCOPE_API_KEY: { provider: "dashscope", label: "DashScope" },
  MACHGEN_API_KEY: { provider: "machgen", label: "MachGen" },
  WAVESPEED_API_KEY: { provider: "wavespeed", label: "WaveSpeed" },
  NUNCHUX_API_KEY: { provider: "nunchux", label: "Nunchux" },
  GEMINI_API_KEY: { provider: "google", billingProvider: "gemini", label: "Google AI Studio" },
  GOOGLE_API_KEY: { provider: "google", label: "Google Vertex AI" },
  GOOGLE_SERVICE_ACCOUNT_JSON: { provider: "google", label: "Google Vertex" },
  GOOGLE_CLOUD_PROJECT: { provider: "google", label: "Google Vertex" },
  FLOW2API_API_KEY: { provider: "flow2api", label: "Flow2API" },
  FLOW2API_BASE_URL: { provider: "flow2api", label: "Flow2API" },
  B2_ACCESS_KEY_ID: { provider: "b2", label: "Backblaze B2" },
  B2_SECRET_ACCESS_KEY: { provider: "b2", label: "Backblaze B2" },
  B2_REGION: { provider: "b2", label: "Backblaze B2" },
  B2_BUCKET: { provider: "b2", label: "Backblaze B2" },
  B2_ENDPOINT: { provider: "b2", label: "Backblaze B2" },
  B2_ARCHIVE_PREFIX: { provider: "b2", label: "Backblaze B2" },
};

const ROW_ORDER: readonly ManagedEnvKey[] = [
  "KIE_API_KEY",
  "ELEVENLABS_API_KEY",
  "OPENAI_API_KEY",
  "XAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "XAI_MANAGEMENT_API_KEY",
  "X_CLIENT_ID",
  "X_CLIENT_SECRET",
  "FAL_API_KEY",
  "FAL_ADMIN_API_KEY",
  "DASHSCOPE_API_KEY",
  "MACHGEN_API_KEY",
  "WAVESPEED_API_KEY",
  "NUNCHUX_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_SERVICE_ACCOUNT_JSON",
  "GOOGLE_CLOUD_PROJECT",
  "FLOW2API_API_KEY",
  "FLOW2API_BASE_URL",
  "B2_ACCESS_KEY_ID",
  "B2_SECRET_ACCESS_KEY",
  "B2_REGION",
  "B2_BUCKET",
  "B2_ENDPOINT",
  "B2_ARCHIVE_PREFIX",
];

type CreditReader = (apiKey: string) => Promise<number | CreditLookupResult>;
type TokenReader = (apiKey: string) => Promise<TokenLookupResult>;

interface TokenLookupResult {
  value: number;
  model: string;
}

interface ProviderKeyStatusDeps {
  store?: SecretStore;
  readKieCredits?: CreditReader;
  readOpenAiTokens?: TokenReader;
  readXaiTokens?: TokenReader;
  readElevenLabsCredits?: CreditReader;
  readBalances?: () => Promise<PublishedBalance[]>;
}

const TOKEN_LOOKUP_TEXT = "Videobook token lookup";
const OPENAI_TOKEN_LOOKUP_MODEL = "gpt-5.4";
const XAI_TOKEN_LOOKUP_MODEL = "grok-4.20-reasoning";

function sanitizeMessage(error: unknown, apiKey: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return apiKey ? message.replaceAll(apiKey, "[redacted]") : message;
}

async function readKieCredits(apiKey: string): Promise<number> {
  const provider = createKie({ apiKey, timeout: 30_000 });
  const response = await provider.get.api.v1.chat.credit();
  if (response.code !== 200) {
    throw new Error(`Kie credit endpoint returned ${response.code}: ${response.msg}`);
  }
  if (typeof response.data !== "number") {
    throw new Error("Kie credit endpoint did not return a numeric balance");
  }
  return response.data;
}

function formatInteger(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function formatElevenLabsSubscriptionMessage(subscription: ElevenLabsUserSubscriptionResponse): string {
  const remaining = formatInteger(subscription.remaining_character_count);
  const limit = formatInteger(subscription.character_limit);
  const used = formatInteger(subscription.character_count);
  return `${subscription.tier} plan: ${remaining} of ${limit} characters remaining (${used} used)`;
}

async function readElevenLabsCredits(apiKey: string): Promise<CreditLookupResult> {
  const provider = createElevenLabs({ apiKey, timeout: 30_000 });
  const subscription = await provider.v1.user.subscription();

  if (!Number.isFinite(subscription.remaining_character_count)) {
    throw new Error("ElevenLabs subscription endpoint did not return a numeric remaining character count");
  }

  return {
    value: subscription.remaining_character_count,
    message: formatElevenLabsSubscriptionMessage(subscription),
  };
}

async function readOpenAiTokens(apiKey: string): Promise<TokenLookupResult> {
  const provider = createOpenAi({ apiKey, timeout: 30_000 });
  const response = await provider.post.v1.responses.inputTokens({
    model: OPENAI_TOKEN_LOOKUP_MODEL,
    input: TOKEN_LOOKUP_TEXT,
  });
  return {
    value: response.input_tokens,
    model: OPENAI_TOKEN_LOOKUP_MODEL,
  };
}

async function readXaiTokens(apiKey: string): Promise<TokenLookupResult> {
  const provider = createXai({ apiKey, baseURL: providerEndpoints().xaiBaseURL, timeout: 30_000 });
  const response = await provider.post.v1.tokenizeText({
    model: XAI_TOKEN_LOOKUP_MODEL,
    text: TOKEN_LOOKUP_TEXT,
  });
  return {
    value: response.token_ids.length,
    model: XAI_TOKEN_LOOKUP_MODEL,
  };
}

function creditsInfo(status: LookupStatus, message: string | null): CreditsInfo {
  return { status, value: null, unit: "credits", fetchedAt: null, message };
}

function tokenLookupInfo(status: LookupStatus, message: string | null): TokenLookupInfo {
  return { status, value: null, unit: "tokens", model: null, fetchedAt: null, message };
}

function unavailableCredits(message: string): CreditsInfo {
  return creditsInfo("unavailable", message);
}

function unavailableTokenLookup(message: string): TokenLookupInfo {
  return tokenLookupInfo("unavailable", message);
}

const NO_CREDITS_MESSAGE = "Credit balance is not available for this provider";
const NO_TOKEN_LOOKUP_MESSAGE = "Token lookup is not available for this provider";

const NON_AI_PROVIDERS: ReadonlySet<ProviderGroup> = new Set(["x", "b2"]);

function billingForEntry(entry: KeyRegistryEntry): ProviderBilling | null {
  if (NON_AI_PROVIDERS.has(entry.provider)) return null;
  return providerBillingFor(entry.billingProvider ?? entry.provider);
}

function allowanceForEntry(entry: KeyRegistryEntry): PlanAllowance | null {
  if (NON_AI_PROVIDERS.has(entry.provider)) return null;
  return lookupPlanAllowance(entry.billingProvider ?? entry.provider);
}

interface KeyBase {
  envKey: ManagedEnvKey;
  provider: ProviderGroup;
  label: string;
  billing: ProviderBilling | null;
  allowance: PlanAllowance | null;
  keyStatus: KeyStatus;
  maskedKey: string | null;
  secret: boolean;
  source: SecretSource;
  editable: boolean;
}

function buildKeyBase(envKey: ManagedEnvKey, store: SecretStore): { base: KeyBase; value: string | null } {
  const entry = KEY_REGISTRY[envKey];
  const source = store.getSource(envKey);
  const secret = isSecretEnvKey(envKey);
  const raw = store.getValue(envKey);
  const value = !raw || raw.startsWith("op://") ? null : raw;

  let keyStatus: KeyStatus = "configured";
  if (value === null) keyStatus = "missing";
  else if (isPlaceholderApiKey(value)) keyStatus = "placeholder";

  const maskedKey =
    keyStatus !== "configured" || value === null
      ? null
      : secret
        ? maskEnvValue(value)
        : value;

  return {
    base: {
      envKey,
      provider: entry.provider,
      label: entry.label,
      billing: envKey === "XAI_MANAGEMENT_API_KEY" ? null : billingForEntry(entry),
      allowance: allowanceForEntry(entry),
      keyStatus,
      maskedKey,
      secret,
      source,
      editable: source !== "1password",
    },
    value: keyStatus === "configured" ? value : null,
  };
}

function statusOnlyInfo(base: KeyBase): ProviderKeyInfo {
  if (base.keyStatus === "missing") {
    const message = `${base.envKey} environment variable is not set`;
    return { ...base, credits: creditsInfo("missing_key", message), tokenLookup: tokenLookupInfo("missing_key", message) };
  }
  if (base.keyStatus === "placeholder") {
    const message = `${base.envKey} is a placeholder; refusing to call the real API`;
    return { ...base, credits: creditsInfo("placeholder_key", message), tokenLookup: tokenLookupInfo("placeholder_key", message) };
  }
  return {
    ...base,
    credits: unavailableCredits(NO_CREDITS_MESSAGE),
    tokenLookup: unavailableTokenLookup(NO_TOKEN_LOOKUP_MESSAGE),
  };
}

function normalizeCreditLookupResult(result: number | CreditLookupResult): CreditLookupResult {
  if (typeof result === "number") {
    return { value: result, message: null };
  }
  return result;
}

async function creditLookupInfo(base: KeyBase, apiKey: string, readCredits: CreditReader): Promise<ProviderKeyInfo> {
  const tokenLookup = unavailableTokenLookup(NO_TOKEN_LOOKUP_MESSAGE);
  try {
    const result = normalizeCreditLookupResult(await readCredits(apiKey));
    return {
      ...base,
      credits: {
        status: "ok",
        value: result.value,
        unit: "credits",
        fetchedAt: new Date().toISOString(),
        message: result.message,
      },
      tokenLookup,
    };
  } catch (error) {
    return {
      ...base,
      credits: creditsInfo("error", sanitizeMessage(error, apiKey)),
      tokenLookup,
    };
  }
}

const PUBLISHED_IDS: Partial<Record<LiveLookup, string>> = {
  "kie-credits": "kie",
  "elevenlabs-credits": "elevenlabs",
  "xai-tokens": "xai",
};

/** The published reading for a key's provider, or null when this process has to read it. */
function publishedCredits(live: LiveLookup, balances: readonly PublishedBalance[]): CreditsInfo | null {
  const balance = balances.find((row) => row.id === PUBLISHED_IDS[live]);
  if (!balance || balance.remaining === null || balance.readAt === null) return null;
  const unit = balance.unit === "USD" ? "USD" : "credits";
  return {
    status: "ok",
    value: balance.remaining,
    unit,
    fetchedAt: balance.readAt,
    message: balance.state === "stale" ? "The latest check failed; this is the last good reading" : null,
  };
}

async function lookupTokens(apiKey: string, readTokens: TokenReader): Promise<TokenLookupInfo> {
  try {
    const result = await readTokens(apiKey);
    return {
      status: "ok",
      value: result.value,
      unit: "tokens",
      model: result.model,
      fetchedAt: new Date().toISOString(),
      message: null,
    };
  } catch (error) {
    return tokenLookupInfo("error", sanitizeMessage(error, apiKey));
  }
}

async function xaiCredits(apiKey: string, store: SecretStore): Promise<CreditsInfo> {
  const { value: managementKey } = buildKeyBase("XAI_MANAGEMENT_API_KEY", store);
  if (!managementKey) return unavailableCredits("An xAI management key is required for the prepaid balance");
  try {
    const balance = await readXaiCredits(apiKey, managementKey);
    return { status: "ok", ...balance, fetchedAt: new Date().toISOString(), message: null };
  } catch {
    return creditsInfo("error", "Could not read the xAI team balance. Check billing access and refresh.");
  }
}

export async function getProviderKeyStatus(deps: ProviderKeyStatusDeps = {}): Promise<ProviderKeyStatusResponse> {
  const store = deps.store ?? getDefaultSecretStore();
  const creditReaders: Record<"kie-credits" | "elevenlabs-credits", CreditReader> = {
    "kie-credits": deps.readKieCredits ?? readKieCredits,
    "elevenlabs-credits": deps.readElevenLabsCredits ?? readElevenLabsCredits,
  };
  const tokenReaders: Record<"openai-tokens" | "xai-tokens", TokenReader> = {
    "openai-tokens": deps.readOpenAiTokens ?? readOpenAiTokens,
    "xai-tokens": deps.readXaiTokens ?? readXaiTokens,
  };

  const balances = await (deps.readBalances ?? readPublishedBalances)();
  const providers = await Promise.all(
    ROW_ORDER.map(async (envKey) => {
      const { base, value } = buildKeyBase(envKey, store);
      const live = KEY_REGISTRY[envKey].live;
      if (!live || value === null) return statusOnlyInfo(base);
      const published = publishedCredits(live, balances);
      if (live === "kie-credits" || live === "elevenlabs-credits") {
        if (published) return { ...base, credits: published, tokenLookup: unavailableTokenLookup(NO_TOKEN_LOOKUP_MESSAGE) };
        return creditLookupInfo(base, value, creditReaders[live]);
      }
      const [credits, tokenLookup] = await Promise.all([
        live === "xai-tokens" ? published ?? xaiCredits(value, store) : unavailableCredits(NO_CREDITS_MESSAGE),
        lookupTokens(value, tokenReaders[live]),
      ]);
      return { ...base, credits, tokenLookup };
    }),
  );

  return { providers, balances };
}

export function providerKeyStatusDef(deps: ProviderKeyStatusDeps = {}): ToolDef {
  return {
    name: "provider_key_status",
    description:
      "List all managed environment keys with their source (1password = injected via op run, read-only; env = from .env, editable), masked values, and live credit/token lookups for supported providers. Never exposes secret values.",
    schema: {},
    handler: async () => ({
      content: [{ type: "text" as const, text: JSON.stringify(await getProviderKeyStatus(deps)) }],
    }),
  };
}
