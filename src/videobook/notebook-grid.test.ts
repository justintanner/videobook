import type { Node } from '@xyflow/react'
import { describe, expect, it } from 'vitest'
import type { NotebookCellType } from 'videobook-engine'
import {
  changedNotebookGridNodes,
  fitNotebookGridCellHeight,
  fitNotebookGridZoom,
  nextNotebookGridSlot,
  normalizeNotebookGridZoom,
  notebookCreationPlacement,
  notebookGrid,
  notebookGridDetailScale,
  notebookGridDropSlot,
  notebookGridFrameSize,
  notebookGridMetrics,
  notebookGridPosition,
  notebookGridRowTop,
  notebookGridScrollReserve,
  notebookGridSquareAt,
  notebookGridSlot,
  notebookGridTag,
  notebookGridViewport,
  openNotebookGridNodeRow,
  projectNotebookGridPosition,
  resolveNotebookGridGroupMove,
  resolveNotebookGridMove,
  snapNotebookGridMove,
  unprojectNotebookGridPosition,
  type NotebookGridData,
} from './notebook-grid'
import {
  nextHorizontalSlotFrom,
  nextVerticalSlotFrom,
  NOTEBOOK_GRID_CAPACITY,
  NOTEBOOK_GRID_COLUMN_COUNT,
  NOTEBOOK_GRID_FULL_ERROR,
  NOTEBOOK_GRID_ROW_COUNT,
} from 'videobook-engine/notebook-grid'
import { notebookRowOpening, type NotebookLaneCell } from '../../server/src/notebook-lanes'
import type { RoundsEdge } from '../../server/src/notebook-rounds'

interface TestData extends NotebookGridData {
  name: string
}

function node(id: string, row: number, column: number): Node<TestData> {
  const slot = { row, column }
  return {
    id,
    position: notebookGridPosition(slot),
    data: { name: id, slot },
  }
}

function laneCell(
  id: string,
  type: NotebookCellType,
  row: number,
  column: number,
): NotebookLaneCell {
  return { id, type, slot: { row, column } }
}

function doc(cells: NotebookLaneCell[], edges: RoundsEdge[] = []): { cells: NotebookLaneCell[]; edges: RoundsEdge[] } {
  return { cells, edges }
}

function laneRow(
  prefix: string,
  type: NotebookCellType,
  row: number,
  count: number,
): NotebookLaneCell[] {
  return Array.from({ length: count }, (_, column) => laneCell(`${prefix}-${column}`, type, row, column))
}

