import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { NotebookCell, NotebookDocument } from 'videobook-engine'
import { GenerationBody } from '../../src/components/videobook/confirm/bodies/GenerationBody'
import { WorkspaceActionSheet } from '../../src/components/videobook/WorkspaceActionSheet'
import { canvasNodes } from '../../src/videobook/notebook-canvas'
import {
  notebookChatGenerationSettings,
  reviseNotebookChatGenerationMode,
  reviseNotebookChatGenerationSetting,
  type NotebookChatGenerationDraft,
} from '../../src/videobook/notebook-chat-generation'
import {
  asNotebookGenerationActions,
  effectiveGenerationSettings,
  generationSettingsError,
  type GenerationControlValue,
} from '../../src/videobook/notebook-generation-actions'
import { effectiveWorkspaceActionValues } from '../../src/videobook/workspace-action-draft'
import type { WorkspaceActionContext } from '../../src/videobook/workspace-actions'
import { scopedEngine } from '../../server/src/engine.js'
import { MODEL_ENTRIES } from '../../server/src/media/catalog.js'
import { resolveEntry, resolveModel } from '../../server/src/media/descriptor.js'
import { controlsForMode, fixedModeOptions } from '../../server/src/media/mode-options.js'
import { buildWireRequest } from '../../server/src/media/request.js'
import type { MediaRefs, RefRole } from '../../server/src/media/types.js'
import { listNotebookActions } from '../../server/src/notebook-action-catalog'
import { controlsForModel } from '../../server/src/notebook-generation-controls.js'
import { seedNotebookStickySettings } from '../../server/src/notebook-sticky-settings.js'
import { getCanonicalCommands } from '../../server/src/tools/commands.js'
import { getAllToolDefs } from '../../server/src/tools/index.js'
import { buildWorkspaceActionCatalog } from '../../server/src/workspace-action-catalog.js'

const SAVED = { aspect_ratio: '9:16', duration: 12, omni_reference_task_type: 'reference', resolution: '720p' }
const SEEDANCE_26 = ['kie:bytedance/seedance-2-6', 'kie:bytedance/seedance-2-6-flash'] as const
const VIDEO_INPUT = [{ kind: 'video', target: 'video' }] as const

const actions = asNotebookGenerationActions({ actions: listNotebookActions({ includeSavedCellGeneration: true }) })
const workspaceActions = buildWorkspaceActionCatalog(getAllToolDefs(scopedEngine), getCanonicalCommands()).actions
const generateVideo = workspaceActions.find((action) => action.id === 'tool.generate_video')!
const generateImage = workspaceActions.find((action) => action.id === 'tool.generate_image')!

function actionFor(model: string) {
  return actions.find((action) => action.model === model)!
}

function draftFor(
  model: string,
  mode: string,
  savedSettings: Record<string, GenerationControlValue> = SAVED,
  cellType: 'generate_video' | 'generate_image' = 'generate_video',
): NotebookChatGenerationDraft {
  return {
    action: actionFor(model),
    cell: {
      id: '01900000-0000-7000-8000-0000000000c7',
      type: cellType,
      slot: { row: 1, column: 6 },
      prompt: 'The lantern keeps drifting',
      inputs: { generationMode: mode, generationSettings: savedSettings },
    },
    connections: [{ sourceCellId: '01900000-0000-7000-8000-0000000000c2', targetInput: cellType === 'generate_image' ? 'image' : 'video' }],
    sourceCellIds: ['01900000-0000-7000-8000-0000000000c2'],
    sourceAddresses: ['c2'],
  }
}

