import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { formatSplitTimestamp, type NotebookSplitOutputMode } from '@/videobook/notebook-split-command'
import { snapToFrame } from '@/videobook/scene-timeline-edits'
import type { SplitResultTimeline as ResultTimeline, TimelineSpan } from '@/videobook/split-result-timeline'
import { SourceFilmstrip } from '../SourceFilmstrip'
import { TimelineAxis } from '../TimelineAxis'
import type { SplitBound, SplitSegment } from './useSplitEditor'

const FILMSTRIP_TILES = 16
const MIN_HANDLE_GAP_SECONDS = 0.02

type Drag = { bound: SplitBound; seconds: number }

type SplitResultTimelineProps = {
  activeCut: number | null
  children?: ReactNode
  durationSeconds: number
  frameStep: number | null
  head?: ReactNode
  mediaUrl: string
  onBoundCommit: (bound: SplitBound, seconds: number) => void
  onFocusBound: (bound: SplitBound) => void
  outputMode: NotebookSplitOutputMode
  result: ResultTimeline | null
  segments: readonly SplitSegment[]
  selected: SplitSegment | undefined
  videoRef: RefObject<HTMLVideoElement | null>
}

function percent(seconds: number, totalSeconds: number): string {
  if (!(totalSeconds > 0)) return '0%'
  return `${Math.min(100, Math.max(0, (seconds / totalSeconds) * 100))}%`
}

function spanStyle(span: TimelineSpan, totalSeconds: number): CSSProperties {
  return {
    left: percent(span.startSeconds, totalSeconds),
    width: percent(span.endSeconds - span.startSeconds, totalSeconds),
  }
}

function useVideoTime(videoRef: RefObject<HTMLVideoElement | null>): number {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const update = () => setSeconds(video.currentTime)
    video.addEventListener('timeupdate', update)
    video.addEventListener('seeked', update)
    return () => {
      video.removeEventListener('timeupdate', update)
      video.removeEventListener('seeked', update)
    }
  }, [videoRef])
  return seconds
}

function pointerSeconds(
  event: PointerEvent<HTMLElement>,
  track: HTMLElement | null,
  durationSeconds: number,
  frameStep: number | null,
): number | null {
  const rect = track?.getBoundingClientRect()
  if (!rect || rect.width <= 0) return null
  const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
  return snapToFrame(ratio * durationSeconds, frameStep)
}

function clampToPiece(bound: SplitBound, seconds: number, selected: SplitSegment): number {
  return bound === 'in'
    ? Math.min(seconds, selected.endSeconds - MIN_HANDLE_GAP_SECONDS)
    : Math.max(seconds, selected.startSeconds + MIN_HANDLE_GAP_SECONDS)
}

function boundOf(selected: SplitSegment, bound: SplitBound): number {
  return bound === 'in' ? selected.startSeconds : selected.endSeconds
}

function pieceNumber(index: number): string {
  return String(index + 1).padStart(2, '0')
}

function TrackOverlays({
  durationSeconds,
  outputMode,
  result,
  segments,
}: {
  durationSeconds: number
  outputMode: NotebookSplitOutputMode
  result: ResultTimeline | null
  segments: readonly SplitSegment[]
}) {
  if (outputMode === 'all') {
    return segments.map((segment) => (
      <span
        key={`piece:${segment.startSeconds}`}
        className="confirm-split-span"
        data-alt={segment.index % 2 === 1 || undefined}
        style={spanStyle(segment, durationSeconds)}
      >
        {pieceNumber(segment.index)}
      </span>
    ))
  }
  return (result?.removed ?? []).map((span) => (
    <span
      key={`removed:${span.startSeconds}`}
      className="confirm-split-removed"
      data-mode={outputMode}
      style={spanStyle(span, durationSeconds)}
    />
  ))
}

export function SplitResultTimeline({
  activeCut,
  children,
  durationSeconds,
  frameStep,
  head,
  mediaUrl,
  onBoundCommit,
  onFocusBound,
  outputMode,
  result,
  segments,
  selected,
  videoRef,
}: SplitResultTimelineProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const playheadSeconds = useVideoTime(videoRef)
  const shown = (bound: SplitBound) => drag?.bound === bound
    ? drag.seconds
    : selected ? boundOf(selected, bound) : 0
  const startDrag = (bound: SplitBound, event: PointerEvent<HTMLButtonElement>) => {
    if (!selected) return
    event.currentTarget.setPointerCapture(event.pointerId)
    onFocusBound(bound)
    setDrag({ bound, seconds: boundOf(selected, bound) })
  }
  const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (!drag || !selected) return
    const seconds = pointerSeconds(event, trackRef.current, durationSeconds, frameStep)
    if (seconds === null) return
    setDrag({ bound: drag.bound, seconds: clampToPiece(drag.bound, seconds, selected) })
  }
  const endDrag = () => {
    if (drag && selected && drag.seconds !== boundOf(selected, drag.bound)) {
      onBoundCommit(drag.bound, drag.seconds)
    }
    setDrag(null)
  }
  const handle = (bound: SplitBound) => {
    const seconds = shown(bound)
    return (
      <button
        type="button"
        className="confirm-split-handle"
        data-bound={bound}
        data-dragging={drag?.bound === bound || undefined}
        style={{ left: percent(seconds, durationSeconds) }}
        aria-label={`${bound === 'in' ? 'IN' : 'OUT'} handle at ${formatSplitTimestamp(seconds)}`}
        onFocus={() => onFocusBound(bound)}
        onPointerDown={(event) => startDrag(bound, event)}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={() => setDrag(null)}
      />
    )
  }
  const selection = selected
    ? { startSeconds: shown('in'), endSeconds: shown('out') }
    : null

  return (
    <section className="confirm-split-timeline" aria-label="Timeline">
      {head}
      <TimelineAxis durationSeconds={durationSeconds} />
      <div ref={trackRef} className="confirm-split-track" data-mode={outputMode}>
        <SourceFilmstrip count={FILMSTRIP_TILES} durationSeconds={durationSeconds} mediaUrl={mediaUrl} />
        <TrackOverlays durationSeconds={durationSeconds} outputMode={outputMode} result={result} segments={segments} />
        {selection && (
          <span
            className="confirm-split-selection"
            data-mode={outputMode}
            style={spanStyle(selection, durationSeconds)}
            aria-hidden="true"
          />
        )}
        {activeCut !== null && outputMode === 'all' && (
          <span className="confirm-split-cut-marker" style={{ left: percent(activeCut, durationSeconds) }} aria-hidden="true" />
        )}
        <span className="confirm-split-playhead" style={{ left: percent(playheadSeconds, durationSeconds) }} aria-hidden="true" />
        {selected && handle('in')}
        {selected && handle('out')}
      </div>
      {children}
    </section>
  )
}
