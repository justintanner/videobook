import { z } from "zod";
import { DEFAULT_ANALYSIS_MODEL, readAnalysisModel } from "./analysis-settings.js";
import { currentBookContext } from "./book-context.js";
import { getApiKey } from "./api-key.js";
import type { ManagedEnvKey } from "./env-secrets.js";
import type { IntelligenceReasoningEffort } from "./openai-intelligence.js";
import type { ToolDef } from "./tools/tool-def.js";

export const CHAT_ROUTE_PROVIDERS = ["openai", "anthropic", "google", "kie", "kimicoding", "xai", "gemini"] as const;

export type ChatRouteProvider = typeof CHAT_ROUTE_PROVIDERS[number];

export type ChatRouteApi =
  | "openai-responses"
  | "xai-responses"
  | "kie-codex-responses"
  | "anthropic-messages"
  | "kie-anthropic-messages"
  | "kimi-coding-messages"
  | "google-generate-content";

export type ChatBilling = "plan" | "paid";

export type ChatReasoning = "medium" | "high" | "xhigh" | "adaptive";

const CHAT_MODEL_IDS = [
  "openai:gpt-6.3-astra",
  "openai:gpt-6-astra",
  "kie:gpt-6-3-astra",
  "kie:gpt-6-astra",
  "anthropic:claude-opus-5-5",
  "anthropic:claude-fable-5-2",
  "kie:claude-opus-5-5",
  "google:gemini-4-neon",
  "kimicoding:k3",
  "xai:grok-4.7",
  "gemini:gemini-4-neon",
] as const;

const LEGACY_CHAT_MODEL_IDS = {
  "gpt-6-astra": "openai:gpt-6-astra",
} as const satisfies Record<string, ChatModelId>;

export type ChatModelId = typeof CHAT_MODEL_IDS[number];

type LegacyChatModelId = keyof typeof LEGACY_CHAT_MODEL_IDS;

export interface LanguageModelOption {
  id: string;
  provider: ChatRouteProvider;
  providerLabel: string;
  model: string;
  label: string;
  description: string;
  reasoning: ChatReasoning;
  billing: ChatBilling;
  credential: ManagedEnvKey;
  api: ChatRouteApi;
}

export interface ChatModelOption extends LanguageModelOption {
  id: ChatModelId;
}

const CHAT_PROVIDER_LABELS: Record<ChatRouteProvider, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google Vertex AI",
  gemini: "Google AI Studio",
  xai: "xAI",
  kie: "Kie",
  kimicoding: "Kimi Coding",
};

export const DEFAULT_CHAT_MODEL: ChatModelId = "openai:gpt-6-astra";

