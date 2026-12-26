import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { toNodeHandler } from "@modelcontextprotocol/node";
import type { McpHttpHandler } from "@modelcontextprotocol/server";
import { SCHEMA_VERSION } from "videobook-engine";
import { localArchiveDir } from "./archive-store.js";
import { bookManager, scopedEngine } from "./engine.js";
import { restrictHttpAccess, restrictMediaContent } from "./http-access.js";
import { uploadLocalStream, type DownloadRecovery } from "./local-upload.js";
import { MediaFileServer } from "./media-file-server.js";
import { precompressedAssets } from "./precompressed-assets.js";
import { SERVER_VERSION, createHttpHandler } from "./server.js";
import { VoiceSessions } from "./voice-session.js";
import { voiceRouter } from "./voice-http.js";
import { handleXCallback, X_CALLBACK_PATH } from "./x/oauth-flow.js";

export type UiStatus = "served" | "missing" | "disabled";

export interface AppOptions {
  ui: boolean;
  uiDir?: string;
  thumbCacheDir?: string;
}

export interface VideobookApp {
  app: Express;
  mcpHandler: McpHttpHandler;
  voiceSessions: VoiceSessions;
  uiDir: string;
  uiStatus: UiStatus;
}

const enginePackage = createRequire(import.meta.url)("videobook-engine/package.json") as {
  version: string;
};
const RESERVED_ROOTS: ReadonlySet<string> = new Set(["mcp", "api", "files", "archive-files", "healthz", "assets"]);

function defaultUiDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.VIDEOBOOK_UI_DIR?.trim();
  return override ? resolve(override) : fileURLToPath(new URL("../ui/", import.meta.url));
}

async function engineForBook(
  bookId: string,
): Promise<ReturnType<typeof bookManager.get>> {
  return bookManager.ensure(bookId);
}

function sendHealth(_req: Request, res: Response): void {
  const unavailable = bookManager.unavailable();
  res.json({
    ok: true,
    service: "videobook",
    version: SERVER_VERSION,
    engineVersion: enginePackage.version,
    schemaVersion: SCHEMA_VERSION,
    ...(unavailable.length > 0
      ? { unavailableBooks: unavailable.map(({ directory, error }) => ({ directory, error })) }
      : {}),
  });
}

function unsafeFilenameCharacter(character: string): boolean {
  const code = character.charCodeAt(0);
  return character === "/" || character === "\\" || code < 32 || code === 127;
}

function attachmentName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (!name || name.length > 255 || [...name].some(unsafeFilenameCharacter)) return null;
  return name;
}

function archiveCacheControl(filePath: string): string {
  return /\/clips\/[a-f0-9]{64}\//iu.test(filePath.replaceAll("\\", "/"))
    ? "private, max-age=31536000, immutable"
    : "private, no-cache";
}

function artifactFileHandler(mediaFiles: MediaFileServer) {
  return async (req: Request, res: Response): Promise<void> => {
    const bookId = String(req.params[0]);
    const artifactId = String(req.params[1]);
    const filename = String(req.params[2]);
    const book = await engineForBook(bookId);
    if (!book.ok) {
      res.status(404).json({ error: book.error.message });
      return;
    }
    await mediaFiles.sendArtifactFile(req, res, {
      bookId: book.value.bookId,
      artifactId,
      filename,
      engine: book.value.engine,
      downloadName: attachmentName(req.query.download),
    });
  };
}

function uploadRecovery(query: Request["query"]): DownloadRecovery | null | "invalid" {
  const assetId = typeof query.targetAssetId === "string" ? query.targetAssetId : undefined;
  if (assetId === undefined && query.failedDownloadJobId === undefined) return null;
  const jobId = Number(query.failedDownloadJobId);
  if (!assetId || !Number.isSafeInteger(jobId) || jobId < 1) return "invalid";
  return { assetId, jobId };
}

