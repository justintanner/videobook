import { useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import {
  formatSplitTimestamp,
  splitFrameStepSeconds,
  type NotebookSplitDestination,
  type NotebookSplitOutputMode,
} from '@/videobook/notebook-split-command'
import { defaultSlowLoopPlayback } from '@/videobook/segment-loop-playback'
import { moveSceneCut, removeSceneCut } from '@/videobook/scene-timeline-edits'
import { splitResultTimeline, type SplitResultTimeline } from '@/videobook/split-result-timeline'
import {
  mergeSegmentWithNext,
  moveSegment,
  moveSegmentEnd,
  moveSegmentStart,
  previewWindows,
  setSegmentBounds,
  splitSegmentInHalf,
  splitSegments,
} from '@/videobook/video-split-segments'
import type { LoopWindow } from '../useSegmentLoop'

const NUDGE_SECONDS = [-1, -0.1, -0.01, 0.01, 0.1, 1] as const
const MOVE_SECONDS = [-1, -0.1, 0.1, 1] as const

export type SplitBound = 'in' | 'out'
export type SplitLoopMode = 'piece' | 'cut' | null

export type SplitSegment = ReturnType<typeof splitSegments>[number]

type SplitEdit = { cutPointsSeconds: number[]; selectedIndex: number }

export type SplitChange = {
  cutPointsSeconds: number[]
  outputMode: NotebookSplitOutputMode
  selectedIndex: number
}

export type SplitNudge = {
  apply: () => void
  ariaLabel?: string
  delta: number
  disabled: boolean
  label: string
  title?: string
}

export type SplitEditorInput = {
  cutPointsSeconds: number[]
  destination: NotebookSplitDestination
  onChange: (next: SplitChange) => void
  outputMode: NotebookSplitOutputMode
  selectedIndex: number
  sourceDurationSeconds: number
  sourceFps?: number | null
}

export type SplitEditor = {
  activeCut: number | null
  activeCutIndex: number
  applyEdit: (edit: SplitEdit) => void
  boundDraft: (bound: SplitBound) => string
  boundNudges: (bound: SplitBound) => SplitNudge[]
  canMove: (delta: number) => boolean
  canNudge: (bound: SplitBound, delta: number) => boolean
  commitBounds: () => void
  deleteCut: () => void
  focusBound: (bound: SplitBound) => void
  focusedBound: SplitBound
  frameStep: number | null
  handleKeyDown: (event: KeyboardEvent<HTMLElement>) => void
  loopMode: SplitLoopMode
  loopWindows: LoopWindow[]
  mergeNext: () => void
  moveCut: (index: number, seconds: number) => void
  moveNudges: SplitNudge[]
  movePiece: (delta: number) => void
  nudge: (bound: SplitBound, delta: number) => void
  outputSummary: string
  playbackRate: number
  resultTimeline: SplitResultTimeline | null
  segments: SplitSegment[]
  selectCut: (index: number) => void
  selectOutputMode: (mode: NotebookSplitOutputMode) => void
  selectPiece: (index: number) => void
  selected: SplitSegment | undefined
  setBoundAt: (bound: SplitBound, seconds: number) => void
  setBoundDraft: (bound: SplitBound, value: string) => void
  setFromPlayer: (bound: SplitBound) => void
  setLoopMode: (mode: SplitLoopMode) => void
  slowPlayback: boolean
  soundEnabled: boolean
  sourceRef: RefObject<HTMLVideoElement | null>
  splitHalf: () => void
  toggleSlow: () => void
  toggleSound: () => void
  validationError: string | null
}

function sameCuts(next: readonly number[], current: readonly number[]): boolean {
  return next.every((value, index) => value === current[index])
}

function signedSeconds(delta: number): string {
  return `${delta > 0 ? '+' : '−'}${Math.abs(delta)}s`
}

function outputSummaryText(input: {
  destination: NotebookSplitDestination
  outputMode: NotebookSplitOutputMode
  pieceCount: number
  selected: { startSeconds: number; endSeconds: number } | undefined
}): string {
  const { selected } = input
  if (!selected) return ''
  if (input.outputMode === 'all') return `Apply creates ${input.pieceCount} cells`
  const range = `${formatSplitTimestamp(selected.startSeconds)}-${formatSplitTimestamp(selected.endSeconds)}`
  if (input.destination === 'in_place') {
    return input.outputMode === 'keep'
      ? `Apply trims the source in place to ${range}`
      : `Apply removes ${range} from the source in place`
  }
  return input.outputMode === 'keep'
    ? `Apply creates 1 cell: ${range}`
    : `Apply creates 1 cell without ${range}`
}

function keyStep(event: KeyboardEvent<HTMLElement>): number {
  if (event.altKey) return 0.01
  return event.shiftKey ? 1 : 0.1
}

export function useSplitEditor({
  cutPointsSeconds,
  destination,
  onChange,
  outputMode,
  selectedIndex,
  sourceDurationSeconds,
  sourceFps,
}: SplitEditorInput): SplitEditor {
  const sourceRef = useRef<HTMLVideoElement>(null)
  const [soundEnabled, setSoundEnabled] = useState(false)
  const [focusedBound, setFocusedBound] = useState<SplitBound>('in')
  const [inDraft, setInDraft] = useState<string | null>(null)
  const [outDraft, setOutDraft] = useState<string | null>(null)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [focusedCut, setFocusedCut] = useState<number | null>(null)
  const [loopMode, setLoopMode] = useState<SplitLoopMode>('piece')
  const [slowOverride, setSlowOverride] = useState<{ key: string; value: boolean } | null>(null)
  const segments = useMemo(() => splitSegments({
    cutPointsSeconds,
    sourceDurationSeconds,
  }), [cutPointsSeconds, sourceDurationSeconds])
  const selected = segments[selectedIndex] ?? segments[0]
  const frameStep = splitFrameStepSeconds(sourceFps)
  const windows = useMemo(() => selected
    ? previewWindows({ segment: selected, sourceDurationSeconds })
    : { segment: { startSeconds: 0, endSeconds: 0 }, surroundings: [] },
  [selected, sourceDurationSeconds])
  const pieceKey = selected ? `${selected.startSeconds}:${selected.endSeconds}` : ''
  const inInput = inDraft ?? selected?.startSeconds.toFixed(3) ?? ''
  const outInput = outDraft ?? selected?.endSeconds.toFixed(3) ?? ''
  const slowPlayback = slowOverride?.key === pieceKey
    ? slowOverride.value
    : defaultSlowLoopPlayback(selected?.durationSeconds ?? 1)
  const activeCutIndex = Math.min(
    Math.max(0, focusedCut ?? selectedIndex - 1),
    Math.max(0, cutPointsSeconds.length - 1),
  )
  const activeCut = cutPointsSeconds[activeCutIndex] ?? null
  const acrossCutWindows = activeCut === null
    ? windows.surroundings
    : [{
        startSeconds: Math.max(0, activeCut - 1),
        endSeconds: Math.min(sourceDurationSeconds, activeCut + 1),
      }]
  const cutWindows = outputMode === 'remove' ? windows.surroundings : acrossCutWindows
  const loopWindows = loopMode === 'cut' ? cutWindows : [windows.segment]

  const emit = (next: { cutPointsSeconds: number[]; outputMode?: NotebookSplitOutputMode; selectedIndex: number }) => {
    setValidationError(null)
    setInDraft(null)
    setOutDraft(null)
    onChange({
      cutPointsSeconds: next.cutPointsSeconds,
      outputMode: next.outputMode ?? outputMode,
      selectedIndex: next.selectedIndex,
    })
  }
  const applyEdit = (edit: SplitEdit) => {
    setInDraft(null)
    setOutDraft(null)
    emit(edit)
  }
  const boundEdit = (bound: SplitBound, deltaSeconds: number): SplitEdit => {
    const move = bound === 'out' ? moveSegmentEnd : moveSegmentStart
    return move({ cutPointsSeconds, deltaSeconds, index: selectedIndex, sourceDurationSeconds })
  }
  const canNudge = (bound: SplitBound, delta: number) => {
    const next = boundEdit(bound, delta)
    return !(sameCuts(next.cutPointsSeconds, cutPointsSeconds) && next.selectedIndex === selectedIndex)
  }
  const nudge = (bound: SplitBound, delta: number) => applyEdit(boundEdit(bound, delta))
  const commitBounds = () => {
    if (!selected) return
    const startSeconds = Math.round(Number(inInput) * 1000) / 1000
    const endSeconds = Math.round(Number(outInput) * 1000) / 1000
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)) {
      setValidationError('Enter start and end times in seconds')
      return
    }
    const edit = setSegmentBounds({
      cutPointsSeconds,
      endSeconds,
      index: selectedIndex,
      sourceDurationSeconds,
      startSeconds,
    })
    if (
      edit.cutPointsSeconds.length === cutPointsSeconds.length
      && sameCuts(edit.cutPointsSeconds, cutPointsSeconds)
      && (startSeconds !== selected.startSeconds || endSeconds !== selected.endSeconds)
    ) {
      setValidationError(
        `Choose a range from ${formatSplitTimestamp(selected.startSeconds)} that stays inside neighbouring pieces`,
      )
      setInDraft(null)
      setOutDraft(null)
      return
    }
    applyEdit(edit)
  }
  const setBoundAt = (bound: SplitBound, seconds: number) => {
    if (!selected || !Number.isFinite(seconds)) return
    applyEdit(setSegmentBounds({
      cutPointsSeconds,
      endSeconds: bound === 'out' ? seconds : selected.endSeconds,
      index: selectedIndex,
      sourceDurationSeconds,
      startSeconds: bound === 'in' ? seconds : selected.startSeconds,
    }))
  }
  const setFromPlayer = (bound: SplitBound) => {
    const currentTime = sourceRef.current?.currentTime
    if (typeof currentTime === 'number') setBoundAt(bound, currentTime)
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if (event.target instanceof HTMLInputElement) return
    event.preventDefault()
    const direction = event.key === 'ArrowLeft' ? -1 : 1
    nudge(focusedBound, direction * keyStep(event))
  }
  const moveCut = (index: number, seconds: number) => {
    setFocusedCut(index)
    applyEdit(moveSceneCut({ cutPointsSeconds, index, seconds, sourceDurationSeconds }))
  }
  const deleteCut = () => {
    if (activeCut === null) return
    applyEdit(removeSceneCut({ cutPointsSeconds, index: activeCutIndex }))
  }
  const moveEdit = (deltaSeconds: number) => moveSegment({
    cutPointsSeconds,
    deltaSeconds,
    index: selectedIndex,
    sourceDurationSeconds,
  })
  const boundNudges = (bound: SplitBound): SplitNudge[] => {
    const seconds = NUDGE_SECONDS.map((delta) => ({
      apply: () => nudge(bound, delta),
      delta,
      disabled: !canNudge(bound, delta),
      label: signedSeconds(delta),
    }))
    if (frameStep === null) return seconds
    const frames: SplitNudge[] = [
      { apply: () => nudge(bound, -frameStep), ariaLabel: 'Previous frame', delta: -frameStep, disabled: false, label: '−1f', title: 'Previous frame' },
      { apply: () => nudge(bound, frameStep), ariaLabel: 'Next frame', delta: frameStep, disabled: false, label: '+1f', title: 'Next frame' },
    ]
    return [...seconds.slice(0, 2), frames[0]!, ...seconds.slice(2, 4), frames[1]!, ...seconds.slice(4)]
  }
  const moveNudges: SplitNudge[] = MOVE_SECONDS.map((delta) => {
    const next = moveEdit(delta)
    return {
      apply: () => applyEdit(next),
      delta,
      disabled: sameCuts(next.cutPointsSeconds, cutPointsSeconds),
      label: signedSeconds(delta),
    }
  })

  return {
    activeCut,
    activeCutIndex,
    applyEdit,
    boundDraft: (bound) => bound === 'in' ? inInput : outInput,
    boundNudges,
    canMove: (delta) => !sameCuts(moveEdit(delta).cutPointsSeconds, cutPointsSeconds),
    canNudge,
    commitBounds,
    deleteCut,
    focusBound: setFocusedBound,
    focusedBound,
    frameStep,
    handleKeyDown,
    loopMode,
    loopWindows,
    mergeNext: () => applyEdit(mergeSegmentWithNext({ cutPointsSeconds, index: selectedIndex, sourceDurationSeconds })),
    moveCut,
    moveNudges,
    movePiece: (delta) => applyEdit(moveEdit(delta)),
    nudge,
    outputSummary: outputSummaryText({ destination, outputMode, pieceCount: segments.length, selected }),
    playbackRate: slowPlayback ? 0.25 : 1,
    resultTimeline: outputMode === 'all'
      ? null
      : splitResultTimeline({ cutPointsSeconds, outputMode, selectedIndex, sourceDurationSeconds }),
    segments,
    selectCut: setFocusedCut,
    selectOutputMode: (mode) => emit({ cutPointsSeconds, outputMode: mode, selectedIndex }),
    selectPiece: (index) => emit({ cutPointsSeconds, selectedIndex: index }),
    selected,
    setBoundAt,
    setBoundDraft: (bound, value) => (bound === 'in' ? setInDraft : setOutDraft)(value),
    setFromPlayer,
    setLoopMode,
    slowPlayback,
    soundEnabled,
    sourceRef,
    splitHalf: () => applyEdit(splitSegmentInHalf({ cutPointsSeconds, index: selectedIndex, sourceDurationSeconds })),
    toggleSlow: () => setSlowOverride({ key: pieceKey, value: !slowPlayback }),
    toggleSound: () => setSoundEnabled((current) => !current),
    validationError,
  }
}
