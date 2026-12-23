import { insertVideoReviewError } from '@/videobook/insert-video-review'
import {
  ArrowRight,
  Ban,
  Check,
  ChevronDown,
  CircleAlert,
  CircleX,
  Copy,
  ExternalLink,
  History,
  Layers2,
  Maximize2,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  X,
} from 'lucide-react'
import {
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { useGenerationPreviewRefresh } from '@/videobook/useGenerationPreviewRefresh'
import type { MediaFullscreenMode } from '@/videobook/image-editor-copy'
import type { CSSProperties, FormEvent, RefObject } from 'react'
import type {
  GenerationStatus,
  NotebookCell,
  NotebookCellExecution,
  NotebookEdge,
} from 'videobook-engine'
import { ArtifactThumb } from './ArtifactThumb'
import { BusyIndicator } from './BusyIndicator'
import { SkeletonCodeLines, SkeletonRows } from './LoadingSkeleton'
import type { FailedDownload } from '../../../server/src/download-recovery'
import { mediaFileAccept } from '@/videobook/notebook-media-drop'
import { CellWaveform, CellWaveformSkeleton } from './CellWaveform'
import { MediaLibraryAssetPreview } from './MediaLibraryAssetPreview'
import type { ElevenLabsVoicesState } from '@/videobook/use-elevenlabs-voices'
import {
  notebookGridAddress,
  notebookGridTag,
} from 'videobook-engine/notebook-grid'
import { DoltCellSource } from './DoltCellSource'
import {
  GeneratingRunColumns,
  type GeneratingRunFacts,
  type InspectGenerationRequest,
} from './GeneratingRunDetails'
import { GenerationHarActions, type DownloadGenerationHar } from './GenerationHarActions'
import type { GenerationHarStatus } from '@/videobook/generation-request-inspection'
import { useElapsedSeconds } from '@/videobook/use-elapsed-seconds'
import {
  formatMediaTime,
  notebookAnalysisLlmExchanges,
  notebookCellActionPresentation,
  notebookCellInspectorActionLabel,
  notebookCellIsActiveStatus,
  notebookOutputVersionArtifactIds,
  type NotebookAnalysisInfo,
  type NotebookAnalysisLlmExchange,
  type NotebookAnalysisResponseFormat,
  type NotebookAudioInfo,
} from '@/videobook/notebook-cell-presentation'
import {
  mediaDockAspect,
  mediaDockFacts,
  mediaDockKind,
  mediaDockKindLabel,
  type MediaDockKind,
} from '@/videobook/media-dock'
import {
  mediaCellGenerationState,
  mediaGenerationProducer,
  type MediaCellGenerationState,
} from '@/videobook/media-cell-generation-state'
import type { NotebookRunJobView } from '@/videobook/notebook-run-watch'
import {
  persistAndRunNotebookCell,
  type NotebookCellUpdate,
} from '@/videobook/notebook-cell-actions'
import {
  generationInputMentionRows,
  mentionMenuRows,
  type AssetMentionCandidate,
} from '@/videobook/mention-suggestions'
import { generationInputMentions, remapGenerationInputPrompt } from '../../../server/src/generation-input-mentions'
import { cellInputParams } from '../../../server/src/generation-input-params'
import {
  applySlotEdit,
  remapSlotPrompt,
  slotConnectionsEqual,
  slotLayout,
  slotLayoutConnections,
  slotLegacySettingNames,
  slotSourceKinds,
  type SlotConnection,
  type SlotEdit,
  type SlotLayoutContext,
} from '@/videobook/generation-slot-layout'
import type { GenerationSlotEditor } from '@/components/videobook/GenerationInputSlots'
import { PromptTokenLayer } from '@/components/videobook/PromptTokens'
import { promptTokenSources, syncPromptTokenLayer } from '@/videobook/prompt-tokens'
import { generationModeInputError } from '../../../server/src/generation-input-policy'
import { generationModeInputTarget } from '../../../server/src/generation-input-targets'
import { controlsForMode } from '../../../server/src/media/mode-options'
import { stickySettingsFor, stickySettingsFrom, type StickySettings } from '../../../server/src/media/preferred-defaults'
import {
  generationEstimateView,
  providerPayloadPreviewMentions,
} from '@/videobook/provider-payload-preview'
import {
  abbreviateGenerationPhrases,
  compatibleGenerationActions,
  compatibleGenerationModes,
  effectiveGenerationSettings,
  generationSettingsWithDefaults,
  generationSettingsError,
  generationActionForSelection,
  generationActionIsCompatible,
  generationConnectedInputs,
  generationInputAttachments,
  generationModeIsCompatible,
  generationSelectionForAction,
  initialGenerationSelection,
  initialGenerationMode,
  rememberedGenerationModel,
  type GenerationControl,
  type GenerationControlValue,
  type GenerationInputAttachment,
  type GenerationPreviewDraft,
  type GenerationModelMemory,
  type GenerationSelection,
  type NotebookGenerationAction,
} from '@/videobook/notebook-generation-actions'
import { isNotebookGenerationCellType } from '@/videobook/notebook-cell-types'
import {
  cellFormDraftFields,
  rebaseCellFormDraft,
  sameCellFormDraft,
  type CellFormDraft,
  type CellFormSync,
} from '@/videobook/cell-form-draft'
import { GenerationBody, type GenerationReviewSource } from './confirm/bodies/GenerationBody'
import { ProviderTaskLink } from './ProviderTaskLink'
import { CellUsageCost } from './CellUsageCost'
import {
  GenerationMadeWith,
  GenerationProducerLink,
  type LoadCellGenerations,
} from './GenerationMadeWith'
import type { ProviderTaskStatus } from '../../../server/src/provider-status-link'
import { useConfirmSheetKeys } from './confirm/useConfirmSheetKeys'
import { useConfirmSheetCompact } from './confirm/useConfirmSheetChrome'
import { ComposerDockContext } from './composer-dock-context'
import type { GenerationCellPreview } from '@/videobook/use-generation-cell-preview'
import { NotebookMediaMetadata } from './NotebookMediaMetadata'
import { PublishedPostInspectorDetails } from './PublishedPostChrome'
import { MediaInsightsPanel } from './MediaInsightsPanel'
import { MediaDockActions, type MediaDockGraphicsAction, type MediaDockTranscribeAction } from './MediaDockActions'
import { SplicePreview, type SplicePreviewClip } from './SplicePreview'
import { SplitCellPoints, SplitCellRange } from './SplitCellRange'
import { useSplicePreview } from '@/videobook/use-splice-preview'
import { AssetTagEditor } from './AssetTagEditor'
import { useAssetTags } from '@/videobook/use-asset-tags'
import type { AssetTags } from '@/videobook/asset-tags'
import type { TagEdit } from '@/videobook/asset-tag-editing'
import {
  idleMediaInsightWork,
  mediaCellHasSpokenAudio,
  type MediaInsightWork,
  type MediaTranscriptSources,
  type MediaVisionAnalysis,
  type TranscriptSidecarSource,
} from '@/videobook/media-insights'
import {
  notebookConnectionEdges,
  notebookCyclicInputMentionValues,
} from '@/videobook/notebook-graph'
import { RichJson } from './RichJson'
import {
  analysisClipCell,
  analysisLongestShot,
  formatShotSeconds,
  type AnalysisShotDuration,
} from '@/videobook/analysis-dock'
import {
  AutocompleteDropdown,
  type AutocompleteItem,
} from '@/components/ui/AutocompleteDropdown'
import { PromptHistoryControls } from './PromptHistoryControls'
import { usePromptHistory } from '@/videobook/use-prompt-history'
import { generationPromptSurface } from '../../../server/src/prompt-surfaces'
import { dockCellStatus } from '@/videobook/dock-chrome'
import './ExecutableCellInspector.css'
import './MediaCellInspector.css'
import './AnalysisCellInspector.css'

const actionCellTypes = new Set<NotebookCell['type']>([
  'extract_audio',
  'split_video',
  'prompt',
  'analyze',
  'concat',
  'splice',
])

function isActionCellType(
  type: NotebookCell['type'],
): boolean {
  return actionCellTypes.has(type)
}

function draftNumber(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? String(value)
    : '0'
}

function persistedGenerationSettings(
  cell: NotebookCell,
  controls: readonly GenerationControl[] = [],
): Record<string, GenerationControlValue> {
  const value = cell.inputs?.generationSettings
  const nested = !value || typeof value !== 'object' || Array.isArray(value)
    ? {}
    : Object.fromEntries(Object.entries(value).filter((entry): entry is [
        string,
        GenerationControlValue,
      ] => {
        const setting = entry[1]
        return typeof setting === 'string'
          || typeof setting === 'number'
          || typeof setting === 'boolean'
      }))
  const legacy = Object.fromEntries(controls.flatMap((control) => {
    const setting = cell.inputs?.[control.name]
    return typeof setting === 'string'
      || typeof setting === 'number'
      || typeof setting === 'boolean'
      ? [[control.name, setting] as const]
      : []
  }))
  return { ...legacy, ...nested }
}

function persistedCellFormDraft(
  cell: NotebookCell,
  controls: readonly GenerationControl[] = [],
): CellFormDraft {
  const configuredFrameMode = cell.inputs?.frameMode
  return {
    prompt: cell.prompt ?? '',
    provider: cell.provider ?? '',
    model: cell.model ?? '',
    operation: cell.operation ?? '',
    tool: cell.tool ?? '',
    startSeconds: draftNumber(cell.inputs?.startSeconds),
    endSeconds: draftNumber(cell.inputs?.endSeconds),
    overlap: draftNumber(cell.inputs?.overlap),
    frameMode: configuredFrameMode === 'time' || configuredFrameMode === 'last'
      ? configuredFrameMode
      : 'first',
    timestampSeconds: draftNumber(cell.inputs?.timestampSeconds),
    generationMode: typeof cell.inputs?.generationMode === 'string'
      ? cell.inputs.generationMode
      : '',
    generationSettings: persistedGenerationSettings(cell, controls),
  }
}

function cellFormDraft(
  cell: NotebookCell,
  actions: readonly NotebookGenerationAction[],
  inputs: Parameters<typeof initialGenerationSelection>[2] = [],
  rememberedModel?: string,
): CellFormDraft {
  const selection = initialGenerationSelection(cell, actions, inputs, rememberedModel)
  if (!selection || !isNotebookGenerationCellType(cell.type)) {
    return persistedCellFormDraft(cell)
  }
  const action = generationActionForSelection(actions, cell.type, selection)
  const draft = persistedCellFormDraft(cell, action?.controls)
  return {
    ...draft,
    ...selection,
    generationMode: action ? initialGenerationMode(action, inputs, draft.generationMode) : draft.generationMode,
  }
}

function openedCellFormDraft(
  cell: NotebookCell,
  cells: readonly NotebookCell[],
  edges: readonly NotebookEdge[],
  actions: readonly NotebookGenerationAction[],
  rememberedModel?: string,
): CellFormDraft {
  const initial = cellFormDraft(cell, actions, generationConnectedInputs(cell.id, cells, edges), rememberedModel)
  if (!isNotebookGenerationCellType(cell.type) || initial.generationMode !== 'r2v') return initial
  return {
    ...initial,
    prompt: remapGenerationInputPrompt(initial.prompt,
      generationInputMentions(cell.id, cells, edges, 'i2v'),
      generationInputMentions(cell.id, cells, edges, initial.generationMode)),
  }
}

function cellFormIsDirty(
  cell: NotebookCell,
  draft: CellFormDraft,
  controls: readonly GenerationControl[] = [],
): boolean {
  const persisted = persistedCellFormDraft(cell, controls)
  return cellFormDraftFields.some((field) => draft[field] !== persisted[field])
    || JSON.stringify(draft.generationSettings)
      !== JSON.stringify(persisted.generationSettings)
}

function validTimingValue(value: string): boolean {
  if (!value.trim()) return false
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0
}

function cellFormIsValid(cell: NotebookCell, draft: CellFormDraft): boolean {
  if (isNotebookGenerationCellType(cell.type)) {
    return Boolean(
      draft.provider.trim()
      && draft.model.trim()
      && draft.operation.trim()
      && draft.tool.trim(),
    )
  }
  if (cell.type === 'split_video') {
    return validTimingValue(draft.startSeconds)
      && validTimingValue(draft.endSeconds)
  }
  if (cell.type === 'splice' && draft.operation === 'splice_video') {
    return validTimingValue(draft.overlap)
  }
  return true
}

function generationInputsForDraft(
  cell: NotebookCell,
  draft: CellFormDraft,
  controls: readonly GenerationControl[] = [],
): Record<string, unknown> {
  const inputs = { ...(cell.inputs ?? {}) }
  delete inputs.generationMode
  delete inputs.generationSettings
  for (const control of controls) delete inputs[control.name]
  return {
    ...inputs,
    ...(draft.generationMode
      ? { generationMode: draft.generationMode }
      : {}),
    ...(Object.keys(draft.generationSettings).length > 0
      ? { generationSettings: draft.generationSettings }
      : {}),
  }
}

function cellFormPatch(
  cell: NotebookCell,
  draft: CellFormDraft,
  controls: readonly GenerationControl[] = [],
  controlsToClear: readonly GenerationControl[] = controls,
): Record<string, unknown> {
  const persisted = persistedCellFormDraft(cell, controls)
  const patch: Record<string, unknown> = {}
  if (draft.prompt !== persisted.prompt) patch.prompt = draft.prompt
  if (!isActionCellType(cell.type)) {
    if (draft.provider !== persisted.provider) {
      patch.provider = draft.provider || undefined
    }
    if (draft.model !== persisted.model) patch.model = draft.model || undefined
    if (draft.operation !== persisted.operation) {
      patch.operation = draft.operation || undefined
    }
    if (draft.tool !== persisted.tool) patch.tool = draft.tool || undefined
  }
  if (
    isNotebookGenerationCellType(cell.type)
    && (
      draft.generationMode !== persisted.generationMode
      || JSON.stringify(draft.generationSettings)
        !== JSON.stringify(persisted.generationSettings)
    )
  ) {
    patch.inputs = generationInputsForDraft(cell, draft, controlsToClear)
  }
  if (
    cell.type === 'split_video'
    && (
      draft.startSeconds !== persisted.startSeconds
      || draft.endSeconds !== persisted.endSeconds
    )
  ) {
    patch.inputs = {
      ...(cell.inputs ?? {}),
      startSeconds: Number(draft.startSeconds),
      endSeconds: Number(draft.endSeconds),
    }
  }
  if (
    cell.type === 'splice'
    && draft.operation === 'splice_video'
    && draft.overlap !== persisted.overlap
  ) {
    patch.inputs = {
      ...(cell.inputs ?? {}),
      overlap: Number(draft.overlap),
    }
  }
  return patch
}

export type NotebookCellInspectorAsset = {
  artifactId: string
  id: string
  objectHash?: string | null
  type: string
  mediaUrl: string | null
  failedDownload?: FailedDownload
  thumbnailUrl: string | null
  width: number | null
  height: number | null
  duration: number | null
  audioInfo: NotebookAudioInfo | null
  /** Peaks for an audio poster; null before `extract_waveform` has run. */
  waveform?: number[] | null
  analysisInfo?: NotebookAnalysisInfo | null
  transcript?: MediaTranscriptSources | null
  visionAnalysis?: MediaVisionAnalysis | null
  tags?: AssetTags | null
}

type CellGenerationTransition = {
  status: GenerationStatus
  commitHash: string
  commitDate: string
}

export type CellGenerationAttempt = {
  providerTask?: ProviderTaskStatus | null
  attemptId: string
  status: GenerationStatus
  runId: string | null
  tool: string
  provider: string | null
  model: string | null
  prompt: string | null
  resolvedPrompt: string | null
  artifactId: string | null
  providerArtifactId: string | null
  error: string | null
  mediaUrl: string | null
  thumbnailUrl: string | null
  payloadAvailable: boolean
  payload?: unknown
  commandPlan: unknown
  transitions: readonly CellGenerationTransition[]
  har?: GenerationHarStatus | null
  createdAt: number
  updatedAt: number
}

export type CellAssetRevision = {
  hash: string
  message: string
  date: string
  author?: string
  operation?: string
}

type NotebookCellInspectorProps = {
  headerActionHost?: HTMLElement | null
  notebookId: string
  bookId: string
  assetTools?: (
    tool: string,
    args: Record<string, unknown>,
    options?: { background?: boolean },
  ) => Promise<unknown>
  cell: NotebookCell
  cells: NotebookCell[]
  edges: NotebookEdge[]
  asset: NotebookCellInspectorAsset | undefined
  cellAssets?: ReadonlyMap<string, NotebookCellInspectorAsset>
  versionAssets?: readonly NotebookCellInspectorAsset[]
  status: string
  error: string | null
  busy: boolean
  deleting: boolean
  /** Cell ids with an accepted-but-unstarted run; drives generating docks. */
  queuedCellIds?: ReadonlySet<string>
  /** Live run error messages by cell id; drives failed generation docks. */
  runErrors?: Readonly<Record<string, string>>
  /** Persistent job snapshot, already narrowed for run watching. */
  jobs?: readonly NotebookRunJobView[]
  /** Cancel a queued or running job by its numeric id, when available. */
  onCancelJob?: (jobId: number) => void
  onRetryDownload?: (jobId: number, useChromeProfile?: boolean) => void
  onUseSavedVideo?: (file: File) => void
  sourceVisible: boolean
  historyVisible?: boolean
  generationsVisible?: boolean
  generationActions?: readonly NotebookGenerationAction[]
  generationSettingsMemory?: StickySettings
  onRememberProvider?: (familyId: string, provider: string) => void
  generationModelMemory?: GenerationModelMemory
  mentionAssets?: readonly AssetMentionCandidate[]
  voiceCatalog?: ElevenLabsVoicesState
  /** Transcribe / analyze progress, keyed by artifact id. */
  mediaInsightWork?: Readonly<Record<string, MediaInsightWork>>
  onUpdate: NotebookCellUpdate
  onSetInput: (targetInput: string, sourceCellId: string | null) => Promise<void>
  onSetInputs?: (connections: readonly SlotConnection[], model?: string) => Promise<string | null>
  onRun: (cellId: string) => Promise<unknown>
  onDelete: () => Promise<void>
  onTranscribeAsset?: (artifactId: string) => void
  onDubsQueued?: () => Promise<unknown>
  onOpenGraphics?: (artifactId: string) => void
  onLoadTranscriptJson?: (
    artifactId: string,
    source: TranscriptSidecarSource,
  ) => Promise<{ text: string; file: string }>
  onDownloadTranscriptSrt?: (artifactId: string) => void
  onOpenFullscreen: (asset: NotebookCellInspectorAsset, mode?: MediaFullscreenMode) => void
  initialGenerationPreview?: GenerationCellPreview
  onSelectSource?: (cellId: string) => void
  onFocusInput?: (cellId: string) => void
  onPreviewPayload?: (
    cellId: string,
    draft: GenerationPreviewDraft,
  ) => Promise<unknown>
  onLoadGenerationPayload?: (assetId: string) => Promise<unknown>
  /** Reads the provider request and pending task behind an in-flight run. */
  onInspectGenerationRequest?: InspectGenerationRequest
  onDownloadGenerationHar?: DownloadGenerationHar
  onOpenSettings?: () => void
  /** Reads a cell's recorded generation attempts, for the run behind an output. */
  onLoadCellGenerations?: LoadCellGenerations
  generations?: {
    attempts: readonly CellGenerationAttempt[]
    currentExecution: NotebookCellExecution | null
    loading: boolean
    error: string | null
  }
  history?: {
    revisions: readonly CellAssetRevision[]
    loading: boolean
    error: string | null
  }
}

function defaultInputNames(cell: NotebookCell): string[] {
  if (cell.type === 'extract_audio') return ['video']
  if (cell.type === 'split_video') return ['video', 'analysis']
  if (cell.type === 'analysis') return ['result']
  if (cell.type === 'image') return ['media', 'segment']
  if (cell.type === 'audio' || cell.type === 'video') return ['media']
  return []
}

function cellInputNames(cell: NotebookCell, edges: NotebookEdge[]): string[] {
  const connected = edges
    .filter((edge) => edge.target === cell.id)
    .map((edge) => edge.targetInput)
  return [...new Set([...defaultInputNames(cell), ...connected])]
}

function isVideoProducingSource(cell: NotebookCell): boolean {
  return cell.type === 'video'
    || cell.type === 'generate_video'
    || cell.type === 'concat'
    || cell.type === 'splice'
}

function inspectorInputRowVisible(
  connected: boolean,
  compatibleCandidateCount: number,
): boolean {
  return connected || compatibleCandidateCount > 0
}

function positionOpenSourcePicker(details: HTMLDetailsElement): void {
  details.classList.remove('inspector-source-picker-above')
  if (!details.open) return
  const summary = details.querySelector('summary')
  summary?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  const options = details.querySelector<HTMLElement>('.inspector-source-picker-options')
  const container = details.closest<HTMLElement>('.inspector-media-content')
    ?? details.closest<HTMLElement>('.inspector-analysis-body')
    ?? details.closest<HTMLElement>('.inspector-body')
  if (!options || !container) return
  const containerRect = container.getBoundingClientRect()
  const summaryRect = (summary ?? details).getBoundingClientRect()
  const spaceBelow = containerRect.bottom - summaryRect.bottom
  const spaceAbove = summaryRect.top - containerRect.top
  const needed = Math.min(252, options.scrollHeight || 160)
  if (spaceBelow < needed && spaceAbove > spaceBelow) {
    details.classList.add('inspector-source-picker-above')
  }
}

function compatibleSource(
  target: NotebookCell,
  targetInput: string,
  source: NotebookCell,
): boolean {
  if (source.id === target.id) return false
  if (target.type === 'analysis') {
    return targetInput === 'result' && source.type === 'analyze'
  }
  if (target.type === 'extract_audio') {
    return targetInput === 'video' && isVideoProducingSource(source)
  }
  if (target.type === 'split_video') {
    if (targetInput === 'analysis') return source.type === 'analysis'
    if (targetInput === 'video') return isVideoProducingSource(source)
    return false
  }
  if (target.type === 'prompt' && targetInput === 'analysis') {
    return source.type === 'analysis'
  }
  if (target.type === 'audio' && targetInput === 'media') {
    return source.type === 'extract_audio' || source.type === 'generate_audio'
  }
  if (target.type === 'video' && targetInput === 'media') {
    return source.type === 'split_video'
  }
  if (target.type === 'image' && targetInput === 'media') {
    return source.type === 'generate_image'
  }
  if (target.type === 'image' && targetInput === 'segment') {
    return isVideoProducingSource(source)
  }
  return true
}

/** Video's preview action bar; an image carries its Edit on the picture. */
function CellMediaActions({
  address,
  onOpen,
}: {
  address: string
  onOpen: () => void
}) {
  return (
    <div
      className="inspector-media-actions"
      role="group"
      aria-label="Video preview actions"
    >
      <span className="inspector-media-action-slot">
        <button
          type="button"
          className="inspector-fullscreen-button"
          aria-label={`Open @${address} fullscreen`}
          title={`Open @${address} fullscreen`}
          onClick={onOpen}
        >
          <Maximize2 size={14} /><span>Fullscreen</span>
        </button>
      </span>
    </div>
  )
}

/**
 * The picture opens fullscreen; Edit sits on it beside the Full badge so the
 * image's actions stay on the image instead of across the dock. The badge
 * lets clicks fall through to the picture, so it stays a single tab stop.
 */
function InspectorImageOpen({
  address,
  previewUrl,
  onOpen,
  onEdit,
}: {
  address: string
  previewUrl: string
  onOpen: () => void
  onEdit: () => void
}) {
  return (
    <div className="inspector-cell-media-frame">
      <button
        type="button"
        className="inspector-cell-media-open"
        aria-label={`Open @${address} fullscreen`}
        onClick={onOpen}
      >
        <img key={previewUrl} src={previewUrl} alt={`@${address}`} />
      </button>
      <span className="inspector-cell-media-overlay">
        <button
          type="button"
          className="inspector-edit-button"
          aria-label={`Edit @${address} image`}
          title={`Edit @${address} image`}
          onClick={onEdit}
        >
          <Pencil size={13} />Edit
        </button>
        <span className="inspector-cell-media-zoom" aria-hidden="true">
          <Maximize2 size={13} />Full
        </span>
      </span>
    </div>
  )
}

/**
 * Audio's dock preview: the peaks the asset already carries, with the native
 * transport under them. The grid tile's play ring only starts and stops, so
 * scrubbing lives here — and the playhead the transport moves is drawn on the
 * same waveform the tile shows, rather than on a bare pill.
 */
function InspectorAudioStage({
  address,
  waveform,
  mediaUrl,
}: {
  address: string
  waveform: number[]
  mediaUrl: string
}) {
  const [progress, setProgress] = useState(0)

  return (
    <div className="inspector-audio-stage">
      <span className="inspector-audio-waveform">
        {waveform.length > 0
          ? <CellWaveform peaks={waveform} progress={progress} />
          : <CellWaveformSkeleton />}
      </span>
      <audio
        key={mediaUrl}
        src={mediaUrl}
        aria-label={`@${address} audio`}
        controls
        preload="metadata"
        onTimeUpdate={(event) => {
          const element = event.currentTarget
          setProgress(
            Number.isFinite(element.duration) && element.duration > 0
              ? Math.min(1, Math.max(0, element.currentTime / element.duration))
              : 0,
          )
        }}
        onEnded={() => setProgress(0)}
      />
    </div>
  )
}

function NotebookCellMedia({
  asset,
  address,
  allowFullscreen,
  overlayMetadata = true,
  videoActions = true,
  videoRef: providedVideoRef,
  onOpenFullscreen,
}: {
  asset: NotebookCellInspectorAsset
  address: string
  allowFullscreen: boolean
  overlayMetadata?: boolean
  videoActions?: boolean
  videoRef?: RefObject<HTMLVideoElement | null>
  onOpenFullscreen: (asset: NotebookCellInspectorAsset, mode?: MediaFullscreenMode) => void
}) {
  const ownVideoRef = useRef<HTMLVideoElement>(null)
  const videoRef = providedVideoRef ?? ownVideoRef
  const mediaUrl = asset.mediaUrl
  const previewUrl = asset.thumbnailUrl ?? mediaUrl
  const isVideo = asset.type === 'video' || asset.type === 'final'
  const isAudio = asset.type === 'audio'
  const isImage = asset.type === 'image'
  const canOpenFullscreen = allowFullscreen && (isImage || isVideo)
  const openFullscreen = (mode: MediaFullscreenMode = 'view') => {
    videoRef.current?.pause()
    onOpenFullscreen(asset, mode)
  }

  if (!previewUrl) return null

  return (
    <section
      className={`inspector-cell-preview${isAudio ? ' inspector-cell-preview-audio' : ''}`}
      aria-label="Cell output media"
    >
      <div className="inspector-cell-media">
        {isVideo && mediaUrl ? (
          <video
            ref={videoRef}
            key={mediaUrl}
            src={asset.thumbnailUrl ? mediaUrl : `${mediaUrl}#t=0.1`}
            poster={asset.thumbnailUrl ?? undefined}
            controls
            controlsList="nofullscreen nodownload noremoteplayback"
            disablePictureInPicture
            playsInline
            preload="metadata"
          />
        ) : isAudio && mediaUrl ? (
          <InspectorAudioStage
            address={address}
            waveform={asset.waveform ?? []}
            mediaUrl={mediaUrl}
          />
        ) : isImage && canOpenFullscreen ? (
          <InspectorImageOpen
            address={address}
            previewUrl={previewUrl}
            onOpen={() => openFullscreen('view')}
            onEdit={() => openFullscreen('edit')}
          />
        ) : (
          <img key={previewUrl} src={previewUrl} alt={`@${address}`} />
        )}
        {!isAudio && overlayMetadata && (
          <NotebookMediaMetadata
            className="inspector-cell-metadata"
            width={asset.width}
            height={asset.height}
            durationSeconds={isVideo ? asset.duration : null}
            fallbackLabel={asset.type.toUpperCase()}
          />
        )}
      </div>
      {videoActions && canOpenFullscreen && isVideo && (
        <CellMediaActions
          address={address}
          onOpen={() => openFullscreen('view')}
        />
      )}
    </section>
  )
}

function inspectorArtifactAssets(
  asset: NotebookCellInspectorAsset | undefined,
  cellAssets: ReadonlyMap<string, NotebookCellInspectorAsset> | undefined,
  versionAssets: readonly NotebookCellInspectorAsset[] | undefined,
): ReadonlyMap<string, NotebookCellInspectorAsset> {
  const assets = new Map<string, NotebookCellInspectorAsset>()
  for (const versionAsset of versionAssets ?? []) {
    assets.set(versionAsset.artifactId, versionAsset)
  }
  for (const cellAsset of cellAssets?.values() ?? []) {
    assets.set(cellAsset.artifactId, cellAsset)
  }
  if (asset) assets.set(asset.artifactId, asset)
  return assets
}

function sourceCellTypeLabel(cell: NotebookCell): string {
  return cell.type.replaceAll('_', ' ')
}

function sourceCellDetail(
  cell: NotebookCell,
  asset: NotebookCellInspectorAsset | undefined,
): string {
  const duration = asset?.duration
  return typeof duration === 'number' && Number.isFinite(duration) && duration > 0
    ? `${sourceCellTypeLabel(cell)} · ${formatMediaTime(duration)}`
    : sourceCellTypeLabel(cell)
}

function SourceCellThumb({
  cell,
  asset,
}: {
  cell: NotebookCell
  asset: NotebookCellInspectorAsset | undefined
}) {
  return <ArtifactThumb asset={asset} kindHint={cell.type} />
}

function SourcePickerSelection({
  selectedCell,
  cellAssets,
}: {
  selectedCell: NotebookCell | undefined
  cellAssets?: ReadonlyMap<string, NotebookCellInspectorAsset>
}) {
  if (!selectedCell) {
    return (
      <>
        <span
          className="inspector-source-thumb inspector-source-thumb-empty"
          aria-hidden="true"
        >
          <CircleX size={15} />
        </span>
        <span className="inspector-source-picker-copy">
          <strong>No source</strong>
          <small>Optional input</small>
        </span>
      </>
    )
  }
  return (
    <>
      <SourceCellThumb
        cell={selectedCell}
        asset={cellAssets?.get(selectedCell.id)}
      />
      <span className="inspector-source-picker-copy">
        <strong>{notebookGridTag(selectedCell.slot)}</strong>
        <small>{sourceCellDetail(selectedCell, cellAssets?.get(selectedCell.id))}</small>
      </span>
    </>
  )
}

function SourceCellPicker({
  input,
  candidates,
  selectedCellId,
  cellAssets,
  busy,
  compact = false,
  onSelect,
}: {
  input: string
  candidates: NotebookCell[]
  selectedCellId: string | null
  cellAssets?: ReadonlyMap<string, NotebookCellInspectorAsset>
  busy: boolean
  compact?: boolean
  onSelect: (sourceCellId: string | null) => Promise<void>
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const selectedCell = candidates.find((candidate) =>
    candidate.id === selectedCellId)
  const inputName = input.replaceAll('_', ' ')
  const triggerLabel = compact ? `Change ${inputName} input` : `${inputName} input`
  const choose = (sourceCellId: string | null) => {
    detailsRef.current?.removeAttribute('open')
    if (sourceCellId === selectedCellId) return
    void onSelect(sourceCellId)
  }

  return (
    <details
      ref={detailsRef}
      className={compact
        ? 'inspector-source-picker inspector-source-picker-compact'
        : 'inspector-source-picker'}
      onToggle={(event) => {
        positionOpenSourcePicker(event.currentTarget)
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
          return
        }
        event.currentTarget.removeAttribute('open')
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        detailsRef.current?.removeAttribute('open')
        detailsRef.current?.querySelector<HTMLElement>('summary')?.focus()
      }}
    >
      <summary
        data-composer-focus="preserve"
        aria-label={triggerLabel}
        title={triggerLabel}
        aria-disabled={busy}
        tabIndex={busy ? -1 : 0}
        onClick={(event) => {
          if (busy) event.preventDefault()
        }}
      >
        {!compact && (
          <SourcePickerSelection
            selectedCell={selectedCell}
            cellAssets={cellAssets}
          />
        )}
        <ChevronDown
          className="inspector-source-picker-chevron"
          size={15}
          aria-hidden="true"
        />
      </summary>
      <div
        className="inspector-source-picker-options"
        role="listbox"
        aria-label={`${input.replaceAll('_', ' ')} input options`}
      >
        <button
          type="button"
          role="option"
          aria-selected={selectedCellId === null}
          disabled={busy}
          onClick={() => choose(null)}
        >
          <span
            className="inspector-source-thumb inspector-source-thumb-empty"
            aria-hidden="true"
          >
            <CircleX size={15} />
          </span>
          <span className="inspector-source-picker-copy">
            <strong>No source</strong>
            <small>Disconnect input</small>
          </span>
        </button>
        {candidates.map((candidate) => (
          <button
            type="button"
            role="option"
            aria-selected={candidate.id === selectedCellId}
            disabled={busy}
            key={candidate.id}
            onClick={() => choose(candidate.id)}
          >
            <SourceCellThumb
              cell={candidate}
              asset={cellAssets?.get(candidate.id)}
            />
            <span className="inspector-source-picker-copy">
              <strong>{notebookGridTag(candidate.slot)}</strong>
              <small>{sourceCellDetail(candidate, cellAssets?.get(candidate.id))}</small>
            </span>
          </button>
        ))}
      </div>
    </details>
  )
}

function attachmentTargetLabel(target: string): string {
  if (target === 'input') return 'input'
  if (target === 'first_frame') return 'first frame input'
  if (target === 'last_frame') return 'last frame input'
  if (target === 'loop') return 'loop frame input'
  if (target === 'replace_audio') return 'replacement audio'
  return `${target.replaceAll('_', ' ')} input`
}

function AttachSourcePicker({
  attachments,
  cells,
  cellAssets,
  busy,
  onAttach,
}: {
  attachments: readonly GenerationInputAttachment[]
  cells: NotebookCell[]
  cellAssets?: ReadonlyMap<string, NotebookCellInspectorAsset>
  busy: boolean
  onAttach: (targetInput: string, sourceCellId: string) => Promise<void>
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const cellsById = new Map(cells.map((cell) => [cell.id, cell]))
  const choose = (attachment: GenerationInputAttachment) => {
    detailsRef.current?.removeAttribute('open')
    void onAttach(attachment.targetInput, attachment.sourceCellId)
  }

  return (
    <details
      ref={detailsRef}
      className="inspector-source-picker inspector-attach-source-picker"
      onToggle={(event) => {
        positionOpenSourcePicker(event.currentTarget)
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
          return
        }
        event.currentTarget.removeAttribute('open')
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        detailsRef.current?.removeAttribute('open')
        detailsRef.current?.querySelector<HTMLElement>('summary')?.focus()
      }}
    >
      <summary
        data-composer-focus="preserve"
        aria-label="Attach media input"
        title="Attach media input"
        aria-disabled={busy}
        tabIndex={busy ? -1 : 0}
        onClick={(event) => {
          if (busy) event.preventDefault()
        }}
      >
        <span
          className="inspector-source-thumb inspector-source-thumb-empty"
          aria-hidden="true"
        >
          <Plus size={15} />
        </span>
        <span className="inspector-source-picker-copy">
          <strong>Attach media</strong>
          <small>{attachments.length} available</small>
        </span>
        <ChevronDown
          className="inspector-source-picker-chevron"
          size={15}
          aria-hidden="true"
        />
      </summary>
      <div
        className="inspector-source-picker-options"
        role="listbox"
        aria-label="Media input options"
      >
        {attachments.map((attachment) => {
          const source = cellsById.get(attachment.sourceCellId)
          if (!source) return null
          return (
            <button
              type="button"
              role="option"
              aria-selected="false"
              disabled={busy}
              key={`${attachment.sourceCellId}:${attachment.target}`}
              onClick={() => choose(attachment)}
            >
              <SourceCellThumb
                cell={source}
                asset={cellAssets?.get(source.id)}
              />
              <span className="inspector-source-picker-copy">
                <strong>{notebookGridTag(source.slot)}</strong>
                <small>
                  {sourceCellTypeLabel(source)} · {attachmentTargetLabel(attachment.target)}
                </small>
              </span>
            </button>
          )
        })}
      </div>
    </details>
  )
}

function generationInputMentionSources(
  cellId: string,
  cells: readonly NotebookCell[],
  edges: readonly NotebookEdge[],
  modeId?: string,
): Array<{ token: string; cell: NotebookCell }> {
  const cellsById = new Map(cells.map((candidate) => [candidate.id, candidate]))
  return generationInputMentions(cellId, cells, edges, modeId).flatMap((mention) => {
    const source = cellsById.get(mention.sourceCellId)
    return source ? [{ token: mention.token, cell: source }] : []
  })
}

function InputFocusCard({
  sourceCell,
  asset,
  inputLabel,
  onFocus,
}: {
  sourceCell: NotebookCell
  asset: NotebookCellInspectorAsset | undefined
  inputLabel: string
  onFocus: (cellId: string) => void
}) {
  const tag = notebookGridTag(sourceCell.slot)
  const cardStyle: InputCardStyle = {
    '--input-aspect': String(mediaDockAspect('image', asset ?? null)),
  }
  return (
    <button
      type="button"
      className="inspector-input-focus"
      style={cardStyle}
      aria-label={`Focus ${tag}, ${inputLabel}`}
      title={`Focus ${tag}`}
      onClick={() => onFocus(sourceCell.id)}
    >
      <SourceCellThumb cell={sourceCell} asset={asset} />
      <span className="inspector-source-picker-copy">
        <strong>
          {tag}
          <ArrowRight size={12} aria-hidden="true" />
        </strong>
        <small>{inputLabel}</small>
      </span>
    </button>
  )
}

function InputSources({
  cell,
  cells,
  edges,
  busy,
  cellAssets,
  attachments = [],
  onSetInput,
  onFocusSource,
}: {
  cell: NotebookCell
  cells: NotebookCell[]
  edges: NotebookEdge[]
  busy: boolean
  cellAssets?: ReadonlyMap<string, NotebookCellInspectorAsset>
  attachments?: readonly GenerationInputAttachment[]
  onSetInput: (targetInput: string, sourceCellId: string | null) => Promise<void>
  onFocusSource?: (cellId: string) => void
}) {
  const inputs = cellInputNames(cell, edges)
  const rows = inputs.flatMap((input) => {
    const edge = edges.find((candidate) =>
      candidate.target === cell.id && candidate.targetInput === input)
    const retainedEdges = edges.filter((candidate) =>
      candidate.target !== cell.id || candidate.targetInput !== input)
    const sourceCell = edge
      ? cells.find((candidate) => candidate.id === edge.source)
      : undefined
    const candidates = cells
      .filter((candidate) =>
        (compatibleSource(cell, input, candidate)
          && notebookConnectionEdges(
            cells,
            retainedEdges,
            candidate.id,
            cell.id,
          ) !== null)
        || candidate.id === edge?.source)
      .sort((left, right) =>
        left.slot.row - right.slot.row
        || left.slot.column - right.slot.column)
    if (!inspectorInputRowVisible(Boolean(edge), candidates.length)) return []
    return [{
      input,
      edge,
      sourceCell,
      candidates,
      inputLabel: input === 'input'
        ? 'input'
        : `${input.replaceAll('_', ' ')} input`,
    }]
  })

  if (rows.length === 0 && attachments.length === 0) return null

  return (
    <section className="inspector-input-sources">
      <h3>Inputs</h3>
      <div className="inspector-input-source-rows">
        {rows.map(({ input, edge, sourceCell, candidates, inputLabel }) => (
            <div
              className={[
                'inspector-input-source-row',
                edge ? 'connected' : '',
                onFocusSource && sourceCell ? 'focusable' : '',
              ].filter(Boolean).join(' ')}
              key={input}
            >
              {onFocusSource && sourceCell && (
                <InputFocusCard
                  sourceCell={sourceCell}
                  asset={cellAssets?.get(sourceCell.id)}
                  inputLabel={inputLabel}
                  onFocus={onFocusSource}
                />
              )}
              <SourceCellPicker
                input={input}
                candidates={candidates}
                selectedCellId={edge?.source ?? null}
                cellAssets={cellAssets}
                busy={busy}
                compact={Boolean(onFocusSource && sourceCell)}
                onSelect={(sourceCellId) => onSetInput(input, sourceCellId)}
              />
              {edge && (
                <button
                  type="button"
                  className="inspector-input-remove-button"
                  aria-label={`Remove ${sourceCell
                    ? notebookGridTag(sourceCell.slot)
                    : 'source'} from ${inputLabel}`}
                  title="Remove input"
                  disabled={busy}
                  onClick={() => void onSetInput(input, null)}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              )}
            </div>
        ))}
        {attachments.length > 0 && (
          <div className="inspector-input-source-row">
            <AttachSourcePicker
              attachments={attachments}
              cells={cells}
              cellAssets={cellAssets}
              busy={busy}
              onAttach={onSetInput}
            />
          </div>
        )}
      </div>
    </section>
  )
}

function DeleteCellButton({
  busy,
  deleting,
  onDelete,
}: {
  busy: boolean
  deleting: boolean
  onDelete: () => Promise<void>
}) {
  return (
    <button
      type="button"
      className="dock-button dock-button-danger inspector-delete-cell-button"
      aria-busy={deleting}
      title="Delete cell"
      onClick={() => void onDelete()}
      disabled={busy || deleting}
    >
      <Trash2 size={15} aria-hidden="true" />
      <span>
        {deleting ? 'Deleting…' : 'Delete cell'}
      </span>
    </button>
  )
}

function CellCleanupActions({
  busy,
  deleting,
  onDelete,
}: Pick<
  NotebookCellInspectorProps,
  | 'busy'
  | 'deleting'
  | 'onDelete'
>) {
  return (
    <section
      className="inspector-cell-actions inspector-compact-actions"
      aria-label="Cell cleanup actions"
    >
      <DeleteCellButton
        busy={busy}
        deleting={deleting}
        onDelete={onDelete}
      />
    </section>
  )
}

function OutputVersionSelector({
  artifactIds,
  availableArtifactIds,
  currentArtifactId,
  selectedArtifactId,
  outputLabel,
  onSelect,
}: {
  artifactIds: readonly string[]
  availableArtifactIds: ReadonlySet<string>
  currentArtifactId: string | undefined
  selectedArtifactId: string
  outputLabel: string
  onSelect: (artifactId: string) => void
}) {
  const selectedVersion = artifactIds.indexOf(selectedArtifactId) + 1
  const viewingCurrent = selectedArtifactId === currentArtifactId

  return (
    <section
      className="inspector-audio-versions"
      aria-label={`${outputLabel} versions`}
    >
      <span className="inspector-audio-version-label">
        <Layers2 size={13} aria-hidden="true" />
        Version
      </span>
      <select
        value={selectedArtifactId}
        aria-label={`${outputLabel} version`}
        onChange={(event) => onSelect(event.target.value)}
      >
        {artifactIds.map((artifactId, index) => (
          <option
            key={artifactId}
            value={artifactId}
            disabled={!availableArtifactIds.has(artifactId)}
          >
            Version {index + 1} of {artifactIds.length}
            {artifactId === currentArtifactId ? ' · current' : ''}
          </option>
        ))}
      </select>
      <span
        className={`inspector-audio-version-state${viewingCurrent ? ' current' : ''}`}
        aria-live="polite"
      >
        {viewingCurrent
          ? 'Current output'
          : `Viewing version ${selectedVersion}`}
      </span>
    </section>
  )
}

/**
 * Binds the tag editor to whichever asset version the inspector is showing.
 * Keeping it in its own component means switching versions remounts the
 * editor's local state instead of carrying one asset's pending edit onto
 * another.
 */
function CellAssetTags({
  bookId,
  assetTools,
  asset,
}: {
  bookId: string
  assetTools: NotebookCellInspectorProps['assetTools']
  asset: NotebookCellInspectorAsset
}) {
  const controller = useAssetTags({
    call: assetTools ?? null,
    target: { bookId, assetId: asset.artifactId },
    tags: asset.tags ?? null,
  })
  return (
    <div className="inspector-media-tags">
      <span className="inspector-media-field-label" aria-hidden="true">Tags</span>
      <AssetTagEditor
        tags={controller.tags}
        busy={controller.busy}
        error={controller.error}
        canEdit={controller.canEdit}
        suggestions={controller.suggestions}
        onAdd={(edit: TagEdit) => void controller.addTag(edit)}
        onRemove={(edit: TagEdit) => void controller.removeTag(edit)}
        onRestore={(edit: TagEdit) => void controller.restoreTag(edit)}
        onQueryChange={(prefix: string) => void controller.loadSuggestions(prefix)}
      />
    </div>
  )
}

/** A take's thumb: its poster, or the peaks audio carries in place of one. */
function MediaVersionThumb({
  asset,
}: {
  asset: NotebookCellInspectorAsset | undefined
}) {
  const thumbUrl = asset?.thumbnailUrl ?? asset?.mediaUrl ?? null
  if (asset?.type !== 'audio' && thumbUrl) {
    return <img src={thumbUrl} alt="" loading="lazy" decoding="async" />
  }
  return (
    <span className="inspector-media-version-blank">
      {(asset?.waveform?.length ?? 0) > 0 && (
        <CellWaveform peaks={asset?.waveform ?? []} progress={0} />
      )}
    </span>
  )
}

/* The dock is wider than any single take needs, so versions show as a rail of
   thumbs rather than hiding behind a select. Narrower docks hide this and fall
   back to OutputVersionSelector; both are rendered, CSS picks one. */
function MediaVersionRail({
  kind,
  artifactIds,
  assetsById,
  currentArtifactId,
  selectedArtifactId,
  onSelect,
}: {
  kind: MediaDockKind
  artifactIds: readonly string[]
  assetsById: ReadonlyMap<string, NotebookCellInspectorAsset>
  currentArtifactId: string | undefined
  selectedArtifactId: string
  onSelect: (artifactId: string) => void
}) {
  return (
    <section
      className="inspector-media-versions"
      aria-label={`${mediaDockKindLabel(kind)} versions`}
    >
      <span className="inspector-media-field-label">Versions</span>
      <ul className="inspector-media-version-list">
        {artifactIds.map((artifactId, index) => {
          const versionAsset = assetsById.get(artifactId)
          const isCurrent = artifactId === currentArtifactId
          const isSelected = artifactId === selectedArtifactId
          return (
            <li key={artifactId}>
              <button
                type="button"
                className={isSelected
                  ? 'inspector-media-version selected'
                  : 'inspector-media-version'}
                disabled={!versionAsset}
                aria-current={isSelected ? 'true' : undefined}
                aria-label={`Version ${index + 1} of ${artifactIds.length}${
                  isCurrent ? ', current output' : ''
                }`}
                onClick={() => onSelect(artifactId)}
              >
                <MediaVersionThumb asset={versionAsset} />
                <span className="inspector-media-version-label">
                  v{index + 1}
                  {isCurrent && (
                    <span className="inspector-media-version-now">now</span>
                  )}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** Size, shape, run time — what the preview shows without saying it. */
function MediaCellFacts({
  kind,
  address,
  asset,
  inputs,
}: {
  kind: MediaDockKind
  address: string
  asset: NotebookCellInspectorAsset
  inputs: Record<string, unknown> | undefined
}) {
  const facts = mediaDockFacts(kind, address, asset, inputs)
    .filter((fact) => fact.key !== 'address')

  return (
    <dl className="inspector-media-facts">
      {facts.map((fact) => (
        <div key={fact.key}>
          <dt>{fact.term}</dt>
          <dd>{fact.value}</dd>
        </div>
      ))}
    </dl>
  )
}

type MediaTrackStyle = CSSProperties & { '--media-aspect'?: string }

type InputCardStyle = CSSProperties & { '--input-aspect'?: string }

function GenerationMediaPlaceholder({
  kind,
  failed,
}: {
  kind: MediaDockKind
  failed: boolean
}) {
  const placeholderStyle: MediaTrackStyle = {
    '--media-aspect': String(mediaDockAspect(kind, null)),
  }
  return (
    <div
      className={failed
        ? 'inspector-media-placeholder failed'
        : 'inspector-media-placeholder'}
      style={placeholderStyle}
    >
      <span className="inspector-media-placeholder-label">
        {failed ? 'Failed' : 'Generating…'}
      </span>
    </div>
  )
}

function GenerationProducerFrom({
  producer,
  onSelectSource,
}: {
  producer: NotebookCell
  onSelectSource?: (cellId: string) => void
}) {
  return (
    <div className="inspector-media-from">
      <span className="inspector-media-field-label">From</span>
      <GenerationProducerLink producer={producer} onSelectSource={onSelectSource} />
    </div>
  )
}

function generationInputDetail(
  asset: NotebookCellInspectorAsset | undefined,
): string | null {
  if (!asset) return null
  const size = asset.width && asset.height ? `${asset.width}×${asset.height}` : null
  const length = asset.duration ? formatMediaTime(asset.duration) : null
  return [asset.type, size, length].filter(Boolean).join(' · ') || null
}

/** Poster, image, or first video frame; falls back to the kind icon. */
function GenerationInputThumb({
  asset,
  kindHint,
}: {
  asset: NotebookCellInspectorAsset | undefined
  kindHint?: string
}) {
  const imageUrl = asset?.thumbnailUrl
    ?? (asset?.type === 'image' ? asset.mediaUrl : null)
  const videoUrl = !imageUrl && asset?.mediaUrl
    && (asset.type === 'video' || asset.type === 'final')
    ? asset.mediaUrl
    : null
  return (
    <span className="inspector-generation-input-thumb">
      {imageUrl
        ? <img src={imageUrl} alt="" loading="lazy" decoding="async" />
        : videoUrl
          ? <video src={`${videoUrl}#t=0.1`} muted playsInline preload="metadata" aria-hidden="true" />
          : <ArtifactThumb asset={asset} kindHint={kindHint} />}
    </span>
  )
}

/** Each connected input as its prompt slot, the cell it reads, and the media. */
function GenerationInputCards({
  producerId,
  cells,
  edges,
  cellAssets,
  onSelectSource,
}: {
  producerId: string
  cells: NotebookCell[]
  edges: NotebookEdge[]
  cellAssets?: ReadonlyMap<string, NotebookCellInspectorAsset>
  onSelectSource?: (cellId: string) => void
}) {
  const mentions = generationInputMentions(producerId, cells, edges)
  if (mentions.length === 0) return null
  const cellsById = new Map(cells.map((candidate) => [candidate.id, candidate]))
  return (
    <div className="inspector-media-generation-inputs">
      <span className="inspector-media-field-label">Inputs</span>
      <ul className="inspector-generation-input-cards">
        {mentions.map((mention) => {
          const inputCell = cellsById.get(mention.sourceCellId)
          const asset = inputCell ? cellAssets?.get(inputCell.id) : undefined
          const detail = generationInputDetail(asset)
          return (
            <li key={mention.token}>
              <button
                type="button"
                className="inspector-generation-input-card"
                onClick={() => inputCell && onSelectSource?.(inputCell.id)}
              >
                <GenerationInputThumb asset={asset} kindHint={inputCell?.type} />
                <span className="inspector-generation-input-text">
                  <span>
                    <code>@{mention.token}</code>
                    {inputCell && (
                      <span className="inspector-generation-input-source">
                        {' ← '}{notebookGridTag(inputCell.slot)}
                      </span>
                    )}
                  </span>
                  {detail && <span className="inspector-generating-muted">{detail}</span>}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function GeneratingStatusRow({
  state,
  elapsed,
  busy,
  deleting,
  producerCellId,
  cancelJobId,
  onRunProducer,
  onCancelJob,
  onDelete,
}: {
  state: Exclude<MediaCellGenerationState, { kind: 'ready' }>
  elapsed: number | null
  busy: boolean
  deleting: boolean
  producerCellId: string | null
  cancelJobId?: number
  onRunProducer: (cellId: string) => Promise<unknown>
  onCancelJob?: (jobId: number) => void
  onDelete: () => Promise<void>
}) {
  const failed = state.kind === 'failed'
  const canCancel = typeof onCancelJob === 'function' && typeof cancelJobId === 'number'
  const status = dockCellStatus({ runState: state.kind })
  return (
    <>
      <div className="inspector-media-generating-status">
        {status && (
          <span className={`dock-status dock-status-${status.tone} inspector-media-generating-pill`}>
            <i aria-hidden="true" />
            {status.label}
          </span>
        )}
        {elapsed !== null && (
          <span className="inspector-media-generating-state">
            {`${formatMediaTime(elapsed)} elapsed`}
          </span>
        )}
        {failed
          ? (
            <span className="inspector-generating-actions">
              <button
                type="button"
                className="dock-button"
                disabled={busy || !producerCellId}
                onClick={() => {
                  if (producerCellId) void onRunProducer(producerCellId)
                }}
              >
                <RotateCcw size={15} aria-hidden="true" />
                Retry
              </button>
              <button
                type="button"
                className="dock-button dock-button-danger"
                disabled={deleting}
                onClick={() => void onDelete()}
              >
                <Trash2 size={15} aria-hidden="true" />
                Delete
              </button>
            </span>
          )
          : (canCancel
            ? (
              <button
                type="button"
                className="dock-button dock-button-danger"
                onClick={() => onCancelJob(cancelJobId)}
              >
                <Ban size={15} aria-hidden="true" />
                Cancel run
              </button>
            )
            : null)}
      </div>
      {state.kind === 'failed' && (
        <p className="inspector-media-generating-error" role="alert">
          <CircleAlert size={15} aria-hidden="true" />
          <span>{state.message}</span>
        </p>
      )}
    </>
  )
}

function GeneratingMediaLayout({
  kind,
  address,
  artifactId,
  state,
  cells,
  edges,
  cellAssets,
  artifactAssets,
  busy,
  deleting,
  cancelJobId,
  onSelectSource,
  onRunProducer,
  onCancelJob,
  onDelete,
  onInspectGenerationRequest,
  onDownloadHar,
  onOpenSettings,
  bookId,
  call,
}: {
  kind: MediaDockKind
  address: string
  artifactId: string | null
  state: Exclude<MediaCellGenerationState, { kind: 'ready' }>
  cells: NotebookCell[]
  edges: NotebookEdge[]
  cellAssets?: ReadonlyMap<string, NotebookCellInspectorAsset>
  artifactAssets?: ReadonlyMap<string, NotebookCellInspectorAsset>
  busy: boolean
  deleting: boolean
  cancelJobId?: number
  onSelectSource?: (cellId: string) => void
  onRunProducer: (cellId: string) => Promise<unknown>
  onCancelJob?: (jobId: number) => void
  onDelete: () => Promise<void>
  onInspectGenerationRequest?: InspectGenerationRequest
  onDownloadHar?: DownloadGenerationHar
  onOpenSettings?: () => void
  bookId: string
  call?: NotebookCellInspectorProps['assetTools']
}) {
  const failed = state.kind === 'failed'
  const running = state.kind === 'failed' ? null : state
  const elapsed = useElapsedSeconds(running?.startedAt ?? null)
  const producerCellId = state.producerCellId
  const producer = producerCellId
    ? cells.find((candidate) => candidate.id === producerCellId) ?? null
    : null
  // The failed variant carries only the error; prompt and model come from
  // the producer so failed keeps the same layout as queued and generating.
  const model = producer?.model ?? null
  const facts: GeneratingRunFacts = {
    runKind: state.kind,
    startedAt: running?.startedAt ?? null,
    provider: producer?.provider ?? running?.provider ?? null,
    model,
    runId: running?.runId ?? null,
    jobNumber: cancelJobId ?? null,
    providerArtifactId: running?.providerArtifactId ?? artifactId,
    writtenPrompt: producer?.prompt ?? running?.prompt ?? null,
  }

  return (
    <div className="inspector-media-generating" data-generation={state.kind}>
      <div className="inspector-media-generating-preview">
        <GenerationMediaPlaceholder kind={kind} failed={failed} />
        {producerCellId && (
          <GenerationInputCards
            producerId={producerCellId}
            cells={cells}
            edges={edges}
            cellAssets={cellAssets}
            onSelectSource={onSelectSource}
          />
        )}
        {producer && (
          <GenerationProducerFrom
            producer={producer}
            onSelectSource={onSelectSource}
          />
        )}
      </div>
      <GeneratingRunColumns
        facts={facts}
        inspect={onInspectGenerationRequest}
        onDownloadHar={onDownloadHar}
        onOpenSettings={onOpenSettings}
        artifactAssets={artifactAssets}
        header={(
          <GeneratingStatusRow
            state={state}
            elapsed={elapsed}
            busy={busy}
            deleting={deleting}
            producerCellId={producerCellId}
            cancelJobId={cancelJobId}
            onRunProducer={onRunProducer}
            onCancelJob={onCancelJob}
            onDelete={onDelete}
          />
        )}
        footer={(
          <>
            <CellUsageCost bookId={bookId} call={call} cellId={producerCellId} runId={running?.runId ?? null} />
            <span className="sr-only">{`@${address} ${state.kind}`}</span>
          </>
        )}
      />
    </div>
  )
}

function isOpenableVideo(asset: NotebookCellInspectorAsset): boolean {
  const isVideo = asset.type === 'video' || asset.type === 'final'
  return isVideo && Boolean(asset.thumbnailUrl ?? asset.mediaUrl)
}

function mediaTranscribeAction(
  asset: NotebookCellInspectorAsset,
  transcribing: boolean,
  busy: boolean,
  onTranscribeAsset: ((artifactId: string) => void) | undefined,
): MediaDockTranscribeAction | undefined {
  if (!onTranscribeAsset || !mediaCellHasSpokenAudio(asset.type)) return undefined
  return {
    label: asset.transcript?.elevenlabs ? 'Transcribe again' : 'Transcribe',
    running: transcribing,
    disabled: busy || transcribing,
    onRun: () => onTranscribeAsset(asset.artifactId),
  }
}

function mediaGraphicsAction(
  asset: NotebookCellInspectorAsset | undefined,
  address: string,
  busy: boolean,
  onOpenGraphics: ((artifactId: string) => void) | undefined,
): MediaDockGraphicsAction | undefined {
  if (!asset || !onOpenGraphics || (asset.type !== 'video' && asset.type !== 'final')) return undefined
  return { address, disabled: busy || !asset.mediaUrl, onOpen: () => onOpenGraphics(asset.artifactId) }
}

function MediaCellInspector({
  kind,
  cell,
  cells,
  edges,
  asset,
  cellAssets,
  versionAssets,
  busy,
  deleting,
  mediaInsightWork,
  generationState,
  cancelJobId,
  onSetInput,
  onRun,
  onCancelJob,
  onSelectSource,
  onFocusInput,
  onDelete,
  onOpenFullscreen,
  onTranscribeAsset,
  onDubsQueued,
  onOpenGraphics,
  onLoadTranscriptJson,
  onDownloadTranscriptSrt,
  bookId,
  notebookId,
  assetTools,
  artifactAssets,
  onInspectGenerationRequest,
  onDownloadGenerationHar,
  onOpenSettings,
  onLoadCellGenerations,
}: Pick<
  NotebookCellInspectorProps,
  | 'cell'
  | 'cells'
  | 'edges'
  | 'asset'
  | 'cellAssets'
  | 'versionAssets'
  | 'busy'
  | 'deleting'
  | 'mediaInsightWork'
  | 'onUpdate'
  | 'onSetInput'
  | 'onRun'
  | 'onCancelJob'
  | 'onDelete'
  | 'onOpenFullscreen'
  | 'onTranscribeAsset'
  | 'onOpenGraphics'
  | 'onLoadTranscriptJson'
  | 'onDownloadTranscriptSrt'
  | 'bookId'
  | 'notebookId'
  | 'onDubsQueued'
  | 'assetTools'
  | 'onInspectGenerationRequest'
  | 'onDownloadGenerationHar'
  | 'onOpenSettings'
  | 'onLoadCellGenerations'
> & {
  /** Which dock this is; the caller has already ruled out every other type. */
  kind: MediaDockKind
  /** Derived run state; ready falls through to the media grid below. */
  generationState: MediaCellGenerationState
  /** Numeric id of the active run's job, for Cancel run. */
  cancelJobId?: number
  /** Select a connected cell (the producer, or one of its inputs). */
  onSelectSource?: (cellId: string) => void
  onFocusInput?: (cellId: string) => void
  /** Every asset the inspector knows, for media previews in JSON. */
  artifactAssets?: ReadonlyMap<string, NotebookCellInspectorAsset>
}) {
  const previewVideoRef = useRef<HTMLVideoElement>(null)
  const address = notebookGridAddress(cell.slot)
  const producer = mediaGenerationProducer(cell, cells, edges)
  const versionArtifactIds = cell.type === 'audio'
    || (
      (cell.type === 'image' || cell.type === 'video')
      && cell.inputs?.mediaRole !== 'generate-image-output'
      && cell.inputs?.mediaRole !== 'generate-video-output'
    )
    ? notebookOutputVersionArtifactIds(cell.inputs, cell.outputArtifactId)
    : []
  const versionKey = versionArtifactIds.join(':')
  const currentVersionArtifactId = cell.outputArtifactId
    ?? versionArtifactIds.at(-1)
    ?? ''
  const [versionSelection, setVersionSelection] = useState<{
    artifactId: string
    cellId: string
    currentArtifactId: string
    versionKey: string
  } | null>(null)
  if (generationState.kind !== 'ready') {
    return (
      <div className="inspector-body inspector-media-body">
        <GeneratingMediaLayout
          kind={kind}
          address={address}
          artifactId={cell.outputArtifactId ?? null}
          state={generationState}
          cells={cells}
          edges={edges}
          cellAssets={cellAssets}
          busy={busy}
          deleting={deleting}
          cancelJobId={cancelJobId}
          artifactAssets={artifactAssets}
          onSelectSource={onSelectSource}
          onRunProducer={onRun}
          onCancelJob={onCancelJob}
          onDelete={onDelete}
          onInspectGenerationRequest={onInspectGenerationRequest}
          onDownloadHar={onDownloadGenerationHar}
          onOpenSettings={onOpenSettings}
          bookId={bookId}
          call={assetTools}
        />
      </div>
    )
  }
  const selectedVersionArtifactId = (
    versionSelection?.cellId === cell.id
    && versionSelection.currentArtifactId === currentVersionArtifactId
    && versionSelection.versionKey === versionKey
  )
    ? versionSelection.artifactId
    : currentVersionArtifactId
  const versionAssetById = new Map(
    (versionAssets ?? []).map((versionAsset) => [
      versionAsset.artifactId,
      versionAsset,
    ]),
  )
  if (asset) versionAssetById.set(asset.artifactId, asset)
  const selectedVersionAvailable = versionAssetById.has(
    selectedVersionArtifactId,
  )
  const effectiveVersionArtifactId = (
    versionArtifactIds.includes(selectedVersionArtifactId)
    && selectedVersionAvailable
  )
    ? selectedVersionArtifactId
    : currentVersionArtifactId
  const previewAsset = versionArtifactIds.length > 0
    ? versionAssetById.get(effectiveVersionArtifactId) ?? asset
    : asset
  const availableVersionArtifactIds = new Set(versionAssetById.keys())
  const selectVersion = (artifactId: string) => {
    setVersionSelection({
      artifactId,
      cellId: cell.id,
      currentArtifactId: currentVersionArtifactId,
      versionKey,
    })
  }
  const insightWork = previewAsset
    ? mediaInsightWork?.[previewAsset.artifactId] ?? idleMediaInsightWork
    : idleMediaInsightWork

  const canOpenFullscreen = kind === 'image' || kind === 'video'
  const showVersions = versionArtifactIds.length > 1 && Boolean(previewAsset)
  const mediaPreview = previewAsset ? (
    <NotebookCellMedia
      asset={previewAsset}
      address={address}
      allowFullscreen={canOpenFullscreen}
      overlayMetadata={false}
      videoActions={false}
      videoRef={previewVideoRef}
      onOpenFullscreen={onOpenFullscreen}
    />
  ) : (
    <div className="inspector-media-empty">
      <span>Output pending</span>
      <p>Connect a source and rerun its producer to populate this preview.</p>
    </div>
  )
  const versionSelector = showVersions && previewAsset ? (
    <OutputVersionSelector
      artifactIds={versionArtifactIds}
      availableArtifactIds={availableVersionArtifactIds}
      currentArtifactId={cell.outputArtifactId}
      selectedArtifactId={effectiveVersionArtifactId}
      outputLabel={mediaDockKindLabel(kind)}
      onSelect={selectVersion}
    />
  ) : null
  const assetTags = previewAsset ? (
    <CellAssetTags bookId={bookId} assetTools={assetTools} asset={previewAsset} />
  ) : null
  const hasTranscriptSidecar = Boolean(
    previewAsset?.transcript?.plain || previewAsset?.transcript?.elevenlabs,
  )
  const insights = previewAsset && mediaCellHasSpokenAudio(previewAsset.type)
    ? (hasTranscriptSidecar ? (
      <MediaInsightsPanel
        artifactId={previewAsset.artifactId}
        transcript={previewAsset.transcript ?? null}
        busy={busy}
        error={insightWork.error}
        onLoadTranscriptJson={onLoadTranscriptJson
          ? (source) => onLoadTranscriptJson(previewAsset.artifactId, source)
          : undefined}
        onDownloadTranscriptSrt={onDownloadTranscriptSrt
          ? () => onDownloadTranscriptSrt(previewAsset.artifactId)
          : undefined}
      />
    ) : (
      <div className="inspector-media-insights">
        <div className="inspector-media-no-transcript">
          <span className="inspector-media-field-label">Transcript</span>
          <p>{insightWork.transcribing ? 'Transcribing…' : 'No transcript yet.'}</p>
        </div>
        {insightWork.error && (
          <p className="inspector-insight-error" role="alert">
            <CircleAlert size={12} aria-hidden="true" />
            <span>{insightWork.error}</span>
          </p>
        )}
      </div>
    ))
    : null
  const inputSources = producer ? (
    <GenerationMadeWith
      producer={producer}
      outputCellId={cell.id}
      outputArtifactId={previewAsset?.artifactId ?? cell.outputArtifactId ?? null}
      bookId={bookId}
      call={assetTools}
      load={onLoadCellGenerations}
      onSelectSource={onSelectSource}
      cells={cells}
      edges={edges}
    />
  ) : (
    <InputSources
      cell={cell}
      cells={cells}
      edges={edges}
      busy={busy}
      cellAssets={cellAssets}
      onSetInput={onSetInput}
      onFocusSource={(cellId) => (onFocusInput ?? onSelectSource)?.(cellId)}
    />
  )
  const previewFullscreen = canOpenFullscreen && previewAsset && isOpenableVideo(previewAsset)
    ? {
        address,
        onOpen: () => {
          previewVideoRef.current?.pause()
          onOpenFullscreen(previewAsset, 'view')
        },
      }
    : undefined
  const trackStyle: MediaTrackStyle = {
    '--media-aspect': String(mediaDockAspect(kind, previewAsset ?? null)),
  }

  return (
    <div className="inspector-body inspector-media-body">
      <div
        className={[
          'inspector-media-content',
          'inspector-compact-media-content',
          'inspector-media-row-content',
          `inspector-media-row-${kind}`,
          showVersions ? '' : 'inspector-media-row-single-version',
        ].filter(Boolean).join(' ')}
        style={trackStyle}
      >
        <div className="inspector-media-row-track inspector-media-row-preview">
          {mediaPreview}
        </div>
        {showVersions && (
          <div className="inspector-media-row-track inspector-media-row-versions">
            <MediaVersionRail
              kind={kind}
              artifactIds={versionArtifactIds}
              assetsById={versionAssetById}
              currentArtifactId={cell.outputArtifactId}
              selectedArtifactId={effectiveVersionArtifactId}
              onSelect={selectVersion}
            />
          </div>
        )}
        <div className="inspector-media-row-meta">
          <div className="inspector-media-row-primary">
            <div className="inspector-media-summary">
              {previewAsset && (
                <MediaDockActions
                  key={`${bookId}:${previewAsset.artifactId}`}
                  bookId={bookId}
                  artifactId={previewAsset.artifactId}
                  kind={kind}
                  busy={busy || deleting}
                  call={assetTools}
                  fullscreen={previewFullscreen}
                  transcribe={previewAsset && mediaTranscribeAction(
                    previewAsset,
                    insightWork.transcribing,
                    busy,
                    onTranscribeAsset,
                  )}
                  dub={onDubsQueued && previewAsset.type === 'video' && previewAsset.artifactId === asset?.artifactId
                    ? { notebookId, cellId: cell.id, onRefresh: onDubsQueued }
                    : undefined}
                  graphics={mediaGraphicsAction(asset, address, busy || deleting, onOpenGraphics)}
                />
              )}
              {previewAsset && (
                <MediaCellFacts
                  kind={kind}
                  address={address}
                  asset={previewAsset}
                  inputs={cell.inputs}
                />
              )}
            </div>
            <div className="inspector-media-row-track inspector-media-row-details">
              {versionSelector}
              {assetTags}
            </div>
            <CellCleanupActions
              busy={busy}
              deleting={deleting}
              onDelete={onDelete}
            />
          </div>
          <div className="inspector-media-row-inputs">
            {inputSources}
          </div>
          <div className="inspector-media-row-track inspector-media-row-actions">
            <PublishedPostInspectorDetails inputs={cell.inputs} />
            {insights}
          </div>
        </div>
      </div>
    </div>
  )
}

type AnalysisJsonSlot = {
  value: unknown
  loading: boolean
  error: string | null
}

type AnalysisExchangeKey = 'input' | 'response'

type AnalysisView = 'shots' | 'calls'

function useAnalysisJsonDisclosure(
  value: unknown,
  loadValue?: () => Promise<unknown>,
) {
  const [open, setOpen] = useState(false)
  const [slot, setSlot] = useState<AnalysisJsonSlot>({
    value,
    loading: false,
    error: null,
  })
  const toggle = () => {
    const nextOpen = !open
    setOpen(nextOpen)
    if (!nextOpen || slot.value !== undefined || !loadValue || slot.loading) {
      return
    }
    setSlot({ value: undefined, loading: true, error: null })
    void loadValue()
      .then((nextValue) => setSlot({
        value: nextValue,
        loading: false,
        error: null,
      }))
      .catch((loadError: unknown) => setSlot({
        value: undefined,
        loading: false,
        error: loadError instanceof Error
          ? loadError.message
          : String(loadError),
      }))
  }
  return { open, slot, toggle }
}

function AnalysisJsonToggle({
  label,
  open,
  panelId,
  onToggle,
}: {
  label: string
  open: boolean
  panelId: string
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      className="dock-button analysis-json-toggle"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      onClick={onToggle}
    >
      <ChevronDown aria-hidden="true" />
      <span>{label}</span>
    </button>
  )
}

function AnalysisPayloadMentions({ value }: { value: unknown }) {
  const mentions = providerPayloadPreviewMentions(value)
  if (
    mentions.promptLeaks.length === 0
    && mentions.urlPlaceholders.length === 0
  ) {
    return null
  }
  return (
    <div className="inspector-payload-mentions">
      {mentions.promptLeaks.map((leak) => (
        <span
          className="inspector-payload-mention leak"
          key={`${leak.token}:${leak.code}`}
          title={leak.message}
        >
          <CircleAlert size={11} aria-hidden="true" />
          <code>{leak.token}</code>
          {leak.message}
        </span>
      ))}
      {mentions.urlPlaceholders.map((placeholder) => (
        <span
          className="inspector-payload-mention placeholder"
          key={`${placeholder.path}:${placeholder.url}`}
          title={placeholder.path}
        >
          <Check size={11} aria-hidden="true" />
          <code>{placeholder.reference}</code>
          resolves at dispatch
        </span>
      ))}
    </div>
  )
}

function AnalysisJsonPanel({
  id,
  slot,
  ariaLabel,
  artifactAssets,
}: {
  id: string
  slot: AnalysisJsonSlot
  ariaLabel: string
  artifactAssets?: ReadonlyMap<string, NotebookCellInspectorAsset>
}) {
  if (slot.value === undefined) {
    return (
      <div id={id} className="inspector-analysis-json-status" role="status">
        {slot.loading
          ? <SkeletonCodeLines lines={4} label="Loading complete JSON…" />
          : slot.error ?? 'Complete JSON is unavailable for this run.'}
      </div>
    )
  }
  return (
    <div id={id} className="analysis-json-panel">
      <AnalysisPayloadMentions value={slot.value} />
      <div className="inspector-analysis-json-scroll" tabIndex={0}>
        <RichJson
          value={slot.value}
          ariaLabel={ariaLabel}
          artifactAssets={artifactAssets}
        />
      </div>
    </div>
  )
}

function AnalysisJsonDisclosure({
  label,
  value,
  loadValue,
  ariaLabel,
  artifactAssets,
}: {
  label: string
  value?: unknown
  loadValue?: () => Promise<unknown>
  ariaLabel: string
  artifactAssets?: ReadonlyMap<string, NotebookCellInspectorAsset>
}) {
  const panelId = useId()
  const disclosure = useAnalysisJsonDisclosure(value, loadValue)

  return (
    <div
      className="analysis-json-disclosure"
      aria-busy={disclosure.slot.loading}
    >
      <AnalysisJsonToggle
        label={label}
        open={disclosure.open}
        panelId={panelId}
        onToggle={disclosure.toggle}
      />
      {disclosure.open && (
        <AnalysisJsonPanel
          id={panelId}
          slot={disclosure.slot}
          ariaLabel={ariaLabel}
          artifactAssets={artifactAssets}
        />
      )}
    </div>
  )
}

function analysisStageLabel(stage: string): string {
  return stage
    .replace(/^notebook_/, '')
    .replace(/^legacy_/, '')
    .replaceAll('_', ' ')
}

function analysisResponseFormatLabel(
  format: NotebookAnalysisResponseFormat,
): string {
  if (format.type === 'json_schema') {
    return format.strict ? 'Strict JSON schema' : 'JSON schema'
  }
  if (format.type === 'json_object') return 'JSON object'
  if (format.type === 'text') return 'Text'
  return format.type.replaceAll('_', ' ')
}

function analysisExchanges(
  info: NotebookAnalysisInfo,
): NotebookAnalysisLlmExchange[] {
  if (!info.llmExchanges?.length) {
    return notebookAnalysisLlmExchanges(info.outputJson)
  }
  return info.llmExchanges.map((exchange) => ({
    ...exchange,
    responseFormat: exchange.responseFormat ?? null,
    complete: true,
    input: undefined,
    response: undefined,
  }))
}

function AnalysisLlmCall({
  exchange,
  index,
  onLoad,
}: {
  exchange: NotebookAnalysisLlmExchange
  index: number
  onLoad: (key: AnalysisExchangeKey) => Promise<unknown>
}) {
  const stage = analysisStageLabel(exchange.stage)
  const ordinal = String(index + 1).padStart(2, '0')
  const inputId = useId()
  const responseId = useId()
  const input = useAnalysisJsonDisclosure(
    exchange.input,
    exchange.input === undefined ? () => onLoad('input') : undefined,
  )
  const response = useAnalysisJsonDisclosure(
    exchange.response,
    exchange.response === undefined ? () => onLoad('response') : undefined,
  )

  return (
    <article className="dock-card analysis-call" aria-label={`Call ${ordinal}`}>
      <header className="dock-card-head analysis-call-head">
        <span>{ordinal}</span>
        <strong>{stage}</strong>
      </header>
      <dl className="analysis-call-meta">
        <dt>Provider</dt>
        <dd>{exchange.provider}</dd>
        <dt>Model</dt>
        <dd>{exchange.model}</dd>
        {exchange.responseFormat && (
          <>
            <dt>Response format</dt>
            <dd>
              <span>{analysisResponseFormatLabel(exchange.responseFormat)}</span>
              {exchange.responseFormat.name && (
                <code>{exchange.responseFormat.name}</code>
              )}
            </dd>
          </>
        )}
      </dl>
      {!exchange.complete && (
        <p className="dock-help analysis-call-note">
          This older run retained summary payloads only. Re-run the
          Analyze cell to record the complete provider exchange.
        </p>
      )}
      <div
        className="analysis-call-toggles"
        aria-busy={input.slot.loading || response.slot.loading}
      >
        <AnalysisJsonToggle
          label="LLM input"
          open={input.open}
          panelId={inputId}
          onToggle={input.toggle}
        />
        <AnalysisJsonToggle
          label="LLM response"
          open={response.open}
          panelId={responseId}
          onToggle={response.toggle}
        />
      </div>
      {input.open && (
        <AnalysisJsonPanel
          id={inputId}
          slot={input.slot}
          ariaLabel={`LLM input JSON for ${stage}`}
        />
      )}
      {response.open && (
        <AnalysisJsonPanel
          id={responseId}
          slot={response.slot}
          ariaLabel={`LLM response JSON for ${stage}`}
        />
      )}
    </article>
  )
}

function AnalysisLlmExchanges({
  analysisInfo,
  exchanges,
}: {
  analysisInfo: NotebookAnalysisInfo
  exchanges: readonly NotebookAnalysisLlmExchange[]
}) {
  const exchangeLoadRef = useRef<
    Promise<NotebookAnalysisLlmExchange[]> | null
  >(null)
  const loadExchanges = (): Promise<NotebookAnalysisLlmExchange[]> => {
    if (!analysisInfo.outputUrl) {
      return Promise.reject(
        new Error('Complete JSON is unavailable for this run.'),
      )
    }
    if (!exchangeLoadRef.current) {
      const load = fetch(analysisInfo.outputUrl)
        .then(async (response) => {
          if (!response.ok) {
            throw new Error(`Unable to load complete JSON (${response.status})`)
          }
          return response.json() as Promise<unknown>
        })
        .then((outputJson) => {
          const loaded = notebookAnalysisLlmExchanges(outputJson)
          if (loaded.length === 0) {
            throw new Error('The saved analysis has no recorded LLM exchange.')
          }
          return loaded
        })
      exchangeLoadRef.current = load.catch((loadError: unknown) => {
        exchangeLoadRef.current = null
        throw loadError
      })
    }
    return exchangeLoadRef.current
  }
  const loadExchangeValue = async (
    index: number,
    key: AnalysisExchangeKey,
  ): Promise<unknown> => {
    const loaded = await loadExchanges()
    const exchange = loaded[index]
    if (!exchange) {
      throw new Error('The saved LLM exchange could not be found.')
    }
    return exchange[key]
  }

  return (
    <section className="analysis-llm" aria-label="LLM exchanges">
      <header className="analysis-heading">
        <span className="dock-section-label">LLM exchange</span>
        <span className="analysis-heading-meta">
          {`${exchanges.length} ${exchanges.length === 1 ? 'call' : 'calls'}`}
        </span>
      </header>
      {exchanges.map((exchange, index) => (
        <AnalysisLlmCall
          key={`${exchange.stage}-${index}`}
          exchange={exchange}
          index={index}
          onLoad={(key) => loadExchangeValue(index, key)}
        />
      ))}
    </section>
  )
}

function AnalysisClipCard({
  clip,
  asset,
  durationSeconds,
}: {
  clip: NotebookCell
  asset: NotebookCellInspectorAsset | undefined
  durationSeconds: number | null
}) {
  const facts = [
    sourceCellTypeLabel(clip),
    durationSeconds ? formatMediaTime(durationSeconds) : null,
  ].filter(Boolean).join(' · ')

  return (
    <section className="analysis-clip" aria-label="Analyzed clip">
      <span className="dock-section-label">Analyzed clip</span>
      <div className="analysis-clip-card">
        <SourceCellThumb cell={clip} asset={asset} />
        <span className="analysis-clip-copy">
          <strong>{notebookGridTag(clip.slot)}</strong>
          <small>{facts}</small>
        </span>
      </div>
    </section>
  )
}

function AnalysisShotStats({
  shots,
}: {
  shots: readonly AnalysisShotDuration[]
}) {
  const longest = analysisLongestShot(shots)

  return (
    <dl className="analysis-stats">
      <div>
        <dt>Shots</dt>
        <dd>{shots.length}</dd>
      </div>
      {longest && (
        <div>
          <dt>Longest</dt>
          <dd>
            {`${formatShotSeconds(longest.durationSeconds)} · shot ${String(longest.ordinal).padStart(2, '0')}`}
          </dd>
        </div>
      )}
    </dl>
  )
}

function AnalysisShotList({
  shots,
  sourceDurationSeconds,
}: {
  shots: NotebookAnalysisInfo['shots']
  sourceDurationSeconds: number
}) {
  return (
    <section className="analysis-shots" aria-label="Shots">
      <header className="analysis-heading">
        <span className="dock-section-label">Shots</span>
        <span className="analysis-heading-meta">
          {`normalized · ${formatMediaTime(0)} – ${formatMediaTime(sourceDurationSeconds)}`}
        </span>
      </header>
      <ol className="inspector-analysis-shots">
        {shots.map((shot) => (
          <li key={shot.ordinal}>
            <span className="inspector-analysis-shot-number">
              {String(shot.ordinal).padStart(2, '0')}
            </span>
            <strong>{shot.label}</strong>
            <time>
              {`${formatMediaTime(shot.startSeconds)} – ${formatMediaTime(shot.endSeconds)}`}
            </time>
            <span className="analysis-shot-length">
              {formatShotSeconds(shot.durationSeconds)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}

function AnalysisViewToggle({
  view,
  shotCount,
  callCount,
  onChange,
}: {
  view: AnalysisView
  shotCount: number
  callCount: number
  onChange: (view: AnalysisView) => void
}) {
  return (
    <div
      className="dock-segmented analysis-view-toggle"
      role="group"
      aria-label="Analysis view"
    >
      <button
        type="button"
        aria-pressed={view === 'shots'}
        onClick={() => onChange('shots')}
      >
        {`Shots · ${shotCount}`}
      </button>
      <button
        type="button"
        aria-pressed={view === 'calls'}
        onClick={() => onChange('calls')}
      >
        {`LLM calls · ${callCount}`}
      </button>
    </div>
  )
}

function AnalysisCellInspector({
  cell,
  cells,
  edges,
  asset,
  cellAssets,
  versionAssets,
  busy,
  deleting,
  onSetInput,
  onDelete,
}: Pick<
  NotebookCellInspectorProps,
  | 'cell'
  | 'cells'
  | 'edges'
  | 'asset'
  | 'cellAssets'
  | 'versionAssets'
  | 'busy'
  | 'deleting'
  | 'onUpdate'
  | 'onSetInput'
  | 'onDelete'
>) {
  const artifactIds = notebookOutputVersionArtifactIds(
    cell.inputs,
    cell.outputArtifactId,
  )
  const versionKey = artifactIds.join(':')
  const currentArtifactId = cell.outputArtifactId ?? artifactIds.at(-1) ?? ''
  const [selection, setSelection] = useState<{
    artifactId: string
    cellId: string
    currentArtifactId: string
    versionKey: string
  } | null>(null)
  const [view, setView] = useState<AnalysisView>('shots')
  const selectedArtifactId = (
    selection?.cellId === cell.id
    && selection.currentArtifactId === currentArtifactId
    && selection.versionKey === versionKey
  )
    ? selection.artifactId
    : currentArtifactId
  const assetById = new Map(
    (versionAssets ?? []).map((versionAsset) => [
      versionAsset.artifactId,
      versionAsset,
    ]),
  )
  if (asset) assetById.set(asset.artifactId, asset)
  const effectiveArtifactId = (
    artifactIds.includes(selectedArtifactId)
    && assetById.has(selectedArtifactId)
  )
    ? selectedArtifactId
    : currentArtifactId
  const previewAsset = assetById.get(effectiveArtifactId) ?? asset
  const info = previewAsset?.analysisInfo
  const shots = info?.shots
    .slice()
    .sort((left, right) => left.ordinal - right.ordinal) ?? []
  const exchanges = info ? analysisExchanges(info) : []
  const activeView: AnalysisView = exchanges.length > 0 ? view : 'shots'
  const clip = analysisClipCell(cell, cells, edges)
  const clipAsset = clip ? cellAssets?.get(clip.id) : undefined

  return (
    <div
      className="inspector-body inspector-analysis-body"
      data-analysis-view={activeView}
    >
      {clip && (
        <AnalysisClipCard
          clip={clip}
          asset={clipAsset}
          durationSeconds={clipAsset?.duration ?? info?.sourceDurationSeconds ?? null}
        />
      )}
      <div className="analysis-side">
        {info && <AnalysisShotStats shots={shots} />}
        {artifactIds.length > 1 && (
          <OutputVersionSelector
            artifactIds={artifactIds}
            availableArtifactIds={new Set(assetById.keys())}
            currentArtifactId={cell.outputArtifactId}
            selectedArtifactId={effectiveArtifactId}
            outputLabel="Analysis"
            onSelect={(artifactId) => {
              setSelection({
                artifactId,
                cellId: cell.id,
                currentArtifactId,
                versionKey,
              })
            }}
          />
        )}
        <InputSources
          cell={cell}
          cells={cells}
          edges={edges}
          busy={busy}
          cellAssets={cellAssets}
          onSetInput={onSetInput}
        />
        <CellCleanupActions
          busy={busy}
          deleting={deleting}
          onDelete={onDelete}
        />
      </div>
      {exchanges.length > 0 && (
        <AnalysisViewToggle
          view={activeView}
          shotCount={shots.length}
          callCount={exchanges.length}
          onChange={setView}
        />
      )}
      {info ? (
        <AnalysisShotList
          shots={shots}
          sourceDurationSeconds={info.sourceDurationSeconds}
        />
      ) : (
        <div className="analysis-empty">
          <span>Analysis pending</span>
          <p>Run the connected Analyze cell to populate normalized shots.</p>
        </div>
      )}
      {info && exchanges.length > 0 && (
        <AnalysisLlmExchanges
          key={effectiveArtifactId}
          analysisInfo={info}
          exchanges={exchanges}
        />
      )}
    </div>
  )
}

type ExecutableRunPlacement = 'header' | 'runs' | 'foot'

type CellFooterTone = 'ready' | 'working' | 'blocked' | 'failed' | 'dirty'

type CellFooterStatus = {
  tone: CellFooterTone
  text: string
  keys: boolean
  className?: string
}

const LOCAL_RUN_CELL_TYPES = new Set<NotebookCell['type']>([
  'concat',
  'extract_audio',
  'splice',
  'split_video',
])

function executableRunPlacement(
  hasHeaderHost: boolean,
  compact: boolean,
): ExecutableRunPlacement {
  if (!hasHeaderHost) return 'runs'
  return compact ? 'foot' : 'header'
}

function runsOnThisComputer(cell: NotebookCell): boolean {
  return cell.provider === 'local' || LOCAL_RUN_CELL_TYPES.has(cell.type)
}

function firstErrorLine(error: string): string {
  return error.split('\n').map((line) => line.trim()).find(Boolean) ?? error
}

function generationWarningText({
  actionAvailable,
  actionCompatible,
  inputError,
  modeCompatible,
  savedModel,
  settingsMessage,
}: {
  actionAvailable: boolean
  actionCompatible: boolean
  inputError: string | null
  modeCompatible: boolean
  savedModel: string
  settingsMessage: string | null
}): string {
  if (!actionAvailable) {
    return savedModel
      ? `${savedModel} is no longer available. Choose a replacement model.`
      : 'This saved action is unavailable. Choose a supported model.'
  }
  if (inputError) return inputError
  if (!actionCompatible) {
    return 'This model does not accept the current inputs. Choose a compatible model or change the connections.'
  }
  if (!modeCompatible) {
    return 'This generation type does not match the current inputs. Choose a compatible type or change the connections.'
  }
  return settingsMessage ?? 'Complete the required generation settings before running.'
}

function generatorFooterStatus({
  blocked,
  failed,
  previewFailed,
  previewLoading,
  runDisabled,
  working,
}: {
  blocked: string | null
  failed: string | null
  previewFailed: boolean
  previewLoading: boolean
  runDisabled: boolean
  working: boolean
}): CellFooterStatus {
  if (working) return { tone: 'working', text: 'Generating…', keys: false }
  if (blocked) return { tone: 'blocked', text: blocked, keys: false, className: 'inspector-generation-warning' }
  if (failed) return { tone: 'failed', text: `Run failed · ${firstErrorLine(failed)}`, keys: !runDisabled }
  if (previewFailed) return { tone: 'blocked', text: 'The payload preview failed. Retry it before generating.', keys: false }
  if (previewLoading) return { tone: 'working', text: 'Updating the payload preview…', keys: false }
  return { tone: 'ready', text: 'Ready', keys: !runDisabled }
}

function executableFooterStatus({
  dirty,
  failed,
  runDisabled,
  saveOnRun,
  valid,
  working,
}: {
  dirty: boolean
  failed: boolean
  runDisabled: boolean
  saveOnRun: boolean
  valid: boolean
  working: boolean
}): CellFooterStatus {
  if (working) return { tone: 'working', text: 'Applying…', keys: false }
  if (dirty && !valid) {
    return { tone: 'blocked', text: saveOnRun ? 'Check timing values before running' : 'Check timing values before saving', keys: false }
  }
  if (dirty) {
    return { tone: 'dirty', text: saveOnRun ? 'Changes apply when this action runs' : 'Unsaved changes', keys: saveOnRun && !runDisabled }
  }
  if (failed) return { tone: 'failed', text: 'The last run failed', keys: !runDisabled }
  return { tone: 'ready', text: 'Ready', keys: !runDisabled }
}

function CellSignal() {
  return (
    <span className="dock-signal" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  )
}

function CellFooterIcon({ tone }: { tone: CellFooterTone }) {
  if (tone === 'working') return <CellSignal />
  if (tone === 'blocked') return <Ban size={14} aria-hidden="true" />
  if (tone === 'failed') return <CircleAlert size={14} aria-hidden="true" />
  return <Check size={14} aria-hidden="true" />
}

function CellFooterStatusLine({
  runLabel,
  status,
}: {
  runLabel: string | null
  status: CellFooterStatus
}) {
  return (
    <span
      className={['dock-footer-status', 'cell-footer-status', status.className ?? ''].filter(Boolean).join(' ')}
      data-tone={status.tone}
      role="status"
    >
      <CellFooterIcon tone={status.tone} />
      <span className="cell-footer-status-text">{status.text}</span>
      {status.keys && runLabel && (
        <span className="cell-footer-keys" aria-hidden="true">
          <kbd>⌘↵</kbd> {runLabel.toLowerCase()} · <kbd>Esc</kbd> close
        </span>
      )}
    </span>
  )
}

function CellRunAction({
  busy,
  busyLabel,
  cost,
  disabled,
  label,
  placement,
  title,
  onRun,
}: {
  busy: boolean
  busyLabel: string
  cost: string | null
  disabled: boolean
  label: string
  placement: ExecutableRunPlacement
  title: string
  onRun: () => void
}) {
  const shortcut = 'Meta+Enter Control+Enter'
  if (placement === 'foot') {
    return (
      <section className="cell-primary-bar" aria-label="Primary cell action">
        <button
          type="button"
          className="dock-primary-wide"
          aria-busy={busy}
          aria-keyshortcuts={shortcut}
          title={title}
          disabled={disabled}
          onClick={onRun}
        >
          <span className="dock-primary-wide-label">
            {busy ? <><CellSignal />{busyLabel}</> : label}
          </span>
          {cost && <span className="dock-primary-wide-cost">{cost}</span>}
        </button>
      </section>
    )
  }
  return (
    <section
      className={placement === 'header' ? 'dock-header-action' : 'inspector-cell-actions'}
      aria-label="Primary cell action"
    >
      <button
        type="button"
        className={placement === 'header' ? 'dock-primary' : 'inspector-run-action'}
        aria-busy={busy}
        aria-keyshortcuts={shortcut}
        title={title}
        disabled={disabled}
        onClick={onRun}
      >
        {busy ? <><CellSignal />{busyLabel}</> : label}
        {!busy && <kbd aria-hidden="true">⌘↵</kbd>}
      </button>
    </section>
  )
}

function CellRunErrorCard({
  copyLabel,
  error,
  onCopy,
}: {
  copyLabel: string
  error: string
  onCopy: () => void
}) {
  return (
    <section className="inspector-run-error" role="alert" aria-label="Cell run error">
      <header className="inspector-run-error-header">
        <CircleAlert size={14} aria-hidden="true" />
        <strong>Run failed</strong>
        <button
          type="button"
          className="dock-button-quiet"
          aria-label="Copy run error"
          title="Copy run error"
          onClick={onCopy}
        >
          <span aria-live="polite">{copyLabel}</span>
        </button>
      </header>
      <pre className="inspector-run-error-log">{error}</pre>
    </section>
  )
}

function CellOutputLine({
  cell,
  cells,
  edges,
}: {
  cell: NotebookCell
  cells: readonly NotebookCell[]
  edges: readonly NotebookEdge[]
}) {
  const tagOf = (cellId: string, include: (candidate: NotebookCell) => boolean) => {
    const found = cells.find((candidate) => candidate.id === cellId)
    return found && include(found) ? [notebookGridTag(found.slot)] : []
  }
  const outputs = edges.flatMap((edge) => edge.source === cell.id && edge.targetInput === 'media'
    ? tagOf(edge.target, () => true)
    : [])
  if (outputs.length === 0) return null
  const inputs = [...new Set(edges.flatMap((edge) => edge.target === cell.id
    ? tagOf(edge.source, (candidate) => candidate.type !== 'analysis')
    : []))]
  return (
    <p className="cell-output-line">
      <Check size={15} aria-hidden="true" />
      <span>
        Output lands in <span className="cell-output-address">{outputs.join(', ')}</span>
        {inputs.length > 0 && ` · ${inputs.join(', ')} ${inputs.length === 1 ? 'is' : 'are'} not changed`}
      </span>
    </p>
  )
}

function ExecutableCellInspector({
  headerActionHost,
  notebookId,
  bookId,
  assetTools,
  sourceVisible,
  cell,
  cells,
  edges,
  asset,
  cellAssets,
  artifactAssets,
  status,
  error,
  busy,
  deleting,
  onUpdate,
  onSetInput,
  onSetInputs,
  onRun,
  onDelete,
  onOpenFullscreen,
  onPreviewPayload,
  initialGenerationPreview,
  onSelectSource,
  generationActions = [],
  generationSettingsMemory,
  onRememberProvider,
  generationModelMemory,
  mentionAssets = [],
  voiceCatalog,
}: Pick<
  NotebookCellInspectorProps,
  | 'headerActionHost'
  | 'notebookId'
  | 'bookId'
  | 'assetTools'
  | 'sourceVisible'
  | 'cell'
  | 'cells'
  | 'edges'
  | 'asset'
  | 'cellAssets'
  | 'status'
  | 'error'
  | 'busy'
  | 'deleting'
  | 'onUpdate'
  | 'onSetInput'
  | 'onSetInputs'
  | 'onRun'
  | 'onDelete'
  | 'onOpenFullscreen'
  | 'onPreviewPayload'
  | 'initialGenerationPreview'
  | 'onSelectSource'
  | 'generationActions'
  | 'generationSettingsMemory'
  | 'onRememberProvider'
  | 'generationModelMemory'
  | 'mentionAssets'
  | 'voiceCatalog'
> & {
  artifactAssets: ReadonlyMap<string, NotebookCellInspectorAsset>
}) {
  const formId = useId()
  const dock = useContext(ComposerDockContext)
  const allGenerationControls = generationActions.flatMap((candidate) =>
    candidate.controls)
  const storedDraft = persistedCellFormDraft(cell, allGenerationControls)
  const openedDraft = openedCellFormDraft(cell, cells, edges, generationActions,
    rememberedGenerationModel(generationModelMemory, cell.type))
  const [draft, setDraft] = useState(openedDraft)
  const [followedPrompt, setFollowedPrompt] = useState(openedDraft.prompt)
  const [synced, setSynced] = useState<CellFormSync>(() => ({ stored: storedDraft, draft }))
  let visibleDraft = draft
  const automaticPrompt = visibleDraft.prompt === followedPrompt
  if (!sameCellFormDraft(storedDraft, synced.stored)) {
    const next = {
      stored: storedDraft,
      draft: openedDraft,
    }
    setSynced(next)
    visibleDraft = rebaseCellFormDraft(draft, synced, next)
    setDraft(visibleDraft)
    if (automaticPrompt) setFollowedPrompt(visibleDraft.prompt)
  }
  if (
    automaticPrompt
    && visibleDraft.prompt === followedPrompt
    && openedDraft.prompt !== followedPrompt
  ) {
    visibleDraft = { ...visibleDraft, prompt: openedDraft.prompt }
    setFollowedPrompt(openedDraft.prompt)
    setDraft(visibleDraft)
  }
  const [saving, setSaving] = useState(false)
  const ensureVoiceCatalog = () => {
    if (!voiceCatalog) return
    void voiceCatalog.ensureLoaded().catch(() => undefined)
  }
  const [copyResult, setCopyResult] = useState<{
    error: string
    state: 'copied' | 'failed'
  } | null>(null)
  const [promptCopyState, setPromptCopyState] = useState<
    'idle' | 'copied' | 'failed'
  >('idle')
  const promptFieldRef = useRef<HTMLDivElement | null>(null)
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const promptLayerRef = useRef<HTMLDivElement | null>(null)
  const promptPreviewRequestRef = useRef(0)
  const [promptCaret, setPromptCaret] = useState(draft.prompt.length)
  const [promptSuggestionIndex, setPromptSuggestionIndex] = useState(0)
  // The menu opens only while a mention is being typed. Opening a cell whose
  // prompt already ends in one, or clicking back into the text beside it, must
  // not raise it — nothing was asked for.
  const [promptMentionOpen, setPromptMentionOpen] = useState(false)
  const [promptMentionPreview, setPromptMentionPreview] = useState<{
    key?: string
    error: string | null
    loading: boolean
    value: unknown
  }>({ error: null, loading: false, value: undefined })
  const textCell = cell.type === 'prompt'
    || cell.type === 'analyze'
    || cell.type === 'generate_video'
    || cell.type === 'generate_image'
    || cell.type === 'generate_audio'
  const generationCell = cell.type === 'generate_video'
    || cell.type === 'generate_image'
    || cell.type === 'generate_audio'
  const generationCellType = isNotebookGenerationCellType(cell.type)
    ? cell.type
    : null
  const generationSelection: GenerationSelection = {
    provider: draft.provider,
    model: draft.model,
    operation: draft.operation,
    tool: draft.tool,
  }
  const connectedGenerationInputs = generationCellType
    ? generationConnectedInputs(cell.id, cells, edges)
    : []
  const imageEdit = cell.tool === 'edit_image_subjects'
  const inspectorGenerationActions = imageEdit
    ? generationActions.filter((candidate) => candidate.tool === cell.tool)
        .map((candidate) => ({
          ...candidate,
          inputContract: {
            modes: candidate.inputContract.modes.filter((mode) =>
              mode.id === cell.inputs?.generationMode),
          },
        }))
    : generationActions
  const compatibleActions = generationCellType
    ? compatibleGenerationActions(
        inspectorGenerationActions,
        generationCellType,
        connectedGenerationInputs,
        imageEdit,
      )
    : []
  const selectedGenerationAction = generationCellType
    ? generationActionForSelection(
        inspectorGenerationActions,
        generationCellType,
        generationSelection,
      )
    : null
  const generationActionCompatible = Boolean(
    selectedGenerationAction
    && generationActionIsCompatible(
      selectedGenerationAction,
      connectedGenerationInputs,
    ),
  )
  const compatibleModes = selectedGenerationAction
    ? compatibleGenerationModes(
        selectedGenerationAction,
        connectedGenerationInputs,
      )
    : []
  const compatibleModeIds = new Set(compatibleModes.map((mode) => mode.id))
  const effectiveGenerationMode = selectedGenerationAction
    ? initialGenerationMode(
        selectedGenerationAction,
        connectedGenerationInputs,
        draft.generationMode,
      )
    : ''
  const generationModeCompatible = Boolean(
    selectedGenerationAction
    && generationModeIsCompatible(
      selectedGenerationAction,
      effectiveGenerationMode,
      connectedGenerationInputs,
    ),
  )
  const generationModeOptions = selectedGenerationAction?.inputContract.modes
    ?? []
  const selectedInputMode = generationModeOptions.find((mode) => mode.id === effectiveGenerationMode)
  const generationInputError = selectedInputMode
    ? generationModeInputError(selectedInputMode, connectedGenerationInputs)
    : null
  const generationAttachments = selectedGenerationAction
    ? generationInputAttachments(
        selectedGenerationAction,
        effectiveGenerationMode,
        cell.id,
        cells,
        edges,
      )
    : []
  const generationControls = selectedGenerationAction?.controls ?? []
  const generationSettingsMessage = generationSettingsError(
    generationControls,
    draft.generationSettings,
    selectedGenerationAction?.model,
    effectiveGenerationMode,
  ) ?? insertVideoReviewError(draft.model, draft.generationSettings, edges.filter((edge) => edge.target === cell.id).map((edge) => ({
    type: cells.find((source) => source.id === edge.source)?.type ?? '',
    targetInput: edge.targetInput,
    asset: cellAssets?.get(edge.source) ?? null,
  })))
  const generationSettingsValid = generationSettingsMessage === null
  const generationCompatible = generationActionCompatible
    && generationModeCompatible
    && generationSettingsValid
  const generationPickerActions = selectedGenerationAction
    && !generationActionCompatible
    && !compatibleActions.some((candidate) =>
      candidate.id === selectedGenerationAction.id)
    ? [selectedGenerationAction, ...compatibleActions]
    : compatibleActions
  const selectedGenerationValue = selectedGenerationAction?.id
    ?? draft.tool
  const cyclicInputMentions = useMemo(
    () => notebookCyclicInputMentionValues(cells, edges, cell.id),
    [cell.id, cells, edges],
  )
  const promptInputMentions = generationInputMentionSources(cell.id, cells, edges, effectiveGenerationMode)
  const promptSuggestionInput = draft.prompt.slice(0, promptCaret)
  const promptSuggestionRows = generationCell
    ? generationInputMentionRows(promptInputMentions, mentionAssets, promptSuggestionInput)
    : mentionMenuRows(mentionAssets, cells, promptSuggestionInput, cyclicInputMentions)
  const promptSuggestionItems: AutocompleteItem[] = promptSuggestionRows.map((row) => ({
    type: 'mention',
    value: row.value,
    label: row.label,
    description: row.description,
    caption: row.caption,
    thumbnailSrc: row.thumbnailUrl,
    mediaKind: row.mediaKind ?? undefined,
    empty: row.empty,
    colorScheme: 'amber',
  }))
  const showPromptSuggestions = promptMentionOpen
    && promptSuggestionItems.length > 0
  const action = notebookCellActionPresentation(
    generationCell
      ? {
          ...cell,
          provider: draft.provider,
          model: draft.model,
          operation: draft.operation,
          tool: draft.tool,
        }
      : cell,
    status,
  )
  const previewCell = cell.type === 'character'
    || generationCell
    || cell.type === 'extract_audio'
  const actionCell = isActionCellType(cell.type)
  const dirty = cellFormIsDirty(cell, draft, generationControls)
  const valid = cellFormIsValid(cell, draft)
    && (!generationCell || generationCompatible)
  const runLabel = generationCell
    ? 'Generate'
    : action
    ? notebookCellInspectorActionLabel(cell.type, action.label)
    : null
  const saveOnRun = (actionCell || generationCell) && Boolean(runLabel)
  const runError = error
    ?? 'This action failed, but no error details were recorded.'
  const copyState = copyResult?.error === runError ? copyResult.state : 'idle'
  const copyLabel = copyState === 'copied'
    ? 'Copied'
    : copyState === 'failed'
      ? 'Retry copy'
      : 'Copy'
  const promptCopyLabel = promptCopyState === 'copied'
    ? 'Copied'
    : promptCopyState === 'failed'
      ? 'Retry copy'
      : 'Copy'

  const generationPreviewDraft = (
    value: CellFormDraft,
    inputEdges = edges,
  ): GenerationPreviewDraft => {
    const selected = generationCellType
      ? generationActionForSelection(inspectorGenerationActions, generationCellType, value)
      : null
    const inputs = generationConnectedInputs(cell.id, cells, inputEdges)
    const generationMode = selected
      ? initialGenerationMode(selected, inputs, value.generationMode)
      : value.generationMode
    return {
      prompt: value.prompt,
      provider: value.provider,
      model: value.model,
      operation: value.operation,
      tool: value.tool,
      inputs: generationInputsForDraft(cell, {
        ...value,
        generationMode,
        generationSettings: effectiveGenerationSettings(
          selected?.controls ?? [],
          value.generationSettings,
          selected?.model,
          generationMode,
        ),
      }, allGenerationControls),
    }
  }
  const previewKey = (value: CellFormDraft, inputEdges = edges) => {
    const preview = generationPreviewDraft(value, inputEdges)
    return JSON.stringify([
      {
        ...preview,
        inputs: {
          generationMode: preview.inputs.generationMode,
          generationSettings: preview.inputs.generationSettings,
        },
      },
      inputEdges.filter((edge) => edge.target === cell.id)
        .map((edge) => [edge.source, edge.targetInput]).sort(),
    ])
  }
  const currentPreviewKey = previewKey(draft)
  const [initialPreviewKey] = useState(currentPreviewKey)
  const generationPreview = promptMentionPreview.key !== undefined
    ? promptMentionPreview
    : initialGenerationPreview ?? promptMentionPreview
  const generationPreviewStale = (promptMentionPreview.key ?? initialPreviewKey) !== currentPreviewKey
  const generationPreviewFailed = generationCell && !generationPreviewStale && Boolean(generationPreview.error)
  const loadGenerationPreview = async (
    value = draft,
    inputEdges = edges,
  ): Promise<unknown> => {
    if (!onPreviewPayload) throw new Error('Payload preview is unavailable')
    const requestId = ++promptPreviewRequestRef.current
    const key = previewKey(value, inputEdges)
    const selected = generationCellType
      ? generationActionForSelection(generationActions, generationCellType, value)
      : null
    const previewMode = selected
      ? initialGenerationMode(selected, generationConnectedInputs(cell.id, cells, inputEdges), value.generationMode)
      : value.generationMode
    const settingsError = generationSettingsError(
      selected?.controls ?? [],
      value.generationSettings,
      selected?.model,
      previewMode,
    )
    if (settingsError) {
      if (promptPreviewRequestRef.current === requestId) {
        setPromptMentionPreview({
          key,
          error: settingsError,
          loading: false,
          value: undefined,
        })
      }
      throw new Error(settingsError)
    }
    setPromptMentionPreview({ key, error: null, loading: true, value: undefined })
    try {
      const preview = await onPreviewPayload(
        cell.id,
        generationPreviewDraft(value, inputEdges),
      )
      if (promptPreviewRequestRef.current === requestId) {
        setPromptMentionPreview({ key, error: null, loading: false, value: preview })
      }
      return preview
    } catch (error) {
      if (promptPreviewRequestRef.current === requestId) {
        setPromptMentionPreview({
          key,
          error: error instanceof Error ? error.message : String(error),
          loading: false,
          value: undefined,
        })
      }
      throw error
    }
  }
  const promptPreviewRefresh = useGenerationPreviewRefresh((value: CellFormDraft = draft, inputEdges: NotebookEdge[] = edges) => {
    if (generationCell && onPreviewPayload) {
      void loadGenerationPreview(value, inputEdges).catch(() => undefined)
    }
  }, cell.id)
  const refreshGenerationPreview = promptPreviewRefresh.run
  const requestPromptMentionPreview = (prompt: string) => {
    promptPreviewRequestRef.current += 1
    setPromptMentionPreview((current) => ({ ...current, loading: false }))
    if (generationCell && onPreviewPayload) promptPreviewRefresh.schedule({ ...draft, prompt })
  }
  const updatePrompt = (prompt: string, caret: number) => {
    setPromptCopyState('idle')
    setDraft((current) => ({ ...current, prompt }))
    setPromptCaret(caret)
    setPromptSuggestionIndex(0)
    setPromptMentionOpen(true)
    requestPromptMentionPreview(prompt)
  }
  const applyHistoryPrompt = (prompt: string) => {
    setPromptCopyState('idle')
    setDraft((current) => ({ ...current, prompt }))
    setPromptCaret(prompt.length)
    setPromptMentionOpen(false)
    requestPromptMentionPreview(prompt)
  }
  const promptHistory = usePromptHistory({
    call: assetTools,
    bookId,
    surface: generationCell ? generationPromptSurface(cell.type) : null,
    prompt: draft.prompt,
    onApply: applyHistoryPrompt,
  })
  const insertPromptSuggestion = (suggestion: AutocompleteItem) => {
    const beforeCaret = draft.prompt.slice(0, promptCaret)
    const mentionStart = beforeCaret.lastIndexOf('@')
    if (mentionStart < 0) return
    const before = draft.prompt.slice(0, mentionStart)
    const after = draft.prompt.slice(promptCaret)
    const separator = !after || /^\s/u.test(after) ? '' : ' '
    const prompt = `${before}${suggestion.value}${separator}${after}`
    const caret = before.length + suggestion.value.length + separator.length
    updatePrompt(prompt, caret)
    setPromptMentionOpen(false)
    requestAnimationFrame(() => {
      promptTextareaRef.current?.focus({ preventScroll: true })
      promptTextareaRef.current?.setSelectionRange(caret, caret)
    })
  }

  const updateDraft = <Field extends keyof CellFormDraft,>(
    field: Field,
    value: CellFormDraft[Field],
  ) => {
    setDraft((current) => ({ ...current, [field]: value }))
  }
  const updateGenerationAction = (actionId: string, modeId?: string) => {
    const selected = generationPickerActions.find((candidate) =>
      candidate.id === actionId)
    if (!selected) return
    if (cell.type === 'generate_audio'
      && selected.controls.some((control) => control.name === 'voice_id')) {
      ensureVoiceCatalog()
    }
    const generationMode = modeId ?? initialGenerationMode(selected, connectedGenerationInputs, imageEdit ? draft.generationMode : '')
    const next = {
      ...draft,
      ...generationSelectionForAction(selected),
      generationMode,
      prompt: remapGenerationInputPrompt(draft.prompt,
        generationInputMentions(cell.id, cells, edges, effectiveGenerationMode),
        generationInputMentions(cell.id, cells, edges, generationMode)),
      generationSettings: stickySettingsFor(
        controlsForMode(selected.model, generationMode, selected.controls),
        { ...generationSettingsMemory, ...stickySettingsFrom(draft.generationSettings) },
      ),
    }
    setDraft(next)
    refreshGenerationPreview(next)
  }
  const updateGenerationSetting = (
    name: string,
    value: GenerationControlValue | undefined,
  ) => {
    const generationSettings = { ...draft.generationSettings }
    if (value === undefined) delete generationSettings[name]
    else generationSettings[name] = value
    const next = { ...draft, generationSettings }
    setDraft(next)
    refreshGenerationPreview(next)
  }
  const copyRunError = async () => {
    try {
      await navigator.clipboard.writeText(runError)
      setCopyResult({ error: runError, state: 'copied' })
    } catch {
      setCopyResult({ error: runError, state: 'failed' })
    }
  }
  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(draft.prompt)
      setPromptCopyState('copied')
    } catch {
      setPromptCopyState('failed')
    }
  }
  const save = async () => {
    if (!dirty || !valid) return
    setSaving(true)
    try {
      await onUpdate(cellFormPatch(
        cell,
        { ...draft, generationMode: effectiveGenerationMode },
        generationControls,
        allGenerationControls,
      ))
    } finally {
      setSaving(false)
    }
  }
  const saveAndRun = async () => {
    if (
      !saveOnRun
      || busy
      || saving
      || action?.disabled
      || !valid
      || generationPreviewFailed
      || (generationCell && promptMentionPreview.loading)
    ) return
    setSaving(true)
    try {
      if (generationCell) {
        try {
          promptPreviewRefresh.cancel()
          const preview = await loadGenerationPreview()
          if (providerPayloadPreviewMentions(preview).promptLeaks.length > 0) {
            return
          }
        } catch {
          return
        }
      }
      await persistAndRunNotebookCell({
        cellId: cell.id,
        dirty,
        valid,
        patch: cellFormPatch(
          cell,
          { ...draft, generationMode: effectiveGenerationMode },
          generationControls,
          allGenerationControls,
        ),
        onUpdate,
        onRun,
      })
    } finally {
      setSaving(false)
    }
  }

  const incomingEdges = edges.filter((edge) => edge.target === cell.id)
  const inputMentionTokens = new Map(
    generationInputMentions(cell.id, cells, edges, effectiveGenerationMode).map((mention) =>
      [`${mention.sourceCellId}:${mention.targetInput}`, mention.token]),
  )
  const sourceFor = (
    sourceCellId: string,
    targetInput: string,
    targetLabel = attachmentTargetLabel(targetInput),
    mention?: string,
  ): GenerationReviewSource[] => {
    const source = cells.find((candidate) => candidate.id === sourceCellId)
    return source ? [{
      cellId: source.id,
      address: notebookGridAddress(source.slot),
      type: source.type,
      targetInput,
      targetLabel,
      ...(mention ? { mention } : {}),
      asset: cellAssets?.get(source.id) ?? null,
    }] : []
  }
  const generationSources = incomingEdges.flatMap((edge) =>
    sourceFor(
      edge.source,
      edge.targetInput,
      attachmentTargetLabel(generationModeInputTarget(effectiveGenerationMode, 'image', edge.targetInput)),
      inputMentionTokens.get(`${edge.source}:${edge.targetInput}`),
    ))
  const generationSourceOptions = generationAttachments.flatMap((attachment) =>
    sourceFor(
      attachment.sourceCellId,
      attachment.targetInput,
      attachmentTargetLabel(attachment.target),
    ))
  const unavailableTitle = draft.model || draft.tool || 'No compatible models'
  const editorAction: NotebookGenerationAction = selectedGenerationAction ?? {
    id: draft.model || draft.tool,
    tool: draft.tool,
    provider: draft.provider,
    providerLabel: draft.provider,
    family: { id: draft.model || draft.tool, title: unavailableTitle },
    model: draft.model,
    operation: draft.operation,
    title: unavailableTitle,
    ...(draft.model ? { retired: true } : {}),
    cellTypes: generationCellType ? [generationCellType] : [],
    isDefault: false,
    defaultPriority: 0,
    controls: [],
    inputContract: { modes: [] },
  }
  const generationEditorActions = selectedGenerationAction
    ? generationPickerActions
    : [editorAction, ...generationPickerActions]
  const generationEditorCompatible = (candidate: NotebookGenerationAction) =>
    generationActionIsCompatible(candidate, connectedGenerationInputs)
  const generationEditorSiblingModes = (candidate: NotebookGenerationAction) =>
    compatibleGenerationModes(candidate, connectedGenerationInputs)
  const generationEditorDraft = {
    action: editorAction,
    cell: { ...cell, ...generationPreviewDraft(draft) },
    connections: incomingEdges.map((edge) => ({
      sourceCellId: edge.source,
      targetInput: edge.targetInput,
    })),
    sourceCellIds: generationSources.map((source) => source.cellId),
    sourceAddresses: generationSources.map((source) => source.address),
  }
  const slotKinds = slotSourceKinds(cells)
  const storedInputParams = cellInputParams(cell)
  const currentSlotConnections: SlotConnection[] = incomingEdges
    .filter((edge) => slotKinds.has(edge.source))
    .map((edge) => {
      const params = storedInputParams[edge.targetInput]
      return params
        ? { sourceCellId: edge.source, targetInput: edge.targetInput, params }
        : { sourceCellId: edge.source, targetInput: edge.targetInput }
    })
  const slotContext: SlotLayoutContext | null = onSetInputs && selectedInputMode?.inputs
    ? {
        mode: { inputs: selectedInputMode.inputs, limits: selectedInputMode.limits ?? [] },
        modeId: effectiveGenerationMode || undefined,
        kinds: slotKinds,
        settings: generationSettingsWithDefaults(
          selectedGenerationAction
            ? controlsForMode(selectedGenerationAction.model, effectiveGenerationMode, selectedGenerationAction.controls)
            : [],
          draft.generationSettings,
        ),
      }
    : null
  const editGenerationInputs = async (edit: SlotEdit) => {
    if (!slotContext || !onSetInputs) return
    const layout = slotLayout(currentSlotConnections, slotContext)
    const change = slotLayoutConnections(applySlotEdit(layout, edit, slotKinds), layout)
    if (slotConnectionsEqual(currentSlotConnections, change.connections)) return
    const nextEdges = [
      ...edges.filter((edge) => edge.target !== cell.id || !slotKinds.has(edge.source)),
      ...change.connections.map((connection) => ({
        id: `${connection.sourceCellId}:${connection.targetInput}`,
        source: connection.sourceCellId,
        target: cell.id,
        targetInput: connection.targetInput,
      })),
    ]
    const remapped = remapSlotPrompt(draft.prompt, cell.id, cells, currentSlotConnections, change)
    const planningModel = draft.model.trim()
    const savedPrompt = await onSetInputs(
      change.connections,
      planningModel !== '' && planningModel !== (cell.model ?? '').trim() ? planningModel : undefined,
    )
    const prompt = savedPrompt !== null && draft.prompt === (cell.prompt ?? '') ? savedPrompt : remapped
    const legacySettings = slotLegacySettingNames(slotContext.mode)
    const withoutLegacy = (settings: CellFormDraft['generationSettings']) =>
      Object.fromEntries(Object.entries(settings).filter(([name]) => !legacySettings.has(name)))
    setDraft((current) => ({
      ...current,
      prompt: current.prompt === draft.prompt ? prompt : current.prompt,
      generationSettings: withoutLegacy(current.generationSettings),
    }))
    refreshGenerationPreview({
      ...draft,
      prompt,
      generationSettings: withoutLegacy(draft.generationSettings),
    }, nextEdges)
  }
  const slotEditor: GenerationSlotEditor | undefined = slotContext
    ? {
        layout: slotLayout(currentSlotConnections, slotContext),
        context: slotContext,
        cells: new Map(cells.flatMap((candidate) =>
          sourceFor(candidate.id, '').map((source) => [candidate.id, source] as const))),
        tokens: inputMentionTokens,
        board: [...new Set(generationSourceOptions.map((option) => option.cellId))],
        onEdit: (edit) => {
          void editGenerationInputs(edit)
        },
      }
    : undefined
  const changeGenerationSource = async (
    targetInput: string,
    sourceCellId: string | null,
  ) => {
    const retained = edges.filter((edge) =>
      edge.target !== cell.id || edge.targetInput !== targetInput)
    const nextEdges = sourceCellId
      ? [...retained, { id: targetInput, source: sourceCellId, target: cell.id, targetInput }]
      : retained
    const next = {
      ...draft,
      prompt: remapGenerationInputPrompt(draft.prompt,
        generationInputMentions(cell.id, cells, edges, effectiveGenerationMode),
        generationInputMentions(cell.id, cells, nextEdges, effectiveGenerationMode)),
    }
    await onSetInput(targetInput, sourceCellId)
    setDraft(next)
    refreshGenerationPreview(next, nextEdges)
  }
  const promptEditor = textCell ? (
    <section className="inspector-prompt-field">
      <header className="inspector-prompt-header">
        <h3>Prompt</h3>
        {generationCell && (
          <PromptHistoryControls history={promptHistory} disabled={busy || saving} />
        )}
        <button
          type="button"
          className={`dock-button-quiet inspector-prompt-copy${promptCopyState === 'copied' ? ' copied' : ''}`}
          aria-label={promptCopyState === 'copied'
            ? 'Prompt copied'
            : promptCopyState === 'failed'
              ? 'Retry copying prompt'
              : 'Copy prompt'}
          title={promptCopyState === 'copied'
            ? 'Prompt copied'
            : promptCopyState === 'failed'
              ? 'Retry copying prompt'
              : 'Copy prompt'}
          disabled={!draft.prompt}
          onClick={() => void copyPrompt()}
        >
          {promptCopyState === 'copied'
            ? <Check size={14} aria-hidden="true" />
            : <Copy size={14} aria-hidden="true" />}
          <span aria-live="polite">{promptCopyLabel}</span>
        </button>
      </header>
      <div className="inspector-prompt-editor" ref={promptFieldRef}>
        {generationCell && (
          <PromptTokenLayer layerRef={promptLayerRef} prompt={draft.prompt} sources={promptTokenSources(slotEditor)} />
        )}
        {showPromptSuggestions && (
          <AutocompleteDropdown
            items={promptSuggestionItems}
            selectedIndex={promptSuggestionIndex}
            onSelect={insertPromptSuggestion}
            onHover={setPromptSuggestionIndex}
            anchorRef={promptFieldRef}
            preferAbove={false}
          />
        )}
        <textarea
          ref={promptTextareaRef}
          aria-label="Prompt"
          className="inspector-prompt-textarea"
          value={draft.prompt}
          disabled={generationCell && (busy || saving)}
          aria-invalid={generationCell && !generationPreviewStale && providerPayloadPreviewMentions(generationPreview.value).promptLeaks.length > 0}
          rows={generationCell ? 3 : 8}
          onChange={(event) => updatePrompt(
            event.target.value,
            event.target.selectionStart,
          )}
          onClick={(event) => setPromptCaret(event.currentTarget.selectionStart)}
          onSelect={(event) => setPromptCaret(event.currentTarget.selectionStart)}
          onScroll={(event) => syncPromptTokenLayer(promptLayerRef.current, event)}
          onBlur={() => setPromptMentionOpen(false)}
          onKeyDown={(event) => {
            if (!showPromptSuggestions) {
              if (generationCell) promptHistory.handlePromptKeyDown(event)
              return
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setPromptSuggestionIndex((current) =>
                (current + 1) % promptSuggestionItems.length)
              return
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              setPromptSuggestionIndex((current) =>
                (current - 1 + promptSuggestionItems.length)
                % promptSuggestionItems.length)
              return
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault()
              insertPromptSuggestion(
                promptSuggestionItems[promptSuggestionIndex]!,
              )
              return
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              setPromptMentionOpen(false)
            }
          }}
        />
      </div>
    </section>
  ) : null

  const runDisabled = busy
    || saving
    || Boolean(action?.disabled)
    || !valid
    || generationPreviewFailed
    || (generationCell && promptMentionPreview.loading)
    || (!saveOnRun && dirty)
  const runBusy = (saveOnRun && saving) || Boolean(action?.disabled)
  const { onKeyDown } = useConfirmSheetKeys({
    applyFormId: formId,
    applyDisabled: runDisabled,
    applyScopeSelector: '.composer-notebook-dock',
    busy: busy || saving,
    enabled: Boolean(dock),
    onCancel: () => dock?.hide(),
  })
  const compact = useConfirmSheetCompact()
  const runPlacement = executableRunPlacement(Boolean(headerActionHost), compact)
  const localRun = runsOnThisComputer(cell)
  const estimate = generationEstimateView(generationPreview.value, {
    loading: generationPreview.loading,
    stale: generationPreviewStale,
    error: generationPreview.error,
  })
  const runCost = generationCell
    ? [estimate.qualifier, estimate.amount].filter(Boolean).join(' ')
    : localRun ? 'Free' : null
  const runTitle = action?.disabled
    ? 'A run is already in progress for this cell'
    : generationCell && !generationCompatible
      ? 'Check the generation type and required settings'
      : !saveOnRun && dirty
        ? 'Save changes before running'
        : `${runLabel ?? 'Run'} (⌘Enter / Ctrl+Enter)`
  const runCell = () => {
    if (saveOnRun) {
      void saveAndRun()
      return
    }
    void onRun(cell.id)
  }
  const runAction = runLabel && (action || generationCell) ? (
    <CellRunAction
      placement={runPlacement}
      label={runLabel}
      busyLabel={generationCell ? 'Generating…' : 'Applying…'}
      busy={runBusy}
      cost={runCost}
      disabled={runDisabled}
      title={runTitle}
      onRun={runCell}
    />
  ) : null

  const submitCellForm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saveOnRun) {
      void saveAndRun()
      return
    }
    void save()
  }
  const runFailed = status === 'error' || Boolean(error)
  const runErrorSection = runFailed ? (
    <CellRunErrorCard copyLabel={copyLabel} error={runError} onCopy={() => void copyRunError()} />
  ) : null
  const headerRun = runPlacement === 'header' && headerActionHost
    ? createPortal(runAction, headerActionHost)
    : null

  if (generationCell) {
    const generationBlocked = !draft.tool && !draft.model
      ? 'No generation model matches the current inputs.'
      : (selectedGenerationValue || draft.model) && !generationCompatible
        ? generationWarningText({
            actionAvailable: Boolean(selectedGenerationAction),
            actionCompatible: generationActionCompatible,
            inputError: generationInputError,
            modeCompatible: generationModeCompatible,
            savedModel: draft.model,
            settingsMessage: generationSettingsMessage,
          })
        : null
    return (
      <div className="generation-cell-inspector" onKeyDown={onKeyDown}>
        {headerRun}
        <form
          id={formId}
          className="generation-cell-form"
          aria-busy={saving}
          onSubmit={submitCellForm}
        >
          <GenerationBody
            actions={generationEditorActions}
            busy={busy || saving}
            draft={generationEditorDraft}
            modes={generationModeOptions}
            compatibleModeIds={compatibleModeIds}
            isActionCompatible={generationEditorCompatible}
            siblingModes={generationEditorSiblingModes}
            sourceVisible={sourceVisible}
            notebookId={notebookId}
            doltArtifactAssets={artifactAssets}
            preview={generationPreview.value}
            previewError={generationPreview.error}
            previewLoading={generationPreview.loading}
            previewStale={generationPreviewStale}
            sources={generationSources}
            sourceOptions={generationSourceOptions}
            slotEditor={slotEditor}
            voiceCatalog={voiceCatalog}
            promptEditor={promptEditor}
            inputFooter={asset ? (
              <div className="generation-cell-output">
                <span className="dock-section-label">Output</span>
                <NotebookCellMedia
                  asset={asset}
                  address={notebookGridAddress(cell.slot)}
                  allowFullscreen={asset.type === 'image' || asset.type === 'video' || asset.type === 'final'}
                  onOpenFullscreen={onOpenFullscreen}
                />
              </div>
            ) : undefined}
            onActionChange={updateGenerationAction}
            onRememberProvider={onRememberProvider}
            onAddSource={(sourceCellId, targetInput) => {
              if (targetInput) void changeGenerationSource(targetInput, sourceCellId)
            }}
            onRemoveSource={(_sourceCellId, targetInput) => {
              if (targetInput) void changeGenerationSource(targetInput, null)
            }}
            onSelectSource={(cellId) => onSelectSource?.(cellId)}
            onModeChange={(generationMode) => {
              const next = {
                ...draft,
                generationMode,
                prompt: remapGenerationInputPrompt(draft.prompt,
                  generationInputMentions(cell.id, cells, edges, effectiveGenerationMode),
                  generationInputMentions(cell.id, cells, edges, generationMode)),
              }
              setDraft(next)
              refreshGenerationPreview(next)
            }}
            onPromptChange={(prompt) => updatePrompt(prompt, prompt.length)}
            onRefreshPreview={() => refreshGenerationPreview()}
            onSettingChange={updateGenerationSetting}
          />
          {runPlacement === 'runs' ? runAction : null}
          {runErrorSection}
        </form>
        <footer className="dock-footer cell-dock-footer">
          <CellFooterStatusLine
            runLabel={runLabel}
            status={generatorFooterStatus({
              blocked: generationBlocked,
              failed: runFailed ? runError : null,
              previewFailed: generationPreviewFailed,
              previewLoading: promptMentionPreview.loading,
              runDisabled,
              working: runBusy,
            })}
          />
          <span className="dock-footer-cost cell-footer-cost">
            <CellUsageCost bookId={bookId} call={assetTools} cellId={cell.id} collapsible />
          </span>
          {runPlacement === 'foot' ? runAction : null}
        </footer>
      </div>
    )
  }

  const cleanup = (
    <CellCleanupActions
      busy={busy}
      deleting={deleting}
      onDelete={onDelete}
    />
  )
  const splitPoints = cell.type === 'split_video'
    && (cell.operation === 'split_at_points' || cell.operation === 'split_ranges')
  return (
    <div className="inspector-body inspector-executable-body" onKeyDown={onKeyDown}>
      {headerRun}
      <div className="inspector-executable-inputs">
        {asset && previewCell && (
          <NotebookCellMedia
            asset={asset}
            address={notebookGridAddress(cell.slot)}
            allowFullscreen={asset.type === 'image'
              || asset.type === 'video'
              || asset.type === 'final'}
            onOpenFullscreen={onOpenFullscreen}
          />
        )}
        <InputSources
          cell={cell}
          cells={cells}
          edges={edges}
          busy={busy}
          cellAssets={cellAssets}
          onSetInput={onSetInput}
        />
      </div>
      {!compact && cleanup}
      <form
        id={formId}
        className="inspector-cell-form"
        aria-busy={saving}
        onSubmit={submitCellForm}
      >
        {promptEditor}
        {splitPoints && (
          <SplitCellPoints
            cutPoints={Array.isArray(cell.inputs?.cutPointsSeconds) ? cell.inputs.cutPointsSeconds : null}
          />
        )}
        {cell.type === 'split_video' && !splitPoints && (
          <SplitCellRange
            assets={cellAssets}
            busy={busy || saving}
            cell={cell}
            cells={cells}
            edges={edges}
            startSeconds={draft.startSeconds}
            endSeconds={draft.endSeconds}
            onChange={updateDraft}
          />
        )}
        {cell.type === 'splice' && draft.operation === 'splice_video' && (
          <SpliceCellPreview
            bookId={bookId}
            assetTools={assetTools}
            cell={cell}
            cells={cells}
            edges={edges}
            cellAssets={cellAssets}
            overlap={draft.overlap}
            busy={busy || saving}
            onOverlapChange={(value) => updateDraft('overlap', value)}
          />
        )}
        {!saveOnRun && (
          <button
            type="submit"
            className="inspector-save-button"
            aria-busy={saving || undefined}
            disabled={busy || saving || !dirty || !valid}
          >
            {saving ? <BusyIndicator size={15} /> : <Save size={15} />}
            <span>{saving ? 'Saving…' : 'Save changes'}</span>
          </button>
        )}
        <CellOutputLine cell={cell} cells={cells} edges={edges} />
      </form>
      <div className="inspector-executable-runs">
        {runPlacement === 'runs' ? runAction : null}
        {runErrorSection && <span className="dock-section-label">Last run</span>}
        {runErrorSection}
      </div>
      <footer className="dock-footer inspector-executable-foot">
        <CellFooterStatusLine
          runLabel={runLabel}
          status={executableFooterStatus({
            dirty,
            failed: runFailed,
            runDisabled,
            saveOnRun,
            valid,
            working: runBusy,
          })}
        />
        <span className="dock-footer-cost cell-footer-cost" data-free={localRun || undefined}>
          {localRun
            ? 'Free'
            : <CellUsageCost bookId={bookId} call={assetTools} cellId={cell.id} collapsible />}
        </span>
        {compact && cleanup}
        {runPlacement === 'foot' ? runAction : null}
      </footer>
    </div>
  )
}

function spliceClip(
  slot: 'first' | 'second',
  cell: NotebookCell,
  cells: NotebookCell[],
  edges: NotebookEdge[],
  cellAssets: ReadonlyMap<string, NotebookCellInspectorAsset> | undefined,
): (SplicePreviewClip & { artifactId: string }) | null {
  const edge = edges.find((candidate) =>
    candidate.target === cell.id && candidate.targetInput === slot)
  const source = edge ? cells.find((candidate) => candidate.id === edge.source) : undefined
  const asset = source ? cellAssets?.get(source.id) : undefined
  if (!source || !asset?.mediaUrl || (asset.type !== 'video' && asset.type !== 'final')) return null
  return {
    artifactId: asset.artifactId,
    address: `@${notebookGridAddress(source.slot)}`,
    mediaUrl: asset.mediaUrl,
    width: asset.width,
    height: asset.height,
    duration: asset.duration,
  }
}

function SpliceCellPreview({
  bookId,
  assetTools,
  cell,
  cells,
  edges,
  cellAssets,
  overlap,
  busy,
  onOverlapChange,
}: {
  bookId: string
  assetTools: NotebookCellInspectorProps['assetTools']
  cell: NotebookCell
  cells: NotebookCell[]
  edges: NotebookEdge[]
  cellAssets: ReadonlyMap<string, NotebookCellInspectorAsset> | undefined
  overlap: string
  busy: boolean
  onOverlapChange: (value: string) => void
}) {
  const overlapId = useId()
  const first = spliceClip('first', cell, cells, edges, cellAssets)
  const second = spliceClip('second', cell, cells, edges, cellAssets)
  const preview = useSplicePreview({
    call: assetTools ?? null,
    target: first && second
      ? { bookId, firstAssetId: first.artifactId, secondAssetId: second.artifactId }
      : null,
  })
  if (!first || !second) {
    return (
      <div className="dock-field splice-overlap-field">
        <label htmlFor={overlapId}>Overlap seconds</label>
        <input
          id={overlapId}
          type="number"
          min="0"
          step="0.01"
          value={overlap}
          disabled={busy}
          onChange={(event) => onOverlapChange(event.target.value)}
        />
        <p className="dock-help">
          Connect finished videos to first and second to preview the cut.
        </p>
      </div>
    )
  }
  return (
    <SplicePreview
      key={`${first.artifactId}/${second.artifactId}`}
      first={first}
      second={second}
      overlap={overlap}
      busy={busy}
      match={preview.match}
      loading={preview.loading}
      error={preview.error}
      onRetry={preview.retry}
      onOverlapChange={onOverlapChange}
    />
  )
}

function relativeTimeLabel(value: number | string): string | null {
  const ms = typeof value === 'number' ? value : Date.parse(value)
  if (!Number.isFinite(ms)) return null
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (seconds < 5) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  return new Date(ms).toLocaleDateString()
}

function absoluteTimeLabel(value: number | string): string | undefined {
  const ms = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toLocaleString() : undefined
}

function isInFlightGenerationStatus(status: GenerationStatus): boolean {
  return status === 'dispatched' || status === 'awaiting_provider'
}

function liveGenerationAttemptId(
  attempts: readonly CellGenerationAttempt[],
  execution: NotebookCellExecution | null,
): string | null {
  if (!execution || !notebookCellIsActiveStatus(execution.status ?? '')) {
    return null
  }
  if (execution.runId) {
    const match = attempts.find((attempt) => attempt.runId === execution.runId)
    if (match) return match.attemptId
  }
  return attempts.find((attempt) => isInFlightGenerationStatus(attempt.status))
    ?.attemptId ?? null
}

function CellAssetHistoryPanel({
  revisions,
  loading,
  error,
}: {
  revisions: readonly CellAssetRevision[]
  loading: boolean
  error: string | null
}) {
  return (
    <section className="inspector-asset-history" aria-label="Asset history">
      <header className="inspector-source-meta">
        <span>History</span>
        <code>{revisions.length} revision{revisions.length === 1 ? '' : 's'}</code>
      </header>
      {loading && (
        <div className="inspector-source-status">
          <SkeletonRows count={3} label="Loading asset history…" />
        </div>
      )}
      {error && (
        <p className="inspector-source-status inspector-source-error" role="alert">{error}</p>
      )}
      {!loading && !error && revisions.length === 0 && (
        <p className="inspector-source-status">
          No revisions recorded for this asset.
        </p>
      )}
      <ol className="inspector-history">
        {revisions.map((revision, index) => (
          <li key={revision.hash}>
            <span className="inspector-history-index">
              {revisions.length - index}
            </span>
            <div className="inspector-history-text">
              <header>
                <strong>
                  {revision.operation?.replaceAll('_', ' ') ?? 'Asset revision'}
                </strong>
                <code title={revision.hash}>{revision.hash.slice(0, 8)}</code>
              </header>
              <p>{revision.message}</p>
              <small>
                <time
                  dateTime={revision.date}
                  title={absoluteTimeLabel(revision.date)}
                >
                  {relativeTimeLabel(revision.date) ?? revision.date}
                </time>
                {revision.author ? ` · ${revision.author}` : ''}
              </small>
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

function CellGenerationsPanel({
  attempts,
  currentExecution,
  loading,
  error,
  artifactAssets,
  onLoadPayload,
  onDownloadHar,
  onOpenSettings,
}: {
  attempts: readonly CellGenerationAttempt[]
  currentExecution: NotebookCellExecution | null
  loading: boolean
  error: string | null
  artifactAssets: ReadonlyMap<string, NotebookCellInspectorAsset>
  onLoadPayload?: (assetId: string) => Promise<unknown>
  onDownloadHar?: DownloadGenerationHar
  onOpenSettings?: () => void
}) {
  const liveAttemptId = liveGenerationAttemptId(attempts, currentExecution)
  const harMode = attempts.find((attempt) => attempt.har)?.har?.mode
  return (
    <section className="inspector-generations" aria-label="Generation attempts">
      <header className="inspector-source-meta">
        <span>
          <History size={14} aria-hidden="true" />
          Generations
        </span>
        <code>{attempts.length} attempt{attempts.length === 1 ? '' : 's'}</code>
        <GenerationHarActions
          generationId={null}
          status={harMode ? { mode: harMode, hasCapture: false } : null}
          onOpenSettings={onOpenSettings}
        />
      </header>
      {loading && (
        <div className="inspector-analysis-json-status">
          <SkeletonRows count={3} label="Loading generation history…" thumb pill />
        </div>
      )}
      {error && (
        <p className="inspector-run-error" role="alert">{error}</p>
      )}
      {!loading && !error && attempts.length === 0 && (
        <p className="inspector-analysis-json-status">
          No generation attempts recorded for this cell.
        </p>
      )}
      <ol className="inspector-generations-list">
        {attempts.map((attempt, index) => {
          const attemptNumber = attempts.length - index
          const previewAsset = attempt.artifactId
            ? artifactAssets.get(attempt.artifactId)
            : undefined
          const mediaAsset = previewAsset ?? (
            attempt.mediaUrl || attempt.thumbnailUrl
              ? {
                  type: attempt.mediaUrl && !attempt.thumbnailUrl
                    ? 'video'
                    : 'image',
                  mediaUrl: attempt.mediaUrl,
                  thumbnailUrl: attempt.thumbnailUrl,
                  duration: null,
                }
              : null
          )
          const lastTransition = attempt.transitions.at(-1)
          const live = liveAttemptId === attempt.attemptId
          const payloadAssetId = attempt.artifactId ?? attempt.providerArtifactId
          return (
            <li
              key={attempt.attemptId}
              className={[
                'inspector-generation-attempt',
                live ? 'inspector-generation-attempt-live' : '',
              ].filter(Boolean).join(' ')}
            >
              <div className="inspector-generation-attempt-head">
                {mediaAsset ? (
                  <div className="inspector-generation-thumb">
                    <MediaLibraryAssetPreview asset={mediaAsset} />
                  </div>
                ) : (
                  <ArtifactThumb
                    asset={previewAsset}
                    kindHint="generate_image"
                  />
                )}
                <div className="inspector-generation-facts">
                  <div className="inspector-generation-attempt-title">
                    <strong>Attempt {attemptNumber}</strong>
                    <span className={`inspector-generation-status inspector-generation-status-${attempt.status}`}>
                      {attempt.status}
                    </span>
                    {live && (
                      <span className="inspector-generation-live" role="status">
                        {currentExecution?.status ?? 'running'}
                      </span>
                    )}
                  </div>
                  <span
                    className="inspector-generation-meta"
                    title={absoluteTimeLabel(attempt.createdAt)}
                  >
                    {[
                      abbreviateGenerationPhrases(attempt.tool),
                      attempt.model,
                      relativeTimeLabel(attempt.createdAt),
                    ].filter(Boolean).join(' · ')}
                  </span>
                  {lastTransition && (
                    <code
                      className="inspector-generation-commit"
                      title={lastTransition.commitHash}
                    >
                      commit {lastTransition.commitHash.slice(0, 8)}
                    </code>
                  )}
                  {(attempt.resolvedPrompt || attempt.prompt) && (
                    <p title={attempt.resolvedPrompt ?? attempt.prompt ?? undefined}>
                      {(attempt.resolvedPrompt ?? attempt.prompt ?? '').slice(0, 160)}
                    </p>
                  )}
                  {attempt.transitions.length > 0 && (
                    <ol
                      className="inspector-generation-timeline"
                      aria-label={`Attempt ${attemptNumber} status timeline`}
                    >
                      {attempt.transitions.map((transition, transitionIndex) => (
                        <li key={`${transition.commitHash}:${transitionIndex}`}>
                          <span
                            className={`inspector-generation-timeline-dot inspector-generation-timeline-dot-${transition.status}`}
                            aria-hidden="true"
                          />
                          <span>{transition.status}</span>
                          <time
                            dateTime={transition.commitDate}
                            title={absoluteTimeLabel(transition.commitDate)}
                          >
                            {relativeTimeLabel(transition.commitDate)}
                          </time>
                        </li>
                      ))}
                    </ol>
                  )}
                  {attempt.error && (
                    <p
                      className="inspector-generation-error"
                      role={attempt.status === 'failed' ? 'alert' : undefined}
                    >
                      {attempt.error}
                    </p>
                  )}
                  {attempt.providerTask && <ProviderTaskLink task={attempt.providerTask} />}
                  <GenerationHarActions
                    generationId={attempt.attemptId}
                    status={attempt.har}
                    captureOffHint={false}
                    onDownload={onDownloadHar}
                  />
                </div>
              </div>
              {(attempt.payload !== undefined
                || (attempt.payloadAvailable && onLoadPayload)) && (
                <AnalysisJsonDisclosure
                  label="Payload"
                  value={attempt.payload}
                  loadValue={attempt.payload === undefined
                    && payloadAssetId
                    && onLoadPayload
                    ? () => onLoadPayload(payloadAssetId)
                    : undefined}
                  ariaLabel={`Generation payload for attempt ${attemptNumber}`}
                  artifactAssets={artifactAssets}
                />
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

type SourcePane = 'history' | 'dolt'

function SourcePaneSwitch({
  pane,
  revisionCount,
  onChange,
}: {
  pane: SourcePane
  revisionCount: number | null
  onChange: (pane: SourcePane) => void
}) {
  return (
    <div className="dock-segmented inspector-source-switch" role="group" aria-label="Source view">
      <button type="button" aria-pressed={pane === 'history'} onClick={() => onChange('history')}>
        {revisionCount === null ? 'History' : `History · ${revisionCount}`}
      </button>
      <button type="button" aria-pressed={pane === 'dolt'} onClick={() => onChange('dolt')}>
        Dolt row
      </button>
    </div>
  )
}

/** History beside the raw Dolt row; a cell without output shows the row alone. */
function CellSourceView({
  notebookId,
  cell,
  artifactAssets,
  history,
}: Pick<NotebookCellInspectorProps, 'notebookId' | 'cell' | 'history'> & {
  artifactAssets: ReadonlyMap<string, NotebookCellInspectorAsset>
}) {
  const [pane, setPane] = useState<SourcePane>('dolt')
  const showHistory = Boolean(cell.outputArtifactId)
  return (
    <div
      className={showHistory
        ? 'inspector-body inspector-source-body inspector-source-split'
        : 'inspector-body inspector-source-body'}
      data-pane={showHistory ? pane : undefined}
    >
      {showHistory && (
        <SourcePaneSwitch
          pane={pane}
          revisionCount={history && !history.loading ? history.revisions.length : null}
          onChange={setPane}
        />
      )}
      {showHistory && (
        <div className="inspector-source-pane inspector-source-history-pane">
          <CellAssetHistoryPanel
            key={cell.id}
            revisions={history?.revisions ?? []}
            loading={history?.loading ?? false}
            error={history?.error ?? null}
          />
        </div>
      )}
      <div className="inspector-source-pane inspector-source-dolt-pane">
        <DoltCellSource
          key={cell.id}
          notebookId={notebookId}
          cell={cell}
          artifactAssets={artifactAssets}
        />
      </div>
    </div>
  )
}

function DownloadRecovery({ download, busy, onRetryDownload, onUseSavedVideo }: {
  download: FailedDownload
} & Pick<NotebookCellInspectorProps, 'busy' | 'onRetryDownload' | 'onUseSavedVideo'>) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <section className="inspector-body inspector-download-recovery" aria-label="Download recovery">
      <h3>
        <CircleAlert size={15} aria-hidden="true" />
        Download failed
      </h3>
      <p>{download.message}</p>
      <div className="dock-actions-row">
        {download.chromeRetryAvailable && onRetryDownload && (
          <button type="button" className="dock-button" disabled={busy} onClick={() => onRetryDownload(download.jobId, true)}>
            <RotateCcw size={15} aria-hidden="true" /> Retry with Chrome
          </button>
        )}
        {download.tiktokUrl && (
          <a className="dock-button" href={download.tiktokUrl} target="_blank" rel="noreferrer">
            <ExternalLink size={15} aria-hidden="true" /> Open TikTok post
          </a>
        )}
        {onUseSavedVideo && (
          <button type="button" className="dock-button" disabled={busy} onClick={() => input.current?.click()}>
            Choose video file
          </button>
        )}
        {onRetryDownload && (
          <button type="button" className="dock-button" disabled={busy} onClick={() => onRetryDownload(download.jobId)}>
            <RotateCcw size={15} aria-hidden="true" /> Retry download
          </button>
        )}
      </div>
      <input type="file" ref={input} hidden accept={mediaFileAccept.video} aria-label="Saved video file" onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) onUseSavedVideo?.(file)
      }} />
    </section>
  )
}

export function NotebookCellInspector({
  headerActionHost,
  notebookId,
  cell,
  cells,
  edges,
  asset,
  cellAssets,
  versionAssets,
  status,
  error,
  busy,
  deleting,
  sourceVisible,
  historyVisible = false,
  generationsVisible = false,
  generationActions,
  generationSettingsMemory,
  onRememberProvider,
  generationModelMemory,
  mediaInsightWork,
  onUpdate,
  onSetInput,
  onSetInputs,
  onRun,
  onDelete,
  onOpenFullscreen,
  onPreviewPayload,
  initialGenerationPreview,
  onSelectSource,
  onFocusInput,
  onLoadGenerationPayload,
  onInspectGenerationRequest,
  onDownloadGenerationHar,
  onOpenSettings,
  onLoadCellGenerations,
  onTranscribeAsset,
  onDubsQueued,
  onOpenGraphics,
  onLoadTranscriptJson,
  onDownloadTranscriptSrt,
  generations,
  history,
  mentionAssets,
  voiceCatalog,
  bookId,
  assetTools,
  queuedCellIds,
  runErrors,
  jobs,
  onCancelJob,
  onRetryDownload,
  onUseSavedVideo,
}: NotebookCellInspectorProps) {
  const artifactAssets = inspectorArtifactAssets(
    asset,
    cellAssets,
    versionAssets,
  )
  const generationState = mediaCellGenerationState({
    cell,
    cells,
    edges,
    queuedCellIds,
    runErrors,
    error,
    jobs,
  })

  if (sourceVisible && !isNotebookGenerationCellType(cell.type)) {
    return (
      <CellSourceView
        notebookId={notebookId}
        cell={cell}
        artifactAssets={artifactAssets}
        history={history}
      />
    )
  }

  if (historyVisible) {
    return (
      <div className="inspector-body inspector-source-body">
        <CellAssetHistoryPanel
          key={cell.id}
          revisions={history?.revisions ?? []}
          loading={history?.loading ?? false}
          error={history?.error ?? null}
        />
      </div>
    )
  }

  if (generationsVisible) {
    return (
      <div className="inspector-body inspector-source-body">
        <CellGenerationsPanel
          key={cell.id}
          attempts={generations?.attempts ?? []}
          currentExecution={generations?.currentExecution ?? null}
          loading={generations?.loading ?? false}
          error={generations?.error ?? null}
          artifactAssets={artifactAssets}
          onLoadPayload={onLoadGenerationPayload}
          onDownloadHar={onDownloadGenerationHar}
          onOpenSettings={onOpenSettings}
        />
      </div>
    )
  }

  if (cell.type === 'analysis') {
    return (
      <AnalysisCellInspector
        cell={cell}
        cells={cells}
        edges={edges}
        asset={asset}
        cellAssets={cellAssets}
        versionAssets={versionAssets}
        busy={busy}
        deleting={deleting}
        onUpdate={onUpdate}
        onSetInput={onSetInput}
        onDelete={onDelete}
      />
    )
  }

  if (cell.type === 'video' && asset?.failedDownload) {
    return <DownloadRecovery download={asset.failedDownload} busy={busy || deleting || !assetTools}
      onRetryDownload={onRetryDownload} onUseSavedVideo={onUseSavedVideo} />
  }

  const dockKind = mediaDockKind(cell.type)
  if (dockKind) {
    return (
      <MediaCellInspector
        kind={dockKind}
        cell={cell}
        cells={cells}
        edges={edges}
        asset={asset}
        cellAssets={cellAssets}
        versionAssets={versionAssets}
        busy={busy}
        deleting={deleting}
        mediaInsightWork={mediaInsightWork}
        generationState={generationState}
        cancelJobId={generationState.kind === 'queued'
          || generationState.kind === 'generating'
          ? (jobs ?? []).find((job) =>
            job.operationId === generationState.jobId
            && typeof job.id === 'number')?.id
          : undefined}
        onUpdate={onUpdate}
        onSetInput={onSetInput}
        onRun={onRun}
        onCancelJob={onCancelJob}
        onSelectSource={onSelectSource}
        onFocusInput={onFocusInput}
        onDelete={onDelete}
        onOpenFullscreen={onOpenFullscreen}
        notebookId={notebookId}
        onDubsQueued={onDubsQueued}
        onTranscribeAsset={onTranscribeAsset}
        onOpenGraphics={onOpenGraphics}
        onLoadTranscriptJson={onLoadTranscriptJson}
        onDownloadTranscriptSrt={onDownloadTranscriptSrt}
        bookId={bookId}
        assetTools={assetTools}
        artifactAssets={artifactAssets}
        onInspectGenerationRequest={onInspectGenerationRequest}
        onDownloadGenerationHar={onDownloadGenerationHar}
        onOpenSettings={onOpenSettings}
        onLoadCellGenerations={onLoadCellGenerations}
      />
    )
  }

  return (
    <ExecutableCellInspector
      headerActionHost={headerActionHost}
      notebookId={notebookId}
      bookId={bookId}
      assetTools={assetTools}
      artifactAssets={artifactAssets}
      sourceVisible={sourceVisible}
      cell={cell}
      cells={cells}
      edges={edges}
      asset={asset}
      cellAssets={cellAssets}
      status={status}
      error={error}
      busy={busy}
      deleting={deleting}
      onUpdate={onUpdate}
      onSetInput={onSetInput}
      onSetInputs={onSetInputs}
      onRun={onRun}
      onDelete={onDelete}
      onOpenFullscreen={onOpenFullscreen}
      onPreviewPayload={onPreviewPayload}
      initialGenerationPreview={initialGenerationPreview}
      onSelectSource={onSelectSource}
      generationActions={generationActions}
      generationSettingsMemory={generationSettingsMemory}
      onRememberProvider={onRememberProvider}
      generationModelMemory={generationModelMemory}
      mentionAssets={mentionAssets}
      voiceCatalog={voiceCatalog}
    />
  )
}
