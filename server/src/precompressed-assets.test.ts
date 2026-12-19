import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";

interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

const IMMUTABLE = "public, max-age=31536000, immutable";
const BROTLI_CLIENT = { "Accept-Encoding": "gzip, deflate, br, zstd" };

function rawRequest(baseUrl: string, path: string, headers: Record<string, string>, method = "GET"): Promise<RawResponse> {
  return new Promise((resolveRequest, rejectRequest) => {
    const req = request(`${baseUrl}${path}`, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolveRequest({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on("error", rejectRequest);
    });
    req.on("error", rejectRequest);
    req.end();
  });
}

function varyNames(headers: IncomingHttpHeaders): string[] {
  return String(headers.vary ?? "").split(",").map((name) => name.trim().toLowerCase());
}

describe("precompressed UI assets", () => {
  let root: string;
  let server: Server;
  let baseUrl: string;
  let closeApp: () => Promise<void>;
  const script = Buffer.from(`export const chunk = ${JSON.stringify("videobook ".repeat(2000))};\n`);
  const compressed = brotliCompressSync(script);
  const plainScript = Buffer.from("export const plain = 1;\n");

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-precompressed-"));
    const uiDir = join(root, "ui");
    await mkdir(join(uiDir, "assets"), { recursive: true });
    await writeFile(join(uiDir, "index.html"), "<!doctype html><title>Videobook</title>");
    await writeFile(join(uiDir, "assets", "index-Ab_9.js"), script);
    await writeFile(join(uiDir, "assets", "index-Ab_9.js.br"), compressed);
    await writeFile(join(uiDir, "assets", "plain-Cd-1.js"), plainScript);
    const created = createApp({ ui: true, uiDir, thumbCacheDir: join(root, "thumbs") });
    server = created.app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Failed to bind app");
    baseUrl = `http://127.0.0.1:${address.port}`;
    closeApp = async () => {
      await created.voiceSessions.close();
      await created.mcpHandler.close();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    };
  });

  afterAll(async () => {
    await closeApp();
    await rm(root, { recursive: true, force: true });
  });

  it("serves the brotli file to a client that accepts br, with the asset's type and immutable caching", async () => {
    const res = await rawRequest(baseUrl, "/assets/index-Ab_9.js", BROTLI_CLIENT);
    expect(res.status).toBe(200);
    expect(res.headers["content-encoding"]).toBe("br");
    expect(res.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(res.headers["cache-control"]).toBe(IMMUTABLE);
    expect(res.headers["content-length"]).toBe(String(compressed.byteLength));
    expect(res.headers["accept-ranges"]).toBeUndefined();
    expect(varyNames(res.headers)).toContain("accept-encoding");
    expect(res.body.equals(compressed)).toBe(true);
    expect(brotliDecompressSync(res.body).equals(script)).toBe(true);

    const revalidated = await rawRequest(baseUrl, "/assets/index-Ab_9.js", {
      ...BROTLI_CLIENT,
      "If-None-Match": String(res.headers.etag),
    });
    expect(revalidated.status).toBe(304);

    const head = await rawRequest(baseUrl, "/assets/index-Ab_9.js", BROTLI_CLIENT, "HEAD");
    expect(head.status).toBe(200);
    expect(head.headers["content-encoding"]).toBe("br");
    expect(head.headers["content-length"]).toBe(String(compressed.byteLength));
  });

  it("serves the original bytes to clients without br, to range requests and for assets with no brotli file", async () => {
    const gzipOnly = await rawRequest(baseUrl, "/assets/index-Ab_9.js", { "Accept-Encoding": "gzip, deflate" });
    expect(gzipOnly.status).toBe(200);
    expect(gzipOnly.headers["content-encoding"]).toBeUndefined();
    expect(gzipOnly.headers["cache-control"]).toBe(IMMUTABLE);
    expect(varyNames(gzipOnly.headers)).toContain("accept-encoding");
    expect(gzipOnly.body.equals(script)).toBe(true);

    const refused = await rawRequest(baseUrl, "/assets/index-Ab_9.js", { "Accept-Encoding": "br;q=0, gzip" });
    expect(refused.headers["content-encoding"]).toBeUndefined();
    expect(refused.body.equals(script)).toBe(true);

    const range = await rawRequest(baseUrl, "/assets/index-Ab_9.js", { ...BROTLI_CLIENT, Range: "bytes=0-5" });
    expect(range.status).toBe(206);
    expect(range.headers["content-encoding"]).toBeUndefined();
    expect(range.body.equals(script.subarray(0, 6))).toBe(true);

    const plain = await rawRequest(baseUrl, "/assets/plain-Cd-1.js", BROTLI_CLIENT);
    expect(plain.status).toBe(200);
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(plain.body.equals(plainScript)).toBe(true);

    const missing = await rawRequest(baseUrl, "/assets/missing-Ef2.js", BROTLI_CLIENT);
    expect(missing.status).toBe(404);
    expect(missing.headers["content-encoding"]).toBeUndefined();

    const index = await rawRequest(baseUrl, "/", { ...BROTLI_CLIENT, Accept: "text/html" });
    expect(index.status).toBe(200);
    expect(index.headers["cache-control"]).toBe("no-cache");
    expect(index.body.toString()).toContain("<title>Videobook</title>");
  });
});
