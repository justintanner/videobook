import type {
  Artifact,
  ArtifactManifestFile,
  ArtifactStream,
  ArtifactView,
  Engine,
  Rational,
  Result,
  EngineError,
} from "videobook-engine";
import { findAudioFile, findPrimaryMediaFile, findVideoFile } from "videobook-engine";
import { logger } from "./logger.js";
import { DEFAULT_THUMBNAIL_WIDTH } from "./media-file-server.js";
import { queue } from "./queue.js";
import {
  scheduleMediaDurationBackfill,
  scheduleVideoProxyAssessment,
} from "./jobs/assess-media-probes.js";
import {
  videoProxyAssessmentMatches,
  videoProxyMetadataMatches,
  type VideoProxyAssessment,
  type VideoProxySourceProfile,
} from "./video-proxy.js";

export const PARTIAL_DOWNLOAD_RE = /\.(mp4|mov)\.part$/i;
const DURATION_PROBE_EXT_RE = /\.(mp4|mov|webm|mkv|mp3|wav|m4a|aac|ogg|flac)$/i;
const IMAGE_FILE_RE = /\.(jpg|jpeg|png|webp|gif)$/i;
const THUMBNAIL_RESIZABLE_RE = /\.(jpg|jpeg|png|webp|avif)$/i;

export type AssetStreamProfile = {
  videoStream: ArtifactStream | undefined;
  audioStream: ArtifactStream | undefined;
  frameRate: Rational | undefined;
  sourceProfile: VideoProxySourceProfile | null;
};

export type AssetMediaUrls = {
  media_url: string | null;
  thumbnail_url: string | null;
};

export function findAssetMediaFile(
  files: ArtifactManifestFile[],
  asset: Pick<Artifact, "kind">,
): ArtifactManifestFile | null {
  return asset.kind === "audio"
    ? findAudioFile(files, asset.kind)
    : asset.kind === "video"
      ? findVideoFile(files.filter((file) => file.name !== "proxy.mp4"))
    : findPrimaryMediaFile(files, asset.kind);
}

export function indexByArtifactId<T extends { artifactId: string }>(
  rows: readonly T[],
): Map<string, T> {
  const map = new Map<string, T>();
  for (const row of rows) map.set(row.artifactId, row);
  return map;
}

export function groupByArtifactId<T extends { artifactId: string }>(
  rows: readonly T[],
): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.artifactId);
    if (list) list.push(row);
    else map.set(row.artifactId, [row]);
  }
  return map;
}

function streamSeconds(stream: ArtifactStream): number {
  return stream.durationTicks * stream.timeBase.numerator / stream.timeBase.denominator;
}

export function assetStreamProfile(
  streams: readonly ArtifactStream[],
  meta: Record<string, unknown> | null,
): AssetStreamProfile {
  const videoStream = streams.find((stream) => stream.kind === "video" && stream.video);
  const audioStream = streams.find((stream) => stream.kind === "audio" && stream.audio);
  const frameRate = videoStream?.video?.averageFrameRate
    ?? videoStream?.video?.nominalFrameRate;
  const streamDuration = videoStream ? streamSeconds(videoStream) : 0;
  const metadataDuration = Number(meta?.duration);
  const sourceDuration = streamDuration > 0
    ? streamDuration
    : Number.isFinite(metadataDuration) ? metadataDuration : 0;
  const sourceProfile: VideoProxySourceProfile | null = sourceDuration > 0
    ? {
        videoDuration: sourceDuration,
        avgFps: frameRate ? frameRate.numerator / frameRate.denominator : null,
        hasAudio: audioStream !== undefined || meta?.hasAudio === true,
      }
    : null;
  return { videoStream, audioStream, frameRate, sourceProfile };
}

function isActiveWork(work: ArtifactView | null): boolean {
  return work !== null && (work.status === "pending" || work.status === "working");
}

