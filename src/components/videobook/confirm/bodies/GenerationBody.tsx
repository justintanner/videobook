import { generationFrontierType } from '@/videobook/generation-frontier'
import {
  actionForProvider,
  generationModelGroupsForProvider,
  generationProviderFilterOptions,
  generationTypeOptions,
} from '@/videobook/generation-provider-picker'
import { controlsForMode, fixedModeOptions, omittedModeOptions } from '../../../../../server/src/media/mode-options'
import { seedanceModeDescription } from '../../../../../server/src/media/seedance-edit'
import { useId, useRef, useState, type ReactNode } from 'react'
import { frameAspectRatio as modelFrameAspectRatio, FRAME_ASPECT_DESCRIPTION } from '../../../../../server/src/media/frame-options'
import { ChevronRight, CircleAlert, Plus, RefreshCw, X } from 'lucide-react'
import {
  generationModeLabel,
  type GenerationControlValue,
  type GenerationInputMode,
  type NotebookGenerationAction,
} from '@/videobook/notebook-generation-actions'
import { BusyIndicator } from '@/components/videobook/BusyIndicator'
import { GenerationControlField } from '@/components/videobook/GenerationControlField'
import { SkeletonCodeLines } from '@/components/videobook/LoadingSkeleton'
import { InsertVideoEditor } from '@/components/videobook/InsertVideoEditor'
import { isInsertVideoModel } from '../../../../../server/src/media/insert-video-timing'
import { H3_REFRAME_DESCRIPTION, isH3ReframeModel } from '../../../../../server/src/media/reframe-video'
import { PromptHistoryControls } from '@/components/videobook/PromptHistoryControls'
import type { PromptHistoryControl } from '@/videobook/use-prompt-history'
import type { ArtifactThumbAsset } from '@/components/videobook/ArtifactThumb'
import { RichJson } from '@/components/videobook/RichJson'
import { GenerationInputSlots, type GenerationSlotEditor } from '@/components/videobook/GenerationInputSlots'
import { PromptTokenLayer } from '@/components/videobook/PromptTokens'
import { promptTokenSources, syncPromptTokenLayer } from '@/videobook/prompt-tokens'
import {
  DoltCellSource,
  type DoltArtifactAssets,
} from '@/components/videobook/DoltCellSource'
import { doltCellRows } from '@/videobook/dolt-cell-source'
import {
  notebookChatGenerationSettings,
  type NotebookChatGenerationDraft,
} from '@/videobook/notebook-chat-generation'
import {
  MediaLibraryAssetPreview,
  type MediaLibraryPreviewAsset,
} from '@/components/videobook/MediaLibraryAssetPreview'
import { VoiceOptionList } from '@/components/videobook/SpeakCommandPreview'
import { useVoicePreviewPlayer } from '@/videobook/voice-preview-player'
import { persistSpeakVoiceId } from '@/videobook/speak-preview'
import type { ElevenLabsVoicesState } from '@/videobook/use-elevenlabs-voices'
import { recordValue } from '@/videobook/value-decoders'
import { providerPayloadPreviewMentions } from '@/videobook/provider-payload-preview'
import { GenerationEstimate } from './GenerationEstimate'
import './GenerationBody.css'

const emptyDoltArtifactAssets: DoltArtifactAssets = new Map()

export type GenerationReviewSource = {
  cellId: string
  address: string
  type: string
  targetInput?: string
  targetLabel?: string
  /** Prompt token naming this input ("image1"); set when the prompt names
   *  inputs by slot rather than by grid address. */
  mention?: string
  asset: (MediaLibraryPreviewAsset & ArtifactThumbAsset) | null
}

