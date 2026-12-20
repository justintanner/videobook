import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { listNotebookActions } from '../../server/src/notebook-action-catalog'
import { asNotebookGenerationActions, initialGenerationSelection } from '../../src/videobook/notebook-generation-actions'
import { WorkspaceActionField } from '../../src/components/videobook/WorkspaceActionField'
import { frontierPickerGroups, generationFrontierType, generationModelChoices } from '../../src/videobook/generation-frontier'
import { GenerationBody } from '../../src/components/videobook/confirm/bodies/GenerationBody'

const actions = asNotebookGenerationActions({ actions: listNotebookActions() })
  .filter(action => action.cellTypes.includes('generate_image'))
  .map(action => ({ ...action, available: true }))
const nano = actions.find(action => action.model === 'kie:nano-banana-3')!
const sunburst = actions.find(action => action.model === 'kie:gpt-image-2-5-sunburst-text-to-image')!
const flare = actions.find(action => action.model === 'kie:gpt-image-2-5-flare-text-to-image')!
const sunburst26 = actions.find(action => action.model === 'fal:openai/gpt-image-2.6/sunburst/text-to-image')!
const kling = actions.find(action => action.model === 'kie:kling-4-0/image')!
const gptImage2 = actions.find(action => action.model === 'openai:gpt-image-2')!

