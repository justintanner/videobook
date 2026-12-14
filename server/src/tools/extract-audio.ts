import type { Artifact, Engine } from "videobook-engine";
import { z } from "zod";
import { join } from "node:path";
import { queue } from "../queue.js";
import { findVideoFile } from "videobook-engine";
import { probeVideo, type ProbeResult } from "../ffmpeg.js";
import { validateMediaOutputPaths } from "../media-output-path.js";
import type { ToolDef, ToolResult } from "./tool-def.js";
import { toolError } from "./_shared.js";
import { extractNotebookAudio, resolveExtractionTarget } from "../notebook-extraction.js";

function deriveAudioName(source: Artifact): string {
  return `ext-${source.label ?? source.artifactId}`;
}

type ExtractAudioArgs = {
  asset_id?: string;
  book_id: string;
  notebook_id?: string;
  cell_id?: string;
  destination?: { asset_id: string; filename: string };
  range?: { start_s?: number; duration_s?: number };
  label?: string;
  expected_revision?: string;
};

async function extractCellAudio(engine: Engine, args: ExtractAudioArgs, notebookId: string, cellId: string): Promise<ToolResult> {
  if (args.destination !== undefined) return toolError("destination applies only to asset_id, not cell_id");
  return await extractNotebookAudio(engine, {
    bookId: args.book_id,
    notebookId,
    cellId,
    ...(args.range?.start_s === undefined ? {} : { startSeconds: args.range.start_s }),
    ...(args.range?.duration_s === undefined ? {} : { durationSeconds: args.range.duration_s }),
    ...(args.label === undefined ? {} : { label: args.label }),
    ...(args.expected_revision === undefined ? {} : { expectedRevision: args.expected_revision }),
  });
}

async function extractAssetAudio(engine: Engine, args: ExtractAudioArgs, asset_id: string): Promise<ToolResult> {
  const { book_id, destination } = args;
  const sourceArtifact = engine.artifacts.get(asset_id);
  if (!sourceArtifact.ok) {
    return {
      isError: true as const,
      content: [{ type: "text" as const, text: sourceArtifact.error.message }],
    };
  }
  const manifestResult = await engine.files.manifest(asset_id);
  if (!manifestResult.ok) {
    return {
      isError: true as const,
      content: [{ type: "text" as const, text: manifestResult.error.message }],
    };
  }

  const manifest = manifestResult.value;
  const videoFile = findVideoFile(manifest.files);
  if (!videoFile) {
    return {
      isError: true as const,
      content: [{ type: "text" as const, text: `No video file found in asset ${asset_id}` }],
    };
  }

  const videoPath = join(manifest.path, videoFile.name);

  let probe: ProbeResult;
  try {
    probe = await probeVideo(videoPath);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      isError: true as const,
      content: [{ type: "text" as const, text: `Failed to probe video: ${msg}` }],
    };
  }

  if (!probe.hasAudio) {
    return {
      isError: true as const,
      content: [{ type: "text" as const, text: `Video has no audio stream: ${asset_id}` }],
    };
  }
  const audioDuration = probe.audioDuration ?? probe.duration;
  const rangeStart = args.range?.start_s ?? 0;
  if (args.range && (!Number.isFinite(audioDuration) || rangeStart >= audioDuration)) {
    return {
      isError: true as const,
      content: [{ type: "text" as const, text: "Audio range must start before the source audio ends." }],
    };
  }
  const range = args.range
    ? { start_s: rangeStart, duration_s: args.range.duration_s ?? audioDuration - rangeStart }
    : undefined;

  let audioAssetId: string;
  let audioAssetDir: string;
  let outputPath: string;
  const destinationMode = destination !== undefined;

  if (destination !== undefined) {
    try {
      [destination.filename] = await validateMediaOutputPaths(engine, destination.asset_id, [destination.filename], ".mp3");
    } catch (error) {
      return {
        isError: true as const,
        content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }],
      };
    }
    const destManifest = await engine.files.manifest(destination.asset_id);
    if (!destManifest.ok) {
      return {
        isError: true as const,
        content: [{ type: "text" as const, text: `Destination asset ${destination.asset_id} not found: ${destManifest.error.message}` }],
      };
    }
    audioAssetId = destination.asset_id;
    audioAssetDir = destManifest.value.path;
    outputPath = join(audioAssetDir, destination.filename);
  } else {
    const audioName = deriveAudioName(sourceArtifact.value);
    const assetResult = await engine.artifacts.create("audio", audioName);
    if (!assetResult.ok) {
      return {
        isError: true as const,
        content: [{ type: "text" as const, text: `Failed to create audio asset: ${assetResult.error.message}` }],
      };
    }
    audioAssetId = assetResult.value.artifactId;
    audioAssetDir = assetResult.value.path;
    outputPath = join(audioAssetDir, "original.mp3");
  }

  const jobId = `extract-audio-${audioAssetId}-${Date.now()}`;
  const payload = {
    type: "extract_audio",
    inputPath: videoPath,
    outputPath,
    audioAssetId,
    audioAssetDir,
    sourceVideoId: asset_id,
    bookId: book_id,
    destination: destinationMode ? { filename: destination!.filename } : undefined,
    range,
  } as unknown as Record<string, unknown>;

  // Destination mode synchronously awaits the ffmpeg + commit so the
  // caller (PlanViewer bootstrap) knows the file is on disk before
  // gating RUN VIDEO. The auto-mint path keeps fire-and-forget so the
  // sidebar shows a pending aud-* tile while the job runs.
  if (destinationMode) {
    try {
      await queue.enqueueAndWait(jobId, payload);
    } catch (err) {
      return {
        isError: true as const,
        content: [{
          type: "text" as const,
          text: `Audio extract failed: ${err instanceof Error ? err.message : String(err)}`,
        }],
      };
    }
    return {
      content: [{
        type: "text" as const,
        text: JSON.stringify({
          destination: { asset_id: audioAssetId, filename: destination!.filename },
          source_video: asset_id,
          job_id: jobId,
          status: "completed",
        }),
      }],
    };
  }

  await queue.enqueue(jobId, payload);
  return {
    content: [{
      type: "text" as const,
      text: JSON.stringify({
        audio_asset_id: audioAssetId,
        source_video: asset_id,
        job_id: jobId,
        status: "enqueued",
      }),
    }],
  };
}

