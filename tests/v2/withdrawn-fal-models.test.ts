import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Engine, NotebookCell } from 'videobook-engine'
import { BookManager } from '../../server/src/book-manager.js'
import { scopedBookEngine, withBookContext } from '../../server/src/book-context.js'
import { prepareNotebookGeneration } from '../../server/src/jobs/run-notebook.js'
import { MODEL_ENTRIES } from '../../server/src/media/catalog.js'
import { resolveModel, UnknownModelError } from '../../server/src/media/descriptor.js'
import { listModels } from '../../server/src/media/listing.js'
import { previewGeneration } from '../../server/src/media/preview.js'
import { listNotebookActions } from '../../server/src/notebook-action-catalog.js'
import { videobookDomainDefs } from '../../server/src/tools/videobook-domain.js'
import type { ToolDef } from '../../server/src/tools/tool-def.js'

const WITHDRAWN_FAL_MODELS = [
  'fal:fal-ai/gpt-image-1.5',
  'fal:fal-ai/gpt-image-1.5/edit',
  'fal:fal-ai/kandinsky6-lite/text-to-video',
  'fal:fal-ai/kandinsky6-lite/image-to-video',
  'fal:fal-ai/kandinsky6-vsr',
  'fal:fal-ai/kandinsky6-vsr/lite',
  'fal:minimax/h3-max/styles/16bit-pixel',
  'fal:minimax/h3-max/styles/hand-drawn',
  'fal:minimax/h3-max/styles/low-poly',
  'fal:minimax/h3-max/styles/retro-toon-70s',
  'fal:minimax/h3-max/styles/vhs',
] as const

const KEPT_KANDINSKY_PRO_MODELS = [
  'fal:fal-ai/kandinsky6-pro/text-to-video',
  'fal:fal-ai/kandinsky6-pro/image-to-video',
] as const

function resultJson(result: Awaited<ReturnType<ToolDef['handler']>>): Record<string, unknown> {
  expect(result.isError, result.content[0]?.text).toBeUndefined()
  return JSON.parse(result.content[0]!.text) as Record<string, unknown>
}

