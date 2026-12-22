import { parseModelBilling, parsePlanAllowance, type ModelBilling, type PlanAllowance } from './model-rate'

export type SettingsBilling = ModelBilling

type CreditBalance =
  | { status: 'ok'; postedUsd: number; estimatedRemainingUsd: number | null; fetchedAt: string }
  | { status: 'error' }

export interface SettingsProvider {
  envKey: string
  provider: string
  label: string
  billing: SettingsBilling | null
  allowance: PlanAllowance | null
  balance: CreditBalance | null
  keyStatus: string
  maskedKey: string | null
  editable: boolean
  secret: boolean
  source: string
}

interface SettingsStorageValue {
  state: string
  head: string
  pendingObjects: number
  lastError?: string
}

export type SettingsStorageSnapshot =
  | { bookId: string; status: 'loading' }
  | { bookId: string; status: 'ready'; value: SettingsStorageValue }
  | { bookId: string; status: 'error'; error: string }

const languageKeyOrder = ['KIE_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']

export const creditProviders = [
  { envKey: 'OPENAI_API_KEY', label: 'OpenAI', billingUrl: 'https://platform.openai.com/settings/organization/billing/credit-grants' },
  { envKey: 'GEMINI_API_KEY', label: 'Google AI Studio', billingUrl: 'https://aistudio.google.com/billing' },
  { envKey: 'XAI_API_KEY', label: 'xAI', billingUrl: 'https://console.x.ai/team/default/billing' },
] as const

export function hasCreditRow(key: string): boolean {
  return creditProviders.some(provider => provider.envKey === key)
}

export function languageKeyRank(key: string): number {
  const index = languageKeyOrder.indexOf(key)
  return index === -1 ? languageKeyOrder.length : index
}

const settingLabels: Readonly<Record<string, string>> = {
  GOOGLE_SERVICE_ACCOUNT_JSON: 'Vertex AI service account',
  GOOGLE_CLOUD_PROJECT: 'Vertex AI project',
  FLOW2API_API_KEY: 'Flow2API · Nano Banana 3 and Omni',
  FLOW2API_BASE_URL: 'Flow2API URL',
  X_CLIENT_ID: 'X client ID',
  X_CLIENT_SECRET: 'X client secret',
  B2_ACCESS_KEY_ID: 'Access key ID',
  B2_SECRET_ACCESS_KEY: 'Secret access key',
  B2_REGION: 'Region',
  B2_BUCKET: 'Bucket',
  B2_ENDPOINT: 'Endpoint',
  B2_ARCHIVE_PREFIX: 'Archive prefix',
}

export function settingLabel(provider: SettingsProvider): string {
  return settingLabels[provider.envKey] ?? provider.label
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function parseCreditBalance(value: unknown): CreditBalance | null {
  const credits = objectValue(value)
  if (credits?.status === 'error') return { status: 'error' }
  if (credits?.status !== 'ok' || credits.unit !== 'USD') return null
  if (typeof credits.value !== 'number' || !Number.isFinite(credits.value)
    || typeof credits.fetchedAt !== 'string' || !Number.isFinite(Date.parse(credits.fetchedAt))) return { status: 'error' }
  const remaining = credits.estimatedRemainingUsd
  return {
    status: 'ok',
    postedUsd: credits.value,
    estimatedRemainingUsd: typeof remaining === 'number' && Number.isFinite(remaining) ? remaining : null,
    fetchedAt: credits.fetchedAt,
  }
}

export function parseSettingsProviders(value: unknown): SettingsProvider[] {
  const data = objectValue(value)
  if (!Array.isArray(data?.providers)) throw new Error('Could not read provider settings')
  return data.providers.flatMap(entry => {
    const provider = objectValue(entry)
    if (!provider || typeof provider.envKey !== 'string'
      || typeof provider.label !== 'string' || typeof provider.provider !== 'string') return []
    return [{
      envKey: provider.envKey,
      provider: provider.provider,
      label: provider.label,
      billing: parseModelBilling(provider.billing),
      allowance: parsePlanAllowance(provider.allowance),
      balance: parseCreditBalance(provider.credits),
      keyStatus: typeof provider.keyStatus === 'string' ? provider.keyStatus : 'missing',
      maskedKey: typeof provider.maskedKey === 'string' ? provider.maskedKey : null,
      editable: provider.editable === true && provider.source !== '1password',
      secret: provider.secret !== false,
      source: typeof provider.source === 'string' ? provider.source : 'missing',
    }]
  })
}

export interface ProviderBalance {
  id: string
  label: string
  unit: 'USD' | 'credits' | 'characters'
  remaining: number | null
  limit: number | null
  resetsAt: string | null
  stale: boolean
  readAt: string | null
}

/** Balances the host's collector published; empty when Videobook reads its own. */
export function parseProviderBalances(value: unknown): ProviderBalance[] {
  const rows = objectValue(value)?.balances
  if (!Array.isArray(rows)) return []
  return rows.flatMap(entry => {
    const row = objectValue(entry)
    if (!row || typeof row.id !== 'string' || typeof row.label !== 'string') return []
    if (row.unit !== 'USD' && row.unit !== 'credits' && row.unit !== 'characters') return []
    return [{
      id: row.id,
      label: row.label,
      unit: row.unit,
      remaining: typeof row.remaining === 'number' ? row.remaining : null,
      limit: typeof row.limit === 'number' ? row.limit : null,
      resetsAt: typeof row.resetsAt === 'string' ? row.resetsAt : null,
      stale: row.state === 'stale',
      readAt: typeof row.readAt === 'string' ? row.readAt : null,
    }]
  })
}

export function parseSettingsStorage(value: unknown): SettingsStorageValue {
  const data = objectValue(value)
  if (!data || typeof data.state !== 'string' || typeof data.head !== 'string'
    || typeof data.pendingObjects !== 'number' || !Number.isSafeInteger(data.pendingObjects)
    || data.pendingObjects < 0) throw new Error('Could not read project storage status')
  return {
    ...data,
    state: data.state,
    head: data.head,
    pendingObjects: data.pendingObjects,
    ...(typeof data.lastError === 'string' ? { lastError: data.lastError } : {}),
  }
}
