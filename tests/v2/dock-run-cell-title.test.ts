import { describe, expect, it } from 'vitest'
import type { NotebookCell, NotebookEdge } from 'videobook-engine'
import { dockCellSources, dockCellTitle, type DockCellSource } from '../../src/videobook/dock-chrome'

const video: DockCellSource = { address: '@b3', targetInput: 'video' }

function cell(id: string, row: number, column: number): NotebookCell {
  return { id, type: 'video', slot: { row, column } }
}

function edge(source: string, target: string, targetInput: string): NotebookEdge {
  return { id: `${source}:${targetInput}`, source, target, targetInput }
}

describe('dock titles for run cells', () => {
  it('names the kept range and its source for a split', () => {
    expect(dockCellTitle({
      type: 'split_video',
      label: 'split-video-02',
      inputs: { startSeconds: 2, endSeconds: 6 },
      sources: [video],
    })).toBe('Keep 0:02–0:06 of @b3')
  })

  it('keeps the range when the split has no source yet', () => {
    expect(dockCellTitle({ type: 'split_video', inputs: { startSeconds: 1.5, endSeconds: 64 } }))
      .toBe('Keep 0:01.50–1:04')
  })

  it('falls back to the label while the range is empty or reversed', () => {
    expect(dockCellTitle({ type: 'split_video', label: 'split-a7', inputs: { startSeconds: 6, endSeconds: 2 }, sources: [video] }))
      .toBe('split-a7')
    expect(dockCellTitle({ type: 'split_video', label: 'split-a7', inputs: {} })).toBe('split-a7')
  })

  it('counts pieces for point and range-group splits', () => {
    expect(dockCellTitle({ type: 'split_video', inputs: { cutPointsSeconds: [2, 4, 6] }, sources: [video] }))
      .toBe('Split @b3 into 4 pieces')
    expect(dockCellTitle({ type: 'split_video', inputs: { outputsSeconds: [[[0, 2]], [[4, 6]]] } }))
      .toBe('Split into 2 clips')
    expect(dockCellTitle({ type: 'split_video', inputs: { splitAtSeconds: 4, endSeconds: 8 }, sources: [video] }))
      .toBe('Split @b3 at 0:04')
  })

  it('names the source of extracted audio', () => {
    expect(dockCellTitle({ type: 'extract_audio', label: 'extract-1', sources: [video] })).toBe('Audio from @b3')
    expect(dockCellTitle({ type: 'extract_audio', label: 'extract-1' })).toBe('extract-1')
  })

  it('lists concat clips in their playing order', () => {
    expect(dockCellTitle({
      type: 'concat',
      sources: [
        { address: '@c4', targetInput: 'clip:2' },
        { address: '@a1', targetInput: 'clip:0' },
        { address: '@b2', targetInput: 'clip:1' },
      ],
    })).toBe('Join @a1 + @b2 + @c4')
  })

  it('names both sides of a splice', () => {
    expect(dockCellTitle({
      type: 'splice',
      sources: [{ address: '@b2', targetInput: 'second' }, { address: '@b1', targetInput: 'first' }],
    })).toBe('Splice @b1 into @b2')
    expect(dockCellTitle({ type: 'splice', sources: [{ address: '@b1', targetInput: 'first' }] })).toBe('Splice @b1')
  })

  it('reads the addresses feeding a cell from the notebook graph', () => {
    const cells = [cell('a', 0, 0), cell('b', 1, 2), cell('split', 0, 6)]
    const edges = [edge('b', 'split', 'video'), edge('split', 'a', 'media'), edge('missing', 'split', 'analysis')]
    expect(dockCellSources('split', cells, edges)).toEqual([{ address: '@b3', targetInput: 'video' }])
  })
})
