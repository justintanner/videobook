import type { ReactNode } from 'react'
import type { NotebookCellType } from 'videobook-engine'
import { isGenerationCreditError } from '../../../../server/src/generation-credit-error'
import { isNotebookMediaPresentationCellType } from '@/videobook/notebook-cell-types'
import {
  notebookCellGenerationPhase,
  notebookCellStateFromStatus,
} from '@/videobook/notebook-cell-presentation'
import type { JobsRow } from '@/videobook/jobs-presentation'
import { isEndedBadly, leadingJobRow } from '@/videobook/job-tile-view'
import { JobCard, JobStrip } from '../JobTile'
import { CellClockDock, CellClockOverlay } from './CellClockOverlay'
import { CellFailedActions, CellFailedOverlay, type DownloadRetry } from './CellFailedOverlay'

const NO_JOBS: readonly JobsRow[] = []

function failureLabel(
  kind: NotebookCellType,
  downloadRetry: DownloadRetry | undefined,
  generation: boolean,
): string {
  if (downloadRetry) return 'DOWNLOAD FAILED'
  return isNotebookMediaPresentationCellType(kind) && !generation ? 'MEDIA FAILED' : 'GENERATION FAILED'
}

interface CellStateOverlayProps {
  kind: NotebookCellType
  address: string
  status: string
  statusStartedAt?: string
  statusError?: string
  icon: ReactNode
  generation?: boolean
  onRepair?: () => void
  onRetry?: () => void
  downloadRetry?: DownloadRetry
  onDelete?: () => void
  disabled?: boolean
  docked?: boolean
  overPicture?: boolean
  jobs?: readonly JobsRow[]
}

export function CellStateOverlay({ jobs = NO_JOBS, ...cell }: CellStateOverlayProps) {
  const presentation = notebookCellStateFromStatus(cell.kind, cell.status, {
    error: cell.statusError ?? null,
    startedAt: cell.statusStartedAt ?? null,
  })
  const leading = leadingJobRow(jobs, presentation.overlay)
  if (!leading) return <CellOwnState {...cell} />

  const job = {
    row: leading,
    rows: jobs,
    address: `@${cell.address}`,
    phase: cell.generation ? notebookCellGenerationPhase(cell.status) : null,
  }
  if (presentation.overlay === null) return <JobStrip {...job} phase={null} />
  if (!isEndedBadly(leading)) {
    return cell.docked ? <JobStrip {...job} /> : <JobCard {...job} overPicture={cell.overPicture} />
  }

  const creditFailure = isGenerationCreditError(presentation.error ?? '')
  const onRetry = cell.downloadRetry || creditFailure ? cell.onRetry : undefined
  const failure = {
    ...job,
    cellRetries: onRetry !== undefined,
    message: cell.downloadRetry ? presentation.error?.split('\n', 1)[0] : undefined,
    children: (
      <CellFailedActions
        address={cell.address}
        onRepair={creditFailure ? undefined : cell.onRepair}
        onRetry={onRetry}
        downloadRetry={cell.downloadRetry}
        onDelete={cell.onDelete}
        disabled={cell.disabled ?? false}
      />
    ),
  }
  return cell.docked ? <JobStrip {...failure} /> : <JobCard {...failure} overPicture={cell.overPicture} />
}

function CellOwnState({
  kind,
  address,
  status,
  statusStartedAt,
  statusError,
  icon,
  generation = false,
  onRepair,
  onRetry,
  downloadRetry,
  onDelete,
  disabled,
  docked = false,
  overPicture = false,
}: Omit<CellStateOverlayProps, 'jobs'>) {
  const presentation = notebookCellStateFromStatus(kind, status, {
    error: statusError ?? null,
    startedAt: statusStartedAt ?? null,
  })

  if (presentation.overlay === 'clock' && presentation.label) {
    const phase = generation ? notebookCellGenerationPhase(status) : null
    if (docked) {
      const waiting = presentation.tone === 'queued'
      return (
        <CellClockDock
          label={presentation.label}
          detail={waiting ? 'Waiting for a slot' : phase?.label ?? presentation.label}
          address={address}
          startedAt={presentation.startedAt}
          phase={waiting ? null : phase}
          waiting={waiting}
        />
      )
    }
    return (
      <CellClockOverlay
        icon={icon}
        label={presentation.label}
        address={address}
        startedAt={presentation.startedAt}
        variant={status === 'downloading' ? 'stream' : 'rise'}
        phase={phase}
        overPicture={overPicture}
      />
    )
  }

  if (presentation.overlay === 'failed' && presentation.error) {
    const creditFailure = isGenerationCreditError(presentation.error)
    return (
      <CellFailedOverlay
        error={presentation.error}
        label={failureLabel(kind, downloadRetry, generation)}
        address={address}
        onRepair={creditFailure ? undefined : onRepair}
        onRetry={downloadRetry || creditFailure ? onRetry : undefined}
        downloadRetry={downloadRetry}
        onDelete={onDelete}
        disabled={disabled}
        docked={docked}
      />
    )
  }

  return null
}
