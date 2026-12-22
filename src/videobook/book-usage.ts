import type { UsageEntry, UsageRollupGroup, UsageRollupTotals, UsageSummary, UsageTotals } from 'videobook-engine'
import {
  parseModelBilling,
  parseModelRate,
  parsePlanAllowance,
  type ModelBilling,
  type ModelRate,
  type PlanAllowance,
} from './model-rate'
import { recordValue } from './value-decoders'

export interface UsageModelMeta {
  providerLabel: string
  modelLabel: string
  billing: ModelBilling
  rate: ModelRate | null
  allowance?: PlanAllowance | null
}

export type UsageScope = { id: string; totals: UsageRollupTotals; calls: UsageEntry[]; runs?: UsageRollupGroup[] }

export type BookUsageSnapshot = UsageSummary & {
  recent: UsageEntry[]
  incomplete: boolean
  models?: Readonly<Record<string, UsageModelMeta>>
  rollup?: UsageRollupTotals
  cell?: UsageScope
  run?: UsageScope
}

const FALLBACK_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google Vertex AI',
  gemini: 'Google AI Studio',
  xai: 'xAI',
  kie: 'Kie',
  fal: 'FAL',
  alibaba: 'Alibaba',
  dashscope: 'DashScope',
  elevenlabs: 'ElevenLabs',
  machgen: 'MachGen',
  wavespeed: 'WaveSpeed',
  nunchux: 'Nunchux',
  flow2api: 'Flow2API',
}

const FALLBACK_PLAN_PROVIDERS: ReadonlySet<string> = new Set(['flow2api'])
const FALLBACK_PLAN_CREDITS_PROVIDERS: ReadonlySet<string> = new Set(['openai', 'anthropic', 'gemini', 'elevenlabs'])

function parseUsageModels(value: unknown): Readonly<Record<string, UsageModelMeta>> | undefined {
  const source = recordValue(value)
  if (!source) return undefined
  const models: Record<string, UsageModelMeta> = {}
  for (const [key, entry] of Object.entries(source)) {
    const raw = recordValue(entry)
    if (!raw || typeof raw.providerLabel !== 'string' || typeof raw.modelLabel !== 'string') continue
    models[key] = {
      providerLabel: raw.providerLabel,
      modelLabel: raw.modelLabel,
      billing: parseModelBilling(raw.billing) ?? 'paid',
      rate: parseModelRate(raw.rate),
      allowance: parsePlanAllowance(raw.allowance),
    }
  }
  return models
}

export function usageModelInfo(
  snapshot: BookUsageSnapshot | null | undefined,
  provider: string,
  model: string,
): UsageModelMeta {
  const fromServer = snapshot?.models?.[`${provider}:${model}`]
  if (fromServer) return fromServer
  const key = provider.trim().toLowerCase()
  const billing: ModelBilling = FALLBACK_PLAN_PROVIDERS.has(key)
    ? 'plan'
    : FALLBACK_PLAN_CREDITS_PROVIDERS.has(key)
      ? 'plan-credits'
      : 'paid'
  return {
    providerLabel: FALLBACK_PROVIDER_LABELS[key]
      ?? (key ? key.replaceAll('_', ' ').replace(/^./u, (char) => char.toUpperCase()) : 'Provider'),
    modelLabel: model,
    billing,
    rate: null,
    allowance: null,
  }
}

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const exact = new Intl.NumberFormat('en-US')

export const usageActivityLabels: Record<UsageEntry['activity'], string> = {
  images: 'Images', video: 'Video', audio: 'Audio', chat: 'Chat', voice: 'Voice', analysis: 'Analysis & transcription',
}

export function formatUsageTokens(tokens: number, full = false): string {
  return (full ? exact : compact).format(tokens)
}

export function formatUsageCost(usd: number): string {
  if (usd > 0 && usd < 0.01) return '<$0.01'
  return `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function usageCostLabel(totals: UsageTotals): string {
  const usd = totals.reportedUsd + totals.estimatedUsd
  if (usd === 0 && totals.unpriced > 0) return '— cost'
  return `${totals.estimatedUsd > 0 ? '~' : ''}${formatUsageCost(usd)}`
}

export function parseBookUsage(value: unknown): BookUsageSnapshot {
  if (!value || typeof value !== 'object') throw new Error('Usage is unavailable')
  const snapshot = value as Partial<BookUsageSnapshot>
  if (typeof snapshot.trackedSince !== 'number' || !snapshot.totals || !Array.isArray(snapshot.groups) || !Array.isArray(snapshot.recent)) throw new Error('Usage is unavailable')
  const models = parseUsageModels((value as Record<string, unknown>).models)
  return models ? { ...(snapshot as BookUsageSnapshot), models } : snapshot as BookUsageSnapshot
}
