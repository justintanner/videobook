import './JobTile.css'
import { useContext, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import type { NodeProps } from '@xyflow/react'
import { AudioWaveform, Image, Video } from 'lucide-react'
import type { NotebookCellType } from 'videobook-engine'
import type { CanvasNode } from '@/videobook/notebook-canvas'
import type { JobsRow, JobsRowAction } from '@/videobook/jobs-presentation'
import type { NotebookCellGenerationPhase } from '@/videobook/notebook-cell-presentation'
import {
  jobActionDisabled,
  jobActionKey,
  jobEnqueuedLabel,
  shownJobActions,
} from '@/videobook/job-tile-view'
import { notebookGridTag } from '@/videobook/notebook-grid'
import { BusyIndicator } from './BusyIndicator'
import { CellPhaseSteps } from './cell-overlays/CellClockOverlay'
import { useElapsedLabel } from './cell-overlays/useElapsedLabel'
import { JOB_ACTION_ICONS, JOB_ACTION_LABELS, JOB_TONE_ICONS, PRIMARY_JOB_ACTIONS } from './job-row-display'
import { JobActionsContext } from './notebook-canvas-context'
import { ProviderTaskLink } from './ProviderTaskLink'

const NO_ROWS: readonly JobsRow[] = []
const INLINE_ACTION_LIMIT = 2

function JobClock({ row }: { row: JobsRow }) {
  if (row.clock) return <JobElapsed key={row.clock.from} from={row.clock.from} waiting={row.clock.kind === 'waiting'} />
  return row.duration ? <span className="job-tile-clock">{row.duration}</span> : null
}

function JobElapsed({ from, waiting }: { from: number; waiting: boolean }) {
  const elapsed = useElapsedLabel(from)
  return (
    <span
      className="job-tile-clock"
      title={waiting ? 'Time in the queue' : 'Time running'}
      aria-hidden="true"
    >
      {elapsed}
    </span>
  )
}

function JobStatus({ row }: { row: JobsRow }) {
  const Icon = JOB_TONE_ICONS[row.tone]
  return (
    <span className="job-tile-status">
      <Icon className={row.tone === 'running' ? 'jobs-spin' : undefined} aria-hidden="true" />
      {row.statusLabel}
    </span>
  )
}

function JobButton({ row, action, compact }: { row: JobsRow; action: JobsRowAction; compact: boolean }) {
  const { ready, busy, pendingKeys, run } = useContext(JobActionsContext)
  const pending = pendingKeys.has(jobActionKey(row, action))
  const Icon = JOB_ACTION_ICONS[action]
  const label = JOB_ACTION_LABELS[action]
  const name = `${label} ${row.title.toLowerCase()}`
  const iconOnly = compact && Icon !== undefined
  return (
    <button
      type="button"
      className={`job-tile-action nodrag nopan${PRIMARY_JOB_ACTIONS.has(action) ? ' job-tile-action-primary' : ''}`}
      aria-label={name}
      aria-busy={pending || undefined}
      title={name}
      disabled={jobActionDisabled(action, { ready, busy, pending })}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event: ReactMouseEvent<HTMLButtonElement>) => {
        event.stopPropagation()
        run(row, action)
      }}
    >
      {pending ? <BusyIndicator size={11} /> : Icon && <Icon aria-hidden="true" />}
      {!iconOnly && label}
    </button>
  )
}

function JobButtons({
  row,
  cellRetries,
  compact = false,
}: {
  row: JobsRow
  cellRetries: boolean
  compact?: boolean
}) {
  return shownJobActions(row, cellRetries).map((action) => (
    <JobButton key={action} row={row} action={action} compact={compact} />
  ))
}

function OtherJobs({ rows }: { rows: readonly JobsRow[] }) {
  if (rows.length === 0) return null
  return (
    <ul className="job-tile-others" aria-label="Other jobs here">
      {rows.map((row) => (
        <li key={row.key} data-tone={row.tone}>
          <JobStatus row={row} />
          <span className="job-tile-other-title" title={row.summary}>{row.title}</span>
          <JobClock row={row} />
          <JobButtons row={row} cellRetries={false} compact />
        </li>
      ))}
    </ul>
  )
}

function jobTileSummary(row: JobsRow, phase: NotebookCellGenerationPhase | null): string {
  return phase && row.live ? phase.label : row.summary
}

function otherRows(rows: readonly JobsRow[], leading: JobsRow): readonly JobsRow[] {
  return rows.filter((row) => row !== leading)
}

