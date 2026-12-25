import { findPrimaryMediaFile, type Engine } from "videobook-engine";
import { appendDiagnostic } from "../diagnostics.js";
import { enqueueOptions } from "../queue.js";
import { isSearchableArtifact, SEARCH_INDEX_JOB } from "./search-index.js";

export async function enqueueSearchIndex(engine: Engine, artifactId: string): Promise<void> {
  try {
    const artifact = engine.artifacts.get(artifactId);
    if (!artifact.ok) throw new Error(artifact.error.message);
    if (!isSearchableArtifact(artifact.value)) return;
    const manifest = await engine.withLocalMedia(() => engine.files.manifest(artifactId));
    if (!manifest.ok) throw Object.assign(new Error(manifest.error.message), { name: manifest.error.code });
    const source = findPrimaryMediaFile(manifest.value.files, artifact.value.kind);
    if (!source) throw new Error("No media source is available for indexing");
    engine.jobs.queue.enqueue(enqueueOptions(`search-index:${artifactId}:${source.objectHash}`, {
      type: SEARCH_INDEX_JOB, prepareStreams: true, assetId: artifactId, bookId: engine.book.get().bookId,
    }));
  } catch (error) {
    await appendDiagnostic(engine, "search-index-deferred", { artifactId, error }).catch(() => undefined);
  }
}
