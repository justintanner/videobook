import { fixedModeOptions, modeDefaultOptions, omittedModeOptions } from '../../server/src/media/mode-options'
import type { PostView } from '../../server/src/posts/post-contract'
import type { NotebookSnapshot } from './workspace-responses'
import {
  type NotebookCellData,
  notebookNodes,
  type NotebookFlowEdge,
} from '@/videobook/notebook-draft'
import type { AssetRecord, JobRecord } from '@/videobook/workspace-responses'
import type { JobTilePlace } from '@/videobook/job-tile-view'
import type { JobsRow } from '@/videobook/jobs-presentation'
import type { Node } from '@xyflow/react'
import type { NotebookDocument } from 'videobook-engine'
import { recordValue, asString } from '@/videobook/value-decoders'
import { notebookGridTag } from 'videobook-engine/notebook-grid'
import {
  formatMediaAspectRatio,
  notebookCellIsActiveStatus,
  notebookSplitFrameIds,
} from '@/videobook/notebook-cell-presentation'
import { isNotebookGenerationCellType } from '@/videobook/notebook-cell-types'
import { notebookMediaWorkState } from '@/videobook/notebook-media-work'
import { frameAspectRatio } from '../../server/src/media/frame-options'

export interface CanvasCellData extends NotebookCellData {
  producerAddress?: string
  post?: PostView
  postSource?: PostSourcePreview
  asset?: AssetRecord
  deleting?: boolean
  pending?: boolean
  revealing?: boolean
  highlighted?: boolean
  videoAspectRatio?: string
  videoDurationSeconds?: number
  runningTakes?: RunningTakes
  jobs?: readonly JobsRow[]
  jobTile?: JobTilePlace
  splitFrames?: {
    first: { artifactId: string | null; asset?: AssetRecord }
    last: { artifactId: string | null; asset?: AssetRecord }
  }
}

export type PostSourcePreview = {
  address: string | null
  asset?: AssetRecord
}

export type RunningTakes = {
  count: number
  startedAt?: string
}

export type CanvasNode = Node<CanvasCellData>

function earliestStartedAt(takes: readonly CanvasNode[]): string | undefined {
  return takes
    .map((take) => take.data.statusStartedAt)
    .filter((startedAt): startedAt is string => Boolean(startedAt))
    .sort((left, right) => Date.parse(left) - Date.parse(right))[0]
}

function runningTakesFor(
  document: NotebookDocument,
  nodesById: ReadonlyMap<string, CanvasNode>,
  producerId: string,
): RunningTakes | null {
  const takes = document.edges
    .filter((edge) => edge.source === producerId && edge.targetInput === 'media')
    .flatMap((edge) => {
      const take = nodesById.get(edge.target)
      return take && notebookCellIsActiveStatus(take.data.status) ? [take] : []
    })
  if (takes.length === 0) return null
  const startedAt = earliestStartedAt(takes)
  return { count: takes.length, ...(startedAt ? { startedAt } : {}) }
}

function withRunningTakes(
  document: NotebookDocument,
  nodes: CanvasNode[],
): CanvasNode[] {
  const nodesById = new Map(nodes.map((node) => [node.id, node]))
  return nodes.map((node) => {
    if (!isNotebookGenerationCellType(node.data.kind)) return node
    const runningTakes = runningTakesFor(document, nodesById, node.id)
    return runningTakes ? { ...node, data: { ...node.data, runningTakes } } : node
  })
}

function postSourcePreview(
  post: PostView,
  cells: NotebookDocument['cells'],
  byArtifactId: ReadonlyMap<string, AssetRecord>,
): PostSourcePreview | null {
  const source = post.definition.source
  if (!source) return null
  const cell = cells.find((candidate) => candidate.id === source.cellId)
  const asset = byArtifactId.get(source.snapshotArtifactId ?? '') ?? byArtifactId.get(source.artifactId)
  return {
    address: cell ? notebookGridTag(cell.slot) : null,
    ...(asset ? { asset } : {}),
  }
}

export function artifactForCell(
  assets: ReadonlyMap<string, AssetRecord>,
  outputArtifactId: string | undefined,
): AssetRecord | undefined {
  return outputArtifactId ? assets.get(outputArtifactId) : undefined
}

