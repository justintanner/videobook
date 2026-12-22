import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MANAGED_ENV_KEYS, createSecretStore, type SecretStore } from "../env-secrets.js";
import { configureProviderEndpoints } from "../media/endpoints.js";
import { readPublishedBalances } from "../published-balances.js";
import { getProviderKeyStatus } from "./provider-key-status.js";

describe("provider key status", () => {
  let dir: string;
  let envPath: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "provider-key-status-test-"));
    envPath = join(dir, ".env");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function makeStore(envFile: string, processEnv: NodeJS.ProcessEnv = {}): Promise<SecretStore> {
    await writeFile(envPath, envFile, "utf8");
    return createSecretStore({ envPath, processEnv });
  }

  it("returns one row per managed key with missing status when nothing is configured", async () => {
    const store = await makeStore("");
    let called = false;

    const result = await getProviderKeyStatus({
      store,
      readKieCredits: async () => {
        called = true;
        return 0;
      },
    });

    expect(called).toBe(false);
    expect(result.providers).toHaveLength(MANAGED_ENV_KEYS.length);
    expect(result.providers.map((p) => p.envKey).sort()).toEqual([...MANAGED_ENV_KEYS].sort());
    expect(result.providers[0]).toMatchObject({
      provider: "kie",
      envKey: "KIE_API_KEY",
      keyStatus: "missing",
      maskedKey: null,
      source: "missing",
      editable: true,
      secret: true,
      credits: { status: "missing_key", value: null },
      tokenLookup: { status: "missing_key", value: null },
    });
    for (const provider of result.providers) {
      expect(provider.source).toBe("missing");
      expect(provider.editable).toBe(true);
    }
    const billing = Object.fromEntries(result.providers.map((p) => [p.envKey, p.billing]));
    expect(billing).toMatchObject({
      KIE_API_KEY: "paid",
      ELEVENLABS_API_KEY: "plan-credits",
      OPENAI_API_KEY: "plan-credits",
      XAI_API_KEY: "paid",
      XAI_MANAGEMENT_API_KEY: null,
      ANTHROPIC_API_KEY: "plan-credits",
      GEMINI_API_KEY: "plan-credits",
      GOOGLE_API_KEY: "paid",
      FLOW2API_API_KEY: "plan",
      X_CLIENT_ID: null,
      B2_BUCKET: null,
    });
    const allowances = Object.fromEntries(result.providers.map((p) => [p.envKey, p.allowance?.summary ?? null]));
    expect(allowances).toMatchObject({
      OPENAI_API_KEY: expect.stringContaining("ChatGPT Pro"),
      ANTHROPIC_API_KEY: expect.stringContaining("Claude Max"),
      GEMINI_API_KEY: expect.stringContaining("Google AI Pro"),
      ELEVENLABS_API_KEY: expect.stringContaining("Monthly plan credits"),
      GOOGLE_API_KEY: null,
      KIE_API_KEY: null,
      XAI_API_KEY: null,
      FLOW2API_API_KEY: null,
    });
    expect(result.providers.slice(0, 5).map((p) => p.envKey))
      .toEqual(["KIE_API_KEY", "ELEVENLABS_API_KEY", "OPENAI_API_KEY", "XAI_API_KEY", "ANTHROPIC_API_KEY"]);
  });

  it("marks .env-backed keys as env and editable", async () => {
    const store = await makeStore("FAL_API_KEY=real-looking-fal-key\nB2_BUCKET=my-bucket\n");

    const result = await getProviderKeyStatus({ store });
    const fal = result.providers.find((p) => p.envKey === "FAL_API_KEY");
    const bucket = result.providers.find((p) => p.envKey === "B2_BUCKET");

    expect(fal).toMatchObject({
      provider: "fal",
      keyStatus: "configured",
      maskedKey: "real-l********",
      secret: true,
      source: "env",
      editable: true,
      credits: { status: "unavailable" },
      tokenLookup: { status: "unavailable" },
    });
    expect(bucket).toMatchObject({
      provider: "b2",
      keyStatus: "configured",
      maskedKey: "my-bucket",
      secret: false,
      source: "env",
      editable: true,
    });
  });

  it("marks pre-set keys as 1password and not editable", async () => {
    const apiKey = "real-looking-openai-key";
    const store = await makeStore("", { OPENAI_API_KEY: apiKey });

    const result = await getProviderKeyStatus({
      store,
      readOpenAiTokens: async () => ({ value: 7, model: "gpt-test" }),
    });
    const openai = result.providers.find((p) => p.envKey === "OPENAI_API_KEY");

    expect(openai).toMatchObject({
      keyStatus: "configured",
      maskedKey: "real-l********",
      source: "1password",
      editable: false,
      tokenLookup: { status: "ok", value: 7, model: "gpt-test" },
    });
    expect(JSON.stringify(result)).not.toContain(apiKey);
  });

  it("treats unresolved op:// references as missing", async () => {
    const store = await makeStore("KIE_API_KEY=op://Apicity/KIE_API_KEY/password\n");

    const result = await getProviderKeyStatus({ store });
    const kie = result.providers.find((p) => p.envKey === "KIE_API_KEY");

    expect(kie).toMatchObject({
      keyStatus: "missing",
      maskedKey: null,
      source: "missing",
      credits: { status: "missing_key" },
    });
  });

  it("returns placeholder status without calling readers for placeholder keys", async () => {
    const store = await makeStore("KIE_API_KEY=test-key-placeholder\nOPENAI_API_KEY=test-openai-key\n");
    let called = false;

    const result = await getProviderKeyStatus({
      store,
      readKieCredits: async () => {
        called = true;
        return 0;
      },
      readOpenAiTokens: async () => {
        called = true;
        return { value: 1, model: "gpt-test" };
      },
    });

    expect(called).toBe(false);
    const kie = result.providers.find((p) => p.envKey === "KIE_API_KEY");
    const openai = result.providers.find((p) => p.envKey === "OPENAI_API_KEY");
    expect(kie).toMatchObject({
      keyStatus: "placeholder",
      maskedKey: null,
      source: "env",
      credits: { status: "placeholder_key", value: null },
      tokenLookup: { status: "placeholder_key", value: null },
    });
    expect(openai).toMatchObject({
      keyStatus: "placeholder",
      maskedKey: null,
      credits: { status: "placeholder_key", value: null },
      tokenLookup: { status: "placeholder_key", value: null },
    });
  });

  it("returns live credit data for Kie and ElevenLabs with masked key prefixes", async () => {
    const kieKey = "real-looking-kie-key";
    const elevenKey = "real-looking-elevenlabs-key";
    const store = await makeStore(`KIE_API_KEY=${kieKey}\nELEVENLABS_API_KEY=${elevenKey}\n`);

    const result = await getProviderKeyStatus({
      store,
      readKieCredits: async (key) => {
        expect(key).toBe(kieKey);
        return 123.45;
      },
      readElevenLabsCredits: async (key) => {
        expect(key).toBe(elevenKey);
        return {
          value: 1234,
          message: "creator plan: 1,234 of 10,000 characters remaining (8,766 used)",
        };
      },
    });

    const json = JSON.stringify(result);
    expect(json).not.toContain(kieKey);
    expect(json).not.toContain(elevenKey);
    expect(result.providers[0]).toMatchObject({
      provider: "kie",
      keyStatus: "configured",
      maskedKey: "real-l********",
      credits: { status: "ok", value: 123.45, unit: "credits", message: null },
      tokenLookup: { status: "unavailable", value: null, unit: "tokens" },
    });
    expect(result.providers[0].credits.fetchedAt).toEqual(expect.any(String));
    expect(result.providers[1]).toMatchObject({
      provider: "elevenlabs",
      label: "ElevenLabs",
      keyStatus: "configured",
      maskedKey: "real-l********",
      credits: {
        status: "ok",
        value: 1234,
        message: "creator plan: 1,234 of 10,000 characters remaining (8,766 used)",
      },
      tokenLookup: { status: "unavailable", value: null },
    });
  });

  it("returns live token lookups for OpenAI and xAI", async () => {
    const openAiKey = "real-looking-openai-key";
    const xaiKey = "real-looking-xai-key";
    const store = await makeStore(`OPENAI_API_KEY=${openAiKey}\nXAI_API_KEY=${xaiKey}\n`);

    const result = await getProviderKeyStatus({
      store,
      readOpenAiTokens: async (key) => {
        expect(key).toBe(openAiKey);
        return { value: 7, model: "gpt-test" };
      },
      readXaiTokens: async (key) => {
        expect(key).toBe(xaiKey);
        return { value: 5, model: "grok-test" };
      },
    });

    const json = JSON.stringify(result);
    expect(json).not.toContain(openAiKey);
    expect(json).not.toContain(xaiKey);
    expect(result.providers[2]).toMatchObject({
      provider: "openai",
      label: "OpenAI",
      keyStatus: "configured",
      maskedKey: "real-l********",
      credits: { status: "unavailable", value: null },
      tokenLookup: { status: "ok", value: 7, unit: "tokens", model: "gpt-test", message: null },
    });
    expect(result.providers[3]).toMatchObject({
      provider: "xai",
      label: "xAI",
      keyStatus: "configured",
      maskedKey: "real-l********",
      credits: { status: "unavailable", value: null },
      tokenLookup: { status: "ok", value: 5, model: "grok-test" },
    });
  });

  it("reads xAI prepaid credits and current usage for the inference key's team with separate billing access", async () => {
    const store = await makeStore("XAI_API_KEY=local-inference\n");
    const requests: string[] = [];
    let total = "-4350";
    let preview = true;
    let denied = false;
    const server = createServer((request, response) => {
      const path = request.url ?? "";
      requests.push(path);
      const billing = path.startsWith("/management/billing/teams/team-a/");
      const expected = billing ? "local-management" : "local-inference";
      response.setHeader("Content-Type", "application/json");
      if (request.headers.authorization !== `Bearer ${expected}` || (billing && denied)) {
        response.writeHead(403).end(JSON.stringify({ error: "private billing error local-management" }));
      } else if (path === "/api/api-key") {
        response.end(JSON.stringify({ team_id: "team-a" }));
      } else if (path === "/api/tokenize-text") {
        response.end(JSON.stringify({ token_ids: [1, 2, 3] }));
      } else if (billing && path.endsWith("/prepaid/balance")) {
        response.end(JSON.stringify({ total: { val: total }, changes: [{ invoiceId: "private invoice" }] }));
      } else if (billing && path.endsWith("/postpaid/invoice/preview") && preview) {
        response.end(JSON.stringify({ coreInvoice: { prepaidCredits: { val: total }, prepaidCreditsUsed: { val: "-315" } } }));
      } else {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const restore = configureProviderEndpoints({ xaiBaseURL: `${origin}/api`, xaiManagementBaseURL: `${origin}/management` });
    const status = async () => {
      const { providers } = await getProviderKeyStatus({ store });
      expect(JSON.stringify(providers)).not.toMatch(/local-inference|local-management|private billing error|private invoice|team-a/u);
      const xai = providers.find(row => row.envKey === "XAI_API_KEY")!;
      expect(xai.tokenLookup).toMatchObject({ status: "ok", value: 3 });
      return xai.credits;
    };
    try {
      await store.setEnvSecret("XAI_MANAGEMENT_API_KEY", "test-placeholder");
      expect(await status()).toMatchObject({ status: "unavailable", value: null });
      expect(requests).toEqual(["/api/tokenize-text"]);
      await store.setEnvSecret("XAI_MANAGEMENT_API_KEY", "local-management");
      expect(await status()).toMatchObject({
        status: "ok", value: 43.5, unit: "USD", estimatedRemainingUsd: 40.35, fetchedAt: expect.any(String),
      });
      preview = false;
      total = "0";
      const zero = await status();
      expect(zero).toMatchObject({ status: "ok", value: 0, unit: "USD" });
      expect(zero).not.toHaveProperty("estimatedRemainingUsd");
      total = "";
      expect(await status()).toMatchObject({ status: "error", value: null });
      denied = true;
      expect(await status()).toMatchObject({ status: "error", value: null });
    } finally {
      restore();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it("takes balances from a fresh published snapshot and reads its own without one", async () => {
    const store = await makeStore("KIE_API_KEY=local-kie\n");
    const directory = await mkdtemp(join(tmpdir(), "published-balances-"));
    const file = join(directory, "provider-balances.json");
    const row = { limit: null, resets_at: null, plan: "", state: "ok", read_at: "2026-12-22T11:59:00Z" };
    const publish = (updatedAt: string) => writeFile(file, JSON.stringify({
      version: 1,
      updated_at: updatedAt,
      providers: [
        { ...row, id: "kie", label: "KIE", unit: "credits", remaining: 1900.6 },
        { ...row, id: "fal", label: "fal", unit: "USD", remaining: 13.92, state: "stale" },
        { ...row, id: "broken", label: "Broken", unit: "bananas", remaining: 1 },
      ],
    }));
    let reads = 0;
    const status = () => getProviderKeyStatus({
      store,
      readKieCredits: async () => { reads += 1; return 7; },
      readBalances: () => readPublishedBalances(file),
    });
    try {
      await publish(new Date().toISOString());
      const published = await status();
      expect(published.balances.map(({ id, remaining, state }) => [id, remaining, state])).toEqual([["kie", 1900.6, "ok"], ["fal", 13.92, "stale"]]);
      expect(published.providers.find(entry => entry.envKey === "KIE_API_KEY")?.credits)
        .toMatchObject({ status: "ok", value: 1900.6, fetchedAt: "2026-12-22T11:59:00Z" });
      expect(reads).toBe(0);
      await publish("2026-01-01T00:00:00Z");
      const own = await status();
      expect(own.balances).toEqual([]);
      expect(own.providers.find(entry => entry.envKey === "KIE_API_KEY")?.credits.value).toBe(7);
      expect(reads).toBe(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("sanitizes credit endpoint errors", async () => {
    const apiKey = "real-looking-kie-key";
    const store = await makeStore(`KIE_API_KEY=${apiKey}\n`);

    const result = await getProviderKeyStatus({
      store,
      readKieCredits: async () => {
        throw new Error(`bad key ${apiKey}`);
      },
    });

    expect(JSON.stringify(result)).not.toContain(apiKey);
    expect(result.providers[0].credits).toMatchObject({
      status: "error",
      value: null,
      message: "bad key [redacted]",
    });
  });

  it("sanitizes token lookup endpoint errors", async () => {
    const apiKey = "real-looking-openai-key";
    const store = await makeStore(`OPENAI_API_KEY=${apiKey}\n`);

    const result = await getProviderKeyStatus({
      store,
      readOpenAiTokens: async () => {
        throw new Error(`bad key ${apiKey}`);
      },
    });

    expect(JSON.stringify(result)).not.toContain(apiKey);
    expect(result.providers[2].tokenLookup).toMatchObject({
      status: "error",
      value: null,
      message: "bad key [redacted]",
    });
  });
});
