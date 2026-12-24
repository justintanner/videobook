import {
  Download,
  Film,
  PanelsTopLeft,
  Plus,
  Redo2,
  RefreshCw,
  Scissors,
  Search,
  Undo2,
  X,
} from 'lucide-react'
import {
  useEffect,
  useCallback,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import type { Sequence, SequenceClip, TimedSequenceClip } from 'videobook-engine'
import type { CanonicalSequenceGraphics } from '@/remotion/CanonicalSequenceComposition'
import type { TimelineAsset } from '@/videobook/useTimelineAssembly'
import { formatTimecode } from '@/videobook/timecode'
import { restoreFocusElement } from '@/videobook/command-composer-focus'
import { BusyIndicator } from './BusyIndicator'
import { TopbarActivityBar } from './LoadingSkeleton'
import { NotebookTimeline, type NotebookTimelineProps } from './NotebookTimeline'
import { TimelineClipSheet } from './TimelineClipSheet'
import { TimelineClipInspector, type ClipFit } from './TimelineClipInspector'
import { SegmentedControl, TimelineTransport, type SegmentedOption } from './TimelinePanels'
import './TimelinePreview.css'
import {
  CanonicalSequencePlayer,
  type CanonicalSequencePlayerHandle,
  type TimelineKeyboardAction,
} from './CanonicalSequencePlayer'
import './TimelineEditor.css'

export type TimelineCommitResult = {
  sequence: Sequence
  actionId: string
  beforeRevision: string
}

type TimelineEditorProps = {
  assembly: NotebookTimelineProps['assembly']
  address: string
  initialFrame?: number
  onFrameUpdate: (frame: number) => void
  onExport: () => void
  sequence: Sequence
  assets: TimelineAsset[]
  graphics?: CanonicalSequenceGraphics | null
  returnFocus: HTMLElement | null
  onClose: () => void
  onCommit: (
    request: Record<string, unknown>,
    expectedSequence: Sequence,
  ) => Promise<TimelineCommitResult>
  onRefreshAssets: () => Promise<void>
  onRestore: (
    targetRevision: string,
    expectedRevision: string,
  ) => Promise<TimelineCommitResult>
}

type RevisionStep = {
  beforeRevision: string
  afterRevision: string
}

type TrimDraft = {
  clipId: string
  startFrame: number
  endFrame: number
}

const SPEEDS = [
  { label: '0.5×', value: '1/2', numerator: 1, denominator: 2 },
  { label: '0.75×', value: '3/4', numerator: 3, denominator: 4 },
  { label: '1×', value: '1/1', numerator: 1, denominator: 1 },
  { label: '1.5×', value: '3/2', numerator: 3, denominator: 2 },
  { label: '2×', value: '2/1', numerator: 2, denominator: 1 },
] as const

const FRAME_RATE_OPTIONS: readonly SegmentedOption<'24' | '25' | '30'>[] = [
  { label: '24 fps', value: '24' },
  { label: '25 fps', value: '25' },
  { label: '30 fps', value: '30' },
]

const TIMELINE_HEIGHT_MIN = 20
const TIMELINE_HEIGHT_MAX = 60

function focusableElements(dialog: HTMLElement): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )].filter((element) => element.getClientRects().length > 0 && !element.closest('[hidden], [inert]'))
}

function clipEnd(clip: SequenceClip): number {
  return clip.timelineStartFrame + clip.durationFrames
}

const formatTime = formatTimecode

function clampTimelineHeight(value: number): number {
  return Math.max(TIMELINE_HEIGHT_MIN, Math.min(TIMELINE_HEIGHT_MAX, Math.round(value)))
}

function orderedLaneClips(sequence: Sequence, trackId: string | null): SequenceClip[] {
  if (!trackId) return []
  return sequence.clips
    .filter((clip) => clip.trackId === trackId)
    .sort((left, right) =>
      left.timelineStartFrame - right.timelineStartFrame
      || left.clipId.localeCompare(right.clipId))
}

function currentSpeed(clip: SequenceClip | null): string {
  if (!clip || clip.source.kind !== 'timed') return '1/1'
  const timed = clip as TimedSequenceClip
  return `${timed.speed.numerator}/${timed.speed.denominator}`
}

function sourceFramesAtOneX(clip: SequenceClip, fps: number): number {
  if (clip.source.kind !== 'timed') return clip.durationFrames
  const timed = clip as TimedSequenceClip
  const seconds = timed.source.range.durationTicks
    * timed.source.range.timeBase.numerator
    / timed.source.range.timeBase.denominator
  return Math.max(1, Math.ceil(seconds * fps))
}

