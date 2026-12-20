import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { BookManager } from '../../server/src/book-manager.js'
import { buildRoutableTools, getRoutableTool } from '../../server/src/chat-router.js'
import { applyGenerationRoutingDefaults } from '../../server/src/chat-generation-routing.js'
import { scopedBookEngine, withBookContext } from '../../server/src/book-context.js'
import { getAllToolDefs } from '../../server/src/tools/index.js'
import { videobookDomainDefs } from '../../server/src/tools/videobook-domain.js'
import type { ToolDef } from '../../server/src/tools/tool-def.js'
import { asNotebookGenerationActions } from '../../src/videobook/notebook-generation-actions'
import {
  notebookMentionAssets,
  restoreNotebookMentionAliases,
  restoreSelectedNotebookMentionAliases,
  type AssetMentionRecord,
} from '../../src/videobook/mention-suggestions'
import {
  existingNotebookCellGenerationDraft,
  materializeNotebookChatGeneration,
  notebookChatGenerationCellPrompt,
  notebookChatGenerationConnectedInputs,
  notebookChatGenerationReferences,
  notebookChatGenerationSettings,
  notebookChatGenerationSourceOptions,
  planNotebookChatGeneration,
  reviseNotebookChatGenerationAction,
  reviseNotebookChatGenerationMode,
  reviseNotebookChatGenerationPrompt,
  reviseNotebookChatGenerationSetting,
  reviseNotebookChatGenerationSources,
  validateNotebookChatGenerationPromptSources,
  type NotebookChatGenerationCommand,
} from '../../src/videobook/notebook-chat-generation'

function resultJson(result: Awaited<ReturnType<ToolDef['handler']>>): unknown {
  expect(result.isError, result.content[0]?.text).toBeUndefined()
  return JSON.parse(result.content[0]!.text) as unknown
}

