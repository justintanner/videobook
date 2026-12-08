import type { NotebookDocument } from 'videobook-engine'
import { NOTEBOOK_GRID_ROW_COUNT } from 'videobook-engine/notebook-grid'
import { arrangeNotebookRounds } from '../../server/src/notebook-rounds-arrange'

interface NotebookAutoArrangeAssignment {
  id: string
  row: number
  column: number
}

type NotebookAutoArrangeFailureCode =
  | 'capacity'
  | 'invalid-edge'

type NotebookAutoArrangeResult =
  | {
      ok: true
      rowCount: number
      slots: NotebookAutoArrangeAssignment[]
    }
  | {
      ok: false
      code: NotebookAutoArrangeFailureCode
      message: string
    }

interface NotebookAutoArrangeScrollTarget {
  scrollTo: (options: ScrollToOptions) => void
}

type FrameScheduler = (callback: FrameRequestCallback) => number

function failure(
  code: NotebookAutoArrangeFailureCode,
  message: string,
): NotebookAutoArrangeResult {
  return { ok: false, code, message }
}

export function planNotebookArrangement(
  document: NotebookDocument,
): NotebookAutoArrangeResult {
  const cellsById = new Map(document.cells.map((cell) => [cell.id, cell]))
  if (cellsById.size !== document.cells.length) {
    return failure(
      'invalid-edge',
      'Cannot auto-arrange a notebook with duplicate cell IDs.',
    )
  }
  const arranged = arrangeNotebookRounds(document)
  if (!arranged.ok) {
    return failure(
      'capacity',
      `Cannot auto-arrange because the layout needs ${arranged.requiredRows} rows, but the grid supports ${NOTEBOOK_GRID_ROW_COUNT}.`,
    )
  }
  return arranged
}

export interface NotebookGroupNotice {
  message: string
  failed: boolean
}

function headerCount(count: number): string {
  return count === 1 ? '1 group header' : `${count} group headers`
}

export function notebookGroupNotice(changed: boolean, headers: unknown): NotebookGroupNotice {
  const arranged = changed ? 'Grouped the board' : 'The board was already grouped'
  const outcome = headers !== null && typeof headers === 'object' ? headers as Record<string, unknown> : {}
  if (outcome.status === 'written' && typeof outcome.count === 'number') {
    return { message: `${arranged} and wrote ${headerCount(outcome.count)}`, failed: false }
  }
  const reason = typeof outcome.reason === 'string' ? outcome.reason : 'no reason given'
  return { message: `${arranged}, but the headers were not written: ${reason}`, failed: true }
}

export function revealNotebookArrangement(
  resolveTarget: () => NotebookAutoArrangeScrollTarget | null,
  scheduleFrame: FrameScheduler = (callback) => window.requestAnimationFrame(callback),
): void {
  scheduleFrame(() => {
    scheduleFrame(() => {
      resolveTarget()?.scrollTo({
        left: 0,
        top: 0,
        behavior: 'smooth',
      })
    })
  })
}
