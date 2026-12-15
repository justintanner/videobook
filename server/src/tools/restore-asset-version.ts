import { join } from "node:path";
import {
  findAudioFile,
  findPrimaryMediaFile,
  findVideoFile,
  type ArtifactKind,
  type ArtifactManifestFile,
  type Engine,
} from "videobook-engine";
import { z } from "zod";
import { currentStreams } from "../current-media-streams.js";
import { probeVideo } from "../ffmpeg.js";
import { registerMediaStreams } from "../jobs/process-video.js";
import type { ToolDef } from "./tool-def.js";

function streamSourceFile(kind: ArtifactKind, files: ArtifactManifestFile[]): ArtifactManifestFile | null {
  if (kind === "video") return findVideoFile(files);
  if (kind === "final") return findPrimaryMediaFile(files, kind);
  if (kind === "audio") return findAudioFile(files, kind);
  return null;
}

async function registerRestoredStreams(engine: Engine, artifactId: string): Promise<void> {
  const artifact = engine.artifacts.get(artifactId);
  if (!artifact.ok) throw new Error(artifact.error.message);
  const manifest = await engine.files.manifest(artifactId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  const file = streamSourceFile(artifact.value.kind, manifest.value.files);
  if (!file) return;
  if (currentStreams(engine, artifactId, [file]).length > 0) return;
  const probe = await probeVideo(join(manifest.value.path, file.name));
  await registerMediaStreams(engine, artifactId, file.name, probe);
}

async function streamRegistrationWarning(engine: Engine, artifactId: string): Promise<string | undefined> {
  try {
    await registerRestoredStreams(engine, artifactId);
    return undefined;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return `Its media streams could not be registered, so the timeline cannot use it yet: ${message}`;
  }
}

export function restoreAssetVersionDef(engine: Engine): ToolDef {
  return {
    name: "restore_asset_version",
    description: "Restore an asset from an immutable revision as a new revision",
    schema: {
      asset_id: z
        .string()
        .describe("Stable artifact UUID, or the slug of an active artifact"),
      commit_hash: z.string().describe("DoltLite revision hash to restore from"),
      book_id: z.string().describe("Book id"),
    },
    handler: async (args) => {
      const { asset_id, commit_hash } = args as { asset_id: string; commit_hash: string; book_id: string };
      const artifact = engine.artifacts.get(asset_id);
      const artifactId = artifact.ok ? artifact.value.artifactId : asset_id;
      const restored = await engine.history.restoreArtifact(
        artifactId,
        commit_hash,
      );
      if (!restored.ok) {
        return {
          isError: true as const,
          content: [{ type: "text" as const, text: restored.error.message }],
        };
      }
      const warning = await streamRegistrationWarning(engine, artifactId);

      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify({
            status: "restored",
            asset_id: artifactId,
            from_commit: commit_hash,
            new_commit: restored.value.hash,
            ...(warning ? { warning } : {}),
          }),
        }],
      };
    },
  };
}
