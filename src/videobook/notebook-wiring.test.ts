import type { NotebookCell, NotebookDocument, NotebookEdge } from 'videobook-engine'
import { describe, expect, it } from 'vitest'
import { notebookCellRole } from './notebook-cell-role'
import { notebookEdges } from './notebook-draft'
import { notebookRowBands } from './notebook-row-bands'
import { notebookTakeSummaries } from './notebook-take-summary'
import { notebookRouteCellIds, notebookWireKind, notebookWires } from './notebook-wiring'

const id = (suffix: string) => `018f7cf5-0d31-7d96-8c0f-8000000003${suffix}`

function cell(suffix: string, type: NotebookCell['type'], row: number, column: number, extra: Partial<NotebookCell> = {}): NotebookCell {
  return { id: id(suffix), type, slot: { row, column }, ...extra }
}

function edge(suffix: string, source: NotebookCell, target: NotebookCell, targetInput: string): NotebookEdge {
  return { id: id(`e${suffix}`), source: source.id, target: target.id, targetInput }
}

const sourceClip = cell('01', 'video', 0, 0, { outputArtifactId: 'clip' })
const trim = cell('02', 'video', 0, 1, { outputArtifactId: 'trim', inputs: { sourceCellId: sourceClip.id, mediaRole: 'cut-clip-output' } })
const frame = cell('03', 'image', 0, 2, { outputArtifactId: 'frame', inputs: { sourceCellId: trim.id, mediaRole: 'extract-frame-output' } })
const generator = cell('04', 'generate_video', 1, 1, { prompt: 'like @video1 with @image1', model: 'kie:wan/3-0-video' })
const takeOne = cell('05', 'video', 1, 2, {
  outputArtifactId: 'take-1',
  prompt: 'like @video1 with @image1',
  inputs: { producerCellId: generator.id, mediaRole: 'generate-video-output', runOrdinal: 1 },
})
const takeTwo = cell('06', 'video', 1, 3, {
  outputArtifactId: 'take-2',
  prompt: 'like @video1 with @image1 at night',
  inputs: { producerCellId: generator.id, mediaRole: 'generate-video-output', runOrdinal: 2 },
})
const graphics = cell('07', 'video', 2, 3, { outputArtifactId: 'graphics', inputs: { sourceCellId: takeTwo.id, sourceOperation: 'video_graphics' } })
const post = cell('08', 'post', 3, 3)
const copy = cell('09', 'video', 2, 2, { outputArtifactId: 'copy', inputs: { sourceCellId: takeOne.id, sourceOperation: 'duplicate_asset' } })

const book: NotebookDocument = {
  id: id('99'),
  name: 'Wired',
  createdAt: '2026-12-01T00:00:00.000Z',
  cells: [sourceClip, trim, frame, generator, takeOne, takeTwo, graphics, post, copy],
  edges: [
    edge('01', trim, generator, 'video'),
    edge('02', frame, generator, 'image'),
    edge('03', generator, takeOne, 'media'),
    edge('04', generator, takeTwo, 'media'),
    edge('05', graphics, post, 'post'),
  ],
}

function wireBetween(source: NotebookCell, target: NotebookCell) {
  return notebookWires(book).find((wire) => wire.source === source.id && wire.target === target.id)
}

