import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import type { FetchLike } from "@modelcontextprotocol/client";

const BODILESS_STATUSES: ReadonlySet<number> = new Set([101, 204, 205, 304]);

function requestBody(body: RequestInit["body"]): string | Uint8Array | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string" || body instanceof Uint8Array) return body;
  throw new TypeError("longCallFetch sends text or bytes only");
}

function headerValues(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function responseHeaders(incoming: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    for (const item of headerValues(value)) headers.append(name, item);
  }
  return headers;
}

function responseOf(incoming: IncomingMessage, method: string): Response {
  const status = incoming.statusCode ?? 0;
  const init = { status, statusText: incoming.statusMessage ?? "", headers: responseHeaders(incoming) };
  if (method === "HEAD" || BODILESS_STATUSES.has(status)) {
    incoming.resume();
    return new Response(null, init);
  }
  return new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>, init);
}

export const longCallFetch: FetchLike = (url, init) => new Promise<Response>((resolve, reject) => {
  const target = new URL(url);
  const method = init?.method ?? "GET";
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  try {
    const body = requestBody(init?.body);
    const outgoing = send(target, {
      method,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      agent: false,
      ...(init?.signal ? { signal: init.signal } : {}),
    }, (incoming) => {
      try {
        resolve(responseOf(incoming, method));
      } catch (error) {
        incoming.destroy();
        reject(error);
      }
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  } catch (error) {
    reject(error);
  }
});
