import { once } from "node:events";
import { request, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Socket } from "node:net";
import { addAbortSignal } from "node:stream";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import type { Engine } from "videobook-engine";
import type { TrendingDownloadRoute, TrendingExitCheck, TrendingRunRecord } from "./trending/types.js";
import type { ResearchProxySetting } from "./ytdlp-binary.js";

export const RESEARCH_EXIT_CHECK_URL = "https://www.cloudflare.com/cdn-cgi/trace";
export const RESEARCH_ROUTE_METADATA_KEY = "research-route";

const TRACE = new URL(RESEARCH_EXIT_CHECK_URL);
const TRACE_AUTHORITY = `${TRACE.hostname}:443`;
const ANSWER_LIMIT_CHARS = 16_384;
const TRACE_COUNTRY = /^loc=([A-Za-z]{2})\r?$/mu;

interface StoredRoute extends TrendingDownloadRoute {
  jobId: number;
}

interface TraceAnswer {
  status: number;
  body: string;
}

interface TraceInput {
  timeoutMs: number;
  signal?: AbortSignal;
  ca?: string;
}

interface Closable {
  destroy(): unknown;
  on(event: "error", listener: () => void): unknown;
}

class CheckTimeout extends Error {}

class CheckRefused extends Error {}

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

function ignoreLateError(): void {}

function track<T extends Closable>(opened: Closable[], resource: T): T {
  resource.on("error", ignoreLateError);
  opened.push(resource);
  return resource;
}

async function openTunnel(proxy: URL, stop: AbortSignal, opened: Closable[]): Promise<Socket> {
  const outgoing = track(opened, request({
    host: proxy.hostname.replace(/^\[|\]$/gu, ""),
    port: Number(proxy.port || 80),
    method: "CONNECT",
    path: TRACE_AUTHORITY,
    headers: { Host: TRACE_AUTHORITY, "User-Agent": "videobook", ...proxyAuthorization(proxy) },
    agent: false,
  }));
  outgoing.end();
  const [response, socket, head] = await once(outgoing, "connect", { signal: stop }) as [IncomingMessage, Socket, Buffer];
  track(opened, socket);
  const status = response.statusCode ?? 0;
  if (status < 200 || status > 299) throw new CheckRefused(`the proxy refused the tunnel: HTTP ${status}`);
  if (head.length > 0) socket.unshift(head);
  return socket;
}

async function startTls(tunnel: Socket, ca: string | undefined, stop: AbortSignal, opened: Closable[]): Promise<TLSSocket> {
  const secure = track(opened, tlsConnect({ socket: tunnel, servername: TRACE.hostname, ...(ca ? { ca } : {}) }));
  try {
    await once(secure, "secureConnect", { signal: stop });
  } catch (error) {
    if (!secure.authorizationError) throw error;
    throw new CheckRefused(`the certificate for ${TRACE.hostname} did not verify: ${String(secure.authorizationError)}`);
  }
  return secure;
}

async function readAnswer(response: IncomingMessage, stop: AbortSignal): Promise<string> {
  addAbortSignal(stop, response);
  response.setEncoding("utf8");
  let body = "";
  for await (const chunk of response as AsyncIterable<string>) {
    body += chunk;
    if (body.length > ANSWER_LIMIT_CHARS) throw new Error("answer too long");
  }
  return body;
}

async function getTrace(secure: TLSSocket, stop: AbortSignal, opened: Closable[]): Promise<TraceAnswer> {
  const outgoing = track(opened, httpsRequest({
    host: TRACE.hostname,
    method: "GET",
    path: TRACE.pathname,
    headers: { Host: TRACE.hostname, "User-Agent": "videobook" },
    createConnection: () => secure,
  }));
  outgoing.end();
  const [response] = await once(outgoing, "response", { signal: stop }) as [IncomingMessage];
  track(opened, response);
  return { status: response.statusCode ?? 0, body: await readAnswer(response, stop) };
}

async function traceThroughProxy(proxy: URL, input: TraceInput): Promise<TraceAnswer> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new CheckTimeout()), input.timeoutMs);
  const stop = input.signal ? AbortSignal.any([input.signal, deadline.signal]) : deadline.signal;
  const opened: Closable[] = [];
  try {
    const tunnel = await openTunnel(proxy, stop, opened);
    const secure = await startTls(tunnel, input.ca, stop, opened);
    return await getTrace(secure, stop, opened);
  } catch (error) {
    throw deadline.signal.aborted ? new CheckTimeout() : error;
  } finally {
    clearTimeout(timer);
    for (const resource of opened) resource.destroy();
  }
}

function failureReason(error: unknown, timeoutMs: number): string {
  if (error instanceof CheckTimeout) return `no answer in ${formatLimit(timeoutMs)}`;
  if (error instanceof CheckRefused) return error.message;
  const code = (error as NodeJS.ErrnoException).code;
  return `no answer: ${code ?? (error instanceof Error ? error.message : String(error))}`;
}

interface ExitCheckInput {
  checkedAt: string;
  timeoutMs: number;
  signal?: AbortSignal;
  ca?: string;
}

export async function checkExit(proxy: ResearchProxySetting, input: ExitCheckInput): Promise<TrendingExitCheck> {
  const checkedAt = input.checkedAt;
  if (!proxy.usable) return { checkedAt, ok: false, reason: "VIDEOBOOK_RESEARCH_PROXY is not an http:// address" };
  let answer: TraceAnswer;
  try {
    answer = await traceThroughProxy(new URL(proxy.url), input);
  } catch (error) {
    input.signal?.throwIfAborted();
    return { checkedAt, ok: false, reason: failureReason(error, input.timeoutMs) };
  }
  if (answer.status !== 200) return { checkedAt, ok: false, reason: `the check answered HTTP ${answer.status}` };
  const country = TRACE_COUNTRY.exec(answer.body)?.[1]?.toUpperCase();
  if (!country) return { checkedAt, ok: false, reason: "the check's answer names no country" };
  return { checkedAt, ok: true, country };
}

export async function checkResearchExit(
  proxy: ResearchProxySetting,
  wanted: string | undefined,
  input: ExitCheckInput,
): Promise<TrendingExitCheck> {
  const checkedAt = input.checkedAt;
  if (proxy.usable && !wanted) return { checkedAt, ok: false, reason: "the schedule names no country" };
  const check = await checkExit(proxy, input);
  const expected = wanted?.toUpperCase();
  if (!check.ok || !check.country || check.country === expected) return check;
  return { checkedAt, ok: false, country: check.country, reason: `the exit leaves from ${check.country}, wanted ${expected}` };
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
