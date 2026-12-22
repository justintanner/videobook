import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SettingsScreen } from '@/components/videobook/SettingsScreen'
import { asChatModelCatalog, emptyChatModelCatalog } from '@/videobook/chat-models'
import { parseSettingsProviders } from '@/videobook/settings'
import { initialXConnectionState } from '@/videobook/x-connection'

const noopAsync = async () => {}
const ignore = () => {}

const catalog = asChatModelCatalog({
  defaultModel: 'openai:gpt-6-astra',
  models: [
    {
      id: 'openai:gpt-6-astra', label: 'Astra', description: 'Routes', provider: 'openai', providerLabel: 'OpenAI',
      model: 'gpt-6-astra', reasoning: 'medium', billing: 'paid', credential: 'OPENAI_API_KEY', available: true,
      rate: { kind: 'tokens', inputUsdPerMillion: 10, outputUsdPerMillion: 50, cacheReadUsdPerMillion: 1, asOf: '2026-11-04' },
    },
    {
      id: 'anthropic:claude-fable-5-2', label: 'Fable 5.2', description: 'Claude', provider: 'anthropic', providerLabel: 'Anthropic',
      model: 'claude-fable-5-2', reasoning: 'adaptive', billing: 'paid', credential: 'ANTHROPIC_API_KEY', available: false,
      rate: { kind: 'tokens', inputUsdPerMillion: 8, outputUsdPerMillion: 40, cacheReadUsdPerMillion: 0.2, asOf: '2026-12-13' },
    },
    {
      id: 'kimicoding:k3', label: 'Kimi K3', description: 'Kimi', provider: 'kimicoding', providerLabel: 'Kimi Coding',
      model: 'k3', reasoning: 'high', billing: 'plan', credential: 'KIMI_CODING_API_KEY', available: true,
      rate: null,
    },
  ],
  analysis: {
    selected: 'gemini:gemini-4-neon',
    models: [
      {
        id: 'gemini:gemini-4-neon', label: 'Neon 4', description: 'Gemini', provider: 'gemini', providerLabel: 'Google AI Studio',
        model: 'gemini-4-neon', billing: 'paid', credential: 'GEMINI_API_KEY', available: true,
        rate: { kind: 'tokens', inputUsdPerMillion: 3, outputUsdPerMillion: 15, cacheReadUsdPerMillion: 0.15, asOf: '2026-12-13' },
      },
      {
        id: 'xai:grok-4.7', label: 'Grok 4.7', description: 'Grok', provider: 'xai', providerLabel: 'xAI',
        model: 'grok-4.7', billing: 'paid', credential: 'XAI_API_KEY', available: false,
        rate: { kind: 'tokens', inputUsdPerMillion: 2, outputUsdPerMillion: 6, cacheReadUsdPerMillion: 0.5, asOf: '2026-11-04' },
      },
    ],
  },
})

function render(selected: string): string {
  return renderToStaticMarkup(createElement(SettingsScreen, {
    providers: parseSettingsProviders({ providers: [
      { envKey: 'OPENAI_API_KEY', provider: 'openai', label: 'OpenAI', billing: 'paid', keyStatus: 'configured', maskedKey: 'sk-***', editable: true, secret: true, source: 'env' },
      { envKey: 'KIMI_CODING_API_KEY', provider: 'kimicoding', label: 'Kimi Coding', billing: 'plan', keyStatus: 'configured', maskedKey: 'km-***', editable: true, secret: true, source: 'env' },
      { envKey: 'FLOW2API_API_KEY', provider: 'flow2api', label: 'Flow2API', billing: 'plan', keyStatus: 'configured', editable: false, secret: true, source: '1password' },
      { envKey: 'X_CLIENT_ID', provider: 'x', label: 'X OAuth', billing: null, keyStatus: 'missing', maskedKey: null, editable: true, secret: false, source: 'missing' },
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
  it('shows independent provider and model choices, billing mode, and Apicity rates', () => {
    const html = render('kimicoding:k3')
    expect(html).toContain('Chat &amp; analysis')
    expect(html).not.toMatch(/>Astra<\/h2>|>AI providers</u)
    const chat = html.slice(html.indexOf('>Chat</strong>'), html.indexOf('>Analysis</strong>'))
    expect(chat).toContain('this browser')
    expect(chat).toContain('settings-billing-plan">Usage plan<')
    expect(chat).toMatch(/value="kimicoding" selected="">Kimi Coding · Usage plan/u)
    expect(chat).toContain('value="kimicoding:k3" selected="">Kimi K3 · Included in plan')
    expect(chat).toContain('Included in usage plan · $0 per call')
    expect(chat).not.toContain('Gemini 4 Neon')
    const analysis = html.slice(html.indexOf('>Analysis</strong>'), html.indexOf('id="settings-providers-heading"'))
    expect(analysis).toContain('all projects')
    expect(analysis).toContain('value="gemini" selected="">Google AI Studio · Pay-per-use API')
    expect(analysis).toContain('value="gemini:gemini-4-neon" selected="">Gemini 4 Neon · $3 / $15 per 1M')
    expect(analysis).toContain('$3 in / $15 out per 1M tokens · $0.15 cached')
    expect(analysis).toContain('paid Gemini API key')
    expect(analysis).toContain('settings-billing-paid">Pay-per-use API<')
  })

  it('disables providers without credentials and keeps generation out of both pickers', () => {
    const html = render('openai:gpt-6-astra')
    const choices = html.slice(0, html.indexOf('id="settings-providers-heading"'))
    expect(choices).toMatch(/<option [^>]*disabled=""[^>]*>Anthropic · Pay-per-use API · key required/u)
    expect(choices).toMatch(/<option [^>]*disabled=""[^>]*>xAI · Pay-per-use API · key required/u)
    expect(choices).toContain('$10 in / $50 out per 1M tokens · $1 cached')
    expect(choices).not.toContain('Flow2API')
    expect(html.slice(html.indexOf('id="settings-media-heading"'))).toContain('Flow2API · Nano Banana 3 and Omni')
  })

  it('marks model keys with billing and leaves account keys unmarked', () => {
    const html = render('openai:gpt-6-astra')
    const keys = html.slice(html.indexOf('id="settings-providers-heading"'), html.indexOf('id="settings-media-heading"'))
    expect(keys.match(/settings-billing-plan/gu)).toHaveLength(1)
    expect(keys.match(/settings-billing-paid/gu)).toHaveLength(1)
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
