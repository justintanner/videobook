import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SettingsScreen } from '@/components/videobook/SettingsScreen'
import { asChatModelCatalog } from '@/videobook/chat-models'
import { parseSettingsProviders } from '@/videobook/settings'
import { initialXConnectionState } from '@/videobook/x-connection'

const noopAsync = async () => {}
const ignore = () => {}

const catalog = asChatModelCatalog({
  defaultModel: 'openai:gpt-6-astra',
  models: [
    { id: 'openai:gpt-6-astra', label: 'Astra', description: 'Routes', provider: 'openai', providerLabel: 'OpenAI', model: 'gpt-6-astra', reasoning: 'medium', billing: 'paid', credential: 'OPENAI_API_KEY', available: true },
    { id: 'anthropic:claude-fable-5-2', label: 'Fable 5.2', description: 'Claude', provider: 'anthropic', providerLabel: 'Anthropic', model: 'claude-fable-5-2', reasoning: 'adaptive', billing: 'paid', credential: 'ANTHROPIC_API_KEY', available: false },
    { id: 'kimicoding:k3', label: 'Kimi K3', description: 'Kimi', provider: 'kimicoding', providerLabel: 'Kimi Coding', model: 'k3', reasoning: 'high', billing: 'plan', credential: 'KIMI_CODING_API_KEY', available: true },
  ],
})

function render(selected: string): string {
  return renderToStaticMarkup(createElement(SettingsScreen, {
    providers: parseSettingsProviders({ providers: [
      { envKey: 'OPENAI_API_KEY', provider: 'openai', label: 'OpenAI', billing: 'paid', keyStatus: 'configured', maskedKey: 'sk-***', editable: true, secret: true, source: 'env' },
      { envKey: 'KIMI_CODING_API_KEY', provider: 'kimicoding', label: 'Kimi Coding', billing: 'plan', keyStatus: 'configured', maskedKey: 'km-***', editable: true, secret: true, source: 'env' },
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
    chatModels: catalog.models,
    selectedChatModel: selected,
    onChatModelChange: ignore,
  }))
}

function routeMarkup(html: string, id: string): string {
  const start = html.indexOf(`id="astra-route-${id}"`)
  expect(start, id).toBeGreaterThan(-1)
  return html.slice(html.lastIndexOf('<label', start), html.indexOf('</label>', start))
}

describe('Astra settings', () => {
  it('lists each Astra route as a provider and model with its billing, and checks the selected one', () => {
    const html = render('kimicoding:k3')
    expect(html).toContain('id="settings-astra-heading"')
    expect(html).toContain('1 on usage plans · 2 paid')
    const kimi = routeMarkup(html, 'kimicoding-k3')
    expect(kimi).toContain('checked=""')
    expect(kimi).toContain('Kimi Coding · k3 · high')
    expect(kimi).toContain('settings-billing-plan">Usage plan<')
    const astra = routeMarkup(html, 'openai-gpt-6-astra')
    expect(astra).not.toContain('checked=""')
    expect(astra).toContain('settings-billing-paid">Paid<')
  })

  it('disables a route whose key is missing and names the key', () => {
    const fable = routeMarkup(render('openai:gpt-6-astra'), 'anthropic-claude-fable-5-2')
    expect(fable).toContain('disabled=""')
    expect(fable).toContain('data-unavailable="true"')
    expect(fable).toContain('Set ANTHROPIC_API_KEY to use this route')
  })

  it('marks AI provider keys as usage plan or paid and leaves account keys unmarked', () => {
    const html = render('openai:gpt-6-astra')
    const providers = html.slice(html.indexOf('id="settings-providers-heading"'), html.indexOf('id="settings-accounts-heading"'))
    expect(providers.match(/settings-billing-plan/gu)).toHaveLength(1)
    expect(providers.match(/settings-billing-paid/gu)).toHaveLength(1)
    const accounts = html.slice(html.indexOf('id="settings-accounts-heading"'))
    expect(accounts).not.toContain('settings-billing')
  })
})
