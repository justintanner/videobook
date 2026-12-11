import type { Request, Response } from "express";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { extname, join } from "node:path";
import sharp from "sharp";
import { v7 as uuidv7 } from "uuid";
import type { Engine, EngineError, Result } from "videobook-engine";
import { parseHttpByteRange } from "./http-byte-range.js";

const MANIFEST_CACHE_LIMIT = 512;
const FAILED_THUMB_CACHE_LIMIT = 512;
const MAX_THUMBNAIL_CONCURRENCY = 4;
export const DEFAULT_THUMBNAIL_WIDTH = 640;
const ALLOWED_THUMBNAIL_WIDTHS: ReadonlySet<number> = new Set([320, DEFAULT_THUMBNAIL_WIDTH]);
const RESIZABLE_IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|avif)$/iu;
const HASH_PREFIX_RE = /^[0-9a-f]{12,64}$/iu;

type ThumbnailFormat = "webp" | "jpeg" | "png";

interface IndexedArtifactFile {
  name: string;
  sizeBytes: number;
  objectHash: string;
}

interface CachedArtifactManifest {
  head: string;
  workspacePath: string;
  files: Map<string, IndexedArtifactFile>;
}

interface ResolvedDiskFile {
  kind: "disk";
  filePath: string;
  name: string;
  sizeBytes: number;
  objectHash: string;
}

interface ResolvedBufferFile {
  kind: "buffer";
  bytes: Buffer;
  name: string;
  objectHash: string;
}

type ResolvedArtifactFile = ResolvedDiskFile | ResolvedBufferFile;

type ResolveOutcome =
  | { ok: true; file: ResolvedArtifactFile }
  | { ok: false; status: 400 | 404; message: string };

type CachedThumbnail =
  | { kind: "disk"; filePath: string; sizeBytes: number; format: ThumbnailFormat }
  | { kind: "buffer"; bytes: Buffer; sizeBytes: number; format: ThumbnailFormat };

export interface MediaFileServerOptions {
  thumbCacheDir?: string;
}

export interface ArtifactMediaRequest {
  bookId: string;
  artifactId: string;
  filename: string;
  engine: Engine;
  downloadName: string | null;
}

function defaultThumbCacheDir(): string {
  if (process.env.NODE_ENV === "test") {
    return join(tmpdir(), "videobook-thumb-cache");
  }
  return join(homedir(), ".cache", "videobook", "thumbs");
}

function normalizeArtifactFilename(input: string): string | null {
  const normalized = input.replaceAll("\\", "/").replace(/^\.\/+/, "");
  if (
    normalized.length === 0
    || normalized.includes("\0")
    || normalized.startsWith("/")
    || normalized.split("/").some((segment) => segment === ".." || !segment)
  ) {
    return null;
  }
  return normalized;
}

function requestedThumbnailWidth(raw: unknown): number | null {
  if (typeof raw !== "string" || !/^\d+$/u.test(raw)) return null;
  const parsed = Number(raw);
  return ALLOWED_THUMBNAIL_WIDTHS.has(parsed) ? parsed : null;
}

function thumbnailFormatFor(req: Request, filename: string): ThumbnailFormat {
  const accept = req.get("accept") ?? "";
  if (/\bimage\/webp\b/iu.test(accept)) return "webp";
  return extname(filename).toLowerCase() === ".png" ? "png" : "jpeg";
}

function versionMatchesHash(version: unknown, objectHash: string): boolean {
  if (typeof version !== "string" || !HASH_PREFIX_RE.test(version)) return false;
  return objectHash.startsWith(version.toLowerCase());
}

function normalizeEtagToken(token: string): string {
  const trimmed = token.trim();
  return trimmed.startsWith("W/") ? trimmed.slice(2) : trimmed;
}

function ifNoneMatchMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const target = normalizeEtagToken(etag);
  return header.split(",").some((candidate) => normalizeEtagToken(candidate) === target);
}

function isNotModified(req: Request, etag: string): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  return ifNoneMatchMatches(req.get("if-none-match"), etag);
}

function cacheControlFor(req: Request, objectHash: string, downloadName: string | null): string {
  if (!downloadName && versionMatchesHash(req.query.v, objectHash)) {
    return "private, max-age=31536000, immutable";
  }
  return "private, no-cache";
}

async function fileSizeIfPresent(filePath: string): Promise<number | null> {
  try {
    const info = await stat(filePath);
    return info.isFile() ? info.size : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return null;
    throw error;
  }
}

