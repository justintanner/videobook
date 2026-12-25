import { setTimeout as delay } from "node:timers/promises";
import type {
  Artifact,
  ArtifactStream,
  Engine,
  EngineError,
  SearchLocation,
  SearchTextEntry,
  SourceRange,
  Transcript,
} from "videobook-engine";
import { effectiveTagText } from "../asset-tags.js";
import { appendDiagnostic } from "../diagnostics.js";
import { registerJobHandler, type JobHandlerContext } from "../queue.js";
import { PLAIN_TRANSCRIPT_FILE } from "../transcript-projection.js";
import { DOWNSTREAM_LEASE_WAIT_MS } from "./_lease.js";
import { withTransientStorageRetry } from "./_storage-retry.js";

export const SEARCH_INDEX_JOB = "search_index";
const QUEUED_BEFORE_PLAIN_SEARCH_JOB = "semantic_index";
const SEARCHABLE_KINDS: readonly string[] = ["image", "video", "audio", "final"];
const ANALYSIS_FILE = ".original.analysis.json";
const ARTIFACT_IDLE_POLL_MS = 250;
const TERMINAL_INDEX_FAILURES: readonly string[] = [
  "CANCELLED",
  "TIMEOUT",
  "RESOURCE_EXHAUSTED",
  "MEDIA_MISSING",
  "FEATURE_UNAVAILABLE",
  "INVALID_INPUT",
  "INVALID_RANGE",
];
const indexTails = new Map<string, Promise<void>>();

type SearchIndexPayload = {
  type: string;
  prepareStreams?: boolean;
  assetId: string;
  bookId: string;
};

export type SearchIndexJobResult = {
  success: true;
  artifactId: string;
  indexed: boolean;
  entryCount: number;
};

interface AnalysisDocument {
  summary?: unknown;
  scenes?: unknown;
  tags?: unknown;
  mood?: unknown;
  subjects?: unknown;
  actions?: unknown;
  setting?: unknown;
  textOnScreen?: unknown;
}

interface AnalysisScene {
  timestamp: number;
  text: string;
}

interface IndexSource {
  name: string;
  objectHash: string;
  location: SearchLocation;
  representativeTick?: number;
}

class EngineFailure extends Error {
  readonly error: EngineError;

  constructor(error: EngineError) {
    super(error.message);
    this.name = error.code;
    this.error = error;
  }
}

export async function runSearchIndex(
  engine: Engine,
  payload: SearchIndexPayload,
  ctx: JobHandlerContext,
): Promise<SearchIndexJobResult> {
  ctx.markAssetFailureHandled();
  try {
    return await withIndexTurn(
      `${payload.bookId}:${payload.assetId}`,
      ctx.signal,
      () => indexWhenIdle(engine, payload, ctx.signal),
    );
  } catch (error) {
    if (ctx.signal.aborted || isTerminalIndexFailure(error)) throw error;
    return deferredSearchIndex(engine, payload.assetId, error);
  }
}

async function indexWhenIdle(
  engine: Engine,
  payload: SearchIndexPayload,
  signal: AbortSignal,
): Promise<SearchIndexJobResult> {
  await waitForArtifactIdle(engine, payload.assetId, signal);
  if (payload.prepareStreams) {
    const { registerMissingMediaStreams } = await import("../search-index-media.js");
    await registerMissingMediaStreams(engine, payload.assetId, signal);
  }
  return withTransientStorageRetry(
    () => indexArtifact(engine, payload.assetId, signal),
    signal,
  );
}

function isTerminalIndexFailure(error: unknown): boolean {
  return error instanceof Error && TERMINAL_INDEX_FAILURES.includes(error.name);
}

async function waitForArtifactIdle(
  engine: Engine,
  assetId: string,
  signal: AbortSignal,
): Promise<void> {
  const startedAt = Date.now();
  while (true) {
    signal.throwIfAborted();
    const work = engine.jobs.artifactWork.read(assetId);
    if (!work.ok) throw new Error(work.error.message);
    if (!work.value || work.value.status === "ready") return;
    if (work.value.status === "error") {
      throw new Error(work.value.meta.error?.message ?? `Artifact ${assetId} is in error state`);
    }
    if (Date.now() - startedAt >= DOWNSTREAM_LEASE_WAIT_MS) {
      throw new Error(`Timed out waiting for active work on ${assetId}`);
    }
    await delay(ARTIFACT_IDLE_POLL_MS, undefined, { signal });
  }
}

async function withIndexTurn<T>(
  key: string,
  signal: AbortSignal,
  run: () => Promise<T>,
): Promise<T> {
  const previous = indexTails.get(key) ?? Promise.resolve();
  let release = (): void => undefined;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  indexTails.set(key, tail);
  try {
    await waitForTurn(previous, signal);
    return await run();
  } finally {
    release();
    void tail.then(() => {
      if (indexTails.get(key) === tail) indexTails.delete(key);
    });
  }
}

