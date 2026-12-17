import { zoomHold, zoomWindowAt, type ZoomPlan, type ZoomWindow } from "./zoom.js";

const MAX_TILE_WIDTH = 320;
const MIN_TILE_WIDTH = 120;
const MAX_SHEET_HEIGHT = 2400;
const TILE_GAP = 4;

const ZOOM_STILL_COLUMNS = 4;

export type ZoomStill = {
  seconds: number;
  window: ZoomWindow;
};

export type ZoomStillRow = {
  index: number;
  holdStartSeconds: number;
  holdEndSeconds: number;
  middleSeconds: number;
  visible: ZoomWindow;
  stills: ZoomStill[];
};

export type ZoomStillLayout = {
  columns: number;
  tileWidth: number;
  tileHeight: number;
};

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

function evenBelow(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

function frameTime(seconds: number, fps: number): number {
  return Number((Math.round(seconds * fps) / fps).toFixed(6));
}

export function zoomStillRows(plan: ZoomPlan): ZoomStillRow[] {
  return plan.zooms.map((zoom) => {
    const hold = zoomHold(plan, zoom);
    const start = frameTime(hold.startSeconds, plan.sourceFps);
    const end = frameTime(hold.endSeconds, plan.sourceFps);
    const middle = frameTime((hold.startSeconds + hold.endSeconds) / 2, plan.sourceFps);
    return {
      index: zoom.index,
      holdStartSeconds: start,
      holdEndSeconds: end,
      middleSeconds: middle,
      visible: zoomWindowAt(plan, middle),
      stills: [start, middle, end].map((seconds) => ({ seconds, window: zoomWindowAt(plan, seconds) })),
    };
  });
}

export function zoomStillLayout(rows: number, sourceWidth: number, sourceHeight: number): ZoomStillLayout {
  const rowHeight = Math.floor((MAX_SHEET_HEIGHT - TILE_GAP) / Math.max(1, rows)) - TILE_GAP;
  const widthForHeight = Math.floor((rowHeight * sourceWidth) / sourceHeight);
  const tileWidth = evenBelow(Math.min(MAX_TILE_WIDTH, Math.max(MIN_TILE_WIDTH, widthForHeight)));
  return { columns: ZOOM_STILL_COLUMNS, tileWidth, tileHeight: even((tileWidth * sourceHeight) / sourceWidth) };
}
