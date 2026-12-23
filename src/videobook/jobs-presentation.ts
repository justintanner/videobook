import type { NotebookCell, NotebookCellType, UsageEntry, UsageRollupGroup } from 'videobook-engine'
import { qualifiedStageCost, type CommandPlan } from '@/videobook/command-plan'
import { formatUsageCost } from '@/videobook/book-usage'
import { usageNotBilledNote, usageTotalFigures } from '@/videobook/usage-cost'
import { notebookGridTag } from '@/videobook/notebook-grid'
import { isPublishedPostCell } from '@/videobook/notebook-published-post'
import type { ProviderTaskStatus } from '../../server/src/provider-status-link'

export interface JobsScreenJob {
  providerTask?: ProviderTaskStatus | null
  id: number
  operationId: string
  type: string
  state: string
  artifactId: string | null
  attempts: number
  maxAttempts: number
  error: { message: string; code: string | null } | null
  payload: Record<string, unknown> | null
  enqueuedAt: number
  startedAt: number | null
  finishedAt: number | null
  usage?: UsageRollupGroup | null
  notBilledCalls?: readonly UsageEntry[]
}

export interface JobsScreenPlan {
  planId: string
  cellId: string
  status: string
  plan: CommandPlan
  outputArtifactId: string | null
  error: string | null
  createdAt: string
  updatedAt: string
}

export interface JobsScreenAsset {
  artifactId: string
  status: string
  mediaUrl: string | null
}

export type JobsRowTone =
  | 'review'
  | 'failed'
  | 'running'
  | 'queued'
  | 'done'
  | 'cancelled'
  | 'omitted'

type JobsBandId = 'attention' | 'running' | 'queued' | 'finished'

export type JobsRowAction = 'continue' | 'retry' | 'switch' | 'omit' | 'cancel' | 'dismiss'

export type JobsFilter = 'all' | 'attention' | 'active' | 'finished'

export interface JobsRowClock {
  kind: 'waiting' | 'elapsed'
  from: number
}

type JobsRowSource =
  | { kind: 'job'; jobId: number }
  | { kind: 'plan'; planId: string }

interface JobsRowTarget {
  tag: string | null
  label: string | null
}

export interface JobsRow {
  providerTask?: ProviderTaskStatus | null
  key: string
  source: JobsRowSource
  tone: JobsRowTone
  band: JobsBandId
  statusLabel: string
  title: string
  detail: string | null
  target: JobsRowTarget
  summary: string
  note: string | null
  errorCode: string | null
  errorDetail: string | null
  attempt: string
  timestamp: number
  sortAt: number
  clock: JobsRowClock | null
  duration: string | null
  live: boolean
  actions: JobsRowAction[]
}

export interface JobsBand {
  id: JobsBandId
  label: string
  rows: JobsRow[]
}

export interface JobsCounts {
  total: number
  attention: number
  active: number
  finished: number
}

const JOB_TITLES: Record<string, string> = {
  run_notebook: 'Run notebook',
  semantic_index: 'Semantic index',
  extract_waveform: 'Extract waveform',
  extract_video_poster: 'Create video poster',
  assess_video_proxy: 'Check video proxy',
  backfill_media_duration: 'Measure media duration',
  extract_audio: 'Extract audio',
  extract_notebook_audio: 'Extract audio',
  extract_notebook_frame: 'Extract frame',
  transcribe: 'Transcribe',
  transcribe_video_audio: 'Transcribe',
  await_notebook_output: 'Generate media',
  complete_kie_task: 'Finish generation',
  render_captions: 'Render subtitles',
  render_project: 'Render video',
  cut_video_ranges: 'Cut clips',
  smooth_scene_concat: 'Join scenes',
  splice_video: 'Splice videos',
  generate_acestep_cover: 'Make cover song',
  render_qr_outro: 'Render QR outro',
  remake_link: 'Remake video',
  process_video: 'Prepare video',
  process_image: 'Prepare image',
  process_audio: 'Prepare audio',
  relayout_notebook: 'Arrange board',
  post_to_x: 'Post to X',
}

const BAND_LABELS: Record<JobsBandId, string> = {
  attention: 'Needs attention',
  running: 'Running',
  queued: 'Queued',
  finished: 'Finished',
}

const BAND_ORDER: JobsBandId[] = ['attention', 'running', 'queued', 'finished']

const GENERATION_JOBS: ReadonlySet<string> = new Set(['run_notebook', 'await_notebook_output', 'generate_media'])

const GENERATED_KINDS: Partial<Record<NotebookCellType, string>> = {
  generate_image: 'image',
  generate_video: 'video',
  generate_audio: 'audio',
}

