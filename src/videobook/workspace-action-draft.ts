import { frameAspectRatio } from '../../server/src/media/frame-options'
import { fixedModeOptions } from '../../server/src/media/mode-options'
import { seedanceModeDescription } from '../../server/src/media/seedance-edit'
import type { ActionConfirmation, ActionInputSchema, WorkspaceAction } from '../../server/src/workspace-action-contract'
import { VALID_CONFIRMATION, type ConfirmValidation } from './confirm-validation'
import { generationModelChoices, generationModelsSplit } from './generation-frontier'
import { workspaceEstimateCost } from './provider-payload-preview'
import {
  actionUnavailableReason,
  initialActionValues,
  workspaceCropPreset,
  type ActionChoice,
  type WorkspaceActionContext,
} from './workspace-actions'

export type WorkspaceActionResult = { message: string; value?: unknown }
export type WorkspaceActionReview = { message: string; cost?: string; usd?: number | null; warnings?: string[] }
export type WorkspaceActionDraft = Record<string, unknown>
type WorkspaceActionMedia = NonNullable<WorkspaceActionContext['media']>[string]

const HIDDEN_FIELDS = ['book_id', 'actor', 'source_surface']

const SINGLE_ENTRY_ARRAYS: Readonly<Record<string, string>> = { apply_sfx: 'sfx', apply_builtin_sfx: 'sfx', zoom_video: 'zooms' }

const BUILTIN_SOUND_FIELDS: Readonly<Record<string, readonly string[]>> = { apply_builtin_sfx: ['sfx.sound'], zoom_video: ['zooms.sound', 'zooms.return_sound'] }

const ZOOM_MEDIA_TYPES = new Set(['video', 'final'])

export function workspaceActionBuiltinSoundField(action: WorkspaceAction, name: string): boolean {
  return action.handler.kind === 'tool' && Boolean(BUILTIN_SOUND_FIELDS[action.handler.tool]?.includes(name))
}

const GENERATION_REVIEW = 'Running this sends your prompt and selected media to a generation provider and may incur charges.'

const MISSING_COST_ADAPTER = /^no cost adapter registered for tool\b/u

function singleEntryArray(action: WorkspaceAction): string | undefined {
  return action.handler.kind === 'tool' ? SINGLE_ENTRY_ARRAYS[action.handler.tool] : undefined
}

function entryFieldName(field: string, property: string): string {
  return `${field}.${property}`
}

