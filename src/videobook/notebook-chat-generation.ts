import { controlsForMode, fixedModeOptions } from '../../server/src/media/mode-options'
import type {
  NotebookCell,
  NotebookDocument,
} from 'videobook-engine'
import { resolveNotebookCellArtifactId } from 'videobook-engine/notebook-media-artifact'
import { notebookGridAddress } from 'videobook-engine/notebook-grid'
import { replaceNotebookMentions } from 'videobook-engine/notebook-mentions'
import { generationInputMentions } from '../../server/src/generation-input-mentions'
import { generationInputTarget, sequentialGenerationInputPorts } from '../../server/src/generation-input-targets'
import { frameAspectRatio } from '../../server/src/media/frame-options'
import { notebookNewGeneratorPlacement } from '../../server/src/notebook-rounds-placement'
import {
  compatibleGenerationModes,
  generationActionForSelection,
  generationActionIsCompatible,
  generationActionsForCell,
  generationSelectionForAction,
  generationSettingsWithDefaults,
  initialGenerationSelection,
  type GenerationConnectedInput,
  type GenerationControlValue,
  type NotebookGenerationAction,
} from './notebook-generation-actions'
import {
  applySlotEdit,
  remapSlotPrompt,
  slotEffectiveConnections,
  slotInputParams,
  slotInputsArgument,
  slotLayout,
  slotLayoutConnections,
  slotLegacySettingNames,
  slotSourceKinds,
  type SlotConnection,
  type SlotEdit,
  type SlotLayoutContext,
} from './generation-slot-layout'
import { withInputParams } from '../../server/src/generation-input-params'
import { isNotebookGenerationCellType, type NotebookGenerationCellType } from './notebook-cell-types'
import {
  notebookCellTag,
  notebookReferences,
  resolveNotebookCellReference,
} from './notebook-addressing'
import { nonBlankStringValue, recordValue } from './value-decoders'
import { notebookConnectionEdges } from './notebook-graph'

export type NotebookChatGenerationCommand = {
  cellType: NotebookGenerationCellType
  mediaKind: 'audio' | 'image' | 'video'
  prompt: string
  sourceReferences: string[]
}

export type NotebookChatGenerationDraft = {
  action: NotebookGenerationAction
  cell: NotebookCell
  connections: SlotConnection[]
  makeRoom?: boolean
  sourceCellIds: string[]
  sourceAddresses: string[]
}

type NotebookChatGenerationRun = {
  cellId: string
  cellAddress: string
  sourceCellIds: string[]
  sourceAddresses: string[]
}

type NotebookToolCall = (
  tool: string,
  args: Record<string, unknown>,
) => Promise<unknown>

type NotebookChatGenerationSource = {
  cell: NotebookCell
  kind: GenerationConnectedInput['kind']
}

function uniqueReferences(input: string): string[] {
  return notebookReferences(input)
}

