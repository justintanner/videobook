import { describe, expect, it } from "vitest";
import type { OpenAiResponseRequest } from "@apicity/openai";
import {
  CHAT_MODEL_OPTIONS,
  DEFAULT_CHAT_MODEL,
  chatModelSchema,
  listChatModelsDef,
  resolveChatModel,
} from "./chat-models.js";
import {
  INTELLIGENCE_MODEL,
  buildIntelligenceResponses,
  intelligenceRequest,
} from "./openai-intelligence.js";

describe("chat models", () => {
  it("defaults Astra to GPT-6 Astra on OpenAI and offers every requested model on each provider that serves it", () => {
    expect(DEFAULT_CHAT_MODEL).toBe("openai:gpt-6-astra");
    expect(CHAT_MODEL_OPTIONS.map(({ id, provider, model, reasoning, billing, credential }) => [id, provider, model, reasoning, billing, credential])).toEqual([
      ["openai:gpt-6.3-astra", "openai", "gpt-6.3-astra", "medium", "plan-credits", "OPENAI_API_KEY"],
      ["openai:gpt-6-astra", "openai", "gpt-6-astra", "medium", "plan-credits", "OPENAI_API_KEY"],
      ["kie:gpt-6-3-astra", "kie", "gpt-6-3-astra", "medium", "paid", "KIE_API_KEY"],
      ["kie:gpt-6-astra", "kie", "gpt-6-astra", "medium", "paid", "KIE_API_KEY"],
      ["anthropic:claude-opus-5-5", "anthropic", "claude-opus-5-5", "adaptive", "plan-credits", "ANTHROPIC_API_KEY"],
      ["anthropic:claude-fable-5-2", "anthropic", "claude-fable-5-2", "adaptive", "plan-credits", "ANTHROPIC_API_KEY"],
      ["kie:claude-opus-5-5", "kie", "claude-opus-5-5", "adaptive", "paid", "KIE_API_KEY"],
      ["google:gemini-4-neon", "google", "gemini-4-neon", "xhigh", "paid", "GOOGLE_API_KEY"],
      ["xai:grok-4.7", "xai", "grok-4.7", "medium", "paid", "XAI_API_KEY"],
      ["gemini:gemini-4-neon", "gemini", "gemini-4-neon", "xhigh", "plan-credits", "GEMINI_API_KEY"],
    ]);
    expect(resolveChatModel(undefined)).toMatchObject({ id: "openai:gpt-6-astra", label: "Astra", reasoning: "medium" });
    expect(resolveChatModel("gpt-6-astra").id).toBe("openai:gpt-6-astra");
    expect(resolveChatModel("google:gemini-4-neon")).toMatchObject({ label: "Neon 4", reasoning: "xhigh", api: "google-generate-content" });
    expect(chatModelSchema.safeParse("anthropic:claude-fable-5-2").success).toBe(true);
    expect(chatModelSchema.safeParse("gpt-5.6-sol").success).toBe(false);
    expect(INTELLIGENCE_MODEL).toBe("gpt-5.6-sol");
  });

  it("publishes a client-safe catalog with Apicity rates through MCP", async () => {
    const result = await listChatModelsDef().handler({});
    const catalog = JSON.parse(result.content[0]!.text) as {
      defaultModel: string;
      models: Array<Record<string, unknown>>;
      analysis: { selected: string; models: Array<Record<string, unknown>> };
    };
    expect(catalog.models).toHaveLength(CHAT_MODEL_OPTIONS.length);
    for (const model of catalog.models) {
      expect(Object.keys(model).sort()).toEqual(["allowance", "available", "billing", "credential", "description", "id", "label", "model", "provider", "providerLabel", "rate", "reasoning"]);
    }
    const byId = (list: Array<Record<string, unknown>>, id: string) => list.find((entry) => entry.id === id);
    expect(byId(catalog.models, "openai:gpt-6.3-astra")?.rate).toMatchObject({ kind: "tokens", inputUsdPerMillion: 8, outputUsdPerMillion: 40, cacheReadUsdPerMillion: 0.4 });
    expect(byId(catalog.models, "openai:gpt-6.3-astra")?.allowance).toMatchObject({ summary: expect.stringContaining("ChatGPT Pro") });
    expect(byId(catalog.models, "kie:gpt-6-3-astra")?.rate).toMatchObject({ kind: "tokens", inputUsdPerMillion: 2.4, outputUsdPerMillion: 12, cacheReadUsdPerMillion: 0.12 });
    expect(byId(catalog.models, "kie:gpt-6-3-astra")?.allowance).toBeNull();
    expect(byId(catalog.models, "anthropic:claude-opus-5-5")?.allowance).toMatchObject({ summary: expect.stringContaining("Claude Max") });
    expect(byId(catalog.models, "google:gemini-4-neon")?.rate).toMatchObject({ kind: "tokens", inputUsdPerMillion: 3, outputUsdPerMillion: 15, cacheReadUsdPerMillion: 0.15 });
    expect(byId(catalog.models, "google:gemini-4-neon")?.allowance).toBeNull();
    expect(byId(catalog.models, "gemini:gemini-4-neon")?.rate).toMatchObject({ kind: "tokens", inputUsdPerMillion: 3, outputUsdPerMillion: 15, cacheReadUsdPerMillion: 0.15 });
    expect(byId(catalog.models, "gemini:gemini-4-neon")?.allowance).toMatchObject({ summary: expect.stringContaining("Google AI Pro") });
    expect(byId(catalog.models, "xai:grok-4.7")?.rate).toMatchObject({ kind: "tokens", inputUsdPerMillion: 2, outputUsdPerMillion: 6, cacheReadUsdPerMillion: 0.5 });
    expect(byId(catalog.models, "xai:grok-4.7")?.allowance).toBeNull();
    expect(byId(catalog.analysis.models, "openai:gpt-5.6-sol")?.rate).toMatchObject({ kind: "tokens", inputUsdPerMillion: 5, outputUsdPerMillion: 30, cacheReadUsdPerMillion: 0.5 });
    expect(byId(catalog.analysis.models, "kie:gpt-5-6-sol")?.rate).toMatchObject({ kind: "tokens", inputUsdPerMillion: 1.4, outputUsdPerMillion: 8.4, cacheReadUsdPerMillion: 0.14 });
  });

  it("builds chat Responses requests with the resolved model, medium reasoning, and no sampling params", async () => {
    const route = resolveChatModel(undefined);
    let captured: OpenAiResponseRequest | undefined;
    const doFetch = (async (_input, init) => {
      captured = JSON.parse(String(init?.body)) as OpenAiResponseRequest;
      return new Response(JSON.stringify({
        id: "resp_chat",
        object: "response",
        created_at: 1,
        status: "completed",
        model: route.model,
        output: [{
          type: "message",
          id: "msg_chat",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "{}", annotations: [] }],
        }],
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    const responses = buildIntelligenceResponses("test-key", {
      fetch: doFetch,
      retries: 0,
      timeout: 1_000,
      model: route.model,
      reasoningEffort: "medium",
    });

    await responses(intelligenceRequest({
      instructions: "Route this request.",
      input: "extract audio from b2 and use it to replace the audio on the video in c4",
      text: { format: { type: "json_object" } },
      max_output_tokens: 2048,
    }, { model: route.model, reasoningEffort: "medium" }));

    expect(captured?.model).toBe("gpt-6-astra");
    expect(captured?.reasoning).toEqual({ effort: "medium" });
    expect(captured?.store).toBe(false);
    expect(captured).not.toHaveProperty("temperature");
    expect(captured).not.toHaveProperty("top_p");
    expect(captured).not.toHaveProperty("top_logprobs");
    expect(INTELLIGENCE_MODEL).toBe("gpt-5.6-sol");
  });
});
