import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { planContactSheet, sheetTimeLabel, type ContactSheetRequest } from "../contact-sheet.js";
import { probeVideo, type ProbeResult } from "../ffmpeg.js";
import { composeFrameSheet, extractFrameAt, extractFrameSeries, type FrameSheet, type SheetLayout, type SheetTile } from "../frame-sheet.js";
import { registerJobHandler } from "../queue.js";
import type { ZoomInput, ZoomWindow } from "../zoom.js";
import { zoomStillLayout, zoomStillRows, type ZoomStillRow } from "../zoom-stills.js";
import { displaySize, zoomPlanFor } from "./zoom-video.js";

const SHEET_FILE = "sheet.jpg";

type SheetJob = {
  bookId: string;
  videoPath: string;
  scratchDir: string;
};

type ContactSheetPayload = SheetJob & {
  type: "contact_sheet";
  request: ContactSheetRequest;
  grid: boolean;
};

type ZoomPreviewPayload = SheetJob & {
  type: "zoom_preview";
  zooms: ZoomInput[];
};

type SheetShape = {
  sheetPath: string;
  width: number;
  height: number;
  columns: number;
  rows: number;
  tileWidth: number;
  tileHeight: number;
};

export type ContactSheetResult = SheetShape & {
  startSeconds: number;
  intervalSeconds: number;
  times: number[];
};

export type ZoomPreviewResult = SheetShape & {
  sourceWidth: number;
  sourceHeight: number;
  zooms: ZoomStillRow[];
};

function durationOf(source: ProbeResult): number {
  return source.videoDuration > 0 ? source.videoDuration : source.duration;
}

async function saveSheet(scratchDir: string, sheet: FrameSheet, layout: SheetLayout): Promise<SheetShape> {
  const sheetPath = join(scratchDir, SHEET_FILE);
  await writeFile(sheetPath, sheet.jpeg);
  return {
    sheetPath,
    width: sheet.width,
    height: sheet.height,
    columns: sheet.columns,
    rows: sheet.rows,
    tileWidth: layout.tileWidth,
    tileHeight: layout.tileHeight,
  };
}

async function contactSheet(job: ContactSheetPayload, signal: AbortSignal): Promise<ContactSheetResult> {
  const source = await probeVideo(job.videoPath, { signal });
  if (source.videoCodec === null) throw new Error("The asset has no usable video stream");
  const size = displaySize(source);
  const plan = planContactSheet(job.request, { durationSeconds: durationOf(source), fps: source.fps, ...size });
  const paths = await extractFrameSeries(job.videoPath, {
    startSeconds: plan.startSeconds,
    fps: source.fps,
    frameOffsets: plan.frameOffsets,
    width: plan.tileWidth,
    height: plan.tileHeight,
  }, job.scratchDir, signal);
  if (paths.length === 0) throw new Error("No frame could be read in that range");
  const times = plan.times.slice(0, paths.length);
  const layout = { columns: Math.min(plan.columns, paths.length), tileWidth: plan.tileWidth, tileHeight: plan.tileHeight };
  const tiles = paths.map((path, index) => ({ path, label: sheetTimeLabel(times[index]!), grid: job.grid }));
  const sheet = await composeFrameSheet(tiles, layout);
  return {
    ...await saveSheet(job.scratchDir, sheet, layout),
    startSeconds: plan.startSeconds,
    intervalSeconds: plan.intervalSeconds,
    times,
  };
}

function fractionRect(window: ZoomWindow): { x: number; y: number; width: number; height: number } {
  return { x: window.x, y: window.y, width: window.width, height: window.height };
}

async function zoomRowTiles(job: ZoomPreviewPayload, row: ZoomStillRow, layout: SheetLayout, signal: AbortSignal): Promise<SheetTile[]> {
  const size = { width: layout.tileWidth, height: layout.tileHeight };
  const wholePath = join(job.scratchDir, `zoom-${row.index}-whole.jpg`);
  await extractFrameAt(job.videoPath, { seconds: row.middleSeconds, ...size }, wholePath, signal);
  const whole: SheetTile = { path: wholePath, label: String(row.index + 1), outline: fractionRect(row.visible), grid: true };
  const stills: SheetTile[] = [];
  for (const [position, still] of row.stills.entries()) {
    const path = join(job.scratchDir, `zoom-${row.index}-still-${position}.jpg`);
    await extractFrameAt(job.videoPath, { seconds: still.seconds, crop: fractionRect(still.window), ...size }, path, signal);
    stills.push({ path, label: sheetTimeLabel(still.seconds) });
  }
  return [whole, ...stills];
}

async function zoomPreview(job: ZoomPreviewPayload, signal: AbortSignal): Promise<ZoomPreviewResult> {
  const source = await probeVideo(job.videoPath, { signal });
  if (source.videoCodec === null) throw new Error("The asset has no usable video stream");
  const size = displaySize(source);
  const rows = zoomStillRows(zoomPlanFor(source, job.zooms));
  const layout = zoomStillLayout(rows.length, size.width, size.height);
  const tiles: SheetTile[] = [];
  for (const row of rows) tiles.push(...await zoomRowTiles(job, row, layout, signal));
  const sheet = await composeFrameSheet(tiles, layout);
  return { ...await saveSheet(job.scratchDir, sheet, layout), sourceWidth: size.width, sourceHeight: size.height, zooms: rows };
}

export function registerFrameSheetJobs(): void {
  registerJobHandler("contact_sheet", (payload, ctx) => contactSheet(payload as unknown as ContactSheetPayload, ctx.signal));
  registerJobHandler("zoom_preview", (payload, ctx) => zoomPreview(payload as unknown as ZoomPreviewPayload, ctx.signal));
}
