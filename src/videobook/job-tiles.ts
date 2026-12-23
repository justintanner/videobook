import type { NotebookCell, NotebookCellType, NotebookGridSlot } from 'videobook-engine'
import {
  firstEmptyNotebookGridSlot,
  NOTEBOOK_GRID_CAPACITY,
  notebookOccupiedSlots,
} from 'videobook-engine/notebook-grid'
import { notebookLooseCellPlacement, placeDerivedCells } from '../../server/src/notebook-rounds-placement'
import type { RoundsCell, RoundsDocument } from '../../server/src/notebook-rounds'
import type { CanvasNode } from './notebook-canvas'
import { notebookGrid, notebookGridPosition, notebookGridSlotKey, notebookGridTag } from './notebook-grid'
import { isEndedBadly } from './job-tile-view'
import { placeJobs, type JobBoard, type JobPlace } from './job-placement'
import {
  jobRow,
  planOutputReady,
  planRow,
  queuePositions,
  withPlan,
  type JobsScreenJob,
  type JobsScreenAsset,
  type JobsScreenPlan,
  type JobsRow,
} from './jobs-presentation'
import { asString, recordValue } from './value-decoders'

export interface JobTile {
  id: string
  slot: NotebookGridSlot
  cellType: NotebookCellType
  sourceAddress: string | null
  rows: readonly JobsRow[]
}

export interface BoardJobs {
  cellRows: ReadonlyMap<string, readonly JobsRow[]>
  tiles: readonly JobTile[]
}

interface BoardJobsInput {
  board: JobBoard
  jobs: readonly JobsScreenJob[]
  plans: readonly JobsScreenPlan[]
  assets: readonly (JobsScreenAsset & { label?: string | null; type?: string })[]
  dismissed: ReadonlySet<string>
  reservedSlots?: readonly NotebookGridSlot[]
}

interface PlacedRow {
  job: JobsScreenJob
  place: JobPlace
  row: JobsRow
  open: boolean
}

interface ResultGroup {
  place: Extract<JobPlace, { kind: 'result' }>
  rows: JobsRow[]
}

const JOB_TILE_PREFIX = 'job-tile:'

const TONE_ORDER: Record<JobsRow['tone'], number> = {
  running: 0,
  queued: 1,
  failed: 2,
  review: 3,
  cancelled: 4,
  omitted: 5,
  done: 6,
}

export const NO_BOARD_JOBS: BoardJobs = { cellRows: new Map(), tiles: [] }

function isOpenRow(row: JobsRow): boolean {
  return row.tone !== 'done' && row.tone !== 'omitted'
}

function byUrgency(left: JobsRow, right: JobsRow): number {
  if (left.tone !== right.tone) return TONE_ORDER[left.tone] - TONE_ORDER[right.tone]
  return left.tone === 'queued' ? left.timestamp - right.timestamp : right.sortAt - left.sortAt
}

function withDismiss(row: JobsRow): JobsRow {
  return isEndedBadly(row) ? { ...row, actions: [...row.actions, 'dismiss'] } : row
}

function jobSubject(job: JobsScreenJob): string {
  const payload = job.payload ?? {}
  const subject = asString(payload.outputCellId)
    ?? asString(payload.postCellId)
    ?? job.artifactId
    ?? asString(payload.cellId)
    ?? JSON.stringify(payload)
  return `${job.type}|${subject}`
}

function supersededJobIds(jobs: readonly JobsScreenJob[]): ReadonlySet<number> {
  const seen = new Set<string>()
  const superseded = new Set<number>()
  for (const job of [...jobs].sort((left, right) => right.id - left.id)) {
    const subject = jobSubject(job)
    if (seen.has(subject)) superseded.add(job.id)
    seen.add(subject)
  }
  return superseded
}

function newestPlansByCell(plans: readonly JobsScreenPlan[]): ReadonlyMap<string, JobsScreenPlan> {
  const ordered = [...plans].sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
  return new Map(ordered.map((plan) => [plan.cellId, plan]))
}

