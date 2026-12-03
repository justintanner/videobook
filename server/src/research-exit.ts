import { request } from "node:http";
import type { Engine } from "videobook-engine";
import type { TrendingDownloadRoute, TrendingExitCheck, TrendingRunRecord } from "./trending/types.js";
import type { ResearchProxySetting } from "./ytdlp-binary.js";

export const RESEARCH_EXIT_CHECK_URL = "http://www.cloudflare.com/cdn-cgi/trace";
export const RESEARCH_ROUTE_METADATA_KEY = "research-route";

const ANSWER_LIMIT_CHARS = 16_384;
const TRACE_COUNTRY = /^loc=([A-Za-z]{2})\r?$/mu;

interface StoredRoute extends TrendingDownloadRoute {
  jobId: number;
}

interface TraceAnswer {
  status: number;
  body: string;
}

class CheckTimeout extends Error {}

export function formatLimit(ms: number): string {
  const minutes = ms / 60_000;
  if (Number.isInteger(minutes) && minutes > 0) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  return `${ms / 1000} s`;
}

function proxyAuthorization(proxy: URL): Record<string, string> {
  if (!proxy.username) return {};
  const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
  return { "Proxy-Authorization": `Basic ${Buffer.from(credentials).toString("base64")}` };
}

function traceThroughProxy(proxy: URL, timeoutMs: number, signal?: AbortSignal): Promise<TraceAnswer> {
  const target = new URL(RESEARCH_EXIT_CHECK_URL);
  return new Promise((resolve, reject) => {
    const outgoing = request({
      host: proxy.hostname.replace(/^\[|\]$/gu, ""),
      port: Number(proxy.port || 80),
      method: "GET",
      path: target.href,
      headers: { Host: target.host, "User-Agent": "videobook", ...proxyAuthorization(proxy) },
      agent: false,
      ...(signal ? { signal } : {}),
    });
    const timer = setTimeout(() => outgoing.destroy(new CheckTimeout()), timeoutMs);
    const fail = (error: Error) => {
      clearTimeout(timer);
      reject(error);
    };
    outgoing.on("error", fail);
    outgoing.on("response", (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        body += chunk;
        if (body.length > ANSWER_LIMIT_CHARS) outgoing.destroy(new Error("answer too long"));
      });
      response.on("error", fail);
      response.on("end", () => {
        clearTimeout(timer);
        resolve({ status: response.statusCode ?? 0, body });
      });
    });
    outgoing.end();
  });
}

function noAnswer(error: unknown, timeoutMs: number): string {
  if (error instanceof CheckTimeout) return `no answer in ${formatLimit(timeoutMs)}`;
  const code = (error as NodeJS.ErrnoException).code;
  return `no answer: ${code ?? (error instanceof Error ? error.message : String(error))}`;
}

export async function checkResearchExit(
  proxy: ResearchProxySetting,
  wanted: string | undefined,
  input: { checkedAt: string; timeoutMs: number; signal?: AbortSignal },
): Promise<TrendingExitCheck> {
  const checkedAt = input.checkedAt;
  if (!proxy.usable) return { checkedAt, ok: false, reason: "VIDEOBOOK_RESEARCH_PROXY is not an http:// address" };
  if (!wanted) return { checkedAt, ok: false, reason: "the schedule names no country" };
  let answer: TraceAnswer;
  try {
    answer = await traceThroughProxy(new URL(proxy.url), input.timeoutMs, input.signal);
  } catch (error) {
    input.signal?.throwIfAborted();
    return { checkedAt, ok: false, reason: noAnswer(error, input.timeoutMs) };
  }
  if (answer.status !== 200) return { checkedAt, ok: false, reason: `the check answered HTTP ${answer.status}` };
  const country = TRACE_COUNTRY.exec(answer.body)?.[1]?.toUpperCase();
  if (!country) return { checkedAt, ok: false, reason: "the check's answer names no country" };
  const expected = wanted.toUpperCase();
  if (country !== expected) return { checkedAt, ok: false, country, reason: `the exit leaves from ${country}, wanted ${expected}` };
  return { checkedAt, ok: true, country };
}

export async function writeResearchRoute(engine: Engine, assetId: string, jobId: number, route: TrendingDownloadRoute): Promise<void> {
  if (!engine.artifacts.get(assetId).ok) return;
  const stored: StoredRoute = { jobId, ...route };
  await engine.metadata.artifacts.write(assetId, RESEARCH_ROUTE_METADATA_KEY, stored);
}

export async function readResearchRoute(engine: Engine, assetId: string, jobId: number): Promise<TrendingDownloadRoute | null> {
  const stored = await engine.metadata.artifacts.read<StoredRoute>(assetId, RESEARCH_ROUTE_METADATA_KEY);
  if (!stored.ok || stored.value.jobId !== jobId) return null;
  return { via: stored.value.via, ...(stored.value.exit ? { exit: stored.value.exit } : {}) };
}

export function lastExitCheck(runs: readonly Pick<TrendingRunRecord, "downloads">[]): TrendingExitCheck | null {
  const checks = runs.flatMap((run) => run.downloads.flatMap((download) => download.exit ? [download.exit] : []));
  const latest = checks.sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))[0];
  if (!latest) return null;
  return {
    checkedAt: latest.checkedAt,
    ok: latest.ok,
    ...(latest.country ? { country: latest.country } : {}),
    ...(!latest.ok && latest.reason ? { reason: latest.reason } : {}),
  };
}
