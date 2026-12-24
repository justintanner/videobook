import './JobTile.css'
import { useContext, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import type { NodeProps } from '@xyflow/react'
import { AudioWaveform, Image, ListTodo, Video } from 'lucide-react'
import type { NotebookCellType } from 'videobook-engine'
import type { CanvasNode } from '@/videobook/notebook-canvas'
import type { JobsRow, JobsRowAction } from '@/videobook/jobs-presentation'
import type { NotebookCellGenerationPhase } from '@/videobook/notebook-cell-presentation'
import type { CellJobs } from '@/videobook/job-tiles'
import {
  isEndedBadly,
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
      <Icon className={row.tone === 'running' ? 'job-tile-spin' : undefined} aria-hidden="true" />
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

function OtherJobs({ rows, inFull }: { rows: readonly JobsRow[]; inFull: boolean }) {
  if (rows.length === 0) return null
  if (inFull) return <JobEntries rows={rows} label="Other jobs here" />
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

function JobProgress({ row, phase }: { row: JobsRow; phase: NotebookCellGenerationPhase | null }) {
  if (!row.live) return null
  return phase
    ? <CellPhaseSteps phase={phase} />
    : <span className="cell-state-dock-bar" aria-hidden="true"><span /></span>
}

function JobErrorDetails({ row }: { row: JobsRow }) {
  if (row.tone !== 'failed' || !row.errorDetail) return null
  return (
    <details className="job-tile-error nodrag nopan" onClick={(event) => event.stopPropagation()}>
      <summary>Details</summary>
      <pre>{row.errorDetail}</pre>
    </details>
  )
}

function JobFacts({
  row,
  phase = null,
  message,
}: {
  row: JobsRow
  phase?: NotebookCellGenerationPhase | null
  message?: string
}) {
  const subject = row.target.tag ? null : row.target.label
  return (
    <>
      {subject && <span className="job-tile-meta" title={subject}>{subject}</span>}
      {row.detail && <span className="job-tile-meta" title={row.detail}>{row.detail}</span>}
      <p className="job-tile-summary" title={row.errorDetail ?? undefined}>
        {row.errorCode && <code>{row.errorCode}</code>}
        {message ?? jobTileSummary(row, phase)}
      </p>
      <JobProgress row={row} phase={phase} />
      {row.note && <span className="job-tile-meta" title={row.note}>{row.note}</span>}
      <span className="job-tile-meta">{jobEnqueuedLabel(row)} · try {row.attempt}</span>
      {row.providerTask && <ProviderTaskLink task={row.providerTask} />}
      <JobErrorDetails row={row} />
    </>
  )
}

function JobEntries({ rows, label }: { rows: readonly JobsRow[]; label: string }) {
  return (
    <ul className="job-tile-entries" aria-label={label}>
      {rows.map((row) => (
        <li key={row.key} className="job-tile-entry" data-tone={row.tone}>
          <div className="job-tile-line">
            <JobStatus row={row} />
            <span className="job-tile-strip-title" title={row.title}>{row.title}</span>
            <JobClock row={row} />
          </div>
          <JobFacts row={row} />
          <div className="job-tile-actions">
            <JobButtons row={row} cellRetries={false} />
          </div>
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
  othersInFull = false,
  message,
  children,
}: {
  row: JobsRow
  rows: readonly JobsRow[]
  address: string
  phase?: NotebookCellGenerationPhase | null
  overPicture?: boolean
  cellRetries?: boolean
  othersInFull?: boolean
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
      <JobFacts row={row} phase={phase} message={message} />
      <div className="job-tile-actions">
        <JobButtons row={row} cellRetries={cellRetries} />
        {children}
      </div>
      <OtherJobs rows={otherRows(rows, row)} inFull={othersInFull} />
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
      <JobProgress row={row} phase={phase} />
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
      <OtherJobs rows={otherRows(rows, row)} inFull={false} />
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

function DismissEnded({ rows }: { rows: readonly JobsRow[] }) {
  const { dismiss } = useContext(JobActionsContext)
  const ended = rows.filter(isEndedBadly)
  if (ended.length < 2) return null
  return (
    <button
      type="button"
      className="job-tile-action job-tile-dismiss-all nodrag nopan"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event: ReactMouseEvent<HTMLButtonElement>) => {
        event.stopPropagation()
        dismiss(ended.map((row) => row.key))
      }}
    >
      Dismiss all {ended.length} failed or cancelled
    </button>
  )
}

function BookJobsCard({ rows, address }: { rows: readonly JobsRow[]; address: string }) {
  return (
    <section className="job-tile-card nowheel" role="status" aria-label={`${address} Book jobs`}>
      <DismissEnded rows={rows} />
      <JobEntries rows={rows} label="Jobs with no cell on this board" />
    </section>
  )
}

export function JobTileNode({ data }: NodeProps<CanvasNode>) {
  const rows = data.jobs ?? NO_ROWS
  const [leading] = rows
  if (!leading || !data.jobTile) return null
  const address = notebookGridTag(data.slot)
  const book = data.jobTile.kind === 'book'
  return (
    <article
      className={`cell-node cell-node-pending job-tile${data.highlighted ? ' cell-node-highlight' : ''}`}
      data-job-tile={data.jobTile.kind}
      data-tone={leading.tone}
    >
      <section className="cell-node-shell">
        <header className="cell-node-header job-tile-header">
          <span className="job-tile-kind">
            {book ? <ListTodo aria-hidden="true" /> : <ResultIcon kind={data.kind} />}
            {data.jobTile.kind === 'book'
              ? `Book jobs · ${rows.length}`
              : resultLabel(data.kind, data.jobTile.sourceAddress)}
          </span>
          <strong className="cell-ref-address">{address}</strong>
        </header>
        <div className="cell-node-body">
          {book
            ? <BookJobsCard rows={rows} address={address} />
            : <JobCard row={leading} rows={rows} address={address} othersInFull />}
        </div>
      </section>
    </article>
  )
}

function JobGroup({ title, rows }: { title: string; rows: readonly JobsRow[] }) {
  if (rows.length === 0) return null
  return (
    <section className="cell-jobs-group">
      <h3>{title} · {rows.length}</h3>
      <JobEntries rows={rows} label={`${title} jobs`} />
    </section>
  )
}

export function CellJobsPanel({ address, jobs }: { address: string; jobs: CellJobs }) {
  const empty = jobs.open.length + jobs.earlier.length === 0
  return (
    <div className="inspector-body cell-jobs-panel">
      <JobGroup title="Open" rows={jobs.open} />
      <JobGroup title="Earlier" rows={jobs.earlier} />
      {empty && <p className="cell-jobs-empty">None of the latest 200 jobs in this book is for {address}.</p>}
    </div>
  )
}
