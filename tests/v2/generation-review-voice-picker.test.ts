import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ConfirmSheet } from '../../src/components/videobook/confirm/ConfirmSheet'
import { GenerationBody, type GenerationReviewSource } from '../../src/components/videobook/confirm/bodies/GenerationBody'
import { GenerationEstimate } from '../../src/components/videobook/confirm/bodies/GenerationEstimate'
import { applyPreviewPlaceholderUrls } from '../../server/src/preview-payload.js'
import { generationValidation } from '../../src/videobook/confirm-validation'
import {
  generationEstimate,
  providerPayloadPreviewMentions,
} from '../../src/videobook/provider-payload-preview'
import type { NotebookChatGenerationDraft } from '../../src/videobook/notebook-chat-generation'
import type { NotebookGenerationAction } from '../../src/videobook/notebook-generation-actions'
import type { ElevenLabsVoicesState } from '../../src/videobook/use-elevenlabs-voices'

const ttsAction: NotebookGenerationAction = {
  id: 'generation.generate_elevenlabs_text_to_audio',
  cellTypes: ['generate_audio'],
  provider: 'elevenlabs',
  providerLabel: 'ElevenLabs',
  family: { id: 'generation.generate_elevenlabs_text_to_audio', title: 'ElevenLabs' },
  model: '@apicity/elevenlabs',
  operation: 'text_to_audio',
  tool: 'generate_elevenlabs_text_to_audio',
  title: 'ElevenLabs',
  isDefault: true,
  defaultPriority: 0,
  inputContract: {
    modes: [{ id: 'text_to_audio', slots: [], requiredGroups: [] }],
  },
  controls: [
    {
      name: 'voice_id',
      label: 'Voice id',
      kind: 'text',
      valueType: 'string',
      required: true,
      options: [],
      description: 'ElevenLabs voice ID',
    },
    {
      name: 'asset_name',
      label: 'Asset name',
      kind: 'text',
      valueType: 'string',
      required: false,
      options: [],
      description: 'Optional output audio asset name',
    },
  ],
}

function speechDraft(): NotebookChatGenerationDraft {
  return {
    action: ttsAction,
    cell: {
      id: '00000000-0000-7000-8000-000000000001',
      type: 'generate_audio',
      slot: { row: 0, column: 0 },
      prompt: 'welcome back everyone',
      provider: ttsAction.provider,
      model: ttsAction.model,
      operation: ttsAction.operation,
      tool: ttsAction.tool,
      inputs: { generationSettings: { voice_id: 'voice-b' } },
    },
    connections: [],
    sourceCellIds: [],
    sourceAddresses: [],
  }
}

const voiceCatalog: ElevenLabsVoicesState = {
  voices: [
    {
      voiceId: 'voice-a',
      name: 'Ada',
      source: 'custom',
      category: 'cloned',
      previewUrl: 'https://example.test/ada.mp3',
    },
    {
      voiceId: 'voice-b',
      name: 'Bella',
      source: 'generic',
      category: 'premade',
      previewUrl: 'https://example.test/bella.mp3',
    },
    { voiceId: 'voice-c', name: 'Cora', source: 'generic' },
  ],
  status: 'fallback',
  warning: 'ELEVENLABS_API_KEY is not configured; showing fallback voices.',
  loading: false,
  error: null,
  ensureLoaded: async () => null,
  refresh: async () => null,
}

function renderReview(
  draft: NotebookChatGenerationDraft,
  catalog?: ElevenLabsVoicesState,
  preview: unknown = null,
  previewStale = false,
): string {
  // The body renders inside the shared confirm sheet, exactly as App does,
  // so the Apply button, the status slot and the estimate come from the shell.
  const body = createElement(GenerationBody, {
    actions: [ttsAction],
    busy: false,
    draft,
    modes: ttsAction.inputContract.modes,
    preview,
    previewError: null,
    previewLoading: false,
    previewStale,
    sources: [],
    sourceOptions: [],
    estimateInPayload: false,
    ...(catalog ? { voiceCatalog: catalog } : {}),
    onActionChange: () => undefined,
    onAddSource: () => undefined,
    onModeChange: () => undefined,
    onPromptChange: () => undefined,
    onRefreshPreview: () => undefined,
    onRemoveSource: () => undefined,
    onSelectSource: () => undefined,
    onSettingChange: () => undefined,
  })
  return renderToStaticMarkup(createElement(ConfirmSheet, {
    applyFormId: 'apply-form',
    ariaLabel: 'Generation action review',
    busy: false,
    children: body,
    cost: createElement(GenerationEstimate, {
      preview,
      loading: false,
      stale: previewStale,
      error: null,
      placement: 'footer',
    }),
    kind: 'generation',
    tag: 'GENERATION',
    title: 'Generate audio as @a1',
    validation: generationValidation({
      prompt: draft.cell.prompt,
      previewLoading: false,
      previewError: null,
      previewStale,
      promptLeaks: providerPayloadPreviewMentions(preview).promptLeaks,
      estimateUnknown: generationEstimate(preview).unknown,
    }),
    onCancel: () => undefined,
  }))
}

