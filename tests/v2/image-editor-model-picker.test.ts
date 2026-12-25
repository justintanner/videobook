import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createEngineForTest } from '../../server/src/engine.js'
import { createTestClient } from '../../server/src/test-client.js'
import { ImageEditorWorkspace } from '../../src/components/videobook/ImageEditorWorkspace'
import { parseImageEditModelCatalog } from '../../src/videobook/use-image-edit-models'
import type { ImageEditModelOption } from '../../src/videobook/use-image-edit-models'
import { providerDisplayLabel } from '../../src/videobook/workspace-action-resources'
import type { ImageSubjectMap } from '../../src/videobook/image-subject-map'

const capabilities = { semantic: true, regionReplace: true, wholeImage: true, exactMask: false }

function editModel(
  id: string,
  family: string,
  provider: ImageEditModelOption['provider'],
  overrides: Partial<ImageEditModelOption> = {},
): ImageEditModelOption {
  return {
    id,
    label: family,
    family: { id: `image:${family.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, title: family },
    provider,
    providerLabel: providerDisplayLabel(provider),
    operation: 'edit_image',
    frontier: [],
    capabilities,
    maxInputImages: 10,
    available: true,
    ...overrides,
  }
}

function editRanking(priceLabel: string) {
  return {
    type: 'i2i' as const,
    rank: 9,
    elo: 1152,
    priceLabel,
    sourceUrl: 'https://artificialanalysis.ai/image/leaderboard/editing',
    capturedOn: '2026-11-16',
  }
}

const models: ImageEditModelOption[] = [
  editModel('flux-3/klein-edit-image', 'FLUX 3 Klein', 'kie'),
  editModel('nano-banana-2-1', 'Nano Banana 2.1', 'kie', { frontier: [editRanking('0.02-0.045 USD/image')] }),
  editModel('google/nano-banana-2.1/edit', 'Nano Banana 2.1', 'fal', {
    frontier: [editRanking('dynamic')],
    available: false,
  }),
  editModel('seedream/5-pro-image-to-image', 'Seedream 5 Pro', 'kie'),
  editModel('alibaba/qwen-image-3/edit', 'Qwen Image 3', 'fal', { maxInputImages: 3, available: false }),
  editModel('text-only-model', 'Text-only Model', 'kie', {
    capabilities: { ...capabilities, regionReplace: false },
    maxInputImages: 1,
  }),
]

const subjectMap: ImageSubjectMap = {
  status: 'ready',
  artifactId: 'artifact-1',
  objectHash: 'hash-1',
  width: 100,
  height: 100,
  baseUrl: null,
  jobId: 'job-1',
  startedAt: '2026-10-02T05:28:02Z',
  error: null,
  subjects: [{
    id: 'person',
    label: 'Foreground person',
    description: 'Person nearest the camera',
    color: '#ef4444',
    box: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 },
    layerUrl: 'https://example.test/person.png',
    thumbnailUrl: 'https://example.test/person.png',
    zIndex: 1,
    removable: true,
    exactEdit: false,
  }],
}

function renderEditor(overrides: {
  instruction?: string
  imageEditModels?: readonly ImageEditModelOption[]
  imageEditModelsLoading?: boolean
  defaultImageEditModelId?: string | null
  initialRegions?: readonly { id: string, box: { x: number, y: number, width: number, height: number } }[]
}) {
  return renderToStaticMarkup(createElement(ImageEditorWorkspace, {
    instruction: '',
    onInstructionChange: () => undefined,
    address: 'c3',
    mediaUrl: 'https://example.test/source.png',
    width: 100,
    height: 100,
    details: null,
    subjectMap,
    subjectMapLoading: false,
    analysisUnavailableReason: null,
    replacementCandidates: [],
    closeRef: { current: null },
    onBack: () => undefined,
    onClose: () => undefined,
    ...overrides,
  }))
}

function selectMarkup(html: string, label: string): string {
  const match = html.match(new RegExp(`<select[^>]*aria-label="${label}"[^>]*>.*?</select>`))
  expect(match, label).not.toBeNull()
  return match![0]
}

function optionText(select: string, value: string): string {
  const match = select.match(new RegExp(`<option value="${value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"[^>]*>(.*?)</option>`))
  return match?.[1]?.replace(/<!-- -->/g, '') ?? ''
}

function optionValues(select: string): string[] {
  return [...select.matchAll(/<option value="([^"]*)"/g)].map(match => match[1]!)
}

describe('image editor model picker', () => {
  it('renders the Provider select before the Model select, between the instruction and Apply', () => {
    const html = renderEditor({ imageEditModels: models })
    expect(html).toContain('>Model</label>')
    expect(html).toContain('>Provider</label>')
    expect(html.indexOf('aria-label="Generation provider"')).toBeLessThan(html.indexOf('aria-label="Generation model"'))
    const provider = selectMarkup(html, 'Generation provider')
    expect(optionValues(provider)).toEqual(['fal', 'kie'])
    expect(provider).toMatch(/value="kie"[^>]*selected/)
    expect(optionText(provider, 'fal')).toBe('Fal · not configured')
    expect(provider).not.toMatch(/<select[^>]*disabled/)
    const model = selectMarkup(html, 'Generation model')
    expect(optionValues(model)).toEqual(['nano-banana-2-1', 'flux-3/klein-edit-image', 'seedream/5-pro-image-to-image', 'text-only-model'])
    expect(optionText(model, 'nano-banana-2-1')).toBe('#9 · Nano Banana 2.1 · Elo 1152')
    expect(optionText(model, 'seedream/5-pro-image-to-image')).toBe('Seedream 5 Pro')
    expect(model.indexOf('Frontier models')).toBeLessThan(model.indexOf('Other models'))
    expect(model).not.toContain('Unavailable · provider not configured')
    expect(html.indexOf('image-editor-model')).toBeGreaterThan(html.indexOf('What should change?'))
    expect(html.indexOf('image-editor-model')).toBeLessThan(html.indexOf('image-editor-submit'))
  })

  it('prefills Nano Banana 2.1 on Kie from the catalog default and offers Fal beside it', () => {
    const html = renderEditor({
      imageEditModels: models,
      defaultImageEditModelId: 'nano-banana-2-1',
    })
    const provider = selectMarkup(html, 'Generation provider')
    expect(provider).not.toMatch(/<select[^>]*disabled/)
    expect(provider).toMatch(/value="kie"[^>]*selected/)
    expect(optionText(provider, 'kie')).toBe('Kie')
    expect(optionText(provider, 'fal')).toBe('Fal · not configured')
    expect(selectMarkup(html, 'Generation model')).toMatch(/value="nano-banana-2-1"[^>]*selected/)
  })

  it('keeps a saved Fal endpoint selected and lists only Fal models beside it', () => {
    const html = renderEditor({
      imageEditModels: models,
      defaultImageEditModelId: 'google/nano-banana-2.1/edit',
    })
    expect(selectMarkup(html, 'Generation provider')).toMatch(/value="fal"[^>]*selected/)
    const model = selectMarkup(html, 'Generation model')
    expect(model).toMatch(/value="google\/nano-banana-2.1\/edit" disabled="" selected/)
    expect(optionText(model, 'google/nano-banana-2.1/edit')).toContain(' · provider not configured')
    expect(optionValues(model)).toEqual(['google/nano-banana-2.1/edit', 'alibaba/qwen-image-3/edit'])
    expect(model).toContain('Unavailable · provider not configured')
  })

  it('offers WaveSpeed, MachGen and Nunchux as providers and lists each one\'s own models', () => {
    const html = renderEditor({
      imageEditModels: [
        ...models,
        editModel('wavespeed:google/nano-banana-2.1/edit', 'Nano Banana 2.1', 'wavespeed'),
        editModel('machgen:Nano-Banana-2.1', 'Nano Banana 2.1', 'machgen', { available: false }),
        editModel('nunchux:gemini-nano-banana-2.1', 'Nano Banana 2.1', 'nunchux'),
      ],
      defaultImageEditModelId: 'wavespeed:google/nano-banana-2.1/edit',
    })
    const provider = selectMarkup(html, 'Generation provider')
    expect(optionValues(provider)).toEqual(['fal', 'kie', 'machgen', 'nunchux', 'wavespeed'])
    expect(provider).toMatch(/value="wavespeed"[^>]*selected/)
    expect(optionText(provider, 'wavespeed')).toBe('WaveSpeed')
    expect(optionText(provider, 'machgen')).toBe('MachGen · not configured')
    expect(optionText(provider, 'nunchux')).toBe('Nunchux')
    const model = selectMarkup(html, 'Generation model')
    expect(optionValues(model)).toEqual(['wavespeed:google/nano-banana-2.1/edit'])
    expect(model).toMatch(/value="wavespeed:google\/nano-banana-2.1\/edit"[^>]*selected/)
  })

  it('keeps every provider the server lists when it parses the edit catalog', async () => {
    const root = await mkdtemp(join(tmpdir(), 'videobook-edit-models-'))
    const client = await createTestClient(root)
    try {
      const bookId = createEngineForTest(root).book.get().bookId
      const response = await client.callTool({ name: 'list_image_edit_models', arguments: { book_id: bookId } })
      expect(response.isError).not.toBe(true)
      const catalog = parseImageEditModelCatalog(JSON.parse((response.content as Array<{ text: string }>)[0]!.text))
      expect(catalog.models).toHaveLength(51)
      const html = renderEditor({ imageEditModels: catalog.models, defaultImageEditModelId: 'machgen:GPT-Image-2.6-Sunburst' })
      const provider = selectMarkup(html, 'Generation provider')
      expect(provider).toMatch(/value="machgen"[^>]*selected/)
      expect(optionValues(provider)).toEqual([...new Set(catalog.models.map(model => model.provider))]
        .sort((left, right) => providerDisplayLabel(left).localeCompare(providerDisplayLabel(right))))
      expect(optionValues(provider)).toEqual(expect.arrayContaining(['fal', 'flow2api', 'google', 'kie', 'machgen', 'nunchux', 'openai', 'wavespeed']))
      const model = selectMarkup(html, 'Generation model')
      expect(model).toMatch(/value="machgen:GPT-Image-2.6-Sunburst"[^>]*selected/)
      const machgen = new Set(catalog.models.filter(entry => entry.provider === 'machgen').map(entry => entry.id))
      expect(optionValues(model).length).toBeGreaterThan(0)
      expect(optionValues(model).every(value => machgen.has(value))).toBe(true)
      const defaultEditor = renderEditor({ imageEditModels: catalog.models, defaultImageEditModelId: catalog.defaultModelId })
      expect(selectMarkup(defaultEditor, 'Generation provider')).toMatch(/value="kie"[^>]*selected/)
      const kieModels = new Set(catalog.models.filter(entry => entry.provider === 'kie').map(entry => entry.id))
      expect(optionValues(selectMarkup(defaultEditor, 'Generation model')).every(value => kieModels.has(value))).toBe(true)
    } finally {
      await client.close()
      await rm(root, { recursive: true, force: true, maxRetries: 3 })
    }
  })

  it('keeps the Provider select open on a single-provider model', () => {
    const html = renderEditor({ imageEditModels: models, defaultImageEditModelId: 'seedream/5-pro-image-to-image' })
    const provider = selectMarkup(html, 'Generation provider')
    expect(provider).not.toMatch(/<select[^>]*disabled/)
    expect(provider).toMatch(/value="kie"[^>]*selected/)
    expect(selectMarkup(html, 'Generation model')).toMatch(/value="seedream\/5-pro-image-to-image"[^>]*selected/)
  })

  it('allows every model to edit a drawn region without a replacement reference', () => {
    const html = renderEditor({
      imageEditModels: models,
      initialRegions: [{
        id: 'region-1',
        box: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 },
      }],
    })
    expect(html).not.toContain('incompatible')
    expect(html).toContain('Apply edit')
  })

  it('marks models and providers that cannot replace a region with a reference image', () => {
    const html = renderEditor({
      imageEditModels: [
        ...models,
        editModel('wavespeed:text-only', 'Text-only Model', 'wavespeed', { capabilities: { ...capabilities, regionReplace: false } }),
      ],
      instruction: 'Swap in @a2',
      defaultImageEditModelId: 'text-only-model',
    })
    const model = selectMarkup(html, 'Generation model')
    expect(model).toMatch(/value="text-only-model" disabled/)
    expect(optionText(model, 'text-only-model')).toBe('Text-only Model · cannot replace a region with an image')
    const provider = selectMarkup(html, 'Generation provider')
    expect(optionText(provider, 'kie')).toBe('Kie')
    expect(provider).toMatch(/value="wavespeed" disabled/)
    expect(optionText(provider, 'wavespeed')).toBe('WaveSpeed · no models match these inputs')
  })

  it('shows the estimate placeholder until a provider cost resolves', () => {
    const html = renderEditor({ imageEditModels: models })
    expect(html).toContain('Cost estimate unavailable')
  })

  it('shows a loading state and hides the picker without a catalog', () => {
    const loading = renderEditor({ imageEditModels: [], imageEditModelsLoading: true })
    expect(loading).not.toContain('>Model</label>')
    expect(loading).not.toContain('image-editor-model')
    const empty = renderEditor({})
    expect(empty).not.toContain('>Model</label>')
  })
})