export function humanizeJobType(type: string): string {
  const known = JOB_TITLES[type]
  if (known) return known
  const words = type.replace(/[_-]+/g, ' ').trim()
  if (words.length === 0) return type
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function formatDuration(ms: number): string {
  const clamped = Math.max(0, ms)
  if (clamped < 10_000) return `${(clamped / 1000).toFixed(1)}s`
  const totalSeconds = Math.round(clamped / 1000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, '0')}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
}

function shortArtifactId(artifactId: string): string {
  return artifactId.slice(0, 8)
}

function jobRowTone(state: string): JobsRowTone {
  switch (state) {
    case 'queued': return 'queued'
    case 'running':
    case 'completing': return 'running'
    case 'failed': return 'failed'
    case 'aborted': return 'cancelled'
    default: return 'done'
  }
}

function planRowTone(status: string, outputReady: boolean): JobsRowTone {
  switch (status) {
    case 'awaiting-output': return outputReady ? 'review' : 'running'
    case 'failed': return 'failed'
    case 'queued': return 'queued'
    case 'omitted': return 'omitted'
    default: return 'done'
  }
}

function toneBand(tone: JobsRowTone): JobsBandId {
  switch (tone) {
    case 'review':
    case 'failed': return 'attention'
    case 'running': return 'running'
    case 'queued': return 'queued'
    default: return 'finished'
  }
}

function toneStatusLabel(tone: JobsRowTone): string {
  return tone.toUpperCase()
}

function cellTarget(cell: NotebookCell | undefined): JobsRowTarget {
  if (!cell) return { tag: null, label: null }
  return {
    tag: notebookGridTag(cell.slot),
    label: cell.label ?? cell.prompt ?? null,
  }
}

function jobTarget(job: JobsScreenJob, cell: NotebookCell | undefined, assetLabel: string | undefined): JobsRowTarget {
  if (cell) return cellTarget(cell)
  if (assetLabel) return { tag: null, label: assetLabel }
  return { tag: null, label: job.artifactId ? `artifact ${shortArtifactId(job.artifactId)}` : null }
}

function generatingCell(cell: NotebookCell | undefined, cells: readonly NotebookCell[]): NotebookCell | undefined {
  if (!cell || GENERATED_KINDS[cell.type]) return cell
  const producerId = cell.inputs?.producerCellId
  return cells.find((candidate) => candidate.id === producerId)
}

function jobTitle(job: JobsScreenJob, producer: NotebookCell | undefined): string {
  const kind = producer ? GENERATED_KINDS[producer.type] : undefined
  if (kind && GENERATION_JOBS.has(job.type)) return `Generate ${kind}`
  return humanizeJobType(job.type)
}

