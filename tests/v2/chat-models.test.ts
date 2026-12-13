import { describe, expect, it } from 'vitest'
import {
  asChatModelCatalog,
  chatBillingLabel,
  fallbackChatModelCatalog,
  resolveChatModelSelection,
  selectableChatModels,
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

  it('falls back when the payload, the persisted selection or its key is stale', () => {
    const catalog = asChatModelCatalog(null)
    expect(catalog).toEqual(fallbackChatModelCatalog)
    expect(resolveChatModelSelection(catalog, 'retired-model')).toBe('openai:gpt-6-astra')
    expect(resolveChatModelSelection(catalog, 'gpt-5.6-sol')).toBe('openai:gpt-6-astra')
    const keyless = asChatModelCatalog({
      defaultModel: 'openai:gpt-6-astra',
      models: [route('openai:gpt-6-astra', { available: false }), route('google:gemini-4-neon', { label: 'Neon 4' })],
    })
    expect(keyless.defaultModel).toBe('google:gemini-4-neon')
    expect(resolveChatModelSelection(keyless, 'openai:gpt-6-astra')).toBe('google:gemini-4-neon')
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
