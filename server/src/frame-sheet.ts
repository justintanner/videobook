import { readdir } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { runFfmpeg } from "./ffmpeg.js";
import { pixelText } from "./pixel-text.js";
import { segmentText } from "./segment-digits.js";

const SHEET_BACKGROUND = "#030907";
const LABEL_FILL = "#e1ffed";
const LABEL_BACKING = "rgba(3, 9, 7, 0.78)";
const OUTLINE_STROKE = "#f4b740";
const GRID_STROKE = "rgba(99, 199, 216, 0.55)";
const GRID_STRONG_STROKE = "rgba(99, 199, 216, 0.9)";
const TILE_GAP = 4;
const LABEL_PADDING = 3;
const MIN_LABEL_HEIGHT = 9;
const MAX_LABEL_HEIGHT = 22;
const GRID_DIVISIONS = 10;
const GRID_LABEL_MIN_TILE = 300;
const JPEG_QUALITY = 82;
const SEGMENT_LABEL = /^[0-9.:\- ]*$/u;

export type FractionRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type SheetTile = {
  path: string;
  label: string;
  outline?: FractionRect;
  grid?: boolean;
};

export type SheetLayout = {
  columns: number;
  tileWidth: number;
  tileHeight: number;
};

export type FrameSheet = {
  jpeg: Buffer;
  width: number;
  height: number;
  columns: number;
  rows: number;
};

type FrameSeries = {
  startSeconds: number;
  fps: number;
  frameOffsets: readonly number[];
  width: number;
  height: number;
};

type SingleFrame = {
  seconds: number;
  width: number;
  height: number;
  crop?: FractionRect;
};

type TileOrigin = { left: number; top: number };

function filterNumber(value: number): string {
  return Number(value.toFixed(6)).toString();
}

export async function extractFrameSeries(videoPath: string, series: FrameSeries, scratchDir: string, signal?: AbortSignal): Promise<string[]> {
  const picked = series.frameOffsets.map((offset) => `eq(n,${offset})`).join("+");
  await runFfmpeg([
    "-y",
    "-ss", filterNumber(series.startSeconds),
    "-i", videoPath,
    "-vf", `fps=${filterNumber(series.fps)},select='${picked}',scale=${series.width}:${series.height}`,
    "-fps_mode", "passthrough",
    "-frames:v", String(series.frameOffsets.length),
    "-q:v", "3",
    "-an",
    join(scratchDir, "series-%04d.jpg"),
  ], { signal });
  const written = (await readdir(scratchDir)).filter((name) => /^series-\d{4}\.jpg$/u.test(name)).sort();
  return written.map((name) => join(scratchDir, name));
}

function cropFilter(crop: FractionRect): string {
  const width = `trunc(iw*${filterNumber(crop.width)}/2)*2`;
  const height = `trunc(ih*${filterNumber(crop.height)}/2)*2`;
  return `crop=${width}:${height}:iw*${filterNumber(crop.x)}:ih*${filterNumber(crop.y)},`;
}

export async function extractFrameAt(videoPath: string, frame: SingleFrame, outputPath: string, signal?: AbortSignal): Promise<void> {
  await runFfmpeg([
    "-y",
    "-ss", filterNumber(Math.max(0, frame.seconds)),
    "-i", videoPath,
    "-frames:v", "1",
    "-vf", `${frame.crop ? cropFilter(frame.crop) : ""}scale=${frame.width}:${frame.height}`,
    "-q:v", "3",
    "-an",
    outputPath,
  ], { signal });
}

function tileOrigin(index: number, layout: SheetLayout): TileOrigin {
  const column = index % layout.columns;
  const row = Math.floor(index / layout.columns);
  return {
    left: TILE_GAP + column * (layout.tileWidth + TILE_GAP),
    top: TILE_GAP + row * (layout.tileHeight + TILE_GAP),
  };
}

function labelHeight(layout: SheetLayout): number {
  return Math.min(MAX_LABEL_HEIGHT, Math.max(MIN_LABEL_HEIGHT, Math.round(layout.tileHeight * 0.055)));
}

function labelSvg(label: string, origin: TileOrigin, layout: SheetLayout): string {
  if (label === "") return "";
  const draw = SEGMENT_LABEL.test(label) ? segmentText : pixelText;
  const text = draw(label, { x: origin.left + 2 * LABEL_PADDING, y: origin.top + 2 * LABEL_PADDING, height: labelHeight(layout), fill: LABEL_FILL });
  const backing = `<rect x="${origin.left + LABEL_PADDING}" y="${origin.top + LABEL_PADDING}" width="${text.width + 2 * LABEL_PADDING}" height="${text.height + 2 * LABEL_PADDING}" fill="${LABEL_BACKING}"/>`;
  return backing + text.svg;
}