function cellExecutionStatus(
  document: NotebookDocument,
  cellId: string,
): string {
  const execution = recordValue(document.execution)
  const item = execution && recordValue(execution[cellId])
  const cell = document.cells.find((candidate) => candidate.id === cellId)
  if (!item) {
    return asString(cell?.inputs?.state)
      ?? (cell?.outputArtifactId ? 'completed' : 'ready')
  }
  if (asString(item.error)) return 'error'
  return asString(item.status)
    ?? asString(cell?.inputs?.state)
    ?? 'ready'
}

function cellExecutionStartedAt(
  document: NotebookDocument,
  cellId: string,
): string | undefined {
  const execution = recordValue(document.execution)
  const item = execution && recordValue(execution[cellId])
  return asString(item?.startedAt) ?? asString(item?.updatedAt) ?? undefined
}

export function cellExecutionError(
  document: NotebookDocument,
  cellId: string,
): string | undefined {
  const execution = recordValue(document.execution)
  const item = execution && recordValue(execution[cellId])
  return asString(item?.error) ?? undefined
}

function positiveMediaSetting(value: unknown): number | null {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim()
      ? Number(value)
      : Number.NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function mediaProducer(document: NotebookDocument, cellId: string) {
  const cell = document.cells.find((candidate) => candidate.id === cellId)
  const producerCellId = asString(cell?.inputs?.producerCellId)
    ?? document.edges.find((edge) =>
      edge.target === cellId && edge.targetInput === 'media')?.source
    ?? null
  return producerCellId
    ? document.cells.find((candidate) => candidate.id === producerCellId)
    : undefined
}

function videoCanvasMetadata(
  document: NotebookDocument,
  cellId: string,
  asset: AssetRecord | undefined,
): { aspectRatio: string | null; durationSeconds: number | null } {
  const cell = document.cells.find((candidate) => candidate.id === cellId)
  const producer = mediaProducer(document, cellId)
  const generationSettings = producer?.type === 'generate_video'
    ? recordValue(producer.inputs?.generationSettings)
    : null
  const fixed = fixedModeOptions(producer?.model ?? '', producer?.inputs?.generationMode)
  const omitted = omittedModeOptions(producer?.model ?? '', producer?.inputs?.generationMode)
  const modeDefaults = modeDefaultOptions(producer?.model ?? '', producer?.inputs?.generationMode)
  const configuredAspectRatio = asString(fixed?.aspect_ratio ?? fixed?.ratio)
    ?? (omitted?.includes('aspect_ratio') || omitted?.includes('ratio') ? 'auto' : undefined)
    ?? frameAspectRatio(producer?.model ?? '', producer?.inputs ?? {})
    ?? asString(cell?.inputs?.aspectRatio ?? cell?.inputs?.aspect_ratio)
    ?? asString(generationSettings?.aspect_ratio ?? generationSettings?.ratio)
    ?? asString(modeDefaults?.aspect_ratio ?? modeDefaults?.ratio)
  const aspectRatio = configuredAspectRatio
    && configuredAspectRatio !== 'adaptive'
    && configuredAspectRatio !== 'auto'
    ? configuredAspectRatio
    : formatMediaAspectRatio(asset?.width ?? null, asset?.height ?? null)
  const actualDuration = positiveMediaSetting(asset?.duration)
  const configuredDuration = positiveMediaSetting(
    cell?.inputs?.durationSeconds
      ?? cell?.inputs?.duration_seconds
      ?? generationSettings?.duration
      ?? generationSettings?.duration_seconds,
  )
  const followsSourceDuration = fixed?.duration !== undefined || omitted?.includes('duration') === true
  return {
    aspectRatio,
    durationSeconds: actualDuration ?? (followsSourceDuration ? null : configuredDuration),
  }
}

export function canvasNodes(
  document: NotebookDocument,
  assets: AssetRecord[],
  jobs: JobRecord[],
): CanvasNode[] {
  const byArtifactId = new Map(assets.map((asset) => [asset.artifactId, asset]))
  return withRunningTakes(document, notebookNodes(document).map((node) => {
    const post = (document as NotebookSnapshot).posts?.find(item => item.id === node.id)
    const postSource = post ? postSourcePreview(post, document.cells, byArtifactId) : null
    const producer = mediaProducer(document, node.id)
    const frameIds = notebookSplitFrameIds(node.data.inputs)
    const asset = artifactForCell(byArtifactId, node.data.outputArtifactId)
    const videoMetadata = node.data.kind === 'video'
      ? videoCanvasMetadata(document, node.id, asset)
      : null
    const fallbackStartedAt = cellExecutionStartedAt(document, node.id)
    const fallbackError = cellExecutionError(document, node.id)
    const work = notebookMediaWorkState(
      node.data.kind,
      asset,
      jobs,
      {
        status: cellExecutionStatus(document, node.id),
        ...(fallbackStartedAt ? { startedAt: fallbackStartedAt } : {}),
        ...(fallbackError ? { error: fallbackError } : {}),
      },
    )
    return {
      ...node,
      data: {
        ...node.data,
        ...(producer ? { producerAddress: notebookGridTag(producer.slot) } : {}),
        status: post?.runtime.status ?? work.status,
        ...(post ? { post } : {}),
        ...(postSource ? { postSource } : {}),
        ...(work.startedAt ? { statusStartedAt: work.startedAt } : {}),
        ...(work.error ? { statusError: work.error } : {}),
        asset,
        ...(videoMetadata?.aspectRatio
          ? { videoAspectRatio: videoMetadata.aspectRatio }
          : {}),
        ...(videoMetadata?.durationSeconds
          ? { videoDurationSeconds: videoMetadata.durationSeconds }
          : {}),
        ...(node.data.kind === 'split_video'
          ? {
              splitFrames: {
                first: {
                  artifactId: frameIds.first,
                  ...(frameIds.first && byArtifactId.has(frameIds.first)
                    ? { asset: byArtifactId.get(frameIds.first)! }
                    : {}),
                },
                last: {
                  artifactId: frameIds.last,
                  ...(frameIds.last && byArtifactId.has(frameIds.last)
                    ? { asset: byArtifactId.get(frameIds.last)! }
                    : {}),
                },
              },
            }
          : {}),
      },
    }
  }))
}

export function jsonEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  return JSON.stringify(left) === JSON.stringify(right)
}

