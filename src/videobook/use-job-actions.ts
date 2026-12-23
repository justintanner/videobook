import { useCallback, useState } from 'react'
import type { JobsRow, JobsRowAction } from './jobs-presentation'
import { jobActionKey } from './job-tile-view'

export interface JobActionHandlers {
  cancelJob: (jobId: number) => Promise<void>
  retryJob: (jobId: number) => Promise<void>
  continuePlan: (planId: string) => Promise<void>
  revisePlan: (planId: string, action: 'retry' | 'switch' | 'omit') => Promise<void>
  dismiss: (keys: readonly string[]) => void
}

function jobActionTask(
  row: JobsRow,
  action: JobsRowAction,
  handlers: JobActionHandlers,
): (() => Promise<void>) | null {
  if (row.source.kind === 'job') {
    const { jobId } = row.source
    if (action === 'cancel') return () => handlers.cancelJob(jobId)
    if (action === 'retry') return () => handlers.retryJob(jobId)
    return null
  }
  const { planId } = row.source
  if (action === 'continue') return () => handlers.continuePlan(planId)
  if (action === 'retry' || action === 'switch' || action === 'omit') {
    return () => handlers.revisePlan(planId, action)
  }
  return null
}

export function useJobActions(handlers: JobActionHandlers): {
  pendingKeys: ReadonlySet<string>
  run: (row: JobsRow, action: JobsRowAction) => void
} {
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set())

  const track = useCallback(async (key: string, task: () => Promise<void>) => {
    setPendingKeys((current) => new Set([...current, key]))
    try {
      await task()
    } finally {
      setPendingKeys((current) => new Set([...current].filter((entry) => entry !== key)))
    }
  }, [])

  const run = (row: JobsRow, action: JobsRowAction) => {
    if (action === 'dismiss') {
      handlers.dismiss([row.key])
      return
    }
    const task = jobActionTask(row, action, handlers)
    if (task) void track(jobActionKey(row, action), task)
  }

  return { pendingKeys, run }
}