async function streamFileSlice(
  res: Response,
  filePath: string,
  start: number,
  end: number,
): Promise<void> {
  await new Promise<void>((resolveStream) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolveStream();
    };
    const stream = createReadStream(filePath, { start, end });
    const abort = () => {
      if (!stream.destroyed) stream.destroy();
      done();
    };
    res.once("close", abort);
    res.once("finish", done);
    stream.once("error", (error) => {
      if (!res.headersSent) {
        res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
      } else if (!res.destroyed) {
        res.destroy(error);
      }
      done();
    });
    stream.pipe(res);
  });
}

function createConcurrencyGate(limit: number): <T>(work: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiters: Array<() => void> = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (active >= limit) {
      await new Promise<void>((resolveWait) => {
        waiters.push(resolveWait);
      });
    }
    active += 1;
    try {
      return await work();
    } finally {
      active -= 1;
      const next = waiters.shift();
      if (next) next();
    }
  };
}

function rememberBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) return;
    map.delete(oldest);
  }
}

function rememberBoundedSet<V>(set: Set<V>, value: V, limit: number): void {
  set.delete(value);
  set.add(value);
  while (set.size > limit) {
    const oldest = set.values().next().value;
    if (oldest === undefined) return;
    set.delete(oldest);
  }
}

async function encodeThumbnail(
  source: string | Buffer,
  width: number,
  format: ThumbnailFormat,
): Promise<Buffer> {
  const pipeline = sharp(source)
    .rotate()
    .resize(width, width, { fit: "inside", withoutEnlargement: true });
  if (format === "webp") return pipeline.webp({ quality: 80 }).toBuffer();
  if (format === "png") return pipeline.png({ compressionLevel: 8 }).toBuffer();
  return pipeline.jpeg({ quality: 82, progressive: true }).toBuffer();
}

async function writeAtomicFile(destination: string, data: Buffer): Promise<void> {
  await mkdir(join(destination, ".."), { recursive: true });
  const tempPath = `${destination}.${uuidv7()}.tmp`;
  try {
    await writeFile(tempPath, data, { flag: "wx" });
    try {
      await rename(tempPath, destination);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== "EEXIST") throw error;
    }
  } finally {
    await rm(tempPath, { force: true }).catch(() => undefined);
  }
}

