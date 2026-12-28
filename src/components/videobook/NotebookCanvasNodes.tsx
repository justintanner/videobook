import './Posts.css'
import './NotebookWired.css'
import type { NotebookCellType } from 'videobook-engine'
import { frameAspectRatio } from '../../../server/src/media/frame-options'
import {
  Video,
  Image,
  AudioWaveform,
  BookOpen,
  Activity,
  Braces,
  CircleDot,
  Film,
  Upload,
  Download,
  Hourglass,
  Scissors,
  Crop,
  Rewind,
  Gauge,
  Images,
  Sparkle,
  Sparkles,
  Flag,
  Play,
  Send,
} from 'lucide-react'
import {
  cellTypeLabel,
  formatMediaTime,
  notebookSplitRange,
  notebookCellActionPresentation,
  notebookCellIsActiveStatus,
  notebookOutputVersionArtifactIds,
  isImageVideoGenerationResultCell,
} from '@/videobook/notebook-cell-presentation'
import { postPlatformName } from '@/videobook/post-delivery-review'
import { PostTile } from '@/components/videobook/PostTile'
import type { CanvasCellData, CanvasNode, RunningTakes } from '@/videobook/notebook-canvas'
import {
  isNotebookGenerationCellType,
  notebookCellFamily,
} from '@/videobook/notebook-cell-types'
import { notebookGridTag, notebookGridAddress } from '@/videobook/notebook-grid'
import { notebookGenerationInputKind } from '../../../server/src/notebook-generation-contract'
import type { AssetRecord } from '@/videobook/workspace-responses'
import {
  type PassiveMediaKind,
  dataTransferHasFiles,
  mediaFileAccept,
  passiveMediaKind,
  isEmptyPassiveMediaSlot,
} from '@/videobook/notebook-media-drop'
import {
  type MediaSlotState,
  MediaSlotContext,
  CellRunContext,
  CellActionsContext,
  PrimaryCellContext,
  GenerationCatalogContext,
  CellContextMenuContext,
  cellContextMenuId,
  TimelineContext,
  NotebookLinkBadgesContext,
} from '@/components/videobook/notebook-canvas-context'
import {
  useRef,
  useState,
  useContext,
  useEffect,
} from 'react'
import {
  type NotebookSourceSide,
  notebookSourcePortOffsets,
  notebookSourcePortId,
} from '@/videobook/notebook-routing'
import {
  Position,
  type NodeProps,
  useUpdateNodeInternals,
  Handle,
} from '@xyflow/react'
import {
  asString,
  recordValue,
  asNumber,
} from '@/videobook/value-decoders'
import {
  audioPreviewBadges,
  audioPreviewMeter,
  imagePreviewBadges,
  videoPreviewBadges,
  previewMeter,
  previewMetadataLabel,
  type CellPreviewBadge,
} from '@/videobook/cell-preview'
import { notebookTypeLane } from '../../../server/src/notebook-lanes'
import { notebookDerivedStepLabel, type NotebookRouteTag } from '@/videobook/notebook-route-tags'
import { notebookCellRole, type NotebookCellRole } from '@/videobook/notebook-cell-role'
import type { NotebookTakeChange, NotebookTakeModel } from '@/videobook/notebook-take-summary'
import { CellFlag, CellHeader } from '@/components/videobook/CellHeader'
import { CellMediaInfo } from '@/components/videobook/CellMediaInfo'
import { AnalysisCellSummary } from '@/components/videobook/AnalysisCellSummary'
import { CellMediaFrame } from '@/components/videobook/CellMediaFrame'
import { PublishedPostTileChrome } from '@/components/videobook/PublishedPostChrome'
import { CellStateOverlay } from '@/components/videobook/cell-overlays/CellStateOverlay'
import { CellClockDock } from '@/components/videobook/cell-overlays/CellClockOverlay'
import {
  compactGenerationModel,
  compactGenerationModelLabel,
  generationIdentity,
  generationProviderLabel,
  generationPromptSegments,
  type PromptSegment,
} from '@/videobook/output-generation'
import { cellStateFlag, type CellStateFlag } from '@/videobook/cell-state-flag'
import { NotebookTimeline } from '@/components/videobook/NotebookTimeline'
import type { NotebookLinkBadge } from '@/videobook/notebook-link-groups'

function CellIcon({ kind }: { kind: NotebookCellType }) {
  if (kind === 'video' || kind === 'generate_video' || kind === 'split_video') {
    return <Video size={14} />
  }
  if (kind === 'image' || kind === 'generate_image') {
    return <Image size={14} />
  }
  if (kind === 'audio' || kind === 'extract_audio' || kind === 'generate_audio') {
    return <AudioWaveform size={14} />
  }
  if (kind === 'prompt') return <BookOpen size={14} />
  if (kind === 'analyze') return <Activity size={14} />
  if (kind === 'analysis') return <Braces size={14} />
  if (kind === 'character') return <CircleDot size={14} />
  if (kind === 'post') return <Flag size={14} />
  return <Film size={14} />
}

