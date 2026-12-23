import { describe, expect, it } from 'vitest'
import type { NotebookCell, NotebookEdge } from 'videobook-engine'
import { createCommandPlan } from './command-plan'
import type { JobBoard } from './job-placement'
import { buildBoardJobs, endedJobKeys, jobTileNodes, nodesWithJobs } from './job-tiles'
import { jobsAheadOfNotebook } from './jobs-snapshot'
import type { JobsScreenJob, JobsScreenPlan } from './jobs-presentation'
import { canvasNodes } from './notebook-canvas'
import { notebookGridTag, parseNotebookGridAddress } from './notebook-grid'
import type { JobRecord } from './workspace-responses'

const NOW = Date.parse('2026-12-23T06:00:00Z')
const BOARD_ID = 'notebook-1'

function cell(address: string, overrides: Partial<NotebookCell> = {}): NotebookCell {
  const slot = parseNotebookGridAddress(address)
  if (!slot) throw new Error(`bad address ${address}`)
  return { id: `cell-${address}`, type: 'video', slot, ...overrides } as NotebookCell
}

function board(cells: NotebookCell[], overrides: Partial<JobBoard> = {}): JobBoard {
  return { id: BOARD_ID, cells, edges: [], ...overrides }
}

function job(id: number, overrides: Partial<JobsScreenJob> = {}): JobsScreenJob {
  return {
    id,
    operationId: `operation-${id}`,
    type: 'process_video',
    state: 'running',
    artifactId: null,
    attempts: 1,
    maxAttempts: 1,
    error: null,
    payload: null,
    enqueuedAt: NOW - 60_000 + id,
    startedAt: NOW - 30_000 + id,
    finishedAt: null,
    ...overrides,
  }
}

function failed(id: number, overrides: Partial<JobsScreenJob> = {}): JobsScreenJob {
  return job(id, {
    state: 'failed',
    finishedAt: NOW - 1_000 + id,
    error: { code: 'TIMEOUT', message: 'The provider took too long' },
    ...overrides,
  })
}

function plan(overrides: Partial<JobsScreenPlan> = {}): JobsScreenPlan {
  return {
    planId: 'plan-1',
    cellId: 'cell-@a1',
    status: 'awaiting-output',
    outputArtifactId: 'take-1',
    error: null,
    createdAt: '2026-12-23T05:59:00Z',
    updatedAt: '2026-12-23T05:59:30Z',
    plan: createCommandPlan({
      planId: 'plan-1',
      sourceSurface: 'ui',
      actor: 'videobook-user',
      bookId: 'book-1',
      summary: 'Generate',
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
        estimatedCostUsd: 1.25,
        insertsOutput: true,
        continuation: { sequenceId: 'sequence-1', baseRevision: 'revision-1', destination: {} },
      }],
    }),
    ...overrides,
  }
}

function build(input: Partial<Parameters<typeof buildBoardJobs>[0]> & { board: JobBoard }) {
  return buildBoardJobs({ jobs: [], plans: [], assets: [], dismissed: new Set(), ...input })
}

const generator = cell('@a1', { type: 'generate_video', provider: 'kie', model: 'bytedance/seedance-2-5' })
const take = cell('@b1', { outputArtifactId: 'take-1', inputs: { producerCellId: 'cell-@a1' } })

