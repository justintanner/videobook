import type { ModelFrontierRanking } from '../../server/src/media/frontier'
import { frontierPickerGroups, type FrontierType } from './generation-frontier'
import type { GenerationFamily } from './notebook-generation-actions'

export type FamilyPickerAction = {
  id: string
  provider: string
  providerLabel: string
  operation: string
  family: GenerationFamily
  variant?: string
  available?: boolean
  frontier?: readonly ModelFrontierRanking[]
  inputContract?: { modes: readonly { id: string }[] }
}

export type GenerationProviderFilterOption = {
  provider: string
  label: string
  available: boolean
  compatible: boolean
}

export type GenerationModelRow<T extends FamilyPickerAction> = {
  key: string
  family: GenerationFamily
  variant?: string
  label: string
  action: T
  actions: T[]
  ranking?: ModelFrontierRanking
  available: boolean
  compatible: boolean
}

export type GenerationTypeOption<T extends FamilyPickerAction> = {
  value: string
  action: T
  modeId: string
}

type Compatibility<T extends FamilyPickerAction> = {
  compatible?: (action: T) => boolean
}

type ProviderPickerOptions<T extends FamilyPickerAction> = Compatibility<T> & {
  frontierType: FrontierType | null
  selectedId?: string
}

type ProviderSwitchOptions<T extends FamilyPickerAction> = ProviderPickerOptions<T> & {
  currentFamilyId?: string
  currentVariant?: string
}

const typeOrder: readonly string[] = ['t2i', 'i2i', 't2v', 'i2v', 'r2v', 'v2v']

const operationFrontierTypes: Readonly<Record<string, FrontierType>> = {
  text_to_image: 't2i',
  edit_image: 'i2i',
  image_to_image: 'i2i',
  text_to_video: 't2v',
  image_to_video: 'i2v',
  reference_to_video: 'r2v',
  edit_video: 'v2v',
}

function frontierRanking(action: FamilyPickerAction, type: FrontierType | null): ModelFrontierRanking | undefined {
  return type ? action.frontier?.find(ranking => ranking.type === type) : undefined
}

function bestRanking(actions: readonly FamilyPickerAction[], type: FrontierType | null): ModelFrontierRanking | undefined {
  return actions.flatMap(action => frontierRanking(action, type) ?? [])
    .sort((left, right) => left.rank - right.rank)[0]
}

function isCompatible<T extends FamilyPickerAction>(action: T, options: Compatibility<T>): boolean {
  return options.compatible?.(action) ?? true
}

function servesType(action: FamilyPickerAction, type: FrontierType | null): boolean {
  return type !== null && (operationFrontierTypes[action.operation] === type
    || Boolean(action.inputContract?.modes.some(mode => mode.id === type)))
}

function endpointScore<T extends FamilyPickerAction>(action: T, options: ProviderPickerOptions<T>): number {
  return (frontierRanking(action, options.frontierType) ? 4 : 0)
    + (isCompatible(action, options) ? 2 : 0)
    + (servesType(action, options.frontierType) ? 1 : 0)
}

function requestEndpoint<T extends FamilyPickerAction>(endpoints: readonly T[], options: ProviderPickerOptions<T>): T {
  return endpoints.reduce((best, action) =>
    endpointScore(action, options) > endpointScore(best, options) ? action : best)
}

function rowEndpoint<T extends FamilyPickerAction>(candidates: readonly T[], options: ProviderPickerOptions<T>): T {
  const selected = candidates.filter(action => action.id === options.selectedId)
  return selected.find(action => isCompatible(action, options)) ?? selected[0] ?? requestEndpoint(candidates, options)
}

export function generationProviderFilterOptions<T extends FamilyPickerAction>(
  actions: readonly T[],
  options: Compatibility<T> = {},
): GenerationProviderFilterOption[] {
  const providers = new Map<string, GenerationProviderFilterOption>()
  for (const action of actions) {
    const known = providers.get(action.provider)
    providers.set(action.provider, {
      provider: action.provider,
      label: known?.label ?? action.providerLabel,
      available: Boolean(known?.available) || action.available !== false,
      compatible: Boolean(known?.compatible) || isCompatible(action, options),
    })
  }
  return [...providers.values()].sort((left, right) => left.label.localeCompare(right.label))
}

