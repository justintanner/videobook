import { describe, expect, it } from 'vitest'
import type { NotebookCell, NotebookEdge } from 'videobook-engine'
import {
  analysisClipCell,
  analysisDockSummary,
  analysisLongestShot,
  formatShotSeconds,
} from '../../src/videobook/analysis-dock'
import { dockCellTitle } from '../../src/videobook/dock-chrome'

const video: NotebookCell = { id: 'video', type: 'video', slot: { row: 2, column: 0 } }
const analyze: NotebookCell = { id: 'analyze', type: 'analyze', slot: { row: 2, column: 1 } }
const analysis: NotebookCell = {
  id: 'analysis',
  type: 'analysis',
  slot: { row: 2, column: 2 },
  label: 'analysis',
  inputs: { analysisRole: 'result', producerCellId: 'analyze', shotCount: 4 },
}
const cells = [video, analyze, analysis]
const edges: NotebookEdge[] = [
  { id: 'e1', source: 'video', target: 'analyze', targetInput: 'source' },
  { id: 'e2', source: 'analyze', target: 'analysis', targetInput: 'result' },
]

describe('analysis dock', () => {
  it('finds the clip its Analyze cell read', () => {
    expect(analysisClipCell(analysis, cells, edges)?.id).toBe('video')
    expect(analysisClipCell(analysis, cells, edges.slice(1).concat({ id: 'e3', source: 'video', target: 'analyze', targetInput: 'video' }))?.id).toBe('video')
  })

  it('falls back to the recorded producer when the result wire is gone', () => {
    expect(analysisClipCell(analysis, cells, edges.slice(0, 1))?.id).toBe('video')
    expect(analysisClipCell({ ...analysis, inputs: {} }, cells, edges.slice(0, 1))).toBeNull()
    expect(analysisClipCell(analysis, cells, edges.slice(1))).toBeNull()
  })

  it('picks the first of the longest shots', () => {
    expect(analysisLongestShot([])).toBeNull()
    expect(analysisLongestShot([
      { ordinal: 1, durationSeconds: 4.7 },
      { ordinal: 2, durationSeconds: 7.3 },
      { ordinal: 3, durationSeconds: 7.3 },
    ])).toEqual({ ordinal: 2, durationSeconds: 7.3 })
  })

  it('formats shot lengths in seconds with one decimal at most', () => {
    expect(formatShotSeconds(4.7)).toBe('4.7 s')
    expect(formatShotSeconds(8)).toBe('8 s')
    expect(formatShotSeconds(12.345)).toBe('12.3 s')
    expect(formatShotSeconds(-1)).toBe('0 s')
  })

  it('titles the header with the shot count and the analyzed clip', () => {
    const shots = [{}, {}, {}, {}, {}, {}]
    const summary = analysisDockSummary(analysis, cells, edges, { shots })
    expect(summary).toEqual({ clipAddress: '@c1', shotCount: 6 })
    expect(dockCellTitle({ type: 'analysis', label: 'analysis', analysis: summary })).toBe('6 shots in @c1')
    expect(dockCellTitle({ type: 'analysis', analysis: { clipAddress: null, shotCount: 1 } })).toBe('1 shot')
    expect(dockCellTitle({ type: 'analysis', label: 'analysis', analysis: analysisDockSummary(analysis, cells, [], null) })).toBe('4 shots')
    expect(dockCellTitle({ type: 'analysis', label: 'Pending', analysis: { clipAddress: '@c1', shotCount: 0 } })).toBe('Pending')
    expect(analysisDockSummary(video, cells, edges, null)).toBeNull()
  })
})