function speedLabel(value: string): string {
  const [numerator, denominator] = value.split('/').map(Number)
  if (!numerator || !denominator) return value
  const rate = numerator / denominator
  if (Number.isInteger(rate)) return `${rate}×`
  return `${parseFloat(rate.toFixed(2))}×`
}

function nextLaneClip(
  lane: SequenceClip[],
  clip: SequenceClip,
): SequenceClip | undefined {
  const index = lane.findIndex((candidate) => candidate.clipId === clip.clipId)
  return index >= 0 ? lane[index + 1] : undefined
}

function clipSlideRoom(
  clip: SequenceClip,
  lane: SequenceClip[],
  limit: number,
): { left: number; right: number } {
  const index = lane.findIndex((candidate) => candidate.clipId === clip.clipId)
  const previous = index > 0 ? lane[index - 1] : undefined
  const next = index >= 0 ? lane[index + 1] : undefined
  return {
    left: clip.timelineStartFrame - (previous ? clipEnd(previous) : 0),
    right: (next ? next.timelineStartFrame : limit) - clipEnd(clip),
  }
}

function sourceHandleFrames(
  clip: SequenceClip,
  asset: TimelineAsset | undefined,
  fps: number,
): { before: number; after: number } {
  if (clip.source.kind !== 'timed') {
    return { before: clip.timelineStartFrame, after: Number.MAX_SAFE_INTEGER }
  }
  const timed = clip as TimedSequenceClip
  const speed = timed.speed.numerator / timed.speed.denominator
  const timeBase = timed.source.range.timeBase.numerator
    / timed.source.range.timeBase.denominator
  const sourceStartSeconds = timed.source.range.startTick * timeBase
  const sourceEndSeconds = (
    timed.source.range.startTick + timed.source.range.durationTicks
  ) * timeBase
  const sourceDurationSeconds = asset?.duration ?? sourceEndSeconds
  const before = Math.floor(sourceStartSeconds * fps / speed)
  const after = Math.floor(Math.max(0, sourceDurationSeconds - sourceEndSeconds) * fps / speed)
  return timed.reverse ? { before: after, after: before } : { before, after }
}

function isImageMediaUrl(url: string): boolean {
  return /\.(avif|bmp|gif|jpe?g|png|webp)(?:$|\?)/i.test(url)
}

function SourceThumb({ asset }: { asset: TimelineAsset }) {
  const imageUrl = asset.thumbnailUrl
    ?? (asset.mediaUrl && isImageMediaUrl(asset.mediaUrl) ? asset.mediaUrl : null)
  if (imageUrl) return <img src={imageUrl} alt="" loading="lazy" decoding="async" />
  if (asset.mediaUrl) {
    return (
      <video
        src={asset.mediaUrl}
        muted
        playsInline
        preload="metadata"
        onLoadedMetadata={(event) => {
          const video = event.currentTarget
          if (video.duration > 0) {
            video.currentTime = Math.min(0.12, video.duration * 0.15)
          }
        }}
      />
    )
  }
  return <Film size={24} />
}