describe('a job whose result is a cell on the board', () => {
  it('shows a generation on its output cell with provider, model, cost and queue position', () => {
    const jobs = [
      job(1, { type: 'transcribe', state: 'queued', startedAt: null }),
      job(2, {
        type: 'await_notebook_output',
        state: 'queued',
        startedAt: null,
        payload: { notebookId: BOARD_ID, cellId: 'cell-@a1', outputCellId: 'cell-@b1', providerArtifactId: 'take-1' },
      }),
    ]
    const { cellRows, tiles } = build({ board: board([generator, take]), jobs, plans: [plan()] })
    expect([...cellRows.keys()]).toEqual(['cell-@b1'])
    expect(cellRows.get('cell-@b1')).toMatchObject([{
      tone: 'queued',
      title: 'Generate video',
      detail: 'kie · bytedance/seedance-2-5',
      summary: '1 ahead in queue',
      note: 'est. $1.25 · output take-1',
      clock: { kind: 'waiting', from: NOW - 60_000 + 2 },
      actions: ['cancel'],
    }])
    expect(tiles).toEqual([])
  })

  it('finds the cell by artifact, by older version, by post cell and by run', () => {
    const cells = [
      cell('@a1', { outputArtifactId: 'video-1' }),
      cell('@b1', { outputArtifactId: 'video-3', inputs: { outputVersionArtifactIds: ['video-2', 'video-3'] } }),
      cell('@c1', { type: 'post' }),
      cell('@d1', { type: 'analyze' }),
      cell('@e1', { type: 'analyze' }),
    ]
    const execution = {
      'cell-@d1': { runId: 'run-1', status: 'queued' },
      'cell-@e1': { runId: 'run-1', status: 'completed' },
    } as unknown as JobBoard['execution']
    const { cellRows } = build({
      board: board(cells, { execution }),
      jobs: [
        job(1, { artifactId: 'video-1' }),
        job(2, { type: 'transcribe', artifactId: 'video-2' }),
        job(3, { type: 'post_to_x', artifactId: 'video-1', payload: { postCellId: 'cell-@c1' } }),
        job(4, { type: 'run_notebook', payload: { notebookId: BOARD_ID, runId: 'run-1' } }),
        job(5, { type: 'watch_video', payload: { sourceAssetId: 'video-3' } }),
      ],
    })
    expect(Object.fromEntries([...cellRows].map(([id, rows]) => [id, rows.map((row) => row.key)]))).toEqual({
      'cell-@a1': ['job:1'],
      'cell-@b1': ['job:5', 'job:2'],
      'cell-@c1': ['job:3'],
      'cell-@d1': ['job:4'],
    })
  })

  it('puts the running job first, then the queue, then failures', () => {
    const { cellRows } = build({
      board: board([cell('@a1', { outputArtifactId: 'video-1' })]),
      jobs: [
        failed(1, { type: 'tag_asset', artifactId: 'video-1' }),
        job(2, { type: 'semantic_index', state: 'queued', artifactId: 'video-1' }),
        job(3, { type: 'transcribe', artifactId: 'video-1' }),
        job(4, { type: 'extract_waveform', state: 'done', artifactId: 'video-1' }),
      ],
    })
    expect(cellRows.get('cell-@a1')?.map((row) => row.key)).toEqual(['job:3', 'job:2', 'job:1'])
  })
})

describe('a job whose result will be a new cell', () => {
  const source = cell('@a1', { outputArtifactId: 'video-1' })
  const render = (overrides: Partial<JobsScreenJob> = {}) => job(7, {
    type: 'render_captions',
    artifactId: 'copy-1',
    payload: { assetId: 'copy-1', requestId: 'r', resultPlace: { sourceArtifactId: 'video-1', notebookId: BOARD_ID } },
    ...overrides,
  })

  it('gets a temporary tile where the result will land, which goes when the job is done', () => {
    const running = build({ board: board([source]), jobs: [render()] })
    expect(running.cellRows.size).toBe(0)
    expect(running.tiles).toMatchObject([{ id: 'job-tile:copy-1', cellType: 'video', sourceAddress: '@a1' }])
    expect(running.tiles[0]?.slot).not.toEqual(source.slot)
    const landed = cell(notebookGridTag(running.tiles[0]!.slot), { outputArtifactId: 'copy-1' })
    expect(build({ board: board([source, landed]), jobs: [render({ state: 'done' })] }).tiles).toEqual([])
    expect(build({ board: board([source, landed]), jobs: [render()] }).tiles).toEqual([])
  })

  it('uses the existing copy when the render replaces it', () => {
    const copy = cell('@b1', { outputArtifactId: 'copy-0' })
    const payload = { resultPlace: { sourceArtifactId: 'video-1', notebookId: BOARD_ID, cellId: copy.id } }
    const { cellRows, tiles } = build({ board: board([source, copy]), jobs: [render({ payload })] })
    expect([...cellRows.keys()]).toEqual([copy.id])
    expect(tiles).toEqual([])
  })

  it('keeps the follow-up work on a result in the same tile', () => {
    const { tiles } = build({
      board: board([source]),
      jobs: [render({ state: 'done' }), job(8, { type: 'process_video', artifactId: 'copy-1' })],
    })
    expect(tiles).toMatchObject([{ id: 'job-tile:copy-1', rows: [{ key: 'job:8' }] }])
  })

  it('gives every clip of one cut its own square and never covers a cell or a placeholder', () => {
    const reserved = parseNotebookGridAddress('@a2')!
    const edges: NotebookEdge[] = []
    const { tiles } = build({
      board: board([source, cell('@b1'), cell('@b2')], { edges }),
      jobs: [job(3, { type: 'cut_video_ranges', payload: { sourceAssetId: 'video-1', outputs: [{}, {}] } })],
      reservedSlots: [reserved],
    })
    const tags = tiles.map((tile) => notebookGridTag(tile.slot))
    expect(tags).toHaveLength(2)
    expect(new Set([...tags, '@a1', '@a2', '@b1', '@b2']).size).toBe(6)
  })

  it('takes a free square and the kind of its asset when there is no source cell', () => {
    const { tiles } = build({
      board: board([]),
      jobs: [job(4, { type: 'generate_media', artifactId: 'image-1' })],
      assets: [{ artifactId: 'image-1', status: 'generating', mediaUrl: null, type: 'image' }],
    })
    expect(tiles).toMatchObject([{ cellType: 'image', sourceAddress: null, slot: { row: 0, column: 0 } }])
  })

  it('leaves out jobs of another notebook and jobs with no place on the board', () => {
    const { cellRows, tiles } = build({
      board: board([source]),
      jobs: [
        render({ payload: { resultPlace: { sourceArtifactId: 'video-1', notebookId: 'notebook-2' } } }),
        job(9, { type: 'repair_search_indexes' }),
        job(10, { type: 'await_notebook_output', payload: { notebookId: BOARD_ID, outputCellId: 'deleted' } }),
      ],
    })
    expect(cellRows.size + tiles.length).toBe(0)
  })
})