async function sendFilePayload(
  req: Request,
  res: Response,
  payload: {
    contentType: string;
    etag: string;
    cacheControl: string;
    downloadName: string | null;
    varyAccept: boolean;
    sizeBytes: number;
    filePath?: string;
    bytes?: Buffer;
  },
): Promise<void> {
  res.type(payload.contentType);
  if (payload.downloadName) res.attachment(payload.downloadName);
  if (payload.varyAccept) res.vary("Accept");
  res.setHeader("Cache-Control", payload.cacheControl);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("ETag", payload.etag);
  if (isNotModified(req, payload.etag)) {
    res.status(304).end();
    return;
  }
  const rangeHeader = req.headers.range;
  const ifRange = req.get("If-Range");
  if (req.method === "HEAD") {
    res.setHeader("Content-Length", String(payload.sizeBytes));
    res.status(200).end();
    return;
  }
  if (!rangeHeader || (ifRange !== undefined && ifRange !== payload.etag)) {
    res.setHeader("Content-Length", String(payload.sizeBytes));
    if (payload.bytes !== undefined) {
      res.send(payload.bytes);
      return;
    }
    if (payload.sizeBytes === 0) {
      res.status(200).end();
      return;
    }
    await streamFileSlice(res, payload.filePath!, 0, payload.sizeBytes - 1);
    return;
  }
  const range = parseHttpByteRange(rangeHeader, payload.sizeBytes);
  if (!range.ok) {
    res.setHeader("Content-Range", `bytes */${payload.sizeBytes}`);
    res.sendStatus(416);
    return;
  }
  const length = range.end - range.start + 1;
  res.status(206);
  res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${payload.sizeBytes}`);
  res.setHeader("Content-Length", String(length));
  if (payload.bytes !== undefined) {
    res.send(payload.bytes.subarray(range.start, range.end + 1));
    return;
  }
  await streamFileSlice(res, payload.filePath!, range.start, range.end);
}

export class MediaFileServer {
  private readonly thumbCacheDir: string;
  private readonly manifests = new Map<string, CachedArtifactManifest>();
  private readonly inflightManifests = new Map<string, Promise<Result<CachedArtifactManifest, EngineError>>>();
  private readonly inflightThumbs = new Map<string, Promise<CachedThumbnail | null>>();
  private readonly unresizableHashes = new Set<string>();
  private readonly runThumbWork = createConcurrencyGate(MAX_THUMBNAIL_CONCURRENCY);

  constructor(options: MediaFileServerOptions = {}) {
    this.thumbCacheDir = options.thumbCacheDir ?? defaultThumbCacheDir();
  }

  async sendArtifactFile(req: Request, res: Response, target: ArtifactMediaRequest): Promise<void> {
    const normalizedName = normalizeArtifactFilename(target.filename);
    if (!normalizedName) {
      res.status(400).json({ error: `Invalid artifact file path: ${target.filename}` });
      return;
    }
    const thumbWidth = target.downloadName ? null : requestedThumbnailWidth(req.query.w);
    const wantsThumb = thumbWidth !== null && RESIZABLE_IMAGE_EXT_RE.test(normalizedName);
    const thumbFormat = wantsThumb ? thumbnailFormatFor(req, normalizedName) : null;

    const resolved = await this.resolveFile(
      target.bookId,
      target.engine,
      target.artifactId,
      normalizedName,
      req,
      wantsThumb && thumbWidth !== null && thumbFormat !== null
        ? { width: thumbWidth, format: thumbFormat }
        : null,
    );
    if (!resolved.ok) {
      res.status(resolved.status).json({ error: resolved.message });
      return;
    }

    const { file } = resolved;
    const cacheControl = cacheControlFor(req, file.objectHash, target.downloadName);

    if (wantsThumb && thumbWidth !== null && thumbFormat !== null) {
      const thumbEtag = `"${file.objectHash}-w${thumbWidth}-${thumbFormat}"`;
      res.type(thumbFormat);
      res.vary("Accept");
      res.setHeader("Cache-Control", cacheControl);
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("ETag", thumbEtag);
      if (isNotModified(req, thumbEtag)) {
        res.status(304).end();
        return;
      }
      const thumb = await this.ensureThumbnail(file, thumbWidth, thumbFormat);
      if (res.destroyed) return;
      if (thumb) {
        await sendFilePayload(req, res, {
          contentType: thumb.format,
          etag: thumbEtag,
          cacheControl,
          downloadName: null,
          varyAccept: true,
          sizeBytes: thumb.sizeBytes,
          ...(thumb.kind === "disk" ? { filePath: thumb.filePath } : { bytes: thumb.bytes }),
        });
        return;
      }
    }

    const etag = `"${file.objectHash}"`;
    if (file.kind === "buffer") {
      await sendFilePayload(req, res, {
        contentType: file.name,
        etag,
        cacheControl,
        downloadName: target.downloadName,
        varyAccept: false,
        sizeBytes: file.bytes.byteLength,
        bytes: file.bytes,
      });
      return;
    }

    await sendFilePayload(req, res, {
      contentType: file.name,
      etag,
      cacheControl,
      downloadName: target.downloadName,
      varyAccept: false,
      sizeBytes: file.sizeBytes,
      filePath: file.filePath,
    });
  }

  private async resolveFile(
    bookId: string,
    engine: Engine,
    artifactId: string,
    normalizedName: string,
    req: Request,
    thumb: { width: number; format: ThumbnailFormat } | null,
  ): Promise<ResolveOutcome> {
    const cacheKey = `${bookId}\0${artifactId}`;
    const head = engine.head;
    const cached = this.manifests.get(cacheKey);

    if (cached && cached.head === head) {
      const entry = cached.files.get(normalizedName);
      if (!entry) return { ok: false, status: 404, message: `File not found: ${normalizedName}` };
      const filePath = join(cached.workspacePath, ...entry.name.split("/"));
      const expectedEtag = thumb
        ? `"${entry.objectHash}-w${thumb.width}-${thumb.format}"`
        : `"${entry.objectHash}"`;
      if (isNotModified(req, expectedEtag)) {
        return {
          ok: true,
          file: {
            kind: "disk",
            filePath,
            name: entry.name,
            sizeBytes: entry.sizeBytes,
            objectHash: entry.objectHash,
          },
        };
      }
      const diskSize = await fileSizeIfPresent(filePath);
      if (diskSize === entry.sizeBytes) {
        return {
          ok: true,
          file: {
            kind: "disk",
            filePath,
            name: entry.name,
            sizeBytes: entry.sizeBytes,
            objectHash: entry.objectHash,
          },
        };
      }
      this.manifests.delete(cacheKey);
    }

    const loaded = await this.loadManifest(bookId, engine, artifactId);
    if (!loaded.ok) {
      if (loaded.error.code === "OBJECT_UNAVAILABLE") {
        return this.readFileFallback(engine, artifactId, normalizedName);
      }
      return {
        ok: false,
        status: loaded.error.code === "NOT_FOUND" ? 404 : 400,
        message: loaded.error.message,
      };
    }

    const entry = loaded.value.files.get(normalizedName);
    if (!entry) return { ok: false, status: 404, message: `File not found: ${normalizedName}` };
    const filePath = join(loaded.value.workspacePath, ...entry.name.split("/"));
    const diskSize = await fileSizeIfPresent(filePath);
    if (diskSize !== entry.sizeBytes) {
      this.manifests.delete(cacheKey);
      return this.readFileFallback(engine, artifactId, normalizedName);
    }
    return {
      ok: true,
      file: {
        kind: "disk",
        filePath,
        name: entry.name,
        sizeBytes: entry.sizeBytes,
        objectHash: entry.objectHash,
      },
    };
  }

  private async readFileFallback(
    engine: Engine,
    artifactId: string,
    normalizedName: string,
  ): Promise<ResolveOutcome> {
    const read = await engine.files.read(artifactId, normalizedName);
    if (!read.ok) {
      return {
        ok: false,
        status: read.error.code === "NOT_FOUND" ? 404 : 400,
        message: read.error.message,
      };
    }
    const objectHash = createHash("sha256").update(read.value).digest("hex");
    return {
      ok: true,
      file: {
        kind: "buffer",
        bytes: read.value,
        name: normalizedName,
        objectHash,
      },
    };
  }

  private async loadManifest(
    bookId: string,
    engine: Engine,
    artifactId: string,
  ): Promise<Result<CachedArtifactManifest, EngineError>> {
    const headBefore = engine.head;
    const inflightKey = `${bookId}\0${artifactId}\0${headBefore}`;
    const existing = this.inflightManifests.get(inflightKey);
    if (existing) return existing;

    const pending = (async (): Promise<Result<CachedArtifactManifest, EngineError>> => {
      const manifest = await engine.files.manifest(artifactId, { includeDotfiles: true });
      if (!manifest.ok) return manifest;
      const files = new Map<string, IndexedArtifactFile>();
      for (const file of manifest.value.files) {
        files.set(file.name, {
          name: file.name,
          sizeBytes: file.sizeBytes,
          objectHash: file.objectHash,
        });
      }
      const indexed: CachedArtifactManifest = {
        head: headBefore,
        workspacePath: manifest.value.path,
        files,
      };
      if (engine.head === headBefore) {
        rememberBounded(this.manifests, `${bookId}\0${artifactId}`, indexed, MANIFEST_CACHE_LIMIT);
      }
      return { ok: true, value: indexed };
    })();

    this.inflightManifests.set(inflightKey, pending);
    try {
      return await pending;
    } finally {
      if (this.inflightManifests.get(inflightKey) === pending) {
        this.inflightManifests.delete(inflightKey);
      }
    }
  }

  private thumbPath(objectHash: string, width: number, format: ThumbnailFormat): string {
    const extension = format === "jpeg" ? "jpg" : format;
    return join(this.thumbCacheDir, objectHash.slice(0, 2), `${objectHash}-w${width}.${extension}`);
  }

  private async ensureThumbnail(
    file: ResolvedArtifactFile,
    width: number,
    format: ThumbnailFormat,
  ): Promise<CachedThumbnail | null> {
    if (this.unresizableHashes.has(file.objectHash)) return null;
    const cachePath = this.thumbPath(file.objectHash, width, format);
    const cachedSize = await fileSizeIfPresent(cachePath).catch(() => null);
    if (cachedSize !== null && cachedSize > 0) {
      return { kind: "disk", filePath: cachePath, sizeBytes: cachedSize, format };
    }
    const inflightKey = `${file.objectHash}:w${width}:${format}`;
    const existing = this.inflightThumbs.get(inflightKey);
    if (existing) return existing;

    const pending = this.runThumbWork(async (): Promise<CachedThumbnail | null> => {
      const rechecked = await fileSizeIfPresent(cachePath).catch(() => null);
      if (rechecked !== null && rechecked > 0) {
        return { kind: "disk", filePath: cachePath, sizeBytes: rechecked, format };
      }
      let encoded: Buffer;
      try {
        const source = file.kind === "disk" ? file.filePath : file.bytes;
        encoded = await encodeThumbnail(source, width, format);
      } catch {
        rememberBoundedSet(this.unresizableHashes, file.objectHash, FAILED_THUMB_CACHE_LIMIT);
        return null;
      }
      if (encoded.byteLength === 0) return null;
      try {
        await writeAtomicFile(cachePath, encoded);
        return { kind: "disk", filePath: cachePath, sizeBytes: encoded.byteLength, format };
      } catch {
        return { kind: "buffer", bytes: encoded, sizeBytes: encoded.byteLength, format };
      }
    });

    this.inflightThumbs.set(inflightKey, pending);
    try {
      return await pending;
    } finally {
      if (this.inflightThumbs.get(inflightKey) === pending) {
        this.inflightThumbs.delete(inflightKey);
      }
    }
  }
}
