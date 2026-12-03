import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  resolveGeneratedVideoArtifact,
  resolveNotebookCellArtifactId,
  type NotebookDocument,
} from 'videobook-engine'
import { BookManager } from '../../server/src/book-manager.js'
import { scopedBookEngine, withBookContext } from '../../server/src/book-context.js'
import {
  collapseLegacyExtractPairs,
  migrateLegacyExtractFrameCells,
  allocateGenerateImageResult,
  allocateGenerateVideoResult,
  ensureGenerateAudioOutput,
  ensureGenerateImageOutput,
  ensureGenerateVideoOutput,
  findGenerateAudioOutput,
  findGenerateImageOutput,
  findGenerateVideoOutput,
  listGenerateImageOutputs,
} from '../../server/src/notebook-cell-outputs.js'
import {
  notebookDocumentsEqual,
  relayoutNotebookDocument,
} from '../../server/src/notebook-relayout.js'
import { executeRelayoutNotebook } from '../../server/src/jobs/relayout-notebook.js'
import {
  notebookCellFingerprint,
  notebookCellIsStale,
  reconcileGenerationMediaOutputs,
  registerRunNotebookJob,
  runNotebookCell,
} from '../../server/src/jobs/run-notebook.js'
import {
  queue,
  setEngineRoot,
  stopBookQueue,
} from '../../server/src/queue.js'
import { videobookDomainDefs } from '../../server/src/tools/videobook-domain.js'
import type { ToolDef } from '../../server/src/tools/tool-def.js'
import { planNotebookArrangement } from '../../src/videobook/notebook-auto-arrange.js'

function resultJson(result: Awaited<ReturnType<ToolDef['handler']>>): unknown {
  expect(result.isError, result.content[0]?.text).toBeUndefined()
  return JSON.parse(result.content[0]!.text) as unknown
}

