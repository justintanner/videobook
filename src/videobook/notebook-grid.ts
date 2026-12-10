import type { Node, XYPosition } from '@xyflow/react'
import {
  firstEmptyNotebookGridSlot,
  firstEmptyNotebookGridRow,
  notebookCellOccupiedSlots,
  notebookOccupiedSlots,
  isNotebookGridSlot,
  NOTEBOOK_GRID_COLUMN_COUNT,
  NOTEBOOK_GRID_ROW_COUNT,
  notebookGridAddress,
  notebookGridTag,
  parseNotebookGridAddress,
} from 'videobook-engine/notebook-grid'
import type { NotebookCellType, NotebookGridSlot } from 'videobook-engine'
import { notebookRowOpening } from '../../server/src/notebook-lanes'
import { isRoundsGenerator, type RoundsDocument } from '../../server/src/notebook-rounds'
import { notebookLooseCellPlacement, notebookNewGeneratorPlacement, notebookNotePlacement } from '../../server/src/notebook-rounds-placement'

export interface NotebookGridData extends Record<string, unknown> {
  slot: NotebookGridSlot
}

export interface NotebookHeaderRows {
  rows: ReadonlySet<number>
  gap: number
}


export const notebookGrid = {
  /* Origins are 0: the scroll container's --notebook-chrome-inset padding in
     src/index.css supplies the page gutter, so the first cell lands on the
     same line as the header logo. */
  originX: 0,
  originY: 0,
  cellWidth: 240,
  cellHeight: 200,
  gap: 24,
  rowGap: 24,
  headerRowGap: 56,
  columnPitch: 264,
  rowPitch: 224,
  columnCount: NOTEBOOK_GRID_COLUMN_COUNT,
  maximumRowCount: NOTEBOOK_GRID_ROW_COUNT,
  minimumRowCount: 3,
  fitRowCount: 4,
  badgeClearance: 12,
  trailingRowCount: 1,
  detailZoomFloor: 0.5,
} as const

const noHeaderRows: NotebookHeaderRows = { rows: new Set(), gap: notebookGrid.headerRowGap }

function roundedSlot(slot: NotebookGridSlot): NotebookGridSlot {
  return {
    row: Math.round(slot.row),
    column: Math.round(slot.column),
  }
}

function boundedSlot(slot: NotebookGridSlot): NotebookGridSlot {
  const rounded = roundedSlot(slot)
  return {
    row: Math.min(
      NOTEBOOK_GRID_ROW_COUNT - 1,
      Math.max(0, rounded.row),
    ),
    column: Math.min(
      NOTEBOOK_GRID_COLUMN_COUNT - 1,
      Math.max(0, rounded.column),
    ),
  }
}

export function notebookGridSlotKey(slot: NotebookGridSlot): string {
  return `${slot.row}:${slot.column}`
}

function headerRoom(row: number, headerRows: NotebookHeaderRows): number {
  return row === 0 ? headerRows.gap : headerRows.gap - notebookGrid.rowGap
}

export function notebookGridRowTop(
  row: number,
  cellHeight: number = notebookGrid.cellHeight,
  headerRows: NotebookHeaderRows = noHeaderRows,
): number {
  let top = notebookGrid.originY + row * (cellHeight + notebookGrid.rowGap)
  for (const headerRow of headerRows.rows) {
    if (headerRow >= 0 && headerRow <= row) top += headerRoom(headerRow, headerRows)
  }
  return top
}

function rowAtOrAbove(y: number, cellHeight: number, headerRows: NotebookHeaderRows): number {
  let row = Math.floor((y - notebookGrid.originY) / (cellHeight + notebookGrid.rowGap))
  while (row > 0 && notebookGridRowTop(row, cellHeight, headerRows) > y) row -= 1
  return row
}

function nearestRow(y: number, cellHeight: number, headerRows: NotebookHeaderRows): number {
  const row = rowAtOrAbove(y, cellHeight, headerRows)
  const below = notebookGridRowTop(row + 1, cellHeight, headerRows)
  const above = notebookGridRowTop(row, cellHeight, headerRows)
  return below - y <= y - above ? row + 1 : row
}

export function notebookGridSlot(
  position: XYPosition,
  cellHeight: number = notebookGrid.cellHeight,
  headerRows: NotebookHeaderRows = noHeaderRows,
): NotebookGridSlot {
  return boundedSlot({
    row: nearestRow(position.y, cellHeight, headerRows),
    column: Math.round(
      (position.x - notebookGrid.originX) / notebookGrid.columnPitch,
    ),
  })
}