describe('GenerationBody voice picker', () => {
  it('renders the full voice catalog with the draft voice selected', () => {
    const html = renderReview(speechDraft(), voiceCatalog)

    expect(html).toContain('data-testid="generation-review-voices"')
    expect(html).toContain('Ada')
    expect(html).toContain('Bella')
    expect(html).toContain('Cora')
    expect(html).toContain('custom · cloned')
    expect(html).toContain('Preview')
    expect(html).toContain('speak-preview-voice selected')
    expect(html).toContain('data-voice-id="voice-b"')
    expect(html).toContain('ELEVENLABS_API_KEY is not configured')
    expect(html).toContain('Refresh voices')
  })

  it('hides the raw voice_id text control when the picker is shown', () => {
    const html = renderReview(speechDraft(), voiceCatalog)

    expect(html).not.toContain('aria-label="Voice id"')
    expect(html).toContain('aria-label="Asset name"')
  })

  it('falls back to the plain voice_id control without a catalog', () => {
    const html = renderReview(speechDraft())

    expect(html).not.toContain('data-testid="generation-review-voices"')
    expect(html).toContain('aria-label="Voice id"')
  })

  it('renders setting fields as direct children of the shared grid', () => {
    const html = renderReview(speechDraft())

    expect(html).toContain('class="generation-review-settings"><label')
  })

  it('offers event-driven loading when the catalog is empty', () => {
    const html = renderReview(speechDraft(), {
      ...voiceCatalog,
      voices: [],
      error: 'Voice request failed',
    })

    expect(html).not.toContain('data-testid="generation-review-voices"')
    expect(html).toContain('aria-label="Voice id"')
    expect(html).toContain('Voice request failed')
    expect(html).toContain('Retry voices')
  })

  it('shows broken references and disables Apply for a current preview', () => {
    const html = renderReview(speechDraft(), undefined, {
      mentions: {
        prompt_leaks: [{
          token: '@e2',
          code: 'no_output',
          message: '@e2 does not have media output yet',
        }],
      },
    })

    expect(html).toContain('role="alert"')
    expect(html).toContain('<code>@e2</code>')
    expect(html).toContain('@e2 does not have media output yet')
    expect(html).toContain('class="confirm-sheet-apply" disabled=""')
    expect(html).toContain('Can’t apply')
    expect(html).toContain('Add it with Add input, or remove the mention.')
  })

  it('allows a stale preview to be revalidated on Apply', () => {
    const html = renderReview(speechDraft(), undefined, {
      mentions: {
        prompt_leaks: [{
          token: '@e2',
          code: 'no_output',
          message: '@e2 does not have media output yet',
        }],
      },
    }, true)

    expect(html).not.toContain('role="alert"')
    expect(html).not.toContain('class="confirm-sheet-apply" disabled=""')
  })

  function footerOf(html: string): string {
    return html.slice(html.indexOf('<footer class="confirm-sheet-foot'), html.indexOf('</footer>'))
  }

  it('states that a fal historical quote is a per-call average in the sheet footer', () => {
    const html = renderReview(speechDraft(), undefined, {
      estimate: {
        usd: 0.32,
        currency: 'USD',
        warnings: ["fal pricing estimate for 'minimax/h3-max/extend-video' is fal's historical average per call x 1; it ignores this request's payload"],
      },
    })
    const footer = footerOf(html)

    expect(footer).toContain('class="confirm-sheet-cost"')
    expect(footer).toContain('aria-label="Estimate" title="Per-call average, not this request&#x27;s price"')
    expect(footer).toContain('<small>avg</small><strong>$0.32</strong><small class="generation-review-estimate-unit">per call</small>')
    expect(html.match(/aria-label="Estimate"/g)).toHaveLength(1)
    expect(html).not.toContain('at least')
    expect(html).not.toContain('Updating')
  })

  it('shows an H3 Max per-second floor as at least the quote, with the reason fal can bill more, in the sheet footer', () => {
    const html = renderReview(speechDraft(), undefined, {
      estimate: {
        usd: 1.6,
        currency: 'USD',
        warnings: ["fal 'minimax/h3-max/extend-video': prices the requested seconds only; reference tokens beyond the included 4,096 ($0.02 per 1,000) are not counted, so this estimate is a lower bound"],
      },
    })
    const footer = footerOf(html)

    expect(footer).toContain('<small>at least</small><strong>$1.60</strong><small class="generation-review-estimate-unit">USD</small>')
    expect(footer).toContain('title="Prices the requested seconds only; reference tokens beyond the included 4,096 ($0.02 per 1,000) are not counted"')
  })

  it('keeps the quote and its caption in the payload heading when no sheet footer shows it', () => {
    const html = renderToStaticMarkup(createElement(GenerationBody, {
      actions: [ttsAction],
      busy: false,
      draft: speechDraft(),
      modes: ttsAction.inputContract.modes,
      preview: {
        estimate: {
          usd: 1.6,
          currency: 'USD',
          warnings: ["fal 'minimax/h3-max/extend-video': prices the requested seconds only; reference tokens beyond the included 4,096 ($0.02 per 1,000) are not counted, so this estimate is a lower bound"],
        },
      },
      previewError: null,
      previewLoading: false,
      previewStale: false,
      sources: [],
      sourceOptions: [],
      onActionChange: () => undefined,
      onAddSource: () => undefined,
      onModeChange: () => undefined,
      onPromptChange: () => undefined,
      onRefreshPreview: () => undefined,
      onRemoveSource: () => undefined,
      onSelectSource: () => undefined,
      onSettingChange: () => undefined,
    }))
    const heading = html.slice(html.indexOf('aria-label="Payload"'), html.indexOf('class="generation-review-json"'))

    expect(heading).toContain('data-placement="payload"')
    expect(heading).toContain('<small>at least</small><strong>$1.60</strong><small class="generation-review-estimate-unit">USD</small>')
    expect(heading).toContain('<em>Prices the requested seconds only; reference tokens beyond the included 4,096 ($0.02 per 1,000) are not counted</em>')
    expect(heading).toContain('class="generation-review-payload-toggle" aria-expanded="false"')
  })
})