describe('frontier model picker', () => {
  it('ranks configured models while retaining other model order and default selection', () => {
    const groups = frontierPickerGroups(actions, 't2i')
    const ranked = groups[0]!.rows
    expect(ranked[0]!.action.id).toBe(sunburst26.id)
    expect(ranked[0]!.ranking).toMatchObject({ type: 't2i', rank: 1 })
    expect(ranked.map(row => row.ranking!.rank)).toEqual(ranked.map(row => row.ranking!.rank).sort((a, b) => a - b))
    expect(groups[1]!.rows.map(row => row.action)).toEqual(actions.filter(action => !action.frontier?.some(row => row.type === 't2i')))
    expect(initialGenerationSelection({ type: 'generate_image' }, actions)?.model).toBe(nano.model)
    expect(initialGenerationSelection({ type: 'generate_image', model: flare.model }, actions)?.model).toBe(flare.model)
  })

  it('ranks Muse Video 2 on the 2026-12-17 text, image and reference boards, leaves HeyGen off text-to-video and keeps Kling 4 only on the reference board it holds', () => {
    const videoActions = asNotebookGenerationActions({ actions: listNotebookActions() })
      .filter(action => action.cellTypes.includes('generate_video'))
      .map(action => ({ ...action, available: true }))
    for (const [type, suffix, rank] of [['t2v', 'text-to-video', 1], ['i2v', 'image-to-video', 3], ['r2v', 'reference-to-video', 1]] as const) {
      const groups = frontierPickerGroups(videoActions, type)
      expect(groups[0]!.rows.find(row => row.action.model === `fal:meta/muse-video-2/${suffix}`)?.ranking, type).toMatchObject({ type, rank })
    }
    expect(frontierPickerGroups(videoActions, 't2v')[1]!.rows.some(row => row.action.model === 'fal:heygen/heygen-video/text-to-video')).toBe(true)
    expect(frontierPickerGroups(videoActions, 't2v')[1]!.rows.some(row => row.action.model === 'fal:kling/v4/text-to-video')).toBe(true)
    expect(frontierPickerGroups(videoActions, 'r2v')[0]!.rows.find(row => row.action.model === 'fal:kling/v4/reference-to-video')?.ranking)
      .toMatchObject({ type: 'r2v', rank: 10 })
  })

  it('ranks Kie HappyWan, PixVerse V7 and Kling 4 keyframes on the image-to-video board and keeps the Grok 1.5 preview and the other apicity 0.18.1 Kie video models in the other group', () => {
    const videoActions = asNotebookGenerationActions({ actions: listNotebookActions() })
      .filter(action => action.cellTypes.includes('generate_video'))
      .map(action => ({ ...action, available: true }))
    const [ranked, other] = frontierPickerGroups(videoActions, 'i2v')
    expect(ranked!.rows.find(row => row.action.model === 'kie:happywan/video')?.ranking).toMatchObject({ type: 'i2v', rank: 1 })
    expect(ranked!.rows.find(row => row.action.model === 'kie:pixverse-v7/image-to-video')?.ranking).toMatchObject({ type: 'i2v', rank: 2 })
    expect(ranked!.rows.find(row => row.action.model === 'kie:muse/video-2-0')?.ranking).toMatchObject({ type: 'i2v', rank: 3 })
    expect(ranked!.rows.find(row => row.action.model === 'kie:kling-4.0/keyframe-to-video')?.ranking).toMatchObject({ type: 'i2v', rank: 10 })
    for (const model of ['grok-imagine-video-1-5-preview', 'kling-4.0/reference-to-video', 'pixverse-v6-max/text-to-video', 'pixverse-v6-max/image-to-video', 'omnihuman-2-0']) {
      expect(other!.rows.some(row => row.action.model === `kie:${model}`), model).toBe(true)
    }
    const choices = videoActions.map(action => ({ value: action.model, label: action.title, available: true, frontier: action.frontier }))
    for (const refs of [{ loop: ['@a1'] }, { keyframe: ['@a1', '@a2'] }]) {
      const picked = generationModelChoices(choices, 'video', { refs })
      expect(picked.find(choice => choice.value === 'kie:kling-4.0/keyframe-to-video'))
        .toMatchObject({ group: 'Frontier models', label: expect.stringMatching(/^#10 · /u) })
      expect(picked.find(choice => choice.value === 'kie:grok-imagine-video-1-5-preview')).toMatchObject({ group: 'Other models' })
    }
  })

  it('selects the matching operation board, including explicit video reference/edit modes', () => {
    expect(generationFrontierType('generate_image', 'default', 'text_to_image', [])).toBe('t2i')
    expect(generationFrontierType('generate_image', 'default', 'text_to_image', [{ type: 'prompt' }])).toBe('t2i')
    expect(generationFrontierType('generate_image', 'default', 'text_to_image', [{ type: 'image' }])).toBe('i2i')
    for (const mode of ['t2v', 'i2v', 'r2v', 'v2v']) {
      expect(generationFrontierType('generate_video', mode, 'text_to_video', [])).toBe(mode)
    }
    for (const targetInput of ['first_frame', 'last_frame', 'loop', 'keyframe', 'keyframe_2']) {
      expect(generationFrontierType('generate_video', 'default', 'text_to_video', [{ type: 'image', targetInput }]), targetInput).toBe('i2v')
    }
    expect(generationFrontierType('generate_video', 'default', 'edit_video', [])).toBe('v2v')
    expect(generationFrontierType('generate_video', 'default', 'reference_to_video', [{ type: 'video' }])).toBe('r2v')
    expect(generationFrontierType('generate_audio', 'default', 'speech', [])).toBeNull()
  })

  it('ranks the generic command model field by its current operation and preserves its value', () => {
    const choices = actions.map(action => ({ value: action.model, label: action.title, available: action.model !== sunburst.model, frontier: action.frontier }))
    const text = generationModelChoices(choices, 'image', { operation: 'text_to_image' })
    const edit = generationModelChoices(choices, 'image', { operation: 'edit_image' })
    expect(text.find(choice => choice.value === gptImage2.model)).toMatchObject({ group: 'Frontier models', label: expect.stringMatching(/^#7 · /u), detail: expect.stringContaining('Elo 1198') })
    expect(edit.find(choice => choice.value === gptImage2.model)).toMatchObject({ group: 'Other models', detail: expect.not.stringContaining('Elo') })
    const html = renderToStaticMarkup(createElement(WorkspaceActionField, {
      name: 'model', schema: { type: 'string' }, value: gptImage2.model,
      choices: { model: text }, onChange: () => undefined,
    }))
    expect(html).toContain('optgroup label="Frontier models"')
    expect(html).toContain('optgroup label="Other models"')
    expect(html).toContain(`value="${sunburst.model}" disabled=""`)
    expect(html).toContain(`value="${gptImage2.model}" selected=""`)
  })

  it('renders the provider\'s ranked models, a divider, no price and disabled unavailable models without switching selection', () => {
    const unavailable = { ...sunburst, available: false }
    const other = actions.find(action => action.provider === 'kie' && !action.frontier?.length)!
    const alibaba = actions.find(action => action.provider === 'alibaba')!
    const html = renderToStaticMarkup(createElement(GenerationBody, {
      actions: [kling, other, unavailable, flare, alibaba],
      busy: false,
      draft: {
        action: kling,
        cell: { id: '00000000-0000-7000-8000-000000000001', type: 'generate_image', slot: { row: 0, column: 0 }, prompt: 'A tree' },
        connections: [], sourceCellIds: [], sourceAddresses: [],
      },
      modes: kling.inputContract.modes,
      preview: null, previewError: null, previewLoading: false, previewStale: false,
      sources: [], sourceOptions: [],
      onActionChange: () => undefined, onAddSource: () => undefined,
      onModeChange: () => undefined, onPromptChange: () => undefined,
      onRefreshPreview: () => undefined, onRemoveSource: () => undefined,
      onSelectSource: () => undefined, onSettingChange: () => undefined,
    }))
    expect(html).toContain('optgroup label="Frontier models"')
    expect(html).toContain('optgroup label="Other models"')
    expect(html).toContain('Unavailable · provider not configured')
    expect(html).toContain('Elo 1213')
    expect(html).toContain(`<option value="${kling.id}" selected="">#10 · Kling 4.0 Image · Elo 1177</option>`)
    expect(html).toContain('<select aria-label="Generation provider"><option value="alibaba">Alibaba</option><option value="kie" selected="">Kie</option></select>')
    expect(html).toContain(`value="${sunburst.id}" disabled=""`)
    expect(html).not.toContain(`value="${alibaba.id}"`)
    expect(html.indexOf(`value="${flare.id}"`)).toBeLessThan(html.indexOf(`value="${kling.id}"`))
  })
})