describe('failures and reviews', () => {
  const cells = [cell('@a1', { outputArtifactId: 'video-1' })]

  it('keeps a failed or cancelled job until it is retried or dismissed', () => {
    const failure = failed(1, { type: 'transcribe', artifactId: 'video-1' })
    const cancelled = job(2, { type: 'tag_asset', state: 'aborted', artifactId: 'video-1', finishedAt: NOW })
    const kept = build({ board: board(cells), jobs: [cancelled, failure] })
    expect(kept.cellRows.get('cell-@a1')).toMatchObject([
      { key: 'job:1', summary: 'The provider took too long', errorCode: 'TIMEOUT', actions: ['retry', 'dismiss'] },
      { key: 'job:2', summary: 'Cancelled', actions: ['retry', 'dismiss'] },
    ])
    expect(endedJobKeys(kept, 'cell-@a1')).toEqual(['job:1', 'job:2'])
    const retried = build({
      board: board(cells),
      jobs: [job(3, { type: 'transcribe', artifactId: 'video-1' }), cancelled, failure],
      dismissed: new Set(['job:2']),
    })
    expect(retried.cellRows.get('cell-@a1')?.map((row) => row.key)).toEqual(['job:3'])
  })

  it('offers the plan actions on a failed generation once, and none after it is dismissed', () => {
    const failure = failed(5, {
      type: 'await_notebook_output',
      payload: { notebookId: BOARD_ID, outputCellId: 'cell-@b1', providerArtifactId: 'take-1' },
    })
    const input = { board: board([generator, take]), jobs: [failure], plans: [plan({ status: 'failed', error: 'x' })] }
    const open = build(input)
    expect(open.cellRows.get('cell-@b1')).toMatchObject([{
      key: 'job:5',
      source: { kind: 'plan', planId: 'plan-1' },
      errorCode: 'TIMEOUT',
      actions: ['retry', 'switch', 'omit', 'dismiss'],
    }])
    expect(build({ ...input, dismissed: new Set(['job:5']) }).cellRows.size).toBe(0)
    expect(build({ ...input, plans: [plan({ status: 'omitted' })] }).cellRows.size).toBe(0)
  })

  it('asks for a review on the finished take', () => {
    const { cellRows } = build({
      board: board([generator, take]),
      plans: [plan()],
      assets: [{ artifactId: 'take-1', status: 'ready', mediaUrl: '/take-1.mp4' }],
    })
    expect(cellRows.get('cell-@b1')).toMatchObject([
      { tone: 'review', actions: ['continue', 'retry', 'switch', 'omit'] },
    ])
  })
})

describe('board nodes', () => {
  it('adds rows to working cells, leaves the other nodes alone and appends the tiles', () => {
    const cells = [cell('@a1', { outputArtifactId: 'video-1' }), cell('@c1', { outputArtifactId: 'video-2' })]
    const nodes = canvasNodes({ id: BOARD_ID, cells, edges: [] } as unknown as Parameters<typeof canvasNodes>[0], [], [])
    const jobs = build({
      board: board(cells),
      jobs: [job(1, { artifactId: 'video-1' }), job(2, { type: 'extract_audio', artifactId: 'audio-1', payload: { sourceVideoId: 'video-2' } })],
    })
    const next = nodesWithJobs(nodes, jobs)
    expect(next[0]?.data.jobs).toHaveLength(1)
    expect(next[1]).toBe(nodes[1])
    expect(next.slice(2)).toEqual(jobTileNodes(jobs.tiles))
    expect(next[2]).toMatchObject({ id: 'job-tile:audio-1', type: 'job', selectable: false, data: { kind: 'audio' } })
  })
})

describe('jobsAheadOfNotebook', () => {
  it('holds a job that just finished as finishing until the notebook is read again', () => {
    const before = [job(1), job(2, { state: 'done' }), job(3)] as JobRecord[]
    const after = [job(1, { state: 'done', finishedAt: NOW }), before[1], failed(3)] as JobRecord[]
    expect(jobsAheadOfNotebook(before, after).map((entry) => entry.state)).toEqual(['completing', 'done', 'failed'])
  })
})