function mediaInputKind(cell: NotebookCell): GenerationConnectedInput['kind'] | null {
  if (cell.type === 'image' || cell.type === 'generate_image') return 'image'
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

function connectedInputCandidates(
  sources: readonly NotebookChatGenerationSource[],
): GenerationConnectedInput[][] {
  const generic = sources.map((source) => ({
    kind: source.kind,
    target: source.kind,
  }))
  const frameTargets = ['first_frame', 'last_frame']
  const framed = sources.map((source, index) => ({
    kind: source.kind,
    target: source.kind === 'image'
      ? frameTargets[index] ?? 'image'
      : source.kind,
  }))
  const replacedAudio = sources.map((source) => ({
    kind: source.kind,
    target: source.kind === 'audio' ? 'replace_audio' : source.kind,
  }))
  const candidates = [generic, framed, replacedAudio]
  return candidates.filter((candidate, index) =>
    candidates.findIndex((other) => JSON.stringify(other) === JSON.stringify(candidate))
      === index)
}

type GenerationChoice = {
  action: NotebookGenerationAction
  connectedInputs: GenerationConnectedInput[]
}

function slotDerivedInputs(
  action: NotebookGenerationAction,
  sources: readonly NotebookChatGenerationSource[],
): GenerationConnectedInput[][] {
  return action.inputContract.modes.flatMap((mode) => {
    const counts = new Map<string, number>()
    const layout = sources.map((source) => {
      const spec = mode.inputs?.find((candidate) => candidate.kind === source.kind
        && (candidate.max === null || (counts.get(candidate.target) ?? 0) < candidate.max))
      if (!spec) return null
      counts.set(spec.target, (counts.get(spec.target) ?? 0) + 1)
      return { kind: source.kind, target: spec.target }
    })
    return layout.every((entry) => entry !== null) ? [layout as GenerationConnectedInput[]] : []
  })
}

function uniqueLayouts(layouts: readonly GenerationConnectedInput[][]): GenerationConnectedInput[][] {
  const keys = layouts.map((layout) => JSON.stringify(layout))
  return layouts.filter((_, index) => keys.indexOf(keys[index]!) === index)
}

function generationChoiceForSources(input: {
  action: NotebookGenerationAction | undefined
  actions: readonly NotebookGenerationAction[]
  cellType: NotebookGenerationCellType
  sources: readonly NotebookChatGenerationSource[]
  rememberedModel?: string
}): GenerationChoice | null {
  const candidates = connectedInputCandidates(input.sources)
  const derived = input.action ? slotDerivedInputs(input.action, input.sources) : []
  return generationChoiceFor(input.action, uniqueLayouts([...candidates, ...derived]))
    ?? defaultGenerationChoice(input.actions, input.cellType, candidates, input.rememberedModel)
    ?? defaultGenerationChoice(input.actions, input.cellType, uniqueLayouts(
      generationActionsForCell(input.actions, input.cellType).flatMap((action) => slotDerivedInputs(action, input.sources))),
    input.rememberedModel)
}

function generationChoiceFor(
  action: NotebookGenerationAction | undefined,
  candidates: readonly GenerationConnectedInput[][],
): GenerationChoice | null {
  if (!action) return null
  const connectedInputs = candidates.find((candidate) =>
    generationActionIsCompatible(action, candidate))
  return connectedInputs ? { action, connectedInputs } : null
}

function defaultGenerationChoice(
  actions: readonly NotebookGenerationAction[],
  cellType: NotebookGenerationCellType,
  candidates: readonly GenerationConnectedInput[][],
  rememberedModel?: string,
): GenerationChoice | null {
  for (const connectedInputs of candidates) {
    const action = selectGenerationAction({ actions, cellType, connectedInputs, rememberedModel })
    if (action) return { action, connectedInputs }
  }
  return null
}

function selectGenerationAction(input: {
  actions: readonly NotebookGenerationAction[]
  cellType: NotebookGenerationCellType
  connectedInputs: readonly GenerationConnectedInput[]
  rememberedModel?: string
}): NotebookGenerationAction | null {
  const selection = initialGenerationSelection(
    { type: input.cellType },
    input.actions,
    input.connectedInputs,
    input.rememberedModel,
  )
  return selection
    ? generationActionForSelection(input.actions, input.cellType, selection)
    : null
}

function generationSettings(
  action: NotebookGenerationAction,
  params: Record<string, unknown> | undefined,
): Record<string, GenerationControlValue> {
  if (!params) return {}
  const options = params.options && typeof params.options === 'object' && !Array.isArray(params.options)
    ? params.options as Record<string, unknown>
    : {}
  return Object.fromEntries(action.controls.flatMap((control) => {
    const value = options[control.name] ?? params[control.name]
    return typeof value === 'string'
      || typeof value === 'number'
      || typeof value === 'boolean'
      ? [[control.name, value]]
      : []
  }))
}

export function notebookChatGenerationReferences(input: string): string[] {
  return uniqueReferences(input)
}

function stringValues(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

export function notebookChatGenerationParameterReferences(
  params: Record<string, unknown>,
): string[] {
  const refs = params.refs && typeof params.refs === 'object' && !Array.isArray(params.refs)
    ? Object.values(params.refs as Record<string, unknown>).flatMap(stringValues)
    : []
  const values = [...refs, ...Object.entries(params).flatMap(([name, value]) =>
    /(?:^|_)(?:ref|refs)$/u.test(name) ? stringValues(value) : [])]
  return uniqueReferences(values.map((value) => (
    value.startsWith('@') ? value : `@${value}`
  )).join(' '))
}

export function notebookChatGenerationMedium(
  draft: Pick<NotebookChatGenerationDraft, 'cell'>,
): NotebookChatGenerationCommand['mediaKind'] {
  if (draft.cell.type === 'generate_image') return 'image'
  if (draft.cell.type === 'generate_audio') return 'audio'
  return 'video'
}

export function generationCellTypeForRoutedTool(
  tool: string,
  routedTool: string,
  actions: readonly NotebookGenerationAction[],
): NotebookGenerationCellType {
  const action = actions.find((candidate) => candidate.tool === tool)
  if (action?.cellTypes[0]) return action.cellTypes[0]
  const name = `${routedTool} ${tool}`.toLowerCase()
  if (/audio|music|speech|t2a|voice/iu.test(name)) return 'generate_audio'
  if (/image|photo|picture|qart|qr/iu.test(name)) return 'generate_image'
  return 'generate_video'
}

function notebookChatGenerationSource(
  document: NotebookDocument,
  cell: NotebookCell,
): NotebookChatGenerationSource {
  const kind = mediaInputKind(cell)
  if (!kind) throw new Error(`${notebookCellTag(cell)} is not a media-producing cell`)
  if (!resolveNotebookCellArtifactId(document, cell)) {
    throw new Error(`${notebookCellTag(cell)} does not have media output yet`)
  }
  return { cell, kind }
}

function resolveNotebookChatGenerationSources(
  document: NotebookDocument,
  sourceReferences: readonly string[],
): NotebookChatGenerationSource[] {
  return sourceReferences.map((sourceReference) =>
    notebookChatGenerationSource(
      document,
      resolveNotebookCellReference(document, sourceReference),
    ))
}

export function notebookChatGenerationSourceOptions(
  document: NotebookDocument,
  excludeCellIds: readonly string[] = [],
  targetCellId?: string,
): NotebookChatGenerationSource[] {
  const excluded = new Set(excludeCellIds)
  return document.cells.flatMap((cell) => {
    if (excluded.has(cell.id)) return []
    if (
      targetCellId
      && notebookConnectionEdges(document.cells, document.edges, cell.id, targetCellId) === null
    ) return []
    const kind = mediaInputKind(cell)
    if (!kind || !resolveNotebookCellArtifactId(document, cell)) return []
    return [{ cell, kind }]
  })
}

export function planNotebookChatGeneration(input: {
  actions: readonly NotebookGenerationAction[]
  cellId: string
  command: NotebookChatGenerationCommand
  document: NotebookDocument
  preferredModel?: string
  rememberedModel?: string
  routedParams?: Record<string, unknown>
}): NotebookChatGenerationDraft {
  const sources = resolveNotebookChatGenerationSources(
    input.document,
    input.command.sourceReferences,
  )
  const cyclicSource = sources.find((source) =>
    notebookConnectionEdges(
      input.document.cells,
      input.document.edges,
      source.cell.id,
      input.cellId,
    ) === null)
  if (cyclicSource) {
    throw new Error(
      `Connecting ${notebookCellTag(cyclicSource.cell)} would create a cycle`,
    )
  }
  const preferred = input.preferredModel
    ? generationActionsForCell(input.actions, input.command.cellType).find((action) =>
        action.model === input.preferredModel)
    : undefined
  const choice = generationChoiceForSources({
    action: preferred,
    actions: input.actions,
    cellType: input.command.cellType,
    sources,
    ...(input.rememberedModel ? { rememberedModel: input.rememberedModel } : {}),
  })
  if (!choice) {
    throw new Error(
      `No available ${input.command.mediaKind} generation action accepts these references`,
    )
  }
  const { action, connectedInputs } = choice
  const selection = generationSelectionForAction(action)
  const mode = compatibleGenerationModes(action, connectedInputs)[0]
  const settings = generationSettings(action, input.routedParams)
  const cellInputs = {
    ...(mode ? { generationMode: mode.id } : {}),
    ...(Object.keys(settings).length > 0 ? { generationSettings: settings } : {}),
  }
  const placement = notebookNewGeneratorPlacement(input.document, sources.map((source) => source.cell.id))
  const cell: NotebookCell = {
    id: input.cellId,
    type: input.command.cellType,
    slot: placement.slot,
    prompt: input.command.prompt,
    ...selection,
    ...(Object.keys(cellInputs).length > 0 ? { inputs: cellInputs } : {}),
  }
  const targetInputs = sequentialGenerationInputPorts(connectedInputs.map((input) => input.target))
  return {
    action,
    cell,
    ...(placement.makeRoom ? { makeRoom: true } : {}),
    connections: sources.map((source, index) => ({
      sourceCellId: source.cell.id,
      targetInput: targetInputs[index] ?? source.kind,
    })),
    sourceCellIds: sources.map((source) => source.cell.id),
    sourceAddresses: sources.map((source) => notebookCellTag(source.cell)),
  }
}

export function existingNotebookCellGenerationDraft(input: {
  actions: readonly NotebookGenerationAction[]
  cell: NotebookCell
  document: NotebookDocument
}): NotebookChatGenerationDraft {
  const { cell, document } = input
  if (!isNotebookGenerationCellType(cell.type)) {
    throw new Error(`${notebookCellTag(cell)} is not a generation cell`)
  }
  const action = generationActionForSelection(input.actions, cell.type, {
    provider: cell.provider?.trim() ?? '',
    model: cell.model?.trim() ?? '',
    operation: cell.operation?.trim() ?? '',
    tool: cell.tool?.trim() ?? '',
  })
  if (!action) {
    const model = cell.model?.trim()
    throw new Error(model
      ? `${notebookCellTag(cell)} uses ${model}, which is no longer available. Choose a replacement model.`
      : `No available generation action matches ${notebookCellTag(cell)}`)
  }
  const sources = document.edges.flatMap((edge) => {
    if (edge.target !== cell.id) return []
    const source = document.cells.find((candidate) => candidate.id === edge.source)
    return source ? [{ source, targetInput: edge.targetInput ?? '' }] : []
  })
  return {
    action,
    cell,
    connections: sources.map(({ source, targetInput }) => ({ sourceCellId: source.id, targetInput })),
    sourceCellIds: sources.map(({ source }) => source.id),
    sourceAddresses: sources.map(({ source }) => notebookCellTag(source)),
  }
}

export function validateNotebookChatGenerationPromptSources(
  draft: NotebookChatGenerationDraft,
  document: NotebookDocument,
): void {
  const sourceCellIds = new Set(draft.sourceCellIds)
  for (const reference of notebookReferences(draft.cell.prompt ?? '')) {
    const cell = resolveNotebookCellReference(document, reference)
    if (!sourceCellIds.has(cell.id)) {
      throw new Error(`@${reference} is referenced but not connected`)
    }
  }
}

/**
 * The prompt the generation cell stores. Chat review speaks grid addresses
 * ("the image at @a1"), but a generation cell names its media by input slot
 * ("@image1") so moving cells never rewrites the prompt.
 */
export function notebookChatGenerationCellPrompt(
  draft: NotebookChatGenerationDraft,
  document: NotebookDocument,
): string {
  const edges = draft.connections.map((connection) => ({
    source: connection.sourceCellId,
    target: draft.cell.id,
    targetInput: connection.targetInput,
  }))
  const tokens = new Map(
    generationInputMentions(draft.cell.id, document.cells, edges,
      nonBlankStringValue(draft.cell.inputs?.generationMode) ?? undefined)
      .map((mention) => [mention.sourceCellId, mention.token]),
  )
  return replaceNotebookMentions(
    draft.cell.prompt ?? '',
    document.cells.flatMap((cell) => {
      const token = tokens.get(cell.id)
      return token
        ? [{ reference: notebookGridAddress(cell.slot), replacement: `@${token}` }]
        : []
    }),
  )
}

export function notebookChatGenerationConnectedInputs(
  draft: NotebookChatGenerationDraft,
  document: NotebookDocument,
): GenerationConnectedInput[] {
  return draft.connections.flatMap((connection) => {
    const source = document.cells.find((cell) => cell.id === connection.sourceCellId)
    const kind = source ? mediaInputKind(source) : null
    return kind
      ? [{ kind, target: generationInputTarget(kind, connection.targetInput) }]
      : []
  })
}

export function notebookChatGenerationSlotContext(
  draft: NotebookChatGenerationDraft,
  document: NotebookDocument,
): SlotLayoutContext | null {
  const configured = draft.cell.inputs?.generationMode
  const modes = draft.action.inputContract.modes
  const mode = modes.find((candidate) => candidate.id === configured)
    ?? compatibleGenerationModes(draft.action, notebookChatGenerationConnectedInputs(draft, document))[0]
    ?? modes[0]
  if (!mode?.inputs) return null
  return {
    mode: { inputs: mode.inputs, limits: mode.limits ?? [] },
    modeId: mode.id,
    kinds: slotSourceKinds(document.cells),
    settings: generationSettingsWithDefaults(
      controlsForMode(draft.action.model, mode.id, draft.action.controls),
      notebookChatGenerationSettings(draft),
    ),
  }
}

function notebookChatGenerationMediaInputs(
  draft: NotebookChatGenerationDraft,
  document: NotebookDocument,
): SlotConnection[] {
  const kinds = slotSourceKinds(document.cells)
  const media = draft.connections.filter((connection) => kinds.has(connection.sourceCellId))
  const context = notebookChatGenerationSlotContext(draft, document)
  return context ? slotEffectiveConnections(media, context) : media
}

function notebookChatGenerationOtherInputs(
  draft: NotebookChatGenerationDraft,
  document: NotebookDocument,
): SlotConnection[] {
  const kinds = slotSourceKinds(document.cells)
  return draft.connections.filter((connection) => !kinds.has(connection.sourceCellId))
}

function withoutLegacyItemSettings(
  inputs: Record<string, unknown> | undefined,
  context: SlotLayoutContext,
): Record<string, unknown> {
  const legacy = slotLegacySettingNames(context.mode)
  const settings = recordValue(inputs?.generationSettings)
  return settings
    ? { ...inputs, generationSettings: Object.fromEntries(Object.entries(settings).filter(([name]) => !legacy.has(name))) }
    : { ...inputs }
}

export function notebookChatGenerationSavedInputs(
  draft: NotebookChatGenerationDraft,
  document: NotebookDocument,
): Record<string, unknown> {
  const context = notebookChatGenerationSlotContext(draft, document)
  const inputs = withInputParams(draft.cell.inputs, {})
  return context ? withoutLegacyItemSettings(inputs, context) : inputs
}

export function reviseNotebookChatGenerationInputs(input: {
  draft: NotebookChatGenerationDraft
  document: NotebookDocument
  context: SlotLayoutContext
  edit: SlotEdit
}): NotebookChatGenerationDraft {
  const { draft, document, context } = input
  const media = draft.connections.filter((connection) => context.kinds.has(connection.sourceCellId))
  const layout = slotLayout(media, context)
  const change = slotLayoutConnections(applySlotEdit(layout, input.edit, context.kinds), layout)
  const connections = [...change.connections, ...notebookChatGenerationOtherInputs(draft, document)]
  const sourceCellIds = [...new Set(connections.map((connection) => connection.sourceCellId))]
  const sources = sourceCellIds.flatMap((cellId) => document.cells.filter((cell) => cell.id === cellId))
  return {
    ...draft,
    connections,
    sourceCellIds: sources.map((cell) => cell.id),
    sourceAddresses: sources.map((cell) => notebookCellTag(cell)),
    cell: {
      ...draft.cell,
      prompt: remapSlotPrompt(draft.cell.prompt ?? '', draft.cell.id, [draft.cell, ...document.cells], media, change),
      inputs: withInputParams(withoutLegacyItemSettings(draft.cell.inputs, context), slotInputParams(change.connections)),
    },
  }
}

export async function writeNotebookChatGenerationInputs(input: {
  bookId: string
  callTool: NotebookToolCall
  document: NotebookDocument
  draft: NotebookChatGenerationDraft
}): Promise<void> {
  const planningModel = input.draft.cell.model?.trim() ?? ''
  const savedModel = input.document.cells.find((cell) => cell.id === input.draft.cell.id)?.model?.trim() ?? ''
  await input.callTool('set_notebook_cell_inputs', {
    book_id: input.bookId,
    notebook_id: input.document.id,
    cell_id: input.draft.cell.id,
    inputs: slotInputsArgument(notebookChatGenerationMediaInputs(input.draft, input.document)),
    ...(planningModel !== '' && planningModel !== savedModel ? { model: planningModel } : {}),
  })
  const connected = new Set(input.document.edges
    .filter((edge) => edge.target === input.draft.cell.id)
    .map((edge) => `${edge.source}:${edge.targetInput}`))
  for (const connection of notebookChatGenerationOtherInputs(input.draft, input.document)) {
    if (connected.has(`${connection.sourceCellId}:${connection.targetInput}`)) continue
    await input.callTool('connect_notebook_cells', {
      book_id: input.bookId,
      notebook_id: input.document.id,
      source_cell_id: connection.sourceCellId,
      target_cell_id: input.draft.cell.id,
      target_input: connection.targetInput,
    })
  }
}

function savedGenerationSettings(
  draft: NotebookChatGenerationDraft,
): Record<string, GenerationControlValue> {
  const inputs = recordValue(draft.cell.inputs)
  const settings = recordValue(inputs?.generationSettings)
  const values = Object.fromEntries(Object.entries(settings ?? {}).flatMap(([name, value]) =>
    typeof value === 'string'
      || typeof value === 'number'
      || typeof value === 'boolean'
      ? [[name, value]]
      : []))
  const aspectRatio = frameAspectRatio(draft.action.model, inputs ?? {})
  return aspectRatio ? { ...values, aspect_ratio: aspectRatio } : values
}

export function notebookChatGenerationSettings(
  draft: NotebookChatGenerationDraft,
): Record<string, GenerationControlValue> {
  const mode = recordValue(draft.cell.inputs)?.generationMode
  return { ...savedGenerationSettings(draft), ...fixedModeOptions(draft.action.model, mode) }
}

export function reviseNotebookChatGenerationPrompt(
  draft: NotebookChatGenerationDraft,
  prompt: string,
): NotebookChatGenerationDraft {
  return {
    ...draft,
    cell: { ...draft.cell, prompt },
  }
}

export function reviseNotebookChatGenerationAction(
  draft: NotebookChatGenerationDraft,
  action: NotebookGenerationAction,
  connectedInputs: readonly GenerationConnectedInput[],
): NotebookChatGenerationDraft {
  if (
    !action.cellTypes.includes(draft.cell.type as NotebookGenerationCellType)
    || !generationActionIsCompatible(action, connectedInputs)
  ) {
    throw new Error('The selected generation model does not accept these inputs')
  }
  const compatibleModes = compatibleGenerationModes(action, connectedInputs)
  const currentInputs = recordValue(draft.cell.inputs) ?? {}
  const currentMode = nonBlankStringValue(currentInputs.generationMode)
  const mode = compatibleModes.find((candidate) => candidate.id === currentMode)
    ?? compatibleModes[0]
  if (!mode) {
    throw new Error('The selected generation model does not have a compatible mode')
  }
  const currentSettings = savedGenerationSettings(draft)
  const nextSettings = Object.fromEntries(action.controls.flatMap((control) => {
    const value = currentSettings[control.name]
    return value === undefined ? [] : [[control.name, value]]
  }))
  return {
    ...draft,
    action,
    cell: {
      ...draft.cell,
      ...generationSelectionForAction(action),
      inputs: {
        ...currentInputs,
        generationMode: mode.id,
        generationSettings: nextSettings,
      },
    },
  }
}

export function reviseNotebookChatGenerationMode(
  draft: NotebookChatGenerationDraft,
  modeId: string,
  connectedInputs: readonly GenerationConnectedInput[],
): NotebookChatGenerationDraft {
  const mode = compatibleGenerationModes(draft.action, connectedInputs)
    .find((candidate) => candidate.id === modeId)
  if (!mode) throw new Error('The selected generation type does not accept these inputs')
  return {
    ...draft,
    cell: {
      ...draft.cell,
      inputs: {
        ...(recordValue(draft.cell.inputs) ?? {}),
        generationMode: mode.id,
      },
    },
  }
}

export function reviseNotebookChatGenerationSetting(
  draft: NotebookChatGenerationDraft,
  name: string,
  value: GenerationControlValue | undefined,
): NotebookChatGenerationDraft {
  if (!draft.action.controls.some((control) => control.name === name)) {
    throw new Error(`The selected generation model does not support ${name}`)
  }
  const settings = savedGenerationSettings(draft)
  if (value === undefined) delete settings[name]
  else settings[name] = value
  return {
    ...draft,
    cell: {
      ...draft.cell,
      inputs: {
        ...(recordValue(draft.cell.inputs) ?? {}),
        generationSettings: settings,
      },
    },
  }
}

export function reviseNotebookChatGenerationSources(input: {
  actions: readonly NotebookGenerationAction[]
  draft: NotebookChatGenerationDraft
  document: NotebookDocument
  sourceCellIds: readonly string[]
}): NotebookChatGenerationDraft {
  const cellType = input.draft.cell.type as NotebookGenerationCellType
  const sources = [...new Set(input.sourceCellIds)].map((cellId) => {
    const cell = input.document.cells.find((candidate) => candidate.id === cellId)
    if (!cell) throw new Error('The selected source cell is no longer available')
    if (notebookConnectionEdges(
      input.document.cells,
      input.document.edges,
      cell.id,
      input.draft.cell.id,
    ) === null) {
      throw new Error(
        `Connecting ${notebookCellTag(cell)} to ${notebookCellTag(input.draft.cell)} would create a cycle`,
      )
    }
    return notebookChatGenerationSource(input.document, cell)
  })
  const choice = generationChoiceForSources({
    action: input.draft.action,
    actions: input.actions,
    cellType,
    sources,
  })
  if (!choice) {
    const mediaKind = cellType === 'generate_audio' ? 'audio'
      : cellType === 'generate_image' ? 'image'
      : 'video'
    throw new Error(
      `No available ${mediaKind} generation action accepts these references`,
    )
  }
  const { action, connectedInputs } = choice
  const compatibleModes = compatibleGenerationModes(action, connectedInputs)
  const currentInputs = recordValue(input.draft.cell.inputs) ?? {}
  const currentMode = nonBlankStringValue(currentInputs.generationMode)
  const mode = compatibleModes.find((candidate) => candidate.id === currentMode)
    ?? compatibleModes[0]
  if (!mode) {
    throw new Error('The selected generation model does not have a compatible mode')
  }
  const currentSettings = savedGenerationSettings(input.draft)
  const nextSettings = Object.fromEntries(action.controls.flatMap((control) => {
    const value = currentSettings[control.name]
    return value === undefined ? [] : [[control.name, value]]
  }))
  const targetInputs = sequentialGenerationInputPorts(connectedInputs.map((input) => input.target))
  return {
    action,
    cell: {
      ...input.draft.cell,
      ...generationSelectionForAction(action),
      inputs: {
        ...currentInputs,
        generationMode: mode.id,
        generationSettings: nextSettings,
      },
    },
    connections: sources.map((source, index) => ({
      sourceCellId: source.cell.id,
      targetInput: targetInputs[index] ?? source.kind,
    })),
    ...(input.draft.makeRoom ? { makeRoom: true } : {}),
    sourceCellIds: sources.map((source) => source.cell.id),
    sourceAddresses: sources.map((source) => notebookCellTag(source.cell)),
  }
}

export async function materializeNotebookChatGeneration(input: {
  bookId: string
  callTool: NotebookToolCall
  document: NotebookDocument
  draft: NotebookChatGenerationDraft
  expectedRevision?: string
}): Promise<NotebookChatGenerationRun> {
  let created = false
  try {
    const value = recordValue(await input.callTool('create_notebook_cell', {
      book_id: input.bookId,
      notebook_id: input.document.id,
      ...(input.expectedRevision
        ? { expected_revision: input.expectedRevision }
        : {}),
      ...(input.draft.makeRoom ? { make_room: true } : {}),
      cell: {
        id: input.draft.cell.id,
        type: input.draft.cell.type,
        slot: input.draft.cell.slot,
        prompt: notebookChatGenerationCellPrompt(input.draft, input.document),
        provider: input.draft.cell.provider,
        model: input.draft.cell.model,
        operation: input.draft.cell.operation,
        tool: input.draft.cell.tool,
        inputs: input.draft.cell.inputs,
      },
    }))
    const cellId = nonBlankStringValue(value?.id)
    if (!cellId || cellId !== input.draft.cell.id) {
      throw new Error('The server did not preserve the planned generation cell')
    }
    created = true
    await writeNotebookChatGenerationInputs(input)
    return {
      cellId,
      cellAddress: nonBlankStringValue(value?.address)
        ?? notebookCellTag(input.draft.cell),
      sourceCellIds: input.draft.sourceCellIds,
      sourceAddresses: input.draft.sourceAddresses,
    }
  } catch (error) {
    if (created) {
      await input.callTool('delete_notebook_cell', {
        book_id: input.bookId,
        notebook_id: input.document.id,
        cell_id: input.draft.cell.id,
      }).catch(() => undefined)
    }
    throw error
  }
}
