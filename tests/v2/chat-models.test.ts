import { describe, expect, it } from 'vitest'
import {
  analysisModelByName,
  asChatModelCatalog,
  chatBillingLabel,
  chatModelDisplayName,
  emptyChatModelCatalog,
  resolveChatModelSelection,
  selectableChatModels,
  selectedAnalysisModel,
} from '../../src/videobook/chat-models'
import {
  mcpToolLabel,
  shouldNotifyMcpActivity,
} from '../../src/videobook/mcp-activity'

const route = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  label: 'Astra',
  description: 'Routes',
  provider: id.split(':')[0],
  providerLabel: 'OpenAI',
  model: id.split(':')[1],
  reasoning: 'medium',
  billing: 'paid',
  credential: 'OPENAI_API_KEY',
  available: true,
  ...overrides,
})

describe('chat model catalog', () => {
  it('keeps every well-formed route with its provider, billing and availability', () => {
    const catalog = asChatModelCatalog({
      defaultModel: 'openai:gpt-6-astra',
      models: [
        route('openai:gpt-6-astra'),
        route('anthropic:claude-fable-5-2', { label: 'Fable 5.2', providerLabel: 'Anthropic', reasoning: 'adaptive', credential: 'ANTHROPIC_API_KEY', available: false }),
        route('kimicoding:k3', { label: 'Kimi K3', providerLabel: 'Kimi Coding', billing: 'plan', credential: 'KIMI_CODING_API_KEY' }),
        { id: 'broken' },
      ],
    })
    expect(catalog.defaultModel).toBe('openai:gpt-6-astra')
    expect(catalog.models.map(model => [model.id, model.billing, model.available])).toEqual([
      ['openai:gpt-6-astra', 'paid', true],
      ['anthropic:claude-fable-5-2', 'paid', false],
      ['kimicoding:k3', 'plan', true],
    ])
    expect(selectableChatModels(catalog, 'openai:gpt-6-astra').map(model => model.id)).toEqual(['openai:gpt-6-astra', 'kimicoding:k3'])
    expect(chatBillingLabel('plan')).toBe('Usage plan')
    expect(chatBillingLabel('paid')).toBe('Paid')
  })

  it('starts empty without fabricating Astra when the payload is missing and falls back when a persisted selection or key is stale', () => {
    const empty = asChatModelCatalog(null)
    expect(empty).toEqual(emptyChatModelCatalog)
    expect(empty.models).toEqual([])
    expect(resolveChatModelSelection(empty, 'gemini:gemini-4-neon')).toBe('gemini:gemini-4-neon')
    const catalog = asChatModelCatalog({
      defaultModel: 'gemini:gemini-4-neon',
      models: [
        route('openai:gpt-6-astra', { available: false }),
        route('gemini:gemini-4-neon', { label: 'Neon 4', providerLabel: 'Google AI Studio', credential: 'GEMINI_API_KEY' }),
      ],
      analysis: {
        selected: 'xai:grok-4.7',
        models: [
          route('openai:gpt-5.6-sol', { label: 'Sol 5.6', providerLabel: 'OpenAI' }),
          route('xai:grok-4.7', { label: 'Grok 4.7', providerLabel: 'xAI', credential: 'XAI_API_KEY' }),
        ],
      },
    })
    expect(resolveChatModelSelection(catalog, 'retired-model')).toBe('gemini:gemini-4-neon')
    expect(resolveChatModelSelection(catalog, 'gpt-5.6-sol')).toBe('gemini:gemini-4-neon')
    expect(resolveChatModelSelection(catalog, 'openai:gpt-6-astra')).toBe('gemini:gemini-4-neon')
    expect(selectedAnalysisModel(catalog)).toMatchObject({ id: 'xai:grok-4.7', label: 'Grok 4.7', providerLabel: 'xAI' })
    expect(analysisModelByName(catalog, 'grok-4.7')?.label).toBe('Grok 4.7')
    expect(chatModelDisplayName(selectedAnalysisModel(catalog)!)).toBe('Grok 4.7')
  })

  it('maps a persisted gpt-6-astra selection to the OpenAI route', () => {
    const catalog = asChatModelCatalog({ defaultModel: 'openai:gpt-6.3-astra', models: [route('openai:gpt-6.3-astra'), route('openai:gpt-6-astra')] })
    expect(catalog.defaultModel).toBe('openai:gpt-6.3-astra')
    expect(resolveChatModelSelection(catalog, 'gpt-6-astra')).toBe('openai:gpt-6-astra')
  })
})

describe('MCP activity', () => {
  it('uses task-oriented labels and readable unknown tool names', () => {
    expect(mcpToolLabel('chain')).toBe('Running chained actions')
    expect(mcpToolLabel('get_primary_sequence')).toBe('Get Primary Sequence')
  })

  it('keeps the reads the app makes for itself out of user-facing notifications', () => {
    expect(shouldNotifyMcpActivity('list_jobs')).toBe(false)
    // Board refreshes are the app keeping its own picture current, not work the
    // user asked for -- a row apiece is what filled a fresh reload with history.
    expect(shouldNotifyMcpActivity('get_notebook')).toBe(false)
    expect(shouldNotifyMcpActivity('run_notebook_cell')).toBe(true)
  })
})