export function servedVideoProxyFile(input: {
  bookId: string;
  artifact: Pick<Artifact, "artifactId" | "kind">;
  files: ArtifactManifestFile[];
  mediaFile: ArtifactManifestFile | null;
  proxyMetadata: Result<VideoProxyAssessment, EngineError>;
  work: ArtifactView | null;
  sourceProfile: VideoProxySourceProfile | null;
}): ArtifactManifestFile | null {
  if (input.artifact.kind !== "video" || !input.mediaFile) return null;
  const proxyFile = input.files.find((file) => file.name === "proxy.mp4");
  if (!proxyFile) return null;
  const metadata = input.proxyMetadata;
  if (metadata.ok && videoProxyMetadataMatches(metadata.value, input.mediaFile, proxyFile)) {
    return proxyFile;
  }
  const assessed = metadata.ok
    && videoProxyAssessmentMatches(metadata.value, input.mediaFile, proxyFile);
  if (!assessed && !isActiveWork(input.work) && input.sourceProfile) {
    scheduleVideoProxyAssessment({
      bookId: input.bookId,
      artifactId: input.artifact.artifactId,
      sourceFile: input.mediaFile,
      proxyFile,
      sourceProfile: input.sourceProfile,
    });
  }
  return null;
}

export function assetDuration(input: {
  bookId: string;
  artifactId: string;
  meta: Record<string, unknown> | null;
  mediaFile: ArtifactManifestFile | null;
  profile: AssetStreamProfile;
}): number | null {
  const stored = input.meta?.duration;
  if (typeof stored === "number") return stored;
  const stream = input.profile.videoStream ?? input.profile.audioStream;
  const measured = stream ? streamSeconds(stream) : 0;
  if (measured > 0) return measured;
  if (input.meta && input.mediaFile && DURATION_PROBE_EXT_RE.test(input.mediaFile.name)) {
    scheduleMediaDurationBackfill({
      bookId: input.bookId,
      artifactId: input.artifactId,
      mediaFile: input.mediaFile,
    });
  }
  return null;
}

function fileCacheQuery(
  file: ArtifactManifestFile,
  options: { thumbnail?: boolean } = {},
): string {
  const params: string[] = [];
  if (file.objectHash) params.push(`v=${file.objectHash.slice(0, 12)}`);
  if (options.thumbnail && THUMBNAIL_RESIZABLE_RE.test(file.name)) {
    params.push(`w=${DEFAULT_THUMBNAIL_WIDTH}`);
  }
  return params.length > 0 ? `?${params.join("&")}` : "";
}

export function assetMediaUrls(input: {
  bookId: string;
  artifact: Pick<Artifact, "artifactId" | "kind">;
  files: ArtifactManifestFile[];
  mediaFile: ArtifactManifestFile | null;
  proxyFile: ArtifactManifestFile | null;
}): AssetMediaUrls {
  const { artifact, files } = input;
  const base = `/files/${input.bookId}/${artifact.artifactId}`;
  const characterImage = artifact.kind === "character"
    ? files.find((file) => IMAGE_FILE_RE.test(file.name)) ?? null
    : null;
  const served = characterImage ?? input.proxyFile ?? input.mediaFile;
  const media_url = served ? `${base}/${served.name}${fileCacheQuery(served)}` : null;
  if (characterImage) {
    return {
      media_url,
      thumbnail_url: `${base}/${characterImage.name}${fileCacheQuery(characterImage, { thumbnail: true })}`,
    };
  }
  const posterFile = files.find((file) => file.name === "original.jpg") ?? null;
  const thumbnailFile = posterFile ?? (artifact.kind === "image" ? served : null);
  const thumbnail_url = thumbnailFile
    ? `${base}/${thumbnailFile.name}${fileCacheQuery(thumbnailFile, { thumbnail: true })}`
    : null;
  return { media_url, thumbnail_url };
}

export async function scheduleMissingVideoPoster(
  engine: Engine,
  input: {
    bookId: string;
    artifact: Pick<Artifact, "artifactId" | "kind">;
    files: ArtifactManifestFile[];
    mediaFile: ArtifactManifestFile | null;
    status: string;
  },
): Promise<void> {
  const { artifact, mediaFile } = input;
  if (artifact.kind !== "video" || input.status !== "ready" || !mediaFile) return;
  if (input.files.some((file) => file.name === "original.jpg")) return;
  const recovery = await engine.metadata.artifacts.read<{ sourceHash: string; failed: boolean }>(
    artifact.artifactId, "poster-recovery",
  );
  if (recovery.ok && recovery.value.failed && recovery.value.sourceHash === mediaFile.objectHash) return;
  void queue.enqueue(`extract-video-poster-${input.bookId}-${artifact.artifactId}-${mediaFile.objectHash}`, {
    type: "extract_video_poster",
    bookId: input.bookId,
    posterArtifactId: artifact.artifactId,
    sourceFilename: mediaFile.name,
    sourceHash: mediaFile.objectHash,
  }).catch((error: unknown) => {
    logger.error("poster-enqueue-failed", { assetId: artifact.artifactId, error });
  });
}
