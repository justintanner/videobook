import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type {
  NotebookCell,
  NotebookCellType,
  NotebookDocument,
  NotebookEdge,
  NotebookGridSlot,
} from 'videobook-engine'
import { NOTEBOOK_GRID_COLUMN_COUNT, NOTEBOOK_GRID_ROW_COUNT } from 'videobook-engine/notebook-grid'
import { BookManager } from '../../server/src/book-manager.js'
import { notebookDocumentsEqual, relayoutNotebookDocument } from '../../server/src/notebook-relayout.js'
import {
  arrangeNotebookRounds,
  notebookGeneratorPrimaryInputId,
} from '../../server/src/notebook-rounds-arrange.js'
import {
  isPostLikeCell,
  isRoundsGenerator,
  notebookRoundsModel,
  type RoundsDocument,
} from '../../server/src/notebook-rounds.js'
import { planNotebookArrangement } from '../../src/videobook/notebook-auto-arrange.js'

interface FixtureDocument {
  description: string
  cells: NotebookCell[]
  edges: NotebookEdge[]
}

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/notebook-layout')

function loadFixture(name: string): FixtureDocument {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, `${name}.json`), 'utf8')) as FixtureDocument
}

function asNotebookDocument(name: string, fixture: FixtureDocument): NotebookDocument {
  return {
    id: `fixture-${name}`,
    name,
    cells: fixture.cells,
    edges: fixture.edges,
    createdAt: '2026-12-01T00:00:00.000Z',
  }
}

function applyArrangement(doc: RoundsDocument<NotebookCell>): {
  rowCount: number
  cells: NotebookCell[]
  edges: readonly NotebookEdge[]
  slots: Map<string, NotebookGridSlot>
} {
  const arranged = arrangeNotebookRounds(doc)
  expect(arranged.ok).toBe(true)
  if (!arranged.ok) throw new Error(`overflow: ${arranged.requiredRows}`)
  const slots = new Map(arranged.slots.map(({ id, row, column }) => [id, { row, column }]))
  return {
    rowCount: arranged.rowCount,
    cells: doc.cells.map((cell) => ({ ...cell, slot: slots.get(cell.id) ?? cell.slot })),
    edges: doc.edges as readonly NotebookEdge[],
    slots,
  }
}

function expectStagesInRunOrder(model: ReturnType<typeof notebookRoundsModel>, slots: ReadonlyMap<string, NotebookGridSlot>): void {
  const byId = new Map(model.generators.map((stage) => [stage.generatorId, stage]))
  const active = new Set(model.generators.filter((stage) => stage.takes.length > 0).map((stage) => stage.generatorId))
  const queue = [...active]
  while (queue.length > 0) {
    for (const upstreamId of byId.get(queue.shift()!)?.upstreamGeneratorIds ?? []) {
      if (active.has(upstreamId)) continue
      active.add(upstreamId)
      queue.push(upstreamId)
    }
  }
  const reading = (id: string) => slots.get(id)!.row * NOTEBOOK_GRID_COLUMN_COUNT + slots.get(id)!.column
  for (const section of [true, false]) {
    const stages = [...model.generators]
      .filter((stage) => active.has(stage.generatorId) === section)
      .sort((left, right) => left.stageIndex - right.stageIndex)
    stages.slice(1).forEach((stage, index) => {
      const previous = stages[index]!
      expect(reading(stage.generatorId), `${stage.generatorId} ran after ${previous.generatorId} but reads before it`)
        .toBeGreaterThan(reading(previous.generatorId))
    })
  }
}

