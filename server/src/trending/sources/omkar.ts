import { OmkarExploreCategorySchema, type OmkarExploreCategory, type OmkarOptions } from "@apicity/omkar";
import { z } from "zod";
import { getApiKey, isPlaceholderApiKey } from "../../api-key.js";
import { createOmkar } from "../../usage-providers.js";
import type { TrendingSource } from "../sources.js";
import type { Sighting, SourceHealth } from "../types.js";
import { optionalCount, optionalString } from "./optional-fields.js";

const count = z.number().nonnegative();
const timestamp = z.string().refine((value) => Number.isFinite(Date.parse(value)));
const videoSchema = z.object({
  id: z.string().min(1),
  link: z.url(),
  type: z.unknown().optional(),
  description: optionalString,
  title: optionalString,
  language: optionalString,
  created_at: timestamp,
  location_created: optionalString,
  is_ad: z.boolean(),
  is_ai_generated: z.unknown().optional(),
  cover: z.unknown().optional(),
  video: z.unknown().optional(),
  stats: z.object({
    play_count: count,
    like_count: count,
    comment_count: optionalCount,
    share_count: optionalCount,
    save_count: optionalCount,
  }),
  author: z.object({
    id: optionalString,
    username: z.string().min(1),
    nickname: optionalString,
    is_verified: z.unknown().optional(),
  }),
  author_stats: z.object({ follower_count: optionalCount }).nullish(),
  music: z.object({
    id: optionalString,
    title: optionalString,
    author_name: optionalString,
    is_original_sound: z.unknown().optional(),
  }).nullish(),
});
const feedSchema = z.object({
  country: optionalString,
  videos: z.array(z.unknown()),
});

type FeedVideo = z.infer<typeof videoSchema>;

function parseFeed(response: unknown, feed: string, errors: string[]) {
  const parsed = feedSchema.safeParse(response);
  if (!parsed.success) {
    errors.push(`${feed}: Omkar response schema mismatch: ${parsed.error.message}`);
    return;
  }
  const videos: FeedVideo[] = [];
  let firstReason: string | undefined;
  for (const [index, row] of parsed.data.videos.entries()) {
    const video = videoSchema.safeParse(row);
    if (video.success) {
      videos.push(video.data);
    } else if (firstReason === undefined) {
      const issue = video.error.issues[0];
      const path = [`videos[${index}]`, ...issue.path].join(".");
      firstReason = `${path}: ${issue.message}`;
    }
  }
  if (firstReason !== undefined) {
    const dropped = parsed.data.videos.length - videos.length;
    errors.push(`${feed}: dropped ${dropped} ${dropped === 1 ? "row" : "rows"}; first error at ${firstReason}`);
    if (!videos.length) return;
  }
  return { feed, country: parsed.data.country, videos };
}

function optionalDuration(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function optionalUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? value : undefined;
  } catch {
    return undefined;
  }
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function optionalKind(value: unknown): "video" | "photo" | undefined {
  return value === "video" || value === "photo" ? value : undefined;
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function configuredKey(explicit: string | null | undefined): string | null {
  const value = explicit === undefined ? getApiKey("OMKAR_API_KEY") : explicit;
  if (!value || isPlaceholderApiKey(value)) return null;
  return value;
}

function requestedFeeds(options: Record<string, unknown> | undefined) {
  const feeds = new Set<"trending" | OmkarExploreCategory>(["trending"]);
  const errors: string[] = [];
  if (options?.explore === true) feeds.add("all");
  const categories = options?.categories;
  if (Array.isArray(categories)) {
    for (const name of categories) {
      const category = OmkarExploreCategorySchema.safeParse(name);
      if (category.success) feeds.add(category.data);
      else errors.push(`Unknown Omkar Explore category ${JSON.stringify(name)}`);
    }
  } else if (categories !== undefined) {
    errors.push("Omkar categories must be an array of Explore category names");
  }
  return { feeds, errors };
}

function toSighting(video: FeedVideo, index: number, capturedAt: string, country: string, feed: string): Sighting {
  const media = optionalRecord(video.video);
  const durationSeconds = optionalDuration(media?.duration_seconds);
  const coverUrl = optionalUrl(media?.cover) ?? optionalUrl(video.cover);
  const kind = optionalKind(video.type);
  const aiGenerated = optionalBoolean(video.is_ai_generated);
  const verified = optionalBoolean(video.author.is_verified);
  const original = optionalBoolean(video.music?.is_original_sound);
  return {
    platform: "tiktok",
    videoId: video.id,
    url: video.link,
    author: {
      handle: video.author.username,
      id: video.author.id,
      nickname: video.author.nickname,
      followers: video.author_stats?.follower_count,
      ...(verified === undefined ? {} : { verified }),
    },
    caption: video.description ?? video.title ?? "",
    language: video.language,
    originRegion: video.location_created ?? country,
    createdAt: video.created_at,
    ...(durationSeconds === undefined ? {} : { durationSeconds }),
    ...(coverUrl === undefined ? {} : { coverUrl }),
    ...(kind === undefined ? {} : { kind }),
    ...(aiGenerated === undefined ? {} : { aiGenerated }),
    feed,
    metrics: {
      views: video.stats.play_count,
      likes: video.stats.like_count,
      comments: video.stats.comment_count,
      shares: video.stats.share_count,
      saves: video.stats.save_count,
    },
    music: video.music
      ? {
        id: video.music.id,
        title: video.music.title ?? "",
        author: video.music.author_name,
        ...(original === undefined ? {} : { original }),
      }
      : undefined,
    isAd: video.is_ad,
    source: "omkar",
    sourceRank: index + 1,
    observedAt: capturedAt,
  };
}

export function omkarSource(options: Omit<OmkarOptions, "apiKey"> & { now?: () => number; apiKey?: string | null } = {}): TrendingSource {
  const now = options.now ?? Date.now;
  let health: SourceHealth = {};
  return {
    id: "omkar",
    health: () => health,
    async sample(input, context) {
      const previous = context.previousHealth ?? {};
      const apiKey = configuredKey(options.apiKey);
      if (!apiKey) {
        health = { ...previous, lastError: "Omkar is not configured" };
        return;
      }
      const provider = createOmkar({ apiKey, baseURL: options.baseURL, timeout: options.timeout, fetch: options.fetch });
      const country = input.country.toUpperCase();
      const { feeds, errors } = requestedFeeds(input.options);
      const results = [];
      for (const category of feeds) {
        context.signal.throwIfAborted();
        const feed = category === "trending" ? "trending" : `explore:${category}`;
        try {
          const response = category === "trending"
            ? await provider.feed.trending({ country }, context.signal)
            : await provider.feed.explore({ country, category }, context.signal);
          const parsed = parseFeed(response, feed, errors);
          if (parsed) results.push(parsed);
        } catch (error) {
          context.signal.throwIfAborted();
          errors.push(`${feed}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const lastError = errors.join("; ");
      if (results.length === 0) {
        health = { ...previous, lastError };
        return;
      }
      const capturedAt = new Date(now()).toISOString();
      const sightings = new Map<string, Sighting>();
      for (const { feed, country: feedCountry, videos } of results) {
        for (const video of videos) {
          if (sightings.has(video.id)) continue;
          sightings.set(video.id, toSighting(video, sightings.size, capturedAt, feedCountry ?? country, feed));
        }
      }
      health = { lastOk: capturedAt, lastCapturedAt: capturedAt, ...(lastError && { lastError }) };
      return { capturedAt, sightings: [...sightings.values()] };
    },
  };
}
