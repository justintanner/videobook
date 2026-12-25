import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/client";
import type { Engine } from "videobook-engine";
import { CHAT_MODEL_OPTIONS, chatModelCatalog, resolveChatModel } from "../chat-models.js";
import { routedJsonText } from "../chat-routing-completion.js";
import { configureProviderEndpoints } from "../media/endpoints.js";
import { appState } from "../app-state.js";
import { pauseBookQueueForTests, queue, resumeBookQueueForTests, waitForBookJob } from "../queue.js";
import { testBudget } from "../test-budget.js";
import { createTestClient } from "../test-client.js";
import { createEngineForTest } from "../engine.js";

type Captured = { path: string; headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> };
type Mode = "ok" | "refusal" | "description";

const DESCRIPTION = { prompt: "A red sailboat on a lake.", tags: [], shot: "wide", pose: "" };

const DECISION = { tool: "slash_commands", params: {}, message: "Listing the commands." };
const ROUTE_KEYS = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "KIE_API_KEY", "GOOGLE_API_KEY", "XAI_API_KEY", "GEMINI_API_KEY"] as const;
const KEY = "offline-astra-key";

function messagesBody(model: unknown, mode: Mode): Record<string, unknown> {
  return {
    id: "msg_astra",
    type: "message",
    role: "assistant",
    model,
    content: mode === "refusal"
      ? [{ type: "text", text: "I can't help with that." }]
      : [{ type: "thinking", thinking: "routing", signature: "sig" }, { type: "text", text: `\`\`\`json\n${JSON.stringify(DECISION)}\n\`\`\`` }],
    stop_reason: mode === "refusal" ? "refusal" : "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1000, output_tokens: 200 },
  };
}

function responsesBody(model: unknown, mode: Mode): Record<string, unknown> {
  return {
    id: "resp_astra",
    object: "response",
    created_at: 1,
    status: "completed",
    model,
    output: [{ type: "message", id: "msg_astra", role: "assistant", status: "completed", content: [{ type: "output_text", text: JSON.stringify(mode === "description" ? DESCRIPTION : DECISION), annotations: [] }] }],
    usage: { input_tokens: 1000, output_tokens: 200, total_tokens: 1200 },
  };
}

function kieEventStream(response: Record<string, unknown>): string {
  const events = [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.completed", response },
  ];
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

function googleBody(mode: Mode): Record<string, unknown> {
  return mode === "refusal"
    ? { promptFeedback: { blockReason: "PROHIBITED_CONTENT" }, candidates: [] }
    : {
        responseId: "google_astra",
        modelVersion: "gemini-4-neon",
        candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: "thinking", thought: true }, { text: JSON.stringify(mode === "description" ? DESCRIPTION : DECISION) }] } }],
        usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200, totalTokenCount: 1200 },
      };
}