function planOfJob(job: JobsScreenJob, plans: readonly JobsScreenPlan[]): JobsScreenPlan | undefined {
  const planId = asString(recordValue(job.payload?.generationPlan)?.planId)
  const artifactId = asString(job.payload?.providerArtifactId) ?? job.artifactId
  return plans.find((plan) => plan.planId === planId)
    ?? (artifactId ? plans.find((plan) => plan.outputArtifactId === artifactId) : undefined)
}

function placedCell(place: JobPlace, board: JobBoard): NotebookCell | undefined {
  return place.kind === 'cells'
    ? board.cells.find((cell) => cell.id === place.cellIds[0])
    : undefined
}

function append<T>(lists: Map<string, T[]>, key: string, value: T): void {
  lists.set(key, [...lists.get(key) ?? [], value])
}

function planPlace(plan: JobsScreenPlan, board: JobBoard): NotebookCell | undefined {
  return board.cells.find((cell) => plan.outputArtifactId !== null && cell.outputArtifactId === plan.outputArtifactId)
    ?? board.cells.find((cell) => cell.id === plan.cellId)
}

function placedRows({ board, jobs, plans, assets, dismissed }: BoardJobsInput): PlacedRow[] {
  const places = placeJobs(jobs, board)
  const positions = queuePositions(jobs)
  const superseded = supersededJobIds(jobs)
  const labels = new Map(assets.map((asset) => [asset.artifactId, asset.label ?? undefined]))
  return jobs.map((job) => {
    const place = places.get(job.id)!
    const plan = planOfJob(job, plans)
    const row = withPlan(
      jobRow(job, {
        cell: placedCell(place, board),
        cells: board.cells,
        assetLabel: job.artifactId ? labels.get(job.artifactId) : undefined,
        position: positions.get(job.id),
      }),
      plan ? planRow(plan, planPlace(plan, board), planOutputReady(plan, assets)) : null,
    )
    const settled = superseded.has(job.id)
      || dismissed.has(row.key)
      || plan?.status === 'omitted'
    return { job, place, row: withDismiss(row), open: isOpenRow(row) && !(isEndedBadly(row) && settled) }
  })
}

function openPlanRows(input: BoardJobsInput, placed: readonly PlacedRow[]): Array<{ cellId: string; row: JobsRow }> {
  const jobPlanIds = new Set(placed.flatMap(({ job, row }) =>
    isEndedBadly(row) ? planOfJob(job, input.plans)?.planId ?? [] : []))
  return [...newestPlansByCell(input.plans).values()].flatMap((plan) => {
    const cell = planPlace(plan, input.board)
    const row = planRow(plan, cell, planOutputReady(plan, input.assets))
    const waitsForPerson = row.tone === 'review' || row.tone === 'failed'
    if (!cell || !waitsForPerson || input.dismissed.has(row.key)) return []
    return row.tone === 'failed' && jobPlanIds.has(plan.planId) ? [] : [{ cellId: cell.id, row: withDismiss(row) }]
  })
}

function gridIsFull(cells: readonly RoundsCell[]): boolean {
  return notebookOccupiedSlots(cells).length >= NOTEBOOK_GRID_CAPACITY
}

function freeSlots(document: RoundsDocument, sourceCellId: string | null, count: number): NotebookGridSlot[] {
  const taken = new Set(notebookOccupiedSlots(document.cells).map(notebookGridSlotKey))
  const wanted = sourceCellId
    ? placeDerivedCells(document, sourceCellId, count).slots
    : [notebookLooseCellPlacement(document).slot]
  return wanted.flatMap((slot) => {
    const free = taken.has(notebookGridSlotKey(slot))
      ? firstEmptyNotebookGridSlot(notebookOccupiedSlots(document.cells))
      : slot
    if (taken.has(notebookGridSlotKey(free))) return []
    taken.add(notebookGridSlotKey(free))
    return [free]
  })
}

