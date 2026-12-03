import { describe, expect, it } from 'vitest'
import type { NotebookCell, NotebookDocument } from 'videobook-engine'
import {
  notebookCellRouteTags,
  notebookIncomingRouteBadge,
  notebookOutgoingRouteBadge,
  type NotebookRouteTag,
} from './notebook-route-tags'
import { notebookLineageCellIds, notebookNodes } from './notebook-draft'

function cell(
  id: string,
  type: NotebookCell['type'],
  row: number,
  column: number,
  inputs?: Record<string, unknown>,
  outputArtifactId?: string,
): NotebookCell {
  return {
    id,
    type,
    slot: { row, column },
    ...(inputs === undefined ? {} : { inputs }),
    ...(outputArtifactId === undefined ? {} : { outputArtifactId }),
  } as NotebookCell
}

const photo = cell('018f7cf5-0d31-7d96-8c0f-8000000000a1', 'image', 0, 0)
const generation = cell('018f7cf5-0d31-7d96-8c0f-8000000000b1', 'generate_video', 1, 0, {
  generationMode: 'r2v',
})
const clip = cell('018f7cf5-0d31-7d96-8c0f-8000000000c1', 'video', 2, 0)
const firstRun = cell('018f7cf5-0d31-7d96-8c0f-8000000000c2', 'video', 2, 1)
const secondRun = cell('018f7cf5-0d31-7d96-8c0f-8000000000c3', 'video', 2, 2)

const board: NotebookDocument = {
  id: '018f7cf5-0d31-7d96-8c0f-800000000001',
  name: 'Swing',
  cells: [photo, generation, clip, firstRun, secondRun],
  edges: [
    { id: '018f7cf5-0d31-7d96-8c0f-8000000000e1', source: photo.id, target: generation.id, targetInput: 'image' },
    { id: '018f7cf5-0d31-7d96-8c0f-8000000000e2', source: clip.id, target: generation.id, targetInput: 'video' },
    { id: '018f7cf5-0d31-7d96-8c0f-8000000000e3', source: generation.id, target: firstRun.id, targetInput: 'input' },
    { id: '018f7cf5-0d31-7d96-8c0f-8000000000e4', source: generation.id, target: secondRun.id, targetInput: 'input' },
  ],
  createdAt: '2026-01-01T00:00:00.000Z',
}