describe('notebook wiring', () => {
  it('names each wire by where its ends sit on the grid', () => {
    expect(notebookWireKind({ row: 1, column: 1 }, { row: 1, column: 5 }, true)).toBe('rail')
    expect(notebookWireKind({ row: 1, column: 1 }, { row: 2, column: 0 }, true)).toBe('cable')
    expect(notebookWireKind({ row: 0, column: 0 }, { row: 0, column: 1 }, false)).toBe('joint')
    expect(notebookWireKind({ row: 1, column: 3 }, { row: 2, column: 3 }, false)).toBe('joint')
    expect(notebookWireKind({ row: 0, column: 1 }, { row: 2, column: 1 }, false)).toBe('cable')
  })

  it('draws rails to the takes, joints between neighbours and cables everywhere else', () => {
    expect(wireBetween(generator, takeOne)).toMatchObject({ kind: 'rail', family: 'video', derived: false })
    expect(wireBetween(generator, takeTwo)?.kind).toBe('rail')
    expect(wireBetween(sourceClip, trim)).toMatchObject({ kind: 'joint', derived: true })
    expect(wireBetween(trim, generator)?.kind).toBe('joint')
    expect(wireBetween(frame, generator)).toMatchObject({ kind: 'cable', family: 'image' })
    expect(wireBetween(graphics, post)).toMatchObject({ kind: 'joint', family: 'post' })
  })

  it('tags each wire into a generator with the slot its prompt names', () => {
    expect(wireBetween(trim, generator)?.tag).toBe('video1')
    expect(wireBetween(frame, generator)?.tag).toBe('image1')
    expect(wireBetween(generator, takeOne)?.tag).toBeNull()
  })

  it('draws a derived cell\'s link to its parent even without an edge', () => {
    expect(wireBetween(takeTwo, graphics)).toMatchObject({
      id: `derived:${takeTwo.id}:${graphics.id}`,
      kind: 'joint',
      derived: true,
    })
    expect(notebookWires(book).filter((wire) => wire.source === generator.id && wire.target === takeOne.id)).toHaveLength(1)
  })

  it('keeps wires on the way to the post solid and marks the rest off the route', () => {
    const route = notebookRouteCellIds(book)

    expect([...route ?? []].sort()).toEqual([sourceClip, trim, frame, generator, takeTwo, graphics, post].map((entry) => entry.id).sort())
    expect(wireBetween(takeTwo, graphics)?.onRoute).toBe(true)
    expect(wireBetween(takeOne, copy)?.onRoute).toBe(false)
    expect(notebookRouteCellIds({ ...book, cells: book.cells.filter((entry) => entry.id !== post.id) })).toBeNull()
    expect(notebookWires({ ...book, cells: book.cells.filter((entry) => entry.id !== post.id) }).every((wire) => wire.onRoute)).toBe(true)
  })

  it('gives a derived wire a handle the target already has and never writes it back as an edge', () => {
    const flow = notebookEdges(book)
    const derived = flow.find((entry) => entry.id === `derived:${takeTwo.id}:${graphics.id}`)

    expect(derived).toMatchObject({ type: 'wired', targetHandle: 'media', selectable: false, deletable: false, focusable: false })
    expect(derived?.className).toContain('wire-derived')
    expect(flow.find((entry) => entry.id === `derived:${takeOne.id}:${copy.id}`)?.className).toContain('wire-off-route')
  })
})

describe('take summaries', () => {
  it('numbers takes in run order and says what changed since the take before', () => {
    const summaries = notebookTakeSummaries(book)

    expect(summaries.get(takeOne.id)).toMatchObject({ generatorId: generator.id, number: 1, changes: [{ label: 'first run', value: 'like @video1 with @image1' }] })
    expect(summaries.get(takeTwo.id)).toMatchObject({ number: 2, changes: [{ label: 'prompt', value: '+ at night', tone: 'added' }] })
  })
})

describe('cell roles', () => {
  const role = (input: Partial<Parameters<typeof notebookCellRole>[0]>) => notebookCellRole({
    kind: 'video',
    takeNumber: null,
    derivedStep: null,
    platform: null,
    hasParent: false,
    ...input,
  })

  it('names a cell by what it does in the book', () => {
    expect(role({})).toEqual({ label: 'Source', tone: 'neutral' })
    expect(role({ hasParent: true, inputs: { mediaRole: 'cut-clip-output' } })).toEqual({ label: 'Trim', tone: 'video' })
    expect(role({ kind: 'image', hasParent: true, inputs: { mediaRole: 'extract-frame-output' } })).toEqual({ label: 'Frame', tone: 'image' })
    expect(role({ takeNumber: 4, hasParent: true })).toEqual({ label: 'Take #4', tone: 'video' })
    expect(role({ derivedStep: 'Graphics', hasParent: true })).toEqual({ label: 'Graphics', tone: 'video' })
    expect(role({ kind: 'generate_image' })).toEqual({ label: 'Gen image', tone: 'image' })
    expect(role({ kind: 'generate_audio' })).toEqual({ label: 'Gen audio', tone: 'audio' })
    expect(role({ kind: 'post', platform: 'TikTok' })).toEqual({ label: 'Post · TikTok', tone: 'post' })
    expect(role({ kind: 'prompt' })).toEqual({ label: 'Note', tone: 'neutral' })
  })
})

describe('row bands', () => {
  it('lays a band behind every row in use and tints the post rows green', () => {
    expect(notebookRowBands(book.cells)).toEqual([
      { row: 0, tone: 'stage' },
      { row: 1, tone: 'stage' },
      { row: 2, tone: 'stage' },
      { row: 3, tone: 'post' },
    ])
  })
})