function modelRowKey(action: FamilyPickerAction): string {
  return `${action.family.id}\u0000${action.variant ?? ''}`
}

function modelRow<T extends FamilyPickerAction>(key: string, candidates: T[], options: ProviderPickerOptions<T>): GenerationModelRow<T> {
  const action = rowEndpoint(candidates, options)
  const available = candidates.filter(candidate => candidate.available !== false)
  const ranking = bestRanking(available.length > 0 ? available : candidates, options.frontierType)
  return {
    key,
    family: action.family,
    ...(action.variant ? { variant: action.variant } : {}),
    label: [action.family.title, action.variant].filter(Boolean).join(' · '),
    action,
    actions: candidates,
    ...(ranking ? { ranking } : {}),
    available: available.length > 0,
    compatible: isCompatible(action, options),
  }
}

function providerModelRows<T extends FamilyPickerAction>(
  actions: readonly T[],
  provider: string,
  options: ProviderPickerOptions<T>,
): GenerationModelRow<T>[] {
  const rows = new Map<string, T[]>()
  for (const action of actions) {
    if (action.provider !== provider) continue
    rows.set(modelRowKey(action), [...rows.get(modelRowKey(action)) ?? [], action])
  }
  return [...rows.entries()].map(([key, candidates]) => modelRow(key, candidates, options))
}

export function generationModelGroupsForProvider<T extends FamilyPickerAction>(
  actions: readonly T[],
  provider: string,
  options: ProviderPickerOptions<T>,
) {
  const rows = providerModelRows(actions, provider, options).map(row => ({
    row,
    available: row.available,
    frontier: row.ranking ? [row.ranking] : [],
  }))
  return frontierPickerGroups(rows, options.frontierType)
    .map(group => ({ label: group.label, rows: group.rows.map(({ action }) => action.row) }))
}

function byRank<T extends FamilyPickerAction>(rows: readonly GenerationModelRow<T>[]): GenerationModelRow<T>[] {
  return rows.filter(row => row.ranking).sort((left, right) => left.ranking!.rank - right.ranking!.rank)
}

function familyMatch<T extends FamilyPickerAction>(
  rows: readonly GenerationModelRow<T>[],
  options: ProviderSwitchOptions<T>,
): GenerationModelRow<T> | undefined {
  const family = rows.filter(row => row.family.id === options.currentFamilyId)
  return family.find(row => row.variant === options.currentVariant)
    ?? family.find(row => !row.variant)
    ?? byRank(family)[0]
    ?? family[0]
}

export function actionForProvider<T extends FamilyPickerAction>(
  actions: readonly T[],
  provider: string,
  options: ProviderSwitchOptions<T>,
): T | null {
  const rows = providerModelRows(actions, provider, options)
  const available = rows.filter(row => row.available)
  const usable = available.filter(row => row.compatible)
  return (familyMatch(usable, options)
    ?? familyMatch(available, options)
    ?? byRank(usable)[0]
    ?? usable[0]
    ?? byRank(available)[0]
    ?? available[0]
    ?? familyMatch(rows, options)
    ?? rows[0])?.action ?? null
}

function endpointRow(action: FamilyPickerAction): string {
  return `${action.family.id}\u0000${action.provider}\u0000${action.variant ?? ''}`
}

function generationTypeValue(action: FamilyPickerAction, modeId: string): string {
  if (modeId !== 'default') return modeId
  return operationFrontierTypes[action.operation] ?? action.operation.replaceAll('_', '-')
}

function typeRank(value: string): number {
  const rank = typeOrder.indexOf(value)
  return rank === -1 ? typeOrder.length : rank
}

export function generationTypeOptions<T extends FamilyPickerAction>(
  actions: readonly T[],
  current: T,
  modesOf: (action: T) => readonly { id: string }[],
): GenerationTypeOption<T>[] {
  const siblings = actions.filter(action => action.id !== current.id && endpointRow(action) === endpointRow(current))
  const options = [current, ...siblings].flatMap(action => modesOf(action)
    .map(mode => ({ value: generationTypeValue(action, mode.id), action, modeId: mode.id })))
  return options.filter((option, index) => options.findIndex(other => other.value === option.value) === index)
    .sort((left, right) => typeRank(left.value) - typeRank(right.value))
}
