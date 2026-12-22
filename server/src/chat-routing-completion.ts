import { requireApiKey } from "./api-key.js";
import { chatRouteAvailable, type ChatModelOption, type ChatRouteApi } from "./chat-models.js";
import { buildLanguageResponses, refusal, routedJsonText } from "./language-responses.js";
import { providerEndpoints } from "./media/endpoints.js";
import { firstResponseText, intelligenceRequest } from "./openai-intelligence.js";
import { createAnthropic, createKie, createKimiCoding } from "./usage-providers.js";

export { routedJsonText } from "./language-responses.js";

export interface ChatRoutingCall {
  instructions: string;
  input: string;
  signal?: AbortSignal;
}

interface RouteLimits {
  maxOutputTokens: number;
  timeoutMs: number;
}

interface MessagesBlock {
  type: string;
  text?: unknown;
}

interface MessagesResult {
  content: readonly MessagesBlock[];
  stop_reason: string | null;
  model: string;
}

const ROUTE_LIMITS: Record<ChatRouteApi, RouteLimits> = {
  "xai-responses": { maxOutputTokens: 4096, timeoutMs: 120_000 },
  "openai-responses": { maxOutputTokens: 2048, timeoutMs: 45_000 },
  "kie-codex-responses": { maxOutputTokens: 2048, timeoutMs: 120_000 },
  "anthropic-messages": { maxOutputTokens: 16_000, timeoutMs: 120_000 },
  "kie-anthropic-messages": { maxOutputTokens: 16_000, timeoutMs: 180_000 },
  "kimi-coding-messages": { maxOutputTokens: 16_000, timeoutMs: 120_000 },
  "google-generate-content": { maxOutputTokens: 32_768, timeoutMs: 300_000 },
};

export function chatRouteTimeoutMs(route: ChatModelOption): number {
  return ROUTE_LIMITS[route.api].timeoutMs;
}

function messagesText(route: ChatModelOption, response: MessagesResult): string {
  const text = response.content
    .flatMap((block) => block.type === "text" && typeof block.text === "string" ? [block.text] : [])
    .join("")
    .trim();
  if (response.stop_reason === "refusal") throw refusal(route, text);
  if (response.stop_reason === "max_tokens") {
    throw new Error(`${route.label} (${route.providerLabel}) output was incomplete: max_tokens`);
  }
  if (!text) throw new Error(`${route.label} (${route.providerLabel}) returned no text content`);
  return text;
}

async function responsesRoute(route: ChatModelOption, call: ChatRoutingCall, limits: RouteLimits): Promise<string> {
  const responses = buildLanguageResponses(route, requireApiKey(route.credential), limits.timeoutMs);
  const response = await responses(intelligenceRequest({
    instructions: call.instructions,
    input: call.input,
    text: { format: { type: "json_object" } },
    max_output_tokens: limits.maxOutputTokens,
  }, { model: route.model, reasoningEffort: route.reasoning === "high" ? "high" : "medium" }), call.signal);
  return firstResponseText(response);
}

async function anthropicRoute(route: ChatModelOption, call: ChatRoutingCall, limits: RouteLimits): Promise<string> {
  const baseURL = providerEndpoints().anthropicBaseURL;
  const anthropic = createAnthropic({ apiKey: requireApiKey(route.credential), timeout: limits.timeoutMs, ...(baseURL ? { baseURL } : {}) });
  const response = await anthropic.v1.messages({
    model: route.model,
    max_tokens: limits.maxOutputTokens,
    system: call.instructions,
    messages: [{ role: "user", content: call.input }],
    thinking: { type: "adaptive" },
  }, call.signal);
  return messagesText(route, response);
}

async function kieAnthropicRoute(route: ChatModelOption, call: ChatRoutingCall, limits: RouteLimits): Promise<string> {
  const baseURL = providerEndpoints().kieBaseURL;
  const kie = createKie({ apiKey: requireApiKey(route.credential), timeout: limits.timeoutMs, ...(baseURL ? { baseURL } : {}) });
  const response = await kie.post.anthropic.v1.messages({
    model: route.model,
    max_tokens: limits.maxOutputTokens,
    system: call.instructions,
    messages: [{ role: "user", content: call.input }],
    thinking: { type: "adaptive" },
  }, call.signal);
  return messagesText(route, response);
}

async function kimiCodingRoute(route: ChatModelOption, call: ChatRoutingCall, limits: RouteLimits): Promise<string> {
  const baseURL = providerEndpoints().kimiCodingBaseURL;
  const kimi = createKimiCoding({ apiKey: requireApiKey(route.credential), timeout: limits.timeoutMs, ...(baseURL ? { baseURL } : {}) });
  const response = await kimi.post.coding.v1.messages({
    model: route.model,
    max_tokens: limits.maxOutputTokens,
    system: call.instructions,
    messages: [{ role: "user", content: call.input }],
  }, call.signal);
  return messagesText(route, response);
}

const ROUTE_CALLS: Record<ChatRouteApi, (route: ChatModelOption, call: ChatRoutingCall, limits: RouteLimits) => Promise<string>> = {
  "openai-responses": responsesRoute,
  "xai-responses": responsesRoute,
  "kie-codex-responses": responsesRoute,
  "anthropic-messages": anthropicRoute,
  "kie-anthropic-messages": kieAnthropicRoute,
  "kimi-coding-messages": kimiCodingRoute,
  "google-generate-content": responsesRoute,
};

export async function completeChatRouting(route: ChatModelOption, call: ChatRoutingCall): Promise<string> {
  if (!chatRouteAvailable(route)) throw new Error(`${route.credential} environment variable is not set`);
  const limits = ROUTE_LIMITS[route.api];
  const text = await ROUTE_CALLS[route.api](route, call, limits);
  return routedJsonText(text);
}