function entryTitle(property: string): string {
  const words = property.replaceAll('_', ' ')
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`
}

function flattenSingleEntry(action: WorkspaceAction, values: WorkspaceActionDraft): WorkspaceActionDraft {
  const field = singleEntryArray(action)
  const entries = field ? values[field] : undefined
  if (!field || !Array.isArray(entries) || entries.length !== 1) return values
  const entry = optionsRecord(entries[0])
  return { ...values, ...Object.fromEntries(Object.entries(entry).map(([name, value]) => [entryFieldName(field, name), value])) }
}

function collectSingleEntry(action: WorkspaceAction, draft: WorkspaceActionDraft): WorkspaceActionDraft {
  const field = singleEntryArray(action)
  if (!field) return draft
  const prefix = `${field}.`
  const entry = Object.fromEntries(Object.entries(draft)
    .filter(([name, value]) => name.startsWith(prefix) && value !== undefined && value !== '')
    .map(([name, value]) => [name.slice(prefix.length), value]))
  return Object.keys(entry).length > 0 ? { ...draft, [field]: [entry] } : draft
}

export function workspaceActionRequired(action: WorkspaceAction): Set<string> {
  const required = new Set(action.inputSchema.required ?? [])
  const field = singleEntryArray(action)
  const item = field ? action.inputSchema.properties?.[field]?.items : undefined
  if (!field || !item) return required
  required.delete(field)
  for (const name of item.required ?? []) required.add(entryFieldName(field, name))
  return required
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : undefined
}

function optionsRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function seedWorkspaceActionDraft(
  action: WorkspaceAction,
  context: WorkspaceActionContext,
  initialValues: WorkspaceActionDraft = {},
): WorkspaceActionDraft {
  const seeded = initialActionValues(action, {
    ...context,
    assetId: typeof initialValues.asset_id === 'string' ? initialValues.asset_id : context.assetId,
    cellId: typeof initialValues.cell_id === 'string' ? initialValues.cell_id : context.cellId,
    assetIds: stringList(initialValues.asset_ids) ?? stringList(initialValues.artifact_ids) ?? context.assetIds,
    cellIds: stringList(initialValues.cell_ids) ?? context.cellIds,
  })
  const properties = action.inputSchema.properties ?? {}
  const carried = Object.entries(initialValues)
    .filter(([name]) => name in properties && (name !== '_provider' || !action.generation))
  return flattenSingleEntry(action, { ...seeded, ...Object.fromEntries(carried) })
}

export function workspaceActionFrameAspectRatio(action: WorkspaceAction, draft: WorkspaceActionDraft): string | undefined {
  return action.generation && typeof draft.model === 'string' ? frameAspectRatio(draft.model, draft) : undefined
}

export function workspaceActionSeedanceNote(draft: WorkspaceActionDraft): string | undefined {
  return seedanceModeDescription(String(draft.model ?? ''), draft.mode)
}

export function effectiveWorkspaceActionValues(action: WorkspaceAction, entryDraft: WorkspaceActionDraft): WorkspaceActionDraft {
  const draft = collectSingleEntry(action, entryDraft)
  const options = optionsRecord(draft.options)
  const fixed = fixedModeOptions(String(draft.model ?? ''), draft.mode)
  if (fixed) return { ...draft, options: { ...options, ...fixed } }
  const aspectRatio = workspaceActionFrameAspectRatio(action, draft)
  return aspectRatio ? { ...draft, options: { ...options, aspect_ratio: aspectRatio } } : draft
}

export function workspaceActionConfirmation(action: WorkspaceAction, values: WorkspaceActionDraft): ActionConfirmation {
  const rule = action.confirmationRules?.find((entry) =>
    Object.entries(entry.when).every(([name, value]) => values[name] === value))
  return rule?.confirmation ?? action.confirmation
}

export function workspaceActionReview(action: WorkspaceAction, confirmation: ActionConfirmation, estimate?: unknown): WorkspaceActionReview | undefined {
  if (action.id === 'tool.video_graphics.apply_template') return { message: 'Replaces graphics layers on each selected video, keeps typed text by slot and preserves framing. With Render on, each successful video gets a new cell; failures are listed individually.' }
  if (confirmation === 'none') return undefined
  if (confirmation === 'external') return { message: `${action.title} sends the selected content outside this workspace.` }
  if (confirmation === 'destructive') return { message: `${action.title} changes or removes the selected content.` }
  const priced = optionsRecord(estimate)
  const warnings = stringList(priced.warnings) ?? []
  const usd = typeof priced.usd === 'number' ? priced.usd : null
  return {
    cost: workspaceEstimateCost(usd, warnings),
    message: [GENERATION_REVIEW, ...warnings.filter((warning) => !MISSING_COST_ADAPTER.test(warning))].join(' '),
    usd,
    warnings,
  }
}

export function workspaceActionZoomMedia(
  action: WorkspaceAction,
  context: WorkspaceActionContext,
  draft: WorkspaceActionDraft,
): WorkspaceActionMedia | undefined {
  if (action.handler.kind !== 'tool' || action.handler.tool !== 'zoom_video' || typeof draft.asset_id !== 'string') return undefined
  const media = context.media?.[draft.asset_id]
  return media && ZOOM_MEDIA_TYPES.has(media.type) ? media : undefined
}

export function workspaceActionCropMedia(
  action: WorkspaceAction,
  context: WorkspaceActionContext,
  draft: WorkspaceActionDraft,
): WorkspaceActionMedia | undefined {
  if (action.handler.kind !== 'tool' || action.handler.tool !== 'crop_asset' || typeof draft.asset_id !== 'string') return undefined
  return context.media?.[draft.asset_id]
}

export function patchWorkspaceActionDraft(
  action: WorkspaceAction,
  context: WorkspaceActionContext,
  draft: WorkspaceActionDraft,
  name: string,
  value: unknown,
): WorkspaceActionDraft {
  const cropMedia = workspaceActionCropMedia(action, context, draft)
  const cropPreset = cropMedia && name === 'ratio' && typeof value === 'string'
    ? workspaceCropPreset(value, cropMedia.width, cropMedia.height)
    : {}
  const objectHash = name === action.target.argument && typeof value === 'string' && action.inputSchema.properties?.object_hash
    ? { object_hash: context.media?.[value]?.objectHash ?? '' }
    : {}
  return { ...draft, [name]: value, ...cropPreset, ...objectHash, ...(action.id === 'tool.video_graphics.apply_template' ? { request_id: crypto.randomUUID() } : {}) }
}

export function workspaceActionFields(action: WorkspaceAction): [string, ActionInputSchema][] {
  const hidden = new Set(action.generation ? [...HIDDEN_FIELDS, '_provider'] : HIDDEN_FIELDS)
  if (action.id === 'tool.video_graphics.apply_template') {
    hidden.add('op')
    hidden.add('request_id')
    hidden.add('notebook_id')
  }
  const field = singleEntryArray(action)
  return Object.entries(action.inputSchema.properties ?? {})
    .filter(([name]) => !hidden.has(name))
    .flatMap(([name, schema]): [string, ActionInputSchema][] => name === field && schema.items?.properties
      ? Object.entries(schema.items.properties).map(([property, item]) => [entryFieldName(name, property), { ...item, title: item.title ?? entryTitle(property) }])
      : [[name, schema]])
}

export function workspaceActionChoices(
  action: WorkspaceAction,
  context: WorkspaceActionContext,
  values: WorkspaceActionDraft,
): Record<string, readonly ActionChoice[]> {
  const argument = action.target.argument
  const mediaKinds = action.target.mediaKinds
  const base = argument && mediaKinds
    ? {
        ...context.choices,
        [argument]: (context.choices[argument] ?? context.choices.asset_id ?? [])
          .filter((choice) => mediaKinds.some((kind) => kind === choice.detail)),
      }
    : context.choices
  if (!action.generation || !base.model || generationModelsSplit(base.model)) return base
  return { ...base, model: generationModelChoices(base.model, action.generation.mediaType, values) }
}

export function workspaceActionVariants(actions: readonly WorkspaceAction[], action: WorkspaceAction | null): WorkspaceAction[] {
  const generation = action?.generation
  if (!generation) return []
  return actions.filter((entry) => entry.generation?.operation === generation.operation && entry.generation?.mediaType === generation.mediaType)
}

export function workspaceActionValidation(input: {
  action: WorkspaceAction | null
  context: WorkspaceActionContext
  loading: boolean
  error: string | null
  ready: boolean
}): ConfirmValidation {
  if (input.loading || (input.action && !input.ready && !input.error)) return { blocking: 'Loading action…', notice: null }
  if (input.error) return { blocking: input.error, notice: null }
  if (!input.action) return { blocking: 'This action is no longer available.', notice: null }
  const unavailable = actionUnavailableReason(input.action, input.context)
  return unavailable ? { blocking: unavailable, notice: null } : VALID_CONFIRMATION
}
