import type { Locator } from 'playwright'
import { expect } from 'vitest'
import { listNotebookActions } from '../../server/src/notebook-action-catalog.js'
import { testBudget } from '../../server/src/test-budget.js'

type PickerEntry = { provider: string; row: string }

const entryByAction = new Map(listNotebookActions({ includeHiddenGeneration: true })
  .flatMap(action => {
    if (!action.family || !action.provider) return []
    const entry = { provider: action.provider, row: `${action.family.id}\u0000${action.variant ?? ''}` }
    return [
      [action.id, entry] as const,
      ...action.tool === 'edit_image_subjects' && action.model ? [[action.model, entry] as const] : [],
    ]
  }))

function entryFor(value: string): PickerEntry | undefined {
  return entryByAction.get(value)
    ?? entryByAction.get(value.startsWith('generation.') ? value : `generation.${value}`)
}

function pickerEntry(actionId: string): PickerEntry {
  const entry = entryFor(actionId)
  if (!entry) throw new Error(`No model family for ${actionId}`)
  return entry
}

function sameRow(value: string, entry: PickerEntry): boolean {
  const candidate = entryFor(value)
  return candidate?.provider === entry.provider && candidate.row === entry.row
}

async function modelRowValue(model: Locator, entry: PickerEntry): Promise<string> {
  const values = await model.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value))
  const value = values.find(candidate => sameRow(candidate, entry))
  if (!value) throw new Error(`No ${entry.provider} model row for ${entry.row.replace('\u0000', ' ')}`)
  return value
}

export async function selectGenerationAction(editor: Locator, actionId: string): Promise<void> {
  const entry = pickerEntry(actionId)
  const provider = editor.getByLabel('Generation provider', { exact: true })
  const model = editor.getByLabel('Generation model', { exact: true })
  if (await provider.inputValue() !== entry.provider) {
    await provider.selectOption(entry.provider)
    await expect.poll(async () => entryFor(await model.inputValue())?.provider, { timeout: testBudget(15_000) }).toBe(entry.provider)
  }
  const rowValue = await model.locator(`option[value="${actionId}"]`).count()
    ? actionId
    : await modelRowValue(model, entry)
  if (await model.inputValue() !== rowValue) await model.selectOption(rowValue)
  if (rowValue === actionId) return
  const type = editor.getByLabel('Generation type', { exact: true })
  const option = type.locator(`option[data-action="${actionId}"]`).first()
  await option.waitFor({ state: 'attached' })
  await type.selectOption(await option.getAttribute('value') ?? '')
}
