import { useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { NotebookCell, NotebookEdge } from 'videobook-engine'
import { notebookGridTag } from 'videobook-engine/notebook-grid'
import { formatMediaTime } from '@/videobook/notebook-cell-presentation'
import { SourceFilmstrip } from './confirm/SourceFilmstrip'
import { TimelineAxis } from './confirm/TimelineAxis'
import './SplitCellRange.css'

type SplitBound = 'startSeconds' | 'endSeconds'

type SplitRangeAsset = {
  duration: number | null
  mediaUrl: string | null
}

type SplitRangeSource = {
  address: string
  duration: number | null
  mediaUrl: string | null
}

type SplitDrag = {
  bound: SplitBound
  seconds: number
}

const FILMSTRIP_TILES = 8
const MIN_RANGE_SECONDS = 0.05
const HANDLE_STEP_SECONDS = 0.1
const HANDLE_BIG_STEP_SECONDS = 1

function splitRangeSource(
  cell: NotebookCell,
  cells: readonly NotebookCell[],
  edges: readonly NotebookEdge[],
  assets: ReadonlyMap<string, SplitRangeAsset> | undefined,
): SplitRangeSource | null {
  const edge = edges.find((candidate) =>
    candidate.target === cell.id && candidate.targetInput === 'video')
  const source = edge ? cells.find((candidate) => candidate.id === edge.source) : undefined
  if (!source) return null
  const asset = assets?.get(source.id)
  const duration = asset?.duration
  return {
    address: notebookGridTag(source.slot),
    duration: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null,
    mediaUrl: asset?.mediaUrl ?? null,
  }
}

function secondsLabel(value: number): string {
  return `${Number(value.toFixed(2))}s`
}

function roundedSeconds(value: number): number {
  return Math.round(value * 100) / 100
}

function nudgedSeconds(value: string, delta: number): string {
  const current = Number(value)
  const base = value.trim() && Number.isFinite(current) ? current : 0
  return String(Math.max(0, roundedSeconds(base + delta)))
}

function draftSeconds(value: string): number | null {
  const parsed = Number(value)
  return value.trim() && Number.isFinite(parsed) ? parsed : null
}

function percent(seconds: number, durationSeconds: number): number {
  return Math.min(100, Math.max(0, (seconds / durationSeconds) * 100))
}

function clampBound(bound: SplitBound, seconds: number, start: number, end: number, durationSeconds: number): number {
  const clamped = Math.min(durationSeconds, Math.max(0, seconds))
  return roundedSeconds(bound === 'startSeconds'
    ? Math.min(clamped, end - MIN_RANGE_SECONDS)
    : Math.max(clamped, start + MIN_RANGE_SECONDS))
}

function pointerSeconds(event: PointerEvent<HTMLElement>, track: HTMLElement | null, durationSeconds: number): number | null {
  const rect = track?.getBoundingClientRect()
  if (!rect || rect.width <= 0) return null
  return (Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))) * durationSeconds
}

function keyStep(event: KeyboardEvent<HTMLElement>): number {
  const size = event.shiftKey ? HANDLE_BIG_STEP_SECONDS : HANDLE_STEP_SECONDS
  if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') return -size
  if (event.key === 'ArrowRight' || event.key === 'ArrowUp') return size
  return 0
}

function SplitModeSwitch({ mode }: { mode: 'range' | 'points' }) {
  return (
    <div className="dock-segmented dock-segmented-compact" role="group" aria-label="Split by">
      <button
        type="button"
        aria-pressed={mode === 'range'}
        disabled={mode !== 'range'}
        title={mode === 'range' ? undefined : 'Fixed when the split is created'}
      >
        By range
      </button>
      <button
        type="button"
        aria-pressed={mode === 'points'}
        disabled={mode !== 'points'}
        title={mode === 'points' ? undefined : 'Fixed when the split is created'}
      >
        By points
      </button>
    </div>
  )
}

