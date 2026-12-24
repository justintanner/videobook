import { describe, expect, it } from 'vitest'
import type { NotebookCell, NotebookEdge } from 'videobook-engine'
import { listNotebookActions } from '../../server/src/notebook-action-catalog'
import { resolveModel } from '../../server/src/media/descriptor'
import { listModels, modelIsHidden } from '../../server/src/media/listing'
import { notebookGenerationInputContract } from '../../server/src/notebook-generation-contract'
import {
  asNotebookGenerationActions,
  compatibleGenerationActions,
  compatibleGenerationModes,
  effectiveGenerationSettings,
  generationActionForSelection,
  generationActionIsCompatible,
  generationActionLabel,
  generationConnectedInputs,
  generationInputKind,
  generationInputAttachments,
  generationModeLabel,
  generationRequiresPrompt,
  generationSelectionForAction,
  initialGenerationMode,
  initialGenerationSelection,
  type GenerationInputContract,
  type NotebookGenerationAction,
} from '../../src/videobook/notebook-generation-actions'

const textContract: GenerationInputContract = {
  modes: [{ id: 'text', slots: [], requiredGroups: [] }],
}

const optionalImageContract: GenerationInputContract = {
  modes: [{
    id: 'default',
    slots: [{
      field: 'image_slugs',
      kind: 'image',
      targets: ['image'],
      min: 0,
      max: 8,
    }],
    requiredGroups: [],
  }],
}

const actions: NotebookGenerationAction[] = [
  {
    id: 'generation.generate_kie_nano_banana_pro_text_to_image',
    cellTypes: ['generate_image'],
    provider: 'kie',
    providerLabel: 'Kie',
    family: { id: 'generation.generate_kie_nano_banana_pro_text_to_image', title: 'Nano Banana Pro' },
    model: 'NanoBananaProRequestSchema',
    operation: 'text_to_image',
    tool: 'generate_kie_nano_banana_pro_text_to_image',
    title: 'Nano Banana Pro',
    isDefault: true,
    defaultPriority: 0,
    inputContract: optionalImageContract,
    controls: [{
      name: 'aspect_ratio',
      label: 'Aspect ratio',
      kind: 'select',
      valueType: 'string',
      required: false,
      defaultValue: 'auto',
      options: ['auto', '16:9', '9:16'],
      description: 'Output aspect ratio',
    }],
  },
  {
    id: 'generation.fal:fal-ai/nano-banana-pro/edit',
    cellTypes: ['generate_image'],
    provider: 'fal',
    providerLabel: 'Fal',
    family: { id: 'generation.fal:fal-ai/nano-banana-pro/edit', title: 'Nano Banana Pro' },
    model: 'fal:fal-ai/nano-banana-pro/edit',
    operation: 'edit_image',
    tool: 'generate_image',
    title: 'Nano Banana Pro',
    isDefault: false,
    defaultPriority: null,
    inputContract: optionalImageContract,
    controls: [],
  },
  {
    id: 'generation.generate_kie_gpt_image_2_text_to_image',
    cellTypes: ['generate_image'],
    provider: 'kie',
    providerLabel: 'Kie',
    family: { id: 'generation.generate_kie_gpt_image_2_text_to_image', title: 'GPT Image 2' },
    model: 'GptImage2TextToImageRequestSchema',
    operation: 'text_to_image',
    tool: 'generate_kie_gpt_image_2_text_to_image',
    title: 'GPT Image 2',
    isDefault: false,
    defaultPriority: null,
    inputContract: textContract,
    controls: [],
  },
]

const geminiAction: NotebookGenerationAction = {
  id: 'generation.gemini',
  cellTypes: ['generate_video'],
  provider: 'kie',
  providerLabel: 'Kie',
  family: { id: 'generation.gemini', title: 'Gemini Omni Video' },
  model: 'GeminiOmniVideoRequestSchema',
  operation: 'image_to_video',
  tool: 'generate_kie_gemini_omni_video',
  title: 'Gemini Omni Video',
  isDefault: true,
  defaultPriority: 0,
  inputContract: {
    modes: [
      { id: 't2v', slots: [], requiredGroups: [] },
      {
        id: 'r2v',
        slots: [{
          field: 'image_slugs',
          kind: 'image',
          targets: ['image'],
          min: 0,
          max: 7,
        }],
        requiredGroups: [['image_slugs']],
      },
      {
        id: 'v2v',
        slots: [
          {
            field: 'image_slugs',
            kind: 'image',
            targets: ['image'],
            min: 0,
            max: 7,
          },
          {
            field: 'video_slug',
            kind: 'video',
            targets: ['video'],
            min: 0,
            max: 1,
          },
        ],
        requiredGroups: [['video_slug']],
      },
    ],
  },
  controls: [],
}