type GenerationBodyProps = {
  actions: readonly NotebookGenerationAction[]
  busy: boolean
  draft: NotebookChatGenerationDraft
  modes: readonly GenerationInputMode[]
  preview: unknown | null
  previewError: string | null
  previewLoading: boolean
  previewStale: boolean
  sources: readonly GenerationReviewSource[]
  sourceOptions: readonly GenerationReviewSource[]
  voiceCatalog?: ElevenLabsVoicesState
  promptEditor?: ReactNode
  promptHistory?: PromptHistoryControl
  inputFooter?: ReactNode
  compatibleModeIds?: ReadonlySet<string>
  isActionCompatible?: (action: NotebookGenerationAction) => boolean
  siblingModes?: (action: NotebookGenerationAction) => readonly GenerationInputMode[]
  sourceVisible?: boolean
  notebookId?: string
  doltArtifactAssets?: DoltArtifactAssets
  slotEditor?: GenerationSlotEditor
  estimateInPayload?: boolean
  onActionChange: (actionId: string, modeId?: string) => void
  onRememberProvider?: (familyId: string, provider: string) => void
  onAddSource: (cellId: string, targetInput?: string) => void
  onModeChange: (modeId: string) => void
  onPromptChange: (prompt: string) => void
  onRefreshPreview: () => void
  onRemoveSource: (cellId: string, targetInput?: string) => void
  onSelectSource: (cellId: string) => void
  onSettingChange: (
    name: string,
    value: GenerationControlValue | undefined,
  ) => void
}

function allGenerationModes(action: NotebookGenerationAction): readonly GenerationInputMode[] {
  return action.inputContract.modes
}

function generationMode(draft: NotebookChatGenerationDraft): string {
  const inputs = draft.cell.inputs
  return inputs && typeof inputs.generationMode === 'string'
    ? inputs.generationMode
    : ''
}

function previewAssets(
  sources: readonly GenerationReviewSource[],
  preview: unknown,
): ReadonlyMap<string, ArtifactThumbAsset> {
  const assets = new Map<string, ArtifactThumbAsset>()
  for (const source of sources) {
    if (!source.asset) continue
    for (const reference of [
      source.cellId,
      `@${source.address}`,
      source.asset.artifactId,
      `@${source.asset.artifactId}`,
      source.asset.mediaUrl,
      source.asset.thumbnailUrl,
    ]) {
      if (reference) assets.set(reference, source.asset)
    }
  }
  for (const placeholder of providerPayloadPreviewMentions(preview).urlPlaceholders) {
    const asset = assets.get(placeholder.reference)
    if (asset) assets.set(placeholder.url, asset)
  }
  return assets
}

function SourceCard({
  badge,
  busy,
  onClick,
  source,
  title,
}: {
  badge: string
  busy: boolean
  onClick: () => void
  source: GenerationReviewSource
  title: string
}) {
  return (
    <button
      type="button"
      className="generation-review-source"
      disabled={busy}
      onClick={onClick}
      title={title}
    >
      <span className="generation-review-source-badge">{badge}</span>
      <span className="generation-review-source-preview">
        <MediaLibraryAssetPreview
          asset={source.asset ?? {
            type: source.type,
            mediaUrl: null,
            thumbnailUrl: null,
            duration: null,
          }}
          eager
        />
      </span>
      <span className="generation-review-source-copy">
        <strong>@{source.mention ?? source.address}</strong>
        <small>
          {source.mention ? `@${source.address} · ` : ''}
          {source.targetLabel ?? source.type.replaceAll('_', ' ')}
        </small>
      </span>
    </button>
  )
}

function GenerationSourceList({
  busy,
  sources,
  sourceOptions,
  onAddSource,
  onRemoveSource,
  onSelectSource,
}: Pick<GenerationBodyProps, 'busy' | 'sources' | 'sourceOptions' | 'onAddSource' | 'onRemoveSource' | 'onSelectSource'>) {
  const [showSourcePicker, setShowSourcePicker] = useState(false)
  return (
    <>
      <div className="generation-review-sources">
        {sources.map((source) => (
          <div className="generation-review-source-wrap" key={`${source.cellId}:${source.targetInput ?? ''}`}>
            <SourceCard
              badge="Input"
              busy={busy}
              source={source}
              title={`Select @${source.address} on the board`}
              onClick={() => onSelectSource(source.cellId)}
            />
            <button
              type="button"
              className="generation-review-source-remove"
              disabled={busy}
              aria-label={`Remove @${source.address} input`}
              title={`Remove @${source.address} input`}
              onClick={() => onRemoveSource(source.cellId, source.targetInput)}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        ))}
        {sources.length === 0 && (
          <div className="generation-review-text-input">
            <span>Input</span>
            <strong>Prompt only</strong>
            <small>No source media attached</small>
          </div>
        )}
        {sourceOptions.length > 0 && (
          <button
            type="button"
            className="generation-review-source-add"
            disabled={busy}
            aria-expanded={showSourcePicker}
            onClick={() => setShowSourcePicker((current) => !current)}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Add input</span>
          </button>
        )}
      </div>
      {showSourcePicker && sourceOptions.length > 0 && (
        <div
          className="generation-review-sources generation-review-source-options"
          aria-label="Available input cells"
        >
          {sourceOptions.map((option) => (
            <SourceCard
              key={`${option.cellId}:${option.targetInput ?? ''}`}
              badge="Add"
              busy={busy}
              source={option}
              title={`Add @${option.address} as ${option.targetLabel ?? 'input'}`}
              onClick={() => {
                onAddSource(option.cellId, option.targetInput)
                setShowSourcePicker(false)
              }}
            />
          ))}
        </div>
      )}
    </>
  )
}

