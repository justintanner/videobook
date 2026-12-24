import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { describe, expect, it } from 'vitest'
import { CellJobsPanel, JobTileNode } from '../../src/components/videobook/JobTile'
import { CellNode } from '../../src/components/videobook/NotebookCanvasNodes'
import {
  JobActionsContext,
  type JobActionsContextValue,
} from '../../src/components/videobook/notebook-canvas-context'
import { jobTileNodes } from '../../src/videobook/job-tiles'
import { jobRow, type JobsRow, type JobData } from '../../src/videobook/jobs-presentation'
import type { CanvasCellData, CanvasNode } from '../../src/videobook/notebook-canvas'

const ACTIONS: JobActionsContextValue = { ready: true, busy: false, pendingKeys: new Set(), run: () => undefined, dismiss: () => undefined }

function row(overrides: Partial<JobData> = {}, changes: Partial<JobsRow> = {}): JobsRow {
  const job: JobData = {
    id: 12,
    operationId: 'operation-12',
    type: 'render_captions',
    state: 'running',
    artifactId: 'copy-1',
    attempts: 1,
    maxAttempts: 3,
    error: null,
    payload: { provider: 'kie', model: 'bytedance/seedance-2-5' },
    enqueuedAt: Date.now() - 90_000,
    startedAt: Date.now() - 65_000,
    finishedAt: null,
    ...overrides,
  }
  return { ...jobRow(job, { cells: [] }), ...changes }
}

function failedRow(changes: Partial<JobsRow> = {}): JobsRow {
  return row({
    state: 'failed',
    finishedAt: Date.now(),
    error: { code: 'TIMEOUT', message: 'The provider took too long' },
  }, { actions: ['retry', 'dismiss'], ...changes })
}

function nodeProps(data: CanvasCellData): NodeProps<CanvasNode> {
  return {
    id: 'cell-a1',
    data,
    type: 'cell',
    dragging: false,
    zIndex: 0,
    selectable: true,
    deletable: true,
    selected: false,
    draggable: true,
    isConnectable: true,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
  }
}

function render(
  component: typeof CellNode | typeof JobTileNode,
  data: CanvasCellData,
  actions: Partial<JobActionsContextValue> = {},
): string {
  return renderToStaticMarkup(createElement(
    ReactFlowProvider,
    null,
    createElement(
      JobActionsContext.Provider,
      { value: { ...ACTIONS, ...actions } },
      createElement(component, nodeProps(data)),
    ),
  ))
}

function cellData(overrides: Partial<CanvasCellData>): CanvasCellData {
  return { kind: 'video', subtitle: 'VIDEO · CELL', slot: { row: 0, column: 0 }, status: 'ready', ...overrides }
}

function button(html: string, name: string): string {
  const match = html.match(new RegExp(`<button[^>]*aria-label="${name}"[^>]*>`, 'u'))
  if (!match) throw new Error(`no button named ${name}`)
  return match[0]
}

describe('a temporary job tile', () => {
  const tile = (rows: readonly JobsRow[]): CanvasCellData => jobTileNodes([{
    id: 'job-tile:copy-1',
    cellType: 'video',
    slot: { row: 1, column: 2 },
    place: { kind: 'result', sourceAddress: '@a1' },
    rows,
  }])[0]!.data

  it('says what the job is, its state, model, time, cost, try and when it was queued', () => {
    const html = render(JobTileNode, tile([row({}, { note: 'est. $0.42 in progress' })]))
    expect(html).toContain('New video from @a1')
    expect(html).toContain('@b3')
    expect(html).toContain('RUNNING')
    expect(html).toContain('Render subtitles')
    expect(html).toContain('kie · bytedance/seedance-2-5')
    expect(html).toContain('est. $0.42 in progress')
    expect(html).toMatch(/1:0\d/u)
    expect(html).toMatch(/Queued at .* · try 1\/3/u)
    expect(button(html, 'Cancel render subtitles')).not.toContain('disabled')
  })

  it('shows the error code, the reason and the way out of a failure', () => {
    const html = render(JobTileNode, tile([failedRow()]))
    expect(html).toContain('role="alert"')
    expect(html).toContain('<code>TIMEOUT</code>The provider took too long')
    expect(html).toContain('operation operation-12')
    expect(button(html, 'Retry render subtitles')).not.toContain('disabled')
    expect(button(html, 'Dismiss render subtitles')).not.toContain('disabled')
  })

  it('links to the provider and lists the other jobs of the same result', () => {
    const html = render(JobTileNode, tile([
      row({}, { providerTask: { provider: 'kie', model: 'x', taskId: 'task-9' } as JobsRow['providerTask'] }),
      row({ id: 13, type: 'process_video', state: 'queued', startedAt: null }),
    ]))
    expect(html).toContain('task-9')
    expect(html).toContain('aria-label="Other jobs here"')
    expect(html).toContain('Prepare video')
    expect(html.match(/Queued at .*? · try 1\/3/gu)).toHaveLength(2)
  })

  it('keeps Cancel usable while the app is busy, and nothing but Dismiss when offline', () => {
    const busy = render(JobTileNode, tile([row(), failedRow({ key: 'job:13' })]), { busy: true })
    expect(button(busy, 'Cancel render subtitles')).not.toContain('disabled')
    expect(button(busy, 'Retry render subtitles')).toContain('disabled')
    const offline = render(JobTileNode, tile([row(), failedRow({ key: 'job:13' })]), { ready: false })
    expect(button(offline, 'Cancel render subtitles')).toContain('disabled')
    expect(button(offline, 'Dismiss render subtitles')).not.toContain('disabled')
    const pending = render(JobTileNode, tile([row()]), { pendingKeys: new Set(['job:12:cancel']) })
    expect(button(pending, 'Cancel render subtitles')).toContain('aria-busy="true"')
  })
})

