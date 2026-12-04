import type { ActionInputSchema, WorkspaceAction } from '../../server/src/workspace-action-contract'

export type CommandPlanEditor = {
  command: string
  values: Record<string, unknown>
  error?: string
}

export function commandPlanEditorSchema(action: WorkspaceAction | undefined): ActionInputSchema | null {
  return action?.inputSchema ?? null
}

export function commandPlanEditorInput(editor: CommandPlanEditor, schema: ActionInputSchema): string {
  const args = Object.keys(schema.properties ?? {})
    .map((name) => editor.values[name])
    .filter((value) => value !== undefined && value !== null && value !== '')
    .map((value) => Array.isArray(value) ? value.join(' ') : String(value))
  return [editor.command, ...args].join(' ')
}
