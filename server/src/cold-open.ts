import { join } from "node:path";
import { findCanonicalMediaFile } from "./original-media-file.js";
import type { Engine, NotebookCell, NotebookDocument, NotebookGridSlot } from "videobook-engine";
import { coldOpenRangeError } from "./cold-open-model.js";
import { placeAfterArtifact } from "./notebook-placement.js";

export async function coldOpenSource(engine: Engine, artifactId: string, expectedHash?: string) {
  const artifact = engine.artifacts.get(artifactId);
  if (!artifact.ok) throw new Error(artifact.error.message);
  if (!["video", "final"].includes(artifact.value.kind)) throw new Error("Choose a video for the cold open.");
  const manifest = await engine.files.manifest(artifactId, { includeDotfiles: true });
  if (!manifest.ok) throw new Error(manifest.error.message);
  const file = findCanonicalMediaFile(manifest.value.files, artifact.value.kind);
  if (!file) throw new Error("The source video is missing.");
  if (expectedHash && file.objectHash !== expectedHash) throw new Error("The source video changed. Start again from the current video.");
  const streams = engine.streams.list(artifactId);
  if (!streams.ok) throw new Error(streams.error.message);
  const video = streams.value.find(stream => stream.kind === "video" && stream.sourcePath === file.name && stream.objectHash === file.objectHash);
  if (!video) throw new Error("Wait for the video to finish processing before making a cold open.");
  const durationSeconds = video.durationTicks * video.timeBase.numerator / video.timeBase.denominator;
  const metadata = await engine.metadata.artifacts.read<{ fps?: number }>(artifactId, "original");
  const fps = metadata.ok && metadata.value.fps && metadata.value.fps > 0 ? metadata.value.fps : 30;
  const error = coldOpenRangeError(0, durationSeconds, durationSeconds);
  if (error) throw new Error(error);
  return { artifact: artifact.value, file, manifest: manifest.value, path: join(manifest.value.path, file.name), durationSeconds, fps };
}

export function coldOpenDestination(notebook: NotebookDocument, sourceArtifactId: string): { cells: NotebookCell[]; slot: NotebookGridSlot } {
  return placeAfterArtifact(notebook, sourceArtifactId, "The notebook needs one empty cell for the cold-open copy.");
}