function value<T>(
  result: { ok: true; value: T } | { ok: false; error: { message: string } },
): T {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

describe('rounds canvas placement', () => {
  let rootDir: string
  let books: BookManager

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-directional-'))
    books = new BookManager({
      libraryDir: join(rootDir, 'books'),
      objectPrefix: 'test-objects',
    })
    await books.ready()
  })

  afterEach(async () => {
    await books.close()
    await rm(rootDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })

  it('opens the generator lane between source videos and images with make_room', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'lane-make-room',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const invoke = async (name: string, args: Record<string, unknown>) =>
      await withBookContext(
        { bookId: created.bookId, engine },
        () => byName.get(name)!.handler({ book_id: created.bookId, ...args }),
      )
    const notebookId = engine.notebooks.list()[0]!.id
    const source = engine.notebooks.createCell({ type: 'video', label: 'source', slot: { row: 0, column: 0 } })
    const frames = [0, 1].map((column) => engine.notebooks.createCell({
      type: 'image',
      label: `frame-${column}`,
      slot: { row: 1, column },
    }))
    const timeline = engine.notebooks.createCell({ type: 'timeline', label: 'timeline', slot: { row: 2, column: 0 } })
    const generated = engine.notebooks.createCell({
      type: 'video',
      label: 'generated',
      slot: { row: 3, column: 0 },
      inputs: { mediaRole: 'generate-video-output', producerCellId: source.id },
    })
    const before = value(engine.notebooks.read(notebookId))
    value(await engine.notebooks.write({ ...before, cells: [source, ...frames, timeline, generated], edges: [] }))

    const occupied = await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      cell: { type: 'generate_video', slot: { row: 1, column: 0 }, prompt: '' },
    })
    expect(occupied.isError).toBe(true)

    const tile = resultJson(await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      make_room: true,
      cell: { type: 'generate_video', slot: { row: 1, column: 0 }, prompt: '' },
    })) as { id: string, address: string }
    expect(tile.address).toBe('@b1')
    const after = value(engine.notebooks.read(notebookId))
    const slotOf = (id: string) => after.cells.find((cell) => cell.id === id)?.slot
    expect(slotOf(tile.id)).toEqual({ row: 1, column: 0 })
    expect(slotOf(source.id)).toEqual({ row: 0, column: 0 })
    expect(frames.map((frame) => slotOf(frame.id))).toEqual([{ row: 3, column: 0 }, { row: 3, column: 1 }])
    expect(slotOf(timeline.id)).toEqual({ row: 2, column: 0 })
    expect(slotOf(generated.id)).toEqual({ row: 4, column: 0 })

    const free = resultJson(await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      make_room: true,
      cell: { type: 'generate_image', slot: { row: 1, column: 1 }, prompt: '' },
    })) as { address: string }
    expect(free.address).toBe('@b2')
    const opened = value(engine.notebooks.read(notebookId))
    const openedSlot = (id: string) => opened.cells.find((cell) => cell.id === id)?.slot
    expect(openedSlot(tile.id)).toEqual({ row: 3, column: 0 })
    expect(frames.map((frame) => openedSlot(frame.id))).toEqual([{ row: 4, column: 0 }, { row: 4, column: 1 }])
    expect(openedSlot(timeline.id)).toEqual({ row: 2, column: 0 })

    const timelineRow = await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      make_room: true,
      cell: { type: 'image', slot: { row: 2, column: 3 } },
    })
    expect(timelineRow.isError).toBe(true)
    expect(timelineRow.content[0]?.text).toContain('Timeline row')
  })

  it('allocates generate_video takes beside their generator in run order', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'directional-video',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine

    const invoke = async (name: string, args: Record<string, unknown>) => {
      const def = byName.get(name)
      if (!def) throw new Error(`Missing ${name}`)
      return await withBookContext(
        { bookId: created.bookId, engine },
        () => def.handler({ book_id: created.bookId, ...args }),
      )
    }

    const notebooks = resultJson(await invoke('list_notebooks', {})) as Array<{
      id: string
    }>
    const notebookId = notebooks[0]!.id
    for (const cell of [
      { type: 'video', slot: { row: 0, column: 0 } },
      { type: 'image', slot: { row: 2, column: 0 } },
    ]) {
      resultJson(await invoke('create_notebook_cell', { notebook_id: notebookId, cell }))
    }
    const generated = resultJson(await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      cell: {
        type: 'generate_video',
        label: 'gen-video',
        slot: { row: 1, column: 3 },
        prompt: 'a cat walks',
      },
    })) as {
      id: string
      output_cell?: unknown
      output_edge?: unknown
    }

    expect(generated.output_cell).toBeUndefined()
    expect(generated.output_edge).toBeUndefined()
    const createdNotebook = value(engine.notebooks.read(notebookId))
    const allocated = allocateGenerateVideoResult(
      engine,
      createdNotebook,
      generated.id,
      { runId: 'run-video-1', acceptedAt: '2026-08-22T00:00:00.000Z' },
    )
    expect(allocated.outputCell).toMatchObject({
      type: 'video',
      slot: { row: 1, column: 4 },
      inputs: {
        mediaRole: 'generate-video-output',
        producerCellId: generated.id,
      },
    })
    expect(allocated.outputEdge).toMatchObject({
      source: generated.id,
      target: allocated.outputCell.id,
      targetInput: 'media',
    })
    const second = allocateGenerateVideoResult(
      engine,
      allocated.document,
      generated.id,
      { runId: 'run-video-2', acceptedAt: '2026-08-22T00:00:01.000Z' },
    )
    expect(second.outputCell.slot).toEqual({ row: 1, column: 5 })
    expect(second.document.cells.find((cell) => cell.type === 'image')?.slot).toEqual({ row: 2, column: 0 })

    const tile = createdNotebook.cells.find((cell) => cell.id === generated.id)!
    expect(tile.outputArtifactId).toBeUndefined()
    expect(tile.slot).toEqual({ row: 1, column: 3 })
  })

  it('resolves generated video from output cell and legacy inline artifact', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'resolver-book',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const notebook = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
    const legacyArtifact = value(await engine.artifacts.create({
      kind: 'video',
      label: 'legacy-video',
    }))
    const newArtifact = value(await engine.artifacts.create({
      kind: 'video',
      label: 'new-video',
    }))

    const legacyTile = engine.notebooks.createCell({
      type: 'generate_video',
      slot: { row: 0, column: 0 },
      prompt: 'legacy',
      outputArtifactId: legacyArtifact.artifactId,
    })
    const newTile = engine.notebooks.createCell({
      type: 'generate_video',
      slot: { row: 2, column: 0 },
      prompt: 'new style',
    })
    const outputCell = engine.notebooks.createCell({
      type: 'video',
      slot: { row: 3, column: 0 },
      outputArtifactId: newArtifact.artifactId,
      inputs: {
        mediaRole: 'generate-video-output',
        producerCellId: newTile.id,
      },
    })
    const document: NotebookDocument = {
      ...notebook,
      cells: [legacyTile, newTile, outputCell],
      edges: [
        engine.notebooks.createEdge({
          source: newTile.id,
          target: outputCell.id,
          targetInput: 'media',
        }),
      ],
    }
    value(await engine.notebooks.write(document))

    const reloaded = value(engine.notebooks.read(notebook.id))
    const legacy = reloaded.cells.find((cell) => cell.id === legacyTile.id)!
    const modern = reloaded.cells.find((cell) => cell.id === newTile.id)!
    expect(resolveGeneratedVideoArtifact(reloaded, legacy)).toBe(
      legacyArtifact.artifactId,
    )
    expect(resolveGeneratedVideoArtifact(reloaded, modern)).toBe(
      newArtifact.artifactId,
    )
    expect(modern.outputArtifactId).toBeUndefined()
  })

  it('relayouts a bam-shaped notebook into rounds idempotently', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'bam-shaped',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const notebook = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
    const images = [0, 1, 2, 3].map((column) =>
      engine.notebooks.createCell({
        type: 'image',
        label: `img-${column}`,
        slot: { row: 0, column },
      }))
    const videoArtifacts = await Promise.all(
      [0, 1, 2, 3, 4].map(async (index) =>
        value(await engine.artifacts.create({
          kind: 'video',
          label: `video-${index}`,
        }))),
    )
    const generateSlots = [
      { row: 1, column: 0 },
      { row: 1, column: 7 },
      { row: 2, column: 0 },
      { row: 2, column: 1 },
      { row: 3, column: 3 },
    ]
    const generateVideos = generateSlots.map((slot, index) =>
      engine.notebooks.createCell({
        type: 'generate_video',
        label: `gen-${index}`,
        slot,
        prompt: `video ${index}`,
        outputArtifactId: videoArtifacts[index]!.artifactId,
      }))
    const extractA = engine.notebooks.createCell({
      type: 'image',
      label: 'frame-a',
      slot: { row: 0, column: 4 },
      inputs: { mediaRole: 'extract-frame-output', frameMode: 'first' },
    })
    const extractB = engine.notebooks.createCell({
      type: 'image',
      label: 'frame-b',
      slot: { row: 2, column: 2 },
      inputs: { mediaRole: 'extract-frame-output', frameMode: 'first' },
    })
    const source = engine.notebooks.createCell({
      type: 'video',
      label: 'source',
      slot: { row: 5, column: 6 },
      inputs: { sourceOperation: 'download_video' },
    })

    const edges = [
      ...generateVideos.flatMap((tile, index) =>
        index < 3
          ? images.slice(0, 3).map((image, imageIndex) =>
            engine.notebooks.createEdge({
              source: image.id,
              target: tile.id,
              targetInput: `image${imageIndex + 1}`,
            }))
          : []),
      engine.notebooks.createEdge({
        source: generateVideos[2]!.id,
        target: extractA.id,
        targetInput: 'segment',
      }),
      engine.notebooks.createEdge({
        source: generateVideos[3]!.id,
        target: extractB.id,
        targetInput: 'segment',
      }),
    ]

    const originalEdgeCount = edges.length
    value(await engine.notebooks.write({
      ...notebook,
      cells: [
        ...images,
        ...generateVideos,
        extractA,
        extractB,
        source,
      ],
      edges,
    }))

    const first = await executeRelayoutNotebook(engine, {
      type: 'relayout_notebook',
      bookId: created.bookId,
      notebookId: notebook.id,
    })
    expect(first.changed).toBe(true)

    const after = value(engine.notebooks.read(notebook.id))
    const slotOf = (id: string) => after.cells.find((cell) => cell.id === id)?.slot
    expect(images.slice(0, 3).map((image) => slotOf(image.id))).toEqual([0, 1, 2].map((column) => ({ row: 0, column })))
    expect(generateVideos.map((tile) => slotOf(tile.id)))
      .toEqual([1, 2, 3, 5, 7].map((row) => ({ row, column: 0 })))
    expect(slotOf(extractA.id)).toEqual({ row: 4, column: 0 })
    expect(slotOf(extractB.id)).toEqual({ row: 6, column: 0 })
    for (const tile of generateVideos) {
      const output = findGenerateVideoOutput(after, tile.id)
      expect(output).not.toBeNull()
      const tileSlot = slotOf(tile.id)!
      expect(output!.outputCell.slot).toEqual({ row: tileSlot.row, column: tileSlot.column + 1 })
      expect(output!.outputCell.outputArtifactId).toBeTruthy()
      expect(after.cells.find((cell) => cell.id === tile.id)?.outputArtifactId).toBeUndefined()
    }
    expect([images[3]!, source].every((cell) => slotOf(cell.id)!.row === 8)).toBe(true)
    expect(after.edges.length).toBe(originalEdgeCount + 5)
    const clean = planNotebookArrangement(after)
    expect(clean.ok && new Map(clean.slots.map(({ id, row, column }) => [id, { row, column }])))
      .toEqual(new Map(after.cells.map((cell) => [cell.id, cell.slot])))

    const secondDoc = relayoutNotebookDocument(engine, after)
    expect(notebookDocumentsEqual(after, secondDoc)).toBe(true)

    const second = await executeRelayoutNotebook(engine, {
      type: 'relayout_notebook',
      bookId: created.bookId,
      notebookId: notebook.id,
    })
    expect(second.changed).toBe(false)
    expect(second.cell_count).toBe(after.cells.length)
    expect(second.edge_count).toBe(after.edges.length)
  })

  it('relays the hand-tuned bam notebook out exactly as Clean arranges it', async () => {
    const fixture = JSON.parse(readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        'fixtures/bam-canvas-default.json',
      ),
      'utf8',
    )) as {
      cells: NotebookDocument['cells']
      edges: NotebookDocument['edges']
    }
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'bam-golden',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const notebook = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
    const document = {
      ...notebook,
      cells: fixture.cells.map((cell) =>
        (cell.type as string) === 'extract_frame'
          ? { ...cell, type: 'image' as const, operation: 'extract_frame' }
          : cell),
      edges: fixture.edges,
    }

    const relaid = relayoutNotebookDocument(
      engine,
      migrateLegacyExtractFrameCells(collapseLegacyExtractPairs(document)),
    )
    expect(relaid.cells.some((cell) =>
      cell.operation === 'extract_frame')).toBe(false)
    expect(relaid.cells.filter((cell) =>
      cell.inputs?.mediaRole === 'extract-frame-output')).toHaveLength(2)
    expect(relaid.cells.filter((cell) => cell.type === 'image')).toHaveLength(6)
    for (const generator of relaid.cells.filter((cell) => cell.type === 'generate_video')) {
      const output = findGenerateVideoOutput(relaid, generator.id)
      expect(output?.outputCell.slot).toEqual({ row: generator.slot.row, column: generator.slot.column + 1 })
    }
    expect(planNotebookArrangement(relaid)).toMatchObject({ ok: true })
    const clean = planNotebookArrangement(relaid)
    expect(clean.ok && new Map(clean.slots.map(({ id, row, column }) => [id, { row, column }])))
      .toEqual(new Map(relaid.cells.map((cell) => [cell.id, cell.slot])))

    const again = relayoutNotebookDocument(engine, relaid)
    expect(notebookDocumentsEqual(relaid, again)).toBe(true)
  })

  it('does not treat completed generate_video with output-cell artifact as stale', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'stale-check',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const notebook = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
    const artifact = value(await engine.artifacts.create({
      kind: 'video',
      label: 'completed-output',
    }))
    const tile = engine.notebooks.createCell({
      type: 'generate_video',
      slot: { row: 0, column: 0 },
      prompt: 'a cat walks',
      tool: 'generate_video',
      provider: 'kie',
      model: 'GeminiOmniVideoRequestSchema',
      operation: 'image_to_video',
    })
    const outputCell = engine.notebooks.createCell({
      type: 'video',
      slot: { row: 1, column: 0 },
      outputArtifactId: artifact.artifactId,
      inputs: {
        mediaRole: 'generate-video-output',
        producerCellId: tile.id,
        state: 'completed',
      },
    })
    const draft: NotebookDocument = {
      ...notebook,
      cells: [tile, outputCell],
      edges: [
        engine.notebooks.createEdge({
          source: tile.id,
          target: outputCell.id,
          targetInput: 'media',
        }),
      ],
    }
    const fingerprint = notebookCellFingerprint(draft, tile)
    const completed: NotebookDocument = {
      ...draft,
      execution: {
        [tile.id]: {
          fingerprint,
          status: 'completed',
          outputArtifactId: artifact.artifactId,
          completedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          tool: 'generate_video',
        },
      },
    }
    value(await engine.notebooks.write(completed))
    const loaded = value(engine.notebooks.read(notebook.id))
    const liveTile = loaded.cells.find((cell) => cell.id === tile.id)!
    expect(liveTile.outputArtifactId).toBeUndefined()
    expect(resolveGeneratedVideoArtifact(loaded, liveTile)).toBe(
      artifact.artifactId,
    )
    expect(notebookCellIsStale(engine, loaded, liveTile)).toBe(false)

    // Re-run without force must skip (not re-execute paid generation).
    registerRunNotebookJob(engine)
    await setEngineRoot(rootDir, engine)
    try {
      const result = await queue.enqueueAndWait<{
        status: string
        outputs: Record<string, string>
        errors?: string[]
      }>(`run-notebook-skip-${tile.id}`, {
        type: 'run_notebook',
        bookId: created.bookId,
        notebookId: notebook.id,
        cellIds: [tile.id],
        force: false,
      })
      expect(result.status).toBe('completed')
      expect(result.outputs[tile.id]).toBe(artifact.artifactId)
      expect(result.errors ?? []).toEqual([])
      // Still not stale after the skip path.
      const after = value(engine.notebooks.read(notebook.id))
      const afterTile = after.cells.find((cell) => cell.id === tile.id)!
      expect(notebookCellIsStale(engine, after, afterTile)).toBe(false)
      expect(afterTile.outputArtifactId).toBeUndefined()
    } finally {
      await stopBookQueue(created.bookId)
    }
  })

  it('ensureGenerateVideoOutput is idempotent for existing output cells', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'ensure-idempotent',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const notebook = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
    const tile = engine.notebooks.createCell({
      type: 'generate_video',
      slot: { row: 0, column: 0 },
      prompt: 'walk',
    })
    const initial: NotebookDocument = {
      ...notebook,
      cells: [tile],
      edges: [],
    }
    value(await engine.notebooks.write(initial))
    const first = ensureGenerateVideoOutput(engine, initial, tile.id)
    expect(first.created).toBe(true)
    const second = ensureGenerateVideoOutput(engine, first.document, tile.id)
    expect(second.created).toBe(false)
    expect(second.outputCell.id).toBe(first.outputCell.id)
  })

  it('lays generate_image takes beside their generator in run order', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'directional-image',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine

    const invoke = async (name: string, args: Record<string, unknown>) => {
      const def = byName.get(name)
      if (!def) throw new Error(`Missing ${name}`)
      return await withBookContext(
        { bookId: created.bookId, engine },
        () => def.handler({ book_id: created.bookId, ...args }),
      )
    }

    const notebooks = resultJson(await invoke('list_notebooks', {})) as Array<{
      id: string
    }>
    const notebookId = notebooks[0]!.id
    const generated = resultJson(await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      cell: {
        type: 'generate_image',
        label: 'gen-image',
        slot: { row: 0, column: 0 },
        prompt: 'a kitten',
      },
    })) as {
      id: string
      output_cell?: unknown
      output_edge?: unknown
    }

    expect(generated.output_cell).toBeUndefined()
    expect(generated.output_edge).toBeUndefined()
    const createdNotebook = value(engine.notebooks.read(notebookId))
    const allocated = allocateGenerateImageResult(
      engine,
      createdNotebook,
      generated.id,
      { runId: 'run-image-1', acceptedAt: '2026-08-22T00:00:00.000Z' },
    )
    expect(allocated.outputCell).toMatchObject({
      type: 'image',
      slot: { row: 0, column: 1 },
      inputs: {
        mediaRole: 'generate-image-output',
        producerCellId: generated.id,
      },
    })
    expect(allocated.outputEdge).toMatchObject({
      source: generated.id,
      target: allocated.outputCell.id,
      targetInput: 'media',
    })
    const tile = createdNotebook.cells.find((cell) => cell.id === generated.id)!
    expect(tile.outputArtifactId).toBeUndefined()
    expect(allocateGenerateImageResult(
      engine,
      allocated.document,
      generated.id,
      { runId: 'run-image-2', acceptedAt: '2026-08-22T00:00:01.000Z' },
    ).outputCell.slot).toEqual({ row: 0, column: 2 })
  })

  it('resolves generated image from output cell and legacy inline artifact', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'image-resolver-book',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const notebook = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
    const legacyArtifact = value(await engine.artifacts.create({
      kind: 'image',
      label: 'legacy-image',
    }))
    const newArtifact = value(await engine.artifacts.create({
      kind: 'image',
      label: 'new-image',
    }))

    const legacyTile = engine.notebooks.createCell({
      type: 'generate_image',
      slot: { row: 0, column: 0 },
      prompt: 'legacy',
      outputArtifactId: legacyArtifact.artifactId,
    })
    const newTile = engine.notebooks.createCell({
      type: 'generate_image',
      slot: { row: 2, column: 0 },
      prompt: 'new style',
    })
    const outputCell = engine.notebooks.createCell({
      type: 'image',
      slot: { row: 3, column: 0 },
      outputArtifactId: newArtifact.artifactId,
      inputs: {
        mediaRole: 'generate-image-output',
        producerCellId: newTile.id,
      },
    })
    const document: NotebookDocument = {
      ...notebook,
      cells: [legacyTile, newTile, outputCell],
      edges: [
        engine.notebooks.createEdge({
          source: newTile.id,
          target: outputCell.id,
          targetInput: 'media',
        }),
      ],
    }
    value(await engine.notebooks.write(document))

    const reloaded = value(engine.notebooks.read(notebook.id))
    const legacy = reloaded.cells.find((cell) => cell.id === legacyTile.id)!
    const modern = reloaded.cells.find((cell) => cell.id === newTile.id)!
    expect(resolveNotebookCellArtifactId(reloaded, legacy)).toBe(
      legacyArtifact.artifactId,
    )
    expect(resolveNotebookCellArtifactId(reloaded, modern)).toBe(
      newArtifact.artifactId,
    )
    expect(modern.outputArtifactId).toBeUndefined()
  })

  it('does not treat completed generate_image with output-cell artifact as stale', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'image-stale-check',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const notebook = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
    const artifact = value(await engine.artifacts.create({
      kind: 'image',
      label: 'completed-image-output',
    }))
    const tile = engine.notebooks.createCell({
      type: 'generate_image',
      slot: { row: 0, column: 0 },
      prompt: 'a kitten',
      tool: 'generate_kie_nano_banana_pro_text_to_image',
      provider: 'kie',
      model: 'NanoBananaProRequestSchema',
      operation: 'text_to_image',
    })
    const outputCell = engine.notebooks.createCell({
      type: 'image',
      slot: { row: 1, column: 0 },
      outputArtifactId: artifact.artifactId,
      inputs: {
        mediaRole: 'generate-image-output',
        producerCellId: tile.id,
        state: 'completed',
      },
    })
    const draft: NotebookDocument = {
      ...notebook,
      cells: [tile, outputCell],
      edges: [
        engine.notebooks.createEdge({
          source: tile.id,
          target: outputCell.id,
          targetInput: 'media',
        }),
      ],
    }
    const fingerprint = notebookCellFingerprint(draft, tile)
    const completed: NotebookDocument = {
      ...draft,
      execution: {
        [tile.id]: {
          fingerprint,
          status: 'completed',
          outputArtifactId: artifact.artifactId,
          completedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          tool: 'generate_kie_nano_banana_pro_text_to_image',
        },
      },
    }
    value(await engine.notebooks.write(completed))
    const loaded = value(engine.notebooks.read(notebook.id))
    const liveTile = loaded.cells.find((cell) => cell.id === tile.id)!
    expect(liveTile.outputArtifactId).toBeUndefined()
    expect(resolveNotebookCellArtifactId(loaded, liveTile)).toBe(
      artifact.artifactId,
    )
    expect(notebookCellIsStale(engine, loaded, liveTile)).toBe(false)

    registerRunNotebookJob(engine)
    await setEngineRoot(rootDir, engine)
    try {
      const result = await queue.enqueueAndWait<{
        status: string
        outputs: Record<string, string>
        errors?: string[]
      }>(`run-notebook-skip-image-${tile.id}`, {
        type: 'run_notebook',
        bookId: created.bookId,
        notebookId: notebook.id,
        cellIds: [tile.id],
        force: false,
      })
      expect(result.status).toBe('completed')
      expect(result.outputs[tile.id]).toBe(artifact.artifactId)
      expect(result.errors ?? []).toEqual([])
      const after = value(engine.notebooks.read(notebook.id))
      const afterTile = after.cells.find((cell) => cell.id === tile.id)!
      expect(notebookCellIsStale(engine, after, afterTile)).toBe(false)
      expect(afterTile.outputArtifactId).toBeUndefined()
    } finally {
      await stopBookQueue(created.bookId)
    }
  })

  it('ensureGenerateImageOutput is idempotent for existing output cells', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'ensure-image-idempotent',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const notebook = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
    const tile = engine.notebooks.createCell({
      type: 'generate_image',
      slot: { row: 0, column: 0 },
      prompt: 'kitten',
    })
    const initial: NotebookDocument = {
      ...notebook,
      cells: [tile],
      edges: [],
    }
    value(await engine.notebooks.write(initial))
    const first = ensureGenerateImageOutput(engine, initial, tile.id)
    expect(first.created).toBe(true)
    const second = ensureGenerateImageOutput(engine, first.document, tile.id)
    expect(second.created).toBe(false)
    expect(second.updated).toBe(false)
    expect(second.outputCell.id).toBe(first.outputCell.id)
  })

  it('moves inline generated images into their output cell without replacing a newer output', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'ensure-image-inline-output',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const notebook = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
    const inlineArtifact = value(await engine.artifacts.create({
      kind: 'image',
      label: 'inline-image',
    }))
    const newerArtifact = value(await engine.artifacts.create({
      kind: 'image',
      label: 'newer-image',
    }))
    const tile = engine.notebooks.createCell({
      type: 'generate_image',
      slot: { row: 0, column: 0 },
      prompt: 'kitten',
      outputArtifactId: inlineArtifact.artifactId,
    })
    const initial: NotebookDocument = {
      ...notebook,
      cells: [tile],
      edges: [],
    }
    const first = ensureGenerateImageOutput(engine, initial, tile.id)
    expect(first.document.cells.find((cell) => cell.id === tile.id)?.outputArtifactId)
      .toBeUndefined()
    expect(first.outputCell.outputArtifactId).toBe(inlineArtifact.artifactId)
    expect(first.outputCell.inputs?.state).toBe('completed')

    const withNewerOutput: NotebookDocument = {
      ...first.document,
      cells: first.document.cells.map((cell) => {
        if (cell.id === tile.id) {
          return { ...cell, outputArtifactId: inlineArtifact.artifactId }
        }
        if (cell.id === first.outputCell.id) {
          return { ...cell, outputArtifactId: newerArtifact.artifactId }
        }
        return cell
      }),
    }
    value(await engine.notebooks.write(withNewerOutput))
    expect(await reconcileGenerationMediaOutputs(engine)).toBe(1)
    const repaired = value(engine.notebooks.read(notebook.id))
    const repairedTile = repaired.cells.find((cell) => cell.id === tile.id)
    const repairedOutput = findGenerateImageOutput(repaired, tile.id)?.outputCell
    expect(repairedTile?.outputArtifactId)
      .toBeUndefined()
    expect(repairedOutput?.outputArtifactId).toBe(newerArtifact.artifactId)
    expect(repairedOutput?.inputs?.outputVersionArtifactIds).toBeUndefined()
    const results = listGenerateImageOutputs(repaired, tile.id)
    expect(results.map((item) => item.outputCell.outputArtifactId).sort()).toEqual(
      [inlineArtifact.artifactId, newerArtifact.artifactId].sort(),
    )
    expect(await reconcileGenerationMediaOutputs(engine)).toBe(0)
  })

  it('relayouts legacy inline generate_image and generate_video tiles into rounds', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'image-relayout',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const notebook = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
    const imageArtifact = value(await engine.artifacts.create({
      kind: 'image',
      label: 'legacy-gen-image',
    }))
    const videoArtifact = value(await engine.artifacts.create({
      kind: 'video',
      label: 'fed-video',
    }))
    const genImage = engine.notebooks.createCell({
      type: 'generate_image',
      label: 'legacy-image-tile',
      slot: { row: 4, column: 5 },
      prompt: 'a kitten on a freeway',
      outputArtifactId: imageArtifact.artifactId,
    })
    value(await engine.notebooks.write({
      ...notebook,
      cells: [genImage],
      edges: [],
    }))

    const migrated = await executeRelayoutNotebook(engine, {
      type: 'relayout_notebook',
      bookId: created.bookId,
      notebookId: notebook.id,
    })
    expect(migrated.changed).toBe(true)

    const afterMigrate = value(engine.notebooks.read(notebook.id))
    const tile = afterMigrate.cells.find((cell) => cell.id === genImage.id)!
    const imageOutput = findGenerateImageOutput(afterMigrate, genImage.id)
    expect(imageOutput).not.toBeNull()
    expect(tile.outputArtifactId).toBeUndefined()
    expect(imageOutput!.outputCell.outputArtifactId).toBe(imageArtifact.artifactId)
    expect(imageOutput!.outputCell.inputs?.mediaRole).toBe('generate-image-output')
    expect(imageOutput!.outputCell.inputs?.producerCellId).toBe(genImage.id)
    expect(imageOutput!.outputEdge.targetInput).toBe('media')
    expect(tile.slot).toEqual({ row: 0, column: 0 })
    expect(imageOutput!.outputCell.slot).toEqual({ row: 0, column: 1 })

    const genVideo = engine.notebooks.createCell({
      type: 'generate_video',
      label: 'motion',
      slot: { row: 6, column: 6 },
      prompt: 'the kitten dances',
      outputArtifactId: videoArtifact.artifactId,
    })
    value(await engine.notebooks.write({
      ...afterMigrate,
      cells: [...afterMigrate.cells, genVideo],
      edges: [
        ...afterMigrate.edges,
        engine.notebooks.createEdge({
          source: imageOutput!.outputCell.id,
          target: genVideo.id,
          targetInput: 'image',
        }),
      ],
    }))

    const first = await executeRelayoutNotebook(engine, {
      type: 'relayout_notebook',
      bookId: created.bookId,
      notebookId: notebook.id,
    })
    expect(first.changed).toBe(true)

    const after = value(engine.notebooks.read(notebook.id))
    const liveImageOutput = findGenerateImageOutput(after, genImage.id)!
    const videoTile = after.cells.find((cell) => cell.id === genVideo.id)!
    const videoOutput = findGenerateVideoOutput(after, genVideo.id)!
    expect(videoTile.outputArtifactId).toBeUndefined()
    expect(videoOutput.outputCell.outputArtifactId).toBe(videoArtifact.artifactId)
    expect(after.cells.find((cell) => cell.id === genImage.id)?.slot).toEqual({ row: 0, column: 0 })
    expect(liveImageOutput.outputCell.slot).toEqual({ row: 0, column: 1 })
    expect(videoTile.slot).toEqual({ row: 1, column: 1 })
    expect(videoOutput.outputCell.slot).toEqual({ row: 1, column: 2 })

    const again = relayoutNotebookDocument(engine, after)
    expect(notebookDocumentsEqual(after, again)).toBe(true)

    const second = await executeRelayoutNotebook(engine, {
      type: 'relayout_notebook',
      bookId: created.bookId,
      notebookId: notebook.id,
    })
    expect(second.changed).toBe(false)
  })

  it('creates generate_audio with its output cell beside it', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'directional-audio',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine

    const invoke = async (name: string, args: Record<string, unknown>) => {
      const def = byName.get(name)
      if (!def) throw new Error(`Missing ${name}`)
      return await withBookContext(
        { bookId: created.bookId, engine },
        () => def.handler({ book_id: created.bookId, ...args }),
      )
    }

    const notebooks = resultJson(await invoke('list_notebooks', {})) as Array<{
      id: string
    }>
    const notebookId = notebooks[0]!.id
    const generated = resultJson(await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      cell: {
        type: 'generate_audio',
        label: 'gen-audio',
        slot: { row: 0, column: 0 },
        prompt: 'hello from the grid',
      },
    })) as {
      id: string
      output_cell?: {
        id: string
        type: string
        slot: { row: number; column: number }
        inputs?: Record<string, unknown>
      }
      output_edge?: {
        source: string
        target: string
        targetInput: string
      }
    }

    expect(generated.output_cell).toMatchObject({
      type: 'audio',
      slot: { row: 0, column: 1 },
      inputs: {
        mediaRole: 'generate-audio-output',
        producerCellId: generated.id,
      },
    })
    expect(generated.output_edge).toMatchObject({
      source: generated.id,
      target: generated.output_cell!.id,
      targetInput: 'media',
    })

    const notebook = value(engine.notebooks.read(notebookId))
    const tile = notebook.cells.find((cell) => cell.id === generated.id)!
    const output = findGenerateAudioOutput(notebook, generated.id)!
    expect(tile.outputArtifactId).toBeUndefined()
    expect(output.outputCell.slot).toEqual({ row: 0, column: 1 })
  })

  it('ensureGenerateAudioOutput is idempotent for existing output cells', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'ensure-audio-idempotent',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const notebook = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
    const tile = engine.notebooks.createCell({
      type: 'generate_audio',
      slot: { row: 0, column: 0 },
      prompt: 'hello',
    })
    const initial: NotebookDocument = {
      ...notebook,
      cells: [tile],
      edges: [],
    }
    value(await engine.notebooks.write(initial))
    const first = ensureGenerateAudioOutput(engine, initial, tile.id)
    expect(first.created).toBe(true)
    const second = ensureGenerateAudioOutput(engine, first.document, tile.id)
    expect(second.created).toBe(false)
    expect(second.updated).toBe(false)
    expect(second.outputCell.id).toBe(first.outputCell.id)
  })

  it('relayouts a legacy inline generate_audio into a tile and an Audio lane output', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'audio-relayout',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const notebook = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
    const audioArtifact = value(await engine.artifacts.create({
      kind: 'audio',
      label: 'legacy-gen-audio',
    }))
    const genAudio = engine.notebooks.createCell({
      type: 'generate_audio',
      label: 'legacy-audio-tile',
      slot: { row: 4, column: 5 },
      prompt: 'welcome back',
      outputArtifactId: audioArtifact.artifactId,
    })
    value(await engine.notebooks.write({
      ...notebook,
      cells: [genAudio],
      edges: [],
    }))

    const migrated = await executeRelayoutNotebook(engine, {
      type: 'relayout_notebook',
      bookId: created.bookId,
      notebookId: notebook.id,
    })
    expect(migrated.changed).toBe(true)

    const afterMigrate = value(engine.notebooks.read(notebook.id))
    const tile = afterMigrate.cells.find((cell) => cell.id === genAudio.id)!
    const audioOutput = findGenerateAudioOutput(afterMigrate, genAudio.id)
    expect(audioOutput).not.toBeNull()
    expect(tile.outputArtifactId).toBeUndefined()
    expect(audioOutput!.outputCell.outputArtifactId).toBe(audioArtifact.artifactId)
    expect(audioOutput!.outputCell.inputs?.mediaRole).toBe('generate-audio-output')
    expect(audioOutput!.outputCell.inputs?.producerCellId).toBe(genAudio.id)
    expect(audioOutput!.outputEdge.targetInput).toBe('media')
    expect(tile.slot).toEqual({ row: 0, column: 0 })
    expect(audioOutput!.outputCell.slot).toEqual({ row: 0, column: 1 })
  })

  it('records ensure_generate_audio_output during run-notebook preflight', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'audio-preflight',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const engine = managed.value.engine
    const notebook = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
    const tile = engine.notebooks.createCell({
      type: 'generate_audio',
      label: 'preflight-audio',
      slot: { row: 0, column: 0 },
      prompt: 'hello preflight',
    })
    value(await engine.notebooks.write({
      ...notebook,
      cells: [tile],
      edges: [],
    }))
    const before = value(engine.notebooks.read(notebook.id))
    await expect(runNotebookCell(
      engine,
      created.bookId,
      notebook.id,
      before,
      tile,
    )).rejects.toThrow()
    const operations = engine.history.revisions().map((revision) => revision.operation)
    expect(operations).toContain('ensure_generate_audio_output')
    const after = value(engine.notebooks.read(notebook.id))
    const output = findGenerateAudioOutput(after, tile.id)
    expect(output).not.toBeNull()
    expect(output!.outputCell.type).toBe('audio')
    expect(output!.outputCell.inputs?.mediaRole).toBe('generate-audio-output')
    expect(output!.outputEdge.targetInput).toBe('media')
  })
})