async function waitForTurn(
  previous: Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  let rejectAbort = (): void => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = () => reject(signal.reason);
    signal.addEventListener("abort", rejectAbort, { once: true });
  });
  try {
    await Promise.race([previous, aborted]);
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", rejectAbort);
  }
}

async function deferredSearchIndex(
  engine: Engine,
  assetId: string,
  error: unknown,
): Promise<SearchIndexJobResult> {
  await appendDiagnostic(engine, "search-index-deferred", {
    artifactId: assetId,
    error,
  }).catch(() => undefined);
  return { success: true, artifactId: assetId, indexed: false, entryCount: 0 };
}

export function indexArtifact(
  engine: Engine,
  artifactReference: string,
  signal?: AbortSignal,
): Promise<SearchIndexJobResult> {
  return engine.withLocalMedia(() => indexLocalArtifact(engine, artifactReference, signal));
}

async function indexLocalArtifact(
  engine: Engine,
  artifactReference: string,
  signal?: AbortSignal,
): Promise<SearchIndexJobResult> {
  signal?.throwIfAborted();
  const artifact = engine.artifacts.get(artifactReference);
  if (!artifact.ok) throw new EngineFailure(artifact.error);
  const artifactId = artifact.value.artifactId;
  const manifest = await engine.files.manifest(artifactId);
  if (!manifest.ok) throw new EngineFailure(manifest.error);
  const listed = engine.streams.list(artifactId);
  if (!listed.ok) throw new EngineFailure(listed.error);
  const files = manifest.value.files;
  const streams = listed.value.filter((stream) =>
    files.some((file) => file.name === stream.sourcePath && file.objectHash === stream.objectHash));
  const source = indexSource(artifactId, files, streams);
  if (!source) throw new Error(`No indexable source found for ${artifactId}`);
  const entries = await searchEntries(engine, artifact.value, source, streams);
  signal?.throwIfAborted();
  const indexed = engine.search.index({
    artifactId,
    objectHash: source.objectHash,
    location: source.location,
    ...(source.representativeTick === undefined
      ? {}
      : { representativeTick: source.representativeTick }),
    entries,
  });
  if (!indexed.ok) throw new EngineFailure(indexed.error);
  return { success: true, artifactId, indexed: true, entryCount: indexed.value.entryCount };
}

export function isSearchableArtifact(artifact: Pick<Artifact, "kind">): boolean {
  return SEARCHABLE_KINDS.includes(artifact.kind);
}

export function registerSearchIndexJob(engine: Engine): void {
  for (const type of [SEARCH_INDEX_JOB, QUEUED_BEFORE_PLAIN_SEARCH_JOB]) {
    registerJobHandler(type, async (payload, ctx) => engine.withLocalMedia(async () =>
      runSearchIndex(engine, payload as SearchIndexPayload, ctx)));
  }
}

function indexSource(
  artifactId: string,
  files: ReadonlyArray<{ name: string; objectHash: string }>,
  streams: ArtifactStream[],
): IndexSource | null {
  const stream = streams.find((item) => item.kind === "video") ?? streams[0];
  if (stream) {
    return {
      name: stream.sourcePath,
      objectHash: stream.objectHash,
      location: { kind: "timed", artifactId, range: fullRange(stream) },
      representativeTick: Math.floor(stream.durationTicks / 2),
    };
  }
  const still = files.find((file) => /^original\.(?:jpe?g|png|webp|gif|svg)$/i.test(file.name));
  if (!still) return null;
  return {
    name: still.name,
    objectHash: still.objectHash,
    location: {
      kind: "still",
      artifactId,
      sourcePath: still.name,
      objectHash: still.objectHash,
    },
  };
}

async function searchEntries(
  engine: Engine,
  artifact: Artifact,
  source: IndexSource,
  streams: ArtifactStream[],
): Promise<SearchTextEntry[]> {
  const artifactId = artifact.artifactId;
  const analysis = await readJson<AnalysisDocument>(engine, artifactId, ANALYSIS_FILE);
  const video = streams.find((stream) =>
    stream.kind === "video" && stream.objectHash === source.objectHash);
  const audio = streams.find((stream) =>
    stream.kind === "audio" && stream.objectHash === source.objectHash);
  return [
    ...await promptEntries(engine, artifactId),
    ...analysisEntries(analysis, effectiveTagText(engine, artifactId)),
    ...(video ? sceneEntries(artifactId, video, analysisScenes(analysis)) : []),
    ...(audio ? await speechEntries(engine, artifactId, audio) : []),
  ];
}

