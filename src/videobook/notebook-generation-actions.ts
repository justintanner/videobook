import type { ModelFrontierRanking } from '../../server/src/media/frontier'
import { parseFrontierRankings } from './generation-frontier'
import type {
  NotebookCell,
  NotebookEdge,
} from 'videobook-engine'
import {
  isNotebookGenerationCellType,
  type NotebookGenerationCellType,
} from './notebook-cell-types'
import { generationModeInputError } from '../../server/src/generation-input-policy'
import { generationInputTarget, generationModeInputTarget, nextGenerationInputPort } from '../../server/src/generation-input-targets'
import { notebookConnectionEdges } from './notebook-graph'
import { nonBlankStringValue, recordValue } from './value-decoders'
import { generationInputLimits, generationInputSpecs } from './generation-input-contract'
import { controlsForMode, fixedModeOptions, omittedModeOptions } from '../../server/src/media/mode-options'
import type { InputLimit } from '../../server/src/media/types'
import type { NotebookGenerationInputSpec } from '../../server/src/notebook-generation-contract'

export type GenerationSelection = {
  provider: string
  model: string
  operation: string
  tool: string
}

export type GenerationPreviewDraft = GenerationSelection & {
  prompt: string
  inputs: Record<string, unknown>
}

type GenerationInputKind = 'image' | 'video' | 'audio'

type GenerationInputSlot = {
  field: string
  kind: GenerationInputKind
  targets: string[]
  min: number
  max: number | null
}

export type GenerationInputMode = {
  id: string
  slots: GenerationInputSlot[]
  requiredGroups: string[][]
  label?: string
  inputs?: NotebookGenerationInputSpec[]
  limits?: InputLimit[]
}

export type GenerationInputContract = {
  modes: GenerationInputMode[]
}

export type GenerationConnectedInput = {
  kind: GenerationInputKind
  target: string
}

export type GenerationInputAttachment = {
  sourceCellId: string
  targetInput: string
  target: string
  kind: GenerationInputKind
}

export type GenerationControlValue = string | number | boolean

export type GenerationControl = {
  name: string
  label: string
  kind: 'select' | 'boolean' | 'number' | 'text'
  valueType: 'string' | 'number' | 'boolean'
  required: boolean
  defaultValue?: GenerationControlValue
  options: GenerationControlValue[]
  minimum?: number
  maximum?: number
  exclusiveMinimum?: boolean
  exclusiveMaximum?: boolean
  description: string
  hidden?: boolean
}

export type GenerationFamily = {
  id: string
  title: string
}

export type NotebookGenerationAction = {
  id: string
  cellTypes: NotebookGenerationCellType[]
  provider: string
  providerLabel: string
  family: GenerationFamily
  variant?: string
  model: string
  operation: string
  tool: string
  title: string
  isDefault: boolean
  defaultPriority: number | null
  inputContract: GenerationInputContract
  controls: GenerationControl[]
  prompt?: { field: string; required: boolean } | null
  available?: boolean
  frontier?: readonly ModelFrontierRanking[]
  existingCellOnly?: boolean
  retired?: boolean
}

export function generationRequiresPrompt(action: NotebookGenerationAction): boolean {
  return action.prompt === null ? false : action.prompt?.required ?? true
}

export function effectiveGenerationControlValue(
  control: GenerationControl,
  settings: Record<string, GenerationControlValue>,
): GenerationControlValue | undefined {
  return settings[control.name] ?? control.defaultValue
}

export function generationSettingsWithDefaults(
  controls: readonly GenerationControl[],
  settings: Record<string, GenerationControlValue>,
): Record<string, GenerationControlValue> {
  return {
    ...Object.fromEntries(controls.flatMap((control) =>
      control.defaultValue === undefined ? [] : [[control.name, control.defaultValue] as const])),
    ...settings,
  }
}

