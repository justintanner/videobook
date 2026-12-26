import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { GenerationBody } from '../../src/components/videobook/confirm/bodies/GenerationBody'
import { generationInputMismatch } from '../../server/src/generation-input-policy'
import { listNotebookActions } from '../../server/src/notebook-action-catalog'
import {
  asNotebookGenerationActions,
  compatibleGenerationModes,
  generationActionIsCompatible,
  type GenerationConnectedInput,
  type NotebookGenerationAction,
} from '../../src/videobook/notebook-generation-actions'
import {
  actionForProvider,
  generationModelGroupsForProvider,
  generationProviderFilterOptions,
  generationTypeOptions,
} from '../../src/videobook/generation-provider-picker'

const catalog = asNotebookGenerationActions({ actions: listNotebookActions() })
  .map(action => ({ ...action, available: true }))
const imageActions = catalog.filter(action => action.cellTypes.includes('generate_image') && !action.existingCellOnly)
const videoActions = catalog.filter(action => action.cellTypes.includes('generate_video'))
const sunburst = 'image:gpt-image-2-6-sunburst'

function inputIssueFor(inputs: GenerationConnectedInput[]) {
  return (action: NotebookGenerationAction) => generationInputMismatch(action.inputContract.modes, inputs)
}

function unavailable(actions: NotebookGenerationAction[], hidden: (action: NotebookGenerationAction) => boolean) {
  return actions.map(action => hidden(action) ? { ...action, available: false } : action)
}

function renderBody(
  current: NotebookGenerationAction,
  actions: NotebookGenerationAction[],
  overrides: Partial<Parameters<typeof GenerationBody>[0]> = {},
): string {
  return renderToStaticMarkup(createElement(GenerationBody, {
    actions,
    busy: false,
    draft: {
      action: current,
      cell: { id: '00000000-0000-7000-8000-000000000001', type: current.cellTypes[0]!, slot: { row: 0, column: 0 }, prompt: 'A tree', inputs: {} },
      connections: [], sourceCellIds: [], sourceAddresses: [],
    },
    modes: current.inputContract.modes,
    preview: null, previewError: null, previewLoading: false, previewStale: false,
    sources: [],
    sourceOptions: [],
    onActionChange: () => undefined, onAddSource: () => undefined,
    onModeChange: () => undefined, onPromptChange: () => undefined,
    onRefreshPreview: () => undefined, onRemoveSource: () => undefined,
    onSelectSource: () => undefined, onSettingChange: () => undefined,
    ...overrides,
  }))
}

function selectMarkup(html: string, label: string): string {
  const start = html.indexOf(`<select aria-label="${label}"`)
  expect(start, label).toBeGreaterThan(-1)
  return html.slice(start, html.indexOf('</select>', start))
}