const seedanceAction: NotebookGenerationAction = {
  id: 'generation.seedance',
  cellTypes: ['generate_video'],
  provider: 'kie',
  providerLabel: 'Kie',
  family: { id: 'generation.seedance', title: 'Seedance 2' },
  model: 'Seedance2InputSchema',
  operation: 'image_to_video',
  tool: 'generate_kie_seedance_2_5_video',
  title: 'Seedance 2',
  isDefault: false,
  defaultPriority: 1,
  inputContract: {
    modes: [
      { id: 't2v', slots: [], requiredGroups: [] },
      {
        id: 'i2v',
        slots: [
          {
            field: 'first_frame_slug',
            kind: 'image',
            targets: ['first_frame'],
            min: 0,
            max: 1,
          },
          {
            field: 'last_frame_slug',
            kind: 'image',
            targets: ['last_frame'],
            min: 0,
            max: 1,
          },
        ],
        requiredGroups: [['first_frame_slug', 'last_frame_slug']],
      },
      {
        id: 'r2v',
        slots: [
          {
            field: 'image_slugs',
            kind: 'image',
            targets: ['image'],
            min: 0,
            max: 9,
          },
          {
            field: 'video_slugs',
            kind: 'video',
            targets: ['video'],
            min: 0,
            max: 3,
          },
          {
            field: 'audio_slugs',
            kind: 'audio',
            targets: ['audio'],
            min: 0,
            max: 3,
          },
        ],
        requiredGroups: [['image_slugs', 'video_slugs', 'audio_slugs']],
      },
    ],
  },
  controls: [],
}

const motionControlAction: NotebookGenerationAction = {
  id: 'generation.kling-omni-transformation',
  cellTypes: ['generate_video'],
  provider: 'kie',
  providerLabel: 'Kie',
  family: { id: 'generation.kling-omni-transformation', title: 'Kling 3.0 Omni Transformation' },
  model: 'KlingOmniTransformationRequestSchema',
  operation: 'transformation',
  tool: 'generate_kie_kling_3_0_omni_transformation',
  title: 'Kling 3.0 Omni Transformation',
  isDefault: false,
  defaultPriority: null,
  inputContract: {
    modes: [{
      id: 'transformation',
      slots: [
        {
          field: 'image_refs',
          kind: 'image',
          targets: ['image'],
          min: 0,
          max: 4,
        },
        {
          field: 'video_refs',
          kind: 'video',
          targets: ['video'],
          min: 1,
          max: 1,
        },
      ],
      requiredGroups: [['video_refs']],
    }],
  },
  controls: [],
}

const emptyImageCell: NotebookCell = {
  id: '01900000-0000-7000-8000-000000000001',
  type: 'generate_image',
  slot: { row: 0, column: 0 },
  prompt: '',
}

