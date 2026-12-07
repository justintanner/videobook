import { describe, expect, it } from 'vitest'
import type { NotebookGridSlot } from 'videobook-engine'
import {
  notebookLinkRegionPad,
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
  gap: 24,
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
  it('pads a lone member by its nesting level', () => {
    expect(notebookLinkRegionPad(0)).toBe(3)
    expect(notebookLinkRegionPad(2)).toBe(11)
    expect(notebookLinkRegionPad(5)).toBe(11)
    expect(notebookLinkRegionRects({ members: [slot(0, 0)], blocked: [], level: 0, grid }))
      .toEqual([{ left: -3, top: -3, right: 243, bottom: 203 }])
  })

  it('rounds a lone member into a single rounded rectangle', () => {
    const path = notebookLinkRegionPath({ members: [slot(0, 0)], blocked: [], level: 0, grid })

    expect(count(path, 'M')).toBe(1)
    expect(count(path, 'A')).toBe(4)
    expect(path.endsWith('Z')).toBe(true)
  })

  it('fills the gap between neighbouring members so they read as one shape', () => {
    const input = { members: [slot(0, 1), slot(0, 2)], blocked: [], level: 1, grid }

    expect(notebookLinkRegionRects(input)).toContainEqual({ left: 504, right: 528, top: -7, bottom: 207 })
    expect(count(notebookLinkRegionPath(input), 'A')).toBe(4)
  })

  it('routes a far member through the outer gutter instead of between two other cards', () => {
    const input = {
      members: [slot(0, 1), slot(0, 2), slot(2, 1)],
      blocked: [slot(0, 0), slot(1, 1), slot(1, 2), slot(3, 0), slot(3, 1), slot(3, 2)],
      level: 2,
      grid,
    }
    const rects = notebookLinkRegionRects(input)
    const besideSecondRow = { left: 240, right: 264, top: 224, bottom: 424 }
    const betweenSecondRowCards = { left: 504, right: 528, top: 224, bottom: 424 }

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

    expect(count(notebookLinkRegionPath({ members: ring, blocked: [], level: 0, grid }), 'M')).toBe(2)
  })

  it('draws nothing for a group with no cells on the board', () => {
    expect(notebookLinkRegionPath({ members: [], blocked: [], level: 0, grid })).toBe('')
  })
})
