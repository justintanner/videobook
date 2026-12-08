import { describe, expect, it } from 'vitest'
import type { NotebookGridSlot } from 'videobook-engine'
import {
  NOTEBOOK_LINK_REGION_PAD,
  notebookLinkHeaderScale,
  notebookLinkRegionPath,
  notebookLinkRegionRects,
  type NotebookLinkRegionGrid,
  type NotebookLinkRegionRect,
} from './notebook-link-regions'

const grid: NotebookLinkRegionGrid = {
  originX: 0,
  originY: 0,
  cellWidth: 240,
  cellHeight: 200,
  columnGap: 24,
  rowGap: 56,
}

function slot(row: number, column: number): NotebookGridSlot {
  return { row, column }
}

function count(path: string, command: string): number {
  return path.split(' ').filter((token) => token === command).length
}

function overlaps(rect: NotebookLinkRegionRect, area: NotebookLinkRegionRect): boolean {
  return rect.left < area.right && area.left < rect.right && rect.top < area.bottom && area.top < rect.bottom
}

describe('notebook link regions', () => {
  it('pads a lone member on every side', () => {
    expect(NOTEBOOK_LINK_REGION_PAD).toBe(6)
    expect(notebookLinkRegionRects({ members: [slot(0, 0)], blocked: [], grid, header: null }))
      .toEqual([{ left: -6, top: -6, right: 246, bottom: 206 }])
  })

  it('reaches up into the row gutter to hold the header line', () => {
    const input = {
      members: [slot(1, 0), slot(1, 1)],
      blocked: [],
      grid,
      header: { row: 1, firstColumn: 0, lastColumn: 1, height: 26 },
    }

    expect(notebookLinkRegionRects(input)).toContainEqual({ left: -6, right: 510, top: 224, bottom: 250 })
    expect(count(notebookLinkRegionPath(input), 'M')).toBe(1)
    expect(notebookLinkRegionPath(input).startsWith('M ')).toBe(true)
  })

  it('scales the header with the board detail but never past the row gutter', () => {
    expect(notebookLinkHeaderScale(1)).toBe(1)
    expect(notebookLinkHeaderScale(0.8)).toBe(0.8)
    expect(notebookLinkHeaderScale(2)).toBeCloseTo(36 / 26)
    expect(notebookLinkHeaderScale(Number.NaN)).toBe(1)
  })

  it('rounds a lone member into a single rounded rectangle', () => {
    const path = notebookLinkRegionPath({ members: [slot(0, 0)], blocked: [], grid, header: null })

    expect(count(path, 'M')).toBe(1)
    expect(count(path, 'A')).toBe(4)
    expect(path.endsWith('Z')).toBe(true)
  })

  it('fills the gap between neighbouring members so they read as one shape', () => {
    const input = { members: [slot(0, 1), slot(0, 2)], blocked: [], grid, header: null }

    expect(notebookLinkRegionRects(input)).toContainEqual({ left: 504, right: 528, top: -6, bottom: 206 })
    expect(count(notebookLinkRegionPath(input), 'A')).toBe(4)
  })

  it('routes a far member through the outer gutter instead of between two other cards', () => {
    const input = {
      members: [slot(0, 1), slot(0, 2), slot(2, 1)],
      blocked: [slot(0, 0), slot(1, 1), slot(1, 2), slot(3, 0), slot(3, 1), slot(3, 2)],
      grid,
      header: null,
    }
    const rects = notebookLinkRegionRects(input)
    const besideSecondRow = { left: 240, right: 264, top: 256, bottom: 456 }
    const betweenSecondRowCards = { left: 504, right: 528, top: 256, bottom: 456 }

    expect(rects.some((rect) => rect.left >= besideSecondRow.left
      && rect.right <= besideSecondRow.right
      && rect.top <= besideSecondRow.top
      && rect.bottom >= besideSecondRow.bottom)).toBe(true)
    expect(rects.some((rect) => overlaps(rect, betweenSecondRowCards))).toBe(false)
    expect(count(notebookLinkRegionPath(input), 'M')).toBe(1)
  })

  it('keeps a hole where members surround an empty square', () => {
    const ring = [
      slot(0, 0), slot(0, 1), slot(0, 2),
      slot(1, 0), slot(1, 2),
      slot(2, 0), slot(2, 1), slot(2, 2),
    ]

    expect(count(notebookLinkRegionPath({ members: ring, blocked: [], grid, header: null }), 'M')).toBe(2)
  })

  it('draws nothing for a group with no cells on the board', () => {
    expect(notebookLinkRegionPath({ members: [], blocked: [], grid, header: null })).toBe('')
  })
})
