import type { NotebookDocument } from 'videobook-engine'
import { notebookGridTag } from 'videobook-engine/notebook-grid'
import {
  notebookRoundsModel,
  type GeneratorRounds,
  type NotebookInputChange,
  type NotebookModelChange,
  type NotebookPromptChange,
  type NotebookRunDelta,
} from '../../server/src/notebook-rounds'
import { compactGenerationModelLabel } from './output-generation'

export type NotebookTakeChangeTone = 'added' | 'plain' | 'muted'

export interface NotebookTakeModel {
  model: string | null
  provider: string | null
}

export interface NotebookTakeModels {
  from: NotebookTakeModel
  to: NotebookTakeModel
}

export interface NotebookTakeChange {
  label: string
  value: string
  tone: NotebookTakeChangeTone
  models?: NotebookTakeModels
}

export interface NotebookTakeSummary {
  generatorId: string
  number: number
  model: string | null
  changes: NotebookTakeChange[]
}

type AddressOf = (cellId: string | undefined) => string

function modelLabel(model: string | null, provider: string | null): string | null {
  return model ? compactGenerationModelLabel(model, provider) : null
}

function modelChange(change: NotebookModelChange | null): NotebookTakeChange[] {
  if (!change) return []
  const from = modelLabel(change.fromModel, change.fromProvider) ?? 'none'
  const to = modelLabel(change.toModel, change.toProvider) ?? 'none'
  return [{ label: 'model', value: `${from} → ${to}`, tone: 'plain', models: {
    from: { model: change.fromModel, provider: change.fromProvider },
    to: { model: change.toModel, provider: change.toProvider },
  } }]
}

function promptChange(change: NotebookPromptChange, version: number): NotebookTakeChange[] {
  if (change.kind === 'first') return [{ label: 'first run', value: `prompt v${version}`, tone: 'plain' }]
  if (change.kind === 'unchanged') return [{ label: 'prompt', value: 'unchanged', tone: 'muted' }]
  if (change.kind === 'rewritten') return [{ label: 'prompt', value: 'rewritten', tone: 'plain' }]
  return [
    ...change.added.map((text) => ({ label: 'prompt', value: `+ ${text}`, tone: 'added' as const })),
    ...change.removed.map((text) => ({ label: 'prompt', value: `− ${text}`, tone: 'muted' as const })),
  ]
}

function inputChange(change: NotebookInputChange, addressOf: AddressOf): NotebookTakeChange {
  const from = addressOf(change.from?.cellId)
  const to = addressOf(change.to?.cellId)
  if (change.kind === 'added') return { label: change.slot, value: `+ ${to}`, tone: 'added' }
  if (change.kind === 'removed') return { label: change.slot, value: `− ${from}`, tone: 'muted' }
  return { label: change.slot, value: `${from} → ${to}`, tone: 'plain' }
}

function takeChanges(
  delta: NotebookRunDelta | undefined,
  version: number,
  addressOf: AddressOf,
): NotebookTakeChange[] {
  if (!delta || delta.previousTakeId === null) {
    return promptChange({ kind: 'first' }, version)
  }
  return [
    ...modelChange(delta.modelChange),
    ...promptChange(delta.promptChange, version),
    ...delta.inputChanges.map((change) => inputChange(change, addressOf)),
  ]
}

function generatorTakeSummaries(
  generator: GeneratorRounds,
  addressOf: AddressOf,
): Array<[string, NotebookTakeSummary]> {
  const deltas = new Map(generator.runDeltas.map((delta) => [delta.takeId, delta]))
  return generator.takes.map((take, index) => [take.takeId, {
    generatorId: generator.generatorId,
    number: index + 1,
    model: modelLabel(take.model, take.provider),
    changes: takeChanges(deltas.get(take.takeId), take.roundIndex + 1, addressOf),
  }])
}

export function notebookTakeSummaries(document: NotebookDocument): Map<string, NotebookTakeSummary> {
  const slots = new Map(document.cells.map((cell) => [cell.id, cell.slot]))
  const addressOf: AddressOf = (cellId) => {
    const slot = cellId ? slots.get(cellId) : undefined
    return slot ? notebookGridTag(slot) : 'a removed cell'
  }
  return new Map(notebookRoundsModel(document).generators
    .flatMap((generator) => generatorTakeSummaries(generator, addressOf)))
}
