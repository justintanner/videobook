import { describe, expect, it } from 'vitest'
import type { NotebookCell, UsageEntry } from 'videobook-engine'
import { createCommandPlan } from './command-plan'
import {
  formatDuration,
  humanizeJobType,
  jobRow,
  planOutputReady,
  planRow,
  queuePositions,
  type JobAssetData,
  type JobData,
  type JobPlanData,
} from './jobs-presentation'
import { parseNotebookGridAddress } from './notebook-grid'

const NOW = Date.parse('2026-08-29T09:12:03Z')
const READY_ASSETS = [{
  artifactId: '01a04918-a21b-72aa-abd1-dcada9eb903e',
  status: 'ready',
  mediaUrl: '/files/book-1/01a04918-a21b-72aa-abd1-dcada9eb903e/proxy.mp4',
}]

function cell(address: string, overrides: Partial<NotebookCell>): NotebookCell {
  const slot = parseNotebookGridAddress(address)
  if (!slot) throw new Error(`bad address ${address}`)
  return { id: `cell-${address}`, type: 'video', slot, ...overrides } as NotebookCell
}

function job(overrides: Partial<JobData>): JobData {
  return {
    id: 1,
    operationId: '01a04b45-50f6-74b1-8ecc-e335eedcf26f',
    type: 'extract_waveform',
    state: 'done',
    artifactId: null,
    attempts: 1,
    maxAttempts: 1,
    error: null,
    payload: null,
    enqueuedAt: NOW - 60_000,
    startedAt: NOW - 59_000,
    finishedAt: NOW - 58_600,
    ...overrides,
  }
}

function plan(overrides: Partial<JobPlanData>): JobPlanData {
  return {
    planId: 'plan-1',
    cellId: 'cell-@c4',
    status: 'awaiting-output',
    outputArtifactId: '01a04918-a21b-72aa-abd1-dcada9eb903e',
    error: null,
    createdAt: '2026-08-29T09:08:41Z',
    updatedAt: '2026-08-29T09:09:00Z',
    plan: createCommandPlan({
      planId: 'plan-1',
      sourceSurface: 'ui',
      actor: 'videobook-user',
      bookId: 'book-1',
      summary: 'Generate with bytedance/seedance-2-5 and insert the result',
      normalizedReferences: [],
      stages: [{
        stageId: 'plan-1:generation:0',
        kind: 'queued',
        summary: 'Generate video',
        jobType: 'generation',
        tool: 'generate_video',
        input: {},
        provider: 'kie',
        model: 'bytedance/seedance-2-5',
        estimatedCostUsd: 8.19,
        insertsOutput: true,
        continuation: { sequenceId: 'sequence-1', baseRevision: 'revision-1', destination: {} },
      }],
    }),
    ...overrides,
  }
}

describe('humanizeJobType', () => {
  it('uses the curated title for known types and title-cases the rest', () => {
    expect(humanizeJobType('run_notebook')).toBe('Run notebook')
    expect(humanizeJobType('generate_video')).toBe('Generate video')
    expect(humanizeJobType('media-probe')).toBe('Media probe')
  })
})

describe('formatDuration', () => {
  it('scales from tenths of a second to hours', () => {
    expect(formatDuration(400)).toBe('0.4s')
    expect(formatDuration(12_400)).toBe('12s')
    expect(formatDuration(108_000)).toBe('1m 48s')
    expect(formatDuration(3_720_000)).toBe('1h 02m')
    expect(formatDuration(-5)).toBe('0.0s')
  })
})