export function effectiveGenerationSettings(
  controls: readonly GenerationControl[],
  settings: Record<string, GenerationControlValue>,
  model?: string,
  mode?: unknown,
): Record<string, GenerationControlValue> {
  const adjusted = model ? controlsForMode(model, mode, controls) : controls
  const fixed = model ? fixedModeOptions(model, mode) : undefined
  const omitted = new Set(model ? omittedModeOptions(model, mode) ?? [] : [])
  const resolved = Object.fromEntries(adjusted.flatMap((control) => {
    if (omitted.has(control.name)) return []
    if (fixed && Object.hasOwn(fixed, control.name)) return [[control.name, fixed[control.name]!]]
    const value = effectiveGenerationControlValue(control, settings)
    return value === undefined ? [] : [[control.name, value]]
  }))
  return fixed ? { ...resolved, ...fixed } : resolved
}

function numberBelowMinimum(control: GenerationControl, value: number): boolean {
  if (control.minimum === undefined) return false
  return control.exclusiveMinimum
    ? value <= control.minimum
    : value < control.minimum
}

function numberAboveMaximum(control: GenerationControl, value: number): boolean {
  if (control.maximum === undefined) return false
  return control.exclusiveMaximum
    ? value >= control.maximum
    : value > control.maximum
}

function generationControlError(
  control: GenerationControl,
  settings: Record<string, GenerationControlValue>,
): string | null {
  const value = effectiveGenerationControlValue(control, settings)
  if (value === undefined || value === '') {
    return control.required ? `${control.label}: Required` : null
  }
  if (
    control.options.length > 0
    && !control.options.some((option) => option === value)
  ) {
    return `${control.label}: Choose one of the listed values`
  }
  if (control.valueType === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return `${control.label}: Enter a number`
    }
    if (numberBelowMinimum(control, value)) {
      return control.exclusiveMinimum
        ? `${control.label}: Must be greater than ${control.minimum}`
        : `${control.label}: Must be at least ${control.minimum}`
    }
    if (numberAboveMaximum(control, value)) {
      return control.exclusiveMaximum
        ? `${control.label}: Must be less than ${control.maximum}`
        : `${control.label}: Must be at most ${control.maximum}`
    }
    return null
  }
  return typeof value === control.valueType
    ? null
    : `${control.label}: Required`
}