function CellStateIcon({ kind, status }: { kind: NotebookCellType; status: string }) {
  if (status === 'queued' || status.startsWith('render-queued')) return <Hourglass size={14} />
  if (status === 'downloading') return <Download size={14} />
  if (status === 'uploading') return <Upload size={14} />
  if (status === 'trimming') return <Scissors size={14} />
  if (status === 'cropping') return <Crop size={14} />
  if (status === 'reversing') return <Rewind size={14} />
  if (status === 'changing-speed') return <Gauge size={14} />
  return <CellIcon kind={kind} />
}

function emptyCellLabel(data: CanvasCellData): string {
  if (isNotebookGenerationCellType(data.kind)) {
    return data.tool ?? data.model ?? data.operation ?? 'Choose a generation action'
  }
  if (data.kind === 'video' || data.kind === 'image' || data.kind === 'audio') {
    return `Select ${data.kind} media`
  }
  if (data.kind === 'character') return 'Select a character'
  if (data.kind === 'extract_audio') return 'Connect a video to extract audio'
  if (data.kind === 'analysis') return 'Run the connected Analyze cell'
  if (data.kind === 'split_video') return 'Configure a video range'
  if (data.kind === 'concat') return 'Connect clip:0 and clip:1'
  if (data.kind === 'splice') return 'Connect first and second'
  return data.prompt || notebookGridTag(data.slot)
}

function assetPreviewUrl(asset: AssetRecord | undefined): string | null {
  return asset?.thumbnailUrl ?? asset?.mediaUrl ?? null
}

function SplitFramePreview({
  asset,
  artifactId,
  label,
  time,
}: {
  asset: AssetRecord | undefined
  artifactId: string | null
  label: string
  time: number | null
}) {
  const previewUrl = assetPreviewUrl(asset)
  return (
    <figure title={artifactId ?? label}>
      {previewUrl
        ? <img src={previewUrl} alt={`${label} frame`} loading="lazy" decoding="async" />
        : <Film size={24} aria-hidden />}
      <figcaption>
        <strong>{label}</strong>
        <span>{time === null ? 'Frame pending' : formatMediaTime(time)}</span>
      </figcaption>
    </figure>
  )
}

function SplitVideoPreview({ data }: { data: CanvasCellData }) {
  const range = notebookSplitRange(data.inputs)
  return (
    <div className="cell-split-frames">
      <SplitFramePreview
        asset={data.splitFrames?.first.asset}
        artifactId={data.splitFrames?.first.artifactId ?? null}
        label="First"
        time={range?.startSeconds ?? null}
      />
      <SplitFramePreview
        asset={data.splitFrames?.last.asset}
        artifactId={data.splitFrames?.last.artifactId ?? null}
        label="Last"
        time={range?.endSeconds ?? null}
      />
    </div>
  )
}

function slotDetail(state: MediaSlotState | undefined): string {
  if (state?.operation === 'upload') return state.fileName ?? 'Uploading your file'
  if (state?.operation === 'attach') return 'From recent media'
  return 'Recent media or drop a file'
}