export function extractAudioDef(engine: Engine): ToolDef {
  return {
    name: "extract_audio",
    description: "Extract a video's audio as MP3 into a new audio asset, or as a file inside an existing asset with destination. Pass notebook_id with cell_id instead of asset_id to extract from a video cell into a new audio cell wired to it. range limits it to a time window.",
    schema: {
      asset_id: z.string().optional().describe("Video artifact id; omit when passing cell_id"),
      book_id: z.string().describe("Book UUID"),
      notebook_id: z.string().uuid().optional().describe("Notebook holding cell_id"),
      cell_id: z.string().uuid().optional().describe("Video-producing notebook cell to extract from, instead of asset_id"),
      label: z.string().optional().describe("Label for the new audio cell; cell_id only"),
      expected_revision: z.string().min(1).optional()
        .describe("Reject the extraction when the notebook has moved past this revision; cell_id only"),
      destination: z
        .object({
          asset_id: z.string().describe("Existing artifact id to write the mp3 into"),
          filename: z.string().describe("Filename for the mp3 inside the destination asset (e.g. \"s1.mp3\")"),
        })
        .optional()
        .describe(
          "When set, write the mp3 to <destination.asset_id>/<destination.filename> instead of minting a fresh audio asset. asset_id only",
        ),
      range: z
        .object({
          start_s: z.number().min(0).optional().describe("Start offset in seconds (inclusive); default 0"),
          duration_s: z.number().positive().optional().describe("Duration in seconds; default to the end of the source"),
        })
        .optional()
        .describe(
          "When set, extract only this time window from the source.",
        ),
    },
    handler: async (rawArgs) => {
      const args = rawArgs as ExtractAudioArgs;
      const target = resolveExtractionTarget(args);
      if (typeof target === "string") return toolError(target);
      if (target.kind === "cell") return extractCellAudio(engine, args, target.notebookId, target.cellId);
      return extractAssetAudio(engine, args, target.assetId);
    },
  };
}
