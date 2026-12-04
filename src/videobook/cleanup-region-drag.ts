import type { CleanupRegion } from '../../server/src/video-cleanup/model'

export interface CleanupPoint {
  x: number
  y: number
}

export type CleanupHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

export type CleanupDragMode =
  | { kind: 'draw' }
  | { kind: 'move' }
  | { kind: 'resize'; handle: CleanupHandle }

type HandleSide = 0 | 0.5 | 1

export const CLEANUP_HANDLES: readonly CleanupHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

const MIN_SIZE = 0.001

const HANDLE_SIDES: Readonly<Record<CleanupHandle, { x: HandleSide; y: HandleSide }>> = {
  nw: { x: 0, y: 0 },
  n: { x: 0.5, y: 0 },
  ne: { x: 1, y: 0 },
  e: { x: 1, y: 0.5 },
  se: { x: 1, y: 1 },
  s: { x: 0.5, y: 1 },
  sw: { x: 0, y: 1 },
  w: { x: 0, y: 0.5 },
}

export function cleanupUnit(value: number): number {
  return Math.max(0, Math.min(1, value))
}

export function isCleanupHandle(value: string | null | undefined): value is CleanupHandle {
  return CLEANUP_HANDLES.some((handle) => handle === value)
}

export function cleanupHandlePoint(region: CleanupRegion, handle: CleanupHandle): CleanupPoint {
  const side = HANDLE_SIDES[handle]
  return { x: region.x + region.width * side.x, y: region.y + region.height * side.y }
}

function drawRegion(region: CleanupRegion, start: CleanupPoint, at: CleanupPoint): CleanupRegion {
  return {
    ...region,
    x: Math.min(at.x, start.x),
    y: Math.min(at.y, start.y),
    width: Math.max(MIN_SIZE, Math.abs(at.x - start.x)),
    height: Math.max(MIN_SIZE, Math.abs(at.y - start.y)),
  }
}

function moveRegion(region: CleanupRegion, start: CleanupPoint, at: CleanupPoint): CleanupRegion {
  return {
    ...region,
    x: Math.max(0, Math.min(1 - region.width, region.x + at.x - start.x)),
    y: Math.max(0, Math.min(1 - region.height, region.y + at.y - start.y)),
  }
}

function resizeSpan(low: number, high: number, side: HandleSide, at: number): [number, number] {
  if (side === 0) return [Math.min(at, high - MIN_SIZE), high]
  if (side === 1) return [low, Math.max(at, low + MIN_SIZE)]
  return [low, high]
}

function resizeRegion(region: CleanupRegion, handle: CleanupHandle, at: CleanupPoint): CleanupRegion {
  const side = HANDLE_SIDES[handle]
  const [left, right] = resizeSpan(region.x, region.x + region.width, side.x, at.x)
  const [top, bottom] = resizeSpan(region.y, region.y + region.height, side.y, at.y)
  return { ...region, x: left, y: top, width: right - left, height: bottom - top }
}

export function dragCleanupRegion(
  mode: CleanupDragMode,
  region: CleanupRegion,
  start: CleanupPoint,
  at: CleanupPoint,
): CleanupRegion {
  if (mode.kind === 'draw') return drawRegion(region, start, at)
  if (mode.kind === 'move') return moveRegion(region, start, at)
  return resizeRegion(region, mode.handle, at)
}
