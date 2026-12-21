import { join } from "node:path";
import { v7 as uuidv7 } from "uuid";
import type { Engine } from "videobook-engine";
import { z } from "zod";
import type { BookManager } from "../book-manager.js";
import { isTikTokUrl } from "../download-recovery.js";
import { queue } from "../queue.js";
import { primaryVideoFilePath } from "../trending/remake-audio.js";
import { checkRemakeCharacter, flowConfigured } from "../trending/remake-config.js";
import { isLinkRemakeSettled, linkRemakeAnswer, readLinkRemake, savedRemakeConfig, sourceForUrl, writeLinkRemake, type LinkRemakeState } from "../trending/remake-link.js";
import type { TrendingRemakeCharacterRef, TrendingRemakeConfig } from "../trending/types.js";
import { normalizeHandle } from "../watermark-config.js";
import { ytdlpChromeProfile } from "../ytdlp-binary.js";
import { sourcePrefix } from "./download-video.js";
import type { ToolDef, ToolResult } from "./tool-def.js";
import { resolveVideoAssetReference } from "./video-source-reference.js";
import { waitForAssetReadyDef } from "./wait-for-asset-ready.js";

const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const SETTLE_SECONDS = 300;
const ACTIVE_JOB_STATES = ["queued", "running", "completing"] as const;

type RemakeVideoArgs = {
  book_id: string;
  op?: "start" | "status";
  url?: string;
  asset_id?: string;
  character_asset_id?: string;
  character_book_id?: string;
  character_description?: string;
  own_handle?: string;
  use_chrome_profile?: boolean;
  retry_failed?: boolean;
};

type RemakeSource = {
  artifactId: string;
  url: string | null;
};

