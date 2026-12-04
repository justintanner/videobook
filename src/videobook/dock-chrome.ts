import type { PostView } from '../../server/src/posts/post-contract'
import type { NotebookCellType } from 'videobook-engine'
import { compactGenerationModel } from './output-generation'
import { cellTypeLabel } from './notebook-cell-presentation'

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

export interface DockAnalysisSummary {
  clipAddress: string | null
  shotCount: number
}

export interface DockCellTitleSource {
  analysis?: DockAnalysisSummary | null
  assetLabel?: string | null
  label?: string | null
  model?: string | null
  modelTitle?: string | null
  post?: PostView | null
  provider?: string | null
  type: NotebookCellType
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
  return source.label ?? null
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
