import type { Engine } from "videobook-engine";
import { z } from "zod";
import { join } from "node:path";
import { queue } from "../queue.js";
import { findVideoFile } from "videobook-engine";
import { probeVideo, type ProbeResult } from "../ffmpeg.js";
import type { ToolDef, ToolResult } from "./tool-def.js";
import { toolError } from "./_shared.js";
import { extractNotebookFrame, resolveExtractionTarget } from "../notebook-extraction.js";

async function extractFrame(
  videoAssetId: string,
  bookId: string,
  mode: "first" | "last" | "custom",
  engine: Engine,
  customTimestamp?: number,
): Promise<{ isError?: true; content: Array<{ type: "text"; text: string }> }> {
  const sourceArtifact = engine.artifacts.get(videoAssetId);
  if (!sourceArtifact.ok) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: sourceArtifact.error.message }],
    };
  }
  const manifestResult = await engine.files.manifest(videoAssetId);
  if (!manifestResult.ok) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: manifestResult.error.message }],
    };
  }

  const manifest = manifestResult.value;
  const videoFile = findVideoFile(manifest.files);
  if (!videoFile) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: `No video file found in asset ${videoAssetId}` }],
    };
  }

  const videoPath = join(manifest.path, videoFile.name);

  let probe: ProbeResult;
  try {
    probe = await probeVideo(videoPath);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      isError: true,
      content: [{ type: "text" as const, text: `Failed to probe video: ${msg}` }],
    };
  }

  if (!Number.isFinite(probe.videoDuration) || probe.videoDuration <= 0 || probe.width <= 0 || probe.height <= 0) {
    return {
      isError: true,
      content: [{ type: "text", text: "Source has no decodable video duration" }],
    };
  }
  const frameSeconds = probe.fps > 0 ? 1 / probe.fps : 0.1;
  const lastTimestamp = Math.max(0, probe.videoDuration - frameSeconds - 0.000001);
  const requestedTimestamp = mode === "custom"
    ? customTimestamp ?? 0
    : mode === "first" ? 0.1 : probe.videoDuration - 0.1;
  const timestamp = Math.max(0, Math.min(requestedTimestamp, lastTimestamp));

  const baseName = sourceArtifact.value.label ?? sourceArtifact.value.artifactId;
  const imageName = mode === "custom"
    ? `${baseName}-frame-${String(Math.round(timestamp * 100) / 100).replace(".", "-")}s`
    : `${baseName}-${mode}-frame`;

  const assetResult = await engine.artifacts.create("image", imageName);
  if (!assetResult.ok) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: `Failed to create image asset: ${assetResult.error.message}` }],
    };
  }

  const { artifactId: imageAssetId, path: imageAssetDir } = assetResult.value;

  const jobId = `extract-frame-${imageAssetId}-${Date.now()}`;

  await queue.enqueue(jobId, {
    type: "extract_frame",
    inputPath: videoPath,
    timestamp,
    imageAssetId,
    imageAssetDir,
    sourceVideoId: videoAssetId,
    bookId,
    width: probe.width,
    height: probe.height,
    mode,
  } as unknown as Record<string, unknown>);

  return {
    content: [{
      type: "text" as const,
      text: JSON.stringify({ image_asset_id: imageAssetId, source_video: videoAssetId, job_id: jobId, status: "enqueued" }),
    }],
  };
}

type ExtractFrameArgs = {
  asset_id?: string;
  book_id: string;
  notebook_id?: string;
  cell_id?: string;
  frame?: "first" | "last";
  timestamp?: number;
  label?: string;
  expected_revision?: string;
};

function extractCellFrame(engine: Engine, args: ExtractFrameArgs, notebookId: string, cellId: string): Promise<ToolResult> {
  return extractNotebookFrame(engine, {
    bookId: args.book_id,
    notebookId,
    cellId,
    frameMode: args.frame ?? "time",
    ...(args.frame ? {} : { timestampSeconds: args.timestamp }),
    ...(args.label === undefined ? {} : { label: args.label }),
    ...(args.expected_revision === undefined ? {} : { expectedRevision: args.expected_revision }),
  });
}

export function extractFrameDef(engine: Engine): ToolDef {
  return {
    name: "extract_frame",
    description: "Save one video frame as a JPEG image: the first frame, the last frame, or the frame at timestamp seconds. Pass asset_id for a new image asset, or notebook_id with cell_id for a new image cell wired to that video cell.",
    schema: {
      book_id: z.string().describe("Book UUID"),
      asset_id: z.string().optional().describe("Video artifact id; omit when passing cell_id"),
      notebook_id: z.string().uuid().optional().describe("Notebook holding cell_id"),
      cell_id: z.string().uuid().optional().describe("Video-producing notebook cell to extract from, instead of asset_id"),
      frame: z.enum(["first", "last"]).optional().describe("Take the first or last frame instead of the frame at timestamp"),
      timestamp: z.number().min(0).optional().describe("Seconds into the video; required unless frame is set"),
      label: z.string().optional().describe("Label for the new image cell; cell_id only"),
      expected_revision: z.string().min(1).optional()
        .describe("Reject the extraction when the notebook has moved past this revision; cell_id only"),
    },
    handler: async (rawArgs) => {
      const args = rawArgs as ExtractFrameArgs;
      const target = resolveExtractionTarget(args);
      if (typeof target === "string") return toolError(target);
      if (!args.frame && typeof args.timestamp !== "number") {
        return toolError("timestamp is required unless frame is first or last");
      }
      if (target.kind === "cell") return extractCellFrame(engine, args, target.notebookId, target.cellId);
      if (args.frame) return extractFrame(target.assetId, args.book_id, args.frame, engine);
      return extractFrame(target.assetId, args.book_id, "custom", engine, args.timestamp);
    },
  };
}
