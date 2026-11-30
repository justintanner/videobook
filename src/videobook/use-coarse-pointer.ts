import { useSyncExternalStore } from 'react'

export const COARSE_POINTER_QUERY = '(pointer: coarse)'

export const NOTEBOOK_NODE_DRAG_THRESHOLD_PX = 6

export type NotebookFlowPointerProps = {
  panOnDrag: false
  nodeDragThreshold: number
  nodesDraggable: boolean
  nodesConnectable: boolean
  selectionOnDrag: boolean
  elementsSelectable: boolean
}

const fineNotebookFlowPointer: NotebookFlowPointerProps = {
  panOnDrag: false,
  nodeDragThreshold: NOTEBOOK_NODE_DRAG_THRESHOLD_PX,
  nodesDraggable: true,
  nodesConnectable: true,
  selectionOnDrag: true,
  elementsSelectable: true,
}

const coarseNotebookFlowPointer: NotebookFlowPointerProps = {
  panOnDrag: false,
  nodeDragThreshold: NOTEBOOK_NODE_DRAG_THRESHOLD_PX,
  nodesDraggable: false,
  nodesConnectable: false,
  selectionOnDrag: false,
  elementsSelectable: true,
}

const movingCellNotebookFlowPointer: NotebookFlowPointerProps = {
  ...coarseNotebookFlowPointer,
  elementsSelectable: false,
}

function coarsePointerQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  return window.matchMedia(COARSE_POINTER_QUERY)
}

export function subscribeCoarsePointer(onChange: () => void): () => void {
  const query = coarsePointerQuery()
  if (!query) return () => {}
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

export function coarsePointerSnapshot(): boolean {
  return coarsePointerQuery()?.matches ?? false
}

export function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribeCoarsePointer, coarsePointerSnapshot, () => false)
}

export function notebookFlowPointerProps(coarsePointer: boolean, movingCell = false): NotebookFlowPointerProps {
  if (movingCell) return movingCellNotebookFlowPointer
  return coarsePointer ? coarseNotebookFlowPointer : fineNotebookFlowPointer
}
