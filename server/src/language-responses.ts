import type { GoogleGenerateContentResponse, GooglePart } from "@apicity/google";
import type { KieResponsesResponse } from "@apicity/kie";
import type { OpenAiResponseRequest, OpenAiResponseResponse } from "@apicity/openai";
import { analysisApiKey, analysisRoute, type LanguageModelOption } from "./chat-models.js";
import { providerEndpoints } from "./media/endpoints.js";
import { buildIntelligenceResponses, type ResponsesFn } from "./openai-intelligence.js";
import { ProviderRefusalError } from "./provider-refusal.js";
import { createGemini, createGoogle, createKie, createXai } from "./usage-providers.js";

const GOOGLE_BLOCK_REASONS = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "IMAGE_SAFETY"]);

export function refusal(route: LanguageModelOption, reason: string): ProviderRefusalError {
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

function kieResponsesText(route: LanguageModelOption, response: KieResponsesResponse): string {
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

function googleText(route: LanguageModelOption, response: GoogleGenerateContentResponse): string {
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

type Part = { type: "input_text"; text: string } | { type: "input_image"; image_url: string };
type Message = { role: "user" | "assistant"; content: Part[] };

function modelInput(request: OpenAiResponseRequest) {
  if (request.tools?.length) throw new Error("This analysis model does not support tools.");
  const instructions = request.instructions ? [request.instructions] : [];
  const messages: Message[] = [];
  const input = typeof request.input === "string" ? [{ role: "user" as const, content: request.input }] : request.input;
  for (const item of input) {
    if (!("role" in item)) throw new Error("Unsupported analysis input.");
    const content: Part[] = typeof item.content === "string" ? [{ type: "input_text", text: item.content }]
      : item.content.map((part) => {
        if (part.type === "input_text") return { type: "input_text", text: part.text };
        if (part.type === "input_image" && part.image_url) return { type: "input_image", image_url: part.image_url };
        throw new Error("Analysis needs text or an inline image.");
      });
    if (item.role === "developer" || item.role === "system") {
      for (const part of content) {
        if (part.type !== "input_text") throw new Error("Analysis instructions must be text.");
        instructions.push(part.text);
      }
    } else {
      messages.push({ role: item.role, content });
    }
  }
  return { instructions: instructions.join("\n\n"), messages };
}

function googlePart(part: Part): GooglePart {
  if (part.type === "input_text") return { text: part.text };
  const match = /^data:(image\/[\w+.-]+);base64,/iu.exec(part.image_url);
  if (!match) throw new Error("Google analysis needs an inline image.");
  return { inlineData: { mimeType: match[1], data: part.image_url.slice(match[0].length) } };
}

function completed(route: LanguageModelOption, id: string | undefined, text: string, json: boolean): OpenAiResponseResponse {
  const content = json ? routedJsonText(text) : text;
  return {
    id: id ?? "",
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status: "completed",
    model: route.model,
    output: [{ type: "message", id: id ?? "", role: "assistant", status: "completed", content: [{ type: "output_text", text: content }] }],
  };
}

export function buildLanguageResponses(
  route: LanguageModelOption,
  apiKey: string | undefined,
  timeout = 180_000,
): ResponsesFn {
  if (!apiKey) throw new Error(`${route.credential} is not set`);
  const endpoints = providerEndpoints();
  if (route.api === "openai-responses") {
    return buildIntelligenceResponses(apiKey, { timeout, model: route.model });
  }
  if (route.api === "google-generate-content") {
    const google = route.provider === "gemini"
      ? createGemini({ apiKey, timeout, baseURL: endpoints.geminiBaseURL })
      : createGoogle({ apiKey, timeout, baseURL: endpoints.googleBaseURL });
    return async (request, signal) => {
      const { instructions, messages } = modelInput(request);
      const format = request.text?.format;
      const json = format?.type === "json_schema" || format?.type === "json_object";
      const response = await google.v1.publishers.google.models.generateContent(route.model, {
        ...(instructions ? { systemInstruction: { parts: [{ text: instructions }] } } : {}),
        contents: messages.map(({ role, content }) => ({ role: role === "assistant" ? "model" : "user", parts: content.map(googlePart) })),
        generationConfig: {
          ...(json ? { responseMimeType: "application/json" } : {}),
          ...(format?.type === "json_schema" ? { responseJsonSchema: format.schema } : {}),
          maxOutputTokens: Math.max(request.max_output_tokens ?? 8192, 8192),
          thinkingConfig: { thinkingLevel: route.reasoning === "xhigh" ? "XHIGH" : "HIGH" },
        },
      }, signal);
      return completed(route, response.responseId, googleText(route, response), json);
    };
  }
  if (route.api === "kie-codex-responses") {
    const kie = createKie({ apiKey, timeout, baseURL: endpoints.kieBaseURL });
    return async (request, signal) => {
      const { instructions, messages } = modelInput(request);
      const format = request.text?.format;
      const schema = format?.type === "json_schema" ? `Return only JSON matching this schema.\n${JSON.stringify(format.schema)}` : "";
      const system = [instructions, schema].filter(Boolean).join("\n\n");
      const response = await kie.post.codex.v1.responses({
        model: route.model,
        stream: false,
        input: system ? [{ role: "developer", content: [{ type: "input_text", text: system }] }, ...messages] : messages,
        reasoning: { effort: request.reasoning?.effort === "high" ? "high" : "medium" },
      }, signal);
      return completed(route, response.id, kieResponsesText(route, response), format?.type !== "text");
    };
  }
  if (route.api === "xai-responses") {
    const xai = createXai({ apiKey, timeout, baseURL: endpoints.xaiBaseURL });
    return async (request, signal) => {
      const { instructions, messages } = modelInput(request);
      const format = request.text?.format;
      const response = await xai.post.v1.responses({
        model: route.model,
        ...(instructions ? { instructions } : {}),
        input: messages,
        ...(format ? { text: { format } } : {}),
        max_output_tokens: request.max_output_tokens,
        reasoning: { effort: request.reasoning?.effort === "high" ? "high" : "medium" },
        store: false,
      }, signal);
      if (response.error) throw new Error(`xAI error: ${response.error.message}`);
      if (response.status !== "completed") throw new Error(`xAI output was incomplete: ${response.incomplete_details?.reason ?? response.status}`);
      const text = response.output.flatMap((item) => item.type === "message" ? item.content : [])
        .flatMap((part) => part.type === "output_text" ? [part.text] : []).join("").trim();
      if (!text) throw new Error("xAI returned no text content");
      return completed(route, response.id, text, format?.type !== "text");
    };
  }
  throw new Error(`Unsupported analysis model ${route.id}`);
}

export function buildAnalysisResponses(apiKey: string | undefined = analysisApiKey() ?? undefined, options: { timeout?: number } = {}): ResponsesFn {
  return buildLanguageResponses(analysisRoute(), apiKey, options.timeout);
}