export function notebookGridPosition(
  slot: NotebookGridSlot,
  cellHeight: number = notebookGrid.cellHeight,
  headerRows: NotebookHeaderRows = noHeaderRows,
): XYPosition {
  const bounded = boundedSlot(slot)
  return {
    x: notebookGrid.originX + bounded.column * notebookGrid.columnPitch,
    y: notebookGridRowTop(bounded.row, cellHeight, headerRows),
  }
}

export function projectNotebookGridPosition(
  position: XYPosition,
  cellHeight: number,
  headerRows: NotebookHeaderRows = noHeaderRows,
): XYPosition {
  const row = Math.floor(position.y / notebookGrid.rowPitch)
  const offset = position.y - row * notebookGrid.rowPitch
  const scale = (cellHeight + notebookGrid.rowGap) / notebookGrid.rowPitch
  return { x: position.x, y: notebookGridRowTop(row, cellHeight, headerRows) + offset * scale }
}

export function unprojectNotebookGridPosition(
  position: XYPosition,
  cellHeight: number,
  headerRows: NotebookHeaderRows = noHeaderRows,
): XYPosition {
  const pitch = cellHeight + notebookGrid.rowGap
  const row = rowAtOrAbove(position.y, cellHeight, headerRows)
  const offset = Math.min(position.y - notebookGridRowTop(row, cellHeight, headerRows), pitch)
  return { x: position.x, y: row * notebookGrid.rowPitch + offset * notebookGrid.rowPitch / pitch }
}

export function snapNotebookGridMove<T extends NotebookGridData>(
  nodes: readonly Node<T>[],
  id: string,
  requested: NotebookGridSlot,
): Array<Node<T>> {
  const moving = nodes.find((node) => node.id === id)
  const slot = boundedSlot(moving?.data.kind === 'timeline' ? { ...requested, column: 0 } : requested)
  return nodes.map((node) => node.id === id
    ? { ...node, position: notebookGridPosition(slot) }
    : node)
}

export function resolveNotebookGridMove<T extends NotebookGridData>(
  nodes: readonly Node<T>[],
  id: string,
  requested: NotebookGridSlot,
): Array<Node<T>> {
  const moving = nodes.find((node) => node.id === id)
  if (!moving) return [...nodes]
  const target = boundedSlot(moving.data.kind === 'timeline' ? { ...requested, column: 0 } : requested)
  const source = moving.data.slot
  const targetKeys = new Set(notebookCellOccupiedSlots({ type: String(moving.data.kind), slot: target }).map(notebookGridSlotKey))
  const occupied = nodes.find((node) =>
    node.id !== id
    && notebookCellOccupiedSlots({ type: String(node.data.kind), slot: node.data.slot })
      .some((slot) => targetKeys.has(notebookGridSlotKey(slot))))
  if (occupied && (moving.data.kind === 'timeline' || occupied.data.kind === 'timeline')) {
    return nodes.map((node) => node.id === id
      ? { ...node, position: notebookGridPosition(source) }
      : node)
  }

  return nodes.map((node) => {
    const slot = node.id === id
      ? target
      : node.id === occupied?.id
        ? source
        : null
    if (!slot) return node
    return {
      ...node,
      position: notebookGridPosition(slot),
      data: { ...node.data, slot },
    }
  })
}

export function resolveNotebookGridGroupMove<T extends NotebookGridData>(
  nodes: readonly Node<T>[],
  anchorId: string,
  movingNodeIds: readonly string[],
  requested: NotebookGridSlot,
): Array<Node<T>> {
  const movingIds = new Set(movingNodeIds)
  movingIds.add(anchorId)
  const moving = nodes.filter((node) => movingIds.has(node.id))
  if (moving.length <= 1) {
    return resolveNotebookGridMove(nodes, anchorId, requested)
  }
  const anchor = moving.find((node) => node.id === anchorId)
  if (!anchor) return [...nodes]

  const target = roundedSlot(requested)
  const rowDelta = target.row - anchor.data.slot.row
  const columnDelta = target.column - anchor.data.slot.column
  const targets = new Map(moving.map((node) => {
    const slot = {
      row: node.data.slot.row + rowDelta,
      column: node.data.slot.column + columnDelta,
    }
    return [node.id, slot]
  }))
  const targetKeys = new Set(
    moving.flatMap((node) => notebookCellOccupiedSlots({
      type: String(node.data.kind), slot: targets.get(node.id)!,
    })).map(notebookGridSlotKey),
  )
  const rejected = [...targets.values()].some((slot) => !isNotebookGridSlot(slot))
    || moving.some((node) => node.data.kind === 'timeline' && columnDelta !== 0)
    || nodes.some((node) =>
      !movingIds.has(node.id)
      && notebookCellOccupiedSlots({ type: String(node.data.kind), slot: node.data.slot })
        .some((slot) => targetKeys.has(notebookGridSlotKey(slot))))

  if (rejected) {
    return nodes.map((node) => movingIds.has(node.id)
      ? { ...node, position: notebookGridPosition(node.data.slot) }
      : node)
  }

  return nodes.map((node) => {
    const slot = targets.get(node.id)
    if (!slot) return node
    return {
      ...node,
      position: notebookGridPosition(slot),
      data: { ...node.data, slot },
    }
  })
}

