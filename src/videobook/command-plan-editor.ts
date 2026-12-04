import type { ActionInputSchema, WorkspaceAction } from '../../server/src/workspace-action-contract'
import { parseCommandArgs } from '../lib/command-registry'

type Params = Parameters<typeof parseCommandArgs>[1]

export type CommandPlanEditor = {
  command: string
  values: Record<string, unknown>
  error?: string
}

const ROUGH_CUT_DEFAULTS = { min_shot_frames: 30, max_shot_frames: 120, max_repeats_per_artifact: 1 }

export function commandPlanEditorSchema(action: WorkspaceAction | undefined): ActionInputSchema | null {
  return action?.inputSchema ?? null
}

export function commandPlanEditor(command: string, params: Params, parts: readonly string[]): CommandPlanEditor | undefined {
  if (command !== '/rough-cut') return undefined
  try {
    return { command, values: { ...ROUGH_CUT_DEFAULTS, ...parseCommandArgs(parts.join(' '), params) } }
  } catch {
    return { command, values: {} }
  }
}

export function roughCutOptions(values: Record<string, unknown>): typeof ROUGH_CUT_DEFAULTS {
  const pick = (name: keyof typeof ROUGH_CUT_DEFAULTS) => typeof values[name] === 'number' ? values[name] : ROUGH_CUT_DEFAULTS[name]
  return { min_shot_frames: pick('min_shot_frames'), max_shot_frames: pick('max_shot_frames'), max_repeats_per_artifact: pick('max_repeats_per_artifact') }
}

export function commandPlanEditorInput(editor: CommandPlanEditor, schema: ActionInputSchema): string {
  const args = Object.keys(schema.properties ?? {})
    .map((name) => editor.values[name])
    .filter((value) => value !== undefined && value !== null && value !== '')
    .map((value) => Array.isArray(value) ? value.join(' ') : String(value))
  return [editor.command, ...args].join(' ')
}
