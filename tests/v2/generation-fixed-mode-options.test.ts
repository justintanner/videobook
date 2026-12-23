import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { NotebookDocument } from 'videobook-engine'
import { GenerationBody } from '../../src/components/videobook/confirm/bodies/GenerationBody'
import { WorkspaceActionSheet } from '../../src/components/videobook/WorkspaceActionSheet'
import { canvasNodes } from '../../src/videobook/notebook-canvas'
import {
  notebookChatGenerationSettings,
  reviseNotebookChatGenerationMode,
  reviseNotebookChatGenerationSetting,
  type NotebookChatGenerationDraft,
} from '../../src/videobook/notebook-chat-generation'
import { asNotebookGenerationActions } from '../../src/videobook/notebook-generation-actions'
import { effectiveWorkspaceActionValues } from '../../src/videobook/workspace-action-draft'
import type { WorkspaceActionContext } from '../../src/videobook/workspace-actions'
import { scopedEngine } from '../../server/src/engine.js'
import { listNotebookActions } from '../../server/src/notebook-action-catalog'
import { getCanonicalCommands } from '../../server/src/tools/commands.js'
import { getAllToolDefs } from '../../server/src/tools/index.js'
import { buildWorkspaceActionCatalog } from '../../server/src/workspace-action-catalog.js'

const SAVED = { aspect_ratio: '9:16', duration: 12, omni_reference_task_type: 'reference', resolution: '720p' }
const SEEDANCE_26 = ['kie:bytedance/seedance-2-6', 'kie:bytedance/seedance-2-6-flash'] as const
const VIDEO_INPUT = [{ kind: 'video', target: 'video' }] as const

const actions = asNotebookGenerationActions({ actions: listNotebookActions() })
const generateVideo = buildWorkspaceActionCatalog(getAllToolDefs(scopedEngine), getCanonicalCommands())
  .actions.find((action) => action.id === 'tool.generate_video')!

function draftFor(model: string, mode: string): NotebookChatGenerationDraft {
  return {
    action: actions.find((action) => action.model === model)!,
    cell: {
      id: '01900000-0000-7000-8000-0000000000c7',
      type: 'generate_video',
      slot: { row: 1, column: 6 },
      prompt: 'The lantern keeps drifting',
      inputs: { generationMode: mode, generationSettings: SAVED },
    },
    connections: [{ sourceCellId: '01900000-0000-7000-8000-0000000000c2', targetInput: 'video' }],
    sourceCellIds: ['01900000-0000-7000-8000-0000000000c2'],
    sourceAddresses: ['c2'],
  }
}

function sheetHtml(model: string, mode: string): string {
  const draft = draftFor(model, mode)
  const ignore = () => undefined
  return renderToStaticMarkup(createElement(GenerationBody, {
    actions: [draft.action],
    busy: false,
    draft,
    modes: draft.action.inputContract.modes,
    preview: null,
    previewError: null,
    previewLoading: false,
    previewStale: false,
    sources: [],
    sourceOptions: [],
    estimateInPayload: false,
    onActionChange: ignore,
    onAddSource: ignore,
    onModeChange: ignore,
    onPromptChange: ignore,
    onRefreshPreview: ignore,
    onRemoveSource: ignore,
    onSelectSource: ignore,
    onSettingChange: ignore,
  }))
}

function takeMetadata(model: string, mode: string) {
  const document: NotebookDocument = {
    id: '019f0000-0000-7000-8000-000000000036',
    name: 'Fixed modes',
    createdAt: new Date(0).toISOString(),
    cells: [
      { id: 'gen', type: 'generate_video', model, slot: { row: 1, column: 0 }, inputs: { generationMode: mode, generationSettings: SAVED } },
      { id: 'take', type: 'video', slot: { row: 2, column: 0 } },
    ],
    edges: [{ id: 'media', source: 'gen', target: 'take', targetInput: 'media' }],
  }
  const data = canvasNodes(document, [], []).find((node) => node.id === 'take')!.data
  return { ratio: data.videoAspectRatio, seconds: data.videoDurationSeconds }
}

describe('options a generation mode fixes', () => {
  it.each(SEEDANCE_26)('previews a %s edit and extend with the values KIE requires, and keeps the saved ones', (model) => {
    const edit = draftFor(model, 'v2v')
    expect(notebookChatGenerationSettings(edit)).toEqual({ ...SAVED, omni_reference_task_type: 'edit', aspect_ratio: 'adaptive', duration: -1 })
    expect(notebookChatGenerationSettings(draftFor(model, 'extend'))).toEqual({ ...SAVED, omni_reference_task_type: 'extend', aspect_ratio: 'adaptive' })
    const sharper = reviseNotebookChatGenerationSetting(edit, 'resolution', '1080p')
    expect(sharper.cell.inputs?.generationSettings).toEqual({ ...SAVED, resolution: '1080p' })
    const reference = reviseNotebookChatGenerationMode(sharper, 'r2v', VIDEO_INPUT)
    expect(notebookChatGenerationSettings(reference)).toEqual({ ...SAVED, resolution: '1080p' })
  })

  it.each(SEEDANCE_26)('hides the controls a %s mode fixes and says what it follows', (model) => {
    const reference = sheetHtml(model, 'r2v')
    for (const label of ['Aspect ratio', 'Duration', 'Resolution']) expect(reference, label).toContain(label)
    expect(reference).not.toContain('follows the source')

    const extend = sheetHtml(model, 'extend')
    expect(extend).toContain('Extend video follows the source aspect ratio.')
    expect(extend).toContain('Duration')
    expect(extend).not.toContain('Aspect ratio')

    const edit = sheetHtml(model, 'v2v')
    expect(edit).toContain('Edit video follows the source aspect ratio and duration.')
    expect(edit).toContain('Resolution')
    expect(edit).not.toContain('Aspect ratio')
    expect(edit).not.toContain('>Duration')
  })

  it.each([...SEEDANCE_26, 'kie:bytedance/seedance-2-5'])('sends the fixed values of a %s edit from the action sheet', (model) => {
    const draft = { model, mode: 'v2v', prompt: 'Warmer light', options: { duration: 5, seed: 7 } }
    expect(effectiveWorkspaceActionValues(generateVideo, draft).options).toMatchObject({ aspect_ratio: 'adaptive', duration: -1, seed: 7 })
    const html = renderToStaticMarkup(createElement(WorkspaceActionSheet, {
      action: generateVideo,
      variants: [generateVideo],
      context: { bookId: 'book-1', notebookId: 'notebook-1', choices: {} } as unknown as WorkspaceActionContext,
      draft,
      review: null,
      result: null,
      busy: false,
      error: null,
      onChange: () => undefined,
      onClose: () => undefined,
      onOpenAction: () => undefined,
      onSubmit: () => undefined,
    } as unknown as Parameters<typeof WorkspaceActionSheet>[0]))
    expect(html).toContain('Edit video follows the source aspect ratio and duration.')
  })

  it.each(SEEDANCE_26)('does not claim a saved ratio or duration on a pending %s take that follows its source', (model) => {
    expect(takeMetadata(model, 'r2v')).toEqual({ ratio: '9:16', seconds: 12 })
    expect(takeMetadata(model, 'extend')).toEqual({ ratio: undefined, seconds: 12 })
    expect(takeMetadata(model, 'v2v')).toEqual({ ratio: undefined, seconds: undefined })
  })
})