describe('notebook grid', () => {
  it('reserves whole Timeline rows for creation, moves and generation', () => {
    const timeline = { ...node('timeline', 1, 0), data: { ...node('timeline', 1, 0).data, kind: 'timeline' } }
    const cells = [node('source', 0, 7), timeline]
    for (let column = 0; column < 8; column += 1) {
      expect(resolveNotebookGridMove(cells, 'source', { row: 1, column }).map((item) => item.data.slot))
        .toEqual(cells.map((item) => item.data.slot))
    }
    expect(resolveNotebookGridMove(cells, 'timeline', { row: 0, column: 3 }).map((item) => item.data.slot))
      .toEqual(cells.map((item) => item.data.slot))
    expect(resolveNotebookGridMove(cells, 'timeline', { row: 2, column: 5 })[1]?.data.slot).toEqual({ row: 2, column: 0 })
    expect(resolveNotebookGridGroupMove(cells, 'source', ['source', 'timeline'], { row: 0, column: 6 }).map((item) => item.data.slot))
      .toEqual(cells.map((item) => item.data.slot))
    expect(resolveNotebookGridGroupMove(cells, 'source', ['source', 'timeline'], { row: 2, column: 7 }).map((item) => item.data.slot))
      .toEqual([{ row: 2, column: 7 }, { row: 3, column: 0 }])
    const row = laneCell('timeline', 'timeline', 1, 0)
    expect(nextNotebookGridSlot([timeline, ...Array.from({ length: 8 }, (_, column) => node(String(column), 0, column))]))
      .toEqual({ row: 2, column: 0 })
    expect(notebookCreationPlacement('timeline', doc([row, laneCell('image', 'image', 0, 7)])))
      .toEqual({ slot: { row: 2, column: 0 }, makeRoom: false })
    expect(notebookCreationPlacement('generate_video', doc([row, laneCell('image', 'image', 0, 0)])))
      .toEqual({ slot: { row: 2, column: 0 }, makeRoom: false })
    expect(notebookRowOpening([row, laneCell('image', 'image', 0, 0)], 0))
      .toEqual(new Map([['image', { row: 2, column: 0 }]]))
    expect(notebookRowOpening([row, laneCell('image', 'image', 0, 0)], 1)).toBeNull()
    expect(() => notebookCreationPlacement('timeline', doc(Array.from({ length: 64 }, (_, index) => laneCell(`image-${index}`, 'image', index, 7)))))
      .toThrow('empty row')
  })

  it('maps pixels into the fixed @a1 through @bl8 board', () => {
    expect(notebookGridSlot({ x: -800, y: -100 })).toEqual({
      row: 0,
      column: 0,
    })
    expect(notebookGridSlot({
      x: notebookGrid.originX + notebookGrid.columnPitch * 7,
      y: notebookGrid.originY + notebookGrid.rowPitch * 63,
    })).toEqual({ row: 63, column: 7 })
    expect(notebookGridTag({ row: 0, column: 0 })).toBe('@a1')
    expect(notebookGridTag({ row: 0, column: 1 })).toBe('@a2')
    expect(notebookGridTag({ row: 1, column: 0 })).toBe('@b1')
    expect(notebookGridTag({ row: 63, column: 7 })).toBe('@bl8')
  })

  it('snaps a single drag to the nearest bounded square', () => {
    const source = [node('a', 0, 0), node('b', 0, 1)]
    const snapped = snapNotebookGridMove(source, 'a', { row: 100, column: -3 })
    expect(snapped[0]?.position).toEqual(
      notebookGridPosition({ row: NOTEBOOK_GRID_ROW_COUNT - 1, column: 0 }),
    )
    expect(snapped[0]?.data.slot).toEqual({ row: 0, column: 0 })
  })

  it('moves to an empty square without compacting other cells', () => {
    const moved = resolveNotebookGridMove([
      node('a', 0, 0),
      node('b', 1, 1),
    ], 'a', { row: 100, column: -17 })
    expect(moved.map((item) => ({ id: item.id, slot: item.data.slot }))).toEqual([
      { id: 'a', slot: { row: NOTEBOOK_GRID_ROW_COUNT - 1, column: 0 } },
      { id: 'b', slot: { row: 1, column: 1 } },
    ])
  })

  it('swaps both logical slots when a single-cell destination is occupied', () => {
    const swapped = resolveNotebookGridMove([
      node('a', 0, 0),
      node('b', 2, 3),
    ], 'a', { row: 2, column: 3 })
    expect(swapped.map((item) => ({ id: item.id, slot: item.data.slot }))).toEqual([
      { id: 'a', slot: { row: 2, column: 3 } },
      { id: 'b', slot: { row: 0, column: 0 } },
    ])
  })

  it('moves selected cells together while preserving relative slots', () => {
    const moved = resolveNotebookGridGroupMove([
      node('a', 1, 1),
      node('b', 2, 3),
      node('c', 7, 4),
    ], 'a', ['a', 'b'], { row: 4, column: 2 })
    expect(moved.map((item) => item.data.slot)).toEqual([
      { row: 4, column: 2 },
      { row: 5, column: 4 },
      { row: 7, column: 4 },
    ])
  })

  it('rejects group moves that cross an edge or collide', () => {
    const edgeSource = [node('a', 1, 1), node('b', 2, 3)]
    expect(resolveNotebookGridGroupMove(
      edgeSource,
      'a',
      ['a', 'b'],
      { row: 0, column: -1 },
    ).map((item) => item.data.slot)).toEqual(
      edgeSource.map((item) => item.data.slot),
    )

    const collisionSource = [
      node('a', 0, 0),
      node('b', 0, 1),
      node('c', 0, 2),
    ]
    expect(resolveNotebookGridGroupMove(
      collisionSource,
      'a',
      ['a', 'b'],
      { row: 0, column: 1 },
    ).map((item) => item.data.slot)).toEqual(
      collisionSource.map((item) => item.data.slot),
    )
  })

  it('allows selected cells to move through their own source footprint', () => {
    const moved = resolveNotebookGridGroupMove([
      node('a', 0, 0),
      node('b', 0, 1),
    ], 'a', ['a', 'b'], { row: 0, column: 1 })
    expect(moved.map((item) => item.data.slot)).toEqual([
      { row: 0, column: 1 },
      { row: 0, column: 2 },
    ])
  })

  it('returns only cells whose persisted slots changed', () => {
    const source = [node('a', 0, 0), node('b', 2, 3), node('c', 4, 1)]
    const moved = resolveNotebookGridMove(source, 'a', { row: 2, column: 3 })
    expect(changedNotebookGridNodes(source, moved).map((item) => item.id))
      .toEqual(['a', 'b'])
    expect(changedNotebookGridNodes(source, source)).toEqual([])
  })

  it('chooses empty squares in address order and reports a full grid', () => {
    expect(nextNotebookGridSlot([
      node('a', 0, 0),
      node('b', 0, 2),
      node('c', 0, 3),
    ])).toEqual({ row: 0, column: 1 })
    const full = Array.from({ length: NOTEBOOK_GRID_CAPACITY }, (_, index) =>
      node(
        String(index),
        Math.floor(index / NOTEBOOK_GRID_COLUMN_COUNT),
        index % NOTEBOOK_GRID_COLUMN_COUNT,
      ))
    expect(() => nextNotebookGridSlot(full)).toThrow('Notebook grid is full')
  })

  it('adds new media after the stages and starts a new band for a new generator', () => {
    const looseOnly = doc([laneCell('source', 'video', 0, 0), laneCell('image', 'image', 0, 1)])
    expect(notebookCreationPlacement('video', looseOnly)).toEqual({ slot: { row: 0, column: 2 }, makeRoom: false })
    expect(notebookCreationPlacement('generate_video', looseOnly)).toEqual({ slot: { row: 1, column: 0 }, makeRoom: false })
    expect(notebookCreationPlacement('generate_image', doc([]))).toEqual({ slot: { row: 0, column: 0 }, makeRoom: false })

    const banded = doc([
      laneCell('source', 'video', 0, 0),
      laneCell('gen', 'generate_video', 0, 1),
      { ...laneCell('take', 'video', 1, 1), inputs: { producerCellId: 'gen' } },
      laneCell('logo', 'image', 2, 0),
    ], [{ source: 'source', target: 'gen', targetInput: 'video' }])
    expect(notebookCreationPlacement('image', banded)).toEqual({ slot: { row: 2, column: 1 }, makeRoom: false })
    expect(notebookCreationPlacement('generate_video', banded)).toEqual({ slot: { row: 2, column: 0 }, makeRoom: true })
    expect(notebookCreationPlacement('timeline', banded)).toEqual({ slot: { row: 3, column: 0 }, makeRoom: false })
  })

  it('starts new media on a fresh row when the last row belongs to a band', () => {
    const cells = doc([
      laneCell('gen', 'generate_video', 0, 0),
      { ...laneCell('take', 'video', 1, 0), inputs: { producerCellId: 'gen' } },
    ])
    expect(notebookCreationPlacement('audio', cells)).toEqual({ slot: { row: 2, column: 0 }, makeRoom: false })
  })

  it('opens a row in the board and moves the rows below it down', () => {
    const nodes = [
      ...laneRow('source', 'video', 0, 1),
      ...laneRow('gen', 'generate_video', 1, 8),
      ...laneRow('image', 'image', 2, 3),
    ].map((cell) => ({
      id: cell.id,
      position: notebookGridPosition(cell.slot),
      data: { kind: cell.type, slot: cell.slot },
    }))
    const opened = openNotebookGridNodeRow(nodes, 2)
    expect(opened.filter((item) => item.id.startsWith('image')).map((item) => item.data.slot)).toEqual([
      { row: 3, column: 0 },
      { row: 3, column: 1 },
      { row: 3, column: 2 },
    ])
    expect(opened.find((item) => item.id === 'image-1')?.position).toEqual(notebookGridPosition({ row: 3, column: 1 }))
    expect(opened.filter((item) => !item.id.startsWith('image'))).toEqual(nodes.filter((item) => !item.id.startsWith('image')))
  })

  it('stops moving rows at the first empty row and steps over Timeline rows', () => {
    const cells = [
      laneCell('image', 'image', 0, 0),
      laneCell('timeline', 'timeline', 1, 0),
      laneCell('video', 'video', 2, 3),
      laneCell('audio', 'audio', 4, 0),
    ]
    expect(notebookRowOpening(cells, 0)).toEqual(new Map([
      ['image', { row: 2, column: 0 }],
      ['video', { row: 3, column: 3 }],
    ]))
    expect(notebookRowOpening(cells, 3)).toEqual(new Map())
  })

  it('falls back to the first empty square when no row can be opened', () => {
    const cells = doc(Array.from({ length: NOTEBOOK_GRID_ROW_COUNT }, (_, row) => laneCell(`image-${row}`, 'image', row, 0)))
    expect(notebookCreationPlacement('generate_video', cells)).toEqual({ slot: { row: 0, column: 1 }, makeRoom: false })
    expect(notebookCreationPlacement('video', doc([laneCell('image', 'image', 0, 0), laneCell('timeline', 'timeline', 1, 0)])))
      .toEqual({ slot: { row: 0, column: 1 }, makeRoom: false })
    expect(notebookCreationPlacement('generate_video', doc([laneCell('image', 'image', 0, 0), laneCell('timeline', 'timeline', 1, 0)])))
      .toEqual({ slot: { row: 2, column: 0 }, makeRoom: false })
    const full = Array.from({ length: NOTEBOOK_GRID_CAPACITY }, (_, index) => laneCell(
      `image-${index}`,
      'image',
      Math.floor(index / NOTEBOOK_GRID_COLUMN_COUNT),
      index % NOTEBOOK_GRID_COLUMN_COUNT,
    ))
    expect(() => notebookCreationPlacement('generate_video', doc(full))).toThrow(NOTEBOOK_GRID_FULL_ERROR)
  })

  it('scans the grid horizontally and vertically from an anchor', () => {
    expect(nextHorizontalSlotFrom(
      { row: 0, column: 3 },
      [{ row: 0, column: 0 }, { row: 0, column: 1 }, { row: 0, column: 2 }],
    )).toEqual({ row: 0, column: 3 })

    expect(nextVerticalSlotFrom(
      { row: 1, column: 0 },
      [{ row: 1, column: 0 }],
    )).toEqual({ row: 2, column: 0 })

    const full = Array.from({ length: NOTEBOOK_GRID_CAPACITY }, (_, index) => ({
      row: Math.floor(index / NOTEBOOK_GRID_COLUMN_COUNT),
      column: index % NOTEBOOK_GRID_COLUMN_COUNT,
    }))
    expect(() => nextVerticalSlotFrom({ row: 0, column: 0 }, full))
      .toThrow(NOTEBOOK_GRID_FULL_ERROR)
  })

  it('keeps eight columns and grows visible rows to one trailing row', () => {
    expect(notebookGridMetrics([
      { row: 0, column: 0 },
      { row: 9, column: 7 },
    ])).toEqual({
      cellHeight: 200,
      headerRows: { rows: new Set(), gap: 56 },
      rowCount: 11,
      columnCount: 8,
      minColumn: 0,
      maxColumn: 7,
      centerX: 1044,
      width: 2088,
      height: 2440,
    })
    expect(notebookGridMetrics([], {
      viewportWidth: 2048,
      viewportHeight: 900,
      zoom: 0.75,
    })).toEqual({
      cellHeight: 200,
      headerRows: { rows: new Set(), gap: 56 },
      rowCount: 6,
      columnCount: 8,
      minColumn: 0,
      maxColumn: 7,
      centerX: 1044,
      width: 2088,
      height: 1320,
    })
    expect(notebookGridMetrics([]).rowCount).toBe(3)
    expect(notebookGridMetrics([{ row: 63, column: 7 }]).rowCount).toBe(64)
  })

  it('adds rows under the composer so the grid runs behind it and the last row still scrolls clear', () => {
    const slots = [{ row: 9, column: 0 }]
    const docked = notebookGridMetrics(slots, { bottomReserve: 650, zoom: 1 })
    expect(docked.rowCount).toBe(14)
    expect(notebookGridScrollReserve(slots, docked, 650, 1)).toBe(0)
    const chatOnly = notebookGridMetrics(slots, { bottomReserve: 112, zoom: 0.5 })
    expect(chatOnly.rowCount).toBe(12)
    expect(notebookGridScrollReserve(slots, chatOnly, 112, 0.5)).toBe(0)
    expect(notebookGridMetrics(slots, { bottomReserve: 0 }).rowCount).toBe(11)
    const full = [{ row: 62, column: 0 }]
    const capped = notebookGridMetrics(full, { bottomReserve: 650, zoom: 1 })
    expect(capped.rowCount).toBe(64)
    expect(notebookGridScrollReserve(full, capped, 650, 1)).toBe(650)
    expect(notebookGridScrollReserve(slots, docked, 0, 1)).toBe(0)
  })

  it('bounds edge drops and starts the viewport at the top left', () => {
    const metrics = notebookGridMetrics([{ row: 5, column: 0 }])
    expect(notebookGridDropSlot({ x: -100, y: -100 }, metrics))
      .toEqual({ row: 0, column: 0 })
    expect(notebookGridDropSlot({ x: 100_000, y: 100_000 }, metrics))
      .toEqual({ row: NOTEBOOK_GRID_ROW_COUNT - 1, column: NOTEBOOK_GRID_COLUMN_COUNT - 1 })
    expect(notebookGridFrameSize(notebookGridMetrics([]), 1.5)).toEqual({
      width: 3132,
      height: 996,
    })
    expect(notebookGridViewport(metrics, 1.5, -40)).toEqual({
      x: 0,
      y: -40,
      zoom: 1.5,
    })
  })

  it('targets only the visible square surfaces for media drops', () => {
    const metrics = notebookGridMetrics([])
    expect(notebookGridSquareAt({
      x: notebookGrid.originX + notebookGrid.columnPitch + 24,
      y: notebookGrid.originY + notebookGrid.rowPitch * 2 + 36,
    }, metrics)).toEqual({ row: 2, column: 1 })
    expect(notebookGridSquareAt({
      x: notebookGrid.originX + notebookGrid.cellWidth,
      y: notebookGrid.originY + 24,
    }, metrics)).toBeNull()
    expect(notebookGridSquareAt({
      x: notebookGrid.originX + 24,
      y: notebookGrid.originY + notebookGrid.rowPitch * metrics.rowCount,
    }, metrics)).toBeNull()
    expect(notebookGridSquareAt({ x: 0, y: 0 }, metrics))
      .toEqual({ row: 0, column: 0 })
  })

  it('keeps any positive zoom and falls back to 1 for invalid zoom', () => {
    expect(normalizeNotebookGridZoom(0.1)).toBe(0.1)
    expect(normalizeNotebookGridZoom(0.635)).toBe(0.635)
    expect(normalizeNotebookGridZoom(1.2)).toBe(1.2)
    expect(normalizeNotebookGridZoom(0)).toBe(1)
    expect(normalizeNotebookGridZoom(-1)).toBe(1)
    expect(normalizeNotebookGridZoom(Number.NaN)).toBe(1)
  })

  it('fits all eight columns across the full measured width at any size', () => {
    const metrics = notebookGridMetrics([])
    for (const width of [370, 968, 1224, 1384, 1864, 2504, 3784]) {
      const zoom = fitNotebookGridZoom(width)
      const frame = notebookGridFrameSize(metrics, zoom)
      expect(frame.width).toBeCloseTo(width)
      expect(notebookGridViewport(metrics, zoom).zoom).toBe(zoom)
      expect(frame.height).toBeCloseTo(metrics.height * zoom + 24)
    }
    expect(fitNotebookGridZoom(1224) * notebookGrid.cellWidth).toBeCloseTo(140.69, 2)
    expect(fitNotebookGridZoom(2504) * notebookGrid.cellWidth).toBeCloseTo(287.82, 2)
    expect(fitNotebookGridZoom(0)).toBe(1)
    expect(fitNotebookGridZoom(Number.NaN)).toBe(1)
    expect(notebookGridMetrics([], { viewportHeight: 600, zoom: 0.6 }).rowCount).toBe(5)
  })

  it('gives only a row with a group header the taller gap and keeps every other row 24 apart', () => {
    const headerRows = { rows: new Set([1, 3]), gap: 56 }

    expect([0, 1, 2, 3].map((row) => notebookGridRowTop(row, 200, headerRows))).toEqual([0, 256, 480, 736])
    expect(notebookGridRowTop(0, 200, { rows: new Set([0]), gap: 56 })).toBe(56)
    expect(notebookGridRowTop(1, 200, { rows: new Set([1]), gap: 40 })).toBe(240)
    expect(notebookGridPosition({ row: 2, column: 1 }, 200, headerRows)).toEqual({ x: 264, y: 480 })
    expect(notebookGridSlot({ x: 264, y: 480 }, 200, headerRows)).toEqual({ row: 2, column: 1 })
    expect(notebookGridSlot({ x: 0, y: 230 }, 200, headerRows)).toEqual({ row: 1, column: 0 })
    expect(notebookGridSlot({ x: 0, y: 100 }, 200, headerRows)).toEqual({ row: 0, column: 0 })
    expect(projectNotebookGridPosition({ x: 0, y: 448 }, 200, headerRows)).toEqual({ x: 0, y: 480 })
    expect(unprojectNotebookGridPosition({ x: 0, y: 480 }, 200, headerRows)).toEqual({ x: 0, y: 448 })
    expect(unprojectNotebookGridPosition(projectNotebookGridPosition({ x: 0, y: 500 }, 200, headerRows), 200, headerRows))
      .toEqual({ x: 0, y: 500 })

    const metrics = notebookGridMetrics([], { headerRows })
    expect(metrics.height).toBe(480 + 200)
    expect(notebookGridSquareAt({ x: 10, y: 240 }, metrics)).toBeNull()
    expect(notebookGridSquareAt({ x: 10, y: 260 }, metrics)).toEqual({ row: 1, column: 0 })
    expect(notebookGridDropSlot({ x: 0, y: 470 }, metrics)).toEqual({ row: 2, column: 0 })
  })

  it('fits four rows around the taller gap above a group header row', () => {
    const headerRows = { rows: new Set([1]), gap: 56 }
    const zoom = fitNotebookGridZoom(1864)
    const cellHeight = fitNotebookGridCellHeight(720, zoom, headerRows)
    const fourthRow = notebookGridPosition({ row: 3, column: 0 }, cellHeight, headerRows)

    expect((fourthRow.y + cellHeight) * zoom + 24).toBeCloseTo(720)
    expect(cellHeight).toBeLessThan(fitNotebookGridCellHeight(720, zoom))
  })

  it('fits four rows independently of the full grid width and leaves room for badges', () => {
    for (const [width, height] of [[1864, 720], [2504, 620], [2000, 600]]) {
      const zoom = fitNotebookGridZoom(width!)
      const cellHeight = fitNotebookGridCellHeight(height!, zoom)
      const metrics = notebookGridMetrics([], { cellHeight, zoom, viewportHeight: height })
      const fourthRow = notebookGridPosition({ row: 3, column: 0 }, cellHeight)
      expect(notebookGridFrameSize(metrics, zoom).width).toBeCloseTo(width!)
      expect((fourthRow.y + cellHeight) * zoom + 24).toBeCloseTo(height!)
      expect(notebookGridViewport(metrics, zoom).y).toBe(12)
    }
    expect(fitNotebookGridCellHeight(2000, 0.5)).toBe(280)
    expect(fitNotebookGridCellHeight(200, 1)).toBe(120)
    expect(fitNotebookGridCellHeight(Number.NaN, 1)).toBe(200)
  })

  it('keeps resized cells, drop targets and drag positions on the same grid', () => {
    const cellHeight = fitNotebookGridCellHeight(600, fitNotebookGridZoom(2000))
    const metrics = notebookGridMetrics([{ row: 63, column: 7 }], { cellHeight })
    for (const row of [0, 1, 3, 20, 63]) {
      const slot = { row, column: 7 }
      const logical = notebookGridPosition(slot)
      const position = projectNotebookGridPosition(logical, cellHeight)
      expect(position).toEqual(notebookGridPosition(slot, cellHeight))
      expect(unprojectNotebookGridPosition(position, cellHeight).y).toBeCloseTo(logical.y)
      expect(notebookGridDropSlot(position, metrics)).toEqual(slot)
      expect(notebookGridSquareAt({ x: position.x + 20, y: position.y + cellHeight - 1 }, metrics)).toEqual(slot)
      expect(notebookGridSquareAt({ x: position.x + 20, y: position.y + cellHeight + 1 }, metrics)).toBeNull()
    }
  })

  it('keeps cell details at screen size until cells drop below half scale', () => {
    expect(notebookGridDetailScale(1.2)).toBeCloseTo(1 / 1.2)
    expect(notebookGridDetailScale(0.6)).toBeCloseTo(1 / 0.6)
    expect(notebookGridDetailScale(0.5)).toBe(2)
    expect(notebookGridDetailScale(0.4636)).toBe(2)
    expect(notebookGridDetailScale(Number.NaN)).toBe(1)
  })

  it('holds a minimum zoom only when the layout asks for one', () => {
    expect(fitNotebookGridZoom(370, 0.5)).toBe(0.5)
    expect(fitNotebookGridZoom(1864, 0.5)).toBeCloseTo(1864 / 2088)
    expect(fitNotebookGridZoom(370, Number.NaN)).toBeCloseTo(370 / 2088)
  })
})