function resultCellType(group: ResultGroup, assets: BoardJobsInput['assets']): NotebookCellType {
  const type = assets.find((asset) => asset.artifactId === group.place.key)?.type
  return type === 'image' || type === 'audio' || type === 'video' ? type : group.place.cellType
}

function placeTiles(input: BoardJobsInput, results: readonly ResultGroup[]): JobTile[] {
  const { board, assets, reservedSlots = [] } = input
  const tiles: JobTile[] = []
  const cells: RoundsCell[] = [
    ...board.cells,
    ...reservedSlots.map((slot, index) => ({ id: `${JOB_TILE_PREFIX}reserved:${index}`, type: 'video' as const, slot })),
  ]
  const add = (tile: Omit<JobTile, 'slot'>, sourceCellId: string | null, count: number) => {
    if (gridIsFull(cells)) return
    freeSlots({ cells, edges: board.edges }, sourceCellId, count).forEach((slot, index) => {
      const id = index === 0 ? tile.id : `${tile.id}:${index + 1}`
      cells.push({ id, type: tile.cellType, slot, ...(sourceCellId ? { inputs: { sourceCellId } } : {}) })
      tiles.push({ ...tile, id, slot })
    })
  }
  for (const group of results) {
    const source = board.cells.find((cell) => cell.id === group.place.sourceCellId)
    add({
      id: `${JOB_TILE_PREFIX}${group.place.key}`,
      cellType: resultCellType(group, assets),
      sourceAddress: source ? notebookGridTag(source.slot) : null,
      rows: [...group.rows].sort(byUrgency),
    }, group.place.sourceCellId, group.place.count)
  }
  return tiles
}

export function buildBoardJobs(input: BoardJobsInput): BoardJobs {
  const placed = placedRows(input)
  const cellRows = new Map<string, JobsRow[]>()
  const results = new Map<string, ResultGroup>()
  for (const { place, row, open } of [...placed].sort((left, right) => left.job.id - right.job.id)) {
    if (!open) continue
    if (place.kind === 'cells') place.cellIds.forEach((cellId) => append(cellRows, cellId, row))
    if (place.kind === 'result') {
      const group = results.get(place.key) ?? { place, rows: [] }
      results.set(place.key, { ...group, rows: [...group.rows, row] })
    }
  }
  for (const { cellId, row } of openPlanRows(input, placed)) append(cellRows, cellId, row)
  return {
    cellRows: new Map([...cellRows].map(([cellId, rows]) => [cellId, rows.sort(byUrgency)])),
    tiles: placeTiles(input, [...results.values()]),
  }
}

export function jobTileNodes(tiles: readonly JobTile[]): CanvasNode[] {
  return tiles.map((tile) => ({
    id: tile.id,
    type: 'job',
    position: notebookGridPosition(tile.slot),
    initialWidth: notebookGrid.cellWidth,
    initialHeight: notebookGrid.cellHeight,
    selectable: false,
    draggable: false,
    connectable: false,
    deletable: false,
    focusable: false,
    data: {
      kind: tile.cellType,
      subtitle: 'JOB',
      slot: tile.slot,
      status: tile.rows[0]?.tone ?? 'ready',
      pending: true,
      jobs: tile.rows,
      jobTile: { sourceAddress: tile.sourceAddress },
    },
  }))
}

export function nodesWithJobs(nodes: readonly CanvasNode[], jobs: BoardJobs): CanvasNode[] {
  const working = nodes.map((node) => {
    const rows = jobs.cellRows.get(node.id)
    return rows ? { ...node, data: { ...node.data, jobs: rows } } : node
  })
  return [...working, ...jobTileNodes(jobs.tiles)]
}

export function endedJobKeys(jobs: BoardJobs, cellId: string): string[] {
  return (jobs.cellRows.get(cellId) ?? []).filter(isEndedBadly).map((row) => row.key)
}