export function TimelineEditor({
  sequence,
  assets,
  graphics = null,
  returnFocus,
  assembly,
  address,
  initialFrame = 0,
  onFrameUpdate,
  onExport,
  onClose,
  onCommit,
  onRefreshAssets,
  onRestore,
}: TimelineEditorProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeDialog = useEffectEvent(onClose)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [timelineHeight, setTimelineHeight] = useState(34)
  const playerRef = useRef<CanonicalSequencePlayerHandle>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const previewVideoRef = useRef<HTMLVideoElement>(null)
  const [playheadFrame, setPlayheadFrame] = useState(initialFrame)
  const updateFrame = useCallback((frame: number) => { setPlayheadFrame(frame); onFrameUpdate(frame) }, [onFrameUpdate])
  const [query, setQuery] = useState('')
  const [sourceSelection, setSourceSelection] = useState<string[]>([])
  const selectedClipId = assembly.selectedClipId
  const setSelectedClipId = assembly.selectClip
  const [trimDraft, setTrimDraft] = useState<TrimDraft | null>(null)
  const [working, setWorking] = useState<string | null>(null)
  const [refreshingAssets, setRefreshingAssets] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [undoSteps, setUndoSteps] = useState<RevisionStep[]>([])
  const [redoSteps, setRedoSteps] = useState<RevisionStep[]>([])
  const [previewSourceId, setPreviewSourceId] = useState<string | null>(null)
  const mainTrack = [...sequence.tracks].sort((a, b) => a.ordinal - b.ordinal).find((track) => track.kind === 'video') ?? null
  const laneClips = orderedLaneClips(sequence, mainTrack?.trackId ?? null)
  const selectedClip = laneClips.find((clip) => clip.clipId === selectedClipId) ?? null
  const assetById = useMemo(
    () => new Map(assets.map((asset) => [asset.artifactId, asset])),
    [assets],
  )
  const previewAsset = previewSourceId
    ? assetById.get(previewSourceId)
    : undefined
  const playbackAssets = useMemo(
    () => assets.flatMap((asset) => asset.mediaUrl
      ? [{ artifactId: asset.artifactId, mediaUrl: asset.mediaUrl }]
      : []),
    [assets],
  )
  const sourceAssets = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return assets.filter((asset) =>
      (asset.type === 'video' || asset.type === 'final')
      && asset.status === 'ready'
      && asset.mediaUrl
      && (
        !normalized
        || asset.label.toLowerCase().includes(normalized)
        || asset.artifactId.toLowerCase().includes(normalized)
      ))
  }, [assets, query])
  const durationFrames = Math.max(1, ...sequence.clips.map(clipEnd), ...sequence.captions.map(cue => cue.timelineStartFrame + cue.durationFrames))
  const fps = sequence.frameRate.numerator / sequence.frameRate.denominator
  const sequenceEmpty = sequence.clips.length === 0
    && sequence.captions.length === 0
    && sequence.transitions.length === 0
  const selectedFrameRate = fps === 24 ? '24' : fps === 25 ? '25' : fps === 30 ? '30' : null
  const laneEnd = Math.max(0, ...laneClips.map(clipEnd))
  const editorEnabled = mainTrack !== null && mainTrack.enabled && !mainTrack.locked
  const activeTrim = selectedClip
    ? trimDraft?.clipId === selectedClip.clipId
      ? trimDraft
      : {
          clipId: selectedClip.clipId,
          startFrame: selectedClip.timelineStartFrame,
          endFrame: clipEnd(selectedClip),
        }
    : null
  const selectedAsset = selectedClip
    ? assetById.get(selectedClip.source.artifactId)
    : undefined
  const handles = selectedClip
    ? sourceHandleFrames(selectedClip, selectedAsset, fps)
    : { before: 0, after: 0 }
  const selectedIndex = selectedClip
    ? laneClips.findIndex((clip) => clip.clipId === selectedClip.clipId)
    : -1
  const stretchEnd = selectedClip
    ? (nextLaneClip(laneClips, selectedClip)?.timelineStartFrame ?? durationFrames)
    : durationFrames
  const slideRoom = selectedClip
    ? clipSlideRoom(selectedClip, laneClips, durationFrames)
    : { left: 0, right: 0 }
  const canReorderEarlier = selectedIndex > 0
  const canReorderLater = selectedIndex >= 0 && selectedIndex < laneClips.length - 1
  const canMoveEarlier = canReorderEarlier || slideRoom.left > 0
  const canMoveLater = canReorderLater || slideRoom.right > 0
  const canStretch = Boolean(selectedClip && stretchEnd > clipEnd(selectedClip))
  const trimMinimum = selectedClip
    ? Math.max(0, selectedClip.timelineStartFrame - handles.before)
    : 0
  const trimMaximum = selectedClip
    ? Math.min(
      durationFrames,
      clipEnd(selectedClip) + handles.after,
    )
    : durationFrames
  const selectedSpeed = currentSpeed(selectedClip)
  const speedOptions: SegmentedOption<string>[] = SPEEDS.some(
    (speed) => speed.value === selectedSpeed,
  )
    ? [...SPEEDS]
    : [{ label: speedLabel(selectedSpeed), value: selectedSpeed }, ...SPEEDS]
  useEffect(() => {
    const dialog = dialogRef.current
    dialog?.showModal()
    dialog?.querySelector<HTMLButtonElement>('.timeline-editor-close')?.focus()
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || !(event.target instanceof Element) || event.target.closest('dialog') !== dialog) return
      if (event.key === 'Escape') {
        event.preventDefault()
        closeDialog()
        return
      }
      if (event.key !== 'Tab' || !dialog) return
      const focusable = focusableElements(dialog)
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      dialog?.close()
      restoreFocusElement(returnFocus)
    }
  }, [returnFocus])

  const runEdit = async (label: string, request: Record<string, unknown>) => {
    if (working) return false
    if (!mainTrack) {
      setError('Create a main video track before editing clips')
      return false
    }
    setWorking(label)
    setError(null)
    try {
      const committed = await onCommit(request, sequence)
      setUndoSteps((current) => [...current, {
        beforeRevision: committed.beforeRevision,
        afterRevision: committed.sequence.revision,
      }])
      setRedoSteps([])
      setTrimDraft(null)
      return true
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
      return false
    } finally {
      setWorking(null)
    }
  }

  const changeFrameRate = async (rate: 24 | 25 | 30) => {
    if (working || !sequenceEmpty || rate === fps) return
    setWorking(`Setting ${rate} fps`)
    setError(null)
    try {
      const failure = await assembly.setFrameRate(rate)
      if (failure) {
        setError(failure)
        return
      }
      setUndoSteps([])
      setRedoSteps([])
      setSelectedClipId(null)
      setTrimDraft(null)
      updateFrame(0)
    } finally {
      setWorking(null)
    }
  }

  const seekTo = (frame: number) => {
    const next = Math.max(0, Math.min(durationFrames - 1, Math.round(frame)))
    setPreviewSourceId(null)
    updateFrame(next)
    playerRef.current?.seekTo(next)
  }

  const selectClip = (clip: SequenceClip) => {
    setPreviewSourceId(null)
    setSelectedClipId(clip.clipId)
    setTrimDraft({
      clipId: clip.clipId,
      startFrame: clip.timelineStartFrame,
      endFrame: clipEnd(clip),
    })
    seekTo(clip.timelineStartFrame)
  }

  const toggleSource = (artifactId: string) => {
    setPreviewSourceId(artifactId)
    setSelectedClipId(null)
    setSourceSelection((current) => current.includes(artifactId)
      ? current.filter((candidate) => candidate !== artifactId)
      : [...current, artifactId])
  }

  const appendSelection = async () => {
    if (!mainTrack || sourceSelection.length === 0) return
    const committed = await runEdit('Adding clips', {
      kind: 'append_clips',
      track_id: mainTrack.trackId,
      artifact_ids: sourceSelection,
      timeline_limit_frame: Math.max(durationFrames, laneEnd + sourceSelection.reduce((sum, id) => sum + Math.ceil((assetById.get(id)?.duration ?? 0) * fps), 0)),
      fit: 'source', visual_fit: 'fit',
    })
    if (!committed) return
    setSourceSelection([])
    setPreviewSourceId(null)
  }

  const reorder = async (clipIds: string[]) => {
    if (!mainTrack) return
    await runEdit('Reordering clips', {
      kind: 'reorder_clips',
      track_id: mainTrack.trackId,
      clip_ids: clipIds,
      timeline_limit_frame: durationFrames,
    })
  }

  const moveSelected = async (offset: -1 | 1) => {
    if (!selectedClip || !mainTrack) return
    const index = laneClips.findIndex((clip) => clip.clipId === selectedClip.clipId)
    const destination = index + offset
    if (destination >= 0 && destination < laneClips.length) {
      const order = laneClips.map((clip) => clip.clipId)
      const [moved] = order.splice(index, 1)
      if (!moved) return
      order.splice(destination, 0, moved)
      await reorder(order)
      return
    }
    const room = clipSlideRoom(selectedClip, laneClips, durationFrames)
    const nudge = Math.max(1, Math.round(fps))
    const delta = offset < 0
      ? -Math.min(nudge, room.left)
      : Math.min(nudge, room.right)
    if (delta === 0) return
    await runEdit('Moving clip', {
      kind: 'move',
      clip_id: selectedClip.clipId,
      track_id: mainTrack.trackId,
      timeline_start_frame: selectedClip.timelineStartFrame + delta,
    })
  }

  const stretchSelected = async () => {
    if (!selectedClip || stretchEnd <= clipEnd(selectedClip)) return
    const target = stretchEnd - selectedClip.timelineStartFrame
    if (selectedClip.source.kind !== 'timed') {
      await runEdit('Stretching clip', {
        kind: 'trim',
        clip_id: selectedClip.clipId,
        timeline_start_frame: selectedClip.timelineStartFrame,
        duration_frames: target,
        edge: 'end',
        ripple: false,
        timeline_limit_frame: durationFrames,
      })
      return
    }
    const timed = selectedClip as TimedSequenceClip
    const native = sourceFramesAtOneX(selectedClip, fps)
    await runEdit('Stretching clip', {
      kind: 'speed',
      clip_id: selectedClip.clipId,
      numerator: native,
      denominator: target,
      reverse: timed.reverse,
      audio_policy: 'mute',
      ripple: false,
      timeline_limit_frame: durationFrames,
    })
  }

  const commitTrim = async (
    edge: 'start' | 'end',
    startFrame: number,
    endFrame: number,
  ) => {
    if (!selectedClip || endFrame <= startFrame) return
    if (
      startFrame === selectedClip.timelineStartFrame
      && endFrame === clipEnd(selectedClip)
    ) return
    const trimmed = await runEdit('Trimming clip', {
      kind: 'trim',
      clip_id: selectedClip.clipId,
      timeline_start_frame: startFrame,
      duration_frames: endFrame - startFrame,
      edge,
      ripple: false,
      timeline_limit_frame: durationFrames,
    })
    if (!trimmed) setTrimDraft(null)
  }

  const splitSelected = async () => {
    if (
      !selectedClip
      || playheadFrame <= selectedClip.timelineStartFrame
      || playheadFrame >= clipEnd(selectedClip)
    ) {
      setError('Place the playhead inside the selected clip before cutting')
      return
    }
    await runEdit('Cutting clip', {
      kind: 'split',
      clip_id: selectedClip.clipId,
      split_frame: playheadFrame,
    })
    setSelectedClipId(null)
  }

  const deleteSelected = async () => {
    if (!selectedClip) return
    await runEdit('Deleting clip', {
      kind: 'delete',
      clip_id: selectedClip.clipId,
      ripple: false,
    })
    setSelectedClipId(null)
  }

  const applySpeed = async (value: string) => {
    if (!selectedClip || selectedClip.source.kind !== 'timed') return
    const preset = SPEEDS.find((candidate) => candidate.value === value)
    const [numerator, denominator] = value.split('/').map(Number)
    const speed = preset ?? (
      numerator && denominator
        ? { numerator, denominator }
        : null
    )
    if (!speed) return
    const timed = selectedClip as TimedSequenceClip
    await runEdit('Retiming clip', {
      kind: 'speed',
      clip_id: selectedClip.clipId,
      numerator: speed.numerator,
      denominator: speed.denominator,
      reverse: timed.reverse,
      audio_policy: 'mute',
      ripple: false,
      timeline_limit_frame: durationFrames,
    })
  }

  const undo = async () => {
    const step = undoSteps[undoSteps.length - 1]
    if (!step || working) return
    setWorking('Undoing edit')
    setError(null)
    try {
      await onRestore(step.beforeRevision, sequence.revision)
      setUndoSteps((current) => current.slice(0, -1))
      setRedoSteps((current) => [...current, step])
      setSelectedClipId(null)
      setTrimDraft(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setWorking(null)
    }
  }

  const redo = async () => {
    const step = redoSteps[redoSteps.length - 1]
    if (!step || working) return
    setWorking('Redoing edit')
    setError(null)
    try {
      await onRestore(step.afterRevision, sequence.revision)
      setRedoSteps((current) => current.slice(0, -1))
      setUndoSteps((current) => [...current, step])
      setSelectedClipId(null)
      setTrimDraft(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setWorking(null)
    }
  }

  const playerKeyboard = (action: TimelineKeyboardAction, frame: number) => {
    if (action === 'split') void splitSelected()
    if (action === 'delete') void deleteSelected()
    if (action === 'undo') void undo()
    if (action === 'redo') void redo()
    if (action === 'search') {
      setToolsOpen(true)
      requestAnimationFrame(() => searchRef.current?.focus())
    }
    if (action === 'zoom-in') dialogRef.current?.querySelector<HTMLButtonElement>('[aria-label="Zoom timeline in"]')?.click()
    if (action === 'zoom-out') dialogRef.current?.querySelector<HTMLButtonElement>('[aria-label="Zoom timeline out"]')?.click()
    if (action === 'mark-in' && selectedClip) {
      const endFrame = activeTrim?.endFrame ?? clipEnd(selectedClip)
      if (frame < endFrame) {
        setTrimDraft({ clipId: selectedClip.clipId, startFrame: frame, endFrame })
        void commitTrim('start', frame, endFrame)
      }
    }
    if (action === 'mark-out' && selectedClip) {
      const startFrame = activeTrim?.startFrame ?? selectedClip.timelineStartFrame
      if (frame > startFrame) {
        setTrimDraft({ clipId: selectedClip.clipId, startFrame, endFrame: frame })
        void commitTrim('end', startFrame, frame)
      }
    }
  }

  const appendPickedClip = () => {
    const picker = assembly.picker
    if (picker?.selectedArtifactId) void assembly.append(picker.trackId, picker.selectedArtifactId)
  }

  const dialogKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    const target = event.target as HTMLElement
    if (target.closest('input, textarea, select, [contenteditable="true"], .canonical-player')) return
    if (playerRef.current) {
      playerRef.current.handleKeyDown(event)
      return
    }
    const preview = previewVideoRef.current
    const key = event.key.toLowerCase()
    if (!preview || (key !== ' ' && key !== 'k')) return
    event.preventDefault()
    if (preview.paused) void preview.play().catch(() => undefined)
    else preview.pause()
  }

  const clipActionsDisabled = !editorEnabled || Boolean(working)

  const resizeTimeline = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    const handle = event.currentTarget
    handle.setPointerCapture(event.pointerId)
    const move = (moveEvent: globalThis.PointerEvent) => {
      setTimelineHeight(clampTimelineHeight((window.innerHeight - moveEvent.clientY) / window.innerHeight * 100))
    }
    const stop = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', stop)
      handle.removeEventListener('pointercancel', stop)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', stop)
    handle.addEventListener('pointercancel', stop)
  }
  const resizeTimelineByKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.key === 'ArrowUp' ? 2 : event.key === 'ArrowDown' ? -2 : 0
    if (!step) return
    event.preventDefault()
    event.stopPropagation()
    setTimelineHeight((current) => clampTimelineHeight(current + step))
  }
  return createPortal(
    <dialog
      className="timeline-editor timeline-preview-fullscreen"
      aria-label={`Timeline preview ${address}`}
      style={{ '--timeline-height': `${timelineHeight}dvh` } as CSSProperties}
      onCancel={(event) => { event.preventDefault(); onClose() }}
      ref={dialogRef}
      tabIndex={-1}
      onKeyDown={dialogKeyDown}
    >
      <header className="timeline-editor-header">
        <TopbarActivityBar active={Boolean(working) || refreshingAssets} label={working ?? 'Refreshing media…'} />
        <button className="timeline-editor-close timeline-editor-icon" type="button" onClick={onClose} aria-label="Close timeline preview">
          <X size={20} />
        </button>
        <div className="timeline-editor-title">
          <h1>
            Timeline <code>{address}</code>
          </h1>
          <p>{sequence.width}×{sequence.height} · {parseFloat(fps.toFixed(2))} fps · {formatTime(durationFrames, fps)}</p>
        </div>
        <div className="timeline-editor-header-actions">
          <button type="button" className="timeline-editor-quiet timeline-editor-tools-toggle" aria-pressed={toolsOpen} aria-label={toolsOpen ? 'Hide tools' : 'Show tools'} onClick={() => setToolsOpen((open) => !open)}>
            <PanelsTopLeft size={16} /> <span>{toolsOpen ? 'Hide tools' : 'Show tools'}</span>
          </button>
          <button type="button" className="timeline-editor-quiet" disabled={Boolean(working) || undoSteps.length === 0} onClick={() => void undo()}>
            <Undo2 size={16} /> Undo
          </button>
          <button type="button" className="timeline-editor-quiet" disabled={Boolean(working) || redoSteps.length === 0} onClick={() => void redo()}>
            <Redo2 size={16} /> Redo
          </button>
          <button type="button" className="timeline-editor-primary" onClick={onExport}><Download size={16} /> Export</button>
        </div>
      </header>

      <main className={['timeline-editor-main', toolsOpen ? '' : 'tools-hidden', selectedClip ? 'inspecting' : ''].filter(Boolean).join(' ')}>
        <aside className="timeline-editor-library" aria-label="Library" hidden={!toolsOpen}>
          <section className="timeline-editor-source-panel" aria-label="Source media">
            <div className="timeline-editor-panel-head">
              <label className="timeline-editor-search">
                <Search size={15} />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search this book"
                  aria-label="Search source clips"
                />
              </label>
              <button
                type="button"
                className="timeline-editor-icon"
                aria-label="Refresh media"
                aria-busy={refreshingAssets || undefined}
                title="Refresh media"
                disabled={refreshingAssets}
                onClick={() => {
                  setRefreshingAssets(true)
                  void onRefreshAssets()
                    .catch((caught: unknown) => setError(String(caught)))
                    .finally(() => setRefreshingAssets(false))
                }}
              >
                <RefreshCw size={15} className={refreshingAssets ? 'vb-spin' : undefined} />
              </button>
            </div>
            <div className="timeline-editor-panel-meta">
              <span>{sourceSelection.length} of {sourceAssets.length} selected</span>
              {sourceSelection.length > 0 && <button type="button" className="timeline-editor-link" onClick={() => setSourceSelection([])}>Clear</button>}
            </div>
            <div className="timeline-editor-source-list">
              {sourceAssets.map((asset) => {
                const order = sourceSelection.indexOf(asset.artifactId)
                const previewing = previewSourceId === asset.artifactId
                return (
                  <button
                    type="button"
                    className={[order >= 0 ? 'selected' : '', previewing ? 'previewing' : ''].filter(Boolean).join(' ')}
                    aria-pressed={order >= 0}
                    aria-label={asset.label}
                    key={asset.artifactId}
                    onClick={() => toggleSource(asset.artifactId)}
                  >
                    <span className="timeline-editor-source-thumb">
                      <SourceThumb asset={asset} />
                      {order >= 0 && <i>{order + 1}</i>}
                      {asset.duration != null && <small>{formatTime(Math.round(asset.duration * fps), fps)}</small>}
                    </span>
                    <span className="timeline-editor-source-name" title={asset.label}>{asset.label}</span>
                  </button>
                )
              })}
              {sourceAssets.length === 0 && <p>No ready video sources match this search.</p>}
            </div>
            <footer className="timeline-editor-panel-foot">
              <button
                type="button"
                className="timeline-editor-primary timeline-editor-add-selected"
                disabled={clipActionsDisabled || sourceSelection.length === 0}
                onClick={() => void appendSelection()}
              >
                <Plus size={15} /> Add {sourceSelection.length || ''} to end
              </button>
            </footer>
          </section>
        </aside>

        <section className="timeline-editor-preview-panel timeline-preview-body" aria-label="Program monitor">
          <div className="timeline-editor-monitor">
            {previewAsset?.mediaUrl ? (
              <div className="timeline-editor-source-preview">
                <video
                  key={previewAsset.artifactId}
                  ref={previewVideoRef}
                  src={previewAsset.mediaUrl}
                  controls
                  autoPlay
                  muted
                  playsInline
                />
                <p>
                  <span>Source · {previewAsset.label}</span>
                  <button type="button" onClick={() => setPreviewSourceId(null)}>Show sequence</button>
                </p>
              </div>
            ) : (
              <CanonicalSequencePlayer
                ref={playerRef}
                sequence={sequence}
                assets={playbackAssets}
                graphics={graphics}
                onFrameUpdate={updateFrame}
                initialFrame={playheadFrame}
                presentation="preview"
                allowFullscreen={false}
                editingEnabled
                onKeyboardAction={playerKeyboard}
              />
            )}
          </div>
          <TimelineTransport
            frame={playheadFrame}
            durationFrames={durationFrames}
            fps={fps}
            onTogglePlay={() => { setPreviewSourceId(null); playerRef.current?.togglePlay() }}
            onSeek={seekTo}
          />
        </section>

        <aside className="timeline-editor-inspector" aria-label="Inspector" hidden={!toolsOpen}>
          {selectedClip && <button type="button" className="timeline-editor-link timeline-editor-back" onClick={() => setSelectedClipId(null)}>← Back to library</button>}
          {selectedClip && activeTrim ? (
            <TimelineClipInspector
              clip={selectedClip}
              label={selectedAsset?.label ?? 'Clip'}
              thumbnailUrl={selectedAsset?.thumbnailUrl ?? null}
              index={selectedIndex + 1}
              count={laneClips.length}
              fps={fps}
              trimStart={activeTrim.startFrame}
              trimEnd={activeTrim.endFrame}
              trimMin={trimMinimum}
              trimMax={Math.max(activeTrim.endFrame, trimMaximum)}
              speed={selectedSpeed}
              speedOptions={speedOptions}
              retimable={selectedClip.source.kind === 'timed'}
              busy={Boolean(working)}
              editsDisabled={clipActionsDisabled}
              canMoveEarlier={canMoveEarlier}
              canMoveLater={canMoveLater}
              canStretch={canStretch}
              onTrim={(edge, startFrame, endFrame) => {
                setTrimDraft({ clipId: selectedClip.clipId, startFrame, endFrame })
                void commitTrim(edge, startFrame, endFrame)
              }}
              onSpeed={(value) => void applySpeed(value)}
              onFit={(fit: ClipFit) => void runEdit('Fitting clip', { kind: 'transform', clip_id: selectedClip.clipId, fit })}
              onSplit={() => void splitSelected()}
              onStretch={() => void stretchSelected()}
              onMove={(offset) => void moveSelected(offset)}
              onDelete={() => void deleteSelected()}
            />
          ) : (
            <div className="timeline-editor-sequence-summary">
              <span className="timeline-editor-kicker">Sequence</span>
              <dl>
                <dt>Frame</dt><dd>{sequence.width} × {sequence.height}</dd>
                <dt>Rate</dt><dd>{parseFloat(fps.toFixed(2))} fps</dd>
                <dt>Length</dt><dd>{formatTime(durationFrames, fps)}</dd>
                <dt>Clips</dt><dd>{laneClips.length}</dd>
              </dl>
              <div className="timeline-editor-control">
                <span>Frame rate</span>
                <SegmentedControl
                  label="Sequence frame rate"
                  options={FRAME_RATE_OPTIONS}
                  value={selectedFrameRate}
                  disabled={Boolean(working) || assembly.busy || !sequenceEmpty}
                  stretch
                  onChange={(value) => void changeFrameRate(Number(value) as 24 | 25 | 30)}
                />
                {!sequenceEmpty && <p className="timeline-editor-hint">Remove clips and captions to change frame rate.</p>}
              </div>
              {laneClips.length > 0
                ? <p>Select a clip on the timeline to trim, retime or delete it.</p>
                : <p>Add source footage to the timeline to begin.</p>}
            </div>
          )}
        </aside>

        <section className="timeline-editor-timeline-panel" aria-label="Sequence tracks">
          <button
            type="button"
            className="timeline-editor-resize-handle"
            aria-label="Resize timeline"
            title="Drag to resize the timeline (↑/↓)"
            onPointerDown={resizeTimeline}
            onKeyDown={resizeTimelineByKey}
          />
          <NotebookTimeline
            sequence={sequence} assets={assets} assembly={assembly}
            disabled={Boolean(working)} frame={playheadFrame} address={address}
            onSeek={seekTo} onSelectClip={selectClip} onExport={onExport} presentation="preview"
            onMoveClip={editorEnabled ? (clip, frame) => void runEdit('Moving clip', { kind: 'move', clip_id: clip.clipId, track_id: clip.trackId, timeline_start_frame: frame }) : undefined}
            onRemoveClip={(clip) => void runEdit('Removing clip', { kind: 'remove_clip', clip_id: clip.clipId, ripple: false })}
            onSetFrameRate={(rate) => void changeFrameRate(rate)}
            onTrimClip={editorEnabled ? (clip, edge, startFrame, endFrame) => {
              if (clip.clipId !== selectedClip?.clipId) return
              setTrimDraft({ clipId: clip.clipId, startFrame, endFrame })
              void commitTrim(edge, startFrame, endFrame)
            } : undefined}
            trimBounds={selectedClip ? { min: trimMinimum, max: Math.max(clipEnd(selectedClip), trimMaximum) } : undefined}
            toolbar={
              <button type="button" disabled={clipActionsDisabled || !selectedClip} title="Split the selected clip at the playhead (S)" onClick={() => void splitSelected()}>
                <Scissors size={14} /> Split
              </button>
            }
          />
        </section>
      </main>

      {assembly.picker && (
        <div className="timeline-editor-clip-sheet" onKeyDown={(event) => { if (event.key !== 'Tab') event.stopPropagation() }}>
          <TimelineClipSheet
            key={assembly.picker.trackId}
            trackName={sequence.tracks.find((track) => track.trackId === assembly.picker?.trackId)?.name ?? 'track'}
            items={assembly.picker.items}
            selectedArtifactId={assembly.picker.selectedArtifactId}
            hasMore={assembly.picker.offset !== null}
            busy={assembly.busy}
            error={assembly.error}
            onSelect={assembly.selectPickerItem}
            onLoadMore={() => void assembly.loadMore()}
            onApply={appendPickedClip}
            onCancel={assembly.closePicker}
          />
        </div>
      )}

      <footer className="timeline-editor-status" aria-live="polite">
        <span className={working ? 'vb-inline-status' : undefined}>
          {working && <BusyIndicator size={13} />}
          {working ?? 'Saved'}
        </span>
        {error && <strong role="alert">{error}</strong>}
        <span className="timeline-editor-shortcuts">Space play · J/L shuttle · ←/→ frame · I/O trim · S split · Delete · ⌘Z undo</span>
      </footer>
    </dialog>,
    document.body,
  )
}