function GenerationPayloadSection({
  artifactAssets,
  busy,
  estimateInPayload,
  json,
  preview,
  previewError,
  previewLoading,
  previewStale,
  sourceVisible,
  onRefreshPreview,
}: {
  artifactAssets: ReadonlyMap<string, ArtifactThumbAsset>
  busy: boolean
  estimateInPayload: boolean
  json: unknown
  preview: unknown
  previewError: string | null
  previewLoading: boolean
  previewStale: boolean
  sourceVisible: boolean
  onRefreshPreview: () => void
}) {
  const [open, setOpen] = useState(false)
  const jsonId = useId()
  const label = sourceVisible ? 'MCP payload' : 'Payload'
  return (
    <section
      className="dock-section generation-review-source-section"
      aria-label={label}
      data-open={open ? 'true' : undefined}
    >
      <div className="dock-section-heading">
        <span>{label}</span>
        <button
          type="button"
          className="generation-review-payload-toggle"
          aria-expanded={open}
          aria-controls={jsonId}
          onClick={() => setOpen((current) => !current)}
        >
          <ChevronRight size={14} aria-hidden="true" />
          {label}
        </button>
        {estimateInPayload && (
          <GenerationEstimate
            preview={preview}
            loading={previewLoading}
            stale={previewStale}
            error={previewError}
            placement="payload"
          />
        )}
        {(previewStale || previewLoading) && <small className="generation-review-json-stale" role="status">Updating…</small>}
        {previewError && <button
          type="button"
          className="generation-review-retry"
          disabled={busy || previewLoading}
          onClick={onRefreshPreview}
        >
          <RefreshCw size={13} aria-hidden="true" />
          Retry preview
        </button>}
      </div>
      <div id={jsonId} className="generation-review-json" tabIndex={0} aria-label={sourceVisible ? 'MCP payload preview' : 'Generation payload preview'} aria-busy={previewLoading}>
        {previewLoading ? (
          <div className="generation-review-json-status">
            <SkeletonCodeLines lines={4} label="Loading preview…" />
          </div>
        ) : previewError ? (
          <span className="generation-review-json-status generation-review-json-error" role="alert">
            {previewError}
          </span>
        ) : (
          <RichJson
            value={json}
            ariaLabel={sourceVisible ? 'MCP payload JSON' : 'Generation payload JSON'}
            artifactAssets={artifactAssets}
            mediaDisplay={sourceVisible ? 'preview' : 'url-preview'}
          />
        )}
      </div>
    </section>
  )
}

