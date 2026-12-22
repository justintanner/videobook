import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SettingsScreen } from '@/components/videobook/SettingsScreen'
import { asChatModelCatalog, emptyChatModelCatalog } from '@/videobook/chat-models'
import { parseSettingsProviders } from '@/videobook/settings'
import { initialXConnectionState } from '@/videobook/x-connection'

const noopAsync = async () => {}
const ignore = () => {}

const openAiAllowance = {
  summary: 'ChatGPT Pro $100–$500/mo · Business up to $500/mo',
  detail: 'Eligible ChatGPT Pro and Business plans include monthly API credits.',
  docsUrl: 'https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions',
}

const geminiAllowance = {
  summary: 'Google AI Pro $10/mo · Ultra 5x $40/mo · Ultra 20x $100/mo',
  detail: 'Eligible Google AI Pro and Ultra plans include monthly Gemini API credits.',
  docsUrl: 'https://aistudio.google.com/docs/google-ai-plans#claim-api-credits',
}

const catalog = asChatModelCatalog({
  defaultModel: 'openai:gpt-6-astra',
  models: [
    {
      id: 'openai:gpt-6-astra', label: 'Astra', description: 'Routes', provider: 'openai', providerLabel: 'OpenAI',
      model: 'gpt-6-astra', reasoning: 'medium', billing: 'plan-credits', credential: 'OPENAI_API_KEY', available: true,
      rate: { kind: 'tokens', inputUsdPerMillion: 10, outputUsdPerMillion: 50, cacheReadUsdPerMillion: 1, asOf: '2026-11-04' },
      allowance: openAiAllowance,
    },
    {
      id: 'anthropic:claude-fable-5-2', label: 'Fable 5.2', description: 'Claude', provider: 'anthropic', providerLabel: 'Anthropic',
      model: 'claude-fable-5-2', reasoning: 'adaptive', billing: 'plan-credits', credential: 'ANTHROPIC_API_KEY', available: false,
      rate: { kind: 'tokens', inputUsdPerMillion: 8, outputUsdPerMillion: 40, cacheReadUsdPerMillion: 0.2, asOf: '2026-12-13' },
    },
    {
      id: 'google:gemini-4-neon', label: 'Neon 4', description: 'Vertex', provider: 'google', providerLabel: 'Google Vertex AI',
      model: 'gemini-4-neon', reasoning: 'xhigh', billing: 'paid', credential: 'GOOGLE_API_KEY', available: true,
      rate: { kind: 'tokens', inputUsdPerMillion: 3, outputUsdPerMillion: 15, cacheReadUsdPerMillion: 0.15, asOf: '2026-12-13' },
      allowance: null,
    },
  ],
  analysis: {
    selected: 'gemini:gemini-4-neon',
    models: [
      {
        id: 'gemini:gemini-4-neon', label: 'Neon 4', description: 'Gemini', provider: 'gemini', providerLabel: 'Google AI Studio',
        model: 'gemini-4-neon', billing: 'plan-credits', credential: 'GEMINI_API_KEY', available: true,
        rate: { kind: 'tokens', inputUsdPerMillion: 3, outputUsdPerMillion: 15, cacheReadUsdPerMillion: 0.15, asOf: '2026-12-13' },
        allowance: geminiAllowance,
      },
      {
        id: 'xai:grok-4.7', label: 'Grok 4.7', description: 'Grok', provider: 'xai', providerLabel: 'xAI',
        model: 'grok-4.7', billing: 'paid', credential: 'XAI_API_KEY', available: false,
        rate: { kind: 'tokens', inputUsdPerMillion: 2, outputUsdPerMillion: 6, cacheReadUsdPerMillion: 0.5, asOf: '2026-11-04' },
        allowance: null,
      },
    ],
  },
})

function render(selected: string): string {
  return renderToStaticMarkup(createElement(SettingsScreen, {
    providers: parseSettingsProviders({ providers: [
      { envKey: 'OPENAI_API_KEY', provider: 'openai', label: 'OpenAI', billing: 'plan-credits', allowance: openAiAllowance, keyStatus: 'configured', maskedKey: 'sk-***', editable: true, secret: true, source: 'env' },
      { envKey: 'GOOGLE_API_KEY', provider: 'google', label: 'Google Vertex AI', billing: 'paid', allowance: null, keyStatus: 'configured', maskedKey: 'AIza***', editable: true, secret: true, source: 'env' },
      { envKey: 'FLOW2API_API_KEY', provider: 'flow2api', label: 'Flow2API', billing: 'plan', allowance: null, keyStatus: 'configured', editable: false, secret: true, source: '1password' },
      { envKey: 'X_CLIENT_ID', provider: 'x', label: 'X OAuth', billing: null, allowance: null, keyStatus: 'missing', maskedKey: null, editable: true, secret: false, source: 'missing' },
    ] }),
    loading: false,
    error: null,
    refreshed: true,
    storage: null,
    bookId: '',
    bookName: null,
    connection: initialXConnectionState,
    busy: false,
    onRefresh: noopAsync,
    onSave: noopAsync,
    onConnect: ignore,
    catalog,
    onCatalogChange: ignore,
    selectedChatModel: selected,
    onChatModelChange: ignore,
  }))
}

