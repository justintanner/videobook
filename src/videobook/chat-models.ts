import {
  parseModelBilling,
  parseModelRate,
  parsePlanAllowance,
  type ModelBilling,
  type ModelRate,
  type PlanAllowance,
} from './model-rate'
import { recordValue } from './value-decoders'

export type ChatBilling = ModelBilling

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
  rate?: ModelRate | null
  allowance?: PlanAllowance | null
}

export interface ChatModelCatalog {
  defaultModel: string
  models: readonly ChatModelOption[]
  analysis?: { selected: string; models: readonly ChatModelOption[] }
}

const LEGACY_SELECTIONS: Readonly<Record<string, string>> = {
  'gpt-6-astra': 'openai:gpt-6-astra',
}

export const emptyChatModelCatalog: ChatModelCatalog = {
  defaultModel: '',
  models: [],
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
    billing: parseModelBilling(source.billing) ?? 'paid',
    credential: stringField(source, 'credential') ?? '',
    available: source.available !== false,
    rate: parseModelRate(source.rate),
    allowance: parsePlanAllowance(source.allowance),
  }]
}

export function asChatModelCatalog(value: unknown): ChatModelCatalog {
  const source = recordValue(value)
  const models = Array.isArray(source?.models) ? source.models.flatMap(chatModelOption) : []
  const requested = typeof source?.defaultModel === 'string' ? source.defaultModel : ''
  const defaultModel = models.find((model) => model.id === requested && model.available)?.id
    ?? models.find((model) => model.available)?.id
    ?? models.find((model) => model.id === requested)?.id
    ?? models[0]?.id
  if (!defaultModel) return emptyChatModelCatalog
  const analysis = recordValue(source?.analysis)
  const options = Array.isArray(analysis?.models) ? analysis.models.flatMap(chatModelOption) : []
  const selected = options.find((option) => option.id === analysis?.selected)
  return selected ? { defaultModel, models, analysis: { selected: selected.id, models: options } } : { defaultModel, models }
}

export function resolveChatModelSelection(
  catalog: ChatModelCatalog,
  selection: string,
): string {
  const id = LEGACY_SELECTIONS[selection] ?? selection
  if (catalog.models.length === 0) return id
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

export function selectedAnalysisModel(catalog: ChatModelCatalog): ChatModelOption | null {
  const analysis = catalog.analysis
  return analysis?.models.find((option) => option.id === analysis.selected) ?? null
}

export function analysisModelByName(
  catalog: ChatModelCatalog,
  modelName: string | null | undefined,
): ChatModelOption | null {
  const trimmed = modelName?.trim()
  if (!trimmed) return null
  const current = selectedAnalysisModel(catalog)
  if (current && (current.id === trimmed || current.model === trimmed)) return current
  const models = catalog.analysis?.models ?? []
  return models.find((option) => option.id === trimmed || option.model === trimmed) ?? null
}

export function chatModelDisplayName(model: Pick<ChatModelOption, 'model' | 'label'>): string {
  if (model.model === 'gemini-4-neon') return 'Gemini 4 Neon'
  if (model.model === 'gpt-6-astra') return 'GPT-6 Astra'
  if (model.model === 'gpt-6.3-astra' || model.model === 'gpt-6-3-astra') return 'GPT-6.3 Astra'
  if (model.model === 'gpt-5.6-sol' || model.model === 'gpt-5-6-sol') return 'GPT-5.6 Sol'
  return model.label
}

export function chatBillingLabel(billing: ChatBilling): string {
  if (billing === 'plan') return 'Usage plan'
  if (billing === 'plan-credits') return 'Plan credits + API'
  return 'Pay-per-use API'
}

export function chatProviderShortLabel(provider: string, providerLabel: string): string {
  if (provider === 'google') return 'Vertex'
  if (provider === 'gemini') return 'AI Studio'
  return providerLabel
}
