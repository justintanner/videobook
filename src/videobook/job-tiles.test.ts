import { describe, expect, it } from 'vitest'
import type { NotebookCell, NotebookEdge } from 'videobook-engine'
import { createCommandPlan } from './command-plan'
import type { JobBoard } from './job-placement'
import {
  buildBoardJobs,
  buildCellJobs,
  cellJobKeys,
  jobTileNodes,
  nodesWithJobs,
  openJobNodeIds,
  openJobsMessage,
} from './job-tiles'
import { jobsAheadOfNotebook } from './jobs-snapshot'
import type { JobData, JobPlanData } from './jobs-presentation'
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

function job(id: number, overrides: Partial<JobData> = {}): JobData {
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

function failed(id: number, overrides: Partial<JobData> = {}): JobData {
  return job(id, {
    state: 'failed',
    finishedAt: NOW - 1_000 + id,
    error: { code: 'TIMEOUT', message: 'The provider took too long' },
    ...overrides,
  })
}

function plan(overrides: Partial<JobPlanData> = {}): JobPlanData {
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

type BuildInput = Partial<Parameters<typeof buildBoardJobs>[0]> & { board: JobBoard }

function build(input: BuildInput) {
  return buildBoardJobs({ jobs: [], plans: [], assets: [], dismissed: new Set(), ...input })
}

function listCell(cellId: string, input: BuildInput) {
  return buildCellJobs({ jobs: [], plans: [], assets: [], dismissed: new Set(), ...input }, cellId)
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
    expect(tiles).toMatchObject([{ place: { kind: 'book' }, rows: [{ key: 'job:1' }] }])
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
  const render = (overrides: Partial<JobData> = {}) => job(7, {
    type: 'render_captions',
    artifactId: 'copy-1',
    payload: { assetId: 'copy-1', requestId: 'r', resultPlace: { sourceArtifactId: 'video-1', notebookId: BOARD_ID } },
    ...overrides,
  })

  it('gets a temporary tile where the result will land, which goes when the job is done', () => {
    const running = build({ board: board([source]), jobs: [render()] })
    expect(running.cellRows.size).toBe(0)
    expect(running.tiles).toMatchObject([{ id: 'job-tile:copy-1', cellType: 'video', place: { kind: 'result', sourceAddress: '@a1' } }])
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
    expect(tiles).toMatchObject([{ cellType: 'image', place: { kind: 'result', sourceAddress: null }, slot: { row: 0, column: 0 } }])
  })

})

describe('jobs with no cell on this board', () => {
  const source = cell('@a1', { outputArtifactId: 'video-1' })
  const bookJobs = [
    failed(7, {
      type: 'render_captions',
      artifactId: 'copy-1',
      payload: { resultPlace: { sourceArtifactId: 'video-1', notebookId: 'notebook-2' } },
    }),
    job(9, { type: 'repair_search_indexes' }),
    job(10, {
      type: 'await_notebook_output',
      state: 'queued',
      startedAt: null,
      payload: { notebookId: BOARD_ID, outputCellId: 'deleted' },
    }),
  ]

  it('share one tile on a free square, most urgent first, each saying what it is for', () => {
    const { cellRows, tiles } = build({
      board: board([source]),
      jobs: bookJobs,
      assets: [{ artifactId: 'copy-1', status: 'ready', mediaUrl: null, label: 'cats with subtitles' }],
    })
    expect(cellRows.size).toBe(0)
    expect(tiles).toHaveLength(1)
    expect(tiles[0]).toMatchObject({ id: 'job-tile:book', place: { kind: 'book' } })
    expect(tiles[0]?.slot).not.toEqual(source.slot)
    expect(tiles[0]?.rows.map((row) => [row.key, row.target.label, row.actions])).toEqual([
      ['job:9', null, ['cancel']],
      ['job:10', 'Its cell was deleted', ['cancel']],
      ['job:7', 'cats with subtitles · In another notebook', ['retry', 'dismiss']],
    ])
  })

  it('go with the last open job', () => {
    const jobs = bookJobs.map((entry) => entry.state === 'failed'
      ? entry
      : { ...entry, state: 'done', finishedAt: NOW })
    expect(build({ board: board([source]), jobs }).tiles).toHaveLength(1)
    expect(build({ board: board([source]), jobs, dismissed: new Set(['job:7']) }).tiles).toEqual([])
  })

  it('take in the jobs of the timeline cell, which draws none itself', () => {
    const timeline = cell('@a1', { type: 'timeline' })
    const { cellRows, tiles } = build({
      board: board([timeline]),
      jobs: [job(1, { type: 'export_sequence', payload: { notebookId: BOARD_ID, cellId: timeline.id } })],
    })
    expect(cellRows.size).toBe(0)
    expect(tiles).toMatchObject([{ place: { kind: 'book' }, rows: [{ key: 'job:1' }] }])
  })

  it('stay below the start tiles of an empty board and beside result tiles', () => {
    const empty = build({ board: board([]), jobs: [job(9, { type: 'repair_search_indexes' })] })
    expect(empty.tiles.map((tile) => tile.slot)).toEqual([{ row: 1, column: 0 }])
    const both = build({
      board: board([]),
      jobs: [job(4, { type: 'generate_media', artifactId: 'image-1' }), job(9, { type: 'repair_search_indexes' })],
    })
    expect(both.tiles.map((tile) => tile.place.kind)).toEqual(['result', 'book'])
    expect(both.tiles[0]?.slot).not.toEqual(both.tiles[1]?.slot)
  })
})

describe('the job list of one cell', () => {
  const cells = [cell('@a1', { outputArtifactId: 'video-1' }), cell('@b1', { outputArtifactId: 'video-2' })]
  const jobs = [
    job(1, { type: 'process_video', state: 'done', artifactId: 'video-1', finishedAt: NOW - 9_000 }),
    failed(2, { type: 'transcribe', artifactId: 'video-1' }),
    job(3, { type: 'transcribe', state: 'done', artifactId: 'video-1', finishedAt: NOW - 500 }),
    failed(4, { type: 'tag_asset', artifactId: 'video-1' }),
    job(5, { type: 'semantic_index', artifactId: 'video-1' }),
    job(6, { type: 'process_video', state: 'done', artifactId: 'video-2', finishedAt: NOW }),
  ]

  it('keeps finished and superseded jobs apart from the open ones, newest first', () => {
    const list = listCell('cell-@a1', { board: board(cells), jobs })
    expect(list.open.map((row) => [row.key, row.actions])).toEqual([
      ['job:5', ['cancel']],
      ['job:4', ['retry', 'dismiss']],
    ])
    expect(list.earlier.map((row) => [row.key, row.actions])).toEqual([
      ['job:3', []],
      ['job:2', ['retry']],
      ['job:1', []],
    ])
    expect(list.earlier[2]?.duration).toBe('21s')
  })

  it('moves a dismissed failure to the earlier jobs, where it can still be retried', () => {
    const list = listCell('cell-@a1', { board: board(cells), jobs, dismissed: new Set(['job:4']) })
    expect(list.open.map((row) => row.key)).toEqual(['job:5'])
    expect(list.earlier.find((row) => row.key === 'job:4')?.actions).toEqual(['retry'])
  })

  it('adds a plan only when it says more than its job', () => {
    const generation = job(8, {
      type: 'await_notebook_output',
      state: 'done',
      finishedAt: NOW,
      payload: { notebookId: BOARD_ID, outputCellId: 'cell-@b1', providerArtifactId: 'take-1' },
    })
    const list = (status: string) => listCell('cell-@b1', {
      board: board([generator, take]),
      jobs: [generation],
      plans: [plan({ status })],
      assets: [{ artifactId: 'take-1', status: 'ready', mediaUrl: '/take-1.mp4' }],
    })
    expect(list('continued')).toMatchObject({ open: [], earlier: [{ key: 'job:8', note: 'est. $1.25 · output take-1' }] })
    expect(list('awaiting-output').open).toMatchObject([{ key: 'plan:plan-1', tone: 'review' }])
    expect(list('omitted').earlier.map((row) => row.tone).sort()).toEqual(['done', 'omitted'])
  })
})

describe('the /jobs answer', () => {
  it('counts the open jobs by state and names the nodes to show', () => {
    const jobs = build({
      board: board([cell('@a1', { outputArtifactId: 'video-1' })]),
      jobs: [
        job(1, { type: 'transcribe', artifactId: 'video-1' }),
        failed(2, { type: 'tag_asset', artifactId: 'video-1' }),
        job(3, { type: 'repair_search_indexes', state: 'queued', startedAt: null }),
      ],
    })
    expect(openJobNodeIds(jobs)).toEqual(['cell-@a1', 'job-tile:book'])
    expect(openJobsMessage(jobs)).toBe('3 open jobs on the board: 1 running, 1 queued, 1 failed')
    expect(openJobsMessage(build({ board: board([]) }))).toBe('No open jobs on the board')
  })

  it('says when a full board has no square for a tile', () => {
    const cells = Array.from({ length: 64 * 8 }, (_, index) => ({
      id: `cell-${index}`,
      type: 'video',
      slot: { row: Math.floor(index / 8), column: index % 8 },
    }) as NotebookCell)
    const jobs = build({ board: board(cells), jobs: [job(3, { type: 'repair_search_indexes' })] })
    expect(jobs.tiles).toEqual([])
    expect(openJobsMessage(jobs)).toBe('No open jobs on the board. The board has no free square for 1 more')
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
    expect(cellJobKeys(kept, 'cell-@a1')).toEqual(['job:1', 'job:2'])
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