export function generationSettingsError(
  controls: readonly GenerationControl[],
  settings: Record<string, GenerationControlValue>,
  model?: string,
  mode?: unknown,
): string | null {
  const adjusted = model ? controlsForMode(model, mode, controls) : controls
  const fixed = model ? fixedModeOptions(model, mode) : undefined
  const omitted = new Set(model ? omittedModeOptions(model, mode) ?? [] : [])
  const problems = adjusted.flatMap((control) => {
    if (omitted.has(control.name) || (fixed && Object.hasOwn(fixed, control.name))) return []
    const message = generationControlError(control, settings)
    return message ? [message] : []
  })
  return problems.length > 0 ? problems.join('; ') : null
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function inputKind(value: unknown): GenerationInputKind | null {
  return value === 'image' || value === 'video' || value === 'audio'
    ? value
    : null
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

function controlValue(value: unknown): GenerationControlValue | undefined {
  return typeof value === 'string'
    || typeof value === 'number'
    || typeof value === 'boolean'
    ? value
    : undefined
}

function generationControl(value: unknown): GenerationControl | null {
  const control = recordValue(value)
  const name = nonBlankStringValue(control?.name)
  const label = nonBlankStringValue(control?.label)
  const description = nonBlankStringValue(control?.description)
  const kind = control?.kind
  const valueType = control?.valueType
  if (
    !name
    || !label
    || !description
    || (kind !== 'select'
      && kind !== 'boolean'
      && kind !== 'number'
      && kind !== 'text')
    || (valueType !== 'string'
      && valueType !== 'number'
      && valueType !== 'boolean')
  ) return null
  const defaultValue = controlValue(control?.defaultValue)
  const options = Array.isArray(control?.options)
    ? control.options.flatMap((entry) => {
        const parsed = controlValue(entry)
        return parsed === undefined ? [] : [parsed]
      })
    : []
  const minimum = finiteNumber(control?.minimum)
  const maximum = finiteNumber(control?.maximum)
  return {
    name,
    label,
    kind,
    valueType,
    required: control?.required === true,
    ...(defaultValue === undefined ? {} : { defaultValue }),
    options,
    ...(minimum === null ? {} : { minimum }),
    ...(maximum === null ? {} : { maximum }),
    ...(control?.exclusiveMinimum === true ? { exclusiveMinimum: true } : {}),
    ...(control?.exclusiveMaximum === true ? { exclusiveMaximum: true } : {}),
    description,
    ...(control?.hidden === true ? { hidden: true } : {}),
  }
}

function inputSlot(value: unknown): GenerationInputSlot | null {
  const slot = recordValue(value)
  const field = nonBlankStringValue(slot?.field)
  const kind = inputKind(slot?.kind)
  const targets = stringList(slot?.targets)
  const min = finiteNumber(slot?.min)
  const rawMax = slot?.max
  const max = rawMax === null ? null : finiteNumber(rawMax)
  if (!field || !kind || targets.length === 0 || min === null) return null
  if (rawMax !== null && max === null) return null
  return { field, kind, targets, min, max }
}

function inputMode(value: unknown): GenerationInputMode | null {
  const candidate = recordValue(value)
  const id = nonBlankStringValue(candidate?.id)
  if (!id || !Array.isArray(candidate?.slots)) return null
  const slots = candidate.slots
    .map(inputSlot)
    .filter((slot): slot is GenerationInputSlot => slot !== null)
  const requiredGroups = Array.isArray(candidate.requiredGroups)
    ? candidate.requiredGroups.map(stringList).filter((group) => group.length > 0)
    : []
  const label = nonBlankStringValue(candidate.label)
  const inputs = generationInputSpecs(candidate.inputs)
  const limits = generationInputLimits(candidate.limits)
  return {
    id,
    slots,
    requiredGroups,
    ...(label ? { label } : {}),
    ...(inputs ? { inputs } : {}),
    ...(limits ? { limits } : {}),
  }
}

function inputContract(value: unknown): GenerationInputContract | null {
  const contract = recordValue(value)
  if (!Array.isArray(contract?.modes)) return null
  const modes = contract.modes
    .map(inputMode)
    .filter((mode): mode is GenerationInputMode => mode !== null)
  return modes.length > 0 ? { modes } : null
}

function generationFamily(value: unknown): GenerationFamily | null {
  const family = recordValue(value)
  const id = nonBlankStringValue(family?.id)
  const title = nonBlankStringValue(family?.title)
  return id && title ? { id, title } : null
}

export function asNotebookGenerationActions(
  value: unknown,
): NotebookGenerationAction[] {
  const catalog = recordValue(value)
  const actions = catalog?.actions
  if (!Array.isArray(actions)) return []
  return actions.flatMap((value) => {
    const action = recordValue(value)
    if (!action || action.kind !== 'generation') return []
    const provider = nonBlankStringValue(action.provider)
    const model = nonBlankStringValue(action.model)
    const operation = nonBlankStringValue(action.operation)
    const tool = nonBlankStringValue(action.tool)
    const title = nonBlankStringValue(action.title)
    const contract = inputContract(action.inputContract)
    const controls = Array.isArray(action.controls)
      ? action.controls
          .map(generationControl)
          .filter((control): control is GenerationControl => control !== null)
      : []
    const cellTypes = Array.isArray(action.cellTypes)
      ? action.cellTypes.filter((type): type is NotebookGenerationCellType =>
          typeof type === 'string' && isNotebookGenerationCellType(type))
      : []
    if (
      !provider
      || !model
      || !operation
      || !tool
      || !contract
      || cellTypes.length === 0
    ) {
      return []
    }
    const priority = finiteNumber(action.defaultPriority)
    const prompt = recordValue(action.prompt)
    const promptField = nonBlankStringValue(prompt?.field)
    const id = nonBlankStringValue(action.id) ?? `generation.${tool}`
    const variant = nonBlankStringValue(action.variant)
    return [{
      id,
      cellTypes,
      provider,
      providerLabel: nonBlankStringValue(action.providerLabel) ?? provider,
      family: generationFamily(action.family) ?? { id, title: title ?? tool },
      ...(variant ? { variant } : {}),
      model,
      operation,
      tool,
      title: title ?? tool,
      isDefault: action.isDefault === true,
      defaultPriority: priority,
      inputContract: contract,
      controls,
      ...(action.prompt === null ? { prompt: null }
        : promptField ? { prompt: { field: promptField, required: prompt?.required === true } } : {}),
      ...(typeof action.available === 'boolean' ? { available: action.available } : {}),
      ...(Array.isArray(action.frontier) ? { frontier: parseFrontierRankings(action.frontier) } : {}),
      ...(action.existingCellOnly === true ? { existingCellOnly: true } : {}),
    }]
  })
}

export function generationActionsForCell(
  actions: readonly NotebookGenerationAction[],
  type: NotebookGenerationCellType,
  includeExisting = false,
): NotebookGenerationAction[] {
  return actions.filter((action) => action.cellTypes.includes(type)
    && (includeExisting || !action.existingCellOnly))
}

function actionSelection(
  action: NotebookGenerationAction,
): GenerationSelection {
  return {
    provider: action.provider,
    model: action.model,
    operation: action.operation,
    tool: action.tool,
  }
}

function currentSelection(
  cell: Pick<NotebookCell, 'provider' | 'model' | 'operation' | 'tool'>,
): GenerationSelection {
  return {
    provider: cell.provider?.trim() ?? '',
    model: cell.model?.trim() ?? '',
    operation: cell.operation?.trim() ?? '',
    tool: cell.tool?.trim() ?? '',
  }
}

function selectionScore(
  action: NotebookGenerationAction,
  selection: GenerationSelection,
): number {
  return (['provider', 'model', 'operation', 'tool'] as const).reduce(
    (score, field) =>
      selection[field] && action[field] === selection[field]
        ? score + 1
        : score,
    0,
  )
}

export function generationActionForSelection(
  actions: readonly NotebookGenerationAction[],
  type: NotebookGenerationCellType,
  selection: GenerationSelection,
): NotebookGenerationAction | null {
  const available = generationActionsForCell(actions, type, true)
    .filter((action) => !action.existingCellOnly
      || (action.model === selection.model
        && (action.tool === selection.tool || (!selection.tool && action.tool === type))))
  const modelMatch = selection.model
    ? available.find((action) => action.model === selection.model
      && (!selection.tool || action.tool === selection.tool))
    : undefined
  if (modelMatch) return modelMatch
  const toolMatch = selection.tool && !selection.model
    ? available.filter((action) => action.tool === selection.tool)
        .sort((left, right) => selectionScore(right, selection) - selectionScore(left, selection))[0]
    : undefined
  if (toolMatch) return toolMatch
  const legacyToolMatch = selection.model
    ? available.find((action) => action.tool === selection.model)
    : undefined
  if (legacyToolMatch) return legacyToolMatch
  const candidates = selection.model
    ? available.filter((action) => action.model === selection.model)
    : selection.operation
      ? available.filter((action) => action.operation === selection.operation)
      : selection.provider
        ? available.filter((action) => action.provider === selection.provider)
        : []
  return candidates.reduce<NotebookGenerationAction | null>(
    (best, action) =>
      !best || selectionScore(action, selection) > selectionScore(best, selection)
        ? action
        : best,
    null,
  )
}

export function generationInputKind(
  cell: NotebookCell,
): GenerationInputKind | null {
  if (
    cell.type === 'image'
    || cell.type === 'generate_image'
  ) return 'image'
  if (
    cell.type === 'video'
    || cell.type === 'split_video'
    || cell.type === 'generate_video'
    || cell.type === 'concat'
    || cell.type === 'splice'
  ) return 'video'
  if (
    cell.type === 'audio'
    || cell.type === 'extract_audio'
    || cell.type === 'generate_audio'
  ) return 'audio'
  return null
}

export function generationConnectedInputs(
  cellId: string,
  cells: readonly NotebookCell[],
  edges: readonly NotebookEdge[],
): GenerationConnectedInput[] {
  const cellsById = new Map(cells.map((cell) => [cell.id, cell]))
  return edges.flatMap((edge) => {
    if (edge.target !== cellId) return []
    const source = cellsById.get(edge.source)
    const kind = source ? generationInputKind(source) : null
    return kind
      ? [{ kind, target: generationInputTarget(kind, edge.targetInput) }]
      : []
  })
}

export function generationInputAttachments(
  action: NotebookGenerationAction,
  modeId: string,
  cellId: string,
  cells: readonly NotebookCell[],
  edges: readonly NotebookEdge[],
): GenerationInputAttachment[] {
  const mode = action.inputContract.modes.find((candidate) =>
    candidate.id === modeId)
  if (!mode) return []

  const cellsById = new Map(cells.map((cell) => [cell.id, cell]))
  const targetEdges = edges.filter((edge) => edge.target === cellId)
  const connected = targetEdges.flatMap((edge) => {
    const source = cellsById.get(edge.source)
    const kind = source ? generationInputKind(source) : null
    return kind
      ? [{
          sourceCellId: edge.source,
          targetInput: edge.targetInput,
          target: generationModeInputTarget(modeId, kind, generationInputTarget(kind, edge.targetInput)),
          kind,
        }]
      : []
  })
  const connectedSources = new Set(targetEdges.map((edge) => edge.source))
  const usedTargetInputs = new Set(targetEdges.map((edge) => edge.targetInput))
  const options: GenerationInputAttachment[] = []
  const seen = new Set<string>()

  for (const source of cells
    .filter((candidate) => candidate.id !== cellId)
    .sort((left, right) =>
      left.slot.row - right.slot.row
      || left.slot.column - right.slot.column)) {
    if (connectedSources.has(source.id)) continue
    if (notebookConnectionEdges(cells, edges, source.id, cellId) === null) continue
    const kind = generationInputKind(source)
    if (!kind) continue
    for (const slot of mode.slots) {
      if (slot.kind !== kind) continue
      const count = connected.filter((input) =>
        input.kind === slot.kind && slot.targets.includes(input.target)).length
      if (slot.max !== null && count >= slot.max) continue
      for (const target of slot.targets) {
        const key = `${source.id}:${target}`
        if (seen.has(key)) continue
        seen.add(key)
        options.push({
          sourceCellId: source.id,
          targetInput: nextGenerationInputPort(target, usedTargetInputs),
          target,
          kind,
        })
      }
    }
  }
  return options
}

export function compatibleGenerationModes(
  action: NotebookGenerationAction,
  inputs: readonly GenerationConnectedInput[],
): GenerationInputMode[] {
  return action.inputContract.modes.filter((mode) =>
    generationModeInputError(mode, inputs) === null)
}

export function generationModeIsCompatible(
  action: NotebookGenerationAction,
  modeId: string,
  inputs: readonly GenerationConnectedInput[],
): boolean {
  const mode = action.inputContract.modes.find((candidate) =>
    candidate.id === modeId)
  return Boolean(mode && generationModeInputError(mode, inputs) === null)
}

export function initialGenerationMode(
  action: NotebookGenerationAction,
  inputs: readonly GenerationConnectedInput[],
  configured = '',
): string {
  if (
    configured
    && action.inputContract.modes.some((mode) => mode.id === configured)
  ) return configured
  return compatibleGenerationModes(action, inputs)[0]?.id
    ?? action.inputContract.modes[0]?.id
    ?? ''
}

export function generationModeLabel(modeId: string): string {
  const labels: Record<string, string> = {
    t2v: 'T2V · Text to video',
    i2v: 'I2V · Image to video',
    r2v: 'R2V · Reference to video',
    v2v: 'V2V · Video to video',
    t2i: 'T2I · Text to image',
    i2i: 'I2I · Image to image',
    t2a: 'T2A · Text to audio',
  }
  return labels[modeId]
    ?? modeId.replaceAll('-', ' ').replace(/^./, (character) =>
      character.toUpperCase())
}

export function generationActionIsCompatible(
  action: NotebookGenerationAction,
  inputs: readonly GenerationConnectedInput[],
): boolean {
  return action.inputContract.modes.some((mode) =>
    generationModeInputError(mode, inputs) === null)
}

function compareGenerationActions(
  left: NotebookGenerationAction,
  right: NotebookGenerationAction,
): number {
  const leftPriority = left.defaultPriority ?? Number.POSITIVE_INFINITY
  const rightPriority = right.defaultPriority ?? Number.POSITIVE_INFINITY
  if (leftPriority !== rightPriority) return leftPriority - rightPriority
  const title = left.title.localeCompare(right.title)
  if (title !== 0) return title
  const provider = left.providerLabel.localeCompare(right.providerLabel)
  return provider !== 0 ? provider : left.model.localeCompare(right.model)
}

export function compatibleGenerationActions(
  actions: readonly NotebookGenerationAction[],
  type: NotebookGenerationCellType,
  inputs: readonly GenerationConnectedInput[],
  includeExisting = false,
): NotebookGenerationAction[] {
  return generationActionsForCell(actions, type, includeExisting)
    .filter((action) => generationActionIsCompatible(action, inputs))
    .sort(compareGenerationActions)
}

export type GenerationModelMemory = { image?: string; video?: string }

export function rememberedGenerationModel(
  memory: GenerationModelMemory | undefined,
  type: string,
): string | undefined {
  if (type === 'generate_image') return memory?.image
  if (type === 'generate_video') return memory?.video
  return undefined
}

const siblingOperationOrder = [
  'text_to_image', 'edit_image', 'text_to_video', 'image_to_video', 'reference_to_video', 'edit_video',
]

function rememberedGenerationAction(
  actions: readonly NotebookGenerationAction[],
  type: NotebookGenerationCellType,
  inputs: readonly GenerationConnectedInput[],
  remembered: string | undefined,
): NotebookGenerationAction | null {
  if (!remembered) return null
  const usable = compatibleGenerationActions(actions, type, inputs)
    .filter((action) => action.available !== false)
  const exact = usable.find((action) => action.model === remembered)
  if (exact) return exact
  const source = generationActionsForCell(actions, type).find((action) => action.model === remembered)
  if (!source) return null
  const operationRank = (action: NotebookGenerationAction) => {
    const rank = siblingOperationOrder.indexOf(action.operation)
    return rank === -1 ? siblingOperationOrder.length : rank
  }
  return usable
    .filter((action) => action.provider === source.provider && action.family.id === source.family.id)
    .sort((left, right) => Number(left.variant !== source.variant) - Number(right.variant !== source.variant)
      || operationRank(left) - operationRank(right))[0] ?? null
}

export function initialGenerationSelection(
  cell: Pick<
    NotebookCell,
    'type' | 'provider' | 'model' | 'operation' | 'tool'
  >,
  actions: readonly NotebookGenerationAction[],
  inputs: readonly GenerationConnectedInput[] = [],
  rememberedModel?: string,
): GenerationSelection | null {
  if (!isNotebookGenerationCellType(cell.type)) return null
  const current = currentSelection(cell)
  const configured = generationActionForSelection(actions, cell.type, current)
  if (configured) return actionSelection(configured)
  if (current.model || Object.values(current).every(Boolean)) return current
  const fallback = rememberedGenerationAction(actions, cell.type, inputs, rememberedModel)
    ?? compatibleGenerationActions(actions, cell.type, inputs)[0]
  return fallback ? actionSelection(fallback) : null
}

export function generationSelectionForAction(
  action: NotebookGenerationAction,
): GenerationSelection {
  return actionSelection(action)
}

export function generationActionLabel(
  action: NotebookGenerationAction,
): string {
  return `${action.title} · ${action.providerLabel}`
}

/** "Reference to Video" -> "R2V", "Text to Image" -> "T2I", etc. */
export function abbreviateGenerationPhrases(title: string): string {
  return title.replace(
    /\b(image|text|reference|video|audio|frame)[\s-]+to[\s-]+(video|image|audio|text)\b/gi,
    (_match, from: string, to: string) =>
      `${from[0]}2${to[0]}`.toUpperCase(),
  )
}
