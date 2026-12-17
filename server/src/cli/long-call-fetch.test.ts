import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { longCallFetch } from "./long-call-fetch.js";
import { testBudget } from "../test-budget.js";

const LATE_HEADERS_MS = 1_200;
const STREAM_GAP_MS = 300;

async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function echo(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await bodyOf(request);
  response.writeHead(200, { "content-type": "application/json", "x-answer": "yes" });
  response.end(JSON.stringify({ method: request.method, marker: request.headers["x-marker"], contentType: request.headers["content-type"], body }));
}

async function late(request: IncomingMessage, response: ServerResponse): Promise<void> {
  await bodyOf(request);
  await delay(LATE_HEADERS_MS);
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ waited: LATE_HEADERS_MS }));
}

async function stream(response: ServerResponse): Promise<void> {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.write("data: one\n\n");
  await delay(STREAM_GAP_MS);
  response.end("data: two\n\n");
}

function route(request: IncomingMessage, response: ServerResponse): void {
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  if (path === "/echo") void echo(request, response);
  else if (path === "/late") void late(request, response);
  else if (path === "/stream") void stream(response);
  else if (path === "/empty") response.writeHead(204).end();
  else if (path === "/cookies") response.writeHead(200, { "set-cookie": ["a=1", "b=2"] }).end("ok");
  else if (path === "/hang") request.resume();
  else response.writeHead(404, { "content-type": "text/plain" }).end("nothing here");
}

describe("longCallFetch", () => {
  let server: Server;
  let base = "";

  beforeAll(async () => {
    server = createServer(route);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("sends the method, headers and body and returns the status, headers and body", async () => {
    const response = await longCallFetch(`${base}/echo`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-marker": "relay" },
      body: JSON.stringify({ tool: "wait_for_asset_ready" }),
    });
    expect(response.status).toBe(200);
    expect(response.ok).toBe(true);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("x-answer")).toBe("yes");
    expect(await response.json()).toEqual({ method: "POST", marker: "relay", contentType: "application/json", body: '{"tool":"wait_for_asset_ready"}' });
  });

  it("accepts a URL object and Headers, and sends bytes as they are", async () => {
    const response = await longCallFetch(new URL(`${base}/echo`), { method: "PUT", headers: new Headers({ "x-marker": "bytes" }), body: new TextEncoder().encode("héllo") });
    expect(await response.json()).toMatchObject({ method: "PUT", marker: "bytes", body: "héllo" });
  });

  it("waits for a response whose headers come late", async () => {
    const begun = Date.now();
    const response = await longCallFetch(`${base}/late`, { method: "POST", body: "{}" });
    expect(Date.now() - begun).toBeGreaterThanOrEqual(LATE_HEADERS_MS - 50);
    expect(await response.json()).toEqual({ waited: LATE_HEADERS_MS });
  }, testBudget(30_000));

  it("hands over a streamed body as it arrives", async () => {
    const response = await longCallFetch(`${base}/stream`);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    const firstAt = Date.now();
    expect(decoder.decode(first.value)).toBe("data: one\n\n");
    const second = await reader.read();
    expect(Date.now() - firstAt).toBeGreaterThanOrEqual(STREAM_GAP_MS - 100);
    expect(decoder.decode(second.value)).toBe("data: two\n\n");
    expect((await reader.read()).done).toBe(true);
  }, testBudget(30_000));

  it("keeps a refusal's status and text, and repeated headers", async () => {
    const missing = await longCallFetch(`${base}/nowhere`);
    expect(missing.status).toBe(404);
    expect(missing.ok).toBe(false);
    expect(await missing.text()).toBe("nothing here");
    const cookies = await longCallFetch(`${base}/cookies`);
    expect(cookies.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
  });

  it("returns a response without a body for 204", async () => {
    const response = await longCallFetch(`${base}/empty`);
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  it("rejects with an AbortError when the caller gives up before the headers", async () => {
    const controller = new AbortController();
    const pending = longCallFetch(`${base}/hang`, { signal: controller.signal });
    await delay(150);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  }, testBudget(30_000));

  it("rejects when nothing listens, and when the body is not text or bytes", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    await expect(longCallFetch(`http://127.0.0.1:${port}/echo`)).rejects.toMatchObject({ code: "ECONNREFUSED" });
    await expect(longCallFetch(`${base}/echo`, { method: "POST", body: new URLSearchParams({ a: "1" }) })).rejects.toThrow("text or bytes only");
  });
});
