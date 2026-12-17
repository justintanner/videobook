const DEFAULT_COUNT = 24;
const MAX_TILES = 120;
const MIN_TILE_WIDTH = 96;
const MAX_TILE_WIDTH = 1280;
const SINGLE_TILE_WIDTH = 540;
const SHEET_WIDTH = 1920;
const MAX_SHEET_HEIGHT = 8192;
const PORTRAIT_COLUMNS = 8;
const LANDSCAPE_COLUMNS = 5;
const TILE_GAP = 4;
const FRAME_EPSILON = 1e-6;

export type ContactSheetRequest = {
  start?: number;
  end?: number;
  interval?: number;
  count?: number;
  columns?: number;
  tile_width?: number;
};

export type ContactSheetSource = {
  durationSeconds: number;
  fps: number;
  width: number;
  height: number;
};

export type ContactSheetPlan = {
  startSeconds: number;
  intervalSeconds: number;
  frameOffsets: number[];
  times: number[];
  columns: number;
  tileWidth: number;
  tileHeight: number;
};

type Spacing = { intervalSeconds: number; count: number };

function formatSeconds(seconds: number): string {
  return `${Number(seconds.toFixed(3))} s`;
}

function requireFinite(name: string, value: number): void {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${name} must be a number`);
}

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

function sheetRange(request: ContactSheetRequest, source: ContactSheetSource): { startSeconds: number; endSeconds: number } {
  const lastFrame = Math.max(0, (Math.round(source.durationSeconds * source.fps) - 1) / source.fps);
  const start = request.start ?? 0;
  const end = request.end ?? source.durationSeconds;
  requireFinite("start", start);
  requireFinite("end", end);
  if (start < 0) throw new Error(`start must be 0 or more; got ${start}`);
  if (start > lastFrame) {
    throw new Error(`start is ${formatSeconds(start)}, but the clip's last frame is at ${formatSeconds(lastFrame)}`);
  }
  if (end <= start) throw new Error(`end (${formatSeconds(end)}) must be after start (${formatSeconds(start)})`);
  return {
    startSeconds: Math.floor(start * source.fps + FRAME_EPSILON) / source.fps,
    endSeconds: Math.min(end, lastFrame),
  };
}

function spacingFromInterval(interval: number, span: number, fps: number): Spacing {
  requireFinite("interval", interval);
  if (interval <= 0) throw new Error(`interval must be greater than 0; got ${interval}`);
  const intervalSeconds = Math.max(interval, 1 / fps);
  const count = Math.floor(span / intervalSeconds + FRAME_EPSILON) + 1;
  if (count > MAX_TILES) {
    throw new Error(`That is ${count} frames; a sheet holds up to ${MAX_TILES}. Use a longer interval or a shorter range.`);
  }
  return { intervalSeconds, count };
}

function spacingFromCount(requested: number, span: number, fps: number): Spacing {
  requireFinite("count", requested);
  if (!Number.isInteger(requested) || requested < 1 || requested > MAX_TILES) {
    throw new Error(`count must be a whole number from 1 to ${MAX_TILES}; got ${requested}`);
  }
  const framesInSpan = Math.floor(span * fps + FRAME_EPSILON) + 1;
  const count = Math.min(requested, framesInSpan);
  if (count === 1) return { intervalSeconds: 1 / fps, count };
  return { intervalSeconds: Math.max(span / (count - 1), 1 / fps), count };
}

function spacing(request: ContactSheetRequest, span: number, fps: number): Spacing {
  if (request.interval !== undefined && request.count !== undefined) {
    throw new Error("Give interval or count, not both");
  }
  if (request.interval !== undefined) return spacingFromInterval(request.interval, span, fps);
  return spacingFromCount(request.count ?? DEFAULT_COUNT, span, fps);
}

function columnsFor(request: ContactSheetRequest, count: number, portrait: boolean): number {
  if (request.columns === undefined) return Math.min(count, portrait ? PORTRAIT_COLUMNS : LANDSCAPE_COLUMNS);
  requireFinite("columns", request.columns);
  if (!Number.isInteger(request.columns) || request.columns < 1 || request.columns > MAX_TILES) {
    throw new Error(`columns must be a whole number from 1 to ${MAX_TILES}; got ${request.columns}`);
  }
  return Math.min(request.columns, count);
}

function tileWidthFor(request: ContactSheetRequest, count: number, columns: number, sourceWidth: number): number {
  if (request.tile_width !== undefined) {
    requireFinite("tile_width", request.tile_width);
    if (request.tile_width < MIN_TILE_WIDTH || request.tile_width > MAX_TILE_WIDTH) {
      throw new Error(`tile_width must be from ${MIN_TILE_WIDTH} to ${MAX_TILE_WIDTH}; got ${request.tile_width}`);
    }
    return even(request.tile_width);
  }
  if (count === 1) return even(Math.min(SINGLE_TILE_WIDTH, Math.max(MIN_TILE_WIDTH, sourceWidth)));
  const fitted = Math.floor((SHEET_WIDTH - TILE_GAP) / columns) - TILE_GAP;
  return even(Math.min(360, Math.max(MIN_TILE_WIDTH, fitted)));
}

export function planContactSheet(request: ContactSheetRequest, source: ContactSheetSource): ContactSheetPlan {
  if (source.durationSeconds <= 0 || source.fps <= 0) throw new Error("The clip has no frames to show");
  const range = sheetRange(request, source);
  const { intervalSeconds, count } = spacing(request, range.endSeconds - range.startSeconds, source.fps);
  const portrait = source.height > source.width;
  const columns = columnsFor(request, count, portrait);
  const tileWidth = tileWidthFor(request, count, columns, source.width);
  const tileHeight = even((tileWidth * source.height) / source.width);
  const rows = Math.ceil(count / columns);
  if (rows * (tileHeight + TILE_GAP) + TILE_GAP > MAX_SHEET_HEIGHT) {
    throw new Error(`The sheet would be taller than ${MAX_SHEET_HEIGHT} pixels. Use fewer frames, more columns or a smaller tile_width.`);
  }
  const frameOffsets = Array.from({ length: count }, (_, index) => Math.floor(index * intervalSeconds * source.fps + FRAME_EPSILON));
  const times = frameOffsets.map((offset) => Number((range.startSeconds + offset / source.fps).toFixed(3)));
  return { startSeconds: range.startSeconds, intervalSeconds, frameOffsets, times, columns, tileWidth, tileHeight };
}

export function sheetTimeLabel(seconds: number): string {
  return seconds.toFixed(2);
}