describe('notebook chat generation', () => {
  let rootDir: string
  let books: BookManager

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-chat-generation-'))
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

  it('preserves generic video routing settings through notebook provider preview', async () => {
    const created = await books.create('cat-video-routing')
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const { bookId } = created.value
    const managed = books.get(bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const { engine } = managed.value
    const definitions = getAllToolDefs(engine)
    const route = getRoutableTool(buildRoutableTools(definitions), 'generate_video')
    const target = definitions.find((definition) => definition.name === route?.actualTool)
    if (!route || !target) throw new Error('Missing generic video route')
    const prompt = 'Fluffy orange cat bats a blue yarn ball across a sunlit floor'
    const params = z.object(target.schema).parse(await applyGenerationRoutingDefaults(route.actualTool, {
      book_id: bookId,
      prompt,
      options: {
        duration: 5,
        aspect_ratio: '16:9',
        resolution: '720p',
      },
    }))
    const notebookId = engine.notebooks.list()[0]!.id
    const current = engine.notebooks.read(notebookId)
    expect(current.ok).toBe(true)
    if (!current.ok) return
    const byName = new Map(videobookDomainDefs(scopedBookEngine, books)
      .map((definition) => [definition.name, definition]))
    const invoke = async (name: string, args: Record<string, unknown>) => {
      const definition = byName.get(name)
      if (!definition) throw new Error(`Missing ${name}`)
      return resultJson(await withBookContext(
        { bookId, engine },
        () => definition.handler({ book_id: bookId, ...args }),
      ))
    }
    const actions = asNotebookGenerationActions(
      await invoke('list_notebook_actions', { cell_type: 'generate_video' }),
    )
    const draft = planNotebookChatGeneration({
      actions,
      cellId: '01900000-0000-7000-8000-000000000030',
      command: {
        cellType: 'generate_video',
        mediaKind: 'video',
        prompt,
        sourceReferences: [],
      },
      document: current.value,
      preferredModel: typeof params.model === 'string' ? params.model : undefined,
      routedParams: params,
    })
    expect(draft.cell.tool).toBe('generate_video')
    expect(draft.cell.model).toBe('kie:google/gemini-omni-flash-1-2')
    expect(notebookChatGenerationSettings(draft)).toMatchObject({
      duration: 5,
      aspect_ratio: '16:9',
      resolution: '720p',
    })
    const preview = await invoke('preview_notebook_generation', {
      notebook_id: notebookId,
      cell_id: draft.cell.id,
      draft: draft.cell,
      connections: [],
    })
    expect(preview).toMatchObject({
      payload: {
        model: 'google/gemini-omni-flash-1-2',
        input: {
          prompt,
          duration: 5,
          aspect_ratio: '16:9',
          resolution: '720p',
        },
      },
    })
    expect(engine.notebooks.read(notebookId)).toMatchObject({
      ok: true,
      value: { cells: [] },
    })
    expect(engine.artifacts.list().filter((artifact) => artifact.kind === 'video'))
      .toEqual([])
  })

  it('creates a configured book cell, connects its image source, and produces a canonical plan', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'connected-image-generation',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const notebookId = managed.value.engine.notebooks.list()[0]!.id
    const invoke = async (name: string, args: Record<string, unknown>) => {
      const definition = byName.get(name)
      if (!definition) throw new Error(`Missing ${name}`)
      return resultJson(await withBookContext(
        { bookId: created.bookId, engine: managed.value.engine },
        () => definition.handler({ book_id: created.bookId, ...args }),
      ))
    }
    const artifact = await managed.value.engine.artifacts.create(
      'image',
      'Reference image',
    )
    expect(artifact.ok).toBe(true)
    if (!artifact.ok) return
    const written = await managed.value.engine.files.write(
      artifact.value.artifactId,
      'original.png',
      Buffer.from('reference image'),
    )
    expect(written.ok).toBe(true)
    if (!written.ok) return
    const source = await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      cell: {
        type: 'image',
        label: 'Reference image',
        slot: { row: 0, column: 2 },
        output_artifact_id: artifact.value.artifactId,
      },
    }) as { id: string }
    await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      cell: {
        type: 'prompt',
        label: 'Occupied note',
        slot: { row: 1, column: 2 },
        prompt: 'Occupied',
      },
    })
    const current = managed.value.engine.notebooks.read(notebookId)
    expect(current.ok).toBe(true)
    if (!current.ok) return
    const actions = asNotebookGenerationActions(
      await invoke('list_notebook_actions', { cell_type: 'generate_image' }),
    )
    const command = {
      cellType: 'generate_image',
      mediaKind: 'image',
      prompt: 'neon rain',
      sourceReferences: ['a3'],
    } satisfies NotebookChatGenerationCommand
    const plannedCellId = '01900000-0000-7000-8000-000000000010'
    const draft = planNotebookChatGeneration({
      actions,
      cellId: plannedCellId,
      command,
      document: current.value,
    })
    expect(managed.value.engine.notebooks.read(notebookId)).toMatchObject({
      ok: true,
      value: {
        cells: expect.not.arrayContaining([
          expect.objectContaining({ id: plannedCellId }),
        ]),
      },
    })
    const connectedInputs = notebookChatGenerationConnectedInputs(draft, current.value)
    const configurableAction = {
      ...draft.action,
      id: 'generation.configurable-test',
      model: 'ConfigurableImageModel',
      tool: 'generate_configurable_image',
      controls: [{
        name: 'quality',
        label: 'Quality',
        kind: 'select' as const,
        valueType: 'string' as const,
        required: false,
        defaultValue: 'standard',
        options: ['standard', 'high'],
        description: 'Output quality',
      }],
    }
    const revisedAction = reviseNotebookChatGenerationAction(
      draft,
      configurableAction,
      connectedInputs,
    )
    const revisedMode = reviseNotebookChatGenerationMode(
      revisedAction,
      String(revisedAction.cell.inputs?.generationMode),
      connectedInputs,
    )
    const revisedSetting = reviseNotebookChatGenerationSetting(
      revisedMode,
      'quality',
      'high',
    )
    const revisedPrompt = reviseNotebookChatGenerationPrompt(
      revisedSetting,
      'cinematic neon rain',
    )
    expect(revisedPrompt).toMatchObject({
      action: { id: 'generation.configurable-test' },
      cell: {
        model: 'ConfigurableImageModel',
        prompt: 'cinematic neon rain',
        tool: 'generate_configurable_image',
      },
    })
    expect(notebookChatGenerationSettings(revisedPrompt)).toEqual({ quality: 'high' })
    const materialized = await materializeNotebookChatGeneration({
      bookId: created.bookId,
      callTool: invoke,
      document: current.value,
      draft,
    })
    expect(materialized.cellId).toBe(plannedCellId)
    const connected = managed.value.engine.notebooks.read(notebookId)
    expect(connected.ok).toBe(true)
    if (!connected.ok) return
    expect(connected.value.cells.find((cell) => cell.id === materialized.cellId))
      .toMatchObject({
        type: 'generate_image',
        slot: { row: 1, column: 2 },
        prompt: 'neon rain',
        provider: 'kie',
        model: 'kie:nano-banana-3',
        operation: 'text_to_image',
        tool: 'generate_image',
      })
    expect(connected.value.edges).toContainEqual(expect.objectContaining({
      source: source.id,
      target: materialized.cellId,
      targetInput: 'image',
    }))

    const existingCell = connected.value.cells.find((cell) => cell.id === materialized.cellId)!
    const existing = existingNotebookCellGenerationDraft({ actions, cell: existingCell, document: connected.value })
    expect(existing).toMatchObject({
      action: { model: 'kie:nano-banana-3', tool: 'generate_image' },
      cell: { id: materialized.cellId, prompt: 'neon rain' },
      connections: [{ sourceCellId: source.id, targetInput: 'image' }],
      sourceCellIds: [source.id],
    })
    expect(() => existingNotebookCellGenerationDraft({
      actions,
      cell: connected.value.cells.find((cell) => cell.id === source.id)!,
      document: connected.value,
    })).toThrow('is not a generation cell')
    expect(() => existingNotebookCellGenerationDraft({
      actions,
      cell: { ...existingCell, type: 'generate_video', provider: 'fal', model: 'fal:creatify/boreal', operation: 'text_to_video', tool: 'generate_video' },
      document: connected.value,
    })).toThrow(/^@[a-z]+\d+ uses fal:creatify\/boreal, which is no longer available\. Choose a replacement model\.$/)

    const plan = await invoke('plan_notebook_generation', {
      notebook_id: notebookId,
      cell_id: materialized.cellId,
      source_surface: 'chat',
      actor: 'videobook-user',
      timeline_start_frame: 0,
    }) as {
      stages: Array<{
        input: { cell_id: string; generation_input: { model: string; refs: { image: string[] } } }
        tool: string
      }>
    }
    expect(plan.stages[0]).toMatchObject({
      tool: 'run_notebook_cell',
      input: {
        cell_id: materialized.cellId,
        generation_input: {
          model: 'kie:nano-banana-3',
          prompt: 'neon rain',
          refs: { image: [artifact.value.artifactId] },
        },
      },
    })
  })

  it('translates cell aliases and persists distinct multi-reference inputs', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'aliased-image-generation',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const notebookId = managed.value.engine.notebooks.list()[0]!.id
    const invoke = async (name: string, args: Record<string, unknown>) => {
      const definition = byName.get(name)
      if (!definition) throw new Error(`Missing ${name}`)
      return resultJson(await withBookContext(
        { bookId: created.bookId, engine: managed.value.engine },
        () => definition.handler({ book_id: created.bookId, ...args }),
      ))
    }
    const firstArtifact = await managed.value.engine.artifacts.create(
      'image',
      'img ff',
    )
    const secondArtifact = await managed.value.engine.artifacts.create(
      'image',
      'img jamie',
    )
    expect(firstArtifact.ok && secondArtifact.ok).toBe(true)
    if (!firstArtifact.ok || !secondArtifact.ok) return
    const generatedSource = await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      cell: {
        type: 'generate_image',
        label: 'Shared generated image',
        slot: { row: 1, column: 0 },
        output_artifact_id: firstArtifact.value.artifactId,
      },
    }) as { id: string }
    const firstSource = await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      cell: {
        type: 'image',
        label: 'img ff',
        slot: { row: 0, column: 1 },
        output_artifact_id: firstArtifact.value.artifactId,
      },
    }) as { id: string }
    const secondSource = await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      cell: {
        type: 'image',
        label: 'img jamie',
        slot: { row: 0, column: 2 },
        output_artifact_id: secondArtifact.value.artifactId,
      },
    }) as { id: string }
    const current = managed.value.engine.notebooks.read(notebookId)
    expect(current.ok).toBe(true)
    if (!current.ok) return
    const actions = asNotebookGenerationActions(
      await invoke('list_notebook_actions', { cell_type: 'generate_image' }),
    )
    const mentionRecords: AssetMentionRecord[] = [
      firstArtifact.value,
      secondArtifact.value,
    ].map((artifact) => ({
      id: artifact.artifactId,
      artifactId: artifact.artifactId,
      type: 'image',
      mediaUrl: null,
      thumbnailUrl: null,
      width: null,
      height: null,
      duration: null,
      status: 'ready',
    }))
    const mentionAssets = notebookMentionAssets(
      current.value.cells,
      mentionRecords,
    )
    const routedPrompt = `scene @${firstArtifact.value.artifactId}, character @${secondArtifact.value.artifactId}, fluffy kitten standing`
    const restoredPrompt = restoreNotebookMentionAliases(
      routedPrompt,
      mentionAssets,
    )
    const command = {
      cellType: 'generate_image',
      mediaKind: 'image',
      prompt: routedPrompt,
      sourceReferences: notebookChatGenerationReferences(restoredPrompt),
    } satisfies NotebookChatGenerationCommand
    let draft = planNotebookChatGeneration({
      actions,
      cellId: '01900000-0000-7000-8000-000000000020',
      command,
      document: current.value,
      preferredModel: 'kie:nano-banana-pro',
    })
    const selectedCells = draft.sourceCellIds.flatMap((cellId) => {
      const cell = current.value.cells.find((candidate) => candidate.id === cellId)
      return cell ? [cell] : []
    })
    draft = reviseNotebookChatGenerationPrompt(
      draft,
      restoreSelectedNotebookMentionAliases(
        draft.cell.prompt ?? '',
        mentionAssets,
        selectedCells,
      ),
    )
    expect(draft.cell.prompt).toBe(
      'scene @a2, character @a3, fluffy kitten standing',
    )
    expect(notebookChatGenerationCellPrompt(draft, current.value)).toBe(
      'scene @image1, character @image2, fluffy kitten standing',
    )
    expect(draft.sourceCellIds).not.toContain(generatedSource.id)
    expect(draft.connections).toEqual([
      { sourceCellId: firstSource.id, targetInput: 'image' },
      { sourceCellId: secondSource.id, targetInput: 'image_2' },
    ])
    expect(notebookChatGenerationConnectedInputs(draft, current.value)).toEqual([
      { kind: 'image', target: 'image' },
      { kind: 'image', target: 'image' },
    ])
    expect(() => validateNotebookChatGenerationPromptSources(
      draft,
      current.value,
    )).not.toThrow()
    expect(() => validateNotebookChatGenerationPromptSources({
      ...draft,
      cell: { ...draft.cell, prompt: 'use @a3' },
      sourceCellIds: [firstSource.id],
    }, current.value)).toThrow('@a3 is referenced but not connected')
    expect(() => validateNotebookChatGenerationPromptSources({
      ...draft,
      cell: { ...draft.cell, prompt: 'use @bl8' },
    }, current.value)).toThrow('Notebook cell @bl8 is empty')
    expect(() => validateNotebookChatGenerationPromptSources({
      ...draft,
      cell: { ...draft.cell, prompt: 'use @missing-cell' },
    }, current.value)).not.toThrow()
    const preview = await invoke('preview_notebook_generation', {
      notebook_id: notebookId,
      cell_id: draft.cell.id,
      draft: {
        type: draft.cell.type,
        label: draft.cell.label,
        slot: draft.cell.slot,
        prompt: notebookChatGenerationCellPrompt(draft, current.value),
        provider: draft.cell.provider,
        model: draft.cell.model,
        operation: draft.cell.operation,
        tool: draft.cell.tool,
        inputs: draft.cell.inputs,
      },
      connections: draft.connections.map((connection) => ({
        source_cell_id: connection.sourceCellId,
        target_input: connection.targetInput,
      })),
    }) as {
      payload: {
        model: string
        input: { prompt: string; image_input: string[] }
      }
    }
    expect(preview.payload).toMatchObject({
      model: 'nano-banana-pro',
      input: {
        prompt: 'scene reference image 1, character reference image 2, fluffy kitten standing',
        image_input: [
          `http://url.resolved.later.for/${firstArtifact.value.artifactId}`,
          `http://url.resolved.later.for/${secondArtifact.value.artifactId}`,
        ],
      },
    })
    const materialized = await materializeNotebookChatGeneration({
      bookId: created.bookId,
      callTool: invoke,
      document: current.value,
      draft,
    })
    const connected = managed.value.engine.notebooks.read(notebookId)
    expect(connected.ok).toBe(true)
    if (!connected.ok) return
    expect(connected.value.edges.filter((edge) =>
      edge.target === materialized.cellId)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        source: firstSource.id,
        targetInput: 'image',
      }),
      expect.objectContaining({
        source: secondSource.id,
        targetInput: 'image_2',
      }),
    ]))
    expect(connected.value.cells.find((cell) =>
      cell.id === materialized.cellId)?.prompt).toBe(
      'scene @image1, character @image2, fluffy kitten standing',
    )
  })

  it('revises generation sources, reselecting actions and rejecting stale inputs', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'revise-generation-sources',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const notebookId = managed.value.engine.notebooks.list()[0]!.id
    const invoke = async (name: string, args: Record<string, unknown>) => {
      const definition = byName.get(name)
      if (!definition) throw new Error(`Missing ${name}`)
      return resultJson(await withBookContext(
        { bookId: created.bookId, engine: managed.value.engine },
        () => definition.handler({ book_id: created.bookId, ...args }),
      ))
    }
    const firstArtifact = await managed.value.engine.artifacts.create(
      'image',
      'img one',
    )
    const secondArtifact = await managed.value.engine.artifacts.create(
      'image',
      'img two',
    )
    expect(firstArtifact.ok && secondArtifact.ok).toBe(true)
    if (!firstArtifact.ok || !secondArtifact.ok) return
    const firstSource = await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      cell: {
        type: 'image',
        label: 'img one',
        slot: { row: 0, column: 1 },
        output_artifact_id: firstArtifact.value.artifactId,
      },
    }) as { id: string }
    const secondSource = await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      cell: {
        type: 'image',
        label: 'img two',
        slot: { row: 0, column: 2 },
        output_artifact_id: secondArtifact.value.artifactId,
      },
    }) as { id: string }
    const noteCell = await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      cell: {
        type: 'prompt',
        label: 'note',
        slot: { row: 1, column: 1 },
        prompt: 'not media',
      },
    }) as { id: string }
    const pendingImageCell = await invoke('create_notebook_cell', {
      notebook_id: notebookId,
      cell: {
        type: 'image',
        label: 'pending image',
        slot: { row: 1, column: 2 },
      },
    }) as { id: string }
    const current = managed.value.engine.notebooks.read(notebookId)
    expect(current.ok).toBe(true)
    if (!current.ok) return
    const actions = asNotebookGenerationActions(
      await invoke('list_notebook_actions', { cell_type: 'generate_image' }),
    )
    const draft = planNotebookChatGeneration({
      actions,
      cellId: '01900000-0000-7000-8000-000000000030',
      command: {
        cellType: 'generate_image',
        mediaKind: 'image',
        prompt: 'swap me',
        sourceReferences: ['a2'],
      },
      document: current.value,
      preferredModel: 'kie:nano-banana-pro',
    })
    expect(draft.sourceCellIds).toEqual([firstSource.id])

    const options = notebookChatGenerationSourceOptions(
      current.value,
      draft.sourceCellIds,
    )
    expect(options.map((option) => option.cell.id)).toEqual([secondSource.id])
    expect(
      notebookChatGenerationSourceOptions(current.value)
        .map((option) => option.cell.id)
        .sort(),
    ).toEqual([firstSource.id, secondSource.id].sort())

    const expanded = reviseNotebookChatGenerationSources({
      actions,
      draft,
      document: current.value,
      sourceCellIds: [firstSource.id, secondSource.id],
    })
    expect(expanded.action.id).toBe(draft.action.id)
    expect(expanded.sourceCellIds).toEqual([firstSource.id, secondSource.id])
    expect(expanded.sourceAddresses).toEqual(['@a2', '@a3'])
    expect(expanded.connections).toEqual([
      { sourceCellId: firstSource.id, targetInput: 'image' },
      { sourceCellId: secondSource.id, targetInput: 'image_2' },
    ])
    expect(expanded.cell.slot).toEqual(draft.cell.slot)
    expect(expanded.cell.prompt).toBe('swap me')
    expect(notebookChatGenerationConnectedInputs(expanded, current.value))
      .toEqual([
        { kind: 'image', target: 'image' },
        { kind: 'image', target: 'image' },
      ])

    const deduped = reviseNotebookChatGenerationSources({
      actions,
      draft,
      document: current.value,
      sourceCellIds: [firstSource.id, firstSource.id],
    })
    expect(deduped.connections).toEqual([
      { sourceCellId: firstSource.id, targetInput: 'image' },
    ])

    const staleDraft = {
      ...draft,
      action: {
        ...draft.action,
        id: 'generation.stale-test',
        tool: 'generate_stale_image',
        inputContract: { modes: [] },
      },
    }
    const reselected = reviseNotebookChatGenerationSources({
      actions,
      draft: staleDraft,
      document: current.value,
      sourceCellIds: [firstSource.id],
    })
    expect(reselected.action.id).not.toBe('generation.stale-test')
    expect(reselected.cell.tool).toBe(reselected.action.tool)

    const textOnlyAction = {
      ...draft.action,
      id: 'generation.text-only-test',
      tool: 'generate_text_only_image',
      inputContract: { modes: [{ id: 't2i', slots: [], requiredGroups: [] }] },
    }
    const cleared = reviseNotebookChatGenerationSources({
      actions: [textOnlyAction],
      draft: { ...draft, action: textOnlyAction },
      document: current.value,
      sourceCellIds: [],
    })
    expect(cleared.sourceCellIds).toEqual([])
    expect(cleared.sourceAddresses).toEqual([])
    expect(cleared.connections).toEqual([])
    expect(cleared.cell.inputs?.generationMode).toBe('t2i')

    expect(() => reviseNotebookChatGenerationSources({
      actions,
      draft,
      document: current.value,
      sourceCellIds: ['missing-cell-id'],
    })).toThrow('The selected source cell is no longer available')
    expect(() => reviseNotebookChatGenerationSources({
      actions,
      draft,
      document: current.value,
      sourceCellIds: [noteCell.id],
    })).toThrow('is not a media-producing cell')
    expect(() => reviseNotebookChatGenerationSources({
      actions,
      draft,
      document: current.value,
      sourceCellIds: [pendingImageCell.id],
    })).toThrow('does not have media output yet')
    expect(() => reviseNotebookChatGenerationSources({
      actions: [],
      draft: staleDraft,
      document: current.value,
      sourceCellIds: [firstSource.id],
    })).toThrow('No available image generation action accepts these references')
  })

  it('keeps a requested model by wiring the inputs the way that model accepts them', async () => {
    const defs = videobookDomainDefs(scopedBookEngine, books)
    const byName = new Map(defs.map((def) => [def.name, def]))
    const created = resultJson(await byName.get('create_book')!.handler({
      name: 'preferred-model-layout',
    })) as { bookId: string }
    const managed = books.get(created.bookId)
    expect(managed.ok).toBe(true)
    if (!managed.ok) return
    const actions = asNotebookGenerationActions(resultJson(await withBookContext(
      { bookId: created.bookId, engine: managed.value.engine },
      () => byName.get('list_notebook_actions')!.handler({
        book_id: created.bookId,
        cell_type: 'generate_video',
      }),
    )))
    const cell = (index: number, type: 'image' | 'audio', row: number, column: number) => ({
      id: `01900000-0000-7000-8000-00000000006${index}`,
      type,
      slot: { row, column },
      outputArtifactId: `01900000-0000-7000-8000-00000000007${index}`,
    })
    const document = {
      id: '01900000-0000-7000-8000-000000000060',
      name: 'preferred-model-layout',
      createdAt: '2026-01-01T00:00:00.000Z',
      cells: [cell(1, 'image', 2, 0), cell(2, 'image', 2, 1), cell(3, 'image', 2, 2), cell(4, 'audio', 4, 0)],
      edges: [],
    }
    const plan = (preferredModel?: string) => planNotebookChatGeneration({
      actions,
      cellId: '01900000-0000-7000-8000-000000000069',
      command: {
        cellType: 'generate_video',
        mediaKind: 'video',
        prompt: 'Make a looping video',
        sourceReferences: ['@c1', '@c2', '@c3', '@e1'],
      },
      document,
      ...(preferredModel ? { preferredModel } : {}),
    })

    const grok = plan('kie:grok-imagine-video-1-5-preview')
    expect(grok.action.model).toBe('kie:grok-imagine-video-1-5-preview')
    expect(grok.connections.map((connection) => connection.targetInput))
      .toEqual(['image', 'image_2', 'image_3', 'replace_audio'])

    const unrequested = plan()
    expect(unrequested.action.model).not.toBe('kie:grok-imagine-video-1-5-preview')
    expect(unrequested.connections.at(-1)?.targetInput).toBe('audio')

    const veo = planNotebookChatGeneration({
      actions,
      cellId: '01900000-0000-7000-8000-000000000069',
      command: { cellType: 'generate_video', mediaKind: 'video', prompt: 'Animate it to the voice', sourceReferences: ['@c1', '@e1'] },
      document,
      preferredModel: 'fal:fal-ai/veo3.1/image-to-video',
    })
    expect(veo.action.model).toBe('fal:fal-ai/veo3.1/image-to-video')
    expect(veo.connections.map((connection) => connection.targetInput)).toEqual(['first_frame', 'replace_audio'])
  })
})

