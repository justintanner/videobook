import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { promisify } from "node:util";
import { testBudget } from "./test-budget.js";

const execFileAsync = promisify(execFile);

export interface TestCertificates {
  ca: string;
  key: string;
  cert: string;
}

export interface TraceRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  servername: string | null;
}

export interface TraceAnswerOptions {
  status?: number;
  country?: string | null;
  body?: string;
}

export interface ExitStandInOptions {
  tunnel?: "open" | "never" | "no-tls" | { refuse: number };
  tunnelDelayMs?: number;
  answer?: TraceAnswerOptions | "never";
  answerDelayMs?: number;
}

export interface ExitStandIn {
  url: string;
  heads: string[];
  traces: TraceRequest[];
  close(): Promise<void>;
}

interface StandInState {
  options: ExitStandInOptions;
  heads: string[];
  traces: TraceRequest[];
  sockets: Set<Socket>;
  timers: Set<NodeJS.Timeout>;
}

const OPENSSL_CONFIG = [
  "[req]",
  "distinguished_name = dn",
  "prompt = no",
  "[dn]",
  "CN = Videobook test CA",
  "[v3_test_ca]",
  "basicConstraints = critical, CA:TRUE",
  "keyUsage = critical, keyCertSign, cRLSign",
  "subjectKeyIdentifier = hash",
  "[v3_test_leaf]",
  "basicConstraints = critical, CA:FALSE",
  "keyUsage = critical, digitalSignature",
  "extendedKeyUsage = serverAuth",
  "subjectAltName = DNS:%HOST%",
  "authorityKeyIdentifier = keyid",
  "",
].join("\n");

function privateKeyPem(): string {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

export async function createTestCertificates(hostname: string): Promise<TestCertificates> {
  const dir = await mkdtemp(join(tmpdir(), "videobook-test-tls-"));
  const file = (name: string) => join(dir, name);
  const openssl = (args: string[]) => execFileAsync("openssl", args, { timeout: testBudget(15_000) });
  const key = privateKeyPem();
  try {
    await writeFile(file("openssl.cnf"), OPENSSL_CONFIG.replace("%HOST%", hostname));
    await writeFile(file("ca.key"), privateKeyPem());
    await writeFile(file("leaf.key"), key);
    await openssl([
      "req", "-new", "-x509", "-config", file("openssl.cnf"), "-extensions", "v3_test_ca",
      "-key", file("ca.key"), "-subj", "/CN=Videobook test CA", "-sha256", "-days", "2", "-out", file("ca.pem"),
    ]);
    await openssl(["req", "-new", "-config", file("openssl.cnf"), "-key", file("leaf.key"), "-subj", `/CN=${hostname}`, "-out", file("leaf.csr")]);
    await openssl([
      "x509", "-req", "-in", file("leaf.csr"), "-CA", file("ca.pem"), "-CAkey", file("ca.key"), "-set_serial", "2",
      "-sha256", "-days", "2", "-extfile", file("openssl.cnf"), "-extensions", "v3_test_leaf", "-out", file("leaf.pem"),
    ]);
    return { ca: await readFile(file("ca.pem"), "utf8"), key, cert: await readFile(file("leaf.pem"), "utf8") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function traceBody(country: string | null): string {
  const lines = ["fl=1", "h=www.cloudflare.com", "ip=203.0.113.7", "ts=0", "visit_scheme=https", "uag=videobook", "colo=BKK", "http=http/1.1"];
  return [...lines, ...(country === null ? [] : [`loc=${country}`]), "tls=TLSv1.3", "sni=plaintext", "warp=off", ""].join("\n");
}

function later(state: StandInState, delayMs: number | undefined, run: () => void): void {
  if (!delayMs) {
    run();
    return;
  }
  const timer = setTimeout(() => {
    state.timers.delete(timer);
    run();
  }, delayMs);
  state.timers.add(timer);
}

function keep(state: StandInState, socket: Socket): Socket {
  state.sockets.add(socket);
  socket.on("error", () => socket.destroy());
  socket.on("close", () => state.sockets.delete(socket));
  return socket;
}

function answerTrace(state: StandInState, request: IncomingMessage, response: ServerResponse): void {
  state.traces.push({
    method: request.method ?? "",
    url: request.url ?? "",
    headers: request.headers,
    servername: (request.socket as TLSSocket).servername || null,
  });
  const answer = state.options.answer ?? {};
  if (answer === "never") return;
  later(state, state.options.answerDelayMs, () => {
    response.writeHead(answer.status ?? 200, { "content-type": "text/plain" });
    response.end(answer.body ?? traceBody(answer.country === undefined ? "TH" : answer.country));
  });
}

function openTunnel(state: StandInState, client: Socket, rest: Buffer, port: number): void {
  const upstream = keep(state, connect(port, "127.0.0.1"));
  upstream.on("connect", () => {
    client.write("HTTP/1.1 200 Connection established\r\n\r\n");
    if (rest.length > 0) upstream.write(rest);
    client.pipe(upstream);
    upstream.pipe(client);
  });
}

function answerConnect(state: StandInState, client: Socket, rest: Buffer, ports: { trace: number; silent: number }): void {
  const tunnel = state.options.tunnel ?? "open";
  if (tunnel === "never") return;
  if (typeof tunnel === "object") {
    client.end(`HTTP/1.1 ${tunnel.refuse} Refused\r\nContent-Length: 0\r\n\r\n`);
    return;
  }
  later(state, state.options.tunnelDelayMs, () => openTunnel(state, client, rest, tunnel === "no-tls" ? ports.silent : ports.trace));
}

function acceptProxyClient(state: StandInState, client: Socket, ports: { trace: number; silent: number }): void {
  keep(state, client);
  let buffered = Buffer.alloc(0);
  const onData = (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    const end = buffered.indexOf("\r\n\r\n");
    if (end < 0) return;
    client.off("data", onData);
    client.pause();
    state.heads.push(buffered.subarray(0, end).toString("latin1"));
    answerConnect(state, client, buffered.subarray(end + 4), ports);
  };
  client.on("data", onData);
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

export async function startExitStandIn(certificates: TestCertificates, options: ExitStandInOptions = {}): Promise<ExitStandIn> {
  const state: StandInState = { options, heads: [], traces: [], sockets: new Set(), timers: new Set() };
  const trace = createTlsServer({ key: certificates.key, cert: certificates.cert }, (request, response) => answerTrace(state, request, response));
  trace.on("connection", (socket: Socket) => keep(state, socket));
  const silent = createServer((socket) => keep(state, socket));
  const ports = { trace: await listen(trace), silent: await listen(silent) };
  const proxy = createServer((client) => acceptProxyClient(state, client, ports));
  const port = await listen(proxy);
  return {
    url: `http://127.0.0.1:${port}`,
    heads: state.heads,
    traces: state.traces,
    async close() {
      for (const timer of state.timers) clearTimeout(timer);
      for (const socket of state.sockets) socket.destroy();
      await Promise.all([closeServer(proxy), closeServer(silent), closeServer(trace)]);
    },
  };
}