describe("Chat and analysis provider and model routes", () => {
  let server: Server;
  let baseURL: string;
  let requests: Captured[];
  let mode: Mode;
  let root: string;
  let engine: Engine;
  let client: Client;
  let restoreEndpoints: () => void;
  const savedKeys = new Map<string, string | undefined>();

  beforeAll(async () => {
    await queue.start();
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}") as Record<string, unknown>;
      const path = req.url!;
      requests.push({ path, headers: req.headers, body });
      const responses = responsesBody(body.model === "gpt-6-3-astra" ? "gpt-6.3-astra" : body.model, mode);
      if (path === "/codex/v1/responses" && body.stream !== false) {
        res.writeHead(200, { "content-type": "text/event-stream;charset=UTF-8" });
        return res.end(kieEventStream(responses));
      }
      res.writeHead(200, { "content-type": "application/json" });
      if (path.endsWith("/messages")) return res.end(JSON.stringify(messagesBody(body.model, mode)));
      if (path.endsWith(":generateContent")) return res.end(JSON.stringify(googleBody(mode)));
      return res.end(JSON.stringify(responses));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await queue.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(async () => {
    requests = [];
    mode = "ok";
    for (const key of ROUTE_KEYS) {
      savedKeys.set(key, process.env[key]);
      process.env[key] = KEY;
    }
    restoreEndpoints = configureProviderEndpoints({
      openaiBaseURL: baseURL,
      anthropicBaseURL: baseURL,
      kieBaseURL: baseURL,
      googleBaseURL: `${baseURL}/v1`,
      xaiBaseURL: `${baseURL}/xai`,
      geminiBaseURL: `${baseURL}/v1beta`,
    });
    root = await mkdtemp(join(tmpdir(), "videobook-astra-routes-"));
    engine = createEngineForTest(join(root, "book"));
    client = await createTestClient(join(root, "book"));
  });

  afterEach(async () => {
    await client.close();
    await appState.set("analysisModel", null);
    restoreEndpoints();
    for (const [key, value] of savedKeys) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  async function chat(model: string): Promise<{ isError: boolean; text: string }> {
    const result = await client.callTool({ name: "chat", arguments: { book_id: engine.book.get().bookId, prompt: "show me the commands", model } });
    return { isError: result.isError === true, text: (result.content as Array<{ text: string }>)[0]!.text };
  }

  it.each([
    ["openai:gpt-6.3-astra", "/responses", { model: "gpt-6.3-astra", reasoning: { effort: "medium" }, text: { format: { type: "json_object" } }, max_output_tokens: 2048, store: false }],
    ["openai:gpt-6-astra", "/responses", { model: "gpt-6-astra", reasoning: { effort: "medium" } }],
    ["kie:gpt-6-3-astra", "/codex/v1/responses", { model: "gpt-6-3-astra", stream: false, reasoning: { effort: "medium" }, input: [{ role: "developer" }, { role: "user" }] }],
    ["kie:gpt-6-astra", "/codex/v1/responses", { model: "gpt-6-astra", stream: false, reasoning: { effort: "medium" }, input: [{ role: "developer" }, { role: "user" }] }],
    ["anthropic:claude-opus-5-5", "/v1/messages", { model: "claude-opus-5-5", max_tokens: 16000, thinking: { type: "adaptive" }, messages: [{ role: "user" }] }],
    ["anthropic:claude-fable-5-2", "/v1/messages", { model: "claude-fable-5-2", thinking: { type: "adaptive" } }],
    ["kie:claude-opus-5-5", "/anthropic/v1/messages", { model: "claude-opus-5-5", thinking: { type: "adaptive" } }],
    ["xai:grok-4.7", "/xai/responses", { model: "grok-4.7", store: false, text: { format: { type: "json_object" } } }],
    ["gemini:gemini-4-neon", "/v1beta/models/gemini-4-neon:generateContent", { generationConfig: { responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "XHIGH" } } }],
    ["google:gemini-4-neon", "/v1/publishers/google/models/gemini-4-neon:generateContent", {
      generationConfig: { responseMimeType: "application/json", maxOutputTokens: 32768, thinkingConfig: { thinkingLevel: "XHIGH" } },
      contents: [{ role: "user" }],
    }],
  ] as const)("routes %s through %s", async (model, path, body) => {
    const result = await chat(model);
    expect(result.isError, result.text).toBe(false);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ path, body });
    const system = requests[0]!.body.system ?? requests[0]!.body.instructions
      ?? (requests[0]!.body.systemInstruction as { parts: Array<{ text: string }> } | undefined)?.parts[0]?.text
      ?? (requests[0]!.body.input as Array<{ content: Array<{ text: string }> }>)[0]!.content[0]!.text;
    expect(String(system)).toContain("Respond with JSON only");
  });

  it("sends each provider's own credential header", async () => {
    for (const model of ["anthropic:claude-opus-5-5", "kie:claude-opus-5-5", "google:gemini-4-neon"]) await chat(model);
    expect(requests.map(({ path, headers }) => [path, headers["x-api-key"] ?? headers["x-goog-api-key"] ?? headers.authorization])).toEqual([
      ["/v1/messages", KEY],
      ["/anthropic/v1/messages", `Bearer ${KEY}`],
      ["/v1/publishers/google/models/gemini-4-neon:generateContent", KEY],
    ]);
  });

  it("records Anthropic and Kie chat usage with token prices", async () => {
    for (const model of ["anthropic:claude-opus-5-5", "kie:claude-opus-5-5", "kie:gpt-6-astra"]) await chat(model);
    const usage = engine.usage.recent(20);
    expect(usage.find((entry) => entry.provider === "anthropic")).toMatchObject({
      model: "claude-opus-5-5", activity: "chat", status: "completed", tokenBased: true, inputTokens: 1000, outputTokens: 200,
      costUsd: expect.closeTo(1000 * 4 / 1e6 + 200 * 20 / 1e6, 9),
    });
    const kie = usage.filter((entry) => entry.provider === "kie");
    expect(kie.map((entry) => [entry.model, entry.activity, entry.status]).sort()).toEqual([
      ["claude-opus-5-5", "chat", "completed"],
      ["gpt-6-astra", "chat", "completed"],
    ]);
    expect(kie.find((entry) => entry.model === "claude-opus-5-5")?.costUsd).toBeCloseTo(1000 * 1.6 / 1e6 + 200 * 8 / 1e6, 9);
  });

  it("prices GPT-6.3 Astra and Fable 5.2 usage at their Api City rates", async () => {
    for (const model of ["openai:gpt-6.3-astra", "kie:gpt-6-3-astra", "anthropic:claude-fable-5-2"]) await chat(model);
    const usage = engine.usage.recent(20).map(({ provider, model, activity, status, costUsd }) => ({ provider, model, activity, status, costUsd }));
    expect(usage).toEqual(expect.arrayContaining([
      { provider: "openai", model: "gpt-6.3-astra", activity: "chat", status: "completed", costUsd: expect.closeTo(1000 * 8 / 1e6 + 200 * 40 / 1e6, 9) },
      { provider: "kie", model: "gpt-6-3-astra", activity: "chat", status: "completed", costUsd: expect.closeTo(1000 * 2.4 / 1e6 + 200 * 12 / 1e6, 9) },
      { provider: "anthropic", model: "claude-fable-5-2", activity: "chat", status: "completed", costUsd: expect.closeTo(1000 * 8 / 1e6 + 200 * 40 / 1e6, 9) },
    ]));
  });

  it("prices Gemini 4 Neon usage on the Vertex AI express host", async () => {
    const restoreGoogle = configureProviderEndpoints({ openaiBaseURL: baseURL });
    const realFetch = globalThis.fetch;
    const sent: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname !== "aiplatform.googleapis.com") return realFetch(input, init);
      sent.push(url.pathname);
      return Response.json(googleBody("ok"));
    }) as typeof fetch;
    try {
      const result = await chat("google:gemini-4-neon");
      expect(result.isError, result.text).toBe(false);
    } finally {
      globalThis.fetch = realFetch;
      restoreGoogle();
    }
    expect(sent).toEqual(["/v1/publishers/google/models/gemini-4-neon:generateContent"]);
    expect(engine.usage.recent(20).find((entry) => entry.provider === "google")).toMatchObject({
      model: "gemini-4-neon", activity: "chat", status: "completed", inputTokens: 1000, outputTokens: 200,
      costUsd: expect.closeTo(1000 * 3 / 1e6 + 200 * 15 / 1e6, 9),
    });
  });

  it("records Google AI Studio chat calls under provider gemini distinct from Vertex AI google", async () => {
    const result = await chat("gemini:gemini-4-neon");
    expect(result.isError, result.text).toBe(false);
    expect(engine.usage.recent(5).find((entry) => entry.provider === "gemini")).toMatchObject({
      provider: "gemini",
      model: "gemini-4-neon",
      activity: "chat",
      status: "completed",
      inputTokens: 1000,
      outputTokens: 200,
    });
  });

  it.each(["anthropic:claude-opus-5-5", "google:gemini-4-neon"])("returns a %s refusal without a second attempt", async (model) => {
    mode = "refusal";
    const result = await chat(model);
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/refused this request/u);
    expect(result.text).not.toContain("Routing failed");
    expect(requests).toHaveLength(1);
  });

  it("names the missing credential of the chosen route", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const result = await chat("anthropic:claude-fable-5-2");
    expect(result).toEqual({ isError: true, text: "ANTHROPIC_API_KEY environment variable is not set" });
    expect(requests).toHaveLength(0);
  });

  it("keeps the legacy gpt-6-astra selection on the OpenAI route", async () => {
    expect(resolveChatModel("gpt-6-astra").id).toBe("openai:gpt-6-astra");
    expect(resolveChatModel(undefined).id).toBe("openai:gpt-6-astra");
    const result = await chat("gpt-6-astra");
    expect(result.isError, result.text).toBe(false);
    expect(requests[0]).toMatchObject({ path: "/responses", body: { model: "gpt-6-astra" } });
  });

  it("lists every route with its billing and availability and falls back to a route whose key is set", async () => {
    const catalog = chatModelCatalog();
    expect(catalog.defaultModel).toBe("openai:gpt-6-astra");
    expect(catalog.models.map(({ id, billing, available }) => [id, billing, available])).toEqual([
      ["openai:gpt-6.3-astra", "plan-credits", true],
      ["openai:gpt-6-astra", "plan-credits", true],
      ["kie:gpt-6-3-astra", "paid", true],
      ["kie:gpt-6-astra", "paid", true],
      ["anthropic:claude-opus-5-5", "plan-credits", true],
      ["anthropic:claude-fable-5-2", "plan-credits", true],
      ["kie:claude-opus-5-5", "paid", true],
      ["google:gemini-4-neon", "paid", true],
      ["xai:grok-4.7", "paid", true],
      ["gemini:gemini-4-neon", "plan-credits", true],
    ]);
    for (const key of ["OPENAI_API_KEY", "KIE_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[key];
    process.env.ANTHROPIC_API_KEY = "test-placeholder";
    const fallback = chatModelCatalog();
    expect(fallback.defaultModel).toBe("google:gemini-4-neon");
    expect(fallback.models.filter((model) => model.available).map((model) => model.id)).toEqual(["google:gemini-4-neon"]);
    const listed = await client.callTool({ name: "list_chat_models", arguments: {} });
    expect(JSON.parse((listed.content as Array<{ text: string }>)[0]!.text)).toEqual(fallback);
    expect([...new Set(CHAT_MODEL_OPTIONS.filter((option) => option.billing === "plan-credits").map((option) => option.credential))])
      .toEqual(["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY"]);
  });

  async function selectAnalysis(model: string) {
    const result = await client.callTool({ name: "set_analysis_model", arguments: { model } });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    expect(result.isError, text).toBeFalsy();
    expect(JSON.parse(text).analysis.selected).toBe(model);
  }

  it("rejects generation routes and unavailable keys without replacing the saved choice", async () => {
    await selectAnalysis("xai:grok-4.7");
    delete process.env.GEMINI_API_KEY;
    process.env.KIE_API_KEY = "op://unresolved";
    for (const model of ["flow2api:gemini-4-neon", "gemini:gemini-4-neon", "kie:gpt-5-6-sol"]) {
      const result = await client.callTool({ name: "set_analysis_model", arguments: { model } });
      expect(result.isError).toBe(true);
    }
    const listed = await client.callTool({ name: "list_chat_models", arguments: {} });
    const catalog = JSON.parse((listed.content as Array<{ text: string }>)[0]!.text);
    expect(catalog.analysis.selected).toBe("xai:grok-4.7");
    expect(catalog.defaultModel).toBe("openai:gpt-6-astra");
    expect(requests).toHaveLength(0);
  });

  it("uses the new provider for future notebook analysis while preserving the stored cell", async () => {
    const created = await engine.notebooks.create("Before provider change");
    if (!created.ok) throw new Error(created.error.message);
    const cell = engine.notebooks.createCell({
      type: "analyze", slot: { row: 0, column: 0 }, operation: "analyze_source",
      provider: "openai", model: "gpt-5.6-sol", tool: "openai_responses_analysis",
    });
    const saved = await engine.notebooks.write({ ...created.value, cells: [cell] });
    if (!saved.ok) throw new Error(saved.error.message);
    await selectAnalysis("gemini:gemini-4-neon");
    const book_id = engine.book.get().bookId;
    const details = await client.callTool({
      name: "get_notebook_cell_details", arguments: { book_id, notebook_id: created.value.id, cell_id: cell.id },
    });
    const output = (details.content as Array<{ text: string }>)[0]!.text;
    expect(details.isError, output).toBeFalsy();
    const choice = { provider: "gemini", model: "gemini-4-neon", tool: "model_analysis" };
    expect(JSON.parse(output)).toMatchObject({
      cell: { provider: "openai", model: "gpt-5.6-sol" },
      action: { ...choice, defaults: choice },
      resolvedRequest: choice,
      validation: { ok: true },
    });
    const rewrite = await client.callTool({ name: "list_notebook_actions", arguments: { book_id, cell_type: "prompt" } });
    const catalog = JSON.parse((rewrite.content as Array<{ text: string }>)[0]!.text);
    expect(catalog.actions).toContainEqual(expect.objectContaining({ ...choice, tool: "rewrite_prompt" }));
    expect(requests).toHaveLength(0);
  });

  it("pins queued analysis to the selected provider and only reuses matching descriptions", async () => {
    mode = "description";
    const created = await engine.artifacts.create("image", "Sailboat");
    if (!created.ok) throw new Error(created.error.message);
    const bookId = engine.book.get().bookId;
    const assetId = created.value.artifactId;
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2TkAAAAASUVORK5CYII=";
    const write = await engine.files.write(assetId, "original.png", Buffer.from(png, "base64"));
    if (!write.ok) throw new Error(write.error.message);
    const describeImage = async () => {
      const result = await client.callTool({ name: "describe_image", arguments: { book_id: bookId, asset_id: assetId } });
      const text = (result.content as Array<{ text: string }>)[0]!.text;
      expect(result.isError, text).toBeFalsy();
      return JSON.parse(text) as { job_id: number; status: string };
    };
    delete process.env.OPENAI_API_KEY;
    process.env.GEMINI_API_KEY = "offline-gemini-key";
    const routes = [
      ["gemini:gemini-4-neon", "/v1beta/models/gemini-4-neon:generateContent"],
      ["google:gemini-4-neon", "/v1/publishers/google/models/gemini-4-neon:generateContent"],
      ["xai:grok-4.7", "/xai/responses"],
      ["kie:gpt-5-6-sol", "/codex/v1/responses"],
      ["openai:gpt-5.6-sol", "/responses"],
    ] as const;
    for (const [model, path] of routes) {
      if (model.startsWith("openai:")) process.env.OPENAI_API_KEY = KEY;
      await selectAnalysis(model);
      await pauseBookQueueForTests(bookId);
      let id: number;
      try {
        const result = await describeImage();
        expect(result.status).toBe("queued");
        id = result.job_id;
        await selectAnalysis(model.startsWith("xai:") ? "kie:gpt-5-6-sol" : "xai:grok-4.7");
      } finally {
        await resumeBookQueueForTests(bookId);
      }
      await waitForBookJob(bookId, id, testBudget(30_000));
      expect(engine.jobs.queue.get(id)?.payload.analysisModel).toBe(model);
      expect(requests.at(-1)?.path).toBe(path);
      await selectAnalysis(model);
      expect(await describeImage()).toMatchObject({ job_id: null, status: "cached" });
    }
    expect(requests).toHaveLength(routes.length);
    expect(requests[0]!.headers["x-goog-api-key"]).toBe("offline-gemini-key");
    expect(requests[1]!.headers["x-goog-api-key"]).toBe(KEY);
    expect(requests[0]!.body).toMatchObject({
      contents: [{ parts: [{ inlineData: { mimeType: "image/png", data: png } }, { text: expect.any(String) }] }],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: { required: expect.arrayContaining(["prompt"]) } },
    });
    expect(requests[2]!.body).toMatchObject({ model: "grok-4.7", text: { format: { type: "json_schema" } } });
    expect(requests[3]!.body).toMatchObject({
      model: "gpt-5-6-sol",
      stream: false,
      input: [
        { role: "developer", content: [{ text: expect.stringContaining("Return only JSON matching this schema") }] },
        { role: "user", content: [{ type: "input_image", image_url: `data:image/png;base64,${png}` }, { type: "input_text" }] },
      ],
    });
  });

  it("unwraps fenced JSON from message routes", () => {
    expect(routedJsonText("```json\n{\"tool\":\"x\"}\n```")).toBe("{\"tool\":\"x\"}");
    expect(routedJsonText("  {\"tool\":\"x\"} ")).toBe("{\"tool\":\"x\"}");
  });
});