export function changedNotebookGridNodes<T extends NotebookGridData>(
  previous: readonly Node<T>[],
  next: readonly Node<T>[],
): Array<Node<T>> {
  const previousSlots = new Map(
    previous.map((node) => [node.id, notebookGridSlotKey(node.data.slot)]),
  )
  return next.filter((node) =>
    previousSlots.get(node.id) !== notebookGridSlotKey(node.data.slot))
}

export function nextNotebookGridSlot<T extends NotebookGridData>(
  nodes: readonly Node<T>[],
): NotebookGridSlot {
  return firstEmptyNotebookGridSlot(nodes.flatMap((node) => notebookCellOccupiedSlots({
    type: String(node.data.kind), slot: node.data.slot,
  })))
}

export function openNotebookGridNodeRow<T extends NotebookGridData & { kind: string }>(
  nodes: readonly Node<T>[],
  row: number,
): Array<Node<T>> {
  const moves = notebookRowOpening(
    nodes.map((node) => ({ id: node.id, type: node.data.kind, slot: node.data.slot })),
    row,
  )
  if (!moves) return [...nodes]
  return nodes.map((node) => {
    const slot = moves.get(node.id)
    return slot
      ? { ...node, position: notebookGridPosition(slot), data: { ...node.data, slot } }
      : node
  })
}

export interface NotebookCreationPlacement {
  slot: NotebookGridSlot
  makeRoom: boolean
}

export function notebookCreationPlacement(
  type: NotebookCellType,
  document: RoundsDocument,
): NotebookCreationPlacement {
  if (type === 'timeline') {
    return { slot: firstEmptyNotebookGridRow(notebookOccupiedSlots(document.cells)), makeRoom: false }
  }
  if (isRoundsGenerator({ type })) return notebookNewGeneratorPlacement(document)
  return type === 'prompt' ? notebookNotePlacement(document) : notebookLooseCellPlacement(document)
}

export interface NotebookGridMetrics {
  cellHeight: number
  headerRows: NotebookHeaderRows
  rowCount: number
  columnCount: number
  minColumn: number
  maxColumn: number
  centerX: number
  width: number
  height: number
}

interface NotebookGridMetricsOptions {
  cellHeight?: number
  headerRows?: NotebookHeaderRows
  preview?: NotebookGridSlot | null
  viewportWidth?: number
  viewportHeight?: number
  bottomReserve?: number
  zoom?: number
}

export function normalizeNotebookGridZoom(zoom: number): number {
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1
}

export function notebookGridDetailScale(zoom: number): number {
  return 1 / Math.max(normalizeNotebookGridZoom(zoom), notebookGrid.detailZoomFloor)
}

export function fitNotebookGridZoom(
  viewportWidth: number,
  minimumZoom = 0,
): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return 1
  const widthZoom = viewportWidth / gridWidth()
  return Math.max(
    Number.isFinite(minimumZoom) ? minimumZoom : 0,
    widthZoom,
  )
}

export function fitNotebookGridCellHeight(
  viewportHeight: number,
  zoom: number,
  headerRows: NotebookHeaderRows = noHeaderRows,
): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return notebookGrid.cellHeight
  const scale = normalizeNotebookGridZoom(zoom)
  const fittedHeaderRoom = notebookGridRowTop(notebookGrid.fitRowCount - 1, 0, headerRows)
    - (notebookGrid.fitRowCount - 1) * notebookGrid.rowGap
  const availableHeight = (viewportHeight - notebookGrid.badgeClearance * 2) / scale - fittedHeaderRoom
  const height = (availableHeight - (notebookGrid.fitRowCount - 1) * notebookGrid.rowGap)
    / notebookGrid.fitRowCount
  const preferredHeight = Math.max(notebookGrid.cellHeight, 140 / scale)
  return Math.max(120 / scale, Math.min(preferredHeight, height))
}

function gridWidth(): number {
  return notebookGrid.originX * 2
    + NOTEBOOK_GRID_COLUMN_COUNT * notebookGrid.cellWidth
    + (NOTEBOOK_GRID_COLUMN_COUNT - 1) * notebookGrid.gap
}

function rowPitchOnScreen(cellHeight: number, zoom: number): number {
  return (cellHeight + notebookGrid.rowGap) * normalizeNotebookGridZoom(zoom)
}