// Rebuilt nodes/edges carry fresh object identities on every poll tick. Reuse
// the previous object whenever content is unchanged so React Flow skips
// re-rendering (and re-measuring) untouched cells, and carry over the runtime
// state React Flow manages outside our data pipeline (selection, measurement,
// in-flight drags).
export function reconcileCanvasNodes(
  current: CanvasNode[],
  next: CanvasNode[],
): CanvasNode[] {
  const previousById = new Map(current.map((node) => [node.id, node]))
  const merged = next.map((node) => {
    const previous = previousById.get(node.id)
    if (!previous) return node
    const candidate: CanvasNode = {
      ...node,
      ...(previous.selected !== undefined ? { selected: previous.selected } : {}),
      ...(previous.measured !== undefined ? { measured: previous.measured } : {}),
      ...(previous.dragging !== undefined ? { dragging: previous.dragging } : {}),
      ...(previous.dragging ? { position: previous.position } : {}),
    }
    return jsonEqual(candidate, previous) ? previous : candidate
  })
  const unchanged = merged.length === current.length
    && merged.every((node, index) => node === current[index])
  return unchanged ? current : merged
}

export function reconcileFlowEdges(
  current: NotebookFlowEdge[],
  next: NotebookFlowEdge[],
): NotebookFlowEdge[] {
  const previousById = new Map(current.map((edge) => [edge.id, edge]))
  const merged = next.map((edge) => {
    const previous = previousById.get(edge.id)
    if (!previous) return edge
    const candidate: NotebookFlowEdge = {
      ...edge,
      ...(previous.selected !== undefined ? { selected: previous.selected } : {}),
    }
    return jsonEqual(candidate, previous) ? previous : candidate
  })
  const unchanged = merged.length === current.length
    && merged.every((edge, index) => edge === current[index])
  return unchanged ? current : merged
}
