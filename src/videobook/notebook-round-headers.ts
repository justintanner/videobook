import type { NotebookGridSlot } from 'videobook-engine'
import {
  generatorRoundsOf,
  notebookPromptChange,
  notebookRoundHeaderSlots,
  notebookRoundsModel,
  type GeneratorRounds,
  type NotebookInputChange,
  type NotebookModelChange,
  type NotebookPromptChange,
  type NotebookRunDelta,
  type RoundsDocument,
} from '../../server/src/notebook-rounds'

export {
  notebookPromptChange,
  type NotebookInputChange,
  type NotebookModelChange,
  type NotebookPromptChange,
  type NotebookRunDelta,
}

export interface NotebookRoundHeader {
  generatorId: string
  slot: NotebookGridSlot
  version: number
  takeCount: number
  prompt: string
  change: NotebookPromptChange
  promptChange: NotebookPromptChange
  modelChange: NotebookModelChange | null
  inputChanges: NotebookInputChange[]
}

function roundHeaderDelta(
  rounds: GeneratorRounds,
  roundIndex: number,
): Pick<NotebookRoundHeader, 'promptChange' | 'modelChange' | 'inputChanges'> {
  const round = rounds.rounds[roundIndex]
  const previousRound = rounds.rounds[roundIndex - 1]
  const promptChange: NotebookPromptChange = previousRound && round
    ? notebookPromptChange(previousRound.prompt, round.prompt)
    : { kind: 'first' }
  if (roundIndex === 0 || !round) {
    return { promptChange, modelChange: null, inputChanges: [] }
  }
  const firstTakeId = round.takeIds[0]
  const delta = firstTakeId
    ? rounds.runDeltas.find((entry) => entry.takeId === firstTakeId)
    : undefined
  return {
    promptChange,
    modelChange: delta?.modelChange ?? null,
    inputChanges: delta?.inputChanges ?? [],
  }
}

export function notebookRunDeltas(document: RoundsDocument): Map<string, NotebookRunDelta> {
  const deltas = new Map<string, NotebookRunDelta>()
  for (const generator of notebookRoundsModel(document).generators) {
    for (const delta of generator.runDeltas) {
      deltas.set(delta.takeId, delta)
    }
  }
  return deltas
}

export function notebookRoundHeaders(document: RoundsDocument): NotebookRoundHeader[] {
  const model = notebookRoundsModel(document)
  return notebookRoundHeaderSlots(model).flatMap((header) => {
    const rounds = generatorRoundsOf(model, header.generatorId)
    const round = rounds?.rounds[header.round]
    if (!rounds || !round) return []
    const delta = roundHeaderDelta(rounds, header.round)
    return [{
      generatorId: header.generatorId,
      slot: header.slot,
      version: header.round + 1,
      takeCount: round.takeIds.length,
      prompt: round.prompt,
      change: delta.promptChange,
      promptChange: delta.promptChange,
      modelChange: delta.modelChange,
      inputChanges: delta.inputChanges,
    }]
  })
}