function outlineSvg(outline: FractionRect, origin: TileOrigin, layout: SheetLayout): string {
  const x = origin.left + outline.x * layout.tileWidth;
  const y = origin.top + outline.y * layout.tileHeight;
  const width = outline.width * layout.tileWidth;
  const height = outline.height * layout.tileHeight;
  return `<rect x="${filterNumber(x)}" y="${filterNumber(y)}" width="${filterNumber(width)}" height="${filterNumber(height)}" fill="none" stroke="${OUTLINE_STROKE}" stroke-width="2"/>`;
}

function gridLine(step: number, origin: TileOrigin, layout: SheetLayout): string {
  const stroke = step === GRID_DIVISIONS / 2 ? GRID_STRONG_STROKE : GRID_STROKE;
  const x = Math.round(origin.left + (step / GRID_DIVISIONS) * layout.tileWidth) + 0.5;
  const y = Math.round(origin.top + (step / GRID_DIVISIONS) * layout.tileHeight) + 0.5;
  const vertical = `<line x1="${x}" y1="${origin.top}" x2="${x}" y2="${origin.top + layout.tileHeight}" stroke="${stroke}" stroke-width="1"/>`;
  const horizontal = `<line x1="${origin.left}" y1="${y}" x2="${origin.left + layout.tileWidth}" y2="${y}" stroke="${stroke}" stroke-width="1"/>`;
  return vertical + horizontal;
}

function backedText(text: string, x: number, y: number, height: number): string {
  const drawn = segmentText(text, { x: x + 2, y: y + 2, height, fill: LABEL_FILL });
  return `<rect x="${x}" y="${y}" width="${drawn.width + 4}" height="${drawn.height + 4}" fill="${LABEL_BACKING}"/>${drawn.svg}`;
}

function gridNumbers(step: number, origin: TileOrigin, layout: SheetLayout): string {
  if (layout.tileWidth < GRID_LABEL_MIN_TILE) return "";
  const height = MIN_LABEL_HEIGHT;
  const across = Math.round(origin.left + (step / GRID_DIVISIONS) * layout.tileWidth) + 2;
  const down = Math.round(origin.top + (step / GRID_DIVISIONS) * layout.tileHeight) + 2;
  return backedText(String(step), across, origin.top + layout.tileHeight - height - 8, height)
    + backedText(String(step), origin.left + layout.tileWidth - 14, down, height);
}

function gridSvg(origin: TileOrigin, layout: SheetLayout): string {
  const steps = Array.from({ length: GRID_DIVISIONS - 1 }, (_, index) => index + 1);
  return steps.map((step) => gridLine(step, origin, layout) + gridNumbers(step, origin, layout)).join("");
}

function tileSvg(tile: SheetTile, index: number, layout: SheetLayout): string {
  const origin = tileOrigin(index, layout);
  return [
    tile.grid ? gridSvg(origin, layout) : "",
    tile.outline ? outlineSvg(tile.outline, origin, layout) : "",
    labelSvg(tile.label, origin, layout),
  ].join("");
}

export function sheetSize(tileCount: number, layout: SheetLayout): { width: number; height: number; rows: number } {
  const rows = Math.max(1, Math.ceil(tileCount / layout.columns));
  return {
    width: TILE_GAP + layout.columns * (layout.tileWidth + TILE_GAP),
    height: TILE_GAP + rows * (layout.tileHeight + TILE_GAP),
    rows,
  };
}

export async function composeFrameSheet(tiles: readonly SheetTile[], layout: SheetLayout): Promise<FrameSheet> {
  if (tiles.length === 0) throw new Error("A frame sheet needs at least one frame");
  const size = sheetSize(tiles.length, layout);
  const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}">${tiles.map((tile, index) => tileSvg(tile, index, layout)).join("")}</svg>`;
  const pictures = await Promise.all(tiles.map(async (tile, index) => ({
    input: await sharp(tile.path).resize(layout.tileWidth, layout.tileHeight, { fit: "fill" }).toBuffer(),
    ...tileOrigin(index, layout),
  })));
  const jpeg = await sharp({ create: { width: size.width, height: size.height, channels: 3, background: SHEET_BACKGROUND } })
    .composite([...pictures, { input: Buffer.from(overlay), left: 0, top: 0 }])
    .jpeg({ quality: JPEG_QUALITY, chromaSubsampling: "4:4:4" })
    .toBuffer();
  return { jpeg, width: size.width, height: size.height, columns: layout.columns, rows: size.rows };
}