describe('GenerationBody input editing', () => {
  const imageSource = {
    cellId: '00000000-0000-7000-8000-0000000000a2',
    address: 'a2',
    type: 'image',
    asset: null,
  }
  const imageOption = {
    cellId: '00000000-0000-7000-8000-0000000000a3',
    address: 'a3',
    type: 'image',
    asset: null,
  }

  function renderInputs(
    sources: GenerationReviewSource[],
    sourceOptions: GenerationReviewSource[],
    preview: unknown = null,
  ): string {
    return renderToStaticMarkup(createElement(GenerationBody, {
      actions: [ttsAction],
      busy: false,
      draft: speechDraft(),
      modes: ttsAction.inputContract.modes,
      preview,
      previewError: null,
      previewLoading: false,
      previewStale: false,
      sources,
      sourceOptions,
      onActionChange: () => undefined,
      onAddSource: () => undefined,
      onModeChange: () => undefined,
      onPromptChange: () => undefined,
      onRefreshPreview: () => undefined,
      onRemoveSource: () => undefined,
      onSelectSource: () => undefined,
      onSettingChange: () => undefined,
    }))
  }

  it('offers a remove control for each connected input', () => {
    const html = renderInputs([imageSource], [])

    expect(html).toContain('aria-label="Remove @a2 input"')
    expect(html).toContain('Select @a2 on the board')
    expect(html).not.toContain('Add input')
  })

  it('offers an add control while candidate cells remain', () => {
    const html = renderInputs([imageSource], [imageOption])

    expect(html).toContain('aria-label="Remove @a2 input"')
    expect(html).toContain('Add input')
    expect(html).not.toContain('Available input cells')
  })

  it('offers the add control from the prompt-only empty state', () => {
    const html = renderInputs([], [imageOption])

    expect(html).toContain('Prompt only')
    expect(html).toContain('Add input')
  })

  it.each([
    { type: 'image', filename: 'original.png', tag: 'img' },
    { type: 'video', filename: 'original.mp4', tag: 'video' },
    { type: 'audio', filename: 'original.wav', tag: 'audio' },
  ])('resolves provider placeholder URLs to inline $type media while preserving the source JSON', ({ type, filename, tag }) => {
    const artifactId = '01900000-0000-7000-8000-000000000001'
    const mediaUrl = `/files/${artifactId}/${filename}`
    const translated = applyPreviewPlaceholderUrls({ [`${type}_url`]: `@${artifactId}` })
    const preview = {
      payload: translated.payload,
      mentions: { url_placeholders: translated.placeholders },
    }
    const html = renderInputs([{
      ...imageSource,
      type,
      asset: { artifactId, type, mediaUrl, thumbnailUrl: null, duration: null },
    }], [], preview)
    const source = html.slice(html.indexOf('aria-label="Payload"'))

    expect(source).toContain('aria-label="Generation payload JSON"')
    expect(source).not.toContain('&quot;url_placeholders&quot;')
    expect(source).toContain('class="json-key"')
    expect(source).toContain(translated.placeholders[0]!.url)
    expect(source).toContain(`<${tag} src="${mediaUrl}"`)
    expect(source).not.toContain(`<${tag} src="${translated.placeholders[0]!.url}"`)
    if (type !== 'image') expect(source).toContain('controls=""')
  })
})
