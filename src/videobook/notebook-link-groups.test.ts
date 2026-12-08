import { describe, expect, it } from 'vitest'
import type { NotebookDocument, NotebookGenerationPlan, NotebookRunPlan } from 'videobook-engine'
import {
  notebookLinkBadges,
  notebookLinkEmphasis,
  notebookLinkGroups,
} from './notebook-link-groups'
import { notebookLinkRegions } from './notebook-link-regions'

const cyan = '#63c7d8'
const violet = '#b794ff'
const amber = '#f4b740'
const pink = '#e58ac2'

function takeId(minute: number): string {
  const time = (Date.UTC(2026, 11, 6, 9, minute)).toString(16).padStart(12, '0')
  return `${time.slice(0, 8)}-${time.slice(8, 12)}-7000-8000-${String(minute).padStart(12, '0')}`
}

const take1 = takeId(31)
const take2 = takeId(32)
const take3 = takeId(36)
const take4 = takeId(41)

function runPlan(targetCellId: string, sourceSurface: string, minute: number): NotebookRunPlan {
  const at = new Date(Date.UTC(2026, 11, 6, 9, minute)).toISOString()
  return {
    planId: `plan-${targetCellId}`,
    status: 'completed',
    plan: { sourceSurface, notebookRun: { targetCellId } },
    paidCellIds: [targetCellId],
    cellDefinitionFingerprints: {},
    knownCostUsd: 0,
    unknownCostCount: 0,
    createdAt: at,
    updatedAt: at,
  }
}

function generationPlan(cellId: string, sourceSurface: string, minute: number): NotebookGenerationPlan {
  const at = new Date(Date.UTC(2026, 11, 6, 9, minute)).toISOString()
  return { planId: `generation-${cellId}`, cellId, status: 'completed', plan: { sourceSurface, actor: 'videobook-user' }, createdAt: at, updatedAt: at }
}

function storyDocument(): NotebookDocument {
  return {
    id: 'notebook-link-groups',
    name: 'Ice lolly remake',
    createdAt: '2026-12-06T09:00:00.000Z',
    cells: [
      { id: 'original', type: 'video', slot: { row: 0, column: 0 } },
      { id: 'trim', type: 'video', slot: { row: 1, column: 0 } },
      { id: 'man', type: 'image', slot: { row: 1, column: 1 } },
      { id: 'still', type: 'image', slot: { row: 1, column: 2 } },
      { id: 'opening', type: 'image', slot: { row: 1, column: 4 } },
      { id: 'clean', type: 'video', slot: { row: 1, column: 6 } },
      { id: 'swap', type: 'generate_video', slot: { row: 2, column: 0 }, prompt: 'exactly same as @video1 but replace woman with @image1' },
      { id: take1, type: 'video', slot: { row: 2, column: 1 }, inputs: { producerCellId: 'swap' } },
      { id: 'place', type: 'generate_image', slot: { row: 2, column: 2 } },
      { id: take2, type: 'image', slot: { row: 2, column: 3 }, inputs: { producerCellId: 'place' } },
      { id: 'rebuild', type: 'generate_image', slot: { row: 2, column: 4 } },
      { id: take3, type: 'image', slot: { row: 2, column: 5 }, inputs: { producerCellId: 'rebuild' } },
      { id: 'animate', type: 'generate_video', slot: { row: 2, column: 6 } },
      { id: take4, type: 'video', slot: { row: 2, column: 7 }, inputs: { producerCellId: 'animate' } },
    ],
    edges: [
      { id: 'swap-video', source: 'trim', target: 'swap', targetInput: 'reference-video' },
      { id: 'swap-image', source: 'man', target: 'swap', targetInput: 'reference-image' },
      { id: 'swap-take', source: 'swap', target: take1, targetInput: 'media' },
      { id: 'place-still', source: 'still', target: 'place', targetInput: 'reference-image' },
      { id: 'place-man', source: 'man', target: 'place', targetInput: 'reference-image' },
      { id: 'place-take', source: 'place', target: take2, targetInput: 'media' },
      { id: 'rebuild-still', source: take2, target: 'rebuild', targetInput: 'reference-image' },
      { id: 'rebuild-opening', source: 'opening', target: 'rebuild', targetInput: 'reference-image' },
      { id: 'rebuild-take', source: 'rebuild', target: take3, targetInput: 'media' },
      { id: 'animate-still', source: take3, target: 'animate', targetInput: 'reference-image' },
      { id: 'animate-motion', source: 'clean', target: 'animate', targetInput: 'reference-video' },
      { id: 'animate-take', source: 'animate', target: take4, targetInput: 'media' },
    ],
    notebookRunPlans: [runPlan('swap', 'ui', 30), runPlan('place', 'chat', 32)],
  }
}