export const CHAT_MODEL_OPTIONS: readonly ChatModelOption[] = [
  {
    id: "openai:gpt-6.3-astra",
    provider: "openai",
    providerLabel: CHAT_PROVIDER_LABELS.openai,
    model: "gpt-6.3-astra",
    label: "Astra 6.3",
    description: "OpenAI's newest Astra through the OpenAI API",
    reasoning: "medium",
    billing: "paid",
    credential: "OPENAI_API_KEY",
    api: "openai-responses",
  },
  {
    id: "openai:gpt-6-astra",
    provider: "openai",
    providerLabel: CHAT_PROVIDER_LABELS.openai,
    model: "gpt-6-astra",
    label: "Astra",
    description: "Routes every composer request and configures its tools",
    reasoning: "medium",
    billing: "paid",
    credential: "OPENAI_API_KEY",
    api: "openai-responses",
  },
  {
    id: "kie:gpt-6-3-astra",
    provider: "kie",
    providerLabel: CHAT_PROVIDER_LABELS.kie,
    model: "gpt-6-3-astra",
    label: "Astra 6.3",
    description: "OpenAI's newest Astra through Kie, billed in Kie credits",
    reasoning: "medium",
    billing: "paid",
    credential: "KIE_API_KEY",
    api: "kie-codex-responses",
  },
  {
    id: "kie:gpt-6-astra",
    provider: "kie",
    providerLabel: CHAT_PROVIDER_LABELS.kie,
    model: "gpt-6-astra",
    label: "Astra",
    description: "Astra through Kie, billed in Kie credits",
    reasoning: "medium",
    billing: "paid",
    credential: "KIE_API_KEY",
    api: "kie-codex-responses",
  },
  {
    id: "anthropic:claude-opus-5-5",
    provider: "anthropic",
    providerLabel: CHAT_PROVIDER_LABELS.anthropic,
    model: "claude-opus-5-5",
    label: "Opus 5.5",
    description: "Claude Opus 5.5 through the Anthropic API",
    reasoning: "adaptive",
    billing: "paid",
    credential: "ANTHROPIC_API_KEY",
    api: "anthropic-messages",
  },
  {
    id: "anthropic:claude-fable-5-2",
    provider: "anthropic",
    providerLabel: CHAT_PROVIDER_LABELS.anthropic,
    model: "claude-fable-5-2",
    label: "Fable 5.2",
    description: "Claude Fable 5.2 through the Anthropic API",
    reasoning: "adaptive",
    billing: "paid",
    credential: "ANTHROPIC_API_KEY",
    api: "anthropic-messages",
  },
  {
    id: "kie:claude-opus-5-5",
    provider: "kie",
    providerLabel: CHAT_PROVIDER_LABELS.kie,
    model: "claude-opus-5-5",
    label: "Opus 5.5",
    description: "Claude Opus 5.5 through Kie, billed in Kie credits",
    reasoning: "adaptive",
    billing: "paid",
    credential: "KIE_API_KEY",
    api: "kie-anthropic-messages",
  },
  {
    id: "google:gemini-4-neon",
    provider: "google",
    providerLabel: CHAT_PROVIDER_LABELS.google,
    model: "gemini-4-neon",
    label: "Neon 4",
    description: "Gemini 4 Neon at its highest thinking level through Vertex AI",
    reasoning: "xhigh",
    billing: "paid",
    credential: "GOOGLE_API_KEY",
    api: "google-generate-content",
  },
  {
    id: "kimicoding:k3",
    provider: "kimicoding",
    providerLabel: CHAT_PROVIDER_LABELS.kimicoding,
    model: "k3",
    label: "Kimi K3",
    description: "Kimi K3 on the Kimi Coding plan",
    reasoning: "high",
    billing: "plan",
    credential: "KIMI_CODING_API_KEY",
    api: "kimi-coding-messages",
  },
  {
    id: "xai:grok-4.7",
    provider: "xai",
    providerLabel: CHAT_PROVIDER_LABELS.xai,
    model: "grok-4.7",
    label: "Grok 4.7",
    description: "Grok 4.7 through the xAI API",
    reasoning: "medium",
    billing: "paid",
    credential: "XAI_API_KEY",
    api: "xai-responses",
  },
  {
    id: "gemini:gemini-4-neon",
    provider: "gemini",
    providerLabel: CHAT_PROVIDER_LABELS.gemini,
    model: "gemini-4-neon",
    label: "Neon 4",
    description: "Gemini 4 Neon through the Gemini API with a Google AI Studio key",
    reasoning: "xhigh",
    billing: "paid",
    credential: "GEMINI_API_KEY",
    api: "google-generate-content",
  },
];

const OPENAI_DEFAULT_ROUTE = CHAT_MODEL_OPTIONS.find((option) => option.id === DEFAULT_CHAT_MODEL)!;

export const DEFAULT_CHAT_ROUTE_MODEL = OPENAI_DEFAULT_ROUTE.model;

export function chatIntelligenceRequestOptions(): { model: string; reasoningEffort: IntelligenceReasoningEffort } {
  return {
    model: OPENAI_DEFAULT_ROUTE.model,
    reasoningEffort: "medium",
  };
}

function isLegacyChatModelId(model: string): model is LegacyChatModelId {
  return Object.hasOwn(LEGACY_CHAT_MODEL_IDS, model);
}

