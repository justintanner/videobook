import { describe, expect, it } from 'vitest'
import { validateCleanupRegions, type CleanupRegion } from '../../server/src/video-cleanup/model'
import { CLEANUP_HANDLES, cleanupHandlePoint, cleanupUnit, dragCleanupRegion, isCleanupHandle } from '@/videobook/cleanup-region-drag'

const BOX: CleanupRegion = { id: 'box', x: 0.2, y: 0.3, width: 0.4, height: 0.2, start: 0, end: 2 }

function edges(region: CleanupRegion) {
  return {
    left: Number(region.x.toFixed(6)),
    top: Number(region.y.toFixed(6)),
    right: Number((region.x + region.width).toFixed(6)),
    bottom: Number((region.y + region.height).toFixed(6)),
  }
}

describe('cleanup region drag', () => {
  it('draws from either direction and keeps a minimum size', () => {
    const drawn = dragCleanupRegion({ kind: 'draw' }, BOX, { x: 0.6, y: 0.7 }, { x: 0.1, y: 0.2 })
    expect(edges(drawn)).toEqual({ left: 0.1, top: 0.2, right: 0.6, bottom: 0.7 })
    const dot = dragCleanupRegion({ kind: 'draw' }, BOX, { x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 })
    expect(dot.width).toBeGreaterThan(0)
    expect(dot.height).toBeGreaterThan(0)
  })

  it('moves a box without letting it leave the picture', () => {
    const moved = dragCleanupRegion({ kind: 'move' }, BOX, { x: 0.3, y: 0.3 }, { x: 0.9, y: 0.95 })
    expect(edges(moved)).toEqual({ left: 0.6, top: 0.8, right: 1, bottom: 1 })
    expect(moved.start).toBe(BOX.start)
    expect(moved.end).toBe(BOX.end)
  })

  it('resizes from every corner and edge while the opposite sides stay put', () => {
    const at = { x: 0.05, y: 0.9 }
    const resized = Object.fromEntries(CLEANUP_HANDLES.map((handle) => [handle, edges(dragCleanupRegion({ kind: 'resize', handle }, BOX, cleanupHandlePoint(BOX, handle), at))]))
    expect(resized).toEqual({
      nw: { left: 0.05, top: 0.499, right: 0.6, bottom: 0.5 },
      n: { left: 0.2, top: 0.499, right: 0.6, bottom: 0.5 },
      ne: { left: 0.2, top: 0.499, right: 0.201, bottom: 0.5 },
      e: { left: 0.2, top: 0.3, right: 0.201, bottom: 0.5 },
      se: { left: 0.2, top: 0.3, right: 0.201, bottom: 0.9 },
      s: { left: 0.2, top: 0.3, right: 0.6, bottom: 0.9 },
      sw: { left: 0.05, top: 0.3, right: 0.6, bottom: 0.9 },
      w: { left: 0.05, top: 0.3, right: 0.6, bottom: 0.5 },
    })
  })

  it('keeps every dragged box valid for the remover', () => {
    const points = [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0.5, y: 0.1 }]
    const boxes = CLEANUP_HANDLES.flatMap((handle) => points.map((at, index) => ({
      ...dragCleanupRegion({ kind: 'resize', handle }, BOX, cleanupHandlePoint(BOX, handle), at),
      id: `${handle}-${index}`,
    })))
    expect(() => validateCleanupRegions(boxes, 2)).not.toThrow()
  })

  it('reads handle names and clamps pointer positions to the picture', () => {
    expect(isCleanupHandle('se')).toBe(true)
    expect(isCleanupHandle('true')).toBe(false)
    expect(isCleanupHandle(null)).toBe(false)
    expect(cleanupUnit(-0.2)).toBe(0)
    expect(cleanupUnit(1.4)).toBe(1)
    expect(cleanupHandlePoint(BOX, 'se')).toEqual({ x: BOX.x + BOX.width, y: BOX.y + BOX.height })
  })
})