function SplitRangeHead({ mode, summary }: { mode: 'range' | 'points'; summary?: string | null }) {
  return (
    <div className="split-cell-head">
      <span className="dock-section-label">Keep</span>
      {summary && <span className="split-cell-head-summary">{summary}</span>}
      <SplitModeSwitch mode={mode} />
    </div>
  )
}

function SplitRangeStrip({
  busy,
  durationSeconds,
  endSeconds,
  mediaUrl,
  startSeconds,
  onChange,
}: {
  busy: boolean
  durationSeconds: number
  endSeconds: number
  mediaUrl: string
  startSeconds: number
  onChange: (field: SplitBound, value: string) => void
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<SplitDrag | null>(null)
  const start = Math.min(durationSeconds, Math.max(0, startSeconds))
  const end = Math.min(durationSeconds, Math.max(start, endSeconds))
  const shown = (bound: SplitBound) => drag?.bound === bound ? drag.seconds : bound === 'startSeconds' ? start : end
  const left = percent(shown('startSeconds'), durationSeconds)
  const right = percent(shown('endSeconds'), durationSeconds)
  const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (!drag) return
    const seconds = pointerSeconds(event, trackRef.current, durationSeconds)
    if (seconds === null) return
    setDrag({ bound: drag.bound, seconds: clampBound(drag.bound, seconds, start, end, durationSeconds) })
  }
  const endDrag = () => {
    if (drag && drag.seconds !== (drag.bound === 'startSeconds' ? start : end)) {
      onChange(drag.bound, String(drag.seconds))
    }
    setDrag(null)
  }
  const nudge = (bound: SplitBound, event: KeyboardEvent<HTMLButtonElement>) => {
    const step = keyStep(event)
    if (step === 0) return
    event.preventDefault()
    onChange(bound, String(clampBound(bound, shown(bound) + step, start, end, durationSeconds)))
  }
  const handle = (bound: SplitBound) => {
    const seconds = shown(bound)
    const name = bound === 'startSeconds' ? 'Start' : 'End'
    return (
      <button
        type="button"
        className="split-cell-strip-handle"
        data-bound={bound === 'startSeconds' ? 'start' : 'end'}
        data-dragging={drag?.bound === bound || undefined}
        style={{ left: `${percent(seconds, durationSeconds)}%` }}
        aria-label={`${name} handle at ${formatMediaTime(seconds)}`}
        title={`Drag to move the ${name.toLowerCase()}; arrow keys nudge 0.1 s, Shift 1 s`}
        disabled={busy}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          setDrag({ bound, seconds })
        }}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={() => setDrag(null)}
        onKeyDown={(event) => nudge(bound, event)}
      />
    )
  }
  return (
    <div className="split-cell-strip">
      <div ref={trackRef} className="split-cell-strip-track">
        <SourceFilmstrip count={FILMSTRIP_TILES} durationSeconds={durationSeconds} mediaUrl={mediaUrl} />
        <span className="split-cell-strip-cut" style={{ left: 0, width: `${left}%` }} aria-hidden="true" />
        <span className="split-cell-strip-cut" style={{ left: `${right}%`, right: 0 }} aria-hidden="true" />
        <span className="split-cell-strip-kept" style={{ left: `${left}%`, width: `${Math.max(0, right - left)}%` }} aria-hidden="true" />
        {handle('startSeconds')}
        {handle('endSeconds')}
      </div>
      <TimelineAxis durationSeconds={durationSeconds} />
    </div>
  )
}

function TimingStepperField({
  id,
  label,
  name,
  value,
  onChange,
}: {
  id: string
  label: string
  name: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div className="inspector-timing-field">
      <label htmlFor={id}>{label}</label>
      <div className="dock-stepper">
        <button type="button" aria-label={`${name} 0.1 s earlier`} onClick={() => onChange(nudgedSeconds(value, -0.1))}>
          <Minus size={15} aria-hidden="true" />
        </button>
        <input
          id={id}
          type="number"
          min="0"
          step="0.01"
          value={value}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) event.preventDefault()
          }}
          onChange={(event) => onChange(event.target.value)}
        />
        <button type="button" aria-label={`${name} 0.1 s later`} onClick={() => onChange(nudgedSeconds(value, 0.1))}>
          <Plus size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}