export function JobCard({
  row,
  rows,
  address,
  phase = null,
  overPicture = false,
  cellRetries = false,
  message,
  children,
}: {
  row: JobsRow
  rows: readonly JobsRow[]
  address: string
  phase?: NotebookCellGenerationPhase | null
  overPicture?: boolean
  cellRetries?: boolean
  message?: string
  children?: ReactNode
}) {
  const failed = row.tone === 'failed'
  return (
    <section
      className={`job-tile-card nowheel${overPicture ? ' job-tile-over-picture' : ''}`}
      data-tone={row.tone}
      role={failed ? 'alert' : 'status'}
      aria-label={`${address} ${row.title}: ${row.statusLabel.toLowerCase()}`}
    >
      <div className="job-tile-line">
        <JobStatus row={row} />
        <JobClock row={row} />
      </div>
      <strong className="job-tile-title">{row.title}</strong>
      {row.detail && <span className="job-tile-meta" title={row.detail}>{row.detail}</span>}
      <p className="job-tile-summary" title={row.errorDetail ?? undefined}>
        {row.errorCode && <code>{row.errorCode}</code>}
        {message ?? jobTileSummary(row, phase)}
      </p>
      {row.live && (phase
        ? <CellPhaseSteps phase={phase} />
        : <span className="cell-state-dock-bar" aria-hidden="true"><span /></span>)}
      {row.note && <span className="job-tile-meta" title={row.note}>{row.note}</span>}
      <span className="job-tile-meta">{jobEnqueuedLabel(row)} · try {row.attempt}</span>
      {row.providerTask && <ProviderTaskLink task={row.providerTask} />}
      <div className="job-tile-actions">
        <JobButtons row={row} cellRetries={cellRetries} />
        {children}
      </div>
      <OtherJobs rows={otherRows(rows, row)} />
    </section>
  )
}

export function JobStrip({
  row,
  rows,
  address,
  phase = null,
  cellRetries = false,
  message,
  children,
}: {
  row: JobsRow
  rows: readonly JobsRow[]
  address: string
  phase?: NotebookCellGenerationPhase | null
  cellRetries?: boolean
  message?: string
  children?: ReactNode
}) {
  const inline = !children && shownJobActions(row, cellRetries).length <= INLINE_ACTION_LIMIT
  const facts = [row.detail, row.note, `try ${row.attempt}`].filter(Boolean).join(' · ')
  return (
    <section
      className="job-tile-strip"
      data-tone={row.tone}
      role={row.tone === 'failed' ? 'alert' : 'status'}
      aria-label={`${address} ${row.title}: ${row.statusLabel.toLowerCase()}`}
    >
      {row.live && (phase
        ? <CellPhaseSteps phase={phase} />
        : <span className="cell-state-dock-bar" aria-hidden="true"><span /></span>)}
      <div className="job-tile-line">
        <JobStatus row={row} />
        <span className="job-tile-strip-title">{row.title}</span>
        <JobClock row={row} />
        {inline && <JobButtons row={row} cellRetries={cellRetries} compact />}
      </div>
      <p className="job-tile-summary" title={row.errorDetail ?? undefined}>
        {row.errorCode && <code>{row.errorCode}</code>}
        {message ?? jobTileSummary(row, phase)}
      </p>
      <span className="job-tile-meta" title={`${facts} · ${jobEnqueuedLabel(row)}`}>{facts}</span>
      {row.providerTask && <ProviderTaskLink task={row.providerTask} />}
      {!inline && (
        <div className="job-tile-actions">
          <JobButtons row={row} cellRetries={cellRetries} />
          {children}
        </div>
      )}
      <OtherJobs rows={otherRows(rows, row)} />
    </section>
  )
}

function ResultIcon({ kind }: { kind: NotebookCellType }) {
  if (kind === 'image') return <Image aria-hidden="true" />
  if (kind === 'audio') return <AudioWaveform aria-hidden="true" />
  return <Video aria-hidden="true" />
}

function resultLabel(kind: NotebookCellType, sourceAddress: string | null): string {
  const result = kind === 'image' || kind === 'audio' ? kind : 'video'
  return sourceAddress ? `New ${result} from ${sourceAddress}` : `New ${result}`
}

export function JobTileNode({ data }: NodeProps<CanvasNode>) {
  const rows = data.jobs ?? NO_ROWS
  const [leading] = rows
  if (!leading) return null
  const address = notebookGridTag(data.slot)
  return (
    <article className="cell-node cell-node-pending job-tile" data-job-tile="result" data-tone={leading.tone}>
      <section className="cell-node-shell">
        <header className="cell-node-header job-tile-header">
          <span className="job-tile-kind">
            <ResultIcon kind={data.kind} />
            {resultLabel(data.kind, data.jobTile?.sourceAddress ?? null)}
          </span>
          <strong className="cell-ref-address">{address}</strong>
        </header>
        <div className="cell-node-body">
          <JobCard row={leading} rows={rows} address={address} />
        </div>
      </section>
    </article>
  )
}
