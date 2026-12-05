import { describe, expect, it } from 'vitest'
import { asJobs, asNotebook } from './workspace-responses'

describe('asNotebook', () => {
  it('keeps output cells and their connections when an older server returns a goal', () => {
    const snapshot = asNotebook({
      id: 'book-notebook', name: 'Short', createdAt: '2026-01-01T00:00:00Z',
      cells: [
        { id: 'brief', type: 'goal', slot: { row: 0, column: 0 } },
        { id: 'clip', type: 'video', slot: { row: 1, column: 0 } },
        { id: 'post', type: 'post', slot: { row: 2, column: 0 } },
      ],
      edges: [
        { id: 'generated', source: 'brief', target: 'clip', targetInput: 'video1' },
        { id: 'reference', source: 'clip', target: 'brief', targetInput: 'video1' },
        { id: 'posted', source: 'clip', target: 'post', targetInput: 'video1' },
      ],
    })
    expect(snapshot?.cells.map(cell => cell.id)).toEqual(['clip', 'post'])
    expect(snapshot?.edges.map(edge => edge.id)).toEqual(['posted'])
  })
})

describe('asJobs', () => {
  it('keeps the usage totals list_jobs attaches to a job and drops malformed ones', () => {
    const usage = {
      id: 'run-notebook-1', count: 2, inputTokens: 1200, outputTokens: 300, cachedTokens: 0, missingTokens: 0,
      reportedUsd: 0, estimatedUsd: 0.41, unpriced: 0, pendingCount: 1, pendingUsd: 1.85,
      actualUsd: 0.41, estimateUsd: 2.27, settledEstimateUsd: 0.42, pendingEstimateUsd: 1.85, unsettled: 1, unestimated: 0,
    }
    const [costed, malformed, uncosted] = asJobs([
      { id: 1, operationId: 'run-notebook-1', type: 'run_notebook', state: 'done', usage },
      { id: 2, operationId: 'run-notebook-2', type: 'run_notebook', state: 'done', usage: { ...usage, count: '2' } },
      { id: 3, operationId: 'run-notebook-3', type: 'run_notebook', state: 'done' },
    ])
    expect(costed?.usage).toEqual(usage)
    expect(malformed?.usage).toBeNull()
    expect(uncosted?.usage).toBeNull()
  })

  it('keeps the not-billed calls list_jobs attaches to a job and drops malformed ones', () => {
    const rejected = {
      id: 'call-1', provider: 'fal', model: 'minimax/h3-max/extend-video', status: 'failed', basis: 'free', costUsd: 0,
      warnings: ['fal answered HTTP 422 and billed 0 units: video_url: File size exceeds 52428800 bytes'],
    }
    const [job, plain] = asJobs([
      { id: 1, operationId: 'generate-1', type: 'generate_media', state: 'failed', notBilledCalls: [rejected, { ...rejected, id: 'call-2', warnings: 'none' }, null] },
      { id: 2, operationId: 'generate-2', type: 'generate_media', state: 'done' },
    ])
    expect(job?.notBilledCalls).toEqual([rejected])
    expect(plain?.notBilledCalls).toEqual([])
  })
})
