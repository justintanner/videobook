import { useRef, type PointerEvent } from 'react'
import type { CleanupRegion } from '../../server/src/video-cleanup/model'
import {
  cleanupUnit,
  dragCleanupRegion,
  isCleanupHandle,
  type CleanupDragMode,
  type CleanupPoint,
} from './cleanup-region-drag'

interface CleanupDrag {
  start: CleanupPoint
  region: CleanupRegion
  mode: CleanupDragMode
}

interface CleanupGrab {
  region: CleanupRegion | null
  mode: CleanupDragMode
}

interface CleanupRegionDragOptions {
  regions: readonly CleanupRegion[]
  duration: number
  disabled: boolean
  maxRegions: number
  onStart: (region: CleanupRegion) => void
  onChange: (region: CleanupRegion) => void
}

export interface CleanupRegionDragHandlers {
  onPointerDown: (event: PointerEvent<HTMLElement>) => void
  onPointerMove: (event: PointerEvent<HTMLElement>) => void
  onPointerUp: (event: PointerEvent<HTMLElement>) => void
  onPointerCancel: (event: PointerEvent<HTMLElement>) => void
}

function pointerPoint(event: PointerEvent<HTMLElement>): CleanupPoint {
  const box = event.currentTarget.getBoundingClientRect()
  return { x: cleanupUnit((event.clientX - box.left) / box.width), y: cleanupUnit((event.clientY - box.top) / box.height) }
}

function grabbedRegion(target: EventTarget | null, regions: readonly CleanupRegion[]): CleanupGrab {
  const element = target instanceof Element ? target.closest('[data-region]') : null
  const region = regions.find((entry) => entry.id === element?.getAttribute('data-region')) ?? null
  if (!region) return { region: null, mode: { kind: 'draw' } }
  const handle = element?.getAttribute('data-handle')
  return { region, mode: isCleanupHandle(handle) ? { kind: 'resize', handle } : { kind: 'move' } }
}

function newRegion(at: CleanupPoint, duration: number): CleanupRegion {
  return { id: crypto.randomUUID(), x: at.x, y: at.y, width: 0.001, height: 0.001, start: 0, end: duration }
}

export function useCleanupRegionDrag(options: CleanupRegionDragOptions): CleanupRegionDragHandlers {
  const drag = useRef<CleanupDrag | null>(null)

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (options.disabled || !options.duration || event.button !== 0) return
    const start = pointerPoint(event)
    const grab = grabbedRegion(event.target, options.regions)
    if (!grab.region && options.regions.length >= options.maxRegions) return
    const region = grab.region ?? newRegion(start, options.duration)
    drag.current = { start, region, mode: grab.mode }
    options.onStart(region)
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const current = drag.current
    if (!current) return
    options.onChange(dragCleanupRegion(current.mode, current.region, current.start, pointerPoint(event)))
  }

  const finish = (event: PointerEvent<HTMLElement>) => {
    drag.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  return { onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish }
}
