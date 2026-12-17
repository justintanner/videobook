import { join } from "node:path";
import type { Engine } from "videobook-engine";
import { findVideoFile } from "videobook-engine";
import { z } from "zod";
import type { ContactSheetResult } from "../jobs/frame-sheet.js";
import { queue } from "../queue.js";
import { sheetImage, withSheetScratch } from "./sheet-image.js";
import type { ToolDef, ToolResult } from "./tool-def.js";
import { resolveVideoAssetReference } from "./video-source-reference.js";
import { parseVideoTimestamp, videoTimestampSchema } from "./video-time-input.js";

const SHEET_TIMEOUT_MS = 300_000;
const SHEET_READING = "Frames in time order, left to right and top to bottom. Each label is the frame's time in seconds.";
const GRID_READING = " The grid lines are tenths of the frame, so a point's place across and down reads as focus_x and focus_y.";

type ContactSheetArgs = {
  asset_id: string;
  book_id: string;
  notebook_id?: string;
  start?: string | number;
  end?: string | number;
  interval?: number;
  count?: number;
  columns?: number;
  tile_width?: number;
  grid?: boolean;
};

function errorResult(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function videoPathOf(engine: Engine, assetId: string): Promise<string> {
  const manifest = await engine.files.manifest(assetId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  const video = findVideoFile(manifest.value.files);
  if (!video) throw new Error(`No video file found in asset ${assetId}`);
  return join(manifest.value.path, video.name);
}

function sheetRequest(args: ContactSheetArgs): Record<string, number> {
  const start = parseVideoTimestamp(args.start, "start");
  const end = parseVideoTimestamp(args.end, "end");
  return {
    ...(start === undefined ? {} : { start }),
    ...(end === undefined ? {} : { end }),
    ...(args.interval === undefined ? {} : { interval: args.interval }),
    ...(args.count === undefined ? {} : { count: args.count }),
    ...(args.columns === undefined ? {} : { columns: args.columns }),
    ...(args.tile_width === undefined ? {} : { tile_width: args.tile_width }),
  };
}

function sheetAnswer(assetId: string, sheet: ContactSheetResult, grid: boolean): Record<string, unknown> {
  return {
    asset_id: assetId,
    start_seconds: sheet.startSeconds,
    interval_seconds: Number(sheet.intervalSeconds.toFixed(4)),
    frames: sheet.times.map((seconds, index) => ({
      seconds,
      row: Math.floor(index / sheet.columns) + 1,
      column: (index % sheet.columns) + 1,
    })),
    sheet: {
      columns: sheet.columns,
      rows: sheet.rows,
      tile_width: sheet.tileWidth,
      tile_height: sheet.tileHeight,
      width: sheet.width,
      height: sheet.height,
      reading: grid ? SHEET_READING + GRID_READING : SHEET_READING,
    },
  };
}

async function contactSheet(engine: Engine, args: ContactSheetArgs): Promise<ToolResult> {
  const assetId = resolveVideoAssetReference(engine, args.asset_id, args.notebook_id);
  const videoPath = await videoPathOf(engine, assetId);
  const request = sheetRequest(args);
  const grid = args.grid === true;
  return withSheetScratch("videobook-contact-sheet-", async (scratchDir) => {
    const sheet = await queue.enqueueAndWait<ContactSheetResult>(`contact-sheet-${assetId}-${Date.now()}`, {
      type: "contact_sheet",
      bookId: args.book_id,
      videoPath,
      scratchDir,
      request,
      grid,
    }, SHEET_TIMEOUT_MS);
    return {
      content: [{ type: "text" as const, text: JSON.stringify(sheetAnswer(assetId, sheet, grid)) }],
      images: [await sheetImage(sheet.sheetPath)],
    };
  });
}

export function contactSheetDef(engine: Engine): ToolDef {
  return {
    name: "contact_sheet",
    description: "Look at a video: one picture of its frames between start and end, each labelled with its time, to find the moment for a cut, a sound or a zoom. Give interval (seconds between frames) or count (default 24 frames, spread evenly). grid true draws tenths of the frame on every picture for reading focus_x and focus_y. Read-only, local and free; the picture comes back with the result and nothing is saved in the book.",
    annotations: {
      title: "Contact sheet",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    schema: {
      asset_id: z.string().describe("Video asset ID or notebook reference such as @a1"),
      book_id: z.string().describe("Book id"),
      notebook_id: z.string().uuid().optional().describe("Notebook UUID when asset_id is a grid reference and the book has several notebooks"),
      start: videoTimestampSchema.optional().describe("Time of the first frame (default 0)"),
      end: videoTimestampSchema.optional().describe("Time of the last frame (default the end of the clip)"),
      interval: z.number().positive().optional().describe("Seconds between frames, for example 0.0833 for 12 a second; not with count"),
      count: z.number().int().min(1).max(120).optional().describe("Number of frames, spread evenly (default 24); not with interval"),
      columns: z.number().int().min(1).max(120).optional().describe("Pictures in a row (default 8 for upright video, 5 for wide)"),
      tile_width: z.number().min(96).max(1280).optional().describe("Width of each picture in pixels (default fits the sheet to about 1920)"),
      grid: z.boolean().optional().describe("Draw tenths of the frame on each picture"),
    },
    handler: async (args) => {
      try {
        return await contactSheet(engine, args as ContactSheetArgs);
      } catch (error) {
        return errorResult(`Contact sheet failed: ${messageOf(error)}`);
      }
    },
  };
}