function reservedRowCount(bottomReserve: number, zoom: number, cellHeight: number): number {
  if (!Number.isFinite(bottomReserve) || bottomReserve <= 0) return 0
  return Math.ceil(bottomReserve / rowPitchOnScreen(cellHeight, zoom))
}

function highestRow(slots: readonly NotebookGridSlot[]): number {
  return Math.max(-1, ...slots.map((slot) => boundedSlot(slot).row))
}

function fittingRowCount(viewportHeight: number, zoom: number, cellHeight: number): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return notebookGrid.minimumRowCount
  }
  const target = viewportHeight / normalizeNotebookGridZoom(zoom)
  return Math.max(
    notebookGrid.minimumRowCount,
    Math.ceil(
      (target - notebookGrid.originY * 2 + notebookGrid.rowGap)
      / (cellHeight + notebookGrid.rowGap),
    ),
  )
}

export function notebookGridFrameSize(
  metrics: NotebookGridMetrics,
  zoom: number,
): { width: number; height: number } {
  const normalizedZoom = normalizeNotebookGridZoom(zoom)
  return {
    width: metrics.width * normalizedZoom,
    height: metrics.height * normalizedZoom + notebookGrid.badgeClearance * 2,
  }
}

export function notebookGridViewport(
  _metrics: NotebookGridMetrics,
  zoom: number,
  y: number = notebookGrid.badgeClearance,
): { x: number; y: number; zoom: number } {
  return {
    x: 0,
    y: Number.isFinite(y) ? y : 0,
    zoom: normalizeNotebookGridZoom(zoom),
  }
}

export function notebookGridDropSlot(
  position: XYPosition,
  metrics: NotebookGridMetrics,
): NotebookGridSlot {
  return notebookGridSlot(position, metrics.cellHeight, metrics.headerRows)
}

export function notebookGridSquareAt(
  position: XYPosition,
  metrics: NotebookGridMetrics,
): NotebookGridSlot | null {
  const offsetX = position.x - notebookGrid.originX
  if (offsetX < 0 || position.y < notebookGrid.originY) return null

  const columnIndex = Math.floor(offsetX / notebookGrid.columnPitch)
  const row = rowAtOrAbove(position.y, metrics.cellHeight, metrics.headerRows)
  if (
    columnIndex < 0
    || columnIndex >= metrics.columnCount
    || row < 0
    || row >= metrics.rowCount
  ) return null

  const column = metrics.minColumn + columnIndex
  if (column > metrics.maxColumn) return null
  const rowOffset = position.y - notebookGridRowTop(row, metrics.cellHeight, metrics.headerRows)
  if (
    offsetX - columnIndex * notebookGrid.columnPitch >= notebookGrid.cellWidth
    || rowOffset < 0
    || rowOffset >= metrics.cellHeight
  ) return null

  return { row, column }
}

export function notebookGridMetrics(
  slots: readonly NotebookGridSlot[],
  options: NotebookGridMetricsOptions = {},
): NotebookGridMetrics {
  const cellHeight = options.cellHeight ?? notebookGrid.cellHeight
  const headerRows = options.headerRows ?? noHeaderRows
  const populated = options.preview ? [...slots, boundedSlot(options.preview)] : slots
  const highestOccupiedRow = highestRow(populated)
  const rowCount = Math.min(
    NOTEBOOK_GRID_ROW_COUNT,
    Math.max(
      notebookGrid.minimumRowCount,
      fittingRowCount(options.viewportHeight ?? 0, options.zoom ?? 1, cellHeight),
      highestOccupiedRow + 2 + reservedRowCount(options.bottomReserve ?? 0, options.zoom ?? 1, cellHeight),
    ),
  )
  const width = gridWidth()
  const height = notebookGridRowTop(rowCount - 1, cellHeight, headerRows) + cellHeight + notebookGrid.originY
  return {
    cellHeight,
    headerRows,
    rowCount,
    columnCount: NOTEBOOK_GRID_COLUMN_COUNT,
    minColumn: 0,
    maxColumn: NOTEBOOK_GRID_COLUMN_COUNT - 1,
    centerX: width / 2,
    width,
    height,
  }
}

export function notebookGridScrollReserve(
  slots: readonly NotebookGridSlot[],
  metrics: NotebookGridMetrics,
  bottomReserve: number,
  zoom: number,
): number {
  if (!Number.isFinite(bottomReserve) || bottomReserve <= 0) return 0
  const rowsBelowTrailing = metrics.rowCount - 2 - highestRow(slots)
  const covered = Math.max(0, rowsBelowTrailing) * rowPitchOnScreen(metrics.cellHeight, zoom)
  return Math.max(0, Math.ceil(bottomReserve - covered))
}

export {
  notebookGridAddress,
  notebookGridTag,
  parseNotebookGridAddress,
}
export type { NotebookGridSlot }
