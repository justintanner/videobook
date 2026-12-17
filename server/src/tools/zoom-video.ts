import { join } from "node:path";
import type { Engine } from "videobook-engine";
import { findVideoFile } from "videobook-engine";
import { z } from "zod";
import { probeVideo } from "../ffmpeg.js";
import type { ZoomPreviewResult } from "../jobs/frame-sheet.js";
import { zoomPlanFor, type ZoomVideoResult } from "../jobs/zoom-video.js";
import { queue } from "../queue.js";
import { BUILTIN_SOUND_IDS } from "../sound-effects/catalog.js";
import type { ZoomInput, ZoomPlan, ZoomWindow } from "../zoom.js";
import type { ZoomStillRow } from "../zoom-stills.js";
import { copyForEdit, discardEditCopy, editCopyFields, type EditCopy, type EditOutput } from "./edit-copy.js";
import { sheetImage, withSheetScratch } from "./sheet-image.js";
import type { ToolDef, ToolResult } from "./tool-def.js";

const JOB_TIMEOUT_MS = 1_800_000;
const PREVIEW_TIMEOUT_MS = 300_000;
const PREVIEW_READING = "One row per zoom, in time order. The first picture is the whole frame at the middle of the hold: the amber box is the part the zoom shows, and the grid lines are tenths of the frame. The next three are the picture as it will look at the start, the middle and the end of the hold. Each label is the time in seconds.";

const zoomSchema = z.object({
  start_seconds: z.number().describe("When the picture starts to zoom in, in seconds"),
  end_seconds: z.number().optional().describe("When the picture is back to normal; omit it to stay zoomed to the end of the clip"),
  scale: z.number().optional().describe("Magnification at full zoom, from 1.05 to 3 (default 1.3)"),
  focus_x: z.number().optional().describe("Point to zoom toward, from 0 (left edge) to 1 (right edge) (default 0.5)"),
  focus_y: z.number().optional().describe("Point to zoom toward, from 0 (top edge) to 1 (bottom edge) (default 0.5)"),
  ramp_in_seconds: z.number().optional().describe("Seconds the way in takes, from 0 (a hard cut) to 5 (default 0.3)"),
  ramp_out_seconds: z.number().optional().describe("Seconds the way back takes, from 0 (a hard cut) to 5 (default 0.3)"),
  sound: z.enum(BUILTIN_SOUND_IDS).optional().describe("Built-in sound that lands as the zoom reaches full scale"),
  return_sound: z.enum(BUILTIN_SOUND_IDS).optional().describe("Built-in sound that starts as the way back begins; needs end_seconds"),
  sound_volume: z.number().optional().describe("Volume of this zoom's sounds, from 0 to 100 (default 70)"),
});

type ZoomArgs = {
  asset_id: string;
  book_id: string;
  zooms: ZoomInput[];
  preview?: boolean;
  output?: EditOutput;
  name?: string;
};

type ZoomSource = {
  assetId: string;
  assetDir: string;
  inputPath: string;
};

type PreparedZoom = {
  source: ZoomSource;
  plan: ZoomPlan;
};

