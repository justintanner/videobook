import { describe, expect, it } from 'vitest'
import type { NotebookDocument } from 'videobook-engine'
import {
  notebookConnectionTargetInput,
  notebookDocument,
  notebookEdges,
  notebookEdgesWithCellFocus,
  notebookLineageCellIds,
  notebookNodes,
} from './notebook-draft'
import { notebookGutterLaneOffsets } from './notebook-routing'

const source: NotebookDocument = {
  id: '018f7cf5-0d31-7d96-8c0f-800000000001',
  name: 'Story',
  cells: [{
    id: '018f7cf5-0d31-7d96-8c0f-800000000002',
    type: 'generate_image',
    slot: { row: 0, column: 0 },
    prompt: 'A moon garden',
    model: 'generate_kie_gpt_image_2_text_to_image',
    outputEntityId: '018f7cf5-0d31-7d96-8c0f-800000000003',
    inputs: { reference: 'img-moon' },
    outputArtifactId: '018f7cf5-0d31-7d96-8c0f-800000000004',
    references: [{
      id: '018f7cf5-0d31-7d96-8c0f-800000000006',
      kind: 'artifact',
      targetId: '018f7cf5-0d31-7d96-8c0f-800000000004',
      snapshot: { revision: 'working' },
      ordinal: 0,
    }],
  }],
  edges: [],
  createdAt: '2026-01-01T00:00:00.000Z',
}

