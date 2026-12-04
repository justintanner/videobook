import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from 'react'
import { Plus } from 'lucide-react'
import type { SceneData, SceneMarker } from '../../../../server/src/scene-cuts'
import { cutKey, type CutReviewRow } from '@/videobook/cut-review'
import { formatSplitTimestamp } from '@/videobook/notebook-split-command'
import { filmstripTileFrames, snapToFrame } from '@/videobook/scene-timeline-edits'
import { TimelineAxis } from './TimelineAxis'

type CutReviewTimelineProps = {
  candidates: readonly SceneMarker[]
  currentSeconds: number | null
  frameStep: number | null
  onAdd: (seconds: number) => void
  onSelect: (seconds: number) => void
  rows: readonly CutReviewRow[]
  scenes: SceneData
}

type TrackSize = { height: number; width: number }

function percent(seconds: number, duration: number): string {
  return `${Math.min(100, Math.max(0, (seconds / duration) * 100))}%`
}

function useTrackSize(trackRef: RefObject<HTMLDivElement | null>): TrackSize {
  const [size, setSize] = useState<TrackSize>({ height: 0, width: 0 })
  useEffect(() => {
    const track = trackRef.current
    if (!track) return
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      setSize({ height: rect?.height ?? 0, width: rect?.width ?? 0 })
    })
    observer.observe(track)
    return () => observer.disconnect()
  }, [trackRef])
  return size
}

function trackSeconds(event: MouseEvent<HTMLDivElement>, duration: number, frameStep: number | null): number | null {
  const rect = event.currentTarget.getBoundingClientRect()
  if (rect.width <= 0) return null
  const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
  return snapToFrame(ratio * duration, frameStep)
}

function Filmstrip({ scenes, size }: { scenes: SceneData; size: TrackSize }) {
  const filmstrip = scenes.filmstrip
  if (!filmstrip || size.width <= 0 || size.height <= 0) return null
  const tileWidth = size.height * (filmstrip.frameWidth / filmstrip.frameHeight)
  const tiles = Math.max(1, Math.round(size.width / tileWidth))
  const shownWidth = size.width / tiles
  return (
    <div className="cut-review-filmstrip" aria-hidden="true">
      {filmstripTileFrames({ frames: filmstrip.frames, tiles }).map((frame, tile) => (
        <span
          key={`${tile}:${frame}`}
          style={{
            backgroundImage: `url(${filmstrip.url})`,
            backgroundSize: `${filmstrip.frames * shownWidth}px ${size.height}px`,
            backgroundPosition: `${-frame * shownWidth}px 0`,
            width: `${shownWidth}px`,
          }}
        />
      ))}
    </div>
  )
}

function TimelineHead({
  fps,
  durationSeconds,
  playheadSeconds,
  onAdd,
}: {
  durationSeconds: number
  fps: number
  onAdd: (seconds: number) => void
  playheadSeconds: number | null
}) {
  return (
    <div className="cut-review-timeline-head">
      <span className="confirm-section-label">Source · {formatSplitTimestamp(durationSeconds)} · {Number(fps.toFixed(2))} fps</span>
      <span className="cut-review-timeline-spacer" />
      <button
        type="button"
        disabled={playheadSeconds === null}
        onClick={() => {
          if (playheadSeconds !== null) onAdd(playheadSeconds)
        }}
      >
        <Plus size={14} aria-hidden="true" />Add cut at playhead
      </button>
      <span className="cut-review-timeline-hint">
        <span className="cut-review-hint-pointer">click the strip to place the playhead · double-click to add a cut</span>
        <span className="cut-review-hint-touch">tap the strip to place the playhead</span>
      </span>
    </div>
  )
}

export function CutReviewTimeline({
  candidates,
  currentSeconds,
  frameStep,
  onAdd,
  onSelect,
  rows,
  scenes,
}: CutReviewTimelineProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  const size = useTrackSize(trackRef)
  const [playheadSeconds, setPlayheadSeconds] = useState<number | null>(null)
  const duration = scenes.durationSeconds
  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    setPlayheadSeconds(trackSeconds(event, duration, frameStep))
  }
  const handleDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    const seconds = trackSeconds(event, duration, frameStep)
    if (seconds !== null) onAdd(seconds)
  }
  return (
    <section className="cut-review-timeline" aria-label="Timeline">
      <TimelineHead durationSeconds={duration} fps={scenes.fps} playheadSeconds={playheadSeconds} onAdd={onAdd} />
      <div
        ref={trackRef}
        className="cut-review-track"
        title="Click to place the playhead, double-click to add a cut"
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
      >
        <Filmstrip scenes={scenes} size={size} />
        {candidates.map((marker) => (
          <span
            key={`candidate:${cutKey(marker.t)}`}
            className="cut-review-candidate"
            style={{ left: percent(marker.t, duration) }}
            aria-hidden="true"
          />
        ))}
        {playheadSeconds !== null && (
          <span className="cut-review-playhead" style={{ left: percent(playheadSeconds, duration) }} aria-hidden="true" />
        )}
        {rows.map((row) => (
          <button
            key={cutKey(row.t)}
            type="button"
            className={`cut-review-tick cut-review-tick-${row.status}${row.t === currentSeconds ? ' current' : ''}`}
            style={{ left: percent(row.t, duration) }}
            aria-label={`Cut at ${formatSplitTimestamp(row.t)}, ${row.status}`}
            onClick={() => onSelect(row.t)}
          />
        ))}
        {currentSeconds !== null && (
          <span className="cut-review-flag" style={{ left: percent(currentSeconds, duration) }} aria-hidden="true">
            {formatSplitTimestamp(currentSeconds)}
          </span>
        )}
      </div>
      <TimelineAxis durationSeconds={duration} />
    </section>
  )
}
