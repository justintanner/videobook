import { setTimeout as delay } from "node:timers/promises";
import { requireApiKey } from "../api-key.js";
import { ensurePaygateSecret } from "../jobs/kie-paygate.js";
import type { ProviderOutput } from "../media/adapters/types.js";
import { providerEndpoints } from "../media/endpoints.js";
import { createKie } from "../usage-providers.js";

const RESULT_TIMEOUT_MS = 25 * 60_000;
const POLL_INTERVAL_MS = 5_000;

interface KieRecord {
  state?: string;
  resultJson?: string;
  failMsg?: string;
  failCode?: string;
}

function resultUrl(resultJson: string | undefined): string | null {
  if (!resultJson) return null;
  const parsed = JSON.parse(resultJson) as { resultUrls?: unknown };
  const first = Array.isArray(parsed.resultUrls) ? parsed.resultUrls[0] : null;
  return typeof first === "string" && first.length > 0 ? first : null;
}

function settledOutput(record: KieRecord | undefined, name: string): ProviderOutput | null {
  const state = record?.state?.toLowerCase();
  if (state === "fail" || state === "failed") {
    throw new Error(`${name} failed on Kie: ${record?.failMsg || record?.failCode || "unknown error"}`);
  }
  if (state !== "success") return null;
  const url = resultUrl(record?.resultJson);
  if (!url) throw new Error(`${name} finished on Kie without an output`);
  return { url };
}

export async function waitForRemakeKieOutput(taskId: string, name: string, signal: AbortSignal): Promise<ProviderOutput> {
  const settings = providerEndpoints();
  const provider = createKie({
    apiKey: requireApiKey("KIE_API_KEY"),
    timeout: 60_000,
    paygate: { secret: ensurePaygateSecret() },
    ...(settings.kieBaseURL ? { baseURL: settings.kieBaseURL } : {}),
  });
  const deadline = Date.now() + (settings.timeoutMs ?? RESULT_TIMEOUT_MS);
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const result = await provider.get.api.v1.jobs.recordInfo(taskId);
    const output = settledOutput(result.data as KieRecord | undefined, name);
    if (output) return output;
    await delay(settings.pollIntervalMs ?? POLL_INTERVAL_MS, undefined, { signal });
  }
  throw new Error(`${name} did not finish on Kie in time`);
}
