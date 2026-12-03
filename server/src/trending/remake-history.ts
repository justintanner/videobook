import { isDeepStrictEqual } from "node:util";
import type { Engine } from "videobook-engine";
import { requireApiKey } from "../api-key.js";
import { appState } from "../app-state.js";
import { logger } from "../logger.js";
import { providerEndpoints } from "../media/endpoints.js";
import { createFal } from "../usage-providers.js";
import { HEYGEN_R2V_ENDPOINT } from "./remake-config.js";

const HISTORY_MARGIN_MS = 5 * 60_000;
const LAST_LOOKUP = "trending.remake.lastHistoryLookup";

interface HistoryMarker {
  checkedAt: string;
  httpStatus: number | null;
  matchCount: number | null;
  matchesStoredRequestId: boolean | null;
}

export function lastRemakeHistoryLookup(): Promise<HistoryMarker | null> {
  return appState.get<HistoryMarker>(LAST_LOOKUP);
}

export async function lookupRemakeHistory(day: Engine, artifactId: string, reservedAt: string, expectedId: string | undefined, signal: AbortSignal) {
  const stored = await day.metadata.artifacts.read<{ input: Record<string, unknown> }>(artifactId, "generation-payload");
  if (!stored.ok || !stored.value?.input) throw new Error("Missing saved HeyGen request payload");
  const apiKey = requireApiKey("FAL_API_KEY");
  let httpStatus: number | null = null;
  const provider = createFal({ apiKey, baseURL: providerEndpoints().falBaseURL, timeout: 30_000,
    fetch: async (request, init) => {
      httpStatus = null;
      const response = await fetch(request, init);
      httpStatus = response.status;
      return response;
    },
  });
  const time = Date.parse(reservedAt);
  const start = new Date(time - HISTORY_MARGIN_MS).toISOString();
  const cursors = new Set<string>();
  const matches = new Map<string, string>();
  let cursor: string | undefined;
  let error: string | null = null;
  try {
    do {
      signal.throwIfAborted();
      const result = await provider.get.v1.models.requests.byEndpoint({ endpoint_id: HEYGEN_R2V_ENDPOINT, expand: ["payloads"], start, cursor }, signal);
      for (const item of result.items) {
        if (item.endpoint_id === HEYGEN_R2V_ENDPOINT && Math.abs(Date.parse(item.sent_at) - time) <= HISTORY_MARGIN_MS
          && isDeepStrictEqual(item.json_input, stored.value.input)) matches.set(item.request_id, item.sent_at);
      }
      cursor = result.next_cursor ?? undefined;
      if (result.has_more && !cursor) {
        error = "Missing cursor in HeyGen request history";
        break;
      }
      if (cursor && cursors.has(cursor)) {
        error = "Repeated cursor in HeyGen request history";
        break;
      }
      if (cursor) cursors.add(cursor);
    } while (cursor);
  } catch {
    signal.throwIfAborted();
    error = httpStatus === null ? "No response from HeyGen request history" : `HeyGen request history failed (HTTP ${httpStatus})`;
  }
  const httpOk = httpStatus !== null && httpStatus >= 200 && httpStatus < 300;
  const single = !error && matches.size === 1 ? matches.entries().next().value : undefined;
  const marker: HistoryMarker = { checkedAt: new Date().toISOString(), httpStatus, matchCount: error ? null : matches.size,
    matchesStoredRequestId: single && expectedId ? single[0] === expectedId : null };
  try { await appState.set(LAST_LOOKUP, marker); }
  catch { logger.warn("remake-history-marker-write-failed"); }
  return { ...marker, authorized: httpOk ? true : httpStatus === 401 || httpStatus === 403 ? false : null,
    reservedAt, requestId: single?.[0] ?? null, sentAt: single?.[1] ?? null, error };
}