function errorResult(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function jsonResult(value: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function rounded(value: number): number {
  return Number(value.toFixed(4));
}

async function zoomSource(engine: Engine, assetId: string): Promise<ZoomSource> {
  const manifest = await engine.files.manifest(assetId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  const videoFile = findVideoFile(manifest.value.files);
  if (!videoFile) throw new Error(`No video file found in asset ${assetId}`);
  return { assetId, assetDir: manifest.value.path, inputPath: join(manifest.value.path, videoFile.name) };
}

async function checkedPlan(source: ZoomSource, zooms: ZoomInput[]): Promise<ZoomPlan> {
  const probe = await probeVideo(source.inputPath);
  if (probe.videoCodec === null) throw new Error(`No usable video stream found in asset ${source.assetId}`);
  return zoomPlanFor(probe, zooms);
}

function visibleArea(window: ZoomWindow): Record<string, number> {
  return { x: rounded(window.x), y: rounded(window.y), width: rounded(window.width), height: rounded(window.height) };
}

function previewRow(row: ZoomStillRow, plan: ZoomPlan): Record<string, unknown> {
  const zoom = plan.zooms.find((candidate) => candidate.index === row.index)!;
  return {
    zoom: row.index + 1,
    start_seconds: rounded(zoom.startSeconds),
    end_seconds: zoom.endSeconds === null ? null : rounded(zoom.endSeconds),
    scale: zoom.scale,
    focus_x: zoom.focusX,
    focus_y: zoom.focusY,
    hold_start_seconds: rounded(row.holdStartSeconds),
    hold_end_seconds: rounded(row.holdEndSeconds),
    visible: visibleArea(row.visible),
    stills_seconds: row.stills.map((still) => rounded(still.seconds)),
  };
}

async function previewZoom(args: ZoomArgs, source: ZoomSource, plan: ZoomPlan): Promise<ToolResult> {
  return withSheetScratch("videobook-zoom-preview-", async (scratchDir) => {
    const preview = await queue.enqueueAndWait<ZoomPreviewResult>(`zoom-preview-${source.assetId}-${Date.now()}`, {
      type: "zoom_preview",
      bookId: args.book_id,
      videoPath: source.inputPath,
      scratchDir,
      zooms: args.zooms,
    }, PREVIEW_TIMEOUT_MS);
    const result = jsonResult({
      asset_id: source.assetId,
      status: "preview",
      frame: { width: preview.sourceWidth, height: preview.sourceHeight },
      zooms: preview.zooms.map((row) => previewRow(row, plan)),
      sheet: {
        columns: preview.columns,
        rows: preview.rows,
        tile_width: preview.tileWidth,
        tile_height: preview.tileHeight,
        width: preview.width,
        height: preview.height,
        reading: PREVIEW_READING,
      },
    });
    return { ...result, images: [await sheetImage(preview.sheetPath)] };
  });
}

async function runZoom(engine: Engine, args: ZoomArgs, target: ZoomSource, copy: EditCopy | null): Promise<ToolResult> {
  const cleared = await engine.jobs.failures.clear(target.assetId);
  if (!cleared.ok) throw new Error(cleared.error.message);
  const jobId = `zoom-${target.assetId}-${Date.now()}`;
  const result = await queue.enqueueAndWait<ZoomVideoResult>(jobId, {
    type: "zoom_video",
    inputPath: target.inputPath,
    zooms: args.zooms,
    assetId: target.assetId,
    assetDir: target.assetDir,
    bookId: args.book_id,
  }, JOB_TIMEOUT_MS);
  return jsonResult({
    asset_id: target.assetId,
    ...editCopyFields(copy),
    job_id: jobId,
    status: "completed",
    zooms: result.zooms,
    sounds: result.sounds,
  });
}

async function zoomCopy(engine: Engine, args: ZoomArgs, source: ZoomSource): Promise<ToolResult> {
  const copy = await copyForEdit(engine, { assetId: source.assetId, bookId: args.book_id, name: args.name, suffix: "zoomed" });
  try {
    return await runZoom(engine, args, await zoomSource(engine, copy.assetId), copy);
  } catch (error) {
    await discardEditCopy(engine, copy);
    throw error;
  }
}

async function prepareZoom(engine: Engine, args: ZoomArgs): Promise<PreparedZoom> {
  const source = await zoomSource(engine, String(args.asset_id).replace(/^@/u, ""));
  return { source, plan: await checkedPlan(source, args.zooms) };
}

function applyZoom(engine: Engine, args: ZoomArgs, prepared: PreparedZoom): Promise<ToolResult> {
  if (args.preview === true) return previewZoom(args, prepared.source, prepared.plan);
  if (args.output === "new") return zoomCopy(engine, args, prepared.source);
  return runZoom(engine, args, prepared.source, null);
}

async function zoomVideo(engine: Engine, args: ZoomArgs): Promise<ToolResult> {
  const prepared = await prepareZoom(engine, args).catch((error: unknown) => messageOf(error));
  if (typeof prepared === "string") return errorResult(prepared);
  try {
    return await applyZoom(engine, args, prepared);
  } catch (error) {
    return errorResult(`${args.preview === true ? "Zoom preview" : "Zoom"} failed: ${messageOf(error)}`);
  }
}

export function zoomVideoDef(engine: Engine): ToolDef {
  return {
    name: "zoom_video",
    description: "Zoom in on parts of a video toward a focus point, easing in, holding and returning, with an optional built-in sound. Local and free: one FFmpeg encode, in place with history, or on a copy with output new. preview true changes nothing: it returns each zoom's visible area and a picture of the held frames, to check the framing first.",
    schema: {
      asset_id: z.string().describe("Video asset ID"),
      book_id: z.string().describe("Book id"),
      zooms: z.array(zoomSchema).describe("One to eight zooms that do not overlap"),
      preview: z.boolean().optional().describe("true changes nothing and returns the framing of each zoom"),
      output: z.enum(["in_place", "new"]).optional().describe("in_place rewrites the video (default); new keeps it and zooms a copy placed beside it"),
      name: z.string().min(1).optional().describe("Label for the copy when output is new"),
    },
    handler: (args) => zoomVideo(engine, args as ZoomArgs),
  };
}
