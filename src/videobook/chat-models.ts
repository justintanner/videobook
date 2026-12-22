import { recordValue } from './value-decoders'

export type ChatBilling = 'plan' | 'paid'

export interface ChatModelOption {
  id: string
  label: string
  description: string
  provider: string
  providerLabel: string
  model: string
  reasoning: string
  billing: ChatBilling
  credential: string
  available: boolean
}

export interface ChatModelCatalog {
  defaultModel: string
  models: readonly ChatModelOption[]
  analysis?: { selected: string; models: readonly ChatModelOption[] }
}

const DEFAULT_ROUTE = 'openai:gpt-6-astra'

const LEGACY_SELECTIONS: Readonly<Record<string, string>> = {
  'gpt-6-astra': DEFAULT_ROUTE,
}

export const fallbackChatModelCatalog: ChatModelCatalog = {
  defaultModel: DEFAULT_ROUTE,
  models: [{
    id: DEFAULT_ROUTE,
    label: 'Astra',
    description: 'Routes every composer request and configures its tools',
    provider: 'openai',
    providerLabel: 'OpenAI',
    model: 'gpt-6-astra',
    reasoning: 'medium',
    billing: 'paid',
    credential: 'OPENAI_API_KEY',
    available: true,
  }],
}

function stringField(source: Record<string, unknown>, key: string): string | null {
  const value = source[key]
  return typeof value === 'string' && value.trim() ? value : null
}

function chatModelOption(entry: unknown): ChatModelOption[] {
  const source = recordValue(entry)
  if (!source) return []
  const id = stringField(source, 'id')
  const label = stringField(source, 'label')
  const description = stringField(source, 'description')
  const provider = stringField(source, 'provider')
  const providerLabel = stringField(source, 'providerLabel')
  const model = stringField(source, 'model')
  if (!id || !label || !description || !provider || !providerLabel || !model) return []
  return [{
    id,
    label,
    description,
    provider,
    providerLabel,
    model,
    reasoning: stringField(source, 'reasoning') ?? '',
    billing: source.billing === 'plan' ? 'plan' : 'paid',
    credential: stringField(source, 'credential') ?? '',
    available: source.available !== false,
  }]
}

export function asChatModelCatalog(value: unknown): ChatModelCatalog {
  const source = recordValue(value)
  const models = Array.isArray(source?.models) ? source.models.flatMap(chatModelOption) : []
  const requested = typeof source?.defaultModel === 'string' ? source.defaultModel : DEFAULT_ROUTE
  const defaultModel = models.find((model) => model.id === requested && model.available)?.id
    ?? models.find((model) => model.available)?.id
    ?? models[0]?.id
  if (!defaultModel) return fallbackChatModelCatalog
  const analysis = recordValue(source?.analysis)
  const options = Array.isArray(analysis?.models) ? analysis.models.flatMap(chatModelOption) : []
  const selected = options.find(option => option.id === analysis?.selected)
  return selected ? { defaultModel, models, analysis: { selected: selected.id, models: options } } : { defaultModel, models }
}

export function resolveChatModelSelection(
  catalog: ChatModelCatalog,
  selection: string,
): string {
  const id = LEGACY_SELECTIONS[selection] ?? selection
  return catalog.models.some((model) => model.id === id && model.available)
    ? id
    : catalog.defaultModel
}

export function selectableChatModels(
  catalog: ChatModelCatalog,
  selection: string,
): readonly ChatModelOption[] {
  return catalog.models.filter((model) => model.available || model.id === selection)
}

export function chatBillingLabel(billing: ChatBilling): string {
  return billing === 'plan' ? 'Usage plan' : 'Paid'
}