function SplitRangeSummary({
  endSeconds,
  source,
  startSeconds,
  onSetEnd,
}: {
  endSeconds: string
  source: SplitRangeSource | null
  startSeconds: string
  onSetEnd: (value: string) => void
}) {
  const start = draftSeconds(startSeconds)
  const end = draftSeconds(endSeconds)
  const duration = source?.duration ?? null
  if (start === null || end === null) return null
  if (duration !== null && end > duration) {
    return (
      <div className="inspector-split-range-issue" role="status">
        <span>End is past the end of {source?.address} ({secondsLabel(duration)}).</span>
        <button type="button" className="dock-button dock-button-danger" onClick={() => onSetEnd(String(duration))}>
          Set end to {secondsLabel(duration)}
        </button>
      </div>
    )
  }
  if (end <= start) return null
  return (
    <p className="inspector-split-range-summary">
      Keeps {secondsLabel(start)} to {secondsLabel(end)} · a {secondsLabel(end - start)} clip
    </p>
  )
}

function keptClipLabel(startSeconds: string, endSeconds: string): string | null {
  const start = draftSeconds(startSeconds)
  const end = draftSeconds(endSeconds)
  return start !== null && end !== null && end > start ? `a ${secondsLabel(end - start)} clip` : null
}

export function SplitCellRange({
  assets,
  busy,
  cell,
  cells,
  edges,
  endSeconds,
  startSeconds,
  onChange,
}: {
  assets: ReadonlyMap<string, SplitRangeAsset> | undefined
  busy: boolean
  cell: NotebookCell
  cells: readonly NotebookCell[]
  edges: readonly NotebookEdge[]
  endSeconds: string
  startSeconds: string
  onChange: (field: SplitBound, value: string) => void
}) {
  const source = splitRangeSource(cell, cells, edges, assets)
  const startId = useId()
  const endId = useId()
  const start = draftSeconds(startSeconds)
  const end = draftSeconds(endSeconds)
  const strip = source?.mediaUrl && source.duration !== null && start !== null && end !== null
    ? { mediaUrl: source.mediaUrl, durationSeconds: source.duration }
    : null
  return (
    <section className="inspector-split-range" aria-label="Kept range">
      <SplitRangeHead mode="range" summary={keptClipLabel(startSeconds, endSeconds)} />
      {strip && start !== null && end !== null && (
        <SplitRangeStrip
          busy={busy}
          durationSeconds={strip.durationSeconds}
          mediaUrl={strip.mediaUrl}
          startSeconds={start}
          endSeconds={end}
          onChange={onChange}
        />
      )}
      <div className="inspector-split-range-fields">
        <TimingStepperField id={startId} label="Start seconds" name="Start" value={startSeconds} onChange={(value) => onChange('startSeconds', value)} />
        <TimingStepperField id={endId} label="End seconds" name="End" value={endSeconds} onChange={(value) => onChange('endSeconds', value)} />
        <SplitRangeSummary
          startSeconds={startSeconds}
          endSeconds={endSeconds}
          source={source}
          onSetEnd={(value) => onChange('endSeconds', value)}
        />
      </div>
    </section>
  )
}

export function SplitCellPoints({ cutPoints }: { cutPoints: readonly unknown[] | null }) {
  const cutPointsId = useId()
  const chunksId = useId()
  return (
    <section className="inspector-split-range" aria-label="Cut points">
      <SplitRangeHead mode="points" />
      <div className="inspector-field-pair">
        <div className="inspector-timing-field">
          <label htmlFor={cutPointsId}>Cut points</label>
          <input id={cutPointsId} type="text" value={cutPoints ? cutPoints.join(', ') : ''} readOnly />
        </div>
        <div className="inspector-timing-field">
          <label htmlFor={chunksId}>Chunks</label>
          <input id={chunksId} type="text" value={cutPoints ? String(cutPoints.length + 1) : ''} readOnly />
        </div>
      </div>
    </section>
  )
}
