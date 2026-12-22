import { recordValue } from './value-decoders'

export type ModelBilling = 'plan' | 'plan-credits' | 'paid'

export interface PlanAllowance {
  summary: string
  detail: string
  docsUrl?: string
}

export type ModelRate =
  | {
      kind: 'tokens'
      inputUsdPerMillion: number
      outputUsdPerMillion: number
      cacheReadUsdPerMillion?: number
      asOf: string
    }
  | {
      kind: 'perUnit'
      unit: string
      minUsd: number
      maxUsd: number
      asOf: string
    }
  | {
      kind: 'dynamic'
    }

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function parseModelBilling(value: unknown): ModelBilling | null {
  if (value === 'plan' || value === 'plan-credits' || value === 'paid') return value
  return null
}

export function parsePlanAllowance(value: unknown): PlanAllowance | null {
  const source = recordValue(value)
  if (!source) return null
  const summary = typeof source.summary === 'string' && source.summary.trim() ? source.summary.trim() : null
  const detail = typeof source.detail === 'string' && source.detail.trim() ? source.detail.trim() : null
  if (!summary || !detail) return null
  const docsUrl = typeof source.docsUrl === 'string' && source.docsUrl.trim() ? source.docsUrl.trim() : undefined
  return docsUrl ? { summary, detail, docsUrl } : { summary, detail }
}

export function parseModelRate(value: unknown): ModelRate | null {
  const source = recordValue(value)
  if (!source) return null
  if (source.kind === 'dynamic') return { kind: 'dynamic' }
  if (source.kind === 'tokens') {
    const input = finiteNumber(source.inputUsdPerMillion)
    const output = finiteNumber(source.outputUsdPerMillion)
    const asOf = typeof source.asOf === 'string' ? source.asOf : ''
    if (input === null || output === null) return null
    const cacheRead = finiteNumber(source.cacheReadUsdPerMillion)
    return {
      kind: 'tokens',
      inputUsdPerMillion: input,
      outputUsdPerMillion: output,
      ...(cacheRead !== null ? { cacheReadUsdPerMillion: cacheRead } : {}),
      asOf,
    }
  }
  if (source.kind === 'perUnit') {
    const min = finiteNumber(source.minUsd)
    const max = finiteNumber(source.maxUsd)
    const unit = typeof source.unit === 'string' && source.unit.trim() ? source.unit : null
    const asOf = typeof source.asOf === 'string' ? source.asOf : ''
    if (min === null || max === null || !unit) return null
    return { kind: 'perUnit', unit, minUsd: min, maxUsd: max, asOf }
  }
  return null
}

function formatUsdAmount(usd: number): string {
  const clean = Number(usd.toFixed(10))
  if (clean === 0) return '$0'
  if (Number.isInteger(clean)) return `$${clean}`
  if (clean >= 0.01) {
    const rounded = Number(clean.toFixed(2))
    if (Math.abs(rounded - clean) < 1e-9) return `$${clean.toFixed(2)}`
    return `$${clean.toFixed(4).replace(/0+$/u, '').replace(/\.$/u, '')}`
  }
  return `$${clean.toFixed(4).replace(/0+$/u, '').replace(/\.$/u, '')}`
}

function scaledPerUnit(unit: string, minUsd: number, maxUsd: number): { min: number; max: number; suffix: string } {
  if (unit === 'characters' && maxUsd < 0.001) {
    return { min: minUsd * 1000, max: maxUsd * 1000, suffix: '1K chars' }
  }
  if (unit === 'seconds' && maxUsd < 0.005) {
    const perMinMax = maxUsd * 60
    const hourlyMin = minUsd * 3600
    const hourlyMax = maxUsd * 3600
    if (perMinMax < 0.01 && Math.abs(hourlyMin - Math.round(hourlyMin * 100) / 100) < 1e-6) {
      return { min: hourlyMin, max: hourlyMax, suffix: 'hr' }
    }
    return { min: minUsd * 60, max: perMinMax, suffix: 'min' }
  }
  const labels: Readonly<Record<string, string>> = {
    seconds: 's',
    images: 'image',
    generations: 'gen',
    megapixels: 'MP',
    songs: 'song',
    characters: 'char',
    requests: 'req',
    segments: 'segment',
    bytes: 'byte',
    resources: 'resource',
    'gib-downloaded': 'GiB',
  }
  return { min: minUsd, max: maxUsd, suffix: labels[unit] ?? unit }
}

function formatPerUnit(rate: Extract<ModelRate, { kind: 'perUnit' }>, separator: '/' | ' per '): string {
  const { min, max, suffix } = scaledPerUnit(rate.unit, rate.minUsd, rate.maxUsd)
  const minText = formatUsdAmount(min)
  const maxText = formatUsdAmount(max)
  const amount = minText === maxText ? minText : `${minText}–${maxText}`
  return `${amount}${separator}${suffix}`
}

export function formatRateCompact(rate: ModelRate | null | undefined, billing: ModelBilling): string | null {
  if (billing === 'plan') return 'Included in plan'
  if (!rate) return null
  if (rate.kind === 'dynamic') return 'Dynamic rate'
  if (rate.kind === 'tokens') {
    return `${formatUsdAmount(rate.inputUsdPerMillion)} / ${formatUsdAmount(rate.outputUsdPerMillion)} per 1M`
  }
  return formatPerUnit(rate, '/')
}

export function formatRateDetail(rate: ModelRate | null | undefined, billing: ModelBilling): string {
  if (billing === 'plan') return 'Included in usage plan · $0 per call'
  if (!rate) return 'Rate unavailable in Apicity'
  if (rate.kind === 'dynamic') return 'Dynamic rate · priced per call by provider'
  if (rate.kind === 'tokens') {
    const base = `${formatUsdAmount(rate.inputUsdPerMillion)} in / ${formatUsdAmount(rate.outputUsdPerMillion)} out per 1M tokens`
    if (rate.cacheReadUsdPerMillion === undefined) return base
    return `${base} · ${formatUsdAmount(rate.cacheReadUsdPerMillion)} cached`
  }
  return formatPerUnit(rate, ' per ')
}
