import {
  Ban,
  CircleAlert,
  CircleCheck,
  CircleX,
  Clock,
  LoaderCircle,
  RotateCcw,
  Square,
  X,
  type LucideIcon,
} from 'lucide-react'
import type { JobsRowAction, JobsRowTone } from '@/videobook/jobs-presentation'

export const JOB_TONE_ICONS: Record<JobsRowTone, LucideIcon> = {
  review: CircleAlert,
  failed: CircleX,
  running: LoaderCircle,
  queued: Clock,
  done: CircleCheck,
  cancelled: Ban,
  omitted: X,
}

export const JOB_ACTION_LABELS: Record<JobsRowAction, string> = {
  continue: 'Continue',
  retry: 'Retry',
  switch: 'Switch model',
  omit: 'Omit',
  cancel: 'Cancel',
  dismiss: 'Dismiss',
}

export const JOB_ACTION_ICONS: Partial<Record<JobsRowAction, LucideIcon>> = {
  retry: RotateCcw,
  cancel: Square,
  dismiss: X,
}

export const PRIMARY_JOB_ACTIONS: ReadonlySet<JobsRowAction> = new Set(['continue', 'retry'])
