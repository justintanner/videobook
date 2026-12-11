import { z } from 'zod'
import {
  ArrowLeft,
  AudioLines,
  Files,
  Film,
  History as HistoryIcon,
  Image as ImageIcon,
  KeyRound,
  Languages,
  LayoutGrid,
  LifeBuoy,
  Search as SearchIcon,
  Send,
  Sparkles,
  SquareTerminal,
  Tag,
  Users,
  Video as VideoIcon,
  Workflow,
  type LucideIcon,
} from 'lucide-react'
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import type { ActionGroup, WorkspaceAction } from '../../../server/src/workspace-action-contract'
import { FRAME_ASPECT_DESCRIPTION } from '../../../server/src/media/frame-options'
import { SEEDANCE_EDIT_DESCRIPTION } from '../../../server/src/media/seedance-edit'
import {
  actionFieldLabel,
  hasWorkspaceActionResultLinks,
  type WorkspaceActionContext,
} from '@/videobook/workspace-actions'
import {
  effectiveWorkspaceActionValues,
  workspaceActionChoices,
  workspaceActionBuiltinSoundField,
  workspaceActionConfirmation,
  workspaceActionCropMedia,
  workspaceActionFields,
  workspaceActionRequired,
  workspaceActionFrameAspectRatio,
  workspaceActionSeedanceEdit,
  workspaceActionValidation,
  workspaceActionZoomMedia,
  type WorkspaceActionDraft,
  type WorkspaceActionResult,
  type WorkspaceActionReview,
} from '@/videobook/workspace-action-draft'
import { workspaceActionAddress, workspaceActionTag, workspaceActionTone } from '@/videobook/workspace-action-chrome'
import { WORKSPACE_ACTION_FORM_ID } from '@/videobook/workspace-action-form'
import { generationModelsSplit } from '@/videobook/generation-frontier'
import { confirmSheetToolTag } from '@/videobook/confirm-sheet-chrome'
import { ConfirmSheet } from './confirm/ConfirmSheet'
import { SheetLoadingSkeleton } from './LoadingSkeleton'
import type { ConfirmSheetEffect } from './confirm/ConfirmSheetHints'
import { useConfirmSheetCompact } from './confirm/useConfirmSheetChrome'
import { useVoicePreviewPlayer } from '@/videobook/voice-preview-player'
import { BuiltinSoundField } from './BuiltinSoundField'
import { WorkspaceActionField } from './WorkspaceActionField'
import { WorkspaceGenerationModelField } from './WorkspaceGenerationModelField'
import { WorkspaceActionResultLinks } from './WorkspaceActionResultLinks'
import { WorkspaceCropPreview } from './WorkspaceCropPreview'
import { WorkspaceZoomPreview } from './WorkspaceZoomPreview'
import { DubVideoActionForm } from './DubVideoActionForm'
import {
  dubRunLabel,
  dubSheetCost,
  dubSheetEffect,
  dubSheetState,
  dubSheetTitle,
  dubSlashCommand,
  dubValidation,
  isDubVideoAction,
  type DubSheetState,
} from '@/videobook/dub-video-form'
import './workspace-actions.css'

const graphicsBatchResultSchema = z.object({ results: z.array(z.object({
  asset_id: z.string(), address: z.string().nullable().optional(), label: z.string().nullable().optional(),
  error: z.object({ message: z.string() }).optional(),
  render: z.object({ status: z.string(), error: z.string().nullable() }).optional(),
})) })

const ENTITY_EDITOR_SCHEMA = {
  type: 'object',
  required: ['name'],
  properties: {
    name: { type: 'string', minLength: 1 },
    description: { type: 'string' },
    prompt: { type: 'string' },
    data: { type: 'object', description: 'Optional advanced saved-item data', additionalProperties: true },
  },
}

const DEPENDENT_CHOICE_FIELDS = ['commit_hash', 'filename', 'subject_id', 'subject_ids', 'template_id']