function sheetHtml(
  model: string,
  mode: string,
  savedSettings: Record<string, GenerationControlValue> = SAVED,
  cellType: 'generate_video' | 'generate_image' = 'generate_video',
): string {
  const draft = draftFor(model, mode, savedSettings, cellType)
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

function takeMetadata(model: string, mode: string, savedSettings: Record<string, GenerationControlValue> = SAVED) {
  const document: NotebookDocument = {
    id: '019f0000-0000-7000-8000-000000000036',
    name: 'Fixed modes',
    createdAt: new Date(0).toISOString(),
    cells: [
      { id: 'gen', type: 'generate_video', model, slot: { row: 1, column: 0 }, inputs: { generationMode: mode, generationSettings: savedSettings } },
      { id: 'take', type: 'video', slot: { row: 2, column: 0 } },
    ],
    edges: [{ id: 'media', source: 'gen', target: 'take', targetInput: 'media' }],
  }
  const data = canvasNodes(document, [], []).find((node) => node.id === 'take')!.data
  return { ratio: data.videoAspectRatio, seconds: data.videoDurationSeconds }
}

const SAMPLE_REFS: Record<RefRole, string> = {
  image: 'https://example.com/image.png',
  first_frame: 'https://example.com/first.png',
  last_frame: 'https://example.com/last.png',
  loop: 'https://example.com/loop.png',
  keyframe: 'https://example.com/key.png',
  video: 'https://example.com/video.mp4',
  audio: 'https://example.com/audio.mp3',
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

  it.each(['kie:happywan/video', 'kie:happywan/video-prime'])('locks %s edit and extend task, ratio and duration across controls, preview and canvas', (model) => {
    const controls = actionFor(model).controls
    expect(effectiveGenerationSettings(controls, { reference_task_type: 'auto', aspect_ratio: '9:16', duration: 12 }, model, 'v2v'))
      .toMatchObject({ reference_task_type: 'edit', aspect_ratio: 'adaptive', duration: -1 })
    expect(effectiveGenerationSettings(controls, { reference_task_type: 'auto', aspect_ratio: '9:16', duration: 8 }, model, 'extend'))
      .toMatchObject({ reference_task_type: 'extend', aspect_ratio: 'adaptive', duration: 8 })

    const editHtml = sheetHtml(model, 'v2v', { aspect_ratio: '9:16', duration: 12 })
    expect(editHtml).not.toContain('Reference task type')
    expect(editHtml).not.toContain('Aspect ratio')
    expect(editHtml).not.toContain('>Duration')
    expect(editHtml).toContain('Resolution')

    const extendHtml = sheetHtml(model, 'extend', { aspect_ratio: '9:16', duration: 12 })
    expect(extendHtml).not.toContain('Reference task type')
    expect(extendHtml).not.toContain('Aspect ratio')
    expect(extendHtml).toContain('Duration')

    expect(takeMetadata(model, 'v2v')).toEqual({ ratio: undefined, seconds: undefined })
    expect(takeMetadata(model, 'extend')).toEqual({ ratio: undefined, seconds: 12 })
  })

  it.each(['alibaba:happywan', 'alibaba:happywan-prime'])('locks %s edit and extend ratio, task and duration and hides them', (model) => {
    const saved = { ratio: '9:16', duration: 12, reference_task_type: 'auto' }
    const controls = actionFor(model).controls
    const editOptions = effectiveGenerationSettings(controls, saved, model, 'v2v')
    expect(editOptions).toMatchObject({ reference_task_type: 'edit', ratio: 'adaptive', duration: -1 })
    expect(buildWireRequest(resolveModel(model), {
      prompt: 'Add snow',
      mode: 'v2v',
      refUrls: { video: [SAMPLE_REFS.video] },
      options: editOptions,
    })).toMatchObject({ ok: true, request: { parameters: { reference_task_type: 'edit', ratio: 'adaptive', duration: -1 } } })

    const extendOptions = effectiveGenerationSettings(controls, saved, model, 'extend')
    expect(extendOptions).toMatchObject({ reference_task_type: 'extend', ratio: 'adaptive', duration: 12 })
    expect(buildWireRequest(resolveModel(model), {
      prompt: 'Continue shot',
      mode: 'extend',
      refUrls: { video: [SAMPLE_REFS.video] },
      options: extendOptions,
    })).toMatchObject({ ok: true, request: { parameters: { reference_task_type: 'extend', ratio: 'adaptive', duration: 12 } } })

    expect(takeMetadata(model, 'v2v', saved)).toEqual({ ratio: undefined, seconds: undefined })
    expect(takeMetadata(model, 'extend', saved)).toEqual({ ratio: undefined, seconds: 12 })
  })

  it.each([
    'fal:bytedance/seedance-2.5/reference-to-video',
    'fal:bytedance/seedance-2.5/us/reference-to-video',
    'fal:bytedance/seedance-2.5/flash/reference-to-video',
  ])('locks %s edit and extend task, aspect ratio and duration', (model) => {
    const controls = actionFor(model).controls
    const editOptions = effectiveGenerationSettings(controls, { task: 'reference', aspect_ratio: '9:16', duration: '12' }, model, 'v2v')
    expect(editOptions).toMatchObject({ task: 'editing', aspect_ratio: 'auto', duration: 'auto' })
    expect(buildWireRequest(resolveModel(model), {
      prompt: 'Warmer light',
      mode: 'v2v',
      refUrls: { video: [SAMPLE_REFS.video] },
      options: editOptions,
    })).toMatchObject({ ok: true, request: { task: 'editing', aspect_ratio: 'auto', duration: 'auto' } })

    const extendOptions = effectiveGenerationSettings(controls, { task: 'reference', aspect_ratio: '9:16', duration: '8' }, model, 'extend')
    expect(extendOptions).toMatchObject({ task: 'extension', aspect_ratio: 'auto', duration: '8' })
    expect(buildWireRequest(resolveModel(model), {
      prompt: 'Keep drifting',
      mode: 'extend',
      refUrls: { video: [SAMPLE_REFS.video] },
      options: extendOptions,
    })).toMatchObject({ ok: true, request: { task: 'extension', aspect_ratio: 'auto', duration: '8' } })

    const editHtml = sheetHtml(model, 'v2v', { aspect_ratio: '9:16', duration: '12' })
    expect(editHtml).not.toContain('>Task')
    expect(editHtml).not.toContain('Aspect ratio')
    expect(editHtml).not.toContain('>Duration')
    expect(takeMetadata(model, 'v2v', { aspect_ratio: '9:16', duration: '12' })).toEqual({ ratio: undefined, seconds: undefined })
    expect(takeMetadata(model, 'extend', { aspect_ratio: '9:16', duration: '12' })).toEqual({ ratio: undefined, seconds: 12 })
  })

  it.each([
    'nunchux:klingai/omni-video/kling-4.0',
    'nunchux:klingai/omni-video/kling-4.0-flash',
  ])('fixes boolean base_video on %s and hides the toggle in both modes', (model) => {
    expect(fixedModeOptions(model, 'v2v')).toEqual({ base_video: true })
    expect(fixedModeOptions(model, 'r2v')).toEqual({ base_video: false })

    const controls = actionFor(model).controls
    const editOptions = effectiveGenerationSettings(controls, { base_video: false }, model, 'v2v')
    expect(editOptions.base_video).toBe(true)
    expect(buildWireRequest(resolveModel(model), {
      prompt: 'Recolor @video1',
      mode: 'v2v',
      refUrls: { video: [SAMPLE_REFS.video] },
      options: editOptions,
    })).toMatchObject({ ok: true, request: { contents: expect.arrayContaining([expect.objectContaining({ type: 'base_video' })]) } })

    const refOptions = effectiveGenerationSettings(controls, { base_video: true }, model, 'r2v')
    expect(refOptions.base_video).toBe(false)
    expect(buildWireRequest(resolveModel(model), {
      prompt: 'Reference @video1',
      mode: 'r2v',
      refUrls: { video: [SAMPLE_REFS.video] },
      options: refOptions,
    })).toMatchObject({ ok: true, request: { contents: expect.arrayContaining([expect.objectContaining({ type: 'feature_video' })]) } })

    expect(effectiveWorkspaceActionValues(generateVideo, { model, mode: 'v2v', prompt: 'x', options: { base_video: false } }).options)
      .toMatchObject({ base_video: true })
    expect(sheetHtml(model, 'v2v', {})).not.toContain('Base video')
    expect(sheetHtml(model, 'r2v', {})).not.toContain('Base video')
  })

  it('fixes skill on fal:kling/v4/long-image and page_type on wavespeed:kwaivgi/kling-image-v4.0/long-image', () => {
    const falId = 'fal:kling/v4/long-image'
    const falOptions = effectiveGenerationSettings(actionFor(falId).controls, { skill: 'webpage' }, falId, 'ecommerce')
    expect(falOptions.skill).toBe('ecommerce')
    expect(buildWireRequest(resolveModel(falId), {
      prompt: 'Product showcase',
      mode: 'ecommerce',
      refUrls: { image: [SAMPLE_REFS.image] },
      options: falOptions,
    })).toMatchObject({ ok: true, request: { skill: 'ecommerce' } })
    expect(effectiveWorkspaceActionValues(generateImage, { model: falId, mode: 'ecommerce', prompt: 'x', options: { skill: 'webpage' } }).options)
      .toMatchObject({ skill: 'ecommerce' })
    expect(sheetHtml(falId, 'ecommerce', {}, 'generate_image')).not.toContain('>Skill')

    const waveId = 'wavespeed:kwaivgi/kling-image-v4.0/long-image'
    const waveOptions = effectiveGenerationSettings(actionFor(waveId).controls, { page_type: 'webpage' }, waveId, 'ecommerce')
    expect(waveOptions.page_type).toBe('ecommerce')
    expect(buildWireRequest(resolveModel(waveId), {
      prompt: 'Product showcase',
      mode: 'ecommerce',
      refUrls: { image: [SAMPLE_REFS.image] },
      options: waveOptions,
    })).toMatchObject({ ok: true, request: { page_type: 'ecommerce' } })
    expect(sheetHtml(waveId, 'ecommerce', {}, 'generate_image')).not.toContain('Page type')
  })

  it('keeps real mode defaults overridable and caps legacy xAI r2v duration at 10 s', () => {
    const geminiId = 'kie:google/gemini-omni-flash-1-2'
    const geminiControls = actionFor(geminiId).controls
    expect(effectiveGenerationSettings(geminiControls, {}, geminiId, 'v2v')).toMatchObject({ aspect_ratio: 'auto' })
    expect(effectiveGenerationSettings(geminiControls, {}, geminiId, 'v2v')).not.toHaveProperty('duration')
    expect(effectiveGenerationSettings(geminiControls, { aspect_ratio: '16:9' }, geminiId, 'v2v')).toMatchObject({ aspect_ratio: '16:9' })
    expect(sheetHtml(geminiId, 'v2v', {})).toContain('Default · auto')
    expect(sheetHtml(geminiId, 'v2v', {})).not.toContain('>Duration')
    expect(takeMetadata(geminiId, 'v2v', { duration: 12 })).toEqual({ ratio: undefined, seconds: undefined })

    const geminiFrames = effectiveGenerationSettings(geminiControls, {}, geminiId, 'i2v')
    expect(geminiFrames.duration).toBe(10)
    expect(buildWireRequest(resolveModel(geminiId), {
      prompt: 'Fade across frames',
      mode: 'i2v',
      refUrls: { first_frame: [SAMPLE_REFS.first_frame], last_frame: [SAMPLE_REFS.last_frame] },
      options: geminiFrames,
    }).ok).toBe(true)
    expect(effectiveGenerationSettings(geminiControls, { duration: 15 }, geminiId, 'i2v').duration).toBe(15)

    const xaiId = 'xai:grok-imagine-video'
    const xaiControls = actionFor(xaiId).controls
    const xaiR2vControls = controlsForMode(xaiId, 'r2v', xaiControls)
    const durationControl = xaiR2vControls.find((control) => control.name === 'duration')!
    expect(durationControl.defaultValue).toBe(10)
    expect(durationControl.options).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const xaiDefault = effectiveGenerationSettings(xaiControls, {}, xaiId, 'r2v')
    expect(xaiDefault.duration).toBe(10)
    expect(buildWireRequest(resolveModel(xaiId), {
      prompt: 'A fox walks',
      mode: 'r2v',
      refUrls: { image: [SAMPLE_REFS.image] },
      options: xaiDefault,
    })).toMatchObject({ ok: true, request: { duration: 10 } })
    expect(effectiveGenerationSettings(xaiControls, { duration: 6 }, xaiId, 'r2v').duration).toBe(6)
    expect(generationSettingsError(xaiControls, { duration: 12 }, xaiId, 'r2v')).toContain('Duration')

    const r2vCell: NotebookCell = {
      id: '01900000-0000-7000-8000-0000000000e1',
      type: 'generate_video',
      slot: { row: 0, column: 0 },
      model: xaiId,
      inputs: { generationMode: 'r2v' },
    }
    expect(seedNotebookStickySettings(r2vCell, { duration: 12, aspect: '16:9' }).inputs?.generationSettings)
      .toEqual({ aspect_ratio: '16:9' })
    expect(seedNotebookStickySettings(r2vCell, { duration: 8, aspect: '16:9' }).inputs?.generationSettings)
      .toEqual({ duration: 8, aspect_ratio: '16:9' })

    const xai15Id = 'xai:grok-imagine-video-1.5'
    expect(effectiveGenerationSettings(actionFor(xai15Id).controls, {}, xai15Id, 'r2v'))
      .toMatchObject({ duration: 10, resolution: '720p' })
    expect(controlsForMode(xai15Id, 'r2v', actionFor(xai15Id).controls).find((c) => c.name === 'duration')?.options)
      .toContain(15)
  })

  it('builds the same provider request with mode control defaults as with empty options for every catalog model and mode', () => {
    const failures: string[] = []
    for (const entry of MODEL_ENTRIES) {
      if (entry.retired) continue
      const model = resolveEntry(entry)
      const controls = controlsForModel(model).map((control) => ({ ...control, options: control.options ?? [] }))
      for (const mode of model.modes) {
        const primaryRefs: MediaRefs = {}
        const required = mode.requireAny?.[0]
        if (required) primaryRefs[required] = [SAMPLE_REFS[required]]
        const variants: Array<[string, MediaRefs]> = [[mode.id, primaryRefs]]
        if (mode.roles.includes('first_frame') && mode.roles.includes('last_frame')) {
          variants.push([`${mode.id}(first+last)`, { first_frame: [SAMPLE_REFS.first_frame], last_frame: [SAMPLE_REFS.last_frame] }])
        }
        if (mode.id === 'r2v' && mode.roles.includes('image') && !primaryRefs.image) {
          variants.push([`${mode.id}(image)`, { image: [SAMPLE_REFS.image] }])
        }
        const modeOptions = effectiveGenerationSettings(controls, {}, model.id, mode.id)
        for (const [label, refUrls] of variants) {
          const bare = buildWireRequest(model, { prompt: 'a fox in snow', mode: mode.id, refUrls })
          if (!bare.ok) continue
          const withControls = buildWireRequest(model, { prompt: 'a fox in snow', mode: mode.id, refUrls, options: modeOptions })
          if (!withControls.ok) {
            failures.push(`${model.id} [${label}] refused: ${withControls.error}`)
            continue
          }
          if (JSON.stringify(bare.request) !== JSON.stringify(withControls.request)) {
            failures.push(`${model.id} [${label}] changed request body`)
          }
        }
      }
    }
    expect(failures).toEqual([])
  })
})
