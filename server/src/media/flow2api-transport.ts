import { once } from "node:events";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";

function responseHeaders(message: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  return headers;
}

async function readBody(message: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of message) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks);
}

async function send(request: Request, body: Buffer): Promise<Response> {
  const url = new URL(request.url);
  const outgoing = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
    method: request.method,
    headers: { ...Object.fromEntries(request.headers), "content-length": String(body.length) },
    signal: request.signal,
    agent: false,
  });
  outgoing.end(body);
  const [message] = await once(outgoing, "response") as [IncomingMessage];
  const bytes = await readBody(message);
  return new Response(bytes.length > 0 ? new Uint8Array(bytes) : null, {
    status: message.statusCode ?? 502,
    statusText: message.statusMessage ?? "",
    headers: responseHeaders(message),
  });
}

export async function flow2apiTransport(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const body = Buffer.from(await request.arrayBuffer());
  try {
    return await send(request, body);
  } catch (error) {
    if (request.signal.aborted) throw request.signal.reason;
    throw error;
  }
}
