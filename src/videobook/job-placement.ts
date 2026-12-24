import type { NotebookCell, NotebookCellType, NotebookDocument, NotebookEdge } from 'videobook-engine'
import type { JobData } from './jobs-presentation'
import { notebookCellIsActiveStatus } from './notebook-cell-presentation'
import { isPublishedPostCell } from './notebook-published-post'
import { asString, recordValue } from './value-decoders'

export interface JobBoard {
  id: string
  cells: readonly NotebookCell[]
  edges: readonly NotebookEdge[]
  execution?: NotebookDocument['execution']
}

export type JobPlace =
  | { kind: 'cells'; cellIds: readonly string[] }
  | { kind: 'result'; key: string; cellType: NotebookCellType; sourceCellId: string | null; count: number }
  | { kind: 'book'; reason: 'book' | 'other-notebook' | 'cell-deleted' }

const RESULT_CELL_TYPES: Readonly<Record<string, NotebookCellType>> = {
  cut_video_ranges: 'video',
  download_video: 'video',
  extend_audio: 'audio',
  extract_audio: 'audio',
  extract_frame: 'image',
  generate_acestep_cover: 'audio',
  generate_media: 'video',
  process_upload: 'video',
  remake_link: 'video',
  render_captions: 'video',
  render_graphics: 'video',
  render_lyric_video: 'video',
  render_qr_outro: 'video',
  smooth_scene_concat: 'video',
  splice_video: 'video',
}

const RESULT_CELL_KEYS = ['outputCellId', 'postCellId'] as const
const SOURCE_CELL_KEYS = ['sourceCellId', 'producerCellId'] as const
const SOURCE_ARTIFACT_KEYS = [
  'sourceArtifactId',
  'sourceAssetId',
  'sourceVideoId',
  'firstAssetId',
  'remakeSourceId',
] as const

function payloadIds(payload: Record<string, unknown>, keys: readonly string[]): string[] {
  return keys.flatMap((key) => asString(payload[key]) || [])
}

function payloadList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function existingCells(board: JobBoard, ids: readonly string[]): NotebookCell[] {
  return ids.flatMap((id) => board.cells.find((cell) => cell.id === id) ?? [])
}

function cellPresents(cell: NotebookCell, artifactId: string): boolean {
  if (isPublishedPostCell(cell)) return false
  return cell.outputArtifactId === artifactId
    || payloadList(cell.inputs?.outputVersionArtifactIds).includes(artifactId)
}

function runCellIds(board: JobBoard, runId: string | null): string[] {
  const execution = recordValue(board.execution)
  if (!runId || !execution) return []
  return board.cells.flatMap((cell) => {
    const state = recordValue(execution[cell.id])
    if (!state || asString(state.runId) !== runId) return []
    const status = asString(state.status) ?? ''
    return status === 'error' || notebookCellIsActiveStatus(status) ? [cell.id] : []
  })
}

function sourceCell(board: JobBoard, payload: Record<string, unknown>): NotebookCell | undefined {
  const [named] = existingCells(board, payloadIds(payload, SOURCE_CELL_KEYS))
  if (named) return named
  const artifactIds = payloadIds(payload, SOURCE_ARTIFACT_KEYS)
  return board.cells.find((cell) => artifactIds.some((artifactId) => cellPresents(cell, artifactId)))
}

function resultCount(payload: Record<string, unknown>): number {
  return Array.isArray(payload.outputs) ? Math.max(1, payload.outputs.length) : 1
}

function jobPlace(job: JobData, board: JobBoard): JobPlace {
  const resultPlace = recordValue(job.payload?.resultPlace)
  const payload = { ...resultPlace, ...job.payload }
  const notebookId = asString(payload.notebookId)
  if (notebookId && notebookId !== board.id) return { kind: 'book', reason: 'other-notebook' }
  const resultIds = payloadIds(payload, RESULT_CELL_KEYS)
  const [result] = existingCells(board, resultIds)
  if (result) return { kind: 'cells', cellIds: [result.id] }
  const { artifactId } = job
  const presenting = artifactId ? board.cells.filter((cell) => cellPresents(cell, artifactId)) : []
  if (presenting.length > 0) return { kind: 'cells', cellIds: presenting.map((cell) => cell.id) }
  const workIds = [...payloadIds(payload, ['cellId']), ...payloadList(payload.cellIds)]
  const working = new Set([
    ...existingCells(board, workIds).map((cell) => cell.id),
    ...runCellIds(board, asString(payload.runId)),
  ])
  if (working.size > 0) return { kind: 'cells', cellIds: [...working] }
  const cellGone = !resultPlace && resultIds.length + workIds.length > 0
  const source = sourceCell(board, payload)
  const cellType = RESULT_CELL_TYPES[job.type]
  if (cellType && !cellGone) {
    return {
      kind: 'result',
      key: artifactId ?? `job-${job.id}`,
      cellType,
      sourceCellId: source?.id ?? null,
      count: resultCount(payload),
    }
  }
  if (cellGone) return { kind: 'book', reason: 'cell-deleted' }
  return source ? { kind: 'cells', cellIds: [source.id] } : { kind: 'book', reason: 'book' }
}

export function placeJobs(jobs: readonly JobData[], board: JobBoard): ReadonlyMap<number, JobPlace> {
  const drawn = { ...board, cells: board.cells.filter((cell) => cell.type !== 'timeline') }
  const places = new Map(jobs.map((job) => [job.id, jobPlace(job, drawn)]))
  const results = new Map(jobs.flatMap((job) => {
    const place = places.get(job.id)
    return place?.kind === 'result' && job.artifactId ? [[job.artifactId, place] as const] : []
  }))
  return new Map(jobs.map((job) => {
    const place = places.get(job.id)!
    const result = place.kind === 'book' && job.artifactId
      ? results.get(job.artifactId)
      : undefined
    return [job.id, result ?? place]
  }))
}
