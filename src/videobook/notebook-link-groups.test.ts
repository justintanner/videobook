import { describe, expect, it } from 'vitest'
import type { NotebookDocument } from 'videobook-engine'
import {
  notebookLinkCardLook,
  notebookLinkCellTones,
  notebookLinkEmphasis,
  notebookLinkGroups,
} from './notebook-link-groups'
import { notebookLinkRegions } from './notebook-link-regions'

const cyan = '#63c7d8'
const violet = '#b794ff'
const amber = '#f4b740'

function fanDocument(): NotebookDocument {
  return {
    id: 'notebook-link-groups',
    name: 'Fan in and out',
    createdAt: '2026-01-01T00:00:00.000Z',
    cells: [
      { id: 'a1', type: 'video', slot: { row: 0, column: 0 } },
      { id: 'a2', type: 'video', slot: { row: 0, column: 1 } },
      { id: 'a3', type: 'image', slot: { row: 0, column: 2 } },
      { id: 'b2', type: 'generate_video', slot: { row: 1, column: 1 } },
      { id: 'b3', type: 'video', slot: { row: 1, column: 2 }, inputs: { producerCellId: 'b2' } },
      { id: 'c2', type: 'generate_video', slot: { row: 2, column: 1 } },
      { id: 'd1', type: 'prompt', slot: { row: 3, column: 0 } },
    ],
    edges: [
      { id: 'trim', source: 'a1', target: 'a2', targetInput: 'source' },
      { id: 'b2-video', source: 'a2', target: 'b2', targetInput: 'reference-video' },
      { id: 'b2-image', source: 'a3', target: 'b2', targetInput: 'reference-image' },
      { id: 'b2-take', source: 'b2', target: 'b3', targetInput: 'media' },
      { id: 'c2-video', source: 'a2', target: 'c2', targetInput: 'reference-video' },
      { id: 'c2-image', source: 'a3', target: 'c2', targetInput: 'reference-image' },
    ],
  }
}

describe('notebook link groups', () => {
  it('groups each step with its inputs and takes, in reading order', () => {
    const groups = notebookLinkGroups(fanDocument())

    expect(groups.map((group) => group.id)).toEqual(['a2', 'b2', 'c2'])
    expect(groups.map((group) => group.members)).toEqual([
      ['a1', 'a2'],
      ['a2', 'a3', 'b2', 'b3'],
      ['a2', 'a3', 'c2'],
    ])
  })

  it('rotates color, texture and border, and nests groups that share cells', () => {
    const groups = notebookLinkGroups(fanDocument())

    expect(groups.map((group) => group.tone.hex)).toEqual([cyan, violet, amber])
    expect(groups.map((group) => group.pattern)).toEqual(['dots', 'cross', 'lines'])
    expect(groups.map((group) => group.border)).toEqual(['dotted', 'dashed', 'double'])
    expect(groups.map((group) => group.level)).toEqual([0, 1, 2])
  })

  it('lights the groups of the selected cell and fades the rest', () => {
    const [, generation] = notebookLinkGroups(fanDocument())

    expect(notebookLinkEmphasis(generation, null)).toBe('rest')
    expect(notebookLinkEmphasis(generation, 'a3')).toBe('lit')
    expect(notebookLinkEmphasis(generation, 'a1')).toBe('faint')
  })

  it('tints a card with every group it belongs to and borders it in its group style', () => {
    const groups = notebookLinkGroups(fanDocument())
    const shared = notebookLinkCardLook(groups, 'a2', null)

    expect(shared?.tint.match(/linear-gradient/g)).toHaveLength(3)
    expect(shared?.edge).toBe('rgba(225, 255, 237, 0.16)')
    expect(shared?.edgeStyle).toBe('solid')
    expect(notebookLinkCardLook(groups, 'b3', null)).toEqual({
      tint: 'linear-gradient(rgba(183, 148, 255, 0.055), rgba(183, 148, 255, 0.055))',
      edge: 'rgba(183, 148, 255, 0.24)',
      edgeStyle: 'dashed',
    })
    expect(notebookLinkCardLook(groups, 'c2', null)?.edgeStyle).toBe('solid')
    expect(notebookLinkCardLook(groups, 'd1', null)).toBeNull()
  })

  it('keeps only the lit groups on cards while a cell is selected', () => {
    const groups = notebookLinkGroups(fanDocument())

    expect(notebookLinkCardLook(groups, 'a2', 'b2')).toEqual({
      tint: 'linear-gradient(rgba(183, 148, 255, 0.08), rgba(183, 148, 255, 0.08))',
      edge: 'rgba(183, 148, 255, 0.4)',
      edgeStyle: 'dashed',
    })
    expect(notebookLinkCardLook(groups, 'c2', 'b2')).toBeNull()
  })

  it('lists the group colors of every member cell for its header dots', () => {
    const tones = notebookLinkCellTones(notebookLinkGroups(fanDocument()))

    expect(tones.get('a2')).toEqual([cyan, violet, amber])
    expect(tones.get('a3')).toEqual([violet, amber])
    expect(tones.get('b3')).toEqual([violet])
    expect(tones.has('d1')).toBe(false)
  })

  it('draws one closed region per group on the board', () => {
    const document = fanDocument()
    const regions = notebookLinkRegions(notebookLinkGroups(document), document.cells, 200)

    expect(regions.map((region) => region.group.id)).toEqual(['a2', 'b2', 'c2'])
    for (const region of regions) {
      expect(region.path.match(/M /g)).toHaveLength(1)
      expect(region.path.endsWith('Z')).toBe(true)
    }
  })
})