function assertLayoutInvariants(doc: RoundsDocument<NotebookCell>): ReturnType<typeof applyArrangement> {
  const arranged = applyArrangement(doc)
  expect(arranged.slots.size).toBe(doc.cells.length)
  expect(arranged.rowCount).toBeLessThanOrEqual(NOTEBOOK_GRID_ROW_COUNT)

  const occupied = new Set<string>()
  for (const cell of arranged.cells) {
    expect(cell.slot.row).toBeGreaterThanOrEqual(0)
    expect(cell.slot.row).toBeLessThan(NOTEBOOK_GRID_ROW_COUNT)
    expect(cell.slot.column).toBeGreaterThanOrEqual(0)
    expect(cell.slot.column).toBeLessThan(NOTEBOOK_GRID_COLUMN_COUNT)
    const key = `${cell.slot.row}:${cell.slot.column}`
    expect(occupied.has(key), `duplicate slot ${key} for cell ${cell.id}`).toBe(false)
    occupied.add(key)
  }

  const lastColumn = NOTEBOOK_GRID_COLUMN_COUNT - 1
  const model = notebookRoundsModel(arranged)
  expectStagesInRunOrder(model, arranged.slots)
  const sourceSet = new Set(model.sourceIds)
  const noteSet = new Set(model.noteIds)
  const stageOwnerByCell = new Map<string, string>()
  for (const stage of model.generators) {
    stageOwnerByCell.set(stage.generatorId, stage.generatorId)
    for (const take of stage.takes) stageOwnerByCell.set(take.takeId, stage.generatorId)
  }
  const postRows = new Set(arranged.cells.filter((cell) => isPostLikeCell(cell)).map((cell) => cell.slot.row))
  for (const cell of arranged.cells) {
    if (postRows.has(cell.slot.row)) {
      expect(isPostLikeCell(cell), `non-post ${cell.id} shares a post row`).toBe(true)
    }
  }
  for (const stage of model.generators) {
    const genSlot = arranged.slots.get(stage.generatorId)!
    for (const upstreamId of stage.upstreamGeneratorIds) {
      const upstreamSlot = arranged.slots.get(upstreamId)!
      expect(upstreamSlot.row).toBeLessThan(genSlot.row)
    }
    if (stage.takes.length > lastColumn) {
      expect(genSlot.column).toBe(0)
    } else {
      expect(genSlot.column + stage.takes.length).toBeLessThanOrEqual(lastColumn)
    }
    const perRow = lastColumn - genSlot.column
    stage.takes.forEach((take, index) => {
      expect(arranged.slots.get(take.takeId)).toEqual({
        row: genSlot.row + Math.floor(index / perRow),
        column: genSlot.column + 1 + (index % perRow),
      })
    })
    const members = new Set([stage.generatorId, ...stage.takes.map((take) => take.takeId)])
    const stageRows = new Set([...members].map((id) => arranged.slots.get(id)!.row))
    const stageColumns = [...members]
      .filter((id) => arranged.slots.get(id)!.row === genSlot.row)
      .map((id) => arranged.slots.get(id)!.column)
    const minCol = Math.min(...stageColumns)
    const maxCol = Math.max(...stageColumns)
    for (const cell of arranged.cells) {
      if (!stageRows.has(cell.slot.row) || members.has(cell.id)) continue
      expect(sourceSet.has(cell.id), `source ${cell.id} shares stage row of ${stage.generatorId}`).toBe(false)
      expect(noteSet.has(cell.id), `note ${cell.id} shares stage row of ${stage.generatorId}`).toBe(false)
      expect(cell.type, `timeline shares stage row of ${stage.generatorId}`).not.toBe('timeline')
      expect(isPostLikeCell(cell), `post ${cell.id} shares stage row of ${stage.generatorId}`).toBe(false)
      if (cell.slot.row === genSlot.row) {
        expect(
          cell.slot.column < minCol - 1 || cell.slot.column > maxCol + 1,
          `${cell.id} touches stage ${stage.generatorId} without a column gap`,
        ).toBe(true)
      }
    }
    const lastStageRow = Math.max(...stageRows)
    const finishes = model.finishesOf.get(stage.generatorId) ?? []
    const finishRows = finishes.map((id) => ({ id, row: arranged.slots.get(id)!.row }))
    for (const finish of finishRows) expect(finish.row).toBeGreaterThan(lastStageRow)
    const finishPostRows = finishRows.filter((finish) => isPostLikeCell(model.cellsById.get(finish.id)!)).map((finish) => finish.row)
    const stepRows = finishRows.filter((finish) => !isPostLikeCell(model.cellsById.get(finish.id)!)).map((finish) => finish.row)
    if (finishPostRows.length > 0 && stepRows.length > 0) {
      expect(Math.min(...finishPostRows)).toBeGreaterThan(Math.max(...stepRows))
    }
    if (stage.takes.length === 0 && (model.parents.get(stage.generatorId) ?? []).length <= 1) {
      const inputId = notebookGeneratorPrimaryInputId(arranged, model, stage.generatorId)
      const expectedColumn = inputId ? Math.min(arranged.slots.get(inputId)!.column, lastColumn) : 0
      expect(genSlot.column).toBe(expectedColumn)
    }
  }
  expect(stageOwnerByCell.size).toBeGreaterThanOrEqual(model.generators.length)

  const second = arrangeNotebookRounds(arranged)
  expect(second).toEqual({
    ok: true,
    rowCount: arranged.rowCount,
    slots: arranged.cells.map((cell) => ({ id: cell.id, ...cell.slot }))
      .filter((entry) => arranged.slots.has(entry.id))
      .sort((left, right) => {
        const order = [...arranged.slots.keys()]
        return order.indexOf(left.id) - order.indexOf(right.id)
      }),
  })

  const viaAutoArrange = planNotebookArrangement(asNotebookDocument('check', {
    description: 'check',
    cells: arranged.cells,
    edges: [...arranged.edges],
  }))
  expect(viaAutoArrange.ok).toBe(true)
  if (viaAutoArrange.ok) {
    expect(new Map(viaAutoArrange.slots.map(({ id, row, column }) => [id, { row, column }])))
      .toEqual(arranged.slots)
  }

  return arranged
}

function makeCell(id: string, type: NotebookCellType, extra: Partial<NotebookCell> = {}): NotebookCell {
  return { id, type, slot: { row: 0, column: 0 }, ...extra }
}

function makeEdge(source: string, target: string, targetInput: string): NotebookEdge {
  return { id: `${source}>${target}:${targetInput}`, source, target, targetInput }
}

