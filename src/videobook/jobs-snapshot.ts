import type { JobRecord } from './workspace-responses'

const OPEN_STATES: ReadonlySet<string> = new Set(['queued', 'running', 'completing'])

export function jobsAheadOfNotebook(
  current: readonly JobRecord[],
  next: readonly JobRecord[],
): JobRecord[] {
  const open = new Set(current.filter((job) => OPEN_STATES.has(job.state)).map((job) => job.id))
  return next.map((job) => job.state === 'done' && open.has(job.id)
    ? { ...job, state: 'completing', finishedAt: null }
    : job)
}