function payloadString(payload: Record<string, unknown> | null, key: string): string | null {
  const value = payload?.[key]
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function jobDetail(job: JobsScreenJob, producer: NotebookCell | undefined): string | null {
  const generator = GENERATION_JOBS.has(job.type) ? producer : undefined
  const parts = [
    payloadString(job.payload, 'provider') ?? generator?.provider,
    payloadString(job.payload, 'model') ?? generator?.model,
  ].filter((part): part is string => Boolean(part))
  return parts.length > 0 ? parts.join(' · ') : null
}

function jobActions(state: string): JobsRowAction[] {
  if (state === 'queued' || state === 'running' || state === 'completing') return ['cancel']
  if (state === 'failed' || state === 'aborted') return ['retry']
  return []
}

function jobDuration(job: JobsScreenJob): string | null {
  return job.startedAt === null || job.finishedAt === null
    ? null
    : formatDuration(job.finishedAt - job.startedAt)
}

function jobClock(job: JobsScreenJob): JobsRowClock | null {
  if (job.state === 'queued') return { kind: 'waiting', from: job.enqueuedAt }
  if (job.state === 'running' || job.state === 'completing') {
    return { kind: 'elapsed', from: job.startedAt ?? job.enqueuedAt }
  }
  return null
}

function queueSummary(position: number | undefined): string {
  if (position === undefined) return 'Waiting for a worker'
  return position === 0 ? 'Next up' : `${position} ahead in queue`
}

function jobSummary(job: JobsScreenJob, title: string, position: number | undefined): string {
  switch (job.state) {
    case 'queued': return queueSummary(position)
    case 'running': return `${title} in progress`
    case 'completing': return 'Finishing up'
    case 'failed': return job.error?.message ?? 'Failed without an error message'
    case 'aborted': return job.error?.message ?? 'Cancelled'
    default: return 'Completed'
  }
}

export function queuePositions(jobs: readonly JobsScreenJob[]): ReadonlyMap<number, number> {
  const queued = jobs
    .filter((job) => job.state === 'queued')
    .sort((left, right) => left.enqueuedAt - right.enqueuedAt || left.id - right.id)
  return new Map(queued.map((job, index) => [job.id, index]))
}

function jobCostNote(job: JobsScreenJob): string | null {
  if (!job.usage || job.usage.count === 0) return null
  const figures = usageTotalFigures(job.usage)
  const parts = [
    figures.actual ? `${figures.actual} actual` : null,
    figures.estimate ? `est. ${figures.estimate}` : null,
    job.usage.pendingCount > 0 ? `est. ${formatUsageCost(job.usage.pendingEstimateUsd)} in progress` : null,
    figures.partial?.toLowerCase() ?? null,
    usageNotBilledNote(job.notBilledCalls ?? []),
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : null
}

function jobErrorCode(job: JobsScreenJob): string | null {
  const code = job.error?.code ?? null
  return code && code !== 'Error' ? code : null
}

function jobNote(job: JobsScreenJob): string | null {
  const parts = [job.state === 'aborted' ? 'nothing was written' : null, jobCostNote(job)].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : null
}

function jobErrorDetail(job: JobsScreenJob): string | null {
  if (!job.error) return null
  return [
    `${job.error.code ? `${job.error.code} · ` : ''}${job.error.message}`,
    `operation ${job.operationId} · enqueued ${new Date(job.enqueuedAt).toLocaleString()}`,
  ].join('\n')
}

export interface JobRowContext {
  cell?: NotebookCell
  cells: readonly NotebookCell[]
  assetLabel?: string
  position?: number
}

export function jobRow(job: JobsScreenJob, { cell, cells, assetLabel, position }: JobRowContext): JobsRow {
  const tone = jobRowTone(job.state)
  const producer = generatingCell(cell, cells)
  const title = jobTitle(job, producer)
  return {
    key: `job:${job.id}`,
    providerTask: job.providerTask,
    source: { kind: 'job', jobId: job.id },
    tone,
    band: toneBand(tone),
    statusLabel: tone === 'done' && job.state !== 'done' ? job.state.toUpperCase() : toneStatusLabel(tone),
    title,
    detail: jobDetail(job, producer),
    target: jobTarget(job, cell, assetLabel),
    summary: jobSummary(job, title, position),
    note: jobNote(job),
    errorCode: jobErrorCode(job),
    errorDetail: jobErrorDetail(job),
    attempt: `${job.attempts}/${job.maxAttempts}`,
    timestamp: job.enqueuedAt,
    sortAt: job.finishedAt ?? job.startedAt ?? job.enqueuedAt,
    clock: jobClock(job),
    duration: jobDuration(job),
    live: tone === 'running',
    actions: jobActions(job.state),
  }
}

function planStage(plan: JobsScreenPlan) {
  const stage = plan.plan.stages.find((candidate) =>
    candidate.kind === 'queued' && candidate.jobType === 'generation')
  return stage?.kind === 'queued' ? stage : null
}

function planActions(plan: JobsScreenPlan, outputReady: boolean): JobsRowAction[] {
  const actions: JobsRowAction[] = []
  if (outputReady && plan.status !== 'continued' && plan.status !== 'omitted') {
    actions.push('continue')
  }
  if (plan.status === 'failed' || (plan.status === 'awaiting-output' && outputReady)) {
    actions.push('retry', 'switch', 'omit')
  }
  return actions
}

function planCostNote(plan: JobsScreenPlan): string | null {
  const stage = planStage(plan)
  const parts: string[] = []
  if (stage?.estimatedCostUsd !== undefined) {
    const amount = `$${stage.estimatedCostUsd.toFixed(2)}`
    parts.push(qualifiedStageCost(stage, amount) ?? `est. ${amount}`)
  }
  if (plan.outputArtifactId) parts.push(`output ${shortArtifactId(plan.outputArtifactId)}`)
  return parts.length > 0 ? parts.join(' · ') : null
}

function planSummary(plan: JobsScreenPlan, outputReady: boolean): Pick<JobsRow, 'summary' | 'note'> {
  const note = planCostNote(plan)
  switch (plan.status) {
    case 'awaiting-output':
      return {
        summary: outputReady
          ? 'Output ready — review before inserting'
          : 'Waiting for generated media',
        note,
      }
    case 'failed':
      return { summary: plan.error ?? 'Generation failed', note }
    case 'queued':
      return { summary: 'Generation queued', note }
    case 'continued':
      return { summary: 'Generation complete', note }
    case 'omitted':
      return {
        summary: 'Left out of the sequence',
        note: plan.outputArtifactId ? `output kept as ${shortArtifactId(plan.outputArtifactId)}` : null,
      }
    default:
      return { summary: 'Generation finished', note }
  }
}

function parsePlanTime(value: string): number {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function planTitle(
  plan: JobsScreenPlan,
  cell: NotebookCell | undefined,
  stage: ReturnType<typeof planStage>,
): string {
  if (cell?.type.startsWith('generate_')) return humanizeJobType(cell.type)
  if (stage) return 'Generate'
  return plan.plan.summary
}

export function planOutputReady(plan: JobsScreenPlan, assets: readonly JobsScreenAsset[]): boolean {
  return assets.some((asset) =>
    asset.artifactId === plan.outputArtifactId
    && asset.status === 'ready'
    && Boolean(asset.mediaUrl))
}

export function planRow(
  plan: JobsScreenPlan,
  cell: NotebookCell | undefined,
  outputReady: boolean,
): JobsRow {
  const tone = planRowTone(plan.status, outputReady)
  const stage = planStage(plan)
  const detail = stage
    ? [stage.provider, stage.model ?? stage.tool].filter((part): part is string => Boolean(part)).join(' · ')
    : null
  const startedAt = parsePlanTime(plan.createdAt)
  return {
    key: `plan:${plan.planId}`,
    source: { kind: 'plan', planId: plan.planId },
    tone,
    band: toneBand(tone),
    statusLabel: toneStatusLabel(tone),
    title: planTitle(plan, cell, stage),
    detail: detail && detail.length > 0 ? detail : null,
    target: cellTarget(cell),
    ...planSummary(plan, outputReady),
    errorCode: null,
    errorDetail: plan.error,
    attempt: '1/1',
    timestamp: startedAt,
    sortAt: parsePlanTime(plan.updatedAt) || startedAt,
    clock: tone === 'running' ? { kind: 'elapsed', from: startedAt } : null,
    duration: null,
    live: tone === 'running',
    actions: planActions(plan, outputReady),
  }
}

export function withPlan(row: JobsRow, plan: JobsRow | null): JobsRow {
  if (!plan) return row
  const planLeads = row.tone === 'failed' && plan.tone === 'failed'
  return {
    ...row,
    detail: row.detail ?? plan.detail,
    note: row.note ?? plan.note,
    ...(planLeads ? { source: plan.source, actions: plan.actions } : {}),
  }
}

interface BuildJobsRowsInput {
  jobs: JobsScreenJob[]
  plans: JobsScreenPlan[]
  cells: NotebookCell[]
  assets?: JobsScreenAsset[]
  now: number
}

function presentingCell(artifactId: string | null, cells: readonly NotebookCell[]): NotebookCell | undefined {
  if (!artifactId) return undefined
  return cells.find((cell) => !isPublishedPostCell(cell) && cell.outputArtifactId === artifactId)
}

function clockNote(clock: JobsRowClock | null, now: number): string | null {
  if (!clock) return null
  const time = formatDuration(now - clock.from)
  return clock.kind === 'waiting' ? `waiting ${time}` : `${time} elapsed`
}

function timedJobRow(row: JobsRow, now: number): JobsRow {
  return { ...row, note: [clockNote(row.clock, now), row.note].filter(Boolean).join(' · ') || null }
}

export function buildJobsRows({ jobs, plans, cells, assets = [], now }: BuildJobsRowsInput): JobsRow[] {
  return [
    ...plans.map((plan) => planRow(
      plan,
      cells.find((cell) => cell.id === plan.cellId),
      planOutputReady(plan, assets),
    )),
    ...jobs.map((job) => timedJobRow(
      jobRow(job, { cell: presentingCell(job.artifactId, cells), cells }),
      now,
    )),
  ]
}

function withQueuePositions(rows: JobsRow[]): JobsRow[] {
  return rows.map((row, index) => ({
    ...row,
    summary: index === 0 ? 'Next up' : `${index} ahead in queue`,
  }))
}

function sortBand(id: JobsBandId, rows: JobsRow[]): JobsRow[] {
  switch (id) {
    case 'running':
      return [...rows].sort((a, b) => a.sortAt - b.sortAt)
    case 'queued':
      return withQueuePositions([...rows].sort((a, b) => a.timestamp - b.timestamp))
    default:
      return [...rows].sort((a, b) => b.sortAt - a.sortAt)
  }
}

export function groupJobsRows(rows: JobsRow[]): JobsBand[] {
  return BAND_ORDER.map((id) => ({
    id,
    label: BAND_LABELS[id],
    rows: sortBand(id, rows.filter((row) => row.band === id)),
  }))
}

export function countJobsBands(bands: JobsBand[]): JobsCounts {
  const size = (id: JobsBandId) => bands.find((band) => band.id === id)?.rows.length ?? 0
  const attention = size('attention')
  const active = size('running') + size('queued')
  const finished = size('finished')
  return { total: attention + active + finished, attention, active, finished }
}

export function filterJobsBands(bands: JobsBand[], filter: JobsFilter): JobsBand[] {
  if (filter === 'all') return bands.filter((band) => band.rows.length > 0)
  const wanted: JobsBandId[] = filter === 'attention'
    ? ['attention']
    : filter === 'active'
      ? ['running', 'queued']
      : ['finished']
  return bands.filter((band) => wanted.includes(band.id) && band.rows.length > 0)
}