const ICON_BY_GROUP: Readonly<Record<ActionGroup, LucideIcon>> = {
  Audio: AudioLines,
  Entities: Users,
  Generation: Sparkles,
  History: HistoryIcon,
  Images: ImageIcon,
  Media: Files,
  Notebook: Workflow,
  Providers: KeyRound,
  Publishing: Send,
  Recovery: LifeBuoy,
  Search: SearchIcon,
  Sequence: Film,
  Tags: Tag,
  Video: VideoIcon,
  Workspace: LayoutGrid,
}

type OpenAction = (actionId: string | undefined, values: WorkspaceActionDraft) => void

type WorkspaceActionSheetProps = {
  action: WorkspaceAction | null
  variants: readonly WorkspaceAction[]
  context: WorkspaceActionContext
  draft: WorkspaceActionDraft | null
  review: WorkspaceActionReview | null
  result: WorkspaceActionResult | null
  loading: boolean
  error: string | null
  busy: boolean
  reviewing?: boolean
  applyFormId: string
  onChange: (name: string, value: unknown) => void
  onRememberProvider?: (familyId: string, provider: string) => void
  onPatch: (patch: WorkspaceActionDraft) => void
  onBack: () => void
  onOpenAction: OpenAction
  onCancel: () => void
}

type WorkspaceActionBodyProps = Omit<WorkspaceActionSheetProps, 'action' | 'draft' | 'loading' | 'error' | 'applyFormId' | 'onCancel'> & {
  action: WorkspaceAction
  draft: WorkspaceActionDraft
}

function workspaceActionEffect(action: WorkspaceAction | null, draft: WorkspaceActionDraft | null): ConfirmSheetEffect | null {
  if (!action) return null
  const confirmation = draft ? workspaceActionConfirmation(action, effectiveWorkspaceActionValues(action, draft)) : action.confirmation
  if (confirmation === 'generation') return { label: 'May incur provider charges', tone: 'warning' }
  if (confirmation === 'external') return { label: 'Leaves workspace', tone: 'warning' }
  if (confirmation === 'destructive') return { label: 'Changes or removes content', tone: 'warning' }
  return null
}

function ResultValue({ value, name = 'Result' }: { value: unknown; name?: string }) {
  if (value === undefined || value === null) return null
  if (Array.isArray(value)) {
    return <ol className="workspace-action-result-list" aria-label={name}>
      {value.map((entry, index) => <li key={index}><ResultValue value={entry} name={`${name} ${index + 1}`} /></li>)}
    </ol>
  }
  if (typeof value === 'object') {
    return <dl className="workspace-action-result-fields">
      {Object.entries(value).map(([key, entry]) => <div key={key}><dt>{actionFieldLabel(key)}</dt><dd><ResultValue value={entry} name={actionFieldLabel(key)} /></dd></div>)}
    </dl>
  }
  return <span>{typeof value === 'boolean' ? value ? 'Yes' : 'No' : String(value)}</span>
}

function GraphicsBatchResults({ value }: { value: unknown }) {
  const parsed = graphicsBatchResultSchema.safeParse(value)
  if (!parsed.success) return <ResultValue value={value} />
  return <ul className="workspace-action-result-list" aria-label="Graphics template results">
    {parsed.data.results.map((result, index) => <li key={`${result.asset_id}:${index}`}>
      <strong>{[result.address, result.label].filter(Boolean).join(' · ') || result.asset_id}</strong>
      <p>{result.error?.message ?? (result.render
        ? `Render ${result.render.status}${result.render.error ? `: ${result.render.error}` : ''}`
        : 'Template applied')}</p>
    </li>)}
  </ul>
}

function WorkspaceActionResultSection({ action, result, values, onOpenAction }: {
  action: WorkspaceAction
  result: WorkspaceActionResult
  values: WorkspaceActionDraft
  onOpenAction: OpenAction
}) {
  return <section className="workspace-action-result" aria-label="Action result">
    <p role="status">{result.message}</p>
    {action.id === 'tool.video_graphics.apply_template'
      ? <GraphicsBatchResults value={result.value} />
      : hasWorkspaceActionResultLinks(action)
      ? <WorkspaceActionResultLinks action={action} value={result.value} values={values} onOpen={onOpenAction} />
      : <ResultValue value={result.value} />}
  </section>
}