async function receiveUpload(req: Request, res: Response): Promise<void> {
  const filename = typeof req.query.filename === "string" ? req.query.filename : "";
  if (!filename) {
    res.status(400).json({ error: "Missing filename" });
    return;
  }
  const book = await engineForBook(String(req.params.bookId));
  if (!book.ok) {
    res.status(404).json({ error: book.error.message });
    return;
  }
  const recovery = uploadRecovery(req.query);
  if (recovery === "invalid") {
    res.status(400).json({ error: "A download recovery requires a target asset and a positive job id" });
    return;
  }
  const result = await uploadLocalStream(book.value.engine, {
    bookId: book.value.bookId,
    filename,
    stream: req,
    ...(recovery ? { recovery } : {}),
  });
  if (!result.ok) {
    res.status(result.statusCode).json({ error: result.message });
    return;
  }
  res.json(result.value);
}

async function sendArtifactManifest(req: Request, res: Response): Promise<void> {
  const book = await engineForBook(String(req.params.bookId));
  if (!book.ok) {
    res.status(404).json({ error: book.error.message });
    return;
  }
  const result = await book.value.engine.files.manifest(String(req.params.artifactId), {
    includeDotfiles: true,
  });
  if (!result.ok) {
    res.status(result.error.code === "NOT_FOUND" ? 404 : 400).json({ error: result.error.message });
    return;
  }
  res.json(result.value);
}

function registerAccessPolicy(app: Express): void {
  app.use(restrictHttpAccess);
  app.use(cors({ origin: true }));
  app.use(["/files", "/archive-files"], restrictMediaContent);
}

function registerMediaRoutes(app: Express, mediaFiles: MediaFileServer): void {
  app.use("/archive-files", express.static(localArchiveDir(), {
    dotfiles: "allow",
    setHeaders(res, filePath) {
      res.setHeader("Cache-Control", archiveCacheControl(filePath));
    },
  }));
  app.get("/healthz", sendHealth);
  app.get(/^\/files\/([^/]+)\/([^/]+)\/(.+)$/, artifactFileHandler(mediaFiles));
}

function registerApiRoutes(app: Express, voiceSessions: VoiceSessions): void {
  app.get(X_CALLBACK_PATH, handleXCallback);
  app.post("/api/books/:bookId/upload", receiveUpload);
  app.use("/api/voice", voiceRouter(voiceSessions));
  app.use(express.json({ limit: "500mb" }));
  app.get("/api/books/:bookId/artifacts/:artifactId/manifest", sendArtifactManifest);
}

function registerMcpRoute(app: Express, mcpHandler: McpHttpHandler): void {
  const handleMcpRequest = toNodeHandler(mcpHandler);
  app.all("/mcp", (req, res) => {
    void handleMcpRequest(req, res, req.body);
  });
}

function isAppRoute(path: string): boolean {
  return !RESERVED_ROOTS.has(path.split("/")[1] ?? "");
}

function spaFallback(uiDir: string): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    if ((req.method !== "GET" && req.method !== "HEAD") || !isAppRoute(req.path) || !req.accepts("html")) {
      next();
      return;
    }
    res.set("Cache-Control", "no-cache");
    res.sendFile("index.html", { root: uiDir });
  };
}

function registerUi(app: Express, uiDir: string): void {
  const assetsDir = join(uiDir, "assets");
  app.use("/assets", precompressedAssets(assetsDir));
  app.use("/assets", express.static(assetsDir, { immutable: true, maxAge: "1y", index: false }));
  app.use(express.static(uiDir, { index: false }));
  app.use(spaFallback(uiDir));
}

function mountUi(app: Express, options: AppOptions, uiDir: string): UiStatus {
  if (!options.ui) return "disabled";
  if (!existsSync(join(uiDir, "index.html"))) return "missing";
  registerUi(app, uiDir);
  return "served";
}

export function createApp(options: AppOptions): VideobookApp {
  const app = express();
  const voiceSessions = new VoiceSessions(bookManager);
  const mcpHandler = createHttpHandler(scopedEngine, bookManager);
  const mediaFiles = new MediaFileServer({
    ...(options.thumbCacheDir ? { thumbCacheDir: options.thumbCacheDir } : {}),
  });
  registerAccessPolicy(app);
  registerMediaRoutes(app, mediaFiles);
  registerApiRoutes(app, voiceSessions);
  registerMcpRoute(app, mcpHandler);
  const uiDir = options.uiDir ?? defaultUiDir();
  const uiStatus = mountUi(app, options, uiDir);
  return { app, mcpHandler, voiceSessions, uiDir, uiStatus };
}
