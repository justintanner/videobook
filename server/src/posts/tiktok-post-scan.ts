import { BOOK_AUTOMATION_PAUSED_KEY } from "videobook-engine";
import type { Engine } from "videobook-engine";
import { YtDlp } from "ytdlp-nodejs";
import { fetchFlatPlaylist, openYtdlpSession } from "../jobs/download-video.js";
import { withNotebookMutation } from "../notebook-mutations.js";
import { normalizeHandle } from "../watermark-config.js";
import { ytdlpRunOptions } from "../ytdlp-binary.js";
import type { PostMetrics, PostView } from "./post-contract.js";
import { recordPostMetrics } from "./post-metrics.js";
import { linkPost, listPosts } from "./post-store.js";

export const TIKTOK_PROFILE_SCAN_LIMIT = 60;
const TIKTOK_METRICS_WINDOW_MS = 28 * 86_400_000;
const TIKTOK_METRICS_SPACING_MS = 12 * 3_600_000;
const POST_CLOCK_SLACK_MS = 5 * 60_000;
const PROFILE_TIMEOUT_MS = 180_000;
const IGNORED_CHARACTERS = /\u200b|\u200c|\u200d|\u2060|\ufe0e|\ufe0f|\ufeff/gu;
const PROFILE_METRICS = { views: "view_count", likes: "like_count", replies: "comment_count", shares: "repost_count", bookmarks: "save_count" } as const;
const SNAPSHOT_NOTE = "Public counts from the TikTok profile, read by the nightly post scan. Missing metrics are unknown.";

export interface TikTokProfileVideo {
  id: string;
  url: string;
  description: string;
  postedAt: string;
  values: PostMetrics;
}

export interface TikTokLinkCandidate {
  postId: string;
  caption: string;
  createdAt: string;
  deliveredAt: string;
}

export interface TikTokPostLink {
  bookId: string;
  postCellId: string;
  address: string;
  url: string;
  postedAt: string;
}

export interface TikTokPostScan {
  handle: string;
  listed: number;
  linked: TikTokPostLink[];
  measured: number;
  errors: string[];
}

interface ScannedPost {
  engine: Engine;
  bookId: string;
  post: PostView;
}

export function captionHeadline(text: string): string {
  return (text.normalize("NFC").replace(IGNORED_CHARACTERS, "").split("#")[0] ?? "")
    .replace(/\s+/gu, " ").trim().toLocaleLowerCase();
}

function tiktokVideoId(url: string | undefined): string | null {
  return url?.match(/tiktok\.com\/@[^/]+\/video\/(\d+)/u)?.[1] ?? null;
}

function profileMetrics(row: Record<string, unknown>): PostMetrics {
  const values: PostMetrics = {};
  for (const [name, field] of Object.entries(PROFILE_METRICS) as [keyof typeof PROFILE_METRICS, string][]) {
    const value = row[field];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) values[name] = value;
  }
  return values;
}

export function parseTikTokProfile(value: unknown, handle: string): TikTokProfileVideo[] {
  const entries = value && typeof value === "object" && Array.isArray((value as { entries?: unknown }).entries)
    ? (value as { entries: unknown[] }).entries : [];
  return entries.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const row = entry as Record<string, unknown>;
    const id = typeof row.id === "string" && /^\d+$/u.test(row.id) ? row.id : null;
    const timestamp = typeof row.timestamp === "number" && Number.isFinite(row.timestamp) ? row.timestamp : null;
    if (!id || timestamp === null) return [];
    const description = typeof row.description === "string" ? row.description : typeof row.title === "string" ? row.title : "";
    return [{
      id, url: `https://www.tiktok.com/@${handle}/video/${id}`, description,
      postedAt: new Date(timestamp * 1000).toISOString(), values: profileMetrics(row),
    }];
  });
}

export function matchTikTokPosts(
  posts: readonly TikTokLinkCandidate[],
  videos: readonly TikTokProfileVideo[],
  linkedVideoIds: ReadonlySet<string>,
): Map<string, TikTokProfileVideo> {
  const pairs = posts.flatMap((post) => {
    const headline = captionHeadline(post.caption);
    if (!headline) return [];
    const earliest = Date.parse(post.createdAt) - POST_CLOCK_SLACK_MS;
    const anchor = Date.parse(post.deliveredAt);
    return videos
      .filter((video) => !linkedVideoIds.has(video.id) && Date.parse(video.postedAt) >= earliest && captionHeadline(video.description) === headline)
      .map((video) => ({ post, video, gap: Math.abs(Date.parse(video.postedAt) - anchor) }));
  }).sort((left, right) => left.gap - right.gap);
  const matched = new Map<string, TikTokProfileVideo>();
  const used = new Set<string>();
  for (const { post, video } of pairs) {
    if (matched.has(post.postId) || used.has(video.id)) continue;
    matched.set(post.postId, video);
    used.add(video.id);
  }
  return matched;
}

