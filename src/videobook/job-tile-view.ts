import type { JobsRow, JobsRowAction } from './jobs-presentation'

export type JobOverlay = 'clock' | 'failed' | null

export function isEndedBadly(row: JobsRow): boolean {
  return row.tone === 'failed' || row.tone === 'cancelled'
}

function isUnderWay(row: JobsRow): boolean {
  return row.tone === 'running' || row.tone === 'queued'
}

export function leadingJobRow(rows: readonly JobsRow[], overlay: JobOverlay): JobsRow | null {
  if (!overlay) return rows[0] ?? null
  const underWay = rows.find(isUnderWay) ?? null
  return overlay === 'failed' ? rows.find(isEndedBadly) ?? underWay : underWay
}

export function shownJobActions(row: JobsRow, cellRetries: boolean): JobsRowAction[] {
  return cellRetries ? row.actions.filter((action) => action !== 'retry') : row.actions
}

export function jobActionKey(row: JobsRow, action: JobsRowAction): string {
  return `${row.key}:${action}`
}

export function jobActionDisabled(
  action: JobsRowAction,
  state: { ready: boolean; busy: boolean; pending: boolean },
): boolean {
  if (action === 'dismiss') return false
  if (!state.ready || state.pending) return true
  return action !== 'cancel' && state.busy
}

export function jobEnqueuedLabel(row: JobsRow): string {
  return `Queued at ${new Date(row.timestamp).toLocaleTimeString()}`
}