describe('Chat and analysis settings', () => {
  it('shows all three billing distinctions, Apicity rates, and monthly plan credit allowances', () => {
    const html = render('google:gemini-4-neon')
    expect(html).toContain('Chat &amp; analysis')
    expect(html).not.toMatch(/>Astra<\/h2>|>AI providers</u)
    const chat = html.slice(html.indexOf('>Chat</strong>'), html.indexOf('>Analysis</strong>'))
    expect(chat).toContain('this browser')
    expect(chat).toContain('settings-billing-paid">Pay-per-use API<')
    expect(chat).toMatch(/value="google" selected="">Google Vertex AI · Pay-per-use API/u)
    expect(chat).toContain('value="google:gemini-4-neon" selected="">Gemini 4 Neon · $3 / $15 per 1M')
    expect(chat).toContain('$3 in / $15 out per 1M tokens · $0.15 cached')
    expect(chat).not.toContain('Monthly plan credits:')

    const analysis = html.slice(html.indexOf('>Analysis</strong>'), html.indexOf('id="settings-providers-heading"'))
    expect(analysis).toContain('all projects')
    expect(analysis).toContain('settings-billing-plan-credits">Plan credits + API<')
    expect(analysis).toContain('value="gemini" selected="">Google AI Studio · Plan credits + API')
    expect(analysis).toContain('value="gemini:gemini-4-neon" selected="">Gemini 4 Neon · $3 / $15 per 1M')
    expect(analysis).toContain('Monthly plan credits: Google AI Pro $10/mo · Ultra 5x $40/mo · Ultra 20x $100/mo')
    expect(analysis).toContain('https://aistudio.google.com/docs/google-ai-plans#claim-api-credits')
    expect(analysis).toContain('Usage plan')
    expect(analysis).toContain('Plan credits + API')
    expect(analysis).toContain('Pay-per-use API')
  })

  it('disables providers without credentials and keeps generation out of both pickers', () => {
    const html = render('openai:gpt-6-astra')
    const choices = html.slice(0, html.indexOf('id="settings-providers-heading"'))
    expect(choices).toMatch(/<option [^>]*disabled=""[^>]*>Anthropic · Plan credits \+ API · key required/u)
    expect(choices).toMatch(/<option [^>]*disabled=""[^>]*>xAI · Pay-per-use API · key required/u)
    expect(choices).toContain('$10 in / $50 out per 1M tokens · $1 cached')
    expect(choices).toContain('Monthly plan credits: ChatGPT Pro $100–$500/mo · Business up to $500/mo')
    expect(choices).not.toContain('Flow2API')
    expect(html.slice(html.indexOf('id="settings-media-heading"'))).toContain('Flow2API · Nano Banana 3 and Omni')
  })

  it('marks model and media keys with all three billing tiers and leaves account keys unmarked', () => {
    const html = render('openai:gpt-6-astra')
    const keys = html.slice(html.indexOf('id="settings-providers-heading"'), html.indexOf('id="settings-media-heading"'))
    expect(keys.match(/settings-billing-plan-credits/gu)).toHaveLength(1)
    expect(keys.match(/settings-billing-paid/gu)).toHaveLength(1)
    expect(keys).toContain('ChatGPT Pro $100–$500/mo · Business up to $500/mo')
    const media = html.slice(html.indexOf('id="settings-media-heading"'), html.indexOf('id="settings-accounts-heading"'))
    expect(media.match(/settings-billing-plan"/gu)).toHaveLength(1)
    expect(html.slice(html.indexOf('id="settings-accounts-heading"'))).not.toContain('settings-billing')
  })

  it('does not fabricate Astra when the live catalog has not loaded yet', () => {
    const html = renderToStaticMarkup(createElement(SettingsScreen, {
      providers: [],
      loading: false,
      error: null,
      refreshed: false,
      storage: null,
      bookId: '',
      bookName: null,
      connection: initialXConnectionState,
      busy: false,
      onRefresh: noopAsync,
      onSave: noopAsync,
      onConnect: ignore,
      catalog: emptyChatModelCatalog,
      onCatalogChange: ignore,
      selectedChatModel: '',
      onChatModelChange: ignore,
    }))
    expect(html).toContain('Refresh to load model settings.')
    expect(html).not.toContain('Astra')
  })
})
