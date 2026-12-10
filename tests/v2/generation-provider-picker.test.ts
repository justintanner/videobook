import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { GenerationBody } from '../../src/components/videobook/confirm/bodies/GenerationBody'
import { listNotebookActions } from '../../server/src/notebook-action-catalog'
import {
  asNotebookGenerationActions,
  compatibleGenerationModes,
  generationActionIsCompatible,
  type GenerationConnectedInput,
  type NotebookGenerationAction,
} from '../../src/videobook/notebook-generation-actions'
import {
  actionForFamily,
  generationFamilyGroups,
  generationProviderOptions,
  generationTypeOptions,
} from '../../src/videobook/generation-provider-picker'

const catalog = asNotebookGenerationActions({ actions: listNotebookActions() })
  .map(action => ({ ...action, available: true }))
const imageActions = catalog.filter(action => action.cellTypes.includes('generate_image') && !action.existingCellOnly)
const videoActions = catalog.filter(action => action.cellTypes.includes('generate_video'))
const sunburst = 'image:gpt-image-2-6-sunburst'

function compatibleWith(inputs: GenerationConnectedInput[]) {
  return (action: NotebookGenerationAction) => generationActionIsCompatible(action, inputs)
}

function unavailable(actions: NotebookGenerationAction[], hidden: (action: NotebookGenerationAction) => boolean) {
  return actions.map(action => hidden(action) ? { ...action, available: false } : action)
}