export function GenerationBody({
  actions,
  busy,
  draft,
  modes,
  preview,
  previewError,
  previewLoading,
  previewStale,
  sources,
  sourceOptions,
  voiceCatalog,
  promptEditor,
  promptHistory,
  inputFooter,
  compatibleModeIds,
  isActionCompatible,
  siblingModes = allGenerationModes,
  sourceVisible = false,
  notebookId = '',
  doltArtifactAssets,
  slotEditor,
  estimateInPayload = true,
  onActionChange,
  onRememberProvider,
  onAddSource,
  onModeChange,
  onPromptChange,
  onRefreshPreview,
  onRemoveSource,
  onSelectSource,
  onSettingChange,
}: GenerationBodyProps) {
  const promptLayerRef = useRef<HTMLDivElement>(null)
  const tokenSources = promptTokenSources(slotEditor)
  const frontierType = generationFrontierType(draft.cell.type, generationMode(draft), draft.action.operation, sources)
  const pickerActions = actions.some((action) => action.id === draft.action.id) ? actions : [draft.action, ...actions]
  const providerOptions = generationProviderFilterOptions(pickerActions, { compatible: isActionCompatible })
  const modelGroups = generationModelGroupsForProvider(pickerActions, draft.action.provider, {
    frontierType,
    compatible: isActionCompatible,
    selectedId: draft.action.id,
  })
  const typeOptions = generationTypeOptions(pickerActions, draft.action, (action) =>
    action.id === draft.action.id ? modes : siblingModes(action))
  const currentType = typeOptions.find((option) => option.action.id === draft.action.id && option.modeId === generationMode(draft))
    ?? typeOptions.find((option) => option.action.id === draft.action.id)
  const changeProvider = (provider: string) => {
    const next = actionForProvider(pickerActions, provider, {
      frontierType,
      compatible: isActionCompatible,
      currentFamilyId: draft.action.family.id,
      ...(draft.action.variant ? { currentVariant: draft.action.variant } : {}),
    })
    if (!next) return
    onActionChange(next.id)
    onRememberProvider?.(next.family.id, next.provider)
  }
  const changeType = (value: string) => {
    const option = typeOptions.find((candidate) => candidate.value === value)
    if (!option) return
    if (option.action.id === draft.action.id) onModeChange(option.modeId)
    else onActionChange(option.action.id, option.modeId)
  }
  const settings = notebookChatGenerationSettings(draft)
  const frameAspectRatio = modelFrameAspectRatio(draft.action.model, draft.cell.inputs ?? {})
  const previewPlayer = useVoicePreviewPlayer()
  const ensureVoiceCatalog = () => {
    if (!voiceCatalog) return
    void voiceCatalog.ensureLoaded().catch(() => undefined)
  }
  const refreshVoiceCatalog = () => {
    if (!voiceCatalog) return
    void voiceCatalog.refresh().catch(() => undefined)
  }
  const voiceControl = draft.cell.type === 'generate_audio'
    ? draft.action.controls.find((control) => control.name === 'voice_id')
    : undefined
  const voiceOptions = voiceControl ? voiceCatalog?.voices ?? [] : []
  const showVoicePicker = voiceOptions.length > 0
  const selectedVoiceId = typeof settings.voice_id === 'string'
    ? settings.voice_id
    : ''
  const insertVideo = isInsertVideoModel(draft.action.model)
  const activeMode = draft.cell.inputs?.generationMode ?? draft.cell.inputs?.mode
  const seedanceNote = seedanceModeDescription(draft.action.model, activeMode)
  const fixedOptions = fixedModeOptions(draft.action.model, activeMode)
  const omittedOptions = omittedModeOptions(draft.action.model, activeMode)
  const visibleControls = controlsForMode(draft.action.model, activeMode, draft.action.controls)
    .filter((control) => !control.hidden)
    .filter((control) => !fixedOptions || !Object.hasOwn(fixedOptions, control.name))
    .filter((control) => !omittedOptions?.includes(control.name))
    .filter((control) => !insertVideo || !['start_time', 'resume_time', 'duration'].includes(control.name))
  const generalControls = showVoicePicker
    ? visibleControls.filter((control) => control.name !== 'voice_id')
    : visibleControls
  const fieldControls = generalControls.filter((control) => control.kind !== 'boolean')
  const toggleControls = generalControls.filter((control) => control.kind === 'boolean')
  const previewValue = recordValue(preview)
  const artifactAssets = previewAssets(sources, preview)
  const promptLeaks = previewStale ? [] : providerPayloadPreviewMentions(preview).promptLeaks
  const previewJson = previewValue ?? {
    status: 'unresolved_draft',
    message: 'The server preview has not resolved this draft yet.',
    payload: null,
    draft: {
      tool: draft.action.tool,
      provider: draft.action.provider,
      model: draft.action.model,
      prompt: draft.cell.prompt,
      inputs: draft.cell.inputs ?? {},
    },
  }
  const doltColumnCount = sourceVisible
    ? doltCellRows(notebookId, draft.cell).length
    : 0
  return (
    <div className="confirm-generation" data-view={sourceVisible ? 'source' : 'form'} data-inputs={slotEditor ? 'slots' : undefined}>
      <section className="dock-section generation-review-input-section" aria-label="Inputs">
        <span className="dock-section-label">Inputs</span>
        {slotEditor && <small className="generation-review-input-hint">drag from the board or tap +</small>}
        {slotEditor ? (
          <GenerationInputSlots busy={busy} editor={slotEditor} onSelectSource={onSelectSource} />
        ) : (
          <GenerationSourceList
            busy={busy}
            sources={sources}
            sourceOptions={sourceOptions}
            onAddSource={onAddSource}
            onRemoveSource={onRemoveSource}
            onSelectSource={onSelectSource}
          />
        )}
        {inputFooter}
      </section>

      <div className="dock-section generation-review-editor" hidden={sourceVisible === true}>
        <section className="generation-review-model-section" aria-label="Model">
          <label>
            <span className="dock-section-label">Provider</span>
            <select
              aria-label="Generation provider"
              value={draft.action.provider}
              disabled={busy || providerOptions.length <= 1}
              onChange={(event) => changeProvider(event.target.value)}
            >
              {providerOptions.map(({ provider, label, available, compatible }) => (
                <option key={provider} value={provider} disabled={!available && provider !== draft.action.provider}>
                  {[label, available ? null : 'not configured', compatible ? null : 'incompatible'].filter(Boolean).join(' · ')}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="dock-section-label">Model</span>
            <select
              aria-label="Generation model"
              value={draft.action.id}
              disabled={busy || pickerActions.length === 0}
              onChange={(event) => onActionChange(event.target.value)}
            >
              {modelGroups.map(group => (
                <optgroup key={group.label} label={group.label}>
                  {group.rows.map(({ key, action, label, ranking, available, compatible }) => (
                    <option key={key} value={action.id} disabled={!available}>
                      {[ranking ? `#${ranking.rank}` : null, label, ranking ? `Elo ${ranking.elo}` : null, action.retired ? 'no longer available' : compatible ? null : 'incompatible'].filter(Boolean).join(' · ')}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          {typeOptions.length > 1 && (
            <label>
              <span className="dock-section-label">Type</span>
              <select
                aria-label="Generation type"
                value={currentType?.value ?? ''}
                disabled={busy}
                onChange={(event) => changeType(event.target.value)}
              >
                {typeOptions.map((option) => (
                  <option key={option.value} value={option.value} data-action={option.action.id}>
                    {generationModeLabel(option.value)}
                    {compatibleModeIds && option.action.id === draft.action.id && !compatibleModeIds.has(option.modeId) ? ' · check inputs' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
        </section>

        {insertVideo && <InsertVideoEditor sources={sources} settings={settings} controls={draft.action.controls} busy={busy} onChange={onSettingChange} />}

        <section className="generation-review-settings-section" aria-label="Settings">
          {draft.action.prompt === null && <p className="muted">This model uses the connected media and settings. No prompt is needed.</p>}
          {seedanceNote && <p className="muted">{seedanceNote}</p>}
          {isH3ReframeModel(draft.action.model) && <p className="muted">{H3_REFRAME_DESCRIPTION}</p>}
          {frameAspectRatio && <p className="muted">{FRAME_ASPECT_DESCRIPTION}</p>}
          <div className="generation-review-settings">
            {fieldControls.map((control) => (
              <GenerationControlField
                key={control.name}
                control={control}
                settings={settings}
                busy={busy || (control.name === 'aspect_ratio' && Boolean(frameAspectRatio))}
                toggleClassName="generation-review-toggle"
                onFocus={control.name === 'voice_id'
                  ? ensureVoiceCatalog
                  : undefined}
                onChange={(value) => onSettingChange(control.name, value)}
              />
            ))}
            {generalControls.length === 0 && (
              <span className="generation-review-defaults">Provider defaults</span>
            )}
          </div>
          {toggleControls.length > 0 && (
            <div className="generation-review-toggles">
              {toggleControls.map((control) => (
                <GenerationControlField
                  key={control.name}
                  control={control}
                  settings={settings}
                  busy={busy}
                  toggleClassName="generation-review-toggle"
                  onChange={(value) => onSettingChange(control.name, value)}
                />
              ))}
            </div>
          )}
        </section>

        {voiceControl && voiceCatalog && (
          <section className="generation-review-voice-section" aria-label="Voice">
            <span className="dock-section-label">Voice</span>
            {showVoicePicker && (
              <div
                className="generation-review-voices"
                role="listbox"
                aria-label="ElevenLabs voices"
                data-testid="generation-review-voices"
              >
                <VoiceOptionList
                  voices={voiceOptions}
                  selectedVoiceId={selectedVoiceId}
                  playingVoiceId={previewPlayer.playingVoiceId}
                  disabled={busy}
                  onSelect={(voiceId) => {
                    persistSpeakVoiceId(voiceId)
                    onSettingChange('voice_id', voiceId)
                  }}
                  onTogglePreview={previewPlayer.toggle}
                />
              </div>
            )}
            {voiceCatalog.loading && voiceOptions.length === 0 && (
              <small className="vb-inline-status">
                <BusyIndicator size={12} />
                Loading voices…
              </small>
            )}
            {voiceCatalog.error && (
              <small role="alert">{voiceCatalog.error}</small>
            )}
            <button
              type="button"
              className="dock-button"
              disabled={busy || voiceCatalog.loading}
              onClick={refreshVoiceCatalog}
            >
              {voiceCatalog.loading
                ? 'Loading voices…'
                : voiceCatalog.error
                  ? 'Retry voices'
                  : showVoicePicker ? 'Refresh voices' : 'Load voices'}
            </button>
            {voiceCatalog?.warning && <small>{voiceCatalog.warning}</small>}
          </section>
        )}

        {draft.action.prompt !== null && <section className="generation-review-prompt-section" aria-label="Prompt">
          {promptEditor ?? <div className="generation-review-prompt-field">
            <div className="dock-section-heading">
              <span>Prompt</span>
              {promptHistory && <PromptHistoryControls history={promptHistory} disabled={busy} />}
            </div>
            <div className="prompt-token-field">
              <PromptTokenLayer layerRef={promptLayerRef} prompt={draft.cell.prompt ?? ''} sources={tokenSources} />
              <textarea
                rows={3}
                aria-label="Prompt"
                value={draft.cell.prompt ?? ''}
                aria-invalid={promptLeaks.length > 0}
                disabled={busy}
                onChange={(event) => onPromptChange(event.target.value)}
                onScroll={(event) => syncPromptTokenLayer(promptLayerRef.current, event)}
                onKeyDown={(event) => {
                  promptHistory?.handlePromptKeyDown(event)
                }}
              />
            </div>
          </div>}
          {promptLeaks.length > 0 && (
            <div className="generation-review-reference-errors" role="alert">
              {promptLeaks.map((leak) => (
                <span key={`${leak.token}:${leak.code}`} title={leak.message}>
                  <CircleAlert size={14} aria-hidden="true" />
                  <code>{leak.token}</code>
                  {leak.message}
                </span>
              ))}
            </div>
          )}
        </section>}
      </div>

      {sourceVisible && (
        <section className="dock-section generation-review-dolt-section" aria-label="Dolt source">
          <div className="dock-section-heading">
            <span>Dolt source</span>
            <strong>cells · {doltColumnCount} columns</strong>
          </div>
          <div className="generation-review-dolt" tabIndex={0} aria-label="Dolt source preview">
            <DoltCellSource
              notebookId={notebookId}
              cell={draft.cell}
              artifactAssets={doltArtifactAssets ?? emptyDoltArtifactAssets}
              heading={false}
            />
          </div>
        </section>
      )}

      <GenerationPayloadSection
        artifactAssets={artifactAssets}
        busy={busy}
        estimateInPayload={estimateInPayload}
        json={sourceVisible ? previewJson : previewValue?.payload ?? null}
        preview={preview}
        previewError={previewError}
        previewLoading={previewLoading}
        previewStale={previewStale}
        sourceVisible={sourceVisible}
        onRefreshPreview={onRefreshPreview}
      />
    </div>
  )
}