function variantProvider(variant: WorkspaceAction): string {
  return variant.generation?.provider ?? ''
}

function variantForProvider(variants: readonly WorkspaceAction[], action: WorkspaceAction, provider: string): WorkspaceAction | undefined {
  return variants.find((variant) => variantProvider(variant) === provider && variant.title === action.title)
    ?? variants.find((variant) => variantProvider(variant) === provider)
}

function WorkspaceActionVariants({ action, variants, values, busy, onOpenAction }: {
  action: WorkspaceAction
  variants: readonly WorkspaceAction[]
  values: WorkspaceActionDraft
  busy: boolean
  onOpenAction: OpenAction
}) {
  if (variants.length < 2 || action.inputSchema.properties?.model) return null
  const provider = variantProvider(action)
  const providers = [...new Set(variants.map(variantProvider))]
  const models = variants.filter((variant) => variantProvider(variant) === provider)
  return <details className="workspace-action-variants"><summary>Provider and model</summary>
    <div className="workspace-generation-models">
      <label><span>Provider</span>
        <select aria-label="Generation provider" value={provider} disabled={busy || providers.length < 2} onChange={(event) => {
          const next = variantForProvider(variants, action, event.target.value)
          if (next) onOpenAction(next.id, values)
        }}>
          {providers.map((name) => <option key={name} value={name}>{name || 'Default'}</option>)}
        </select>
      </label>
      <label><span>Model</span>
        <select aria-label="Generation model" value={action.id} disabled={busy || models.length < 2} onChange={(event) => onOpenAction(event.target.value, values)}>
          {models.map((variant) => <option key={variant.id} value={variant.id}>{variant.title}</option>)}
        </select>
      </label>
    </div>
  </details>
}