describe('generation provider picker', () => {
  it('parses the family and variant and falls back to the action itself', () => {
    expect(catalog.find(action => action.model === 'fal:bytedance/seedance-2.5/us/text-to-video')).toMatchObject({
      family: { id: 'video:seedance-2-5', title: 'Seedance 2.5' },
      variant: 'US',
    })
    expect(catalog.find(action => action.model === 'kie:bytedance/seedance-2-5')).not.toHaveProperty('variant')
    const [bare] = asNotebookGenerationActions({ actions: [{
      ...listNotebookActions().find(action => action.model === 'kie:nano-banana-2-1'),
      family: undefined,
      variant: undefined,
    }] })
    expect(bare).toMatchObject({ family: { id: 'generation.kie:nano-banana-2-1', title: 'Nano Banana 2.1' } })
    expect(bare).not.toHaveProperty('variant')
  })

  it('lists one row per family ranked by its best available endpoint', () => {
    const groups = generationFamilyGroups(imageActions, 't2i')
    expect(groups.map(group => group.label)).toEqual(['Frontier models', 'Other models'])
    const [frontier] = groups
    expect(frontier!.rows[0]).toMatchObject({ family: { id: sunburst, title: 'GPT Image 2.6 Sunburst' }, ranking: { type: 't2i', rank: 1 }, available: true })
    expect(frontier!.rows[0]!.actions.map(action => action.provider).sort()).toEqual(['fal', 'fal', 'kie', 'kie', 'machgen', 'nunchux', 'openai', 'wavespeed', 'wavespeed'])
    expect(frontier!.rows.map(row => row.ranking!.rank)).toEqual(frontier!.rows.map(row => row.ranking!.rank).sort((left, right) => left - right))
    const ids = groups.flatMap(group => group.rows.map(row => row.family.id))
    expect(ids).toEqual([...new Set(ids)])
    expect(ids.length).toBe(new Set(imageActions.map(action => action.family.id)).size)
  })

  it('keeps a family available while any provider is, and unranked once its ranked endpoints are not', () => {
    const rankedGone = unavailable(imageActions, action => action.family.id === sunburst && Boolean(action.frontier?.some(ranking => ranking.type === 't2i')))
    const rankedGoneGroups = generationFamilyGroups(rankedGone, 't2i')
    const other = rankedGoneGroups.find(group => group.label === 'Other models')!
    expect(other.rows.find(row => row.family.id === sunburst)).toMatchObject({ available: true })
    expect(other.rows.find(row => row.family.id === sunburst)).not.toHaveProperty('ranking')
    const allGone = unavailable(imageActions, action => action.family.id === sunburst)
    const unavailableGroup = generationFamilyGroups(allGone, 't2i').find(group => group.label === 'Unavailable · provider not configured')!
    expect(unavailableGroup.rows.map(row => row.family.id)).toEqual([sunburst])
    expect(unavailableGroup.rows[0]).toMatchObject({ available: false, ranking: { rank: 1 } })
  })

  it('offers one endpoint per provider that fits the request, with its availability and compatibility', () => {
    const text = generationProviderOptions(imageActions, sunburst, { frontierType: 't2i', compatible: compatibleWith([]) })
    expect(text.map(option => [option.label, option.action.model])).toEqual([
      ['Fal', 'fal:openai/gpt-image-2.6/sunburst/text-to-image'],
      ['Kie', 'kie:gpt-image-2-6/sunburst-text-to-image'],
      ['MachGen', 'machgen:GPT-Image-2.6-Sunburst'],
      ['Nunchux', 'nunchux:gpt-image-2.6-sunburst'],
      ['OpenAI', 'openai:gpt-image-2.6-sunburst'],
      ['WaveSpeed', 'wavespeed:openai/gpt-image-2.6-sunburst/text-to-image'],
    ])
    for (const option of text) {
      expect(option).toMatchObject({ ranking: { type: 't2i', rank: 1 }, available: true, compatible: true })
    }
    const edit = generationProviderOptions(imageActions, sunburst, { frontierType: 'i2i', compatible: compatibleWith([{ kind: 'image', target: 'image' }]) })
    expect(edit.map(option => [option.label, option.action.model])).toEqual([
      ['Fal', 'fal:openai/gpt-image-2.6/sunburst/edit'],
      ['Kie', 'kie:gpt-image-2-6/sunburst-image-to-image'],
      ['MachGen', 'machgen:GPT-Image-2.6-Sunburst'],
      ['Nunchux', 'nunchux:gpt-image-2.6-sunburst'],
      ['OpenAI', 'openai:gpt-image-2.6-sunburst'],
      ['WaveSpeed', 'wavespeed:openai/gpt-image-2.6-sunburst/edit'],
    ])
    expect(edit.every(option => option.compatible && option.ranking?.type === 'i2i')).toBe(true)
  })

  it('names variants beside the provider and marks endpoints the inputs do not fit', () => {
    const seedance = generationProviderOptions(videoActions, 'video:seedance-2-5', { frontierType: 't2v', compatible: compatibleWith([]) })
    expect(seedance.map(option => option.label)).toEqual(['Fal', 'Fal · US', 'Kie', 'MachGen', 'Nunchux', 'WaveSpeed'])
    expect(seedance.find(option => option.label === 'Fal · US')?.action.model).toBe('fal:bytedance/seedance-2.5/us/text-to-video')
    const frames = compatibleWith([{ kind: 'image', target: 'first_frame' }])
    const framed = generationProviderOptions(videoActions, 'video:seedance-2-5', { frontierType: 'i2v', compatible: frames })
    expect(framed.find(option => option.label === 'Fal')?.action.model).toBe('fal:bytedance/seedance-2.5/image-to-video')
    expect(framed.every(option => option.compatible)).toBe(true)
    const flux = generationProviderOptions(videoActions, 'video:flux-3', { frontierType: 't2v', compatible: compatibleWith([]) })
    expect(flux.map(option => option.label)).toEqual(['Fal', 'Fal · First/Last Frame', 'Fal · Keyframes', 'WaveSpeed'])
    expect(flux.find(option => option.label === 'Fal')?.action.model).toBe('fal:blackforestlabs/flux-3/text-to-video')
    const keyframes = flux.find(option => option.label === 'Fal · Keyframes')!
    expect(keyframes).toMatchObject({ compatible: false })
    expect(keyframes).not.toHaveProperty('ranking')
    const draft = generationProviderOptions(videoActions, 'video:flux-3-draft', { frontierType: 't2v', compatible: compatibleWith([]) })
    expect(draft.find(option => option.label === 'Fal')?.action.model).toBe('fal:blackforestlabs/flux-3/text-to-video/draft')
  })

  it('lists who serves the model and leaves its tiers, such as Wan 3.0 Prime, to the Model select', () => {
    const references = compatibleWith([{ kind: 'image', target: 'image' }, { kind: 'video', target: 'video' }])
    const wan = generationProviderOptions(videoActions, 'video:wan-3-0', {
      frontierType: 'r2v',
      compatible: references,
      selectedId: 'generation.kie:wan/3-0-video',
    })
    expect(wan.filter(option => /prime/i.test(`${option.label} ${option.action.model}`))).toEqual([])
    expect(wan.map(option => option.label).sort()).toEqual(['Alibaba', 'Fal', 'Kie', 'MachGen', 'Nunchux', 'WaveSpeed'])
    const prime = generationProviderOptions(videoActions, 'video:wan-3-0-prime', { frontierType: 'r2v', compatible: references })
    expect(prime.map(option => [option.label, option.action.model])).toEqual([
      ['Alibaba', 'alibaba:wan3.0-video-prime'],
      ['Fal', 'fal:alibaba/wan-3.0-prime/reference-to-video'],
      ['Kie', 'kie:wan/3-0-video-prime'],
      ['Nunchux', 'nunchux:wan3.0-video-prime'],
      ['WaveSpeed', 'wavespeed:alibaba/wan-3.0-prime/reference-to-video'],
    ])
    const models = generationFamilyGroups(videoActions, 'r2v').flatMap(group => group.rows.map(row => row.family.title))
    expect(models).toEqual(expect.arrayContaining(['Wan 3.0', 'Wan 3.0 Prime', 'H3 Max', 'H3 Max Turbo']))
    expect(actionForFamily(videoActions, 'video:wan-3-0-prime', { frontierType: 'r2v', compatible: references, currentProvider: 'fal' })?.model)
      .toBe('fal:alibaba/wan-3.0-prime/reference-to-video')
  })

  it('keeps the current provider when it serves the new family, else takes the best ranked usable endpoint', () => {
    const options = { frontierType: 't2i' as const, compatible: compatibleWith([]) }
    expect(actionForFamily(imageActions, 'image:nano-banana-3', { ...options, currentProvider: 'wavespeed' })?.model)
      .toBe('wavespeed:google/nano-banana-3/text-to-image')
    expect(actionForFamily(imageActions, 'image:nano-banana-3', { ...options, currentProvider: 'xai' })?.model)
      .toBe('fal:google/nano-banana-3')
    const falGone = unavailable(imageActions, action => action.provider === 'fal')
    expect(actionForFamily(falGone, 'image:nano-banana-3', { ...options, currentProvider: 'fal' })?.model)
      .toBe('google:gemini-nano-banana-3')
    const ranksOnlyOnWaveSpeed = imageActions.map(action => action.family.id === 'image:nano-banana-3' && action.provider !== 'wavespeed' ? { ...action, frontier: [] } : action)
    expect(actionForFamily(ranksOnlyOnWaveSpeed, 'image:nano-banana-3', { ...options, currentProvider: 'xai' })?.model)
      .toBe('wavespeed:google/nano-banana-3/text-to-image')
    const noneUsable = unavailable(imageActions, action => action.family.id === sunburst)
    expect(actionForFamily(noneUsable, sunburst, options)?.model).toBe('fal:openai/gpt-image-2.6/sunburst/text-to-image')
    expect(actionForFamily(imageActions, 'image:no-such-family', options)).toBeNull()
  })

  it('prefers a remembered usable provider, then the current one, and still falls back when none are usable', () => {
    const options = { frontierType: 't2i' as const, compatible: compatibleWith([]) }
    expect(actionForFamily(imageActions, sunburst, { ...options, currentProvider: 'kie', rememberedProvider: 'wavespeed' })?.model)
      .toBe('wavespeed:openai/gpt-image-2.6-sunburst/text-to-image')
    expect(actionForFamily(imageActions, sunburst, { ...options, rememberedProvider: 'wavespeed' })?.model)
      .toBe('wavespeed:openai/gpt-image-2.6-sunburst/text-to-image')
    const wavespeedGone = unavailable(imageActions, action => action.provider === 'wavespeed')
    expect(actionForFamily(wavespeedGone, sunburst, { ...options, currentProvider: 'kie', rememberedProvider: 'wavespeed' })?.model)
      .toBe('kie:gpt-image-2-6/sunburst-text-to-image')
    expect(actionForFamily(imageActions, sunburst, {
      frontierType: 't2i',
      compatible: (action) => action.provider !== 'wavespeed',
      currentProvider: 'fal',
      rememberedProvider: 'wavespeed',
    })?.provider).toBe('fal')
    expect(actionForFamily(imageActions, sunburst, { ...options, currentProvider: 'kie', rememberedProvider: 'xai' })?.model)
      .toBe('kie:gpt-image-2-6/sunburst-text-to-image')
    const noneUsable = unavailable(imageActions, action => action.family.id === sunburst)
    expect(actionForFamily(noneUsable, sunburst, { ...options, currentProvider: 'kie', rememberedProvider: 'wavespeed' })?.model)
      .toBe('fal:openai/gpt-image-2.6/sunburst/text-to-image')
  })

  it('falls back to the first usable endpoint in catalog order for an unranked family', () => {
    const unranked = generationProviderOptions(imageActions, 'image:seedream-5-flash', { frontierType: 't2i', compatible: compatibleWith([]) })
    expect(unranked.map(option => [option.label, option.action.model])).toEqual([
      ['Fal', 'fal:bytedance/seedream/v5/flash/text-to-image'],
      ['Kie', 'kie:seedream/5-flash-text-to-image'],
    ])
    const falGone = unavailable(imageActions, action => action.provider === 'fal')
    expect(actionForFamily(falGone, 'image:seedream-5-flash', { frontierType: 't2i', compatible: compatibleWith([]), currentProvider: 'fal' })?.model)
      .toBe('kie:seedream/5-flash-text-to-image')
  })

  it('lists each provider once, keeping the selected endpoint as its row even when the inputs do not fit it', () => {
    const fal = (id: string) => `generation.fal:openai/gpt-image-2.6/sunburst/${id}`
    const edit = { frontierType: 'i2i' as const, compatible: compatibleWith([{ kind: 'image', target: 'image' }]) }
    const stale = generationProviderOptions(imageActions, sunburst, { ...edit, selectedId: fal('text-to-image') })
    expect(stale.map(option => option.action.provider)).toEqual([...new Set(stale.map(option => option.action.provider))])
    expect(stale.filter(option => option.action.provider === 'fal').map(option => [option.label, option.action.id, option.compatible])).toEqual([
      ['Fal', fal('text-to-image'), false],
    ])
    expect(stale.find(option => option.action.provider === 'kie')?.label).toBe('Kie')
    const vidu = generationProviderOptions(videoActions, 'video:vidu-q4', { frontierType: 'r2v', compatible: compatibleWith([{ kind: 'image', target: 'image' }]) })
    expect(vidu.map(option => [option.label, option.action.model])).toEqual([['Kie', 'kie:vidu-q4/reference-to-video']])
    const selected = generationProviderOptions(videoActions, 'video:vidu-q4', {
      frontierType: 'r2v',
      compatible: compatibleWith([{ kind: 'image', target: 'image' }]),
      selectedId: 'generation.kie:vidu-q4/image-to-video',
    })
    expect(selected.map(option => [option.label, option.action.model])).toEqual([['Kie', 'kie:vidu-q4/image-to-video']])
  })

  it('offers the provider\'s other endpoints as generation types, each reaching its own endpoint and mode', () => {
    const current = imageActions.find(action => action.model === 'fal:openai/gpt-image-2.6/sunburst/text-to-image')!
    const allModes = (action: NotebookGenerationAction) => action.inputContract.modes
    expect(generationTypeOptions(imageActions, current, allModes).map(option => [option.value, option.action.model, option.modeId])).toEqual([
      ['t2i', 'fal:openai/gpt-image-2.6/sunburst/text-to-image', 'default'],
      ['i2i', 'fal:openai/gpt-image-2.6/sunburst/edit', 'default'],
    ])
    const vidu = videoActions.find(action => action.model === 'kie:vidu-q4/image-to-video')!
    expect(generationTypeOptions(videoActions, vidu, allModes).map(option => [option.value, option.action.model])).toEqual([
      ['i2v', 'kie:vidu-q4/image-to-video'],
      ['r2v', 'kie:vidu-q4/reference-to-video'],
    ])
    const kie = videoActions.find(action => action.model === 'kie:wan/3-0-video')!
    expect(generationTypeOptions(videoActions, kie, allModes).map(option => [option.value, option.action.model, option.modeId])).toEqual([
      ['t2v', 'kie:wan/3-0-video', 't2v'],
      ['i2v', 'kie:wan/3-0-video', 'i2v'],
      ['r2v', 'kie:wan/3-0-video', 'r2v'],
    ])
    const inputs: GenerationConnectedInput[] = [{ kind: 'image', target: 'image' }, { kind: 'video', target: 'video' }]
    const wavespeed = videoActions.find(action => action.model === 'wavespeed:alibaba/wan-3.0/reference-to-video')!
    expect(generationTypeOptions(videoActions, wavespeed, action => compatibleGenerationModes(action, inputs))
      .map(option => [option.value, option.action.model])).toEqual([
      ['r2v', 'wavespeed:alibaba/wan-3.0/reference-to-video'],
      ['v2v', 'wavespeed:alibaba/wan-3.0/video-edit'],
    ])
  })

  it('renders a family Model select, one row per provider with its configuration and compatibility, and the provider\'s types', () => {
    const current = imageActions.find(action => action.model === 'fal:openai/gpt-image-2.6/sunburst/edit')!
    const pickerActions = unavailable(imageActions, action => action.provider === 'machgen')
    const html = renderToStaticMarkup(createElement(GenerationBody, {
      actions: pickerActions,
      busy: false,
      draft: {
        action: current,
        cell: { id: '00000000-0000-7000-8000-000000000001', type: 'generate_image', slot: { row: 0, column: 0 }, prompt: 'A tree', inputs: {} },
        connections: [], sourceCellIds: [], sourceAddresses: [],
      },
      modes: current.inputContract.modes,
      isActionCompatible: action => action.provider !== 'wavespeed' && generationActionIsCompatible(action, [{ kind: 'image', target: 'image' }]),
      preview: null, previewError: null, previewLoading: false, previewStale: false,
      sources: [{ cellId: '00000000-0000-7000-8000-000000000002', address: 'a1', type: 'image', targetInput: 'image', asset: null }],
      sourceOptions: [],
      onActionChange: () => undefined, onAddSource: () => undefined,
      onModeChange: () => undefined, onPromptChange: () => undefined,
      onRefreshPreview: () => undefined, onRemoveSource: () => undefined,
      onSelectSource: () => undefined, onSettingChange: () => undefined,
    }))
    expect(html).toContain(`<option value="${sunburst}" selected="">#2 · GPT Image 2.6 Sunburst · Elo `)
    expect(html).not.toMatch(/<select aria-label="Generation model"[^]*?Sunburst · Fal/u)
    expect(html).toContain('<select aria-label="Generation provider">')
    expect(html).toContain(`<option value="${current.id}" selected="">Fal</option>`)
    expect(html).toContain('<option value="generation.kie:gpt-image-2-6/sunburst-image-to-image">Kie</option>')
    expect(html).toContain('<option value="generation.machgen:GPT-Image-2.6-Sunburst" disabled="">MachGen · not configured</option>')
    expect(html).toContain('<option value="generation.wavespeed:openai/gpt-image-2.6-sunburst/edit">WaveSpeed · incompatible</option>')
    expect(html).not.toMatch(/USD|dynamic/u)
    expect(html).toContain('<option value="t2i" data-action="generation.fal:openai/gpt-image-2.6/sunburst/text-to-image">T2I · Text to image</option>')
    expect(html).toContain(`<option value="i2i" data-action="${current.id}" selected="">I2I · Image to image</option>`)
  })
})