describe('jobRow and planRow', () => {
  const cells = [
    cell('@a3', { label: 'purr-loop.wav', outputArtifactId: 'artifact-a3' }),
    cell('@c4', { id: 'cell-@c4', type: 'generate_video', prompt: 'cat rolls over, slow dolly' }),
  ]
  const jobRowOf = (overrides: Partial<JobData>) => {
    const data = job(overrides)
    const cell = cells.find((candidate) => data.artifactId !== null && candidate.outputArtifactId === data.artifactId)
    return jobRow(data, { cell, cells })
  }
  const planRowOf = (data: JobPlanData, assets: JobAssetData[] = []) =>
    planRow(data, cells.find((candidate) => candidate.id === data.cellId), planOutputReady(data, assets))

  it('maps a running job to its grid address, live summary and cancel action', () => {
    const row = jobRowOf({ state: 'running', artifactId: 'artifact-a3', startedAt: NOW - 4_000, finishedAt: null })
    expect(row).toMatchObject({
      tone: 'running',
      statusLabel: 'RUNNING',
      title: 'Extract waveform',
      detail: null,
      target: { tag: '@a3', label: 'purr-loop.wav' },
      summary: 'Extract waveform in progress',
      note: null,
      clock: { kind: 'elapsed', from: NOW - 4_000 },
      live: true,
      actions: ['cancel'],
    })
  })

  it('shows a job\'s actual beside its estimate, partial while a call is still running', () => {
    const usage = {
      id: 'op-1', count: 3, inputTokens: 1200, outputTokens: 300, cachedTokens: 0, missingTokens: 0,
      reportedUsd: 0.4, estimatedUsd: 0.41, unpriced: 0, pendingCount: 1, pendingUsd: 1.85,
      actualUsd: 0.81, estimateUsd: 2.72, settledEstimateUsd: 0.87, pendingEstimateUsd: 1.85, unsettled: 1, unestimated: 0,
    }
    const running = jobRowOf({ state: 'running', artifactId: 'artifact-a3', startedAt: NOW - 4_000, finishedAt: null, usage })
    expect(running.note).toBe('~$0.81 actual · est. $0.87 · est. $1.85 in progress · partial: 2 of 3 calls settled')
    const settled = { ...usage, reportedUsd: 2.25, pendingCount: 0, pendingUsd: 0, actualUsd: 2.66, settledEstimateUsd: 2.72, pendingEstimateUsd: 0, unsettled: 0 }
    const done = jobRowOf({ state: 'done', artifactId: 'artifact-a3', startedAt: NOW - 4_000, finishedAt: NOW, usage: settled })
    expect(done.note).toBe('~$2.66 actual · est. $2.72')
    const free = jobRowOf({ state: 'done', usage: null })
    expect(free.note).toBeNull()
  })

  it('says which of a job\'s calls failed without a charge, with the provider\'s reason', () => {
    const usage = {
      id: 'op-1', count: 2, inputTokens: 0, outputTokens: 0, cachedTokens: 0, missingTokens: 0,
      reportedUsd: 0.4, estimatedUsd: 0, unpriced: 0, pendingCount: 0, pendingUsd: 0,
      actualUsd: 0.4, estimateUsd: 0.77, settledEstimateUsd: 0.77, pendingEstimateUsd: 0, unsettled: 0, unestimated: 0,
    }
    const rejected: UsageEntry = {
      id: 'call-1', provider: 'fal', model: 'minimax/h3-max/extend-video', activity: 'video', status: 'failed', basis: 'free',
      externalId: 'fal-oversized', inputTokens: null, outputTokens: null, cachedTokens: null, tokenBased: false, costUsd: 0,
      units: 0, unit: 'billable-units', rateSource: null, pricingVersion: null, artifactId: null, operation: null,
      warnings: ['fal answered HTTP 422 and billed 0 units: video_url: File size exceeds 52428800 bytes'],
      estimateUsd: 0.32, estimateSource: null, estimateRateAsOf: null, actualBasis: 'derived', cacheWriteTokens: null,
      listUsd: null, notebookId: null, cellId: null, jobId: 'op-1', runId: null, createdAt: 1, updatedAt: 1,
    }
    const row = jobRowOf({ type: 'generate_media', state: 'done', usage, notBilledCalls: [rejected, { ...rejected, id: 'call-2', externalId: 'fal-again' }] })
    expect(row.note).toBe('$0.40 actual · est. $0.77 · 2 calls failed, not billed: fal answered HTTP 422 and billed 0 units: video_url: File size exceeds 52428800 bytes')
  })

  it('marks book-level jobs and surfaces the error code for failures', () => {
    const row = jobRowOf({
        type: 'run_notebook',
        state: 'failed',
        error: { code: 'INTERNAL_ERROR', message: 'Stale notebook revision' },
        attempts: 1,
        maxAttempts: 1,
      })
    expect(row).toMatchObject({
      tone: 'failed',
      target: { tag: null, label: null },
      summary: 'Stale notebook revision',
      errorCode: 'INTERNAL_ERROR',
      attempt: '1/1',
      actions: ['retry'],
    })
    expect(row.errorDetail).toContain('INTERNAL_ERROR · Stale notebook revision')
    expect(row.errorDetail).toContain('operation 01a04b45-50f6-74b1-8ecc-e335eedcf26f')
  })

  it('hides the generic Error code but keeps it in the expanded detail', () => {
    const row = jobRowOf({ state: 'failed', error: { code: 'Error', message: 'Kie failed: credits insufficient' } })
    expect(row.errorCode).toBeNull()
    expect(row.errorDetail).toContain('Error · Kie failed: credits insufficient')
  })

  it('shows the provider and model beside the job when the payload names them', () => {
    const row = jobRowOf({ type: 'transcribe', payload: { provider: 'kie', model: 'whisper-large-v3' } })
    expect(row.detail).toBe('kie · whisper-large-v3')
    expect(row.duration).toBe('0.4s')
    expect(row.actions).toEqual([])
  })

  it('turns an awaiting-output plan into a review row with all four actions', () => {
    const row = planRowOf(plan({}), READY_ASSETS)
    expect(row).toMatchObject({
      tone: 'review',
      statusLabel: 'REVIEW',
      title: 'Generate video',
      detail: 'kie · bytedance/seedance-2-5',
      target: { tag: '@c4', label: 'cat rolls over, slow dolly' },
      summary: 'Output ready — review before inserting',
      note: 'est. $8.19 · output 01a04918',
      actions: ['continue', 'retry', 'switch', 'omit'],
    })
  })

  it('labels a historical fal plan quote as a per-call average', () => {
    const historical = plan({})
    const stage = historical.plan.stages[0]
    if (stage?.kind === 'queued') stage.estimateHistorical = true
    const row = planRowOf(historical, READY_ASSETS)
    expect(row.note).toContain('per-call average $8.19, not this request\'s price')
  })

  it('labels a lower-bound plan quote as at least the figure', () => {
    const floor = plan({})
    const stage = floor.plan.stages[0]
    if (stage?.kind === 'queued') stage.estimateLowerBound = true
    const row = planRowOf(floor, READY_ASSETS)
    expect(row.note).toBe('at least $8.19 · output 01a04918')
  })

  it.each([
    { assets: [] },
    { assets: [{ ...READY_ASSETS[0], status: 'generating', mediaUrl: null }] },
    { assets: [{ ...READY_ASSETS[0], status: 'processing' }] },
    { assets: [{ ...READY_ASSETS[0], mediaUrl: null }] },
  ])('keeps unfinished media in progress without offering another paid attempt: %j', ({ assets }) => {
    const row = planRowOf(plan({}), assets)
    expect(row).toMatchObject({
      tone: 'running',
      statusLabel: 'RUNNING',
      summary: 'Waiting for generated media',
      live: true,
      actions: [],
    })
  })

  it('keeps retry actions available after a failed generation without offering an unavailable output', () => {
    const row = planRowOf(plan({ status: 'failed', error: 'Provider failed' }))
    expect(row).toMatchObject({
      tone: 'failed',
      summary: 'Provider failed',
      actions: ['retry', 'switch', 'omit'],
    })
  })

  it('ends continued and omitted plans with no retry actions', () => {
    const rows = [plan({ planId: 'p-cont', status: 'continued' }), plan({ planId: 'p-omit', status: 'omitted' })].map((data) => planRowOf(data))
    expect(rows.map((row) => [row.tone, row.summary, row.actions])).toEqual([
      ['done', 'Generation complete', []],
      ['omitted', 'Left out of the sequence', []],
    ])
  })
})

describe('queuePositions', () => {
  it('numbers the queued jobs by the time they were queued', () => {
    const positions = queuePositions([
      job({ id: 1, state: 'running' }),
      job({ id: 3, state: 'queued', enqueuedAt: NOW - 4_000 }),
      job({ id: 2, state: 'queued', enqueuedAt: NOW - 5_000 }),
    ])
    expect([...positions]).toEqual([[2, 0], [3, 1]])
    const summaries = [2, 3].map((id) =>
      jobRow(job({ id, state: 'queued' }), { cells: [], position: positions.get(id) }).summary)
    expect(summaries).toEqual(['Next up', '1 ahead in queue'])
  })
})
