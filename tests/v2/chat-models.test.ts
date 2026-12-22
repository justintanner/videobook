import { describe, expect, it } from 'vitest'
import {
  analysisModelByName,
  asChatModelCatalog,
  chatBillingLabel,
  chatModelDisplayName,
  chatProviderShortLabel,
  emptyChatModelCatalog,
  resolveChatModelSelection,
  selectableChatModels,
  selectedAnalysisModel,
} from '../../src/videobook/chat-models'
import {
  formatRateCompact,
  formatRateDetail,
  parseModelRate,
  parsePlanAllowance,
} from '../../src/videobook/model-rate'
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
        route('openai:gpt-6-astra', {
          billing: 'plan-credits',
          allowance: {
            summary: 'ChatGPT Pro $100–$500/mo · Business up to $500/mo',
            detail: 'Eligible ChatGPT Pro and Business plans include monthly API credits.',
            docsUrl: 'https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions',
          },
        }),
        route('anthropic:claude-fable-5-2', { label: 'Fable 5.2', providerLabel: 'Anthropic', billing: 'plan-credits', reasoning: 'adaptive', credential: 'ANTHROPIC_API_KEY', available: false }),
        route('xai:grok-4.7', { label: 'Grok 4.7', providerLabel: 'xAI', billing: 'paid', credential: 'XAI_API_KEY' }),
        { id: 'broken' },
      ],
    })
    expect(catalog.defaultModel).toBe('openai:gpt-6-astra')
    expect(catalog.models.map(model => [model.id, model.billing, model.available])).toEqual([
      ['openai:gpt-6-astra', 'plan-credits', true],
      ['anthropic:claude-fable-5-2', 'plan-credits', false],
      ['xai:grok-4.7', 'paid', true],
    ])
    expect(catalog.models[0]?.allowance?.summary).toContain('ChatGPT Pro')
    expect(selectableChatModels(catalog, 'openai:gpt-6-astra').map(model => model.id)).toEqual(['openai:gpt-6-astra', 'xai:grok-4.7'])
    expect(chatBillingLabel('plan')).toBe('Usage plan')
    expect(chatBillingLabel('plan-credits')).toBe('Plan credits + API')
    expect(chatBillingLabel('paid')).toBe('Pay-per-use API')
    expect(chatProviderShortLabel('google', 'Google Vertex AI')).toBe('Vertex')
    expect(chatProviderShortLabel('gemini', 'Google AI Studio')).toBe('AI Studio')
    expect(chatProviderShortLabel('openai', 'OpenAI')).toBe('OpenAI')
  })

  it('parses and formats Apicity token, per-unit, dynamic, plan-credits, and usage-plan rates', () => {
    const astraRate = parseModelRate({ kind: 'tokens', inputUsdPerMillion: 8, outputUsdPerMillion: 40, cacheReadUsdPerMillion: 0.4, asOf: '2026-12-13' })
    expect(formatRateCompact(astraRate, 'plan-credits')).toBe('$8 / $40 per 1M')
    expect(formatRateDetail(astraRate, 'plan-credits')).toBe('$8 in / $40 out per 1M tokens · $0.40 cached')

    const kieOpus = parseModelRate({ kind: 'tokens', inputUsdPerMillion: 1.6, outputUsdPerMillion: 8, asOf: '2026-11-04' })
    expect(formatRateCompact(kieOpus, 'paid')).toBe('$1.60 / $8 per 1M')
    expect(formatRateDetail(kieOpus, 'paid')).toBe('$1.60 in / $8 out per 1M tokens')

    const seedance = parseModelRate({ kind: 'perUnit', unit: 'seconds', minUsd: 0.085, maxUsd: 1.255, asOf: '2026-12-13' })
    expect(formatRateCompact(seedance, 'paid')).toBe('$0.085–$1.255/s')

    const eleven = parseModelRate({ kind: 'perUnit', unit: 'characters', minUsd: 0.00008, maxUsd: 0.00008, asOf: '2026-12-11' })
    expect(formatRateCompact(eleven, 'plan-credits')).toBe('$0.08/1K chars')

    const scribe = parseModelRate({ kind: 'perUnit', unit: 'seconds', minUsd: 0.2 / 3600, maxUsd: 0.2 / 3600, asOf: '2026-12-11' })
    expect(formatRateCompact(scribe, 'plan-credits')).toBe('$0.20/hr')

    const live = parseModelRate({ kind: 'perUnit', unit: 'seconds', minUsd: 0.05 / 60, maxUsd: 0.05 / 60, asOf: '2026-12-11' })
    expect(formatRateCompact(live, 'plan-credits')).toBe('$0.05/min')

    const dynamic = parseModelRate({ kind: 'dynamic' })
    expect(formatRateCompact(dynamic, 'paid')).toBe('Dynamic rate')

    expect(formatRateCompact(null, 'plan')).toBe('Included in plan')
    expect(formatRateDetail(null, 'plan')).toBe('Included in usage plan · $0 per call')
    expect(formatRateDetail(null, 'paid')).toBe('Rate unavailable in Apicity')
    expect(parsePlanAllowance({ summary: 'Google AI Pro $10/mo', detail: 'Claim in AI Studio', docsUrl: 'https://aistudio.google.com/docs/google-ai-plans#claim-api-credits' })).toEqual({
      summary: 'Google AI Pro $10/mo',
      detail: 'Claim in AI Studio',
      docsUrl: 'https://aistudio.google.com/docs/google-ai-plans#claim-api-credits',
    })
    expect(parsePlanAllowance({ summary: 'missing detail' })).toBeNull()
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
