import type { NotebookCell, NotebookEdge } from 'videobook-engine'
import { notebookGridTag } from 'videobook-engine/notebook-grid'
import type { DockAnalysisSummary } from './dock-chrome'

export interface AnalysisShotDuration {
  ordinal: number
  durationSeconds: number
}

function recordedProducerId(cell: NotebookCell): string | null {
  const producer = cell.inputs?.producerCellId
  return typeof producer === 'string' && producer.length > 0 ? producer : null
}

function analysisProducerId(cell: NotebookCell, edges: readonly NotebookEdge[]): string | null {
  const edge = edges.find((candidate) => candidate.target === cell.id && candidate.targetInput === 'result')
  return edge?.source ?? recordedProducerId(cell)
}

export function analysisClipCell(
  cell: NotebookCell,
  cells: readonly NotebookCell[],
  edges: readonly NotebookEdge[],
): NotebookCell | null {
  const producerId = analysisProducerId(cell, edges)
  if (!producerId) return null
  const incoming = edges.filter((edge) => edge.target === producerId)
  const sourceEdge = incoming.find((edge) => edge.targetInput === 'source') ?? incoming[0]
  if (!sourceEdge) return null
  return cells.find((candidate) => candidate.id === sourceEdge.source) ?? null
}

export function analysisLongestShot(shots: readonly AnalysisShotDuration[]): AnalysisShotDuration | null {
  return shots.reduce<AnalysisShotDuration | null>(
    (longest, shot) => (longest && longest.durationSeconds >= shot.durationSeconds
      ? longest
      : { ordinal: shot.ordinal, durationSeconds: shot.durationSeconds }),
    null,
  )
}

export function formatShotSeconds(seconds: number): string {
  return `${Number(Math.max(0, seconds).toFixed(1))} s`
}

function recordedShotCount(cell: NotebookCell): number {
  const count = cell.inputs?.shotCount
  return typeof count === 'number' && Number.isFinite(count) ? count : 0
}

export function analysisDockSummary(
  cell: NotebookCell,
  cells: readonly NotebookCell[],
  edges: readonly NotebookEdge[],
  analysisInfo: { shots: readonly unknown[] } | null | undefined,
): DockAnalysisSummary | null {
  if (cell.type !== 'analysis') return null
  const clip = analysisClipCell(cell, cells, edges)
  return {
    clipAddress: clip ? notebookGridTag(clip.slot) : null,
    shotCount: analysisInfo?.shots.length ?? recordedShotCount(cell),
  }
}