describe('generation provider picker', () => {
  it('parses the family and variant and falls back to the action itself', () => {
    expect(catalog.find(action => action.model === 'fal:bytedance/seedance-2.5/us/image-to-video')).toMatchObject({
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

  it('lists every provider once, sorted by label, with its configuration and compatibility', () => {
    const all = generationProviderFilterOptions(imageActions, { inputIssue: inputIssueFor([]) })
    expect(all.map(option => option.label)).toEqual(['Alibaba', 'Fal', 'Flow2API', 'Google', 'Kie', 'MachGen', 'Nunchux', 'OpenAI', 'WaveSpeed', 'xAI'])
    expect(all.every(option => option.available)).toBe(true)
    const machgenGone = unavailable(imageActions, action => action.provider === 'machgen')
    const partlyGone = unavailable(imageActions, action => action.model === 'kie:nano-banana-3')
    const options = generationProviderFilterOptions(machgenGone, { inputIssue: action => action.provider === 'wavespeed' ? 'unsupported image reference' : null })
    expect(options.find(option => option.provider === 'machgen')).toMatchObject({ provider: 'machgen', label: 'MachGen · not configured', available: false })
    expect(options.find(option => option.provider === 'wavespeed')).toMatchObject({ provider: 'wavespeed', label: 'WaveSpeed · no models match these inputs', available: false })
    expect(generationProviderFilterOptions(partlyGone).find(option => option.provider === 'kie')).toMatchObject({ available: true, label: 'Kie' })
  })

  it('lists only the chosen provider\'s models, ranked on the request\'s board', () => {
    const google = generationModelGroupsForProvider(imageActions, 'google', { frontierType: 't2i', inputIssue: inputIssueFor([]) })
    expect(google.map(group => group.label)).toEqual(['Frontier models', 'Other models'])
    const rows = google.flatMap(group => group.rows)
    expect(rows.map(row => [row.label, row.action.model])).toEqual([
      ['Nano Banana 3', 'google:gemini-nano-banana-3'],
      ['Nano Banana 2.1', 'google:gemini-nano-banana-2.1'],
    ])
    expect(rows[0]).toMatchObject({ family: { id: 'image:nano-banana-3' }, ranking: { type: 't2i' }, available: true, disabledReason: null })
    expect(rows.flatMap(row => row.actions).every(action => action.provider === 'google')).toBe(true)
    const kie = generationModelGroupsForProvider(imageActions, 'kie', { frontierType: 't2i', inputIssue: inputIssueFor([]) })
    const kieRows = kie.flatMap(group => group.rows)
    expect(kieRows.every(row => row.actions.every(action => action.provider === 'kie'))).toBe(true)
    expect(kie[0]!.rows.map(row => row.ranking!.rank)).toEqual(kie[0]!.rows.map(row => row.ranking!.rank).sort((left, right) => left - right))
    expect(kieRows.map(row => row.family.id)).toEqual(expect.arrayContaining(['image:nano-banana-3', 'image:gpt-image-2-6-sunburst']))
    expect(kieRows.map(row => row.family.id)).not.toContain('image:gemini-nano-banana-2-1')
    expect(generationModelGroupsForProvider(imageActions, 'no-such-provider', { frontierType: 't2i' })).toEqual([])
  })

  it('moves a provider\'s unconfigured models into the unavailable group', () => {
    const rankedGone = unavailable(imageActions, action => action.family.id === sunburst && action.provider === 'fal')
    const groups = generationModelGroupsForProvider(rankedGone, 'fal', { frontierType: 't2i', inputIssue: inputIssueFor([]) })
    expect(groups.at(-1)!.label).toBe('Unavailable · provider not configured')
    expect(groups.at(-1)!.rows.map(row => row.family.id)).toEqual([sunburst])
    expect(groups.at(-1)!.rows[0]).toMatchObject({ available: false, ranking: { rank: 1 } })
    expect(groups.slice(0, -1).flatMap(group => group.rows).some(row => row.family.id === sunburst)).toBe(false)
  })

  it('picks the provider endpoint that fits the request, and keeps a selected endpoint even when the inputs do not fit it', () => {
    const row = (frontierType: 't2i' | 'i2i', inputs: GenerationConnectedInput[], selectedId?: string) =>
      generationModelGroupsForProvider(imageActions, 'fal', { frontierType, inputIssue: inputIssueFor(inputs), ...(selectedId ? { selectedId } : {}) })
        .flatMap(group => group.rows).find(candidate => candidate.family.id === sunburst)!
    expect(row('t2i', []).action.model).toBe('fal:openai/gpt-image-2.6/sunburst/text-to-image')
    expect(row('t2i', []).actions.map(action => action.model).sort()).toEqual([
      'fal:openai/gpt-image-2.6/sunburst/edit',
      'fal:openai/gpt-image-2.6/sunburst/text-to-image',
    ])
    const image: GenerationConnectedInput[] = [{ kind: 'image', target: 'image' }]
    expect(row('i2i', image)).toMatchObject({ action: { model: 'fal:openai/gpt-image-2.6/sunburst/edit' }, ranking: { type: 'i2i' }, disabledReason: null })
    const stale = row('i2i', image, 'generation.fal:openai/gpt-image-2.6/sunburst/text-to-image')
    expect(stale).toMatchObject({ action: { model: 'fal:openai/gpt-image-2.6/sunburst/text-to-image' }, disabledReason: 'unsupported image reference' })
  })

  it('gives each variant its own Model row, so no provider endpoint is shadowed', () => {
    const none = inputIssueFor([])
    const fal = generationModelGroupsForProvider(videoActions, 'fal', { frontierType: 't2v', inputIssue: none }).flatMap(group => group.rows)
    const labels = (familyId: string) => fal.filter(row => row.family.id === familyId).map(row => row.label)
    expect(labels('video:seedance-2-5')).toEqual(['Seedance 2.5', 'Seedance 2.5 · US'])
    expect(fal.find(row => row.label === 'Seedance 2.5 · US')).toMatchObject({ variant: 'US', action: { model: 'fal:bytedance/seedance-2.5/us/image-to-video' } })
    expect(labels('video:flux-3').sort()).toEqual(['FLUX 3', 'FLUX 3 · First/Last Frame', 'FLUX 3 · Keyframes'])
    expect(fal.find(row => row.label === 'FLUX 3 · Keyframes')).toMatchObject({ disabledReason: 'needs 1 image reference' })
    expect(fal.find(row => row.label === 'FLUX 3 · Keyframes')).not.toHaveProperty('ranking')
    const allModes = (action: NotebookGenerationAction) => action.inputContract.modes
    for (const actions of [imageActions, videoActions]) {
      for (const { provider } of generationProviderFilterOptions(actions)) {
        const rows = generationModelGroupsForProvider(actions, provider, { frontierType: null }).flatMap(group => group.rows)
        const reachable = new Set(rows.flatMap(row => generationTypeOptions(actions, row.action, allModes).map(option => option.action.id)))
        const missing = actions.filter(action => action.provider === provider && !reachable.has(action.id)).map(action => action.model)
        expect(missing, provider).toEqual([])
      }
    }
  })

  it('prefers a compatible sibling over a ranked endpoint and never combines availability across endpoints', () => {
    const siblings = imageActions.filter(action => action.provider === 'fal' && action.family.id === sunburst)
    const options = { frontierType: 't2i' as const, inputIssue: inputIssueFor([{ kind: 'image', target: 'image' }]) }
    expect(actionForProvider(siblings, 'fal', options)?.operation).toBe('edit_image')
    const missingEdit = unavailable(siblings, action => action.operation === 'edit_image')
    expect(actionForProvider(missingEdit, 'fal', options)).toBeNull()
    expect(generationProviderFilterOptions(missingEdit, options)[0]).toMatchObject({ available: false })
  })

  it('keeps the model and its variant when the new provider serves them, else takes its best ranked usable model', () => {
    const options = { frontierType: 't2i' as const, inputIssue: inputIssueFor([]) }
    const nano3 = { ...options, currentFamilyId: 'image:nano-banana-3' }
    expect(actionForProvider(imageActions, 'kie', nano3)?.model).toBe('kie:nano-banana-3')
    expect(actionForProvider(imageActions, 'wavespeed', nano3)?.model).toBe('wavespeed:google/nano-banana-3/text-to-image')
    expect(actionForProvider(imageActions, 'google', { ...options, currentFamilyId: sunburst })?.model).toBe('google:gemini-nano-banana-3')
    expect(actionForProvider(imageActions, 'openai', nano3)?.model).toBe('openai:gpt-image-2.6-sunburst')
    const frameVideo = { frontierType: 'i2v' as const, inputIssue: inputIssueFor([{ kind: 'image', target: 'first_frame' }]), currentFamilyId: 'video:seedance-2-5' }
    expect(actionForProvider(videoActions, 'fal', { ...frameVideo, currentVariant: 'US' })?.model).toBe('fal:bytedance/seedance-2.5/us/image-to-video')
    expect(actionForProvider(videoActions, 'fal', frameVideo)?.model).toBe('fal:bytedance/seedance-2.5/image-to-video')
    expect(actionForProvider(videoActions, 'kie', { ...frameVideo, currentVariant: 'US' })?.model).toBe('kie:bytedance/seedance-2-5')
    const video = { frontierType: 't2v' as const, inputIssue: inputIssueFor([]), currentFamilyId: 'video:seedance-2-5' }
    expect(actionForProvider(videoActions, 'fal', video)?.model).toBe('fal:bytedance/seedance-2.5/text-to-video')
    expect(actionForProvider(videoActions, 'fal', { ...video, currentFamilyId: 'video:flux-3', currentVariant: 'Keyframes' })?.model)
      .toBe('fal:blackforestlabs/flux-3/text-to-video')
    expect(actionForProvider(imageActions, 'no-such-provider', options)).toBeNull()
  })

  it('never switches to a model that is unconfigured or cannot take the inputs', () => {
    const options = { frontierType: 't2i' as const, inputIssue: inputIssueFor([]) }
    const kieNanoGone = unavailable(imageActions, action => action.model === 'kie:nano-banana-3')
    expect(actionForProvider(kieNanoGone, 'kie', { ...options, currentFamilyId: 'image:nano-banana-3' })?.model)
      .toBe('kie:gpt-image-2-6/sunburst-text-to-image')
    expect(actionForProvider(imageActions, 'kie', {
      frontierType: 't2i',
      inputIssue: action => action.family.id === 'image:nano-banana-3' ? 'unsupported image reference' : null,
      currentFamilyId: 'image:nano-banana-3',
    })?.model).toBe('kie:gpt-image-2-6/sunburst-text-to-image')
    expect(actionForProvider(imageActions, 'kie', {
      frontierType: 't2i',
      inputIssue: action => action.family.id === 'image:nano-banana-3' ? 'unsupported image reference' : null,
    })?.model).toBe('kie:gpt-image-2-6/sunburst-text-to-image')
    const ranksOnlyNano3 = imageActions.map(action => action.provider === 'kie' && action.model !== 'kie:nano-banana-3' ? { ...action, frontier: [] } : action)
    expect(actionForProvider(ranksOnlyNano3, 'kie', options)?.model).toBe('kie:nano-banana-3')
    const unranked = imageActions.map(action => ({ ...action, frontier: [] }))
    expect(actionForProvider(unranked, 'kie', options)?.model)
      .toBe(imageActions.find(action => action.provider === 'kie' && generationActionIsCompatible(action, []))?.model)
    const kieGone = unavailable(imageActions, action => action.provider === 'kie')
    expect(actionForProvider(kieGone, 'kie', { ...options, currentFamilyId: 'image:nano-banana-3' })).toBeNull()
    expect(actionForProvider(kieGone, 'kie', options)).toBeNull()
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

  it('renders Provider before Model, lists only the provider\'s models, and excludes unusable sibling types', () => {
    const current = imageActions.find(action => action.model === 'fal:openai/gpt-image-2.6/sunburst/edit')!
    const pickerActions = unavailable(imageActions, action => action.provider === 'machgen')
      .filter(action => action.provider !== 'wavespeed' || action.model === 'wavespeed:openai/gpt-image-2.6-sunburst/text-to-image')
    const html = renderBody(current, pickerActions, {
      connectedInputs: [{ kind: 'image', target: 'image' }],
      sources: [{ cellId: '00000000-0000-7000-8000-000000000002', address: 'a1', type: 'image', targetInput: 'image', asset: null }],
    })
    expect(html.indexOf('aria-label="Generation provider"')).toBeLessThan(html.indexOf('aria-label="Generation model"'))
    const provider = selectMarkup(html, 'Generation provider')
    expect(provider).toContain('<select aria-label="Generation provider">')
    expect(provider).toContain('<option value="fal" selected="">Fal</option>')
    expect(provider).toContain('<option value="kie">Kie</option>')
    expect(provider).toContain('<option value="google">Google</option>')
    expect(provider).toContain('<option value="machgen" disabled="">MachGen · not configured</option>')
    expect(provider).toContain('<option value="wavespeed" disabled="">WaveSpeed · no models match these inputs</option>')
    const model = selectMarkup(html, 'Generation model')
    expect(model).toContain(`<option value="${current.id}" selected="">#2 · GPT Image 2.6 Sunburst · Elo `)
    expect(model).not.toMatch(/value="generation\.(?!fal:)/u)
    expect(html).not.toMatch(/USD|dynamic/u)
    expect(html).not.toContain('aria-label="Generation type"')
  })

  it('keeps compatible sibling types reachable while showing disabled options and their reasons', () => {
    const current = videoActions.find(action => action.model === 'kie:vidu-q4/image-to-video')!
    const html = renderBody(current, unavailable(videoActions, action => action.model === 'kie:happywan/video'), {
      connectedInputs: [{ kind: 'image', target: 'image' }],
    })
    expect(html.indexOf('aria-label="Generation model"')).toBeLessThan(html.indexOf('aria-label="Generation type"'))
    const model = selectMarkup(html, 'Generation model')
    expect(model).toContain('optgroup label="Unavailable for this request"')
    expect(model).toMatch(/value="generation.kie:infinitalk\/from-audio" disabled="">[^<]+ · needs 1 audio reference</u)
    expect(model).toMatch(/value="generation.kie:happywan\/video" disabled="">[^<]+ · provider not configured</u)
    expect(model).toContain(`value="${current.id}" selected=""`)
    const types = selectMarkup(html, 'Generation type')
    expect(types).toContain(`<option value="i2v" data-action="${current.id}" selected="">I2V · Image to video</option>`)
    expect(types).toContain('<option value="r2v" data-action="generation.kie:vidu-q4/reference-to-video">R2V · Reference to video</option>')
  })

  it('shows only Google models while Google is the provider, and keeps every other provider selectable', () => {
    const current = imageActions.find(action => action.model === 'google:gemini-nano-banana-3')!
    const html = renderBody(current, imageActions)
    const provider = selectMarkup(html, 'Generation provider')
    expect(provider).toContain('<option value="google" selected="">Google</option>')
    expect([...provider.matchAll(/<option value="([^"]+)"/gu)].map(match => match[1]))
      .toEqual(['alibaba', 'fal', 'flow2api', 'google', 'kie', 'machgen', 'nunchux', 'openai', 'wavespeed', 'xai'])
    expect(provider).not.toContain('disabled')
    const model = selectMarkup(html, 'Generation model')
    expect([...model.matchAll(/<option value="([^"]+)"/gu)].map(match => match[1])).toEqual([
      'generation.google:gemini-nano-banana-3',
      'generation.google:gemini-nano-banana-2.1',
    ])
    expect(model).toMatch(/<option value="generation\.google:gemini-nano-banana-3" selected="">#\d+ · Nano Banana 3 · Elo \d+<\/option>/u)
  })
})
