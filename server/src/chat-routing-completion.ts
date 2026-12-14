import type { GoogleGenerateContentRequest, GoogleGenerateContentResponse, GoogleThinkingConfig, GoogleThinkingLevel } from "@apicity/google";
import type { KieResponsesResponse } from "@apicity/kie";
import { requireApiKey } from "./api-key.js";
import type { ChatModelOption, ChatReasoning, ChatRouteApi } from "./chat-models.js";
import { providerEndpoints } from "./media/endpoints.js";
import { buildIntelligenceResponses, firstResponseText, intelligenceRequest, type IntelligenceReasoningEffort } from "./openai-intelligence.js";
import { ProviderRefusalError } from "./provider-refusal.js";
import { createAnthropic, createGoogle, createKie, createKimiCoding } from "./usage-providers.js";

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
  "openai-responses": { maxOutputTokens: 2048, timeoutMs: 45_000 },
  "kie-codex-responses": { maxOutputTokens: 2048, timeoutMs: 120_000 },
  "anthropic-messages": { maxOutputTokens: 16_000, timeoutMs: 120_000 },
  "kie-anthropic-messages": { maxOutputTokens: 16_000, timeoutMs: 180_000 },
  "kimi-coding-messages": { maxOutputTokens: 16_000, timeoutMs: 120_000 },
  "google-generate-content": { maxOutputTokens: 32_768, timeoutMs: 300_000 },
};

const GOOGLE_BLOCK_REASONS = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "IMAGE_SAFETY"]);

export function chatRouteTimeoutMs(route: ChatModelOption): number {
  return ROUTE_LIMITS[route.api].timeoutMs;
}

function refusal(route: ChatModelOption, reason: string): ProviderRefusalError {
  const detail = reason.trim() || "the model declined to provide a response";
  return new ProviderRefusalError({
    message: `${route.label} (${route.providerLabel}) refused this request: ${detail}${/[.!?]$/u.test(detail) ? "" : "."} Sending the same request again will most likely be refused again. Change the prompt or the input, or use another model.`,
    failCode: "content_policy_violation",
    categories: [],
  });
}

export function routedJsonText(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/u.exec(trimmed);
  return fenced ? fenced[1]!.trim() : trimmed;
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

function kieResponsesText(route: ChatModelOption, response: KieResponsesResponse): string {
  if (response.status && response.status !== "completed") {
    throw new Error(`${route.label} (${route.providerLabel}) request did not complete (status=${response.status})`);
  }
  const text = (response.output ?? [])
    .flatMap((item) => item.type === "message" && Array.isArray(item.content) ? item.content : [])
    .flatMap((part) => part.type === "output_text" && typeof part.text === "string" ? [part.text] : [])
    .join("")
    .trim();
  if (!text) throw new Error(`${route.label} (${route.providerLabel}) returned no text content`);
  return text;
}

function googleText(route: ChatModelOption, response: GoogleGenerateContentResponse): string {
  const blocked = response.promptFeedback?.blockReason;
  if (typeof blocked === "string" && blocked) throw refusal(route, `blocked (${blocked})`);
  const candidate = response.candidates?.[0];
  const finish = candidate?.finishReason;
  if (typeof finish === "string" && GOOGLE_BLOCK_REASONS.has(finish)) throw refusal(route, `blocked (${finish})`);
  if (finish === "MAX_TOKENS") throw new Error(`${route.label} (${route.providerLabel}) output was incomplete: MAX_TOKENS`);
  const text = (candidate?.content?.parts ?? [])
    .flatMap((part) => typeof part.text === "string" && part.thought !== true ? [part.text] : [])
    .join("")
    .trim();
  if (!text) throw new Error(`${route.label} (${route.providerLabel}) returned no text content`);
  return text;
}

const GOOGLE_THINKING_LEVELS: Record<ChatReasoning, GoogleThinkingLevel> = {
  medium: "MEDIUM",
  high: "HIGH",
  xhigh: "XHIGH",
  adaptive: "HIGH",
};

function googleThinking(route: ChatModelOption): GoogleThinkingConfig {
  return { thinkingLevel: GOOGLE_THINKING_LEVELS[route.reasoning] };
}

function openAiEffort(reasoning: ChatReasoning): IntelligenceReasoningEffort {
  return reasoning === "high" ? "high" : "medium";
}

async function openAiRoute(route: ChatModelOption, call: ChatRoutingCall, limits: RouteLimits): Promise<string> {
  const options = { model: route.model, reasoningEffort: openAiEffort(route.reasoning) };
  const responses = buildIntelligenceResponses(requireApiKey(route.credential), { timeout: limits.timeoutMs, ...options });
  const response = await responses(intelligenceRequest({
    instructions: call.instructions,
    input: call.input,
    text: { format: { type: "json_object" } },
    max_output_tokens: limits.maxOutputTokens,
  }, options), call.signal);
  return firstResponseText(response);
}

async function kieCodexRoute(route: ChatModelOption, call: ChatRoutingCall, limits: RouteLimits): Promise<string> {
  const baseURL = providerEndpoints().kieBaseURL;
  const kie = createKie({ apiKey: requireApiKey(route.credential), timeout: limits.timeoutMs, ...(baseURL ? { baseURL } : {}) });
  const response = await kie.post.codex.v1.responses({
    model: route.model,
    input: [
      { role: "developer", content: [{ type: "input_text", text: call.instructions }] },
      { role: "user", content: [{ type: "input_text", text: call.input }] },
    ],
    reasoning: { effort: route.reasoning === "adaptive" ? "medium" : route.reasoning },
  }, call.signal);
  return kieResponsesText(route, response);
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

async function googleRoute(route: ChatModelOption, call: ChatRoutingCall, limits: RouteLimits): Promise<string> {
  const baseURL = providerEndpoints().googleBaseURL;
  const google = createGoogle({ apiKey: requireApiKey(route.credential), timeout: limits.timeoutMs, ...(baseURL ? { baseURL } : {}) });
  const request: GoogleGenerateContentRequest = {
    systemInstruction: { parts: [{ text: call.instructions }] },
    contents: [{ role: "user", parts: [{ text: call.input }] }],
    generationConfig: {
      responseMimeType: "application/json",
      maxOutputTokens: limits.maxOutputTokens,
      thinkingConfig: googleThinking(route),
    },
  };
  const response = await google.v1.publishers.google.models.generateContent(route.model, request, call.signal);
  return googleText(route, response);
}

const ROUTE_CALLS: Record<ChatRouteApi, (route: ChatModelOption, call: ChatRoutingCall, limits: RouteLimits) => Promise<string>> = {
  "openai-responses": openAiRoute,
  "kie-codex-responses": kieCodexRoute,
  "anthropic-messages": anthropicRoute,
  "kie-anthropic-messages": kieAnthropicRoute,
  "kimi-coding-messages": kimiCodingRoute,
  "google-generate-content": googleRoute,
};

export async function completeChatRouting(route: ChatModelOption, call: ChatRoutingCall): Promise<string> {
  const limits = ROUTE_LIMITS[route.api];
  const text = await ROUTE_CALLS[route.api](route, call, limits);
  return routedJsonText(text);
}
