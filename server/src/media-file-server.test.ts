import express from "express";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import type { ArtifactManifestFile, Engine } from "videobook-engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assetMediaUrls } from "./asset-media-projection.js";
import { createApp } from "./app.js";
import { closeEngineForTest, createEngineForTest } from "./engine.js";
import { DEFAULT_THUMBNAIL_WIDTH, MediaFileServer } from "./media-file-server.js";

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe("MediaFileServer", () => {
  let root: string;
  let thumbCacheDir: string;
  let engine: Engine;
  let bookId: string;
  let server: Server;
  let baseUrl: string;
  let mediaFiles: MediaFileServer;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-media-server-"));
    thumbCacheDir = join(root, "thumb-cache");
    engine = createEngineForTest(root);
    bookId = engine.book.get().bookId;
    mediaFiles = new MediaFileServer({ thumbCacheDir });

    const app = express();
    app.get(/^\/files\/([^/]+)\/([^/]+)\/(.+)$/, async (req, res) => {
      const requestedBookId = String(req.params[0]);
      if (requestedBookId !== bookId) {
        res.status(404).json({ error: `Book not found: ${requestedBookId}` });
        return;
      }
      const download = typeof req.query.download === "string" && req.query.download.trim()
        ? req.query.download.trim()
        : null;
      await mediaFiles.sendArtifactFile(req, res, {
        bookId,
        artifactId: String(req.params[1]),
        filename: String(req.params[2]),
        engine,
        downloadName: download,
      });
    });

    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Server failed to bind");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    closeEngineForTest(root, engine);
    await rm(root, { recursive: true, force: true });
  });

  it("streams ranges, serves 304 and HEAD without re-materializing workspace files, and sets Cache-Control", async () => {
    const artifact = unwrap(await engine.artifacts.create({ kind: "video", label: "clip" }));
    const payload = Buffer.alloc(64 * 1024, 0x41);
    payload.write("START", 0);
    payload.write("MID!", 1024);
    payload.write("END!", payload.byteLength - 4);
    unwrap(await engine.files.write(artifact.artifactId, "proxy.mp4", payload));
    unwrap(await engine.files.write(artifact.artifactId, ".detect-scenes-filmstrip.jpg", Buffer.from("dotfile-bytes")));

    const hash = sha256(payload);
    const etag = `"${hash}"`;
    const version = hash.slice(0, 12);
    const manifest = unwrap(await engine.files.manifest(artifact.artifactId, { includeDotfiles: true }));
    const workspaceFile = join(manifest.path, "proxy.mp4");
    const beforeStat = await stat(workspaceFile);

    const full = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/proxy.mp4?v=${version}`);
    expect(full.status).toBe(200);
    expect(full.headers.get("etag")).toBe(etag);
    expect(full.headers.get("accept-ranges")).toBe("bytes");
    expect(full.headers.get("content-length")).toBe(String(payload.byteLength));
    expect(full.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(Buffer.from(await full.arrayBuffer()).equals(payload)).toBe(true);

    const partial = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/proxy.mp4?v=${version}`, {
      headers: { range: "bytes=1024-1027", "if-range": etag },
    });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe(`bytes 1024-1027/${payload.byteLength}`);
    expect(partial.headers.get("content-length")).toBe("4");
    expect(await partial.text()).toBe("MID!");

    const suffix = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/proxy.mp4?v=${version}`, {
      headers: { range: "bytes=-4" },
    });
    expect(suffix.status).toBe(206);
    expect(await suffix.text()).toBe("END!");

    const mismatchIfRange = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/proxy.mp4?v=${version}`, {
      headers: { range: "bytes=0-3", "if-range": '"deadbeef"' },
    });
    expect(mismatchIfRange.status).toBe(200);
    expect(Buffer.from(await mismatchIfRange.arrayBuffer()).equals(payload)).toBe(true);

    const invalidRange = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/proxy.mp4`, {
      headers: { range: `bytes=${payload.byteLength + 10}-` },
    });
    expect(invalidRange.status).toBe(416);
    expect(invalidRange.headers.get("content-range")).toBe(`bytes */${payload.byteLength}`);

    const notModified = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/proxy.mp4?v=${version}`, {
      headers: { "if-none-match": etag },
    });
    expect(notModified.status).toBe(304);
    expect(await notModified.text()).toBe("");

    const headResponse = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/proxy.mp4?v=${version}`, {
      method: "HEAD",
    });
    expect(headResponse.status).toBe(200);
    expect(headResponse.headers.get("content-length")).toBe(String(payload.byteLength));
    expect(await headResponse.text()).toBe("");

    const afterStat = await stat(workspaceFile);
    expect(afterStat.ino).toBe(beforeStat.ino);
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);

    const unversioned = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/proxy.mp4`);
    expect(unversioned.status).toBe(200);
    expect(unversioned.headers.get("cache-control")).toBe("private, no-cache");

    const mismatchedVersion = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/proxy.mp4?v=000000000000`);
    expect(mismatchedVersion.status).toBe(200);
    expect(mismatchedVersion.headers.get("cache-control")).toBe("private, no-cache");

    const download = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/proxy.mp4?v=${version}&download=clip.mp4`);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toBe('attachment; filename="clip.mp4"');
    expect(download.headers.get("cache-control")).toBe("private, no-cache");

    const dotfile = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/.detect-scenes-filmstrip.jpg`);
    expect(dotfile.status).toBe(200);
    expect(await dotfile.text()).toBe("dotfile-bytes");

    const missing = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/missing.mp4`);
    expect(missing.status).toBe(404);

    const traversal = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/..%2Fescape.mp4`);
    expect(traversal.status).toBe(400);
  });

  it("recovers after workspace eviction and invalidates cache when the file changes", async () => {
    const artifact = unwrap(await engine.artifacts.create({ kind: "image", label: "mutable" }));
    const first = Buffer.from("first-version-bytes");
    unwrap(await engine.files.write(artifact.artifactId, "original.txt", first));
    const firstVersion = sha256(first).slice(0, 12);

    const initial = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/original.txt?v=${firstVersion}`);
    expect(initial.status).toBe(200);
    expect(await initial.text()).toBe("first-version-bytes");
    expect(initial.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");

    unwrap(await engine.workspaces.evict(artifact.artifactId));
    const afterEvict = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/original.txt?v=${firstVersion}`);
    expect(afterEvict.status).toBe(200);
    expect(await afterEvict.text()).toBe("first-version-bytes");

    const second = Buffer.from("second-version-updated");
    unwrap(await engine.files.write(artifact.artifactId, "original.txt", second));
    const secondHash = sha256(second);

    const staleVersion = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/original.txt?v=${firstVersion}`);
    expect(staleVersion.status).toBe(200);
    expect(await staleVersion.text()).toBe("second-version-updated");
    expect(staleVersion.headers.get("etag")).toBe(`"${secondHash}"`);
    expect(staleVersion.headers.get("cache-control")).toBe("private, no-cache");

    const freshVersion = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/original.txt?v=${secondHash.slice(0, 12)}`);
    expect(freshVersion.status).toBe(200);
    expect(freshVersion.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
  });

  it("resizes and disk-caches thumbnails with WebP negotiation, and falls back for non-images", async () => {
    const artifact = unwrap(await engine.artifacts.create({ kind: "image", label: "large-photo" }));
    const width = 1800;
    const height = 1200;
    const raw = Buffer.alloc(width * height * 3);
    for (let i = 0; i < raw.length; i += 3) {
      raw[i] = (i * 7) & 255;
      raw[i + 1] = (i * 13) & 255;
      raw[i + 2] = (i * 29) & 255;
    }
    const largePng = await sharp(raw, { raw: { width, height, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
    unwrap(await engine.files.write(artifact.artifactId, "original.png", largePng));
    unwrap(await engine.files.write(artifact.artifactId, "corrupt.jpg", Buffer.from("fake-thumb")));

    const hash = sha256(largePng);
    const version = hash.slice(0, 12);

    const [webpA, webpB] = await Promise.all([
      fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/original.png?v=${version}&w=${DEFAULT_THUMBNAIL_WIDTH}`, {
        headers: { accept: "image/avif,image/webp,image/png,*/*" },
      }),
      fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/original.png?v=${version}&w=${DEFAULT_THUMBNAIL_WIDTH}`, {
        headers: { accept: "image/avif,image/webp,image/png,*/*" },
      }),
    ]);
    expect(webpA.status).toBe(200);
    expect(webpB.status).toBe(200);
    expect(webpA.headers.get("content-type")).toContain("image/webp");
    expect(webpA.headers.get("vary")).toMatch(/accept/i);
    expect(webpA.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(webpA.headers.get("etag")).toBe(`"${hash}-w${DEFAULT_THUMBNAIL_WIDTH}-webp"`);
    const webpBytes = Buffer.from(await webpA.arrayBuffer());
    expect(Buffer.from(await webpB.arrayBuffer()).equals(webpBytes)).toBe(true);
    expect(webpBytes.byteLength).toBeLessThan(largePng.byteLength / 10);
    const webpMeta = await sharp(webpBytes).metadata();
    expect(webpMeta.format).toBe("webp");
    expect(webpMeta.width).toBe(DEFAULT_THUMBNAIL_WIDTH);
    expect(webpMeta.height).toBe(Math.round((height * DEFAULT_THUMBNAIL_WIDTH) / width));

    const cachedThumbPath = join(thumbCacheDir, hash.slice(0, 2), `${hash}-w${DEFAULT_THUMBNAIL_WIDTH}.webp`);
    const cachedBeforeRestart = await stat(cachedThumbPath);
    expect(cachedBeforeRestart.size).toBe(webpBytes.byteLength);

    mediaFiles = new MediaFileServer({ thumbCacheDir });
    const afterRestart = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/original.png?v=${version}&w=${DEFAULT_THUMBNAIL_WIDTH}`, {
      headers: { accept: "image/webp" },
    });
    expect(afterRestart.status).toBe(200);
    expect(Buffer.from(await afterRestart.arrayBuffer()).equals(webpBytes)).toBe(true);
    expect((await stat(cachedThumbPath)).ino).toBe(cachedBeforeRestart.ino);

    const webp304 = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/original.png?v=${version}&w=${DEFAULT_THUMBNAIL_WIDTH}`, {
      headers: {
        accept: "image/webp",
        "if-none-match": `"${hash}-w${DEFAULT_THUMBNAIL_WIDTH}-webp"`,
      },
    });
    expect(webp304.status).toBe(304);

    const pngThumb = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/original.png?v=${version}&w=320`, {
      headers: { accept: "*/*" },
    });
    expect(pngThumb.status).toBe(200);
    expect(pngThumb.headers.get("content-type")).toContain("image/png");
    expect(pngThumb.headers.get("etag")).toBe(`"${hash}-w320-png"`);
    expect((await sharp(Buffer.from(await pngThumb.arrayBuffer())).metadata()).width).toBe(320);

    const fullOriginal = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/original.png?v=${version}`, {
      headers: { accept: "image/webp" },
    });
    expect(fullOriginal.status).toBe(200);
    expect(fullOriginal.headers.get("content-type")).toContain("image/png");
    expect(Buffer.from(await fullOriginal.arrayBuffer()).equals(largePng)).toBe(true);

    const unsupportedWidth = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/original.png?v=${version}&w=9999`, {
      headers: { accept: "image/webp" },
    });
    expect(unsupportedWidth.status).toBe(200);
    expect(Buffer.from(await unsupportedWidth.arrayBuffer()).equals(largePng)).toBe(true);

    const downloadWithWidth = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/original.png?w=320&download=full.png`, {
      headers: { accept: "image/webp" },
    });
    expect(downloadWithWidth.status).toBe(200);
    expect(Buffer.from(await downloadWithWidth.arrayBuffer()).equals(largePng)).toBe(true);

    const corrupt = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/corrupt.jpg?w=640`, {
      headers: { accept: "image/webp" },
    });
    expect(corrupt.status).toBe(200);
    expect(await corrupt.text()).toBe("fake-thumb");
  });

  it("still serves a non-forgotten file when a sibling object in the same artifact was force-forgotten", async () => {
    const artifact = unwrap(await engine.artifacts.create({ kind: "video", label: "partial-forget" }));
    const kept = Buffer.from("kept-bytes");
    const forgotten = Buffer.from("forgotten-sibling-bytes");
    unwrap(await engine.files.write(artifact.artifactId, "kept.txt", kept));
    unwrap(await engine.files.write(artifact.artifactId, "gone.txt", forgotten));
    unwrap(await engine.storage.deleteObject(sha256(forgotten), { force: true }));
    unwrap(await engine.workspaces.evict(artifact.artifactId));

    const keptRes = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/kept.txt`);
    expect(keptRes.status).toBe(200);
    expect(await keptRes.text()).toBe("kept-bytes");

    const goneRes = await fetch(`${baseUrl}/files/${bookId}/${artifact.artifactId}/gone.txt`);
    expect(goneRes.status).toBe(400);
  });
});

describe("assetMediaUrls", () => {
  const file = (name: string, hashChar: string): ArtifactManifestFile => ({
    name,
    sizeBytes: 100,
    extension: name.slice(name.lastIndexOf(".")),
    objectHash: hashChar.repeat(64),
  });

  it("uses per-file content hashes so sidecars do not invalidate media_url and adds thumbnail widths only to raster thumbnails", () => {
    const video = file("original.mp4", "a");
    const proxy = file("proxy.mp4", "b");
    const poster = file("original.jpg", "c");
    const transcript = file("elevenlabs.json", "d");

    const beforeSidecars = assetMediaUrls({
      bookId: "book-1",
      artifact: { artifactId: "art-1", kind: "video" },
      files: [video, proxy, poster],
      mediaFile: video,
      proxyFile: proxy,
    });
    const afterSidecars = assetMediaUrls({
      bookId: "book-1",
      artifact: { artifactId: "art-1", kind: "video" },
      files: [video, proxy, poster, transcript],
      mediaFile: video,
      proxyFile: proxy,
    });

    expect(beforeSidecars).toEqual({
      media_url: `/files/book-1/art-1/proxy.mp4?v=${"b".repeat(12)}`,
      thumbnail_url: `/files/book-1/art-1/original.jpg?v=${"c".repeat(12)}&w=${DEFAULT_THUMBNAIL_WIDTH}`,
    });
    expect(afterSidecars).toEqual(beforeSidecars);

    const png = file("original.png", "e");
    expect(assetMediaUrls({
      bookId: "book-1",
      artifact: { artifactId: "art-2", kind: "image" },
      files: [png],
      mediaFile: png,
      proxyFile: null,
    })).toEqual({
      media_url: `/files/book-1/art-2/original.png?v=${"e".repeat(12)}`,
      thumbnail_url: `/files/book-1/art-2/original.png?v=${"e".repeat(12)}&w=${DEFAULT_THUMBNAIL_WIDTH}`,
    });

    const gif = file("original.gif", "f");
    expect(assetMediaUrls({
      bookId: "book-1",
      artifact: { artifactId: "art-3", kind: "image" },
      files: [gif],
      mediaFile: gif,
      proxyFile: null,
    })).toEqual({
      media_url: `/files/book-1/art-3/original.gif?v=${"f".repeat(12)}`,
      thumbnail_url: `/files/book-1/art-3/original.gif?v=${"f".repeat(12)}`,
    });
  });
});

describe("archive static cache headers", () => {
  let archiveRoot: string;
  let previousArchiveDir: string | undefined;
  let appServer: Server;
  let closeApp: () => Promise<void>;
  let appBaseUrl: string;

  beforeAll(async () => {
    archiveRoot = await mkdtemp(join(tmpdir(), "videobook-archive-cache-"));
    previousArchiveDir = process.env.VIDEOBOOK_ARCHIVE_DIR;
    process.env.VIDEOBOOK_ARCHIVE_DIR = archiveRoot;
    const sha = "a".repeat(64);
    await mkdir(join(archiveRoot, "clips", sha), { recursive: true });
    await writeFile(join(archiveRoot, "clips", sha, "original.mp4"), "clip-bytes");
    await writeFile(join(archiveRoot, "index.json"), "{}");
    const created = createApp({ ui: false, thumbCacheDir: join(archiveRoot, "thumbs") });
    appServer = created.app.listen(0, "127.0.0.1");
    await once(appServer, "listening");
    const address = appServer.address();
    if (!address || typeof address === "string") throw new Error("Failed to bind app");
    appBaseUrl = `http://127.0.0.1:${address.port}`;
    closeApp = async () => {
      await created.voiceSessions.close();
      await created.mcpHandler.close();
      await new Promise<void>((resolveClose) => appServer.close(() => resolveClose()));
    };
  });

  afterAll(async () => {
    await closeApp();
    if (previousArchiveDir === undefined) delete process.env.VIDEOBOOK_ARCHIVE_DIR;
    else process.env.VIDEOBOOK_ARCHIVE_DIR = previousArchiveDir;
    await rm(archiveRoot, { recursive: true, force: true });
  });

  it("marks content-addressed archive clips immutable and keeps index files revalidated", async () => {
    const clipRes = await fetch(`${appBaseUrl}/archive-files/clips/${"a".repeat(64)}/original.mp4`);
    expect(clipRes.status).toBe(200);
    expect(clipRes.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");

    const indexRes = await fetch(`${appBaseUrl}/archive-files/index.json`);
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get("cache-control")).toBe("private, no-cache");
  });
});