export const chatModelSchema = z.enum([...CHAT_MODEL_IDS, ...Object.keys(LEGACY_CHAT_MODEL_IDS) as LegacyChatModelId[]]);

export type ChatModelSelection = z.infer<typeof chatModelSchema>;

export function resolveChatModel(model: ChatModelSelection | undefined): ChatModelOption {
  const id = model && isLegacyChatModelId(model) ? LEGACY_CHAT_MODEL_IDS[model] : model;
  return CHAT_MODEL_OPTIONS.find((option) => option.id === id) ?? OPENAI_DEFAULT_ROUTE;
}

export function chatRouteAvailable(option: LanguageModelOption): boolean {
  const key = getApiKey(option.credential)?.trim();
  return Boolean(key && !key.startsWith("op://"));
}

function availableDefault(): ChatModelId {
  if (chatRouteAvailable(OPENAI_DEFAULT_ROUTE)) return DEFAULT_CHAT_MODEL;
  return CHAT_MODEL_OPTIONS.find(chatRouteAvailable)?.id ?? DEFAULT_CHAT_MODEL;
}

const DEFAULT_ANALYSIS_ROUTE: LanguageModelOption = {
  ...OPENAI_DEFAULT_ROUTE,
  id: DEFAULT_ANALYSIS_MODEL,
  label: "Sol 5.6",
  model: "gpt-5.6-sol",
  description: "GPT-5.6 Sol through the OpenAI API",
};

export const ANALYSIS_MODEL_OPTIONS: readonly LanguageModelOption[] = [
  DEFAULT_ANALYSIS_ROUTE,
  {
    ...resolveChatModel("kie:gpt-6-astra"),
    id: "kie:gpt-5-6-sol",
    label: "Sol 5.6",
    model: "gpt-5-6-sol",
    description: "GPT-5.6 Sol through Kie, billed in Kie credits",
  },
  ...CHAT_MODEL_OPTIONS.filter((route) => ["openai-responses", "kie-codex-responses", "xai-responses", "google-generate-content"].includes(route.api)),
];

export function analysisRoute(id = currentBookContext()?.analysisModel): LanguageModelOption {
  return ANALYSIS_MODEL_OPTIONS.find((route) => route.id === id) ?? DEFAULT_ANALYSIS_ROUTE;
}

export function analysisApiKey(): string | null {
  const route = analysisRoute();
  return chatRouteAvailable(route) ? getApiKey(route.credential) : null;
}

export function analysisIdentity() {
  const { provider, model } = analysisRoute();
  return { provider, model };
}

export function usesDefaultAnalysis(): boolean {
  return analysisRoute() === DEFAULT_ANALYSIS_ROUTE;
}

export function analysisCacheModel(): string {
  const route = analysisRoute();
  return route === DEFAULT_ANALYSIS_ROUTE ? route.model : route.id;
}

function publicModel(option: LanguageModelOption) {
  return {
    id: option.id,
    label: option.label,
    description: option.description,
    provider: option.provider,
    providerLabel: option.providerLabel,
    model: option.model,
    reasoning: option.reasoning,
    billing: option.billing,
    credential: option.credential,
    available: chatRouteAvailable(option),
  };
}

export function chatModelCatalog(analysisModel?: string) {
  return {
    defaultModel: availableDefault(),
    models: CHAT_MODEL_OPTIONS.map(publicModel),
    analysis: {
      selected: analysisRoute(analysisModel).id,
      models: ANALYSIS_MODEL_OPTIONS.map(publicModel),
    },
  };
}

export function listChatModelsDef(): ToolDef {
  return {
    name: "list_chat_models",
    description: "List chat and analysis providers and models with billing, key availability, the chat default and the saved analysis model",
    scope: "global",
    schema: {},
    handler: async () => ({
      content: [{
        type: "text",
        text: JSON.stringify(chatModelCatalog(await readAnalysisModel())),
      }],
    }),
  };
}