function jsonResult(value: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function errorResult(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizedUrl(url: string | undefined): string | null {
  const trimmed = url?.trim();
  if (!trimmed) return null;
  return /^https?:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function givenCharacter(args: RemakeVideoArgs): TrendingRemakeCharacterRef | null {
  const artifactId = args.character_asset_id?.trim().replace(/^@/u, "");
  if (!artifactId) return null;
  const description = args.character_description?.trim();
  return { bookId: args.character_book_id?.trim() || args.book_id, artifactId, ...(description ? { description } : {}) };
}

function ownHandleOf(args: RemakeVideoArgs, fallback: string | undefined): string | undefined {
  if (args.own_handle === undefined) return fallback;
  const handle = normalizeHandle(args.own_handle);
  if (!handle) throw new Error("own_handle must be a handle such as jtbkk");
  return handle;
}

async function checkCharacter(engine: Engine, books: BookManager, bookId: string, character: TrendingRemakeCharacterRef): Promise<void> {
  if (character.bookId !== bookId) {
    const check = await checkRemakeCharacter(books, character);
    if (!check.ok) throw new Error(check.reason);
    return;
  }
  const artifact = engine.artifacts.get(character.artifactId);
  if (!artifact.ok) throw new Error(`Character artifact not found in this book: ${character.artifactId}`);
  if (artifact.value.kind !== "image") throw new Error(`Character artifact ${character.artifactId} must be an image, got ${artifact.value.kind}`);
}

async function remakeConfig(engine: Engine, books: BookManager, args: RemakeVideoArgs): Promise<TrendingRemakeConfig> {
  const saved = await savedRemakeConfig(books);
  const given = givenCharacter(args);
  const description = args.character_description?.trim();
  const character = given ?? (saved?.character ? { ...saved.character, ...(description ? { description } : {}) } : null);
  if (!character) {
    throw new Error("No character to put in the video: pass character_asset_id (an image asset, with character_book_id when it is in another book) and character_description, or save one on the research schedule with trending_research op=schedule remake={character:{bookId,artifactId,description}}");
  }
  await checkCharacter(engine, books, args.book_id, character);
  const ownHandle = ownHandleOf(args, saved?.ownHandle);
  return { enabled: true, character, ...(ownHandle ? { ownHandle } : {}) };
}

async function hasVideo(engine: Engine, artifactId: string): Promise<boolean> {
  return await primaryVideoFilePath(engine, artifactId) !== null;
}

async function existingSource(engine: Engine, args: RemakeVideoArgs, url: string | null): Promise<RemakeSource | null> {
  if (args.asset_id) {
    const artifactId = resolveVideoAssetReference(engine, args.asset_id);
    if (!await hasVideo(engine, artifactId)) throw new Error(`Asset ${artifactId} has no video file yet`);
    return { artifactId, url };
  }
  if (!url) throw new Error("Give a url to download or the asset_id of a video in this book");
  const artifactId = await sourceForUrl(engine, url);
  return artifactId && await hasVideo(engine, artifactId) ? { artifactId, url } : null;
}

async function settled(engine: Engine, artifactId: string, bookId: string): Promise<void> {
  const ready = await waitForAssetReadyDef(engine).handler({ asset_id: artifactId, book_id: bookId, timeout_seconds: SETTLE_SECONDS });
  if (ready.isError) throw new Error(`The downloaded video did not finish processing: ${ready.content[0]?.text ?? "unknown reason"}`);
}

async function downloadSource(engine: Engine, args: RemakeVideoArgs, url: string): Promise<RemakeSource> {
  const useChromeProfile = args.use_chrome_profile === true;
  if (useChromeProfile && !(isTikTokUrl(url) && ytdlpChromeProfile())) {
    throw new Error("Downloading with Chrome needs a TikTok URL and a configured Chrome profile (VIDEOBOOK_YTDLP_CHROME_PROFILE).");
  }
  const prefix = sourcePrefix(url);
  const title = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "video";
  const created = await engine.artifacts.create("video", `${prefix} ${title}`);
  if (!created.ok) throw new Error(`Error creating asset: ${created.error.message}`);
  const { artifactId, path } = created.value;
  try {
    await queue.enqueueAndWait(`remake-link-download-${artifactId}-${Date.now()}`, {
      type: "download_video",
      remakeCandidate: true,
      url,
      outputPath: join(path, "original.mp4"),
      assetId: artifactId,
      assetDir: path,
      bookId: args.book_id,
      exportVideos: false,
      full: true,
      sourcePrefix: prefix,
      ...(isTikTokUrl(url) ? { userAddedLink: true } : {}),
      ...(useChromeProfile ? { useChromeProfile } : {}),
    }, DOWNLOAD_TIMEOUT_MS);
    await settled(engine, artifactId, args.book_id);
  } catch (error) {
    await engine.artifacts.delete(artifactId, { deleteOwnedMedia: true });
    throw new Error(`The download failed: ${messageOf(error)}`);
  }
  return { artifactId, url };
}

async function notebookFor(engine: Engine): Promise<string> {
  const [first] = engine.notebooks.list();
  if (first) return first.id;
  const created = await engine.notebooks.create("Remake");
  if (!created.ok) throw new Error(created.error.message);
  return created.value.id;
}

function runningJob(engine: Engine, artifactId: string): number | null {
  const job = engine.jobs.queue.list({ type: "remake_link", states: [...ACTIVE_JOB_STATES], limit: Number.MAX_SAFE_INTEGER })
    .find((candidate) => candidate.payload.remakeSourceId === artifactId);
  return job?.id ?? null;
}

async function remakeStatus(engine: Engine, args: RemakeVideoArgs): Promise<ToolResult> {
  const source = await existingSource(engine, args, normalizedUrl(args.url));
  const state = source ? await readLinkRemake(engine, source.artifactId) : null;
  if (!source || !state) throw new Error("No remake has been started for this video in this book");
  const job = runningJob(engine, source.artifactId);
  return jsonResult({ ...linkRemakeAnswer(source.artifactId, state), ...(job === null ? {} : { running_job: job }) });
}

async function queueRemake(engine: Engine, args: RemakeVideoArgs, source: RemakeSource, state: LinkRemakeState): Promise<ToolResult> {
  await writeLinkRemake(engine, source.artifactId, state);
  const jobId = `remake-link-${source.artifactId}-${Date.now()}`;
  await queue.enqueue(jobId, {
    type: "remake_link",
    bookId: args.book_id,
    remakeSourceId: source.artifactId,
    notebookId: await notebookFor(engine),
    ...(args.retry_failed === true ? { retryFailed: true } : {}),
  });
  return jsonResult({ source_asset_id: source.artifactId, job_id: jobId, status: "enqueued" });
}

async function startRemake(engine: Engine, books: BookManager, args: RemakeVideoArgs): Promise<ToolResult> {
  if (!flowConfigured()) throw new Error("FLOW2API_BASE_URL and FLOW2API_API_KEY are required: the remake runs on Flow2API only");
  const url = normalizedUrl(args.url);
  const known = await existingSource(engine, args, url);
  const earlier = known ? await readLinkRemake(engine, known.artifactId) : null;
  const running = known ? runningJob(engine, known.artifactId) : null;
  if (known && running !== null) throw new Error(`A remake of this video is already running (job ${running}); ask with op=status`);
  if (known && earlier && isLinkRemakeSettled(earlier) && args.retry_failed !== true) {
    return jsonResult({ ...linkRemakeAnswer(known.artifactId, earlier), status: "settled", hint: "This remake has ended. Pass retry_failed=true to start its failed steps again." });
  }
  const config = givenCharacter(args) || !earlier ? await remakeConfig(engine, books, args) : earlier.config;
  const source = known ?? await downloadSource(engine, args, url!);
  return queueRemake(engine, args, source, {
    tag: earlier?.tag ?? uuidv7(),
    url: source.url ?? earlier?.url ?? null,
    config,
    record: earlier?.record ?? null,
  });
}

export function remakeVideoDef(engine: Engine, books: BookManager): ToolDef {
  return {
    name: "remake_video",
    description: "Remake one video the way the nightly TikTok remake does, on Flow2API only (Google Flow credits, no paid fallback). Give a url, which is downloaded into the book first, or the asset_id of a video already in the book. Free local checks refuse a source that is not near 9:16, shorter than 5 s, or whose caption mentions children, pets, lip sync, cosplay or lyrics. Then it cuts a muted trim of the first 15 s, takes the trim's first frame, swaps the character into that frame and adds monitor lizards in the background with Nano Banana 3, edits the trim from that frame with Omni 1.2 Flash, puts the source's own sound back, burns the credit line and saves a TikTok draft Post with the nightly caption. Each generation is tried up to four times. The character and own handle come from the research schedule's saved remake setting unless character_asset_id is given. The call returns once the source is in the book and the remake is queued: wait for job_id, or ask with op=status. A remake that stopped because Flow2API was unavailable goes on when the call is repeated; retry_failed=true starts failed steps again.",
    schema: {
      book_id: z.string().describe("Book to work in"),
      op: z.enum(["start", "status"]).optional().describe("start (default) begins or resumes the remake; status reports its steps"),
      url: z.string().min(1).optional().describe("Link to the video to remake (TikTok, or any link download_video takes)"),
      asset_id: z.string().min(1).optional().describe("A video already in this book to remake instead of a url, as an asset ID or a notebook reference such as @a1"),
      character_asset_id: z.string().min(1).optional().describe("Image asset of the character to put in the video (default: the saved remake setting)"),
      character_book_id: z.string().min(1).optional().describe("Book holding character_asset_id when it is not this book; the image is copied in"),
      character_description: z.string().min(1).max(200).optional().describe("How the prompts name the character, for example: the man in the green shirt"),
      own_handle: z.string().min(1).max(64).optional().describe("Your handle for the credit line (default: the saved remake setting, else this book's TikTok handle)"),
      use_chrome_profile: z.boolean().optional().describe("Download a TikTok post that needs a signed-in viewer with the server's configured Chrome profile"),
      retry_failed: z.boolean().optional().describe("Start the failed steps of an ended remake again"),
    },
    handler: async (input) => {
      const args = input as RemakeVideoArgs;
      try {
        return args.op === "status" ? await remakeStatus(engine, args) : await startRemake(engine, books, args);
      } catch (error) {
        return errorResult(messageOf(error));
      }
    },
  };
}