describe('withdrawn fal models (vb-32cgn)', () => {
  let rootDir: string
  let books: BookManager | null = null

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-withdrawn-fal-'))
  })

  afterEach(async () => {
    await books?.close()
    books = null
    await rm(rootDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })

  it('removes the eleven withdrawn fal rows while keeping both kandinsky6-pro rows', () => {
    const entryIds = new Set(MODEL_ENTRIES.map((entry) => entry.id))
    const listedIds = new Set(listModels({ includeHidden: true }).map((model) => model.id))
    const actionModels = new Set(listNotebookActions({ includeHiddenGeneration: true }).map((action) => action.model))

    for (const id of WITHDRAWN_FAL_MODELS) {
      expect(entryIds.has(id), id).toBe(false)
      expect(listedIds.has(id), id).toBe(false)
      expect(actionModels.has(id), id).toBe(false)
      expect(() => resolveModel(id), id).toThrow(UnknownModelError)
      const preview = previewGeneration({ model: id, prompt: 'a fox' })
      expect(preview.ok, id).toBe(false)
      if (!preview.ok) expect(preview.error).toContain(`Unknown model ${id}`)
    }

    for (const id of KEPT_KANDINSKY_PRO_MODELS) {
      expect(entryIds.has(id), id).toBe(true)
      expect(listedIds.has(id), id).toBe(true)
      expect(actionModels.has(id), id).toBe(true)
      expect(resolveModel(id).id).toBe(id)
    }
  })

  it('opens a saved book whose cells name removed fal models and refuses preview, plan, and run clearly', async () => {
    const libraryDir = join(rootDir, 'books')
    books = new BookManager({ libraryDir, objectPrefix: 'test-objects' })
    await books.ready()

    const created = await books.create('saved-withdrawn-fal')
    if (!created.ok) throw new Error(created.error.message)
    const { bookId } = created.value
    const initial = books.get(bookId)
    if (!initial.ok) throw new Error(initial.error.message)
    const notebookId = initial.value.engine.notebooks.list()[0]!.id
    const current = initial.value.engine.notebooks.read(notebookId)
    if (!current.ok) throw new Error(current.error.message)

    const savedCells: NotebookCell[] = [
      {
        id: '0198c2a0-0000-7000-8000-000000000201',
        type: 'generate_video',
        label: 'VHS render',
        slot: { row: 0, column: 0 },
        prompt: 'A tape-worn walk through the garden',
        provider: 'fal',
        model: 'fal:minimax/h3-max/styles/vhs',
        operation: 'text_to_video',
        tool: 'generate_video',
      },
      {
        id: '0198c2a0-0000-7000-8000-000000000202',
        type: 'generate_image',
        label: 'GPT 1.5 still',
        slot: { row: 0, column: 1 },
        prompt: 'A brass compass on a map',
        provider: 'fal',
        model: 'fal:fal-ai/gpt-image-1.5',
        operation: 'text_to_image',
        tool: 'generate_image',
      },
    ]

    const saved = await initial.value.engine.notebooks.write({
      ...current.value,
      cells: [...current.value.cells, ...savedCells],
    })
    if (!saved.ok) throw new Error(saved.error.message)

    await books.close()
    books = new BookManager({ libraryDir, objectPrefix: 'test-objects' })
    await books.ready()

    const reopened = books.get(bookId)
    if (!reopened.ok) throw new Error(reopened.error.message)
    const engine: Engine = reopened.value.engine
    const byName = new Map(videobookDomainDefs(scopedBookEngine, books).map((def) => [def.name, def]))
    const call = async (name: string, args: Record<string, unknown>) => {
      const def = byName.get(name)
      if (!def) throw new Error(`Missing tool ${name}`)
      return await withBookContext({ bookId, engine }, () => def.handler({ book_id: bookId, ...args }))
    }

    const notebook = resultJson(await call('get_notebook', { notebook_id: notebookId }))
    const cells = notebook.cells as Array<{ id: string; model?: string }>
    expect(cells.find((cell) => cell.id === savedCells[0]!.id)?.model).toBe('fal:minimax/h3-max/styles/vhs')
    expect(cells.find((cell) => cell.id === savedCells[1]!.id)?.model).toBe('fal:fal-ai/gpt-image-1.5')

    const details = resultJson(await call('get_notebook_cell_details', {
      notebook_id: notebookId,
      cell_id: savedCells[0]!.id,
    }))
    expect((details.cell as { model?: string }).model).toBe('fal:minimax/h3-max/styles/vhs')

    const preview = await call('preview_notebook_generation', {
      notebook_id: notebookId,
      cell_id: savedCells[0]!.id,
    })
    expect(preview.isError).toBe(true)
    expect(preview.content[0]?.text).toBe(
      'Model fal:minimax/h3-max/styles/vhs is not available for generate_video cells; pick a model from list_generation_models',
    )

    const plan = await call('plan_notebook_generation', {
      notebook_id: notebookId,
      cell_id: savedCells[0]!.id,
      source_surface: 'ui',
      actor: 'videobook-user',
      timeline_start_frame: 0,
    })
    expect(plan.isError).toBe(true)
    expect(plan.content[0]?.text).toBe(
      '@a1 uses fal:minimax/h3-max/styles/vhs, which is not a generation model; pick one from list_generation_models',
    )

    const doc = engine.notebooks.read(notebookId)
    if (!doc.ok) throw new Error(doc.error.message)
    await expect(prepareNotebookGeneration(engine, doc.value, savedCells[0]!, bookId)).rejects.toThrow(
      '@a1 uses fal:minimax/h3-max/styles/vhs, which is not a generation model; pick one from list_generation_models',
    )
    await expect(prepareNotebookGeneration(engine, doc.value, savedCells[1]!, bookId)).rejects.toThrow(
      '@a2 uses fal:fal-ai/gpt-image-1.5, which is not a generation model; pick one from list_generation_models',
    )
  })
})