function WorkspaceEntityPicker({ context, entityId, busy, onPatch }: {
  context: WorkspaceActionContext
  entityId: string
  busy: boolean
  onPatch: (patch: WorkspaceActionDraft) => void
}) {
  const id = useId()
  return <div className="workspace-action-field workspace-action-wide">
    <label htmlFor={id}>Saved item</label>
    <select id={id} aria-label="Saved item" required value={entityId} disabled={busy}
      onChange={(event) => onPatch({ entity: structuredClone(context.entities?.[event.target.value]) })}>
      <option value="">Choose a saved item</option>
      {(context.choices.entity_id ?? []).map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
    </select>
  </div>
}

function WorkspaceActionBar({ busy, onBack, children = null }: { busy: boolean; onBack: () => void; children?: ReactNode }) {
  return <div className="workspace-action-bar">
    <button type="button" className="dock-button-quiet workspace-actions-back" disabled={busy} onClick={onBack}>
      <ArrowLeft aria-hidden="true" />All actions
    </button>
    {children && <span className="workspace-action-bar-rule" aria-hidden="true" />}
    {children}
  </div>
}

function WorkspaceActionHeaderBack({ busy, onBack }: { busy: boolean; onBack: () => void }) {
  return <button type="button" className="dock-back" aria-label="All actions" title="All actions" disabled={busy} onClick={onBack}>
    <ArrowLeft aria-hidden="true" />
    <span>All actions</span>
  </button>
}

function DubVideoActionBody({ action, dub, draft, result, busy, onChange, onBack, onOpenAction }: WorkspaceActionBodyProps & { dub: DubSheetState }) {
  return <form id={WORKSPACE_ACTION_FORM_ID} className="dub-form" data-action-id={action.id} noValidate
    onSubmit={(event) => event.preventDefault()}>
    <WorkspaceActionBar busy={busy} onBack={onBack}>
      <span className="workspace-action-command"><small>Same as</small><code>{dubSlashCommand(dub.address, dub.draft)}</code></span>
    </WorkspaceActionBar>
    <div className="workspace-action-content">
      <DubVideoActionForm {...dub} busy={busy} onChange={onChange} />
      {result && <WorkspaceActionResultSection action={action} result={result}
        values={effectiveWorkspaceActionValues(action, draft)} onOpenAction={onOpenAction} />}
    </div>
  </form>
}

function WorkspaceActionBody({ action, variants, context, draft, review, result, busy, onChange, onRememberProvider, onPatch, onBack, onOpenAction }: WorkspaceActionBodyProps) {
  const formRef = useRef<HTMLFormElement>(null)
  const values = effectiveWorkspaceActionValues(action, draft)
  const frameAspectRatio = workspaceActionFrameAspectRatio(action, draft)
  const required = workspaceActionRequired(action)
  const entityEditor = action.handler.kind === 'tool' && action.handler.tool === 'update_entity'
  const entityId = values.entity && typeof values.entity === 'object' && 'id' in values.entity ? String(values.entity.id) : ''
  const soundPreview = useVoicePreviewPlayer()
  const cropMedia = workspaceActionCropMedia(action, context, values)
  const zoomMedia = workspaceActionZoomMedia(action, context, values)
  const choices = workspaceActionChoices(action, context, values)
  const hasDependentChoices = DEPENDENT_CHOICE_FIELDS.some((name) => name in (action.inputSchema.properties ?? {}))

  useLayoutEffect(() => {
    formRef.current?.querySelector<HTMLElement>('.workspace-action-fields input, .workspace-action-fields textarea, .workspace-action-fields select')
      ?.focus({ preventScroll: true })
  }, [])

  return <form ref={formRef} id={WORKSPACE_ACTION_FORM_ID} className="workspace-action-form" data-action-id={action.id} noValidate
    onSubmit={(event) => event.preventDefault()}>
    <WorkspaceActionBar busy={busy} onBack={onBack}>
      <code className="workspace-action-command">{action.command}</code>
    </WorkspaceActionBar>
    <div className="workspace-action-content">
      <p className="workspace-action-description">{action.description}</p>
      <WorkspaceActionVariants action={action} variants={variants} values={values} busy={busy} onOpenAction={onOpenAction} />
      <div className="workspace-action-fields">
        {cropMedia && <WorkspaceCropPreview media={cropMedia} values={values} disabled={busy} onChange={onPatch} />}
        {zoomMedia && <WorkspaceZoomPreview media={zoomMedia} values={values} disabled={busy} sounds={soundPreview} onChange={onPatch} />}
        {entityEditor && <WorkspaceEntityPicker context={context} entityId={entityId} busy={busy} onPatch={onPatch} />}
        {workspaceActionFields(action).map(([name, schema]) => {
          if (workspaceActionBuiltinSoundField(action, name)) return <BuiltinSoundField key={name} name={name}
            label={schema.title ?? actionFieldLabel(name)} value={values[name]} required={required.has(name)} disabled={busy}
            preview={soundPreview} onChange={(value) => onChange(name, value)} />
          if (name === 'model' && action.generation && generationModelsSplit(context.choices.model ?? [])) {
            return <WorkspaceGenerationModelField key={name} media={action.generation.mediaType} values={values}
              value={typeof values.model === 'string' ? values.model : ''} choices={context.choices.model ?? []}
              required={required.has(name)} disabled={busy} hint={schema.description}
              onChange={(value) => onChange(name, value)} onRememberProvider={onRememberProvider} />
          }
          const entityField = entityEditor && name === 'entity'
          return <WorkspaceActionField key={entityField ? `${name}:${entityId}` : name} name={name} schema={entityField ? ENTITY_EDITOR_SCHEMA : schema}
            value={values[name]} choices={choices} required={required.has(name)}
            disabled={busy || (name === 'aspect_ratio' && Boolean(frameAspectRatio))}
            onChange={(value) => onChange(name, value)} />
        })}
      </div>
      {workspaceActionSeedanceEdit(draft) && <p className="workspace-action-note" role="status">{SEEDANCE_EDIT_DESCRIPTION}</p>}
      {frameAspectRatio && <p className="workspace-action-note" role="status">{FRAME_ASPECT_DESCRIPTION}</p>}
      {hasDependentChoices && <button type="button" className="workspace-action-refresh" disabled={busy} onClick={() => onOpenAction(action.id, values)}>Refresh available choices</button>}
      {review && <div className="workspace-action-review" role="status"><p>{review.message}</p></div>}
      {result && <WorkspaceActionResultSection action={action} result={result} values={values} onOpenAction={onOpenAction} />}
    </div>
  </form>
}

function dubBlocking(validation: ReturnType<typeof workspaceActionValidation>, dub: DubSheetState | null, result: WorkspaceActionResult | null) {
  if (!dub || result || validation.blocking) return validation
  const blocking = dubValidation(dub.draft)
  return blocking ? { blocking, notice: null } : validation
}

function sheetCost(dub: DubSheetState | null, review: WorkspaceActionReview | null): ReactNode {
  if (!dub) return review?.cost ? <strong>{review.cost}</strong> : null
  const cost = dubSheetCost(dub.price)
  if (!cost) return null
  return <><span>{cost.label}</span>{cost.amount && <strong>{cost.amount}</strong>}</>
}

function sheetIcon(action: WorkspaceAction | null, dub: DubSheetState | null): LucideIcon {
  if (dub) return Languages
  return action ? ICON_BY_GROUP[action.group] : SquareTerminal
}

function sheetTag(action: WorkspaceAction | null, dub: DubSheetState | null): string {
  if (dub && action?.handler.kind === 'tool') return confirmSheetToolTag(action.handler.tool)
  return workspaceActionTag(action)
}

export function WorkspaceActionSheet(props: WorkspaceActionSheetProps) {
  const { action, draft, review, result, loading, error, busy, reviewing = false, applyFormId, context, onBack, onCancel } = props
  const compact = useConfirmSheetCompact()
  const dub = action && draft && isDubVideoAction(action) ? dubSheetState(action, context, draft, review, reviewing) : null
  const validation = dubBlocking(workspaceActionValidation({ action, context, loading, error, ready: Boolean(draft) }), dub, result)
  return <ConfirmSheet
    kind={dub ? 'dub-video' : 'workspace-action'}
    hints={dub ? <span><kbd>⌘↵</kbd> dub from any field · <kbd>Esc</kbd> cancel</span> : undefined}
    ariaLabel="Workspace action review"
    icon={sheetIcon(action, dub)}
    tone={dub ? 'video' : workspaceActionTone(action)}
    tag={sheetTag(action, dub)}
    title={dub ? dubSheetTitle(dub.address, dub.draft.languages) : action?.title ?? 'Action'}
    address={dub ? dub.address : workspaceActionAddress(action, context, draft)}
    effect={dub ? dubSheetEffect(dub) : workspaceActionEffect(action, draft)}
    cost={sheetCost(dub, review)}
    back={compact ? <WorkspaceActionHeaderBack busy={busy} onBack={onBack} /> : null}
    validation={validation}
    busy={busy}
    applyLabel={dub ? dubRunLabel(dub.draft.languages.length) : 'Run action'}
    busyLabel="Running…"
    cancelLabel={result ? 'Close' : 'Cancel'}
    applyFormId={applyFormId}
    onCancel={onCancel}
  >
    {loading
      ? <SheetLoadingSkeleton label={action ? `Loading ${action.title}…` : 'Loading action…'} />
      : action && draft
        ? dub ? <DubVideoActionBody {...props} action={action} draft={draft} dub={dub} /> : <WorkspaceActionBody {...props} action={action} draft={draft} />
        : <div className="workspace-action-empty"><WorkspaceActionBar busy={false} onBack={onBack} /></div>}
  </ConfirmSheet>
}
