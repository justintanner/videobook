import { describe, expect, it } from 'vitest'
import { scopedEngine } from '../../server/src/engine'
import { buildWorkspaceActionCatalog } from '../../server/src/workspace-action-catalog'
import { APPLICATION_COMMANDS } from '../../server/src/tools/application-commands'
import { getCanonicalCommands } from '../../server/src/tools/commands'
import { getAllToolDefs } from '../../server/src/tools/index'
import { commandPlanEditor, commandPlanEditorInput, roughCutOptions } from './command-plan-editor'

describe('editable command plans', () => {
  const { actions } = buildWorkspaceActionCatalog(getAllToolDefs(scopedEngine), getCanonicalCommands())
  const action = (command: string) => actions.find((entry) => entry.command === command)!
  const params = (command: string) => APPLICATION_COMMANDS.find((entry) => entry.command === command)!.params

  it('edits rough-cut shot limits with their defaults', () => {
    const editor = commandPlanEditor('/rough-cut', params('/rough-cut'), ['45'])!
    expect(editor.values).toEqual({ min_shot_frames: 45, max_shot_frames: 120, max_repeats_per_artifact: 1 })
    expect(roughCutOptions(editor.values)).toEqual({ min_shot_frames: 45, max_shot_frames: 120, max_repeats_per_artifact: 1 })
    expect(roughCutOptions({})).toEqual({ min_shot_frames: 30, max_shot_frames: 120, max_repeats_per_artifact: 1 })
    expect(commandPlanEditorInput({ ...editor, values: { ...editor.values, max_repeats_per_artifact: 2 } }, action('/rough-cut').inputSchema)).toBe('/rough-cut 45 120 2')
  })
})