describe('causal stage-per-row 8-column layout on real book snapshots', () => {
  it('arranges tiktok-th-2026-12-01 as wired stages: generators under their inputs, finishes under their take, the post below, the unrun stage last and notes at the bottom', () => {
    const fixture = loadFixture('tiktok-th-2026-12-01')
    const arranged = assertLayoutInvariants(fixture)
    const model = notebookRoundsModel(arranged)

    const sourceId = '01a22d82-b1d5-71d6-9171-7ee2341295c5'
    const trimId = '01a22f4f-b479-7745-b723-329acdfe3f66'
    const frameId = '01a22f7f-778c-73df-8da4-c3196f303afa'
    const charsheetId = '01a22f3d-d459-77fb-9b00-8b099e33abd7'
    const genImgId = '01a22f7f-c7ef-768e-a979-54d64c155176'
    const twistId = '01a22f80-dcd4-7588-9c9c-10b797b7d99a'
    const genVidId = '01a22f54-1f71-77dd-8bf4-ecbf4a317fe1'
    const take1Id = '01a22f55-8c28-7241-820e-3004400ec263'
    const take2Id = '01a22f83-8a3a-73d3-bccf-519f4e307cca'
    const take3Id = '01a22f9b-9f97-72eb-9cfd-c4b45784707b'
    const take4Id = '01a22ffb-8cb0-751c-aa48-8aa630c5caa8'
    const copyId = '01a23092-9de7-7117-b839-9b1e21028989'
    const subtitlesId = '01a2314c-41eb-714a-b5a3-e0dda5b9965f'
    const graphicsId = '01a2314e-bef5-76e8-8f0c-5712d9efffc1'
    const postId = '01a2314f-744d-753f-8bfb-1cfecc6b6c00'
    const pendingGenId = '01a22f40-6d60-72ac-8710-f99875629d4c'
    const summaryId = '01a22d82-b1d6-711f-8bbe-2fafc191d5a0'
    const note1Id = '01a22d82-b1d6-711f-8bbe-226b7008e8b2'

    expect(model.generators.map((stage) => ({
      id: stage.generatorId,
      stageIndex: stage.stageIndex,
      stageDepth: stage.stageDepth,
      upstream: stage.upstreamGeneratorIds,
    }))).toEqual([
      { id: genImgId, stageIndex: 0, stageDepth: 0, upstream: [] },
      { id: genVidId, stageIndex: 1, stageDepth: 1, upstream: [genImgId] },
      { id: pendingGenId, stageIndex: 2, stageDepth: 0, upstream: [] },
    ])

    expect(arranged.rowCount).toBe(7)
    expect(Object.fromEntries(arranged.slots)).toEqual({
      [sourceId]: { row: 0, column: 0 },
      [trimId]: { row: 0, column: 1 },
      [frameId]: { row: 0, column: 2 },
      [charsheetId]: { row: 0, column: 3 },
      [genImgId]: { row: 1, column: 2 },
      [twistId]: { row: 1, column: 3 },
      [genVidId]: { row: 2, column: 1 },
      [take1Id]: { row: 2, column: 2 },
      [take2Id]: { row: 2, column: 3 },
      [take3Id]: { row: 2, column: 4 },
      [take4Id]: { row: 2, column: 5 },
      [copyId]: { row: 3, column: 4 },
      [subtitlesId]: { row: 3, column: 5 },
      [graphicsId]: { row: 3, column: 6 },
      [postId]: { row: 4, column: 6 },
      [pendingGenId]: { row: 5, column: 0 },
      [summaryId]: { row: 6, column: 0 },
      [note1Id]: { row: 6, column: 1 },
    })

    const scrambled = {
      ...fixture,
      cells: [...fixture.cells].reverse().map((cell, index) => ({
        ...cell,
        slot: { row: 20 - Math.floor(index / 8), column: 7 - (index % 8) },
      })),
    }
    expect(applyArrangement(scrambled).slots).toEqual(arranged.slots)
  })

  it('arranges tiktok-th-2026-11-28 with 4 unbroken image takes, downstream video + finish, unused clips, and bottom notes', () => {
    const fixture = loadFixture('tiktok-th-2026-11-28')
    const arranged = assertLayoutInvariants(fixture)
    const model = notebookRoundsModel(arranged)

    const activeSource = fixture.cells.find((cell) => cell.inputs?.workflowRole === 'trending-video-3')!
    const trim = fixture.cells.find((cell) => cell.inputs?.mediaRole === 'cut-clip-output')!
    const frames = fixture.cells.filter((cell) => cell.inputs?.mediaRole === 'extract-frame-output')
    const charsheet = fixture.cells.find((cell) => cell.type === 'image' && !cell.inputs?.mediaRole)!
    const genImg = fixture.cells.find((cell) => cell.type === 'generate_image')!
    const genVid = fixture.cells.find((cell) => cell.type === 'generate_video')!
    const videoTake = fixture.cells.find((cell) => cell.inputs?.producerCellId === genVid.id)!
    const graphics = fixture.cells.find((cell) => cell.inputs?.sourceOperation === 'video_graphics')!
    const post = fixture.cells.find((cell) => cell.type === 'post')!
    const summary = fixture.cells.find((cell) => cell.inputs?.workflowRole === 'trending-summary')!

    expect(model.generators.map((stage) => stage.generatorId)).toEqual([genImg.id, genVid.id])
    expect(arranged.rowCount).toBe(8)

    expect(arranged.slots.get(activeSource.id)).toEqual({ row: 0, column: 0 })
    expect(arranged.slots.get(trim.id)).toEqual({ row: 0, column: 2 })
    expect(frames.map((frame) => arranged.slots.get(frame.id)!.row)).toEqual([0, 0])
    expect(arranged.slots.get(charsheet.id)).toEqual({ row: 0, column: 4 })

    expect(arranged.slots.get(genImg.id)).toEqual({ row: 1, column: 0 })
    const imageTakes = model.generators[0]!.takes.map((take) => take.takeId)
    expect(imageTakes).toHaveLength(4)
    imageTakes.forEach((id, index) => {
      expect(arranged.slots.get(id)).toEqual({ row: 1, column: index + 1 })
    })

    expect(arranged.slots.get(genVid.id)).toEqual({ row: 2, column: 2 })
    expect(arranged.slots.get(videoTake.id)).toEqual({ row: 2, column: 3 })
    expect(arranged.slots.get(graphics.id)).toEqual({ row: 3, column: 3 })
    expect(arranged.slots.get(post.id)).toEqual({ row: 4, column: 3 })

    const unusedClips = fixture.cells
      .filter((cell) => {
        const role = cell.inputs?.workflowRole
        return typeof role === 'string' && role.startsWith('trending-video-') && cell.id !== activeSource.id
      })
      .sort((left, right) => {
        const leftRank = Number(String(left.inputs?.workflowRole).split('-').pop())
        const rightRank = Number(String(right.inputs?.workflowRole).split('-').pop())
        return leftRank - rightRank
      })
    expect(unusedClips).toHaveLength(8)
    unusedClips.forEach((clip, index) => {
      expect(arranged.slots.get(clip.id)).toEqual({ row: 5, column: index })
    })

    expect(arranged.slots.get(summary.id)).toEqual({ row: 6, column: 0 })
    for (let rank = 1; rank <= 10; rank += 1) {
      const note = fixture.cells.find((cell) => cell.inputs?.workflowRole === `trending-notes-${rank}`)!
      expect(arranged.slots.get(note.id)).toEqual({
        row: 6 + Math.floor(rank / NOTEBOOK_GRID_COLUMN_COUNT),
        column: rank % NOTEBOOK_GRID_COLUMN_COUNT,
      })
    }
  })

  it('arranges loyk2 with all 6 video takes beside the generator under its trim, graphics under its take and the post below', () => {
    const fixture = loadFixture('loyk2')
    const arranged = assertLayoutInvariants(fixture)
    const model = notebookRoundsModel(arranged)

    const source = fixture.cells.find((cell) => cell.inputs?.sourceOperation === 'download_video')!
    const trim = fixture.cells.find((cell) => cell.inputs?.mediaRole === 'cut-clip-output')!
    const activeGen = fixture.cells.find((cell) => cell.type === 'generate_video' && cell.inputs?.state !== 'pending')!
    const pendingGen = fixture.cells.find((cell) => cell.type === 'generate_video' && cell.inputs?.state === 'pending')!
    const graphics = fixture.cells.find((cell) => cell.inputs?.sourceOperation === 'video_graphics')!
    const post = fixture.cells.find((cell) => cell.type === 'post')!

    expect(model.generators.map((stage) => stage.generatorId)).toEqual([activeGen.id, pendingGen.id])
    expect(arranged.rowCount).toBe(6)
    expect(arranged.slots.get(source.id)).toEqual({ row: 0, column: 0 })
    expect(arranged.slots.get(trim.id)).toEqual({ row: 0, column: 1 })
    expect(arranged.slots.get(activeGen.id)).toEqual({ row: 1, column: 1 })
    expect(model.generators[0]!.takes).toHaveLength(6)
    model.generators[0]!.takes.forEach((take, index) => {
      expect(arranged.slots.get(take.takeId)).toEqual({ row: 1, column: index + 2 })
    })
    const graphicsParent = model.parents.get(graphics.id)![0]!
    expect(arranged.slots.get(graphics.id)).toEqual({ row: 2, column: arranged.slots.get(graphicsParent)!.column })
    expect(arranged.slots.get(post.id)).toEqual({ row: 3, column: arranged.slots.get(graphics.id)!.column })
    expect(arranged.slots.get(pendingGen.id)).toEqual({ row: 4, column: 0 })
  })

  it('arranges toilet as sources, the generator with 4 takes, Subtitles -> Edit -> Graphics under the captioned take, and the post below', () => {
    const fixture = loadFixture('toilet')
    const arranged = assertLayoutInvariants(fixture)
    const model = notebookRoundsModel(arranged)

    const images = fixture.cells.filter((cell) => cell.type === 'image')
    const gen = fixture.cells.find((cell) => cell.type === 'generate_video')!
    const subtitles = fixture.cells.find((cell) => cell.inputs?.sourceOperation === 'caption_video')!
    const edit = fixture.cells.find((cell) => cell.inputs?.sourceOperation === 'auto_edit')!
    const graphics = fixture.cells.find((cell) => cell.inputs?.sourceOperation === 'video_graphics')!
    const post = fixture.cells.find((cell) => cell.type === 'post')!

    expect(arranged.rowCount).toBe(4)
    expect(images.map((image) => arranged.slots.get(image.id))).toEqual([
      { row: 0, column: 0 },
      { row: 0, column: 1 },
      { row: 0, column: 2 },
    ])
    expect(arranged.slots.get(gen.id)).toEqual({ row: 1, column: 0 })
    expect(model.generators[0]!.takes).toHaveLength(4)
    model.generators[0]!.takes.forEach((take, index) => {
      expect(arranged.slots.get(take.takeId)).toEqual({ row: 1, column: index + 1 })
    })
    const captioned = model.parents.get(subtitles.id)![0]!
    const column = arranged.slots.get(captioned)!.column
    expect(arranged.slots.get(subtitles.id)).toEqual({ row: 2, column })
    expect(arranged.slots.get(edit.id)).toEqual({ row: 2, column: column + 1 })
    expect(arranged.slots.get(graphics.id)).toEqual({ row: 2, column: column + 2 })
    expect(arranged.slots.get(post.id)).toEqual({ row: 3, column: column + 2 })
  })

  it('persists idempotent relayout_notebook through a real BookManager engine on the 12-01 snapshot', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'videobook-causal-layout-'))
    const books = new BookManager({
      libraryDir: join(rootDir, 'books'),
      objectPrefix: 'test-objects',
    })
    try {
      await books.ready()
      const created = await books.create('causal-relayout')
      expect(created.ok).toBe(true)
      if (!created.ok) return
      const managed = books.get(created.value.bookId)
      expect(managed.ok).toBe(true)
      if (!managed.ok) return
      const engine = managed.value.engine
      const initial = engine.notebooks.read(engine.notebooks.list()[0]!.id)
      expect(initial.ok).toBe(true)
      if (!initial.ok) return
      const fixture = loadFixture('tiktok-th-2026-12-01')
      const doc: NotebookDocument = {
        ...initial.value,
        cells: fixture.cells,
        edges: fixture.edges,
      }
      const first = relayoutNotebookDocument(engine, doc)
      const second = relayoutNotebookDocument(engine, first)
      expect(notebookDocumentsEqual(first, second)).toBe(true)
      const genImg = first.cells.find((cell) => cell.type === 'generate_image')!
      const genVid = first.cells.find((cell) => cell.id === '01a22f54-1f71-77dd-8bf4-ecbf4a317fe1')!
      expect(genImg.slot.row).toBeLessThan(genVid.slot.row)
      expect(genImg.slot.column).toBe(2)
      expect(genVid.slot.column).toBe(1)
    } finally {
      await books.close()
      await rm(rootDir, { recursive: true, force: true, maxRetries: 3 })
    }
  })
})

