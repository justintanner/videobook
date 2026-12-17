import type { Engine } from "videobook-engine";
import type { BookManager } from "../book-manager.js";
import { readSchedule } from "./ledger.js";
import { resolveRemakeConfig } from "./remake-config.js";
import type { TrendingRemakeClipRecord, TrendingRemakeConfig, TrendingRemakeRecord, TrendingRemakeStepRecord } from "./types.js";

const LINK_REMAKE_KEY = "link-remake";

export type LinkRemakeState = {
  tag: string;
  url: string | null;
  config: TrendingRemakeConfig;
  record: TrendingRemakeRecord | null;
};

export type LinkRemakeSource = {
  url: string;
  handle: string;
  caption: string;
};

type OriginalMetadata = {
  source_url?: unknown;
  webpage_url?: unknown;
  uploader?: unknown;
  description?: unknown;
  title?: unknown;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export async function readLinkRemake(engine: Engine, sourceArtifactId: string): Promise<LinkRemakeState | null> {
  const stored = await engine.metadata.artifacts.read<LinkRemakeState>(sourceArtifactId, LINK_REMAKE_KEY);
  return stored.ok && typeof stored.value?.tag === "string" ? stored.value : null;
}

export async function writeLinkRemake(engine: Engine, sourceArtifactId: string, state: LinkRemakeState): Promise<void> {
  const written = await engine.metadata.artifacts.write(sourceArtifactId, LINK_REMAKE_KEY, state);
  if (!written.ok) throw new Error(written.error.message);
}

export async function linkRemakeSource(engine: Engine, sourceArtifactId: string): Promise<LinkRemakeSource> {
  const original = await engine.metadata.artifacts.read<OriginalMetadata>(sourceArtifactId, "original");
  const metadata = original.ok ? original.value ?? {} : {};
  return {
    url: text(metadata.webpage_url) || text(metadata.source_url),
    handle: text(metadata.uploader) || "source",
    caption: text(metadata.description) || text(metadata.title),
  };
}

export async function sourceForUrl(engine: Engine, url: string): Promise<string | null> {
  for (const artifact of engine.artifacts.list()) {
    if (artifact.kind !== "video") continue;
    const original = await engine.metadata.artifacts.read<OriginalMetadata>(artifact.artifactId, "original");
    if (!original.ok) continue;
    if (text(original.value?.source_url) === url || text(original.value?.webpage_url) === url) return artifact.artifactId;
  }
  return null;
}

export async function savedRemakeConfig(books: BookManager): Promise<TrendingRemakeConfig | null> {
  const candidates = await books.ensureMatching((flags) => flags.hasTrendingSchedule);
  const configs = candidates.flatMap((book) => {
    const schedule = readSchedule(book.engine);
    const config = schedule ? resolveRemakeConfig(schedule) : null;
    return config?.character ? [config] : [];
  });
  return configs.length === 1 ? configs[0]! : null;
}

function stepAnswer(step: TrendingRemakeStepRecord): Record<string, unknown> {
  return {
    stage: step.stage,
    attempts: step.attempts,
    asset_id: step.artifactId,
    ...(step.reason ? { reason: step.reason } : {}),
  };
}

function clipAnswer(clip: TrendingRemakeClipRecord | undefined): Record<string, unknown> {
  if (!clip) return {};
  return {
    seconds: clip.plan.durationSeconds,
    caption: clip.plan.captionTh,
    trim_asset_id: clip.workingArtifactId,
    first_frame_asset_id: clip.firstFrameArtifactId,
    steps: { frame: stepAnswer(clip.frame), edit: stepAnswer(clip.edit) },
  };
}

function finishedAnswer(record: TrendingRemakeRecord): Record<string, unknown> {
  const finished = record.finished;
  if (!finished) return {};
  return {
    ...(finished.finishedArtifactId ? { finished_asset_id: finished.finishedArtifactId } : {}),
    ...(finished.postCellId ? { post_cell_id: finished.postCellId } : {}),
    ...(finished.postAddress ? { post_address: finished.postAddress } : {}),
  };
}

export function linkRemakeAnswer(sourceArtifactId: string, state: LinkRemakeState): Record<string, unknown> {
  const record = state.record;
  if (!record) return { source_asset_id: sourceArtifactId, stage: "queued" };
  return {
    source_asset_id: sourceArtifactId,
    stage: record.stage,
    ...(record.reason ? { reason: record.reason } : {}),
    ...clipAnswer(record.clips?.[0]),
    ...finishedAnswer(record),
  };
}

export function isLinkRemakeSettled(state: LinkRemakeState | null): boolean {
  const stage = state?.record?.stage;
  return stage === "completed" || stage === "failed" || stage === "skipped";
}