async function listTikTokProfile(handle: string, options: { bookId: string; signal?: AbortSignal; limit?: number }): Promise<TikTokProfileVideo[]> {
  const url = `https://www.tiktok.com/@${handle}`;
  const ytdlp = new YtDlp(ytdlpRunOptions());
  const deadline = AbortSignal.timeout(PROFILE_TIMEOUT_MS);
  const stop = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const session = await openYtdlpSession({ url, bookId: options.bookId, binaryPath: ytdlp.binaryPath, signal: stop });
  try {
    return parseTikTokProfile(await fetchFlatPlaylist(ytdlp, url, session, options.limit ?? TIKTOK_PROFILE_SCAN_LIMIT, stop), handle);
  } finally {
    await session.close();
  }
}

function ownPosts(engines: readonly Engine[], handle: string): ScannedPost[] {
  const own = handle.toLowerCase();
  return engines.flatMap((engine) => {
    if (engine.settings.get(BOOK_AUTOMATION_PAUSED_KEY) === true) return [];
    const bookId = engine.book.get().bookId;
    return listPosts(engine).filter((post) => {
      if (post.definition.platform !== "tiktok") return false;
      const account = typeof post.definition.account === "string" ? normalizeHandle(post.definition.account) : null;
      return !account || account.toLowerCase() === own;
    }).map((post) => ({ engine, bookId, post }));
  });
}

function awaitsLink(post: PostView): boolean {
  return !post.runtime.url && Boolean(post.runtime.outbound && post.definition.source);
}

function measurable(post: PostView, now: number): boolean {
  if (!tiktokVideoId(post.runtime.url) || !post.runtime.postedAt) return false;
  if (now - Date.parse(post.runtime.postedAt) > TIKTOK_METRICS_WINDOW_MS) return false;
  const last = post.runtime.metrics.filter((snapshot) => snapshot.source === "tiktok").at(-1);
  return !last || now - Date.parse(last.observedAt) >= TIKTOK_METRICS_SPACING_MS;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function linkMatches(posts: readonly ScannedPost[], videos: readonly TikTokProfileVideo[], scan: TikTokPostScan): Promise<ScannedPost[]> {
  const linkedIds = new Set(posts.flatMap(({ post }) => tiktokVideoId(post.runtime.url) ?? []));
  const waiting = posts.filter(({ post }) => awaitsLink(post));
  const matches = matchTikTokPosts(waiting.map(({ post }) => ({
    postId: post.id, caption: post.definition.caption, createdAt: post.definition.createdAt, deliveredAt: post.runtime.outbound!.frozenAt,
  })), videos, linkedIds);
  const linked: ScannedPost[] = [];
  for (const entry of waiting) {
    const video = matches.get(entry.post.id);
    if (!video) continue;
    try {
      const post = await withNotebookMutation(`post:${entry.post.id}`, () => linkPost(entry.engine, entry.post.id, video.url, video.postedAt));
      scan.linked.push({ bookId: entry.bookId, postCellId: post.id, address: post.address, url: post.runtime.url!, postedAt: post.runtime.postedAt! });
      linked.push({ ...entry, post });
    } catch (error) {
      scan.errors.push(`${entry.post.address}: ${message(error)}`);
    }
  }
  return linked;
}

async function measurePosts(posts: readonly ScannedPost[], videos: readonly TikTokProfileVideo[], scan: TikTokPostScan): Promise<void> {
  const byId = new Map(videos.map((video) => [video.id, video]));
  const now = Date.now();
  for (const { engine, post } of posts) {
    const video = byId.get(tiktokVideoId(post.runtime.url) ?? "");
    if (!video || !measurable(post, now) || Object.keys(video.values).length === 0) continue;
    try {
      await withNotebookMutation(`post:${post.id}`, async () => recordPostMetrics(engine, post.id, {
        source: "tiktok", observedAt: new Date().toISOString(), values: video.values, note: SNAPSHOT_NOTE,
      }));
      scan.measured += 1;
    } catch (error) {
      scan.errors.push(`${post.address}: ${message(error)}`);
    }
  }
}

export async function scanTikTokPosts(
  engines: readonly Engine[],
  handle: string,
  options: { bookId: string; signal?: AbortSignal; limit?: number },
): Promise<TikTokPostScan> {
  const scan: TikTokPostScan = { handle, listed: 0, linked: [], measured: 0, errors: [] };
  const posts = ownPosts(engines, handle);
  const now = Date.now();
  if (!posts.some(({ post }) => awaitsLink(post) || measurable(post, now))) return scan;
  let videos: TikTokProfileVideo[];
  try {
    videos = await listTikTokProfile(handle, options);
  } catch (error) {
    options.signal?.throwIfAborted();
    scan.errors.push(`TikTok profile @${handle}: ${message(error)}`);
    return scan;
  }
  scan.listed = videos.length;
  const linked = await linkMatches(posts, videos, scan);
  const relinked = new Map(linked.map((entry) => [entry.post.id, entry]));
  await measurePosts(posts.map((entry) => relinked.get(entry.post.id) ?? entry), videos, scan);
  return scan;
}
