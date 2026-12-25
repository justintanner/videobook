import { join } from "node:path";
import {
  findAudioFile,
  findVideoFile,
  type Artifact,
  type ArtifactManifestFile,
  type Engine,
  type MediaStreamKind,
} from "videobook-engine";
import { probeVideo } from "./ffmpeg.js";
import { registerMediaStreams } from "./jobs/process-video.js";

export async function registerMissingMediaStreams(
  engine: Engine,
  artifactId: string,
  signal: AbortSignal,
): Promise<void> {
  const artifact = engine.artifacts.get(artifactId);
  if (!artifact.ok) throw new Error(artifact.error.message);
  const kind = primaryStreamKind(artifact.value);
  if (!kind) return;
  const manifest = await engine.files.manifest(artifactId);
  if (!manifest.ok) {
    throw Object.assign(new Error(manifest.error.message), {
      name: manifest.error.code,
      error: manifest.error,
    });
  }
  const file = primaryStreamFile(artifact.value, kind, manifest.value.files);
  if (!file) throw new Error(`No ${kind} source is available for indexing`);
  const streams = engine.streams.list(artifactId);
  if (!streams.ok) throw new Error(streams.error.message);
  if (streams.value.some((stream) => stream.kind === kind && stream.objectHash === file.objectHash)) return;
  const probe = await probeVideo(join(manifest.value.path, file.name), { signal });
  if (!(kind === "video" ? probe.videoStream : probe.audioStream)) {
    throw new Error(`No usable ${kind} stream is available for indexing`);
  }
  await registerMediaStreams(engine, artifactId, file.name, probe);
}

function primaryStreamKind(artifact: Pick<Artifact, "kind">): MediaStreamKind | null {
  if (artifact.kind === "video" || artifact.kind === "final") return "video";
  return artifact.kind === "audio" ? "audio" : null;
}

function primaryStreamFile(
  artifact: Pick<Artifact, "kind">,
  kind: MediaStreamKind,
  files: ArtifactManifestFile[],
): ArtifactManifestFile | null {
  return kind === "video" ? findVideoFile(files) : findAudioFile(files, artifact.kind);
}
