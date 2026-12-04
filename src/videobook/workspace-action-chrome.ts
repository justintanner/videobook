import type { ActionGroup, WorkspaceAction } from '../../server/src/workspace-action-contract'
import type { DockTone } from './dock-chrome'
import { effectiveWorkspaceActionValues, workspaceActionChoices, type WorkspaceActionDraft } from './workspace-action-draft'
import type { WorkspaceActionContext } from './workspace-actions'

const TONE_BY_MEDIA: Readonly<Record<string, DockTone>> = { audio: 'audio', image: 'image', video: 'video' }

const TONE_BY_GROUP: Readonly<Partial<Record<ActionGroup, DockTone>>> = {
  Audio: 'audio',
  Images: 'image',
  Publishing: 'post',
  Video: 'video',
}

const GENERATED_MEDIA = /^generate_(audio|image|video)$/u

const ADDRESS = /^@[a-z]+\d+/u

function generatedMedia(action: WorkspaceAction): string | null {
  if (action.generation?.mediaType) return action.generation.mediaType
  return action.handler.kind === 'tool' ? GENERATED_MEDIA.exec(action.handler.tool)?.[1] ?? null : null
}

export function workspaceActionTone(action: WorkspaceAction | null): DockTone {
  if (!action) return 'neutral'
  const media = generatedMedia(action)
  return (media ? TONE_BY_MEDIA[media] : undefined) ?? TONE_BY_GROUP[action.group] ?? 'neutral'
}

export function workspaceActionTag(action: WorkspaceAction | null): string {
  return action ? `ACTION · ${action.group.toUpperCase()}` : 'ACTION'
}

export function workspaceActionAddress(
  action: WorkspaceAction | null,
  context: WorkspaceActionContext,
  draft: WorkspaceActionDraft | null,
): string | null {
  const argument = action?.target.argument
  if (!action || !draft || !argument || action.target.multiple) return null
  const values = effectiveWorkspaceActionValues(action, draft)
  const value = values[argument]
  if (typeof value !== 'string' || !value) return null
  const choice = workspaceActionChoices(action, context, values)[argument]?.find((entry) => entry.value === value)
  return choice ? ADDRESS.exec(choice.label)?.[0] ?? null : null
}