function MediaSlotTile({
  cellId,
  address,
  kind,
  ready,
  state,
  onFile,
  onFileError,
  onOpenLibrary,
}: {
  cellId: string
  address: string
  kind: PassiveMediaKind
  ready: boolean
  state: MediaSlotState | undefined
  onFile: (cellId: string, file: File) => void
  onFileError: (cellId: string, message: string) => void
  onOpenLibrary: (cellId: string) => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const busy = state?.operation !== null && state?.operation !== undefined

  const acceptFiles = (files: FileList | null) => {
    if (busy || !ready) return
    const selected = files ? [...files] : []
    if (selected.length !== 1) {
      onFileError(cellId, 'Choose one file for this media slot.')
      return
    }
    onFile(cellId, selected[0]!)
  }

  return (
    <section
      className={`cell-media-slot nodrag nowheel${dragging ? ' cell-media-slot-dragging' : ''}`}
      aria-label={`Empty ${kind} media slot`}
      onDragEnter={(event) => {
        if (!dataTransferHasFiles(event.dataTransfer)) return
        event.preventDefault()
        event.stopPropagation()
        setDragging(true)
      }}
      onDragLeave={(event) => {
        if (!dataTransferHasFiles(event.dataTransfer)) return
        event.preventDefault()
        event.stopPropagation()
        setDragging(false)
      }}
      onDragOver={(event) => {
        if (!dataTransferHasFiles(event.dataTransfer)) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = ready && !busy ? 'copy' : 'none'
      }}
      onDrop={(event) => {
        if (!dataTransferHasFiles(event.dataTransfer)) return
        event.preventDefault()
        event.stopPropagation()
        setDragging(false)
        if (!busy) acceptFiles(event.dataTransfer.files)
      }}
    >
      <button
        type="button"
        className="cell-media-slot-library"
        disabled={busy || !ready}
        onClick={(event) => {
          event.stopPropagation()
          onOpenLibrary(cellId)
        }}
      >
        {busy ? <span className="cell-media-slot-spinner" aria-hidden="true" /> : <Images size={22} />}
        <strong>{busy ? 'Attaching media…' : `Add ${kind}`}</strong>
        <span className={busy ? 'cell-media-slot-file' : undefined}>{slotDetail(state)}</span>
      </button>
      <button
        type="button"
        className="cell-media-slot-upload"
        disabled={busy || !ready}
        onClick={(event) => {
          event.stopPropagation()
          inputRef.current?.click()
        }}
      >
        <Upload size={13} />Upload file
      </button>
      <input
        ref={inputRef}
        className="cell-media-slot-input"
        type="file"
        accept={mediaFileAccept[kind]}
        disabled={busy || !ready}
        onChange={(event) => {
          acceptFiles(event.target.files)
          event.target.value = ''
        }}
      />
      {dragging && (
        <span className="cell-media-slot-release" aria-hidden="true">
          <Upload size={26} strokeWidth={1.6} />
          <strong>Release to add</strong>
          <span>Drops into {address}</span>
        </span>
      )}
      {state?.error && <span className="cell-media-slot-error" role="alert">{state.error}</span>}
    </section>
  )
}

const cellSourcePortSides = [
  'left',
  'right',
  'bottom',
] as const satisfies readonly NotebookSourceSide[]

const cellSourceRoutePorts = cellSourcePortSides.flatMap((side) =>
  notebookSourcePortOffsets.map((offset, index) => ({
    id: notebookSourcePortId(side, index),
    position: side === 'left'
      ? Position.Left
      : side === 'right'
        ? Position.Right
        : Position.Bottom,
    style: side === 'bottom'
      ? { left: `${offset * 100}%` }
      : { top: `${offset * 100}%` },
  })))

function promptTokenFamily(token: string): 'image' | 'video' | 'audio' {
  if (token.startsWith('video')) return 'video'
  if (token.startsWith('audio')) return 'audio'
  return 'image'
}

function placedPromptSegments(prompt: string): Array<PromptSegment & { start: number }> {
  return generationPromptSegments(prompt).reduce<Array<PromptSegment & { start: number }>>(
    (placed, segment) => {
      const previous = placed.at(-1)
      const start = previous ? previous.start + previous.text.length : 0
      return [...placed, { ...segment, start }]
    },
    [],
  )
}

function GenerationPromptText({ prompt }: { prompt: string }) {
  return placedPromptSegments(prompt).map((segment) => segment.token
    ? (
      <span key={segment.start} className="cell-prompt-token" data-family={promptTokenFamily(segment.token)}>
        {segment.text}
      </span>
    )
    : <span key={segment.start}>{segment.text}</span>)
}

function promptInvitation(kind: NotebookCellType): string {
  if (kind === 'generate_image') return 'Describe the image.'
  if (kind === 'generate_audio') return 'Describe the sound.'
  return 'Describe the shot.'
}

function GenerationRecipe({
  kind,
  provider,
  modelLine,
  modelTitle,
  settings,
  prompt,
  promptRequired,
}: {
  kind: NotebookCellType
  provider: string | null
  modelLine: string | null
  modelTitle: string | null
  settings: readonly string[]
  prompt: string | null
  promptRequired: boolean
}) {
  if (!modelLine) {
    return (
      <div className="cell-copy cell-generation-choose">
        <Sparkle size={26} fill="currentColor" strokeWidth={0} aria-hidden="true" />
        <strong>Choose a generation action</strong>
        <span>Open the cell to pick a model</span>
      </div>
    )
  }
  const settingsLine = [provider, ...settings].filter((part): part is string => Boolean(part)).join(' · ')
  return (
    <div className="cell-gen-recipe">
      <span className="cell-generation-model">
        <span className="cell-model-line" title={modelTitle ?? modelLine}>{modelLine}</span>
        {settingsLine && <span className="cell-gen-settings" title={settingsLine}>{settingsLine}</span>}
      </span>
      <div className={`cell-gen-prompt-box${prompt ? '' : ' cell-gen-prompt-box-empty'}`}>
        {prompt
          ? <p className="cell-gen-prompt" title={prompt}><GenerationPromptText prompt={prompt} /></p>
          : (
            <span className="cell-gen-prompt cell-generation-prompt-empty">
              {promptRequired
                ? (
                  <>
                    {promptInvitation(kind)} Name inputs like{' '}
                    <span className="cell-prompt-token" data-family="image">@image1</span>.
                  </>
                )
                : 'Prompt optional'}
            </span>
          )}
      </div>
    </div>
  )
}

function takesLabel(count: number): string {
  if (count === 0) return 'No takes yet'
  return `${count} ${count === 1 ? 'take' : 'takes'} →`
}

function GenerationFoot({
  takeCount,
  flag,
  runLabel,
  disabled,
  onRun,
}: {
  takeCount: number
  flag: CellStateFlag | null
  runLabel: string | null
  disabled: boolean
  onRun: () => void
}) {
  return (
    <div className="cell-gen-foot">
      {flag ? <CellFlag flag={flag} /> : <span className="cell-gen-takes">{takesLabel(takeCount)}</span>}
      {runLabel && (
        <button
          type="button"
          className="cell-run-button cell-gen-run nodrag"
          disabled={disabled}
          onClick={(event) => {
            event.stopPropagation()
            onRun()
          }}
        >
          <Play size={10} fill="currentColor" strokeWidth={0} aria-hidden="true" />
          {runLabel}
        </button>
      )}
    </div>
  )
}

function generationSettingsLine(
  mode: string | null,
  duration: string | null,
  aspectRatio: string | null,
): string[] {
  return [
    mode,
    duration ? (/^\d+(\.\d+)?$/.test(duration) ? `${duration}s` : duration) : null,
    aspectRatio,
  ].filter((setting): setting is string => Boolean(setting))
}

function runningTakesDetail(runningTakes: RunningTakes): string {
  return `${runningTakes.count} ${runningTakes.count === 1 ? 'take' : 'takes'} running`
}

function timestampValue(value: string | undefined): number | null {
  const parsed = value ? Date.parse(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

function generationDurationSetting(settings: Record<string, unknown> | null): string | null {
  if (!settings) return null
  return asString(settings.duration)
    ?? asString(settings.duration_seconds)
    ?? (typeof settings.duration === 'number' ? String(settings.duration) : null)
}

function generationModeLabel(mode: string | null): string | null {
  return mode && /^[a-z]2[a-z]$/i.test(mode) ? mode.toUpperCase() : null
}

const audioOperationModes: Readonly<Record<string, string>> = {
  sfx: 'SFX',
  speech: 'SPEECH',
  music: 'MUSIC',
  video_to_music: 'V2M',
}

function tileProviderLabel(provider: string | null | undefined): string | null {
  if (!provider) return null
  return provider === 'fal' ? 'fal' : generationProviderLabel(provider)
}

const relationSteps: ReadonlySet<string> = new Set(['Subtitles', 'Graphics', 'Edit', 'Clean OSG'])

function mediaRelation(role: NotebookCellRole, parentAddress: string | null, label: string | null): string | null {
  if (!parentAddress) return label
  if (relationSteps.has(role.label)) return `On ${parentAddress}`
  return `${role.label} of ${parentAddress}`
}

function mediaMeta(kind: string, badges: readonly CellPreviewBadge[]): string {
  const aspect = badges.find((badge) => badge.key === 'aspect')?.label
  return aspect ? `${kind} · ${aspect}` : kind
}

function catalogTitle(entry: NotebookTakeModel, titleOf: (model: string) => string | undefined): string | undefined {
  if (!entry.model) return undefined
  const prefixed = entry.provider && !entry.model.includes(':') ? `${entry.provider}:${entry.model}` : null
  return titleOf(entry.model) ?? (prefixed ? titleOf(prefixed) : undefined)
}

function titledModelChange(change: NotebookTakeChange, titleOf: (model: string) => string | undefined): NotebookTakeChange {
  if (!change.models) return change
  const from = catalogTitle(change.models.from, titleOf)
  const to = catalogTitle(change.models.to, titleOf)
  return from && to ? { ...change, value: `${from} → ${to}` } : change
}

const noLinkBadges: readonly NotebookLinkBadge[] = []

function firstAddress(routes: readonly NotebookRouteTag[] | undefined): string | null {
  return routes?.[0]?.address ?? null
}

function CellRoleIcon({ data, generationCell }: { data: CanvasCellData; generationCell: boolean }) {
  if (generationCell) return <Sparkles aria-hidden="true" />
  if (data.kind === 'post') return <Send aria-hidden="true" />
  return <CellStateIcon kind={data.kind} status={data.status} />
}

export function CellNode({ id, data, selected }: NodeProps<CanvasNode>) {
  const slotContext = useContext(MediaSlotContext)
  const runCell = useContext(CellRunContext)
  const cellActions = useContext(CellActionsContext)
  const failedDownload = data.asset?.failedDownload
  const downloadRetry = failedDownload && (failedDownload.signInRequired && failedDownload.chromeRetryAvailable ? 'chrome' : 'standard')
  const primaryCellId = useContext(PrimaryCellContext)
  const generationCatalog = useContext(GenerationCatalogContext)
  const contextMenu = useContext(CellContextMenuContext)
  const linkBadges = useContext(NotebookLinkBadgesContext).get(id) ?? noLinkBadges
  const updateNodeInternals = useUpdateNodeInternals()
  const primarySelected = selected && primaryCellId === id
  const mediaUrl = data.asset?.mediaUrl
  const thumbnailUrl = data.asset?.thumbnailUrl
  const targetInputs = data.targetInputs?.length ? data.targetInputs : ['input']
  const targetConnectionCount = data.targetConnectionCount ?? 0
  const targetInputConnectionCounts = data.targetInputConnectionCounts ?? {}
  const slotKind = passiveMediaKind(data.kind)
  const emptyMediaSlot = !data.pending && slotKind !== null && isEmptyPassiveMediaSlot(
    data.kind,
    data.outputArtifactId,
    targetConnectionCount,
  )
  const playableVideo = data.asset?.type === 'video' || data.asset?.type === 'final'
  const playableAudio = data.asset?.type === 'audio'
  const audioCell = data.kind === 'audio'
    || data.kind === 'extract_audio'
  const visualMediaCell = data.kind === 'video'
    || data.kind === 'image'
  const imageMediaCell = !playableVideo && data.kind === 'image'
  const textCell = data.kind === 'prompt' || data.kind === 'analyze'
  const isTopRow = data.slot.row === 0
  const handleLayoutSignature = [
    isTopRow ? 'top' : 'lower',
    ...targetInputs,
    '|',
    ...(data.sourcePorts ?? []),
  ].join('\u0000')
  useEffect(() => {
    updateNodeInternals(id)
  }, [handleLayoutSignature, id, updateNodeInternals])
  const action = notebookCellActionPresentation({
    type: data.kind,
    model: data.model,
    operation: data.operation,
    outputArtifactId: data.outputArtifactId,
    tool: data.tool,
  }, data.status)
  const inputKind = data.outputArtifactId ? notebookGenerationInputKind({ type: data.kind }) : null
  const generationCell = isNotebookGenerationCellType(data.kind)
  const generationResult = isImageVideoGenerationResultCell({
    type: data.kind,
    inputs: data.inputs,
  })
  const generationRun = generationCell || generationResult
  const generator = generationRun
    ? generationIdentity(
      data.provider ?? data.producerProvider,
      data.model ?? data.producerModel,
    )
    : null
  const catalogEntry = data.model ? generationCatalog.get(data.model) : undefined
  const compactModel = generationCell && data.model
    ? compactGenerationModel(data.model, data.provider ?? null)
    : null
  const modelLine = generationCell ? catalogEntry?.title ?? compactModel?.name ?? data.tool ?? null : null
  const headerMode = generationCell
    ? generationModeLabel(asString(data.inputs?.generationMode))
      ?? compactModel?.mode
      ?? (data.kind === 'generate_audio' && data.operation ? audioOperationModes[data.operation] ?? null : null)
    : null
  const generationSettings = generationCell
    ? recordValue(data.inputs?.generationSettings)
    : null
  const aspectRatio = frameAspectRatio(data.model ?? '', data.inputs ?? {}) ?? (generationSettings
    ? asString(generationSettings.aspect_ratio)
    : null)
  const generationDuration = generationDurationSetting(generationSettings)
  const typeLabel = cellTypeLabel(data.kind)
  const resolvedPrompt = asString(data.prompt) || asString(data.inputs?.resolvedPrompt)
  const imagePrompt = imageMediaCell
    ? resolvedPrompt ?? data.asset?.prompt ?? null
    : null
  const generationPrompt = generationCell ? data.prompt?.trim() || null : null
  const promptCell = textCell
  const address = notebookGridTag(data.slot)
  const audioPreviewInput = {
    audioInfo: data.asset?.audioInfo ?? null,
    durationSeconds: data.asset?.duration ?? null,
    hasOutput: Boolean(data.outputArtifactId),
    inputs: data.inputs,
  }
  const audioPreviewCell = audioCell && playableAudio
  const visualPreviewCell = visualMediaCell && Boolean(mediaUrl || thumbnailUrl)
  const mediaTile = visualPreviewCell && !emptyMediaSlot
  const running = notebookCellIsActiveStatus(data.status)
  const failed = data.status === 'error' || data.post?.runtime.status === 'failed'
  const audioBadges = audioPreviewCell ? audioPreviewBadges(audioPreviewInput) : []
  const audioMeter = audioPreviewCell ? audioPreviewMeter(audioPreviewInput) : null
  const visualBadges = !visualPreviewCell
    ? []
    : imageMediaCell
      ? imagePreviewBadges({
        width: data.asset?.width ?? null,
        height: data.asset?.height ?? null,
        tool: null,
        model: null,
        provenance: null,
      })
      : videoPreviewBadges({
        aspectRatio: data.videoAspectRatio ?? null,
        width: data.asset?.width ?? null,
        height: data.asset?.height ?? null,
        tool: null,
        model: null,
        provenance: null,
      })
  const visualMeter = visualPreviewCell && playableVideo
    ? previewMeter(data.videoDurationSeconds ?? data.asset?.duration ?? null)
    : null
  const visualMetadataLabel = previewMetadataLabel(typeLabel, visualBadges, visualMeter, imagePrompt)
  const derivedStep = data.derivedStep ?? notebookDerivedStepLabel(data.inputs, data.targetInputs)
  const parentAddress = firstAddress(data.incomingRoutes) ?? data.frameProvenance?.sourceAddress ?? null
  const role = notebookCellRole({
    kind: data.kind,
    ...(data.inputs === undefined ? {} : { inputs: data.inputs }),
    takeNumber: data.take?.number ?? null,
    derivedStep,
    platform: data.post ? postPlatformName(data.post) : null,
    hasParent: parentAddress !== null || Boolean(data.inputs?.producerCellId),
  })
  const outputVersions = notebookOutputVersionArtifactIds(
    data.inputs,
    data.outputArtifactId,
  )
  const versionedOutput = (
    data.kind === 'audio'
    || data.kind === 'analysis'
    || data.kind === 'extract_audio'
    || (
      (data.kind === 'image' || data.kind === 'video')
      && !isImageVideoGenerationResultCell({
        type: data.kind,
        inputs: data.inputs,
      })
    )
  ) && outputVersions.length > 1
  const activeOutputVersion = Math.max(
    1,
    outputVersions.indexOf(data.outputArtifactId ?? '') + 1,
  )
  const promptMissing = generationCell && Boolean(modelLine) && !generationPrompt
    && catalogEntry?.promptRequired === true
  const flag = cellStateFlag({
    kind: data.kind,
    status: failedDownload ? 'error' : data.status,
    post: data.post,
    slotOperation: emptyMediaSlot ? slotContext.states[id]?.operation ?? null : null,
    runningTakes: data.runningTakes?.count ?? 0,
    promptMissing,
  })
  const flagInHeader = data.kind !== 'post' && !visualPreviewCell && !(generationCell && modelLine)
  const frameTime = data.frameProvenance?.atSeconds ?? null
  const mediaValue = frameTime !== null
    ? formatMediaTime(frameTime)
    : visualMeter?.label ?? visualBadges.find((badge) => badge.key === 'dimensions')?.label ?? null
  const usedBy = data.take ? firstAddress(data.outgoingRoutes) : null
  const outputModelId = visualMediaCell ? data.model ?? data.producerModel : undefined
  const outputModel = outputModelId
    ? generationCatalog.get(outputModelId)?.title
      ?? compactGenerationModelLabel(outputModelId, data.provider ?? data.producerProvider ?? null)
    : null
  const takesRunning = generationCell && !running && !failed && data.runningTakes
    ? data.runningTakes
    : null
  const postInFlight = data.post?.runtime.status === 'posting' || data.post?.runtime.status === 'uploading'
  const slotBusy = emptyMediaSlot && Boolean(slotContext.states[id]?.operation)
  const takeCount = data.takeCount ?? 0
  const runLabel = generationCell && action
    ? (takeCount > 0 ? `Run take #${takeCount + 1}` : 'Run')
    : null
  const openContextMenu = (
    x: number,
    y: number,
    returnFocus: HTMLElement | null,
  ) => {
    if (data.pending) return
    contextMenu.open(id, { x, y }, returnFocus)
  }
  const postDownloadable = Boolean(
    data.kind === 'post'
    && data.post?.definition.source?.snapshotArtifactId
    && !['posting', 'uploading', 'scheduled', 'needs_reconciliation'].includes(data.post.runtime.status)
  )
  const headerAction = action && !generationCell
    ? (
      <button
        type="button"
        className="cell-run-button nodrag"
        disabled={action.disabled}
        onClick={(event) => {
          event.stopPropagation()
          void runCell(id)
        }}
      >
        {action.label}
      </button>
    )
    : postDownloadable
      ? (
        <button
          type="button"
          className="cell-run-button nodrag"
          aria-label={`Download ${address}`}
          disabled={!cellActions.ready}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            void cellActions.downloadPost(id)
          }}
        >
          Download
        </button>
      )
      : null

  return (
    <article
      className={[
        'cell-node',
        `cell-kind-${data.kind}`,
        `cell-family-${notebookCellFamily(data.kind)}`,
        `cell-tone-${role.tone}`,
        selected ? 'cell-node-selected' : '',
        primarySelected ? 'cell-node-primary' : '',
        running || takesRunning || postInFlight || slotBusy ? 'cell-node-running' : '',
        data.status === 'queued' ? 'cell-node-queued' : '',
        failed ? 'cell-node-error' : '',
        versionedOutput ? 'cell-node-version-stack' : '',
        data.deleting ? 'cell-node-deleting' : '',
        data.pending ? 'cell-node-pending' : '',
        data.revealing ? 'cell-node-created' : '',
        data.highlighted ? 'cell-node-highlight' : '',
        mediaTile ? 'cell-node-media-tile' : '',
        generationCell ? 'cell-node-generation' : '',
        data.take ? 'cell-node-take' : '',
        data.onRoute ? 'cell-node-on-route' : '',
        flag?.tone === 'attention' && generationCell ? 'cell-node-attention' : '',
      ].filter(Boolean).join(' ')}
      aria-busy={running}
      data-lane-family={data.lane ?? notebookTypeLane(data.kind)}
      data-selection={primarySelected ? 'primary' : selected ? 'selected' : undefined}
      data-highlight={data.highlighted ? 'generated' : undefined}
      data-version-count={outputVersions.length}
      data-cell-status={data.status}
      data-pending={data.pending ? 'true' : undefined}
      data-context-menu-open={contextMenu.openCellId === id ? 'true' : undefined}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
        openContextMenu(
          event.clientX,
          event.clientY,
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null,
        )
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
        event.preventDefault()
        event.stopPropagation()
        const bounds = event.currentTarget.getBoundingClientRect()
        openContextMenu(
          bounds.left + Math.min(bounds.width - 12, 40),
          bounds.top + 40,
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null,
        )
      }}
    >
      {targetInputs.map((input, index) => (
        <Handle
          key={input}
          type="target"
          position={Position.Top}
          id={input}
          className={`cell-target-handle${isTopRow ? ' cell-target-handle-top-row' : ''}`}
          style={{ left: `${((index + 1) / (targetInputs.length + 1)) * 100}%` }}
        />
      ))}
      {targetInputs.map((input, index) => {
        const inputConnectionCount = targetInputConnectionCounts[input] ?? 0
        if (inputConnectionCount < 2) return null
        return (
          <span
            key={`${input}-count`}
            className="cell-target-connection-count"
            aria-label={`${inputConnectionCount} connections into ${input}`}
            data-connection-count={inputConnectionCount}
            style={{ left: `${((index + 1) / (targetInputs.length + 1)) * 100}%` }}
          >
            {inputConnectionCount}
          </span>
        )
      })}
      {cellSourceRoutePorts.map((port) => (
        <Handle
          key={port.id}
          type="source"
          position={port.position}
          id={port.id}
          isConnectable={false}
          className={`cell-route-handle${data.sourcePorts?.includes(port.id) ? ' cell-route-handle-active' : ''}`}
          style={port.style}
        />
      ))}
      <section className="cell-node-shell">
        <CellHeader
          cellId={id}
          address={address}
          family={notebookCellFamily(data.kind)}
          role={role}
          icon={<CellRoleIcon data={data} generationCell={generationCell} />}
          onRoute={Boolean(data.onRoute)}
          draggableAddress={Boolean(inputKind)}
          flag={flagInHeader ? flag : null}
          version={versionedOutput ? { active: activeOutputVersion, total: outputVersions.length } : null}
          action={headerAction}
          linkBadges={linkBadges}
          menu={{
            hidden: Boolean(data.pending),
            expanded: contextMenu.openCellId === id,
            controls: cellContextMenuId(id),
            onOpen: (trigger) => {
              const bounds = trigger.getBoundingClientRect()
              openContextMenu(bounds.right - 4, bounds.bottom + 4, trigger)
            },
          }}
        />
        <div className="cell-node-body">
        {failedDownload ? null : data.kind === 'post' ? (
          <PostTile
            post={data.post}
            source={data.postSource}
            onSourceDrop={data.post && !data.post.definition.source && cellActions.ready
              ? (sourceCellId) => void cellActions.setPostSource(id, sourceCellId)
              : undefined}
            onRetry={data.post?.runtime.status === 'failed' && data.post.definition.platform === 'x' && cellActions.ready
              ? () => void cellActions.retryPost(id)
              : undefined}
          />
        ) : emptyMediaSlot && slotKind ? (
          <MediaSlotTile
            cellId={id}
            address={address}
            kind={slotKind}
            ready={slotContext.ready}
            state={slotContext.states[id]}
            onFile={slotContext.onFile}
            onFileError={slotContext.onFileError}
            onOpenLibrary={slotContext.onOpenLibrary}
          />
        ) : data.kind === 'split_video' ? (
          <SplitVideoPreview data={data} />
        ) : data.kind === 'analysis' ? (
          <AnalysisCellSummary
            analysisInfo={data.asset?.analysisInfo ?? null}
            fallbackShotCount={asNumber(data.inputs?.shotCount)}
            fallbackSourceDurationSeconds={asNumber(data.inputs?.sourceDurationSeconds)}
          />
        ) : audioPreviewCell ? (
          <CellMediaFrame
            posterUrl={null}
            waveform={data.asset?.waveform ?? []}
            alt={data.label ?? address}
            badges={audioBadges}
            meter={audioMeter}
            metadataLabel={previewMetadataLabel(typeLabel, audioBadges, audioMeter, null)}
            pendingLabel="Waveform pending"
            pendingIcon={<AudioWaveform size={26} aria-hidden="true" />}
          />
        ) : visualPreviewCell ? (
          <div className="cell-media-row">
            <CellMediaFrame
              posterUrl={thumbnailUrl ?? (playableVideo ? null : mediaUrl ?? null)}
              waveform={null}
              alt={data.label ?? address}
              title={imagePrompt ?? undefined}
              badges={[]}
              meter={null}
              metadataLabel={visualMetadataLabel}
              pendingLabel="Poster pending"
              pendingIcon={<Film size={26} aria-hidden="true" />}
            >
              <PublishedPostTileChrome inputs={data.inputs} />
            </CellMediaFrame>
            <CellMediaInfo
              relation={mediaRelation(role, parentAddress, data.label ?? null)}
              value={mediaValue}
              meta={mediaMeta(data.kind, visualBadges)}
              model={data.take ? null : outputModel}
              take={data.take
                ? {
                  ...data.take,
                  model: outputModel ?? data.take.model,
                  changes: data.take.changes.map((change) =>
                    titledModelChange(change, (model) => generationCatalog.get(model)?.title)),
                }
                : null}
              usedBy={usedBy}
              flag={flag}
            />
          </div>
        ) : generationCell ? (
          <div className="cell-gen-body">
            <GenerationRecipe
              kind={data.kind}
              provider={tileProviderLabel(data.provider) ?? generator?.provider ?? null}
              modelLine={modelLine}
              modelTitle={data.model ?? catalogEntry?.title ?? null}
              settings={generationSettingsLine(headerMode ?? null, generationDuration, aspectRatio)}
              prompt={generationPrompt}
              promptRequired={catalogEntry?.promptRequired !== false}
            />
            {modelLine && (
              <GenerationFoot
                takeCount={takeCount}
                flag={flag}
                runLabel={runLabel}
                disabled={Boolean(action?.disabled) || promptMissing || !cellActions.ready}
                onRun={() => void runCell(id)}
              />
            )}
          </div>
        ) : (
          <div className={`cell-copy ${promptCell ? 'cell-copy-text' : ''}`}>
            {promptCell ? <p title={data.prompt || undefined}>{data.prompt || emptyCellLabel(data)}</p> : <Sparkles size={28} />}
            {!promptCell && <span>{emptyCellLabel(data)}</span>}
          </div>
        )}
        <CellStateOverlay
          kind={data.kind}
          address={notebookGridAddress(data.slot)}
          status={data.status}
          statusStartedAt={data.statusStartedAt}
          statusError={data.statusError}
          icon={<CellStateIcon kind={data.kind} status={data.status} />}
          generation={generationRun}
          docked={generationCell || textCell}
          overPicture={mediaTile}
          jobs={data.jobs}
          onRepair={generationRun ? () => {
            void cellActions.repairCell(id)
          } : undefined}
          downloadRetry={downloadRetry}
          onRetry={failedDownload
            ? () => void cellActions.retryDownload(failedDownload.jobId, downloadRetry === 'chrome')
            : data.inputs?.producerCellId ? () => void cellActions.retryCell(id) : undefined}
          disabled={!cellActions.ready}
          onDelete={() => {
            void cellActions.deleteCell(id)
          }}
        />
        {takesRunning && !data.jobs && (
          <CellClockDock
            label="Takes running"
            detail={runningTakesDetail(takesRunning)}
            address={notebookGridAddress(data.slot)}
            startedAt={timestampValue(takesRunning.startedAt)}
          />
        )}
        </div>
      </section>
      <Handle
        type="source"
        position={Position.Bottom}
        id="output"
        className="cell-connect-handle"
      />
    </article>
  )
}

export function TimelineNode({ id, data }: NodeProps<CanvasNode>) {
  const context = useContext(TimelineContext)
  if (!context) return null
  return <NotebookTimeline {...context} address={notebookGridTag(data.slot)}
    onSeek={(frame) => context.onSeek(id, frame)}
    onPreview={() => context.onPreview(id)}
    onRemove={() => context.onRemove(id)} />
}