describe('notebook draft conversion', () => {
  it('preserves real v2 notebook identity and cell fields across a flow round trip', () => {
    const nodes = notebookNodes(source)
    nodes[0] = {
      ...nodes[0],
      data: { ...nodes[0]!.data, prompt: 'A silver moon garden' },
    }
    const result = notebookDocument(source, nodes, notebookEdges(source))

    expect(result).toMatchObject({
      id: source.id,
      name: 'Story',
      createdAt: source.createdAt,
    })
    expect(result.cells[0]).toEqual({
      ...source.cells[0],
      slot: { row: 0, column: 0 },
      prompt: 'A silver moon garden',
    })
  })

  it('renders persisted bounded grid slots without coordinate normalization', () => {
    const placed: NotebookDocument = {
      ...source,
      cells: [
        source.cells[0]!,
        {
          ...source.cells[0]!,
          id: '018f7cf5-0d31-7d96-8c0f-800000000005',
          type: 'generate_image',
          slot: { row: 2, column: 3 },
        },
      ],
    }

    expect(notebookNodes(placed).map((node) => node.data.slot)).toEqual([
      { row: 0, column: 0 },
      { row: 2, column: 3 },
    ])
  })

  it('uses typed handles for video actions and their media outputs', () => {
    const typed: NotebookDocument = {
      ...source,
      cells: [
        {
          ...source.cells[0]!,
          type: 'extract_audio',
        },
        {
          ...source.cells[0]!,
          id: '018f7cf5-0d31-7d96-8c0f-800000000008',
          type: 'split_video',
        },
        {
          ...source.cells[0]!,
          id: '018f7cf5-0d31-7d96-8c0f-800000000009',
          type: 'audio',
        },
        {
          ...source.cells[0]!,
          id: '018f7cf5-0d31-7d96-8c0f-800000000010',
          type: 'video',
        },
        {
          ...source.cells[0]!,
          id: '018f7cf5-0d31-7d96-8c0f-800000000011',
          type: 'image',
        },
      ],
    }

    expect(notebookNodes(typed).map((node) => node.data.targetInputs)).toEqual([
      ['video'],
      ['video', 'analysis'],
      ['media'],
      ['media'],
      ['media', 'segment'],
    ])
  })

  it('allocates distinct media inputs when Generate Video already has a connection', () => {
    const video = {
      ...source.cells[0]!,
      id: '018f7cf5-0d31-7d96-8c0f-800000000007',
      type: 'video' as const,
      slot: { row: 0, column: 1 },
    }
    const target = {
      ...source.cells[0]!,
      id: '018f7cf5-0d31-7d96-8c0f-800000000008',
      type: 'generate_video' as const,
      slot: { row: 1, column: 1 },
    }
    const connected: NotebookDocument = {
      ...source,
      cells: [source.cells[0]!, video, target],
      edges: [{
        id: '018f7cf5-0d31-7d96-8c0f-800000000009',
        source: source.cells[0]!.id,
        target: target.id,
        targetInput: 'input',
      }],
    }

    expect(notebookConnectionTargetInput(connected, {
      source: video.id,
      target: target.id,
      targetHandle: 'input',
    })).toBe('video')

    expect(notebookConnectionTargetInput({
      ...connected,
      edges: [
        ...connected.edges,
        {
          id: '018f7cf5-0d31-7d96-8c0f-800000000010',
          source: video.id,
          target: target.id,
          targetInput: 'video',
        },
      ],
    }, {
      source: video.id,
      target: target.id,
      targetHandle: 'input',
    })).toBe('video_2')
  })

  it('allocates distinct mixed-media inputs for Generate Image', () => {
    const video = {
      ...source.cells[0]!,
      id: '018f7cf5-0d31-7d96-8c0f-800000000007',
      type: 'video' as const,
      slot: { row: 0, column: 1 },
    }
    const target = {
      ...source.cells[0]!,
      id: '018f7cf5-0d31-7d96-8c0f-800000000008',
      type: 'generate_image' as const,
      slot: { row: 1, column: 1 },
    }
    const document: NotebookDocument = {
      ...source,
      cells: [source.cells[0]!, video, target],
      edges: [],
    }

    expect(notebookConnectionTargetInput(document, {
      source: source.cells[0]!.id,
      target: target.id,
      targetHandle: 'input',
    })).toBe('image')

    const imageConnected: NotebookDocument = {
      ...document,
      edges: [{
        id: '018f7cf5-0d31-7d96-8c0f-800000000009',
        source: source.cells[0]!.id,
        target: target.id,
        targetInput: 'image',
      }],
    }
    expect(notebookConnectionTargetInput(imageConnected, {
      source: video.id,
      target: target.id,
      targetHandle: 'image',
    })).toBe('video')

    expect(notebookConnectionTargetInput({
      ...imageConnected,
      edges: [
        ...imageConnected.edges,
        {
          id: '018f7cf5-0d31-7d96-8c0f-800000000010',
          source: video.id,
          target: target.id,
          targetInput: 'video',
        },
      ],
    }, {
      source: source.cells[0]!.id,
      target: target.id,
      targetHandle: 'video',
    })).toBe('image_2')
  })

  it('keeps manually created notes in ordinary draggable grid cells', () => {
    const labeled: NotebookDocument = {
      ...source,
      cells: [{
        ...source.cells[0]!,
        type: 'prompt',
        slot: { row: 9, column: 2 },
      }],
    }

    expect(notebookNodes(labeled)[0]).toMatchObject({
      position: { x: 528, y: 2016 },
      data: { slot: { row: 9, column: 2 } },
    })
    expect(notebookNodes(labeled)[0]?.draggable).toBeUndefined()
  })

  it('maps semantic inputs and directional source ports to workflow handles', () => {
    const target = {
      ...source.cells[0]!,
      id: '018f7cf5-0d31-7d96-8c0f-800000000005',
      type: 'generate_image' as const,
      slot: { row: 2, column: 1 },
    }
    const connected: NotebookDocument = {
      ...source,
      cells: [source.cells[0]!, target],
      edges: [{
        id: '018f7cf5-0d31-7d96-8c0f-800000000007',
        source: source.cells[0]!.id,
        target: target.id,
        targetInput: 'reference-video',
      }],
    }

    expect(notebookNodes(connected)[0]?.data.sourcePorts).toEqual([
      'route-right-1',
    ])
    expect(notebookNodes(connected)[1]?.data.targetInputs).toEqual(['reference-video'])
    expect(notebookNodes(connected)[1]?.data.targetConnectionCount).toBe(1)
    expect(notebookEdges(connected)[0]).toMatchObject({
      sourceHandle: 'route-right-1',
      targetHandle: 'reference-video',
      type: 'wired',
      className: 'workflow-edge edge-family-image wire-kind-cable',
      data: {
        kind: 'cable',
        family: 'image',
        onRoute: true,
        derived: false,
        sourceSide: 'right',
        sourcePortIndex: 1,
        targetSide: 'left',
        targetPortIndex: 1,
        sourceBusOffset: notebookGutterLaneOffsets[1],
        targetBusOffset: notebookGutterLaneOffsets[1],
        riverOffset: notebookGutterLaneOffsets[1],
        riverSide: 'right',
        directRowGutter: false,
        targetPrimary: true,
      },
    })
    expect(notebookEdges(connected)[0]?.markerEnd).toBeUndefined()
    expect(
      notebookDocument(connected, notebookNodes(connected), notebookEdges(connected)).edges,
    ).toEqual(connected.edges)
  })

  it('colours each wire by the medium it carries and leaves arrowheads to the wire itself', () => {
    const secondSource = {
      ...source.cells[0]!,
      id: '018f7cf5-0d31-7d96-8c0f-800000000008',
      type: 'video' as const,
      slot: { row: 0, column: 1 },
    }
    const target = {
      ...source.cells[0]!,
      id: '018f7cf5-0d31-7d96-8c0f-800000000005',
      type: 'generate_image' as const,
      slot: { row: 2, column: 0 },
    }
    const fanIn: NotebookDocument = {
      ...source,
      cells: [source.cells[0]!, secondSource, target],
      edges: [
        {
          id: '018f7cf5-0d31-7d96-8c0f-800000000009',
          source: source.cells[0]!.id,
          target: target.id,
          targetInput: 'reference-video',
        },
        {
          id: '018f7cf5-0d31-7d96-8c0f-800000000010',
          source: secondSource.id,
          target: target.id,
          targetInput: 'reference-audio',
        },
      ],
    }
    const rendered = notebookEdges(fanIn)

    expect(rendered.map((edge) => edge.targetHandle)).toEqual([
      'reference-video',
      'reference-audio',
    ])
    expect(rendered.map((edge) => edge.className)).toEqual([
      'workflow-edge edge-family-image wire-kind-cable',
      'workflow-edge edge-family-video wire-kind-cable',
    ])
    expect(rendered.every((edge) => edge.markerEnd === undefined)).toBe(true)
    expect(
      notebookNodes(fanIn).find((node) => node.id === target.id)
        ?.data.targetConnectionCount,
    ).toBe(2)
  })

  it('counts fan-in per target input rather than per cell', () => {
    const secondSource = {
      ...source.cells[0]!,
      id: '018f7cf5-0d31-7d96-8c0f-800000000008',
      slot: { row: 0, column: 1 },
    }
    const target = {
      ...source.cells[0]!,
      id: '018f7cf5-0d31-7d96-8c0f-800000000005',
      type: 'generate_image' as const,
      slot: { row: 2, column: 0 },
    }
    const distinctInputs: NotebookDocument = {
      ...source,
      cells: [source.cells[0]!, secondSource, target],
      edges: [
        {
          id: '018f7cf5-0d31-7d96-8c0f-800000000009',
          source: source.cells[0]!.id,
          target: target.id,
          targetInput: 'reference-video',
        },
        {
          id: '018f7cf5-0d31-7d96-8c0f-800000000010',
          source: secondSource.id,
          target: target.id,
          targetInput: 'reference-audio',
        },
      ],
    }
    const sharedInput: NotebookDocument = {
      ...distinctInputs,
      edges: distinctInputs.edges.map((edge) => ({
        ...edge,
        targetInput: 'reference-video',
      })),
    }

    expect(
      notebookNodes(distinctInputs).find((node) => node.id === target.id)
        ?.data.targetInputConnectionCounts,
    ).toEqual({ 'reference-video': 1, 'reference-audio': 1 })
    expect(
      notebookNodes(sharedInput).find((node) => node.id === target.id)
        ?.data.targetInputConnectionCounts,
    ).toEqual({ 'reference-video': 2 })
  })

  it('focuses the routes into and out of the selected cell', () => {
    const secondSource = {
      ...source.cells[0]!,
      id: '018f7cf5-0d31-7d96-8c0f-800000000008',
      slot: { row: 0, column: 1 },
    }
    const target = {
      ...source.cells[0]!,
      id: '018f7cf5-0d31-7d96-8c0f-800000000005',
      type: 'generate_image' as const,
      slot: { row: 2, column: 0 },
    }
    const fanIn: NotebookDocument = {
      ...source,
      cells: [source.cells[0]!, secondSource, target],
      edges: [
        {
          id: '018f7cf5-0d31-7d96-8c0f-800000000009',
          source: source.cells[0]!.id,
          target: target.id,
          targetInput: 'reference-video',
        },
        {
          id: '018f7cf5-0d31-7d96-8c0f-800000000010',
          source: secondSource.id,
          target: target.id,
          targetInput: 'reference-audio',
        },
      ],
    }
    const rendered = notebookEdges(fanIn)
    const sourceFocused = notebookEdgesWithCellFocus(rendered, secondSource.id)
    const targetFocused = notebookEdgesWithCellFocus(rendered, target.id)

    expect(sourceFocused.find((edge) => edge.source === secondSource.id)?.className)
      .toContain('workflow-edge-cell-focus')
    expect(sourceFocused.find((edge) => edge.source === source.cells[0]!.id)?.className)
      .toBe('workflow-edge edge-family-image wire-kind-cable workflow-edge-cell-dim')
    expect(targetFocused.every((edge) =>
      edge.className?.includes('workflow-edge-cell-focus'))).toBe(true)
    expect(notebookEdgesWithCellFocus(rendered, null)).toBe(rendered)
  })

  it('focuses the whole lineage of the selected cell, not its siblings', () => {
    const cell = (suffix: string, column: number, row: number) => ({
      ...source.cells[0]!,
      id: `018f7cf5-0d31-7d96-8c0f-8000000001${suffix}`,
      slot: { row, column },
    })
    const image = cell('01', 0, 0)
    const generation = cell('02', 0, 1)
    const take = cell('03', 0, 2)
    const sibling = cell('04', 1, 2)
    const edit = cell('05', 0, 3)
    const unrelated = cell('06', 2, 2)
    const edge = (suffix: string, from: string, to: string) => ({
      id: `018f7cf5-0d31-7d96-8c0f-8000000002${suffix}`,
      source: from,
      target: to,
      targetInput: 'media',
    })
    const chain: NotebookDocument = {
      ...source,
      cells: [image, generation, take, sibling, edit, unrelated],
      edges: [
        edge('01', image.id, generation.id),
        edge('02', generation.id, take.id),
        edge('03', generation.id, sibling.id),
        edge('04', take.id, edit.id),
      ],
    }
    const focused = notebookEdgesWithCellFocus(notebookEdges(chain), take.id)
    const focusOf = (target: string) => focused.find((item) => item.target === target)
      ?.className?.includes('workflow-edge-cell-focus')

    expect(focusOf(generation.id)).toBe(true)
    expect(focusOf(take.id)).toBe(true)
    expect(focusOf(edit.id)).toBe(true)
    expect(focusOf(sibling.id)).toBe(false)
    expect([...notebookLineageCellIds(chain.edges, take.id) ?? []].sort())
      .toEqual([image.id, generation.id, take.id, edit.id].sort())
    expect(notebookLineageCellIds(chain.edges, unrelated.id)).toBeNull()
    expect(notebookLineageCellIds(chain.edges, null)).toBeNull()
  })

  it('labels published-post tiles as X · POSTED', () => {
    const posted: NotebookDocument = {
      ...source,
      cells: [{
        id: '018f7cf5-0d31-7d96-8c0f-800000000011',
        type: 'video',
        slot: { row: 0, column: 1 },
        outputArtifactId: '018f7cf5-0d31-7d96-8c0f-800000000012',
        inputs: {
          sourceOperation: 'post_to_x',
          tweetId: 'TWEET',
          tweetUrl: 'https://x.com/i/web/status/TWEET',
          postedAt: '2026-09-04T00:00:00.000Z',
          status: 'posted',
        },
      }],
    }
    expect(notebookNodes(posted)[0]?.data.subtitle).toBe('X · POSTED')
  })
})