describe('causal DAG ordering and geometry edge cases', () => {
  it('orders multi-hop generator chains through intermediate derived frames strictly top-to-bottom', () => {
    const doc: RoundsDocument<NotebookCell> = {
      cells: [
        makeCell('src', 'image'),
        makeCell('gen-v2', 'generate_video', { prompt: 'final stage' }),
        makeCell('t-v2', 'video', { inputs: { producerCellId: 'gen-v2' } }),
        makeCell('gen-v1', 'generate_video', { prompt: 'middle stage' }),
        makeCell('t-v1', 'video', { inputs: { producerCellId: 'gen-v1' } }),
        makeCell('frame', 'image', { inputs: { sourceCellId: 't-v1', mediaRole: 'extract-frame-output' } }),
        makeCell('gen-img', 'generate_image', { prompt: 'first stage' }),
        makeCell('t-img', 'image', { inputs: { producerCellId: 'gen-img' } }),
        makeCell('sub', 'video', { inputs: { sourceCellId: 't-v2', sourceOperation: 'caption_video' } }),
        makeCell('post', 'post', { inputs: { post: { source: { cellId: 'sub' } } } }),
      ],
      edges: [
        makeEdge('src', 'gen-img', 'image'),
        makeEdge('gen-img', 't-img', 'media'),
        makeEdge('t-img', 'gen-v1', 'image'),
        makeEdge('gen-v1', 't-v1', 'media'),
        makeEdge('t-v1', 'frame', 'segment'),
        makeEdge('frame', 'gen-v2', 'image'),
        makeEdge('gen-v2', 't-v2', 'media'),
        makeEdge('t-v2', 'sub', 'subtitles'),
        makeEdge('sub', 'post', 'post'),
      ],
    }

    const arranged = assertLayoutInvariants(doc)
    const model = notebookRoundsModel(arranged)
    expect(model.generators.map((stage) => ({ id: stage.generatorId, depth: stage.stageDepth }))).toEqual([
      { id: 'gen-img', depth: 0 },
      { id: 'gen-v1', depth: 1 },
      { id: 'gen-v2', depth: 2 },
    ])
    expect(Object.fromEntries(arranged.slots)).toEqual({
      src: { row: 0, column: 0 },
      'gen-img': { row: 1, column: 0 },
      't-img': { row: 1, column: 1 },
      'gen-v1': { row: 2, column: 1 },
      't-v1': { row: 2, column: 2 },
      frame: { row: 3, column: 2 },
      'gen-v2': { row: 4, column: 2 },
      't-v2': { row: 4, column: 3 },
      sub: { row: 5, column: 3 },
      post: { row: 6, column: 3 },
    })
  })

  it('preserves upstream-before-downstream ordering via historical runInputs even after live edges are disconnected', () => {
    const doc: RoundsDocument<NotebookCell> = {
      cells: [
        makeCell('src', 'video', { outputArtifactId: 'art-src' }),
        makeCell('gen-vid', 'generate_video', { prompt: 'animate @video1' }),
        makeCell('01-take-early', 'video', {
          inputs: {
            producerCellId: 'gen-vid',
            runOrdinal: 1,
            runInputs: { video1: { cellId: 'src', artifactId: 'art-src' } },
          },
        }),
        makeCell('03-take-late', 'video', {
          inputs: {
            producerCellId: 'gen-vid',
            runOrdinal: 2,
            runInputs: {
              video1: { cellId: 'src', artifactId: 'art-src' },
              image1: { cellId: '02-img-take', artifactId: 'art-img-take' },
            },
          },
        }),
        makeCell('gen-img', 'generate_image', { prompt: 'twist still' }),
        makeCell('02-img-take', 'image', {
          outputArtifactId: 'art-img-take',
          inputs: { producerCellId: 'gen-img', runOrdinal: 1 },
        }),
      ],
      edges: [
        makeEdge('src', 'gen-vid', 'video'),
        makeEdge('gen-img', '02-img-take', 'media'),
        makeEdge('gen-vid', '01-take-early', 'media'),
        makeEdge('gen-vid', '03-take-late', 'media'),
      ],
    }

    const arranged = assertLayoutInvariants(doc)
    const model = notebookRoundsModel(arranged)
    expect(model.generators.map((stage) => stage.generatorId)).toEqual(['gen-img', 'gen-vid'])
    expect(arranged.slots.get('gen-img')!.row).toBeLessThan(arranged.slots.get('gen-vid')!.row)
  })

  it('places a finish shared by two stages below the later stage and keeps branching finishes collision-free', () => {
    const doc: RoundsDocument<NotebookCell> = {
      cells: [
        makeCell('gen-1', 'generate_video', { prompt: 'clip 1' }),
        makeCell('01-t1', 'video', { inputs: { producerCellId: 'gen-1' } }),
        makeCell('gen-2', 'generate_video', { prompt: 'clip 2' }),
        makeCell('02-t2', 'video', { inputs: { producerCellId: 'gen-2' } }),
        makeCell('concat', 'concat'),
        makeCell('gfx-a', 'video', { inputs: { sourceCellId: 'concat', sourceOperation: 'video_graphics' } }),
        makeCell('post-a', 'post', { inputs: { post: { source: { cellId: 'gfx-a' } } } }),
        makeCell('gfx-b', 'video', { inputs: { sourceCellId: 'concat', sourceOperation: 'video_graphics' } }),
      ],
      edges: [
        makeEdge('gen-1', '01-t1', 'media'),
        makeEdge('gen-2', '02-t2', 'media'),
        makeEdge('01-t1', 'concat', 'video'),
        makeEdge('02-t2', 'concat', 'video_2'),
        makeEdge('concat', 'gfx-a', 'graphics'),
        makeEdge('gfx-a', 'post-a', 'post'),
        makeEdge('concat', 'gfx-b', 'graphics'),
      ],
    }

    const arranged = assertLayoutInvariants(doc)
    expect(arranged.slots.get('gen-1')).toEqual({ row: 0, column: 0 })
    expect(arranged.slots.get('gen-2')).toEqual({ row: 1, column: 0 })
    expect(arranged.slots.get('concat')).toEqual({ row: 2, column: 1 })
    expect(arranged.slots.get('gfx-a')).toEqual({ row: 2, column: 2 })
    expect(arranged.slots.get('gfx-b')).toEqual({ row: 3, column: 2 })
    expect(arranged.slots.get('post-a')).toEqual({ row: 4, column: 2 })
  })

  it('keeps the generator under its input as takes grow past 7, wraps takes from column 2, and keeps Notes above Timeline rows', () => {
    const baseCells: NotebookCell[] = [
      makeCell('src', 'image'),
      makeCell('gen', 'generate_video', { prompt: 'run' }),
      makeCell('note-summary', 'prompt', { inputs: { workflowRole: 'trending-summary' } }),
      makeCell('note-1', 'prompt', { inputs: { workflowRole: 'trending-notes-1' } }),
      makeCell('note-free', 'prompt', { slot: { row: 9, column: 2 } }),
      makeCell('tl-1', 'timeline', { slot: { row: 0, column: 0 } }),
      makeCell('tl-2', 'timeline', { slot: { row: 3, column: 0 } }),
    ]
    const baseEdges: NotebookEdge[] = [makeEdge('src', 'gen', 'image')]

    const takes: NotebookCell[] = []
    const takeEdges: NotebookEdge[] = []
    for (let index = 1; index <= 10; index += 1) {
      const id = `take-${String(index).padStart(2, '0')}`
      takes.push(makeCell(id, 'video', { inputs: { producerCellId: 'gen', runOrdinal: index } }))
      takeEdges.push(makeEdge('gen', id, 'media'))
      const arranged = assertLayoutInvariants({
        cells: [...baseCells, ...takes],
        edges: [...baseEdges, ...takeEdges],
      })
      expect(arranged.slots.get('gen')).toEqual({ row: 1, column: 0 })
      const expectedStageRows = Math.ceil(index / (NOTEBOOK_GRID_COLUMN_COUNT - 1))
      expect(arranged.slots.get('note-summary')).toEqual({ row: 1 + expectedStageRows, column: 0 })
      expect(arranged.slots.get('note-1')).toEqual({ row: 1 + expectedStageRows, column: 1 })
      expect(arranged.slots.get('note-free')).toEqual({ row: 1 + expectedStageRows, column: 2 })
      expect(arranged.slots.get('tl-1')).toEqual({ row: 2 + expectedStageRows, column: 0 })
      expect(arranged.slots.get('tl-2')).toEqual({ row: 3 + expectedStageRows, column: 0 })
    }
  })

  it('handles a cyclic generator graph deterministically with zero overlaps or dropped cells', () => {
    const doc: RoundsDocument<NotebookCell> = {
      cells: [
        makeCell('gen-a', 'generate_image'),
        makeCell('01-ta', 'image', { inputs: { producerCellId: 'gen-a' } }),
        makeCell('gen-b', 'generate_video'),
        makeCell('02-tb', 'video', { inputs: { producerCellId: 'gen-b' } }),
      ],
      edges: [
        makeEdge('gen-a', '01-ta', 'media'),
        makeEdge('01-ta', 'gen-b', 'image'),
        makeEdge('gen-b', '02-tb', 'media'),
        makeEdge('02-tb', 'gen-a', 'video'),
      ],
    }

    const arranged = applyArrangement(doc)
    expect(arranged.slots.size).toBe(4)
    expect(arranged.slots.get('gen-a')).toEqual({ row: 0, column: 0 })
    expect(arranged.slots.get('01-ta')).toEqual({ row: 0, column: 1 })
    expect(arranged.slots.get('gen-b')).toEqual({ row: 1, column: 1 })
    expect(arranged.slots.get('02-tb')).toEqual({ row: 1, column: 2 })
    expect(applyArrangement(arranged).slots).toEqual(arranged.slots)
    expect(isRoundsGenerator(doc.cells[0]!)).toBe(true)
  })

  it('groups multi-way link groups together on the icecream multi-branch topology in the order they ran', () => {
    const doc: RoundsDocument<NotebookCell> = {
      cells: [
        makeCell('01-src', 'video', { inputs: { sourceOperation: 'download_video' } }),
        makeCell('02-clean', 'video', { inputs: { sourceOperation: 'remove_video_graphics', sourceCellId: '01-src' } }),
        makeCell('03-frame-clean', 'image', { inputs: { mediaRole: 'extract-frame-output', sourceCellId: '02-clean' } }),
        makeCell('04-trim', 'video', { inputs: { mediaRole: 'cut-clip-output', sourceCellId: '01-src' } }),
        makeCell('05-frame-1', 'image', { inputs: { mediaRole: 'extract-frame-output', sourceCellId: '01-src' } }),
        makeCell('06-frame-2', 'image', { inputs: { mediaRole: 'extract-frame-output', sourceCellId: '01-src' } }),
        makeCell('07-man', 'image'),
        makeCell('08-gen-img1', 'generate_image', { prompt: 'replace woman' }),
        makeCell('09-take-img1', 'image', { inputs: { producerCellId: '08-gen-img1', mediaRole: 'generate-image-output' } }),
        makeCell('10-gen-img2', 'generate_image', { prompt: 'shop composition' }),
        makeCell('11-take-img2', 'image', { inputs: { producerCellId: '10-gen-img2', mediaRole: 'generate-image-output' } }),
        makeCell('12-gen-vid1', 'generate_video', { prompt: 'replays motion' }),
        makeCell('13-take-vid1', 'video', { inputs: { producerCellId: '12-gen-vid1', mediaRole: 'generate-video-output' } }),
        makeCell('14-gen-vid2', 'generate_video', { prompt: 'replace with man' }),
        makeCell('15-take-vid2', 'video', { inputs: { producerCellId: '14-gen-vid2', mediaRole: 'generate-video-output' } }),
      ],
      edges: [
        makeEdge('01-src', '04-trim', 'segment'),
        makeEdge('07-man', '08-gen-img1', 'image'),
        makeEdge('05-frame-1', '08-gen-img1', 'image_2'),
        makeEdge('06-frame-2', '08-gen-img1', 'image_3'),
        makeEdge('03-frame-clean', '08-gen-img1', 'image_4'),
        makeEdge('08-gen-img1', '09-take-img1', 'media'),
        makeEdge('09-take-img1', '10-gen-img2', 'image'),
        makeEdge('10-gen-img2', '11-take-img2', 'media'),
        makeEdge('11-take-img2', '12-gen-vid1', 'image'),
        makeEdge('02-clean', '12-gen-vid1', 'video'),
        makeEdge('12-gen-vid1', '13-take-vid1', 'media'),
        makeEdge('04-trim', '14-gen-vid2', 'video'),
        makeEdge('07-man', '14-gen-vid2', 'image'),
        makeEdge('14-gen-vid2', '15-take-vid2', 'media'),
      ],
    }

    const arranged = assertLayoutInvariants(doc)
    expect(arranged.rowCount).toBe(5)
    expect(Object.fromEntries(arranged.slots)).toEqual({
      '01-src': { row: 0, column: 0 },
      '02-clean': { row: 0, column: 1 },
      '03-frame-clean': { row: 0, column: 2 },
      '05-frame-1': { row: 0, column: 3 },
      '06-frame-2': { row: 0, column: 4 },
      '07-man': { row: 0, column: 5 },
      '04-trim': { row: 0, column: 6 },
      '08-gen-img1': { row: 1, column: 2 },
      '09-take-img1': { row: 1, column: 3 },
      '10-gen-img2': { row: 2, column: 2 },
      '11-take-img2': { row: 2, column: 3 },
      '12-gen-vid1': { row: 3, column: 2 },
      '13-take-vid1': { row: 3, column: 3 },
      '14-gen-vid2': { row: 4, column: 5 },
      '15-take-vid2': { row: 4, column: 6 },
    })

    const scrambled = {
      ...doc,
      cells: [...doc.cells].reverse().map((item, index) => ({
        ...item,
        slot: { row: 12 - Math.floor(index / 8), column: 7 - (index % 8) },
      })),
    }
    expect(applyArrangement(scrambled).slots).toEqual(arranged.slots)
  })

  it('packs parallel branches with finishes and posts on shared stage/post rows and keeps multi-parent concats contiguous', () => {
    const doc: RoundsDocument<NotebookCell> = {
      cells: [
        makeCell('a1', 'image'),
        makeCell('a2', 'image'),
        makeCell('b1', 'image'),
        makeCell('b2', 'image'),
        makeCell('gen-a1', 'generate_image'),
        makeCell('take-1-a1', 'image', { inputs: { producerCellId: 'gen-a1' } }),
        makeCell('gen-a2', 'generate_video'),
        makeCell('take-3-a2', 'video', { inputs: { producerCellId: 'gen-a2' } }),
        makeCell('sub-a', 'video', { inputs: { sourceCellId: 'take-3-a2', sourceOperation: 'caption_video' } }),
        makeCell('post-a', 'post', { inputs: { post: { source: { cellId: 'sub-a' } } } }),
        makeCell('gen-b', 'generate_video'),
        makeCell('take-2-b', 'video', { inputs: { producerCellId: 'gen-b' } }),
        makeCell('sub-b', 'video', { inputs: { sourceCellId: 'take-2-b', sourceOperation: 'caption_video' } }),
        makeCell('post-b', 'post', { inputs: { post: { source: { cellId: 'sub-b' } } } }),
        makeCell('v1', 'video'),
        makeCell('v2', 'video'),
        makeCell('v3', 'video'),
        makeCell('v4', 'video'),
        makeCell('cat1', 'concat'),
        makeCell('cat2', 'concat'),
      ],
      edges: [
        makeEdge('a1', 'gen-a1', 'image'),
        makeEdge('a2', 'gen-a1', 'image_2'),
        makeEdge('gen-a1', 'take-1-a1', 'media'),
        makeEdge('take-1-a1', 'gen-a2', 'image'),
        makeEdge('gen-a2', 'take-3-a2', 'media'),
        makeEdge('take-3-a2', 'sub-a', 'subtitles'),
        makeEdge('sub-a', 'post-a', 'post'),
        makeEdge('b1', 'gen-b', 'image'),
        makeEdge('b2', 'gen-b', 'image_2'),
        makeEdge('gen-b', 'take-2-b', 'media'),
        makeEdge('take-2-b', 'sub-b', 'subtitles'),
        makeEdge('sub-b', 'post-b', 'post'),
        makeEdge('v1', 'cat1', 'video'),
        makeEdge('v3', 'cat1', 'video_2'),
        makeEdge('v2', 'cat2', 'video'),
        makeEdge('v4', 'cat2', 'video_2'),
      ],
    }

    const arranged = assertLayoutInvariants(doc)
    expect(arranged.slots.get('gen-a1')!.row).toBe(1)
    expect(arranged.slots.get('gen-b')!.row).toBe(1)
    expect(arranged.slots.get('gen-b')!.column).toBeGreaterThan(arranged.slots.get('take-1-a1')!.column)
    expect(arranged.slots.get('gen-a2')!.row).toBeGreaterThan(arranged.slots.get('gen-b')!.row)
    expect(arranged.slots.get('post-a')!.row).toBe(arranged.slots.get('post-b')!.row)
    expect(arranged.slots.get('cat1')!.row).toBe(arranged.slots.get('v1')!.row + 1)
    expect(arranged.slots.get('v3')!.row).toBe(arranged.slots.get('v1')!.row)
    expect(Math.abs(arranged.slots.get('v1')!.column - arranged.slots.get('v3')!.column)).toBe(1)
    expect(arranged.slots.get('cat1')!.column).toBe(arranged.slots.get('v1')!.column)
  })

  it('groups disjoint multi-way source sets onto contiguous blocks even past 10 sources across a row wrap', () => {
    const sources = Array.from({ length: 12 }, (_, index) =>
      makeCell(`s${String(index + 1).padStart(2, '0')}`, index % 2 === 0 ? 'video' : 'image'))
    const doc: RoundsDocument<NotebookCell> = {
      cells: [
        ...sources,
        makeCell('gen-1', 'generate_video'),
        makeCell('take-1', 'video', { inputs: { producerCellId: 'gen-1' } }),
        makeCell('gen-2', 'generate_video'),
        makeCell('take-2', 'video', { inputs: { producerCellId: 'gen-2' } }),
        makeCell('gen-3', 'generate_video'),
        makeCell('take-3', 'video', { inputs: { producerCellId: 'gen-3' } }),
      ],
      edges: [
        makeEdge('s01', 'gen-1', 'video'),
        makeEdge('s06', 'gen-1', 'image'),
        makeEdge('s11', 'gen-1', 'image_2'),
        makeEdge('gen-1', 'take-1', 'media'),
        makeEdge('s02', 'gen-2', 'video'),
        makeEdge('s07', 'gen-2', 'image'),
        makeEdge('s12', 'gen-2', 'image_2'),
        makeEdge('gen-2', 'take-2', 'media'),
        makeEdge('s03', 'gen-3', 'video'),
        makeEdge('s08', 'gen-3', 'image'),
        makeEdge('s09', 'gen-3', 'image_2'),
        makeEdge('gen-3', 'take-3', 'media'),
      ],
    }

    const arranged = assertLayoutInvariants(doc)
    const connected = (ids: readonly string[]): boolean => {
      const keys = new Set(ids.map((id) => {
        const slot = arranged.slots.get(id)!
        return `${slot.row}:${slot.column}`
      }))
      const [first] = keys
      const seen = new Set([first!])
      const queue = [first!]
      while (queue.length > 0) {
        const [row, column] = queue.pop()!.split(':').map(Number)
        for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const next = `${row! + dr}:${column! + dc}`
          if (keys.has(next) && !seen.has(next)) {
            seen.add(next)
            queue.push(next)
          }
        }
      }
      return seen.size === keys.size
    }
    expect(connected(['s01', 's06', 's11'])).toBe(true)
    expect(connected(['s02', 's07', 's12'])).toBe(true)
    expect(connected(['s03', 's08', 's09'])).toBe(true)
  })
})