describe('notebook generation actions', () => {
  it('carries required, optional and unsupported prompt capabilities into the client', () => {
    const catalog = asNotebookGenerationActions({ actions: listNotebookActions() })
    const promptless = catalog.find((action) => action.model === 'machgen:Topaz-Video-Precision')!
    const optional = catalog.find((action) => action.model === 'fal:minimax/h3-max/reframe-video')!
    const required = catalog.find((action) => action.model === 'machgen:MiniMax-H3')!
    expect(promptless.prompt).toBeNull()
    expect(generationRequiresPrompt(promptless)).toBe(false)
    expect(optional.prompt).toMatchObject({ field: 'prompt', required: false })
    expect(generationRequiresPrompt(optional)).toBe(false)
    expect(required.prompt).toMatchObject({ field: 'prompt', required: true })
    expect(generationRequiresPrompt(required)).toBe(true)
    expect(generationRequiresPrompt(actions[0]!)).toBe(true)
  })

  it('parses the generation picker contract and ignores other actions', () => {
    expect(asNotebookGenerationActions({
      actions: [
        { ...actions[0], kind: 'generation' },
        { ...actions[1], kind: 'local' },
      ],
    })).toEqual([actions[0]])
  })

  it('uses the highest-priority compatible default', () => {
    expect(initialGenerationSelection(emptyImageCell, actions)).toEqual({
      provider: 'kie',
      model: 'NanoBananaProRequestSchema',
      operation: 'text_to_image',
      tool: 'generate_kie_nano_banana_pro_text_to_image',
    })
  })

  it('filters actions against connected media and preserves atomic tuples', () => {
    const imageInput = [{ kind: 'image' as const, target: 'image' }]
    expect(compatibleGenerationActions(
      actions,
      'generate_image',
      imageInput,
    ).map((action) => action.tool)).toEqual([
      'generate_kie_nano_banana_pro_text_to_image',
      'generate_image',
    ])
    expect(generationSelectionForAction(actions[1]!)).toEqual({
      provider: 'fal',
      model: 'fal:fal-ai/nano-banana-pro/edit',
      operation: 'edit_image',
      tool: 'generate_image',
    })
  })

  it('offers the fal 0.16.3 models for the inputs they accept', () => {
    const catalog = asNotebookGenerationActions({ actions: listNotebookActions() })
    const models = (
      type: 'generate_image' | 'generate_video',
      inputs: Array<{ kind: 'image' | 'video'; target: string }>,
    ) => compatibleGenerationActions(catalog, type, inputs).map((action) => action.model)

    expect(models('generate_video', [])).toContain('fal:blackforestlabs/flux-3-max/text-to-video')
    expect(models('generate_video', [])).not.toContain('fal:blackforestlabs/flux-3-max/image-to-video')
    expect(models('generate_video', [{ kind: 'image', target: 'image' }])).toContain(
      'fal:blackforestlabs/flux-3-max/keyframes-to-video',
    )
    expect(models('generate_video', [{ kind: 'image', target: 'first_frame' }])).toContain(
      'fal:blackforestlabs/flux-3-max/image-to-video',
    )
    expect(models('generate_video', [
      { kind: 'image', target: 'first_frame' },
      { kind: 'image', target: 'last_frame' },
    ])).toContain('fal:blackforestlabs/flux-3-max/image-to-video')
    expect(models('generate_video', [{ kind: 'video', target: 'video' }])).toContain(
      'fal:minimax/h3-max/reframe-video',
    )
    expect(models('generate_image', [])).toContain('fal:bria/fibo-2/generate')
    expect(models('generate_image', [{ kind: 'image', target: 'image' }])).toEqual(
      expect.arrayContaining(['fal:bria/fibo-2/generate', 'fal:bria/fibo-2/edit']),
    )
    expect(catalog.find((action) => action.id === 'image-edit.bria/fibo-2/edit')).toMatchObject({
      title: 'Fibo 2 Edit',
      provider: 'fal',
    })
  })

  it('offers the MachGen video models for the inputs each one accepts', () => {
    const catalog = asNotebookGenerationActions({ actions: listNotebookActions() })
    const machgen = (inputs: Array<{ kind: 'image' | 'video' | 'audio'; target: string }>) =>
      compatibleGenerationActions(catalog, 'generate_video', inputs)
        .filter((action) => action.provider === 'machgen')
        .map((action) => action.model)
        .sort()
    const all = [
      'machgen:Alibaba-Wan-3.0',
      'machgen:Gemini-Omni-1.2-Flash',
      'machgen:Grok-Imagine-Video',
      'machgen:Grok-Imagine-Video-1.5',
      'machgen:HappyHorse-1.0',
      'machgen:HappyHorse-1.1',
      'machgen:Kling-o3',
      'machgen:Kling-v3',
      'machgen:Kling-v4',
      'machgen:Kling-v4.5-preview',
      'machgen:LTX-2.3-Pro',
      'machgen:MiniMax-H3',
      'machgen:MiniMax-H3-Turbo',
      'machgen:MiniMax-H3-Turbo/hyperflow',
      'machgen:MiniMax-H3-Turbo/pika_h3_flex',
      'machgen:Pixverse-C1',
      'machgen:Pixverse-V6',
      'machgen:Seedance-2.0',
      'machgen:Seedance-2.0-Fast',
      'machgen:Seedance-2.0-Mini',
      'machgen:Seedance-2.5',
      'machgen:Seedance-2.5-Flash',
      'machgen:Seedance-2.6',
      'machgen:Veo-3.1',
      'machgen:Veo-3.1-Fast',
    ]
    const textOnly = ['machgen:Grok-Imagine-Video', 'machgen:Veo-3.1', 'machgen:Veo-3.1-Fast']
    const noTextToVideo = ['machgen:Grok-Imagine-Video-1.5', 'machgen:Kling-v4']
    const withFrames = all.filter((model) => !textOnly.includes(model))
    const framesOnly = ['machgen:Grok-Imagine-Video-1.5']
    const withImages = withFrames.filter((model) => !framesOnly.includes(model))

    expect(machgen([])).toEqual(all.filter((model) => !noTextToVideo.includes(model)))
    expect(machgen([{ kind: 'image', target: 'first_frame' }])).toEqual(withFrames)
    const frames = [
      { kind: 'image' as const, target: 'first_frame' },
      { kind: 'image' as const, target: 'last_frame' },
    ]
    const modes = (model: string, inputs: Array<{ kind: 'image'; target: string }>) =>
      compatibleGenerationModes(catalog.find((action) => action.model === model)!, inputs).map((mode) => mode.id)
    expect(modes('machgen:MiniMax-H3', [frames[1]!])).toEqual(['i2v', 'r2v'])
    expect(modes('machgen:MiniMax-H3-Turbo', [frames[1]!])).toEqual(['i2v', 'r2v'])
    expect(modes('machgen:Kling-v3', frames)).toEqual(['i2v'])
    expect(modes('machgen:Pixverse-V6', frames)).toEqual(['r2v'])
    expect(modes('machgen:Seedance-2.5', [frames[1]!])).toEqual(['r2v'])
    expect(modes('machgen:Seedance-2.0', frames)).toEqual(['i2v', 'r2v'])
    expect(modes('machgen:HappyHorse-1.1', frames)).toEqual(['r2v'])
    expect(modes('machgen:Grok-Imagine-Video-1.5', frames)).toEqual([])
    expect(machgen([{ kind: 'image', target: 'image' }])).toEqual(withImages)
    expect(machgen([{ kind: 'video', target: 'video' }])).toEqual([
      'machgen:Alibaba-Wan-3.0',
      'machgen:Gemini-Omni-1.2-Flash',
      'machgen:Gemini-Omni-1.2-Flash/upscale',
      'machgen:Kling-v4',
      'machgen:MiniMax-H3',
      'machgen:MiniMax-H3-Turbo',
      'machgen:MiniMax-H3-Turbo/hyperflow',
      'machgen:MiniMax-H3-Turbo/pika_h3_flex',
      'machgen:MiniMax-H3/sharpen',
      'machgen:MiniMax-H3/upscale',
      'machgen:Seedance-2.0',
      'machgen:Seedance-2.0-Fast',
      'machgen:Seedance-2.0-Mini',
      'machgen:Seedance-2.5',
      'machgen:Seedance-2.5-Flash',
      'machgen:Seedance-2.6',
      'machgen:Topaz-Video-Generative',
      'machgen:Topaz-Video-Generative-Fast',
      'machgen:Topaz-Video-Precision',
      'machgen:Topaz-Video-Precision-Animation',
    ])
    expect(machgen([{ kind: 'audio', target: 'audio' }]))
      .toEqual(['machgen:Alibaba-Wan-3.0', 'machgen:MiniMax-H3', 'machgen:MiniMax-H3-Turbo', 'machgen:MiniMax-H3-Turbo/hyperflow', 'machgen:MiniMax-H3-Turbo/pika_h3_flex', 'machgen:Seedance-2.5', 'machgen:Seedance-2.5-Flash', 'machgen:Seedance-2.6'])

    const h3 = catalog.find((action) => action.model === 'machgen:MiniMax-H3')!
    expect(generationActionLabel(h3)).toBe('MiniMax H3 (MachGen) · MachGen')
    expect(h3.controls).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'resolution', kind: 'select', options: ['480p', '768p', '1440p'], defaultValue: '1440p' }),
      expect.objectContaining({ name: 'duration', kind: 'number', minimum: 1, maximum: 30, defaultValue: 12 }),
      expect.objectContaining({ name: 'generate_audio', kind: 'boolean', defaultValue: true }),
    ]))
    expect(catalog.find((action) => action.model === 'machgen:Alibaba-Wan-3.0')?.controls.map((control) => control.name))
      .toEqual(['duration', 'resolution', 'seed'])
  })

  it('offers the Seedance 2.5 draft completion as a Kie video model', () => {
    const catalog = asNotebookGenerationActions({ actions: listNotebookActions() })
    const draft = catalog.find((action) => action.model === 'kie:bytedance/seedance-2-5-draft')
    expect(draft).toMatchObject({ provider: 'kie', providerLabel: 'Kie', operation: 'upscale_video', title: 'Seedance 2.5 Draft Complete' })
    expect(draft?.controls).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'draft_task_id', kind: 'text', required: true }),
      expect.objectContaining({ name: 'resolution', kind: 'select', options: ['1080p'], defaultValue: '1080p' }),
    ]))
    expect(compatibleGenerationActions(catalog, 'generate_video', []).map((action) => action.model))
      .toContain('kie:bytedance/seedance-2-5-draft')
  })

  it('resolves saved edit models without offering workflow edits on new generation cells', () => {
    const catalog = asNotebookGenerationActions({ actions: listNotebookActions() })
    const selection = {
      tool: 'edit_image_subjects', provider: 'fal', model: 'fal-ai/nano-banana-pro/edit', operation: 'image_to_image',
    }
    expect(generationActionForSelection(catalog, 'generate_image', selection)?.id)
      .toBe('image-edit.fal-ai/nano-banana-pro/edit')
    expect(generationActionForSelection(catalog, 'generate_image', { ...selection, tool: '' })).toBeNull()
    expect(compatibleGenerationActions(catalog, 'generate_image', [{ kind: 'image', target: 'image' }])
      .some((action) => action.existingCellOnly)).toBe(false)
  })

  it('keeps a saved model that left the catalog instead of substituting another model', () => {
    const catalog = asNotebookGenerationActions({ actions: listNotebookActions() })
    const saved = { provider: 'fal', model: 'fal:creatify/boreal', operation: 'text_to_video', tool: 'generate_video' }
    expect(catalog.some((action) => action.model === saved.model)).toBe(false)
    expect(catalog.some((action) => action.provider === saved.provider
      && action.operation === saved.operation && action.tool === saved.tool)).toBe(true)
    expect(generationActionForSelection(catalog, 'generate_video', saved)).toBeNull()
    expect(initialGenerationSelection({ type: 'generate_video', ...saved }, catalog)).toEqual(saved)
    expect(initialGenerationSelection({ type: 'generate_video', model: saved.model }, catalog))
      .toEqual({ provider: '', model: saved.model, operation: '', tool: '' })
    expect(generationActionForSelection(catalog, 'generate_video', { ...saved, model: '' })?.tool).toBe('generate_video')
  })

  it('keeps a saved cell on a hidden model that still runs, without offering it to new cells', () => {
    const catalog = asNotebookGenerationActions({ actions: listNotebookActions({ includeSavedCellGeneration: true }) })
    const hidden = listModels({ includeHidden: true })
      .find((model) => model.media === 'image' && modelIsHidden(model.entry) && model.entry.retired === undefined)!
    const retired = listModels({ includeHidden: true }).find((model) => model.entry.retired !== undefined)!
    expect(hidden).toBeDefined()
    expect(retired).toBeDefined()
    const saved = { provider: hidden.provider, model: hidden.id, operation: hidden.entry.operations[0]!, tool: 'generate_image' }

    expect(generationActionForSelection(catalog, 'generate_image', saved)).toMatchObject({ model: hidden.id, existingCellOnly: true })
    expect(generationActionForSelection(catalog, 'generate_image', { ...saved, provider: '', operation: '', tool: '' }))
      .toMatchObject({ model: hidden.id })
    expect(initialGenerationSelection({ type: 'generate_image', ...saved }, catalog)).toEqual(saved)
    expect(compatibleGenerationActions(catalog, 'generate_image', []).some((action) => action.model === hidden.id)).toBe(false)
    expect(compatibleGenerationActions(catalog, 'generate_image', [{ kind: 'image', target: 'image' }])
      .some((action) => action.model === hidden.id)).toBe(false)
    expect(catalog.some((action) => action.model === retired.id)).toBe(false)
  })

  it('preserves a configured incompatible action until it is changed', () => {
    const selection = initialGenerationSelection({
      ...emptyImageCell,
      provider: 'kie',
      model: 'GptImage2TextToImageRequestSchema',
      operation: 'text_to_image',
      tool: 'generate_kie_gpt_image_2_text_to_image',
    }, actions, [{ kind: 'image', target: 'image' }])!
    const configured = generationActionForSelection(
      actions,
      'generate_image',
      selection,
    )!
    expect(configured.tool).toBe('generate_kie_gpt_image_2_text_to_image')
    expect(generationActionIsCompatible(
      configured,
      [{ kind: 'image', target: 'image' }],
    )).toBe(false)
  })

  it('maps connected cell types and role-specific targets', () => {
    const source: NotebookCell = {
      ...emptyImageCell,
      id: '01900000-0000-7000-8000-000000000002',
      type: 'image',
    }
    const edge: NotebookEdge = {
      id: '01900000-0000-7000-8000-000000000003',
      source: source.id,
      target: emptyImageCell.id,
      targetInput: 'first_frame',
    }
    expect(generationConnectedInputs(
      emptyImageCell.id,
      [emptyImageCell, source],
      [edge],
    )).toEqual([{ kind: 'image', target: 'first_frame' }])
  })

  it('offers the Grok Imagine 1.5 preview loop frame and numbered keyframes by mode', () => {
    const grok = asNotebookGenerationActions({ actions: listNotebookActions() })
      .find((action) => action.model === 'kie:grok-imagine-video-1-5-preview')!
    expect(grok.inputContract.modes.map((mode) => [mode.id, mode.slots.map((slot) => slot.targets[0])])).toEqual([
      ['i2v', ['first_frame', 'last_frame', 'image', 'keyframe', 'replace_audio']],
      ['loop', ['image', 'loop', 'keyframe', 'replace_audio']],
    ])
    expect(grok.controls.map((control) => control.name)).toEqual(expect.arrayContaining([
      'keyframe_1_seconds', 'keyframe_2_seconds', 'keyframe_3_seconds', 'keyframe_4_seconds',
    ]))
    const target: NotebookCell = { ...emptyImageCell, type: 'generate_video' }
    const still: NotebookCell = { ...emptyImageCell, id: '01900000-0000-7000-8000-000000000020', type: 'image', slot: { row: 0, column: 1 } }
    const pose: NotebookCell = { ...emptyImageCell, id: '01900000-0000-7000-8000-000000000021', type: 'image', slot: { row: 0, column: 2 } }
    const keyframe: NotebookEdge = { id: '01900000-0000-7000-8000-000000000022', source: pose.id, target: target.id, targetInput: 'keyframe' }
    expect(generationInputAttachments(grok, 'loop', target.id, [target, still, pose], [keyframe])).toEqual([
      { sourceCellId: still.id, targetInput: 'image', target: 'image', kind: 'image' },
      { sourceCellId: still.id, targetInput: 'loop', target: 'loop', kind: 'image' },
      { sourceCellId: still.id, targetInput: 'keyframe_2', target: 'keyframe', kind: 'image' },
    ])
    const secondKeyframe: NotebookEdge = { ...keyframe, id: '01900000-0000-7000-8000-000000000023', source: still.id, targetInput: 'keyframe_2' }
    expect(generationConnectedInputs(target.id, [target, still, pose], [keyframe, secondKeyframe])).toEqual([
      { kind: 'image', target: 'keyframe' },
      { kind: 'image', target: 'keyframe' },
    ])
    expect(compatibleGenerationModes(grok, [{ kind: 'image', target: 'loop' }]).map((mode) => mode.id)).toEqual(['loop'])
    expect(compatibleGenerationModes(grok, [{ kind: 'image', target: 'image' }, { kind: 'image', target: 'keyframe' }])
      .map((mode) => mode.id)).toEqual(['i2v'])
  })

  it('keeps per-item keyframe times out of the settings and parses the slot contract', () => {
    const grok = asNotebookGenerationActions({ actions: listNotebookActions() })
      .find((action) => action.model === 'kie:grok-imagine-video-1-5-preview')!
    expect(grok.controls.filter((control) => control.hidden).map((control) => control.name))
      .toEqual(['keyframe_1_seconds', 'keyframe_2_seconds', 'keyframe_3_seconds', 'keyframe_4_seconds'])
    expect(grok.controls.filter((control) => !control.hidden).map((control) => control.name))
      .toEqual(expect.arrayContaining(['aspect_ratio', 'resolution', 'duration']))
    const served = notebookGenerationInputContract(resolveModel(grok.model)).modes
    for (const mode of grok.inputContract.modes) {
      const source = JSON.parse(JSON.stringify(served.find((candidate) => candidate.id === mode.id))) as typeof served[number]
      expect({ label: mode.label, inputs: mode.inputs, limits: mode.limits })
        .toEqual({ label: source.label, inputs: source.inputs, limits: source.limits })
    }
    expect(grok.inputContract.modes.find((mode) => mode.id === 'i2v')!.limits!.map((limit) => limit.message))
      .toEqual(['1080p takes one reference image'])
  })

  it('offers unconnected media through an open generation input', () => {
    const target: NotebookCell = {
      ...emptyImageCell,
      type: 'generate_video',
    }
    const video: NotebookCell = {
      ...emptyImageCell,
      id: '01900000-0000-7000-8000-000000000010',
      type: 'video',
      slot: { row: 0, column: 0 },
    }
    const image: NotebookCell = {
      ...emptyImageCell,
      id: '01900000-0000-7000-8000-000000000011',
      type: 'image',
      slot: { row: 0, column: 1 },
    }
    const edge: NotebookEdge = {
      id: '01900000-0000-7000-8000-000000000012',
      source: video.id,
      target: target.id,
      targetInput: 'video',
    }

    expect(generationInputAttachments(
      seedanceAction,
      'r2v',
      target.id,
      [target, image, video],
      [edge],
    )).toEqual([{
      sourceCellId: image.id,
      targetInput: 'image',
      target: 'image',
      kind: 'image',
    }])
  })

  it('allocates a new named input without replacing an existing reference', () => {
    const target: NotebookCell = {
      ...emptyImageCell,
      type: 'generate_video',
    }
    const firstImage: NotebookCell = {
      ...emptyImageCell,
      id: '01900000-0000-7000-8000-000000000013',
      type: 'image',
    }
    const nextImage: NotebookCell = {
      ...emptyImageCell,
      id: '01900000-0000-7000-8000-000000000014',
      type: 'image',
      slot: { row: 0, column: 1 },
    }
    const edge: NotebookEdge = {
      id: '01900000-0000-7000-8000-000000000015',
      source: firstImage.id,
      target: target.id,
      targetInput: 'image',
    }

    expect(generationInputAttachments(
      seedanceAction,
      'r2v',
      target.id,
      [target, firstImage, nextImage],
      [edge],
    )).toEqual([{
      sourceCellId: nextImage.id,
      targetInput: 'image_2',
      target: 'image',
      kind: 'image',
    }])
  })

  it('omits unresolved descendant media that would create a cycle', () => {
    const target: NotebookCell = {
      ...emptyImageCell,
      type: 'generate_video',
    }
    const descendant: NotebookCell = {
      ...emptyImageCell,
      id: '01900000-0000-7000-8000-000000000016',
      type: 'image',
      slot: { row: 0, column: 1 },
    }
    const available: NotebookCell = {
      ...emptyImageCell,
      id: '01900000-0000-7000-8000-000000000017',
      type: 'image',
      slot: { row: 0, column: 2 },
    }
    const outputEdge: NotebookEdge = {
      id: '01900000-0000-7000-8000-000000000018',
      source: target.id,
      target: descendant.id,
      targetInput: 'media',
    }

    expect(generationInputAttachments(
      seedanceAction,
      'r2v',
      target.id,
      [target, descendant, available],
      [outputEdge],
    )).toEqual([{
      sourceCellId: available.id,
      targetInput: 'image',
      target: 'image',
      kind: 'image',
    }])
  })

  it('offers saved descendant images as additional inputs', () => {
    const target = { ...emptyImageCell, type: 'generate_video' as const }
    const image = {
      ...emptyImageCell,
      id: '01900000-0000-7000-8000-000000000016',
      type: 'image' as const,
      slot: { row: 0, column: 1 },
      outputArtifactId: '01900000-0000-7000-8000-000000000017',
    }
    const edge = {
      id: '01900000-0000-7000-8000-000000000018',
      source: target.id,
      target: image.id,
      targetInput: 'media',
    }
    expect(generationInputAttachments(
      seedanceAction,
      'r2v',
      target.id,
      [target, image],
      [edge],
    )).toEqual([{
      sourceCellId: image.id,
      targetInput: 'image',
      target: 'image',
      kind: 'image',
    }])
  })

  it('treats extracted-frame image cells as image sources', () => {
    const extractedFrame: NotebookCell = {
      ...emptyImageCell,
      id: '01900000-0000-7000-8000-000000000004',
      type: 'image',
      inputs: { mediaRole: 'extract-frame-output', frameMode: 'first' },
    }
    const edge: NotebookEdge = {
      id: '01900000-0000-7000-8000-000000000005',
      source: extractedFrame.id,
      target: emptyImageCell.id,
      targetInput: 'image',
    }
    expect(generationInputKind(extractedFrame)).toBe('image')
    expect(generationConnectedInputs(
      emptyImageCell.id,
      [emptyImageCell, extractedFrame],
      [edge],
    )).toEqual([{
      kind: 'image',
      target: 'image',
    }])
  })

  it('adds providers to every model label', () => {
    expect(generationActionLabel(actions[0]!)).toBe('Nano Banana Pro · Kie')
    expect(generationActionLabel(actions[2]!)).toBe('GPT Image 2 · Kie')
  })

  it('surfaces compatible generation types with concise labels', () => {
    expect(compatibleGenerationModes(
      geminiAction,
      [{ kind: 'video', target: 'video' }],
    ).map((mode) => mode.id)).toEqual(['v2v'])
    expect(generationModeLabel('r2v')).toBe('R2V · Reference to video')
  })

  it('normalizes a generic image plus last frame into frame mode', () => {
    const inputs = [
      { kind: 'image' as const, target: 'image' },
      { kind: 'image' as const, target: 'last_frame' },
    ]
    expect(compatibleGenerationModes(seedanceAction, inputs)
      .map((mode) => mode.id)).toEqual(['i2v', 'r2v'])
    expect(initialGenerationMode(seedanceAction, inputs, 'default')).toBe('i2v')
    expect(compatibleGenerationModes(seedanceAction, [
      ...inputs,
      { kind: 'image', target: 'first_frame' },
    ]).map((mode) => mode.id)).toEqual(['r2v'])
  })

  it('offers Kling Omni transformation for a character image and motion video', () => {
    expect(compatibleGenerationActions(
      [motionControlAction],
      'generate_video',
      [{ kind: 'image', target: 'image' }],
    )).toEqual([])
    expect(compatibleGenerationActions(
      [motionControlAction],
      'generate_video',
      [
        { kind: 'image', target: 'image' },
        { kind: 'video', target: 'video' },
      ],
    ).map((action) => action.tool)).toEqual([
      'generate_kie_kling_3_0_omni_transformation',
    ])
  })

  it('materializes control defaults alongside explicit settings', () => {
    expect(effectiveGenerationSettings([
      {
        name: 'duration',
        label: 'Duration',
        kind: 'number',
        valueType: 'number',
        required: true,
        defaultValue: 6,
        options: [],
        description: 'Duration',
      },
      {
        name: 'resolution',
        label: 'Resolution',
        kind: 'select',
        valueType: 'string',
        required: false,
        defaultValue: '480p',
        options: ['480p', '720p'],
        description: 'Resolution',
      },
      {
        name: 'aspect_ratio',
        label: 'Aspect ratio',
        kind: 'select',
        valueType: 'string',
        required: false,
        defaultValue: '16:9',
        options: ['16:9', '9:16'],
        description: 'Aspect ratio',
      },
      {
        name: 'nsfw_checker',
        label: 'NSFW checker',
        kind: 'boolean',
        valueType: 'boolean',
        required: false,
        defaultValue: false,
        options: [],
        description: 'NSFW checker',
      },
    ], {
      aspect_ratio: '9:16',
    })).toEqual({
      duration: 6,
      resolution: '480p',
      aspect_ratio: '9:16',
      nsfw_checker: false,
    })
  })

  it('uses Gemini by default and Seedance for unsupported media combinations', () => {
    const videoActions = [geminiAction, seedanceAction]
    expect(compatibleGenerationActions(
      videoActions,
      'generate_video',
      [],
    ).map((action) => action.tool)).toEqual([
      geminiAction.tool,
      seedanceAction.tool,
    ])
    expect(compatibleGenerationActions(
      videoActions,
      'generate_video',
      [{ kind: 'audio', target: 'audio' }],
    ).map((action) => action.tool)).toEqual([seedanceAction.tool])
    expect(compatibleGenerationActions(
      videoActions,
      'generate_video',
      [
        { kind: 'image', target: 'image' },
        { kind: 'video', target: 'video' },
      ],
    ).map((action) => action.tool)).toEqual([
      geminiAction.tool,
      seedanceAction.tool,
    ])
    expect(compatibleGenerationActions(
      videoActions,
      'generate_video',
      [
        { kind: 'image', target: 'first_frame' },
        { kind: 'image', target: 'last_frame' },
      ],
    ).map((action) => action.tool)).toEqual([geminiAction.tool, seedanceAction.tool])
    expect(compatibleGenerationActions(
      videoActions,
      'generate_video',
      [
        { kind: 'image', target: 'first_frame' },
        { kind: 'audio', target: 'audio' },
      ],
    ).map((action) => action.tool)).toEqual([seedanceAction.tool])
  })
})
