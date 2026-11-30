import type { Node } from '@xyflow/react'
import { notebookCellOccupiedSlots } from 'videobook-engine/notebook-grid'
import {
  changedNotebookGridNodes,
  notebookGridSlotKey,
  notebookGridTag,
  resolveNotebookGridMove,
  type NotebookGridData,
  type NotebookGridMetrics,
  type NotebookGridSlot,
} from './notebook-grid'

export interface NotebookCellMove {
  bookId: string
  notebookId: string
  cellId: string
}

export interface NotebookCellMoveScope {
  bookId: string
  notebookId: string | null
  screen: string
}

export type NotebookCellMoveTarget =
  | { slot: NotebookGridSlot }
  | { cellId: string }

export type NotebookCellMoveOutcome<T extends NotebookGridData> =
  | { kind: 'cancelled' }
  | { kind: 'refused'; message: string }
  | { kind: 'moved'; nodes: Array<Node<T>>; moved: Array<Node<T>>; message: string }

type NotebookCellMoveGrid = Pick<NotebookGridMetrics, 'rowCount' | 'columnCount' | 'minColumn'>

function isTimeline<T extends NotebookGridData>(node: Node<T>): boolean {
  return node.data.kind === 'timeline'
}

function occupiedSlots<T extends NotebookGridData>(node: Node<T>): NotebookGridSlot[] {
  return notebookCellOccupiedSlots({ type: String(node.data.kind), slot: node.data.slot })
}

export function cancelsNotebookCellMove(event: Pick<KeyboardEvent, 'key' | 'isComposing'>): boolean {
  return event.key === 'Escape' && !event.isComposing
}

export function activeNotebookCellMove<T extends NotebookGridData>(
  move: NotebookCellMove | null,
  scope: NotebookCellMoveScope,
  nodes: readonly Node<T>[],
): Node<T> | null {
  if (
    !move
    || scope.screen !== 'notebook'
    || move.bookId !== scope.bookId
    || move.notebookId !== scope.notebookId
  ) return null
  return nodes.find((node) => node.id === move.cellId) ?? null
}

function refusal<T extends NotebookGridData>(moving: Node<T>, target: Node<T> | undefined): string {
  const from = notebookGridTag(moving.data.slot)
  if (isTimeline(moving)) return `${from} is a timeline: tap a square in an empty row`
  if (target && isTimeline(target)) {
    return `${notebookGridTag(target.data.slot)} is a timeline row: tap an empty square or another cell`
  }
  return `${from} cannot move there`
}

export function resolveNotebookCellMove<T extends NotebookGridData>(
  nodes: readonly Node<T>[],
  movingId: string,
  target: NotebookCellMoveTarget,
): NotebookCellMoveOutcome<T> {
  const moving = nodes.find((node) => node.id === movingId)
  if (!moving) return { kind: 'cancelled' }
  if ('cellId' in target && target.cellId === movingId) return { kind: 'cancelled' }
  const targetNode = 'cellId' in target
    ? nodes.find((node) => node.id === target.cellId)
    : undefined
  if ('cellId' in target && !targetNode) {
    return { kind: 'refused', message: 'That cell is still being added: tap another slot' }
  }
  const slot = targetNode ? targetNode.data.slot : 'slot' in target ? target.slot : moving.data.slot
  const next = resolveNotebookGridMove(nodes, movingId, slot)
  const moved = changedNotebookGridNodes(nodes, next)
  const landed = moved.find((node) => node.id === movingId)
  if (!landed) return { kind: 'refused', message: refusal(moving, targetNode) }
  const from = notebookGridTag(moving.data.slot)
  const to = notebookGridTag(landed.data.slot)
  return {
    kind: 'moved',
    nodes: next,
    moved,
    message: moved.length > 1 ? `Swapped ${from} with ${to}` : `Moved ${from} to ${to}`,
  }
}

export function notebookCellMoveTargets<T extends NotebookGridData>(
  nodes: readonly Node<T>[],
  movingId: string,
  grid: NotebookCellMoveGrid,
): Set<string> {
  const targets = new Set<string>()
  const moving = nodes.find((node) => node.id === movingId)
  if (!moving) return targets
  const occupied = nodes.flatMap(occupiedSlots)
  const occupiedKeys = new Set(occupied.map(notebookGridSlotKey))
  const busyRows = new Set(occupied.map((slot) => slot.row))
  for (let row = 0; row < grid.rowCount; row += 1) {
    if (isTimeline(moving) && busyRows.has(row)) continue
    for (let index = 0; index < grid.columnCount; index += 1) {
      const key = notebookGridSlotKey({ row, column: grid.minColumn + index })
      if (!occupiedKeys.has(key)) targets.add(key)
    }
  }
  return targets
}