function sleepDocument(postSlot: { row: number; column: number } = { row: 3, column: 3 }): NotebookDocument {
  const take = takeId(44)
  return {
    id: 'notebook-sleep',
    name: 'sleep',
    createdAt: '2026-12-06T09:00:00.000Z',
    cells: [
      { id: 'source', type: 'video', slot: { row: 0, column: 0 } },
      { id: 'trim', type: 'video', slot: { row: 0, column: 1 }, inputs: { sourceCellId: 'source', mediaRole: 'cut-clip-output' } },
      { id: 'man', type: 'image', slot: { row: 0, column: 2 } },
      { id: 'lizard', type: 'generate_video', slot: { row: 1, column: 1 }, prompt: 'same as @video1 but man' },
      { id: take, type: 'video', slot: { row: 1, column: 2 }, inputs: { producerCellId: 'lizard' } },
      { id: 'subtitles', type: 'video', slot: { row: 2, column: 2 }, inputs: { sourceCellId: take, sourceOperation: 'caption_video' } },
      { id: 'graphics', type: 'video', slot: { row: 2, column: 3 }, inputs: { sourceCellId: 'subtitles', sourceOperation: 'video_graphics' } },
      { id: 'post', type: 'post', slot: postSlot },
    ],
    edges: [
      { id: 'cut', source: 'source', target: 'trim', targetInput: 'segment' },
      { id: 'video', source: 'trim', target: 'lizard', targetInput: 'video' },
      { id: 'image', source: 'man', target: 'lizard', targetInput: 'image' },
      { id: 'take', source: 'lizard', target: take, targetInput: 'media' },
      { id: 'captions', source: take, target: 'subtitles', targetInput: 'subtitles' },
      { id: 'overlay', source: 'subtitles', target: 'graphics', targetInput: 'graphics' },
      { id: 'publish', source: 'graphics', target: 'post', targetInput: 'post' },
    ],
  }
}

