import type { ModelFrontierRanking } from '../../server/src/media/frontier'
import { generationInputMismatch } from '../../server/src/generation-input-policy'
import type { GenerationConnectedInput } from './notebook-generation-actions'
import { generationInputTarget } from '../../server/src/generation-input-targets'
import {
  actionForProvider,
  generationModelOptions,
  generationProviderFilterOptions,
  type FamilyPickerAction,
} from './generation-provider-picker'
import type { ActionChoice } from './workspace-actions'

const frontierTypes = ['t2i', 'i2i', 't2v', 'i2v', 'r2v', 'v2v'] as const

export type FrontierType = typeof frontierTypes[number]

const frameTargets = new Set(['first_frame', 'last_frame', 'loop', 'keyframe'])

function isFrameTarget(targetInput: string | undefined): boolean {
  return targetInput !== undefined && frameTargets.has(generationInputTarget('image', targetInput))
}

export function parseFrontierRankings(value: unknown): ModelFrontierRanking[] {
  if (!Array.isArray(value)) return []
  return value.filter((row): row is ModelFrontierRanking => {
    if (!row || typeof row !== 'object') return false
    const ranking = row as Record<string, unknown>
    return frontierTypes.some(type => type === ranking.type)
      && typeof ranking.rank === 'number' && Number.isFinite(ranking.rank) && ranking.rank > 0
      && typeof ranking.elo === 'number' && Number.isFinite(ranking.elo)
      && typeof ranking.priceLabel === 'string'
      && typeof ranking.sourceUrl === 'string'
      && typeof ranking.capturedOn === 'string'
  })
}

export function generationFrontierType(
  media: string,
  mode: string,
  operation: string,
  inputs: readonly { type: string; targetInput?: string }[],
): FrontierType | null {
  const direct = frontierTypes.find(type => type === mode)
  if (direct) return direct
  if (mode === 'v2v_refs') return 'v2v'
  if (media === 'generate_image') {
    if (operation === 'layer_image') return null
    const hasImage = inputs.some(input => input.type === 'image' || input.type === 'generate_image')
    return hasImage || operation === 'edit_image' || operation === 'image_to_image' ? 'i2i' : 't2i'
  }
  if (media !== 'generate_video') return null
  const byOperation: Record<string, FrontierType> = {
    text_to_video: 't2v', image_to_video: 'i2v', reference_to_video: 'r2v', edit_video: 'v2v',
  }
  if (!byOperation[operation]) return null
  if (operation !== 'text_to_video') return byOperation[operation]
  if (inputs.some(input => isFrameTarget(input.targetInput))) return 'i2v'
  if (inputs.some(input => input.type === 'video' || input.type === 'generate_video')) return 'v2v'
  if (inputs.some(input => input.type === 'image' || input.type === 'generate_image')) {
    return 'r2v'
  }
  return byOperation[operation]
}

export function frontierPickerGroups<T extends { available?: boolean; disabledReason?: string | null; frontier?: readonly ModelFrontierRanking[] }>(actions: readonly T[], type: FrontierType | null) {
  const rows = actions.map(action => ({
    action,
    ranking: type ? action.frontier?.find(ranking => ranking.type === type) : undefined,
  }))
  const available = rows.filter(row => row.action.available !== false)
  const ranked = available.filter(row => row.ranking && !row.action.disabledReason)
    .sort((left, right) => left.ranking!.rank - right.ranking!.rank)
  const remaining = available.filter(row => !row.ranking && !row.action.disabledReason)
  const disabled = available.filter(row => row.action.disabledReason)
  const unavailable = rows.filter(row => row.action.available === false)
  return [
    { label: 'Frontier models', rows: ranked },
    { label: ranked.length ? 'Other models' : 'Models', rows: remaining },
    { label: 'Unavailable for this request', rows: disabled },
    { label: 'Unavailable · provider not configured', rows: unavailable },
  ].filter(group => group.rows.length > 0)
}

const operationFrontierTypes: Readonly<Record<string, FrontierType>> = {
  text_to_image: 't2i',
  edit_image: 'i2i',
  image_to_image: 'i2i',
  text_to_video: 't2v',
  image_to_video: 'i2v',
  reference_to_video: 'r2v',
  edit_video: 'v2v',
}