async function promptEntries(
  engine: Engine,
  artifactId: string,
): Promise<SearchTextEntry[]> {
  const original = await engine.metadata.artifacts.read<Record<string, unknown>>(
    artifactId,
    "original",
  );
  const prompt = original.ok ? stringValue(original.value.prompt) : null;
  return prompt ? [{ kind: "metadata", text: prompt }] : [];
}

function analysisEntries(
  analysis: AnalysisDocument | null,
  tagText: string,
): SearchTextEntry[] {
  const fields = analysis ? [
    analysis.summary,
    analysis.mood,
    analysis.setting,
    analysis.tags,
    analysis.subjects,
    analysis.actions,
  ] : [];
  const description = [...fields.flatMap(strings), tagText].join(" ").trim();
  const ocr = analysis ? strings(analysis.textOnScreen).join(" ").trim() : "";
  return [
    ...(description ? [{ kind: "description" as const, text: description }] : []),
    ...(ocr ? [{ kind: "ocr" as const, text: ocr }] : []),
  ];
}

function analysisScenes(analysis: AnalysisDocument | null): AnalysisScene[] {
  if (!analysis || !Array.isArray(analysis.scenes)) return [];
  return analysis.scenes.flatMap((value) => {
    if (typeof value !== "object" || value === null) return [];
    const scene = value as { timestamp?: unknown; description?: unknown; tags?: unknown };
    const timestamp = Number(scene.timestamp);
    const description = stringValue(scene.description);
    if (!Number.isFinite(timestamp) || timestamp < 0 || !description) return [];
    return [{ timestamp, text: [description, ...strings(scene.tags)].join(" ") }];
  }).sort((left, right) => left.timestamp - right.timestamp);
}

function sceneEntries(
  artifactId: string,
  stream: ArtifactStream,
  scenes: AnalysisScene[],
): SearchTextEntry[] {
  return scenes.flatMap((scene, index) => {
    const startTick = secondsToTick(scene.timestamp, stream);
    if (startTick >= stream.durationTicks) return [];
    const next = scenes[index + 1];
    const endTick = next
      ? Math.min(secondsToTick(next.timestamp, stream), stream.durationTicks)
      : stream.durationTicks;
    if (endTick <= startTick) return [];
    return [{
      kind: "description" as const,
      text: scene.text,
      location: {
        kind: "timed" as const,
        artifactId,
        range: streamRange(stream, startTick, endTick - startTick),
      },
      representativeTick: startTick,
    }];
  });
}

async function speechEntries(
  engine: Engine,
  artifactId: string,
  audio: ArtifactStream,
): Promise<SearchTextEntry[]> {
  const transcripts = await engine.transcripts.list(artifactId);
  const latest = transcripts.ok ? transcripts.value.at(-1) : undefined;
  const segments = latest ? segmentEntries(latest, audio) : [];
  if (segments.length > 0) return segments;
  const plain = await readJson<{ text?: unknown }>(engine, artifactId, PLAIN_TRANSCRIPT_FILE);
  const text = stringValue(plain?.text);
  if (!text) return [];
  return [{
    kind: "transcript",
    text,
    location: { kind: "timed", artifactId, range: fullRange(audio) },
    representativeTick: Math.floor(audio.durationTicks / 2),
  }];
}

function segmentEntries(
  transcript: Transcript,
  audio: ArtifactStream,
): SearchTextEntry[] {
  return transcript.segments.flatMap((segment) => {
    if (
      segment.range.streamId !== audio.streamId
      || segment.range.objectHash !== audio.objectHash
      || !segment.text.trim()
      || segment.range.startTick + segment.range.durationTicks > audio.durationTicks
    ) return [];
    return [{
      kind: "transcript" as const,
      text: segment.text,
      location: {
        kind: "timed" as const,
        artifactId: transcript.artifactId,
        range: segment.range,
      },
      representativeTick: segment.range.startTick
        + Math.floor(segment.range.durationTicks / 2),
    }];
  });
}

function fullRange(stream: ArtifactStream): SourceRange {
  return streamRange(stream, 0, stream.durationTicks);
}

function streamRange(
  stream: ArtifactStream,
  startTick: number,
  durationTicks: number,
): SourceRange {
  return {
    streamId: stream.streamId,
    objectHash: stream.objectHash,
    startTick,
    durationTicks,
    timeBase: stream.timeBase,
  };
}

function secondsToTick(seconds: number, stream: ArtifactStream): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.round(seconds * stream.timeBase.denominator / stream.timeBase.numerator);
}

function strings(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(strings);
  const item = stringValue(value);
  return item ? [item] : [];
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

async function readJson<T>(
  engine: Engine,
  artifactId: string,
  path: string,
): Promise<T | null> {
  const read = await engine.files.read(artifactId, path);
  if (!read.ok) return null;
  try {
    return JSON.parse(new TextDecoder().decode(read.value)) as T;
  } catch {
    return null;
  }
}
