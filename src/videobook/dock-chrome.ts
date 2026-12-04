import type { PostView } from '../../server/src/posts/post-contract'
import type { NotebookCell, NotebookCellType, NotebookEdge } from 'videobook-engine'
import { notebookGridTag } from 'videobook-engine/notebook-grid'
import { compactGenerationModel } from './output-generation'
import { cellTypeLabel, formatMediaTime } from './notebook-cell-presentation'

export type DockTone = 'video' | 'image' | 'audio' | 'post' | 'review' | 'neutral'

export type DockStatusTone = 'live' | 'warn' | 'error' | 'neutral'

export interface DockStatus {
  label: string
  tone: DockStatusTone
}

const TONE_BY_CELL_TYPE: Readonly<Partial<Record<NotebookCellType, DockTone>>> = {
  audio: 'audio',
  concat: 'video',
  extract_audio: 'audio',
  generate_audio: 'audio',
  generate_image: 'image',
  generate_video: 'video',
  image: 'image',
  post: 'post',
  splice: 'video',
  split_video: 'video',
  video: 'video',
}

export function dockCellTone(type: NotebookCellType): DockTone {
  return TONE_BY_CELL_TYPE[type] ?? 'neutral'
}

export function dockCellKind(type: NotebookCellType): string {
  return cellTypeLabel(type)
}

export interface DockCellSource {
  address: string
  targetInput: string
}

export interface DockAnalysisSummary {
  clipAddress: string | null
  shotCount: number
}

export interface DockCellTitleSource {
  analysis?: DockAnalysisSummary | null
  assetLabel?: string | null
  inputs?: Readonly<Record<string, unknown>> | null
  label?: string | null
  model?: string | null
  modelTitle?: string | null
  post?: PostView | null
  provider?: string | null
  sources?: readonly DockCellSource[]
  type: NotebookCellType
}

export function dockCellSources(
  cellId: string,
  cells: readonly NotebookCell[],
  edges: readonly NotebookEdge[],
): DockCellSource[] {
  const slots = new Map(cells.map((cell) => [cell.id, cell.slot]))
  return edges.flatMap((edge) => {
    const slot = edge.target === cellId ? slots.get(edge.source) : undefined
    return slot ? [{ address: notebookGridTag(slot), targetInput: edge.targetInput }] : []
  })
}

function firstLine(text: string): string | null {
  const line = text.split('\n').map((part) => part.trim()).find(Boolean)
  return line ?? null
}

function generatorTitle(source: DockCellTitleSource): string | null {
  if (source.modelTitle) return source.modelTitle
  if (!source.model) return null
  return compactGenerationModel(source.model, source.provider ?? null).name || null
}

function sourceAddress(source: DockCellTitleSource, targetInput: string): string | null {
  return source.sources?.find((candidate) => candidate.targetInput === targetInput)?.address ?? null
}