function pickerOptions(media: string, values: Record<string, unknown>) {
  const refs = values.refs && typeof values.refs === 'object' ? values.refs : {}
  const inputs: GenerationConnectedInput[] = Object.entries(refs).flatMap(([target, value]) => {
    const kind = isFrameTarget(target) ? 'image' : target
    if (kind !== 'image' && kind !== 'video' && kind !== 'audio') return []
    return (Array.isArray(value) ? value : [value])
      .filter(ref => typeof ref === 'string' && ref.trim())
      .map(() => ({ kind, target }))
  })
  const operation = typeof values.operation === 'string' ? values.operation : ''
  const mode = typeof values.mode === 'string' ? values.mode : ''
  const frontierType = generationFrontierType(`generate_${media}`, mode, operation || (media === 'image' ? 'text_to_image' : 'text_to_video'),
    inputs.map(input => ({ type: input.kind, targetInput: input.target })))
  const inputIssue = (action: FamilyPickerAction) => {
    if (operation && action.operation !== operation) return `does not support ${operation.replaceAll('_', ' ')}`
    const modes = action.inputContract?.modes
    if (!modes) return !frontierType || operationFrontierTypes[action.operation] === frontierType
      ? null : `does not support ${frontierType.toUpperCase()}`
    const matching = mode ? modes.filter(candidate => candidate.id === mode) : modes
    if (!matching.length) return 'unsupported generation type'
    return generationInputMismatch(matching, inputs, 'exact')
  }
  return { frontierType, inputIssue }
}

function pickerActions(choices: readonly ActionChoice[]): FamilyPickerAction[] {
  return choices.flatMap((choice) => {
    const provider = choice.provider
    const family = choice.family
    const operations = choice.operations ?? []
    if (!provider || !family || operations.length === 0) return []
    return operations.map((operation) => ({
      id: choice.value,
      provider,
      providerLabel: choice.providerLabel || provider,
      operation,
      family,
      ...(choice.variant ? { variant: choice.variant } : {}),
      ...(choice.available !== undefined ? { available: choice.available } : {}),
      ...(choice.frontier ? { frontier: choice.frontier } : {}),
      ...(choice.modes && choice.modes.length > 0 ? { inputContract: { modes: choice.modes } } : {}),
    }))
  })
}

function rankedModelChoices(choices: readonly ActionChoice[], type: FrontierType | null): ActionChoice[] {
  return frontierPickerGroups(choices, type).flatMap(group => group.rows.map(({ action, ranking }) => ({
    ...action,
    group: group.label,
    label: `${ranking ? `#${ranking.rank} · ` : ''}${action.label}`,
    detail: [action.detail, ranking ? `Elo ${ranking.elo} · ${ranking.priceLabel}` : '', action.available === false ? 'provider not configured' : ''].filter(Boolean).join(' · '),
  })))
}

export function generationModelsSplit(choices: readonly ActionChoice[]): boolean {
  return pickerActions(choices).length > 0
}

function currentModelId(values: Record<string, unknown>): string {
  return typeof values.model === 'string' ? values.model : ''
}

export function generationModelChoices(
  choices: readonly ActionChoice[],
  media: string,
  values: Record<string, unknown>,
  provider?: string,
): ActionChoice[] {
  const options = pickerOptions(media, values)
  const actions = pickerActions(choices)
  if (actions.length === 0) return rankedModelChoices(choices, options.frontierType)
  const currentId = currentModelId(values)
  const active = provider ?? choices.find(choice => choice.value === currentId)?.provider ?? ''
  if (!active) return []
  const currentFits = actions.some(action => action.id === currentId && !options.inputIssue(action))
  return generationModelOptions(actions, active, { ...options, ...(currentFits ? { selectedId: currentId } : {}) })
}

export function generationProviderChoices(
  choices: readonly ActionChoice[],
  media: string,
  values: Record<string, unknown>,
): ActionChoice[] {
  return generationProviderFilterOptions(pickerActions(choices), pickerOptions(media, values))
}

export function generationModelIdForChange(
  choices: readonly ActionChoice[],
  media: string,
  values: Record<string, unknown>,
  change: { provider?: string; modelId?: string },
): string | undefined {
  if ('modelId' in change) return change.modelId || undefined
  const provider = change.provider ?? ''
  if (!provider) return undefined
  const options = pickerOptions(media, values)
  const actions = pickerActions(choices)
  const current = actions.find(action => action.id === currentModelId(values))
  return actionForProvider(actions, provider, {
    ...options,
    ...(current ? { currentFamilyId: current.family.id } : {}),
    ...(current?.variant ? { currentVariant: current.variant } : {}),
  })?.id ?? undefined
}