describe('notebook route tags', () => {
  it('points each input cell at the generation it feeds and speaks the slot it fills', () => {
    const tags = notebookCellRouteTags(board)
    const photoBadge = notebookOutgoingRouteBadge(tags.get(photo.id)?.outgoing ?? [])
    const clipBadge = notebookOutgoingRouteBadge(tags.get(clip.id)?.outgoing ?? [])

    expect(photoBadge?.segments).toEqual([{ address: 'b1', slots: [], family: 'gen' }])
    expect(photoBadge?.label).toBe('Feeds @b1 as image1')
    expect(clipBadge?.segments).toEqual([{ address: 'b1', slots: [], family: 'gen' }])
    expect(clipBadge?.label).toBe('Feeds @b1 as video1')
  })

  it('shows what feeds a generation as slot keycaps coloured by the source cell', () => {
    const tags = notebookCellRouteTags(board)
    const badge = notebookIncomingRouteBadge(tags.get(generation.id)?.incoming ?? [])

    expect(badge?.segments).toEqual([
      { address: 'a1', slots: ['image1'], family: 'image' },
      { address: 'c1', slots: ['video1'], family: 'video' },
    ])
    expect(badge?.tone).toBe('mixed')
    expect(badge?.label).toBe('Fed by @a1 into image1, @c1 into video1')
  })

  it('lists every destination of a cell with several outputs', () => {
    const tags = notebookCellRouteTags(board)
    const outputs = notebookOutgoingRouteBadge(tags.get(generation.id)?.outgoing ?? [])
    const producer = notebookIncomingRouteBadge(tags.get(firstRun.id)?.incoming ?? [])

    expect(outputs?.segments).toEqual([
      { address: 'c2', slots: [], family: 'video' },
      { address: 'c3', slots: [], family: 'video' },
    ])
    expect(outputs?.label).toBe('Feeds @c2, @c3')
    expect(producer?.segments).toEqual([{ address: 'b1', slots: [], family: 'gen' }])
    expect(producer?.tone).toBe('gen')
    expect(producer?.label).toBe('Fed by @b1')
  })

  it('collapses long route lists into a count', () => {
    const many: NotebookRouteTag[] = [1, 2, 3, 4, 5].map((index) => ({
      address: `@d${index}`,
      tokens: [],
      type: 'video',
    }))
    const outputs = notebookOutgoingRouteBadge(many)
    const inputs = notebookIncomingRouteBadge(many)

    expect(outputs?.segments.map((segment) => segment.address)).toEqual(['d1', 'd2'])
    expect(outputs?.hidden).toBe(3)
    expect(outputs?.label).toBe('Feeds @d1, @d2, @d3 and 2 more')
    expect(notebookOutgoingRouteBadge(many.slice(0, 2))?.segments.map((segment) => segment.address))
      .toEqual(['d1', 'd2'])
    expect(notebookOutgoingRouteBadge(many.slice(0, 3))?.hidden).toBe(1)
    expect(inputs?.segments.map((segment) => segment.address)).toEqual(['d1', 'd2', 'd3'])
    expect(inputs?.hidden).toBe(2)
    expect(inputs?.label).toBe('Fed by @d1, @d2, @d3 and 2 more')
    expect(notebookOutgoingRouteBadge([])).toBeNull()
    expect(notebookIncomingRouteBadge([])).toBeNull()
  })

  it('hands route tags to the canvas nodes and leaves unconnected cells bare', () => {
    const lonely: NotebookDocument = { ...board, cells: [...board.cells, cell('018f7cf5-0d31-7d96-8c0f-8000000000a2', 'image', 0, 1)] }
    const nodes = new Map(notebookNodes(lonely).map((node) => [node.id, node.data]))

    expect(nodes.get(photo.id)?.outgoingRoutes).toEqual([
      { address: '@b1', tokens: ['image1'], type: 'generate_video' },
    ])
    expect(nodes.get('018f7cf5-0d31-7d96-8c0f-8000000000a2')?.outgoingRoutes).toEqual([])
    expect(nodes.get('018f7cf5-0d31-7d96-8c0f-8000000000a2')?.incomingRoutes).toEqual([])
  })

  it('backfills parent step badges and outgoing route chips for legacy sourceArtifactId-only derived cells', () => {
    const sourceVideo = cell('018f7cf5-0d31-7d96-8c0f-8000000001a1', 'video', 0, 0, { sourceOperation: 'download_video' }, 'art-a1')
    const cleaned = cell('018f7cf5-0d31-7d96-8c0f-8000000001a2', 'video', 0, 1, { sourceOperation: 'remove_video_graphics', sourceArtifactId: 'art-a1' }, 'art-a2')
    const takeB4 = cell('018f7cf5-0d31-7d96-8c0f-8000000001b4', 'video', 1, 3, { mediaRole: 'generate-video-output' }, 'art-b4')
    const edited = cell('018f7cf5-0d31-7d96-8c0f-8000000001b5', 'video', 1, 4, { sourceOperation: 'auto_edit', sourceArtifactId: 'art-b4' }, 'art-b5')
    const takeB6 = cell('018f7cf5-0d31-7d96-8c0f-8000000001b6', 'video', 1, 5, { mediaRole: 'generate-video-output' }, 'art-b6')
    const publishedB6 = cell('018f7cf5-0d31-7d96-8c0f-8000000001e6', 'video', 4, 5, { sourceOperation: 'post_to_x', tweetId: 'T1', tweetUrl: 'https://x.com/u/status/1', postedAt: '2026-12-01T00:00:00Z', status: 'posted' }, 'art-b6')
    const subtitles = cell('018f7cf5-0d31-7d96-8c0f-8000000001b7', 'video', 1, 6, { sourceOperation: 'caption_video', sourceArtifactId: 'art-b6' }, 'art-b7')
    const graphics = cell('018f7cf5-0d31-7d96-8c0f-8000000001b8', 'video', 1, 7, { sourceOperation: 'video_graphics', sourceArtifactId: 'art-b7' }, 'art-b8')
    const takeC5 = cell('018f7cf5-0d31-7d96-8c0f-8000000001c5', 'video', 2, 4, { mediaRole: 'generate-video-output' }, 'art-c5')
    const copied = cell('018f7cf5-0d31-7d96-8c0f-8000000001d5', 'video', 3, 4, { sourceOperation: 'duplicate_asset', sourceArtifactId: 'art-c5' }, 'art-d5')
    const legacyDoc: NotebookDocument = {
      id: '018f7cf5-0d31-7d96-8c0f-800000000100',
      name: 'tiktok-th-2026-12-01',
      cells: [publishedB6, sourceVideo, cleaned, takeB4, edited, takeB6, subtitles, graphics, takeC5, copied],
      edges: [],
      createdAt: '2026-12-01T00:00:00.000Z',
    }

    const tags = notebookCellRouteTags(legacyDoc)
    expect(notebookIncomingRouteBadge(tags.get(subtitles.id)?.incoming ?? [])).toEqual({
      segments: [{ address: 'b6', slots: [], family: 'video' }],
      hidden: 0,
      tone: 'video',
      label: 'Fed by @b6 · Subtitles',
      step: 'Subtitles',
    })
    expect(notebookIncomingRouteBadge(tags.get(graphics.id)?.incoming ?? [])).toEqual({
      segments: [{ address: 'b7', slots: [], family: 'video' }],
      hidden: 0,
      tone: 'video',
      label: 'Fed by @b7 · Graphics',
      step: 'Graphics',
    })
    expect(notebookIncomingRouteBadge(tags.get(copied.id)?.incoming ?? [])).toEqual({
      segments: [{ address: 'c5', slots: [], family: 'video' }],
      hidden: 0,
      tone: 'video',
      label: 'Fed by @c5 · Copy',
      step: 'Copy',
    })
    expect(notebookIncomingRouteBadge(tags.get(edited.id)?.incoming ?? [])).toEqual({
      segments: [{ address: 'b4', slots: [], family: 'video' }],
      hidden: 0,
      tone: 'video',
      label: 'Fed by @b4 · Edit',
      step: 'Edit',
    })
    expect(notebookIncomingRouteBadge(tags.get(cleaned.id)?.incoming ?? [])).toEqual({
      segments: [{ address: 'a1', slots: [], family: 'video' }],
      hidden: 0,
      tone: 'video',
      label: 'Fed by @a1 · Clean OSG',
      step: 'Clean OSG',
    })

    expect(notebookOutgoingRouteBadge(tags.get(takeB6.id)?.outgoing ?? [])?.segments).toEqual([
      { address: 'b7', slots: [], family: 'video' },
    ])
    expect(notebookOutgoingRouteBadge(tags.get(subtitles.id)?.outgoing ?? [])?.segments).toEqual([
      { address: 'b8', slots: [], family: 'video' },
    ])
    expect(notebookOutgoingRouteBadge(tags.get(takeC5.id)?.outgoing ?? [])?.segments).toEqual([
      { address: 'd5', slots: [], family: 'video' },
    ])
    expect(tags.get(publishedB6.id)?.outgoing ?? []).toEqual([])

    const nodes = new Map(notebookNodes(legacyDoc).map((node) => [node.id, node.data]))
    expect(nodes.get(subtitles.id)?.derivedStep).toBe('Subtitles')
    expect(nodes.get(graphics.id)?.derivedStep).toBe('Graphics')
    expect(nodes.get(copied.id)?.derivedStep).toBe('Copy')
    expect(nodes.get(edited.id)?.derivedStep).toBe('Edit')
    expect(nodes.get(cleaned.id)?.derivedStep).toBe('Clean OSG')
    expect([...notebookLineageCellIds(legacyDoc.edges, graphics.id, legacyDoc.cells) ?? []].sort())
      .toEqual([takeB6.id, subtitles.id, graphics.id].sort())
  })

  it('deduplicates route tags when derived cells also carry persisted typed edges and sourceCellId', () => {
    const takeB6 = cell('018f7cf5-0d31-7d96-8c0f-8000000002b6', 'video', 1, 5, { mediaRole: 'generate-video-output' }, 'art-b6')
    const subtitles = cell('018f7cf5-0d31-7d96-8c0f-8000000002b7', 'video', 1, 6, {
      sourceOperation: 'caption_video',
      sourceArtifactId: 'art-b6',
      sourceCellId: takeB6.id,
    }, 'art-b7')
    const wiredDoc: NotebookDocument = {
      id: '018f7cf5-0d31-7d96-8c0f-800000000200',
      name: 'Wired',
      cells: [takeB6, subtitles],
      edges: [
        { id: '018f7cf5-0d31-7d96-8c0f-8000000002e1', source: takeB6.id, target: subtitles.id, targetInput: 'subtitles' },
      ],
      createdAt: '2026-12-01T00:00:00.000Z',
    }

    const tags = notebookCellRouteTags(wiredDoc)
    expect(tags.get(subtitles.id)?.incoming).toEqual([
      { address: '@b6', tokens: [], type: 'video', step: 'Subtitles' },
    ])
    expect(tags.get(takeB6.id)?.outgoing).toEqual([
      { address: '@b7', tokens: [], type: 'video', step: 'Subtitles' },
    ])
  })
})