describe('notebook link groups', () => {
  it('numbers one group per generator in the order it first ran', () => {
    const groups = notebookLinkGroups(storyDocument())

    expect(groups.map((group) => [group.number, group.id])).toEqual([
      [1, 'swap'],
      [2, 'place'],
      [3, 'rebuild'],
      [4, 'animate'],
    ])
    expect(groups.map((group) => group.tone.hex)).toEqual([cyan, violet, amber, pink])
  })

  it('frames a generator, its takes and the touching inputs only it uses', () => {
    const groups = notebookLinkGroups(storyDocument())

    expect(groups.map((group) => group.members)).toEqual([
      ['swap', take1, 'trim'],
      ['place', take2, 'still'],
      ['rebuild', take3, 'opening'],
      ['animate', take4, 'clean'],
    ])
  })

  it('badges a shared input and a handed-off take with every group they feed', () => {
    const badges = notebookLinkBadges(notebookLinkGroups(storyDocument()))

    expect(badges.get('man')?.map((badge) => badge.number)).toEqual([1, 2])
    expect(badges.get(take2)?.map((badge) => [badge.number, badge.tone.hex])).toEqual([[3, amber]])
    expect(badges.get(take3)?.map((badge) => badge.number)).toEqual([4])
    expect(badges.has('original')).toBe(false)
    expect(badges.has('trim')).toBe(false)
  })

  it('leaves an input it uses alone outside the frame when it does not touch the group', () => {
    const document = storyDocument()
    const moved = {
      ...document,
      cells: document.cells.map((cell) => cell.id === 'opening' ? { ...cell, slot: { row: 0, column: 7 } } : cell),
    }
    const groups = notebookLinkGroups(moved)

    expect(groups[2]?.members).toEqual(['rebuild', take3])
    expect(notebookLinkBadges(groups).get('opening')?.map((badge) => badge.number)).toEqual([3])
  })

  it('heads each group with who ran it, what happened, when, and why', () => {
    const groups = notebookLinkGroups(storyDocument(), {
      place: { what: 'Put him in a still', why: 'after 1 made the lolly purple' },
    })

    expect(groups[0]?.header).toEqual({
      who: 'you',
      what: 'Generated a video',
      when: Date.UTC(2026, 11, 6, 9, 31),
      why: 'exactly same as @video1 but replace woman with @image1',
    })
    expect(groups[1]?.header).toMatchObject({ who: 'astra', what: 'Put him in a still', why: 'after 1 made the lolly purple' })
    expect(groups[2]?.header).toMatchObject({ who: null, what: 'Generated an image', why: null })
  })

  it('names who ran a step from its generation plan or from the actor the Group step saved', () => {
    const document = { ...storyDocument(), generationPlans: [generationPlan('rebuild', 'system', 35)] }
    const groups = notebookLinkGroups(document, { animate: { who: 'astra' } })

    expect(groups.map((group) => group.header.who)).toEqual(['you', 'astra', 'automation', 'astra'])
    expect(groups[3]?.header).toMatchObject({ what: 'Generated a video', why: null })
  })

  it('frames the subtitles, graphics and post that finish a take inside its group', () => {
    const [group] = notebookLinkGroups(sleepDocument())

    expect(new Set(group?.members)).toEqual(new Set(['lizard', takeId(44), 'trim', 'man', 'subtitles', 'graphics', 'post']))
    expect(group?.related).not.toContain('source')
    expect(notebookLinkEmphasis(group!, 'graphics')).toBe('lit')
  })

  it('badges a finish that sits away from its group', () => {
    const groups = notebookLinkGroups(sleepDocument({ row: 5, column: 7 }))

    expect(groups[0]?.members).not.toContain('post')
    expect(notebookLinkBadges(groups).get('post')?.map((badge) => badge.number)).toEqual([1])
  })

  it('leaves a finish two groups share outside both frames with both numbers', () => {
    const document = storyDocument()
    const shared = {
      ...document,
      cells: [...document.cells, { id: 'reel', type: 'video' as const, slot: { row: 3, column: 1 } }],
      edges: [
        ...document.edges,
        { id: 'reel-1', source: take1, target: 'reel', targetInput: 'video' },
        { id: 'reel-4', source: take4, target: 'reel', targetInput: 'video_2' },
      ],
    }
    const groups = notebookLinkGroups(shared)

    expect(groups.some((group) => group.members.includes('reel'))).toBe(false)
    expect(notebookLinkBadges(groups).get('reel')?.map((badge) => badge.number)).toEqual([1, 4])
  })

  it('lights every group that holds or uses the selected cell and fades the rest', () => {
    const groups = notebookLinkGroups(storyDocument())

    expect(groups.map((group) => notebookLinkEmphasis(group, null))).toEqual(['rest', 'rest', 'rest', 'rest'])
    expect(groups.map((group) => notebookLinkEmphasis(group, 'man'))).toEqual(['lit', 'lit', 'faint', 'faint'])
    expect(groups.map((group) => notebookLinkEmphasis(group, take2))).toEqual(['faint', 'lit', 'lit', 'faint'])
  })

  it('leaves a generator with no inputs and no takes out of the groups', () => {
    const document = storyDocument()
    const lone = {
      ...document,
      cells: [...document.cells, { id: 'lone', type: 'generate_image' as const, slot: { row: 3, column: 0 } }],
    }

    expect(notebookLinkGroups(lone).map((group) => group.id)).not.toContain('lone')
  })

  it('draws one closed frame per group with its header above the generator row', () => {
    const document = storyDocument()
    const regions = notebookLinkRegions(notebookLinkGroups(document), document.cells, 200)

    expect(regions.map((region) => region.group.id)).toEqual(['swap', 'place', 'rebuild', 'animate'])
    for (const region of regions) {
      expect(region.path.match(/M /g)).toHaveLength(1)
      expect(region.path.endsWith('Z')).toBe(true)
      expect(region.band.endsWith('Z')).toBe(true)
      expect(region.header.y + region.header.height).toBe(2 * (200 + 24) + (42 - 24) - 6)
    }
    expect(regions[0]?.header).toMatchObject({ x: 2, width: 500, scale: 1 })
  })
})