function inputSeconds(source: DockCellTitleSource, name: string): number | null {
  const value = source.inputs?.[name]
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function ofSource(text: string, address: string | null): string {
  return address ? `${text} of ${address}` : text
}

function splitPiecesTitle(count: number, unit: string, address: string | null): string {
  return address ? `Split ${address} into ${count} ${unit}` : `Split into ${count} ${unit}`
}

function splitTitle(source: DockCellTitleSource): string | null {
  const video = sourceAddress(source, 'video')
  const splitAt = inputSeconds(source, 'splitAtSeconds')
  if (splitAt !== null) return video ? `Split ${video} at ${formatMediaTime(splitAt)}` : `Split at ${formatMediaTime(splitAt)}`
  const cutPoints = source.inputs?.cutPointsSeconds
  if (Array.isArray(cutPoints)) return splitPiecesTitle(cutPoints.length + 1, 'pieces', video)
  const outputs = source.inputs?.outputsSeconds
  if (Array.isArray(outputs)) return splitPiecesTitle(outputs.length, 'clips', video)
  const start = inputSeconds(source, 'startSeconds')
  const end = inputSeconds(source, 'endSeconds')
  if (start === null || end === null || end <= start) return null
  return ofSource(`Keep ${formatMediaTime(start)}–${formatMediaTime(end)}`, video)
}

function extractTitle(source: DockCellTitleSource): string | null {
  const video = sourceAddress(source, 'video')
  return video ? `Audio from ${video}` : null
}

function clipOrder(targetInput: string): number {
  const index = Number(targetInput.slice('clip:'.length))
  return Number.isInteger(index) ? index : Number.MAX_SAFE_INTEGER
}

function concatTitle(source: DockCellTitleSource): string | null {
  const clips = (source.sources ?? [])
    .filter((candidate) => candidate.targetInput.startsWith('clip:'))
    .sort((left, right) => clipOrder(left.targetInput) - clipOrder(right.targetInput))
  return clips.length > 0 ? `Join ${clips.map((clip) => clip.address).join(' + ')}` : null
}

function spliceTitle(source: DockCellTitleSource): string | null {
  const first = sourceAddress(source, 'first')
  const second = sourceAddress(source, 'second')
  if (first && second) return `Splice ${first} into ${second}`
  return first ? `Splice ${first}` : null
}

const RUN_CELL_TITLES: Readonly<Partial<Record<NotebookCellType, (source: DockCellTitleSource) => string | null>>> = {
  concat: concatTitle,
  extract_audio: extractTitle,
  splice: spliceTitle,
  split_video: splitTitle,
}

function analysisTitle(analysis: DockAnalysisSummary): string | null {
  if (analysis.shotCount <= 0) return null
  const shots = `${analysis.shotCount} ${analysis.shotCount === 1 ? 'shot' : 'shots'}`
  return analysis.clipAddress ? `${shots} in ${analysis.clipAddress}` : shots
}

export function dockCellTitle(source: DockCellTitleSource): string | null {
  if (source.type === 'post') {
    return firstLine(source.post?.definition.caption ?? '') ?? source.post?.label ?? null
  }
  if (source.type === 'analysis' && source.analysis) {
    return analysisTitle(source.analysis) ?? source.label ?? null
  }
  if (source.type.startsWith('generate_')) return generatorTitle(source)
  if (source.type === 'video' || source.type === 'image' || source.type === 'audio') {
    return source.assetLabel ?? source.label ?? null
  }
  return RUN_CELL_TITLES[source.type]?.(source) ?? source.label ?? null
}

export type DockCellRunState = 'queued' | 'generating' | 'failed' | null

export function dockCellRunState(kind: string | undefined, error: string | null): DockCellRunState {
  if (kind === 'queued' || kind === 'generating') return kind
  if (kind === 'failed' || error) return 'failed'
  return null
}

export interface DockCellStatusSource {
  post?: PostView | null
  runState: DockCellRunState
  runningTakes?: number
}

const POST_STATUS: Readonly<Record<string, DockStatus>> = {
  draft: { label: 'DRAFT', tone: 'neutral' },
  failed: { label: 'POST FAILED', tone: 'error' },
  needs_reconciliation: { label: 'CHECK POST', tone: 'warn' },
  partially_posted: { label: 'PARTLY POSTED', tone: 'warn' },
  posted: { label: 'POSTED', tone: 'live' },
  posting: { label: 'POSTING', tone: 'live' },
  ready: { label: 'READY', tone: 'neutral' },
  scheduled: { label: 'SCHEDULED', tone: 'neutral' },
  uploading: { label: 'UPLOADING', tone: 'live' },
}

export function dockCellStatus(source: DockCellStatusSource): DockStatus | null {
  if (source.post) return POST_STATUS[source.post.runtime.status] ?? null
  if (source.runState === 'failed') return { label: 'RUN FAILED', tone: 'error' }
  if (source.runState === 'queued') return { label: 'QUEUED', tone: 'neutral' }
  if (source.runState === 'generating') return { label: 'GENERATING', tone: 'live' }
  if (source.runningTakes && source.runningTakes > 1) {
    return { label: `${source.runningTakes} TAKES RUNNING`, tone: 'live' }
  }
  if (source.runningTakes === 1) return { label: 'GENERATING', tone: 'live' }
  return null
}