describe('chat generation routing defaults', () => {
  it('folds loop and keyframe reference fields into their roles', async () => {
    const params = await applyGenerationRoutingDefaults('generate_video', {
      prompt: 'Loop it', model: 'kie:grok-imagine-video-1-5-preview', loop_ref: 'art-loop', keyframe_refs: ['art-k1', 'art-k2'], image_refs: ['art-ref'],
    })
    expect(params.refs).toEqual({ image: ['art-ref'], loop: ['art-loop'], keyframe: ['art-k1', 'art-k2'] })
    expect(params).not.toHaveProperty('loop_ref')
    expect(params).not.toHaveProperty('keyframe_refs')
  })
})

describe('notebook chat generation cycle guards', () => {
  const generateImageId = '01900000-0000-7000-8000-000000000001'
  const outputImageId = '01900000-0000-7000-8000-000000000002'
  const availableImageId = '01900000-0000-7000-8000-000000000003'
  const document = {
    id: '01900000-0000-7000-8000-000000000010',
    name: 'cycle-guard',
    createdAt: '2026-01-01T00:00:00.000Z',
    cells: [
      {
        id: generateImageId,
        type: 'generate_image' as const,
        slot: { row: 0, column: 0 },
      },
      {
        id: outputImageId,
        type: 'image' as const,
        slot: { row: 0, column: 1 },
        outputArtifactId: '01900000-0000-7000-8000-000000000012',
      },
      {
        id: availableImageId,
        type: 'image' as const,
        slot: { row: 0, column: 2 },
        outputArtifactId: '01900000-0000-7000-8000-000000000013',
      },
    ],
    edges: [{
      id: '01900000-0000-7000-8000-000000000020',
      source: generateImageId,
      target: outputImageId,
      targetInput: 'media',
    }],
  }

  it('offers completed descendant images in Add input options', () => {
    expect(notebookChatGenerationSourceOptions(
      document,
      [],
      generateImageId,
    ).map((option) => option.cell.id)).toEqual([outputImageId, availableImageId])
  })

  it('allows adding a completed descendant image to the generation review', () => {
    const action = {
      id: 'generation.kie:nano-banana-pro',
      cellTypes: ['generate_image' as const],
      provider: 'kie',
      providerLabel: 'Kie',
      family: { id: 'generation.kie:nano-banana-pro', title: 'Nano Banana Pro' },
      model: 'kie:nano-banana-pro',
      operation: 'text_to_image',
      tool: 'generate_image',
      title: 'Nano Banana Pro',
      isDefault: true,
      defaultPriority: 0,
      inputContract: {
        modes: [{
          id: 'default',
          slots: [{
            field: 'image',
            kind: 'image' as const,
            targets: ['image'],
            min: 0,
            max: 8,
          }],
          requiredGroups: [],
        }],
      },
      controls: [],
    }
    expect(reviseNotebookChatGenerationSources({
      actions: [action],
      draft: {
        action,
        cell: {
          id: generateImageId,
          type: 'generate_image',
          slot: { row: 0, column: 0 },
        },
        connections: [],
        sourceCellIds: [],
        sourceAddresses: [],
      },
      document,
      sourceCellIds: [outputImageId],
    })).toMatchObject({
      sourceCellIds: [outputImageId],
      connections: [{ sourceCellId: outputImageId, targetInput: 'image' }],
    })
  })
})
