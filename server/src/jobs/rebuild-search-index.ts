import type { Artifact, Engine } from "videobook-engine";
import { appendDiagnostic } from "../diagnostics.js";
import { queue, registerJobHandler, type JobHandlerContext } from "../queue.js";
import { registerMissingMediaStreams } from "../search-index-media.js";
import { indexArtifact, isSearchableArtifact } from "./search-index.js";

const REBUILD_SEARCH_INDEX_JOB = "rebuild_search_index";
const BUILT_SETTING = "searchIndexBuilt";
const INDEX_FORMAT = 1;
const MAX_REPORTED_FAILURES = 10;

interface SearchIndexBuilt {
  format: number;
  builtAt: number;
}

type RebuildOutcome = "indexed" | "current" | "skipped";

export interface SearchIndexRebuild {
  indexed: number;
  current: number;
  skipped: number;
  failed: number;
  failures: Array<{ artifactId: string; message: string }>;
}

export interface SearchPreparationJob {
  bookId: string;
  jobId: number;
}

export function searchIndexBuilt(engine: Engine): boolean {
  return engine.settings.get<SearchIndexBuilt>(BUILT_SETTING)?.format === INDEX_FORMAT;
}

async function enqueueSearchIndexRebuild(bookId: string): Promise<SearchPreparationJob> {
  const job = await queue.enqueue(`rebuild-search-index:${bookId}`, {
    type: REBUILD_SEARCH_INDEX_JOB,
    bookId,
  });
  return { bookId, jobId: job.id };
}

export async function searchPreparationJobs(
  engine: Engine,
  bookId: string,
): Promise<SearchPreparationJob[]> {
  if (searchIndexBuilt(engine)) return [];
  if (!engine.artifacts.list().some(isSearchableArtifact)) {
    markSearchIndexBuilt(engine);
    return [];
  }
  try {
    return [await enqueueSearchIndexRebuild(bookId)];
  } catch (error) {
    await appendDiagnostic(engine, "search-index-deferred", { bookId, error }).catch(() => undefined);
    return [];
  }
}

function markSearchIndexBuilt(engine: Engine): void {
  const written = engine.settings.set<SearchIndexBuilt>(BUILT_SETTING, {
    format: INDEX_FORMAT,
    builtAt: Date.now(),
  });
  if (!written.ok) throw new Error(written.error.message);
}

export function registerRebuildSearchIndexJob(engine: Engine): void {
  registerJobHandler(REBUILD_SEARCH_INDEX_JOB, (_payload, context) =>
    rebuildSearchIndex(engine, context));
}

export function rebuildSearchIndex(
  engine: Engine,
  context: Pick<JobHandlerContext, "signal">,
): Promise<SearchIndexRebuild> {
  return engine.withLocalMedia(async () => {
    const result: SearchIndexRebuild = { indexed: 0, current: 0, skipped: 0, failed: 0, failures: [] };
    for (const artifact of engine.artifacts.list().filter(isSearchableArtifact)) {
      context.signal.throwIfAborted();
      try {
        result[await rebuildArtifact(engine, artifact, context.signal)] += 1;
      } catch (error) {
        context.signal.throwIfAborted();
        recordFailure(result, artifact.artifactId, error);
      }
    }
    markSearchIndexBuilt(engine);
    return result;
  });
}

async function rebuildArtifact(
  engine: Engine,
  artifact: Artifact,
  signal: AbortSignal,
): Promise<RebuildOutcome> {
  const coverage = engine.search.coverage(artifact.artifactId);
  if (coverage.ok && coverage.value.state === "ready") return "current";
  const work = engine.jobs.artifactWork.read(artifact.artifactId);
  if (!work.ok) throw new Error(work.error.message);
  if (work.value && work.value.status !== "ready") return "skipped";
  await registerMissingMediaStreams(engine, artifact.artifactId, signal);
  await indexArtifact(engine, artifact.artifactId, signal);
  return "indexed";
}

function recordFailure(
  result: SearchIndexRebuild,
  artifactId: string,
  error: unknown,
): void {
  result.failed += 1;
  if (result.failures.length >= MAX_REPORTED_FAILURES) return;
  result.failures.push({
    artifactId,
    message: error instanceof Error ? error.message : String(error),
  });
}