describe('the shared Book jobs tile', () => {
  const tile = (rows: readonly JobsRow[]): CanvasCellData => jobTileNodes([{
    id: 'job-tile:book',
    cellType: 'video',
    slot: { row: 4, column: 0 },
    place: { kind: 'book' },
    rows,
  }])[0]!.data
  const target = { tag: null, label: 'Its cell was deleted' }

  it('lists every job with its whole status', () => {
    const html = render(JobTileNode, tile([
      row({ type: 'repair_search_indexes' }, { target, note: 'est. $0.42 in progress' }),
      failedRow({ key: 'job:13' }),
    ]))
    expect(html).toContain('data-job-tile="book"')
    expect(html).toContain('Book jobs · 2')
    expect(html).toContain('@e1')
    for (const text of ['Repair search indexes', 'Its cell was deleted', 'est. $0.42 in progress', 'kie · bytedance/seedance-2-5']) {
      expect(html).toContain(text)
    }
    expect(html).toMatch(/<details[^>]*><summary>Details<\/summary><pre>TIMEOUT · The provider took too long\noperation operation-12/u)
    button(html, 'Cancel repair search indexes')
    button(html, 'Dismiss render subtitles')
    expect(html).not.toContain('Dismiss all')
  })

  it('offers to dismiss several ended jobs at once and lights up when /jobs shows it', () => {
    const rows = [failedRow(), failedRow({ key: 'job:13' }), row({ id: 14 })]
    const html = render(JobTileNode, { ...tile(rows), highlighted: true })
    expect(html).toContain('Dismiss all 2 failed or cancelled')
    expect(html).toContain('cell-node-highlight')
  })
})

describe('the job list in the cell inspector', () => {
  const panel = (jobs: Parameters<typeof CellJobsPanel>[0]['jobs']) =>
    renderToStaticMarkup(createElement(CellJobsPanel, { address: '@a1', jobs }))

  it('separates open and earlier jobs and shows how long a finished one took', () => {
    const now = Date.now()
    const html = panel({
      open: [row()],
      earlier: [row({ id: 9, type: 'process_video', state: 'done', startedAt: now - 72_000, finishedAt: now })],
    })
    expect(html).toContain('Open · 1')
    expect(html).toContain('Earlier · 1')
    expect(html).toContain('DONE')
    expect(html).toContain('Prepare video')
    expect(html).toContain('1m 12s')
  })

  it('says so when the cell has none', () => {
    expect(panel({ open: [], earlier: [] })).toContain('None of the latest 200 jobs in this book is for @a1.')
  })
})

describe('a job on a cell', () => {
  it('fills the tile while the result is being made, with the generation phase', () => {
    const html = render(CellNode, cellData({
      status: 'generating',
      inputs: { mediaRole: 'generate-video-output', producerCellId: 'producer' },
      jobs: [row()],
    }))
    expect(html).toContain('job-tile-card')
    expect(html).toContain('PROVIDER GENERATING')
    expect(html).not.toContain('cell-state-overlay-clock')
  })

  it('keeps the plain clock until the job itself is known', () => {
    const html = render(CellNode, cellData({ status: 'queued' }))
    expect(html).toContain('cell-state-overlay-clock')
    expect(html).not.toContain('job-tile-card')
  })

  it('leaves finished media in view and docks background work under it', () => {
    const html = render(CellNode, cellData({ jobs: [row({ type: 'semantic_index' })] }))
    expect(html).toContain('job-tile-strip')
    expect(html).toContain('Semantic index')
    expect(html).not.toContain('job-tile-card')
  })

  it('keeps Repair and Delete beside the job actions of a failed generation', () => {
    const html = render(CellNode, cellData({
      status: 'error',
      statusError: 'The provider took too long',
      inputs: { mediaRole: 'generate-video-output', producerCellId: 'producer' },
      jobs: [failedRow({ actions: ['retry', 'switch', 'omit', 'dismiss'] })],
    }))
    for (const name of ['Retry', 'Switch model', 'Omit', 'Dismiss']) button(html, `${name} render subtitles`)
    button(html, 'Repair @a1 in chat')
    button(html, 'Delete @a1')
  })

  it('shows the new attempt on a failed cell as soon as it is queued', () => {
    const html = render(CellNode, cellData({
      status: 'error',
      statusError: 'The provider took too long',
      jobs: [row({ state: 'queued', startedAt: null }, { summary: 'Next up' })],
    }))
    expect(html).toContain('QUEUED')
    expect(html).toContain('Next up')
    expect(html).not.toContain('The provider took too long')
  })

  it('docks on a generator so its recipe stays readable', () => {
    const html = render(CellNode, cellData({
      kind: 'generate_video',
      status: 'running',
      model: 'bytedance/seedance-2-5',
      provider: 'kie',
      prompt: 'cat rolls over',
      jobs: [row({ type: 'run_notebook' })],
    }))
    expect(html).toContain('cat rolls over')
    expect(html).toContain('job-tile-strip')
    expect(html).not.toContain('cell-state-dock-clock')
  })
})
