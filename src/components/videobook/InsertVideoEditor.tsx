import { useId, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { Eye, Minus, Plus } from 'lucide-react'
import { insertVideoReviewError, insertVideoSource } from '@/videobook/insert-video-review'
import { generationSettingsError, type GenerationControl, type GenerationControlValue } from '@/videobook/notebook-generation-actions'
import type { GenerationReviewSource } from './confirm/bodies/GenerationBody'
import './InsertVideoEditor.css'

type Props = {
  sources: readonly GenerationReviewSource[]
  settings: Record<string, GenerationControlValue>
  controls: readonly GenerationControl[]
  busy: boolean
  onChange: (name: string, value: GenerationControlValue | undefined) => void
}

type TimingName = 'start_time' | 'resume_time' | 'duration'

type TimingField = {
  name: TimingName
  label: string
  hint: string
}

type HandleStyle = CSSProperties & {
  '--insert-min': number
  '--insert-max': number
  '--insert-total': number
}

const CUT_MINIMUM = 1.625
const DURATION_MINIMUM = 5
const DURATION_MAXIMUM = 13

const timingFields: readonly TimingField[] = [
  { name: 'start_time', label: 'Replace from', hint: 'Keep the original before this point.' },
  { name: 'resume_time', label: 'Resume original at', hint: 'Keep the original after this point.' },
  { name: 'duration', label: 'New scene length', hint: 'Generate 5–13 seconds of new footage.' },
]

function seconds(value: number): string {
  return `${Number(value.toFixed(3))}s`
}

function valueOf(settings: Props['settings'], name: string): number | undefined {
  const value = settings[name]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function fieldMinimum(name: TimingName): number {
  return name === 'duration' ? DURATION_MINIMUM : CUT_MINIMUM
}

function fieldMaximum(name: TimingName, sourceDuration: number): number {
  return name === 'duration' ? DURATION_MAXIMUM : Math.min(60, sourceDuration || 60)
}

function fieldStep(name: TimingName): number {
  return name === 'duration' ? 1 : 0.1
}

function steppedValue(name: TimingName, value: number | undefined, direction: number, sourceDuration: number): number {
  const minimum = fieldMinimum(name)
  const next = (value ?? minimum) + direction * fieldStep(name)
  return Number(Math.min(fieldMaximum(name, sourceDuration), Math.max(minimum, next)).toFixed(3))
}

function Segment({ length, title, kind }: { length: number; title: string; kind: 'kept' | 'removed' | 'new' }) {
  if (length <= 0) return null
  return <span className={`insert-video-segment ${kind}`} style={{ flexGrow: length }} title={title}><span>{kind === 'new' ? `New · ${seconds(length)}` : seconds(length)}</span></span>
}

function TimingStepper({
  busy,
  field,
  inputId,
  errorId,
  invalid,
  minimum,
  sourceDuration,
  value,
  onChange,
}: {
  busy: boolean
  field: TimingField
  inputId: string
  errorId: string | undefined
  invalid: boolean
  minimum: number | undefined
  sourceDuration: number
  value: number | undefined
  onChange: (value: number | undefined) => void
}) {
  const maximum = fieldMaximum(field.name, sourceDuration)
  return (
    <div className="confirm-stepper insert-video-stepper" data-invalid={invalid ? 'true' : undefined}>
      <button
        type="button"
        aria-label={`${field.label} ${fieldStep(field.name)} s earlier`}
        disabled={busy}
        onClick={() => onChange(steppedValue(field.name, value, -1, sourceDuration))}
      >
        <Minus size={15} aria-hidden="true" />
      </button>
      <input
        id={inputId}
        type="number"
        step="any"
        min={minimum}
        max={maximum}
        value={value ?? ''}
        disabled={busy}
        aria-describedby={errorId}
        aria-invalid={invalid}
        onChange={(event) => onChange(event.target.value === '' ? undefined : event.target.valueAsNumber)}
      />
      <button
        type="button"
        aria-label={`${field.label} ${fieldStep(field.name)} s later`}
        disabled={busy}
        onClick={() => onChange(steppedValue(field.name, value, 1, sourceDuration))}
      >
        <Plus size={15} aria-hidden="true" />
      </button>
    </div>
  )
}

function CutHandles({
  busy,
  resume,
  sourceDuration,
  start,
  width,
  onChange,
}: {
  busy: boolean
  resume: number | undefined
  sourceDuration: number
  start: number | undefined
  width: string
  onChange: (name: TimingName, value: number) => void
}) {
  if (sourceDuration <= CUT_MINIMUM) return null
  const maximum = fieldMaximum('start_time', sourceDuration)
  const style: HandleStyle = { width, '--insert-min': CUT_MINIMUM, '--insert-max': maximum, '--insert-total': sourceDuration }
  const handle = (name: 'start_time' | 'resume_time', label: string, value: number | undefined) => (
    <input
      type="range"
      className="insert-video-handle"
      aria-label={`${label} slider`}
      min={CUT_MINIMUM}
      max={maximum}
      step="0.001"
      value={Math.min(maximum, Math.max(CUT_MINIMUM, value ?? CUT_MINIMUM))}
      disabled={busy}
      onChange={(event) => onChange(name, event.target.valueAsNumber)}
    />
  )
  return (
    <div className="insert-video-handles" style={style}>
      {handle('start_time', 'Replace from', start)}
      {handle('resume_time', 'Resume original at', resume)}
    </div>
  )
}

function Monitor({
  address,
  busy,
  mediaError,
  playhead,
  sourceDuration,
  start,
  thumbnailUrl,
  url,
  video,
  onMediaError,
  onPlayhead,
  onChange,
}: {
  address: string
  busy: boolean
  mediaError: boolean
  playhead: number
  sourceDuration: number
  start: number | undefined
  thumbnailUrl: string | null
  url: string
  video: RefObject<HTMLVideoElement | null>
  onMediaError: () => void
  onPlayhead: (time: number) => void
  onChange: (name: TimingName, value: number) => void
}) {
  return (
    <div className="insert-video-monitor">
      <div className="confirm-stage insert-video-stage">
        <video ref={video} src={url} poster={thumbnailUrl ?? undefined} controls playsInline preload="metadata" aria-label="Original video for insert" onTimeUpdate={(event) => onPlayhead(event.currentTarget.currentTime)} onError={onMediaError} />
        <span className="insert-video-stage-label">Original @{address}{sourceDuration > 0 ? ` · ${seconds(sourceDuration)}` : ''}</span>
      </div>
      <div className="insert-video-playhead">
        <span>Scrub to a cut point · <strong>{seconds(playhead)}</strong></span>
        <button type="button" disabled={busy || mediaError || playhead < CUT_MINIMUM || playhead > 60 || playhead >= sourceDuration} onClick={() => onChange('start_time', Number(playhead.toFixed(3)))}>Replace from here</button>
        <button type="button" disabled={busy || mediaError || playhead <= (start ?? CUT_MINIMUM) || playhead > 60} onClick={() => onChange('resume_time', Number(playhead.toFixed(3)))}>Resume from here</button>
      </div>
    </div>
  )
}

export function InsertVideoEditor({ sources, settings, controls, busy, onChange }: Props) {
  const source = insertVideoSource(sources)
  return <InsertVideoTiming key={source?.asset?.mediaUrl ?? source?.cellId ?? 'empty'} sources={sources} settings={settings} controls={controls} busy={busy} onChange={onChange} />
}

function InsertVideoTiming({ sources, settings, controls, busy, onChange }: Props) {
  const source = insertVideoSource(sources)
  const video = useRef<HTMLVideoElement>(null)
  const [playhead, setPlayhead] = useState(0)
  const [mediaError, setMediaError] = useState(false)
  const errorId = useId()
  const sourceDuration = source?.asset?.duration ?? 0
  const start = valueOf(settings, 'start_time')
  const resume = valueOf(settings, 'resume_time')
  const duration = valueOf(settings, 'duration') ?? Number(controls.find((control) => control.name === 'duration')?.defaultValue ?? DURATION_MINIMUM)
  const timingControls = controls.flatMap((control) => {
    const field = timingFields.find((item) => item.name === control.name)
    return field ? [{ ...control, label: field.label }] : []
  })
  const error = insertVideoReviewError('fal:minimax/h3-max/insert-video', settings, sources)
    ?? generationSettingsError(timingControls, settings)
  const valid = !error && start !== undefined && resume !== undefined
  const total = valid ? start + duration + sourceDuration - resume : null
  const scale = Math.max(sourceDuration, total ?? 0)
  const originalWidth = `${scale > 0 ? sourceDuration / scale * 100 : 100}%`
  const canSeek = Boolean(source?.asset?.mediaUrl) && !mediaError
  const seek = (time: number) => {
    if (!video.current || !Number.isFinite(video.current.duration)) return
    video.current.currentTime = Math.max(0, Math.min(time, video.current.duration))
  }
  const changeTime = (name: string, value: number | undefined) => {
    onChange(name, value)
    if (value !== undefined && name !== 'duration') seek(value)
  }

  return (
    <section className="insert-video-editor" aria-label="Insert scene timing">
      <header><strong>Insert a new scene</strong><span>{source ? `Original @${source.address} · ${sourceDuration > 0 ? seconds(sourceDuration) : 'duration unavailable'}` : 'Choose an original video'}</span></header>
      <p>Replace a section while keeping the original footage before and after it.</p>
      <div className="insert-video-layout">
        {source?.asset?.mediaUrl && (
          <Monitor
            address={source.address}
            busy={busy}
            mediaError={mediaError}
            playhead={playhead}
            sourceDuration={sourceDuration}
            start={start}
            thumbnailUrl={source.asset.thumbnailUrl ?? null}
            url={source.asset.mediaUrl}
            video={video}
            onMediaError={() => setMediaError(true)}
            onPlayhead={setPlayhead}
            onChange={changeTime}
          />
        )}
        <div className="insert-video-fields">
          {timingFields.map((field) => {
            const value = valueOf(settings, field.name) ?? (field.name === 'duration' ? duration : undefined)
            const inputId = `${errorId}-${field.name}`
            return <div className="insert-video-field" key={field.name}>
              <div className="insert-video-field-label">
                <label htmlFor={inputId}><span>{field.label}</span> <small>(seconds)</small></label>
                {field.name !== 'duration' && <button type="button" className="insert-video-view" aria-label={`View ${field.label.toLowerCase()} cut point`} title="Show this frame in the monitor" disabled={busy || value === undefined || value > sourceDuration || !canSeek} onClick={() => seek(value!)}><Eye size={14} aria-hidden="true" />View</button>}
              </div>
              <TimingStepper
                busy={busy}
                field={field}
                inputId={inputId}
                errorId={error ? errorId : undefined}
                invalid={Boolean(error)}
                minimum={controls.find((control) => control.name === field.name)?.minimum}
                sourceDuration={sourceDuration}
                value={value}
                onChange={(next) => changeTime(field.name, next)}
              />
              <small>{field.hint}</small>
            </div>
          })}
        </div>
        <div className="insert-video-tracks">
          <div className="insert-video-track-row">
            <strong>Original</strong>
            <div className="insert-video-track-frame">
              <div className="insert-video-track" role="img" aria-label={valid ? `Original: keep 0 to ${start}s, replace ${start} to ${resume}s, keep ${resume} to ${sourceDuration}s` : 'Original video: choose a valid replacement range'}>
                {valid ? <div className="insert-video-track-content" style={{ width: originalWidth }}><Segment kind="kept" length={start} title={`Keep · ${seconds(start)}`} /><Segment kind="removed" length={resume - start} title={`Replace · ${seconds(resume - start)}`} /><Segment kind="kept" length={sourceDuration - resume} title={`Keep · ${seconds(sourceDuration - resume)}`} /></div> : <span className="insert-video-track-empty">Set the two cut points</span>}
              </div>
              <CutHandles busy={busy} resume={resume} sourceDuration={sourceDuration} start={start} width={originalWidth} onChange={changeTime} />
            </div>
            <span>0s → {sourceDuration > 0 ? seconds(sourceDuration) : '—'}</span>
          </div>
          <div className="insert-video-track-row">
            <strong>Result</strong>
            <div className="insert-video-track-frame">
              <div className="insert-video-track" role="img" aria-label={total === null ? 'Result preview unavailable until timing is valid' : `Result: ${start}s original opening, ${duration}s new scene, ${seconds(sourceDuration - resume!)} original ending, ${seconds(total)} total`}>
                {valid ? <div className="insert-video-track-content" style={{ width: `${total! / scale * 100}%` }}><Segment kind="kept" length={start} title={`Opening · ${seconds(start)}`} /><Segment kind="new" length={duration} title={`New scene · ${seconds(duration)}`} /><Segment kind="kept" length={sourceDuration - resume} title={`Ending · ${seconds(sourceDuration - resume)}`} /></div> : <span className="insert-video-track-empty">Original opening → new scene → original ending</span>}
              </div>
            </div>
            <span>{total === null ? 'Choose a valid range' : `${seconds(total)} total`}</span>
          </div>
          <div className="insert-video-legend"><span className="kept">Original footage</span><span className="removed">Replaced section</span><span className="new">Generated scene</span></div>
        </div>
      </div>
      {mediaError && <p role="status">Source playback is unavailable. You can still set the cut points below.</p>}
      {error ? <p className="insert-video-error" id={errorId} role="alert">{error}</p> : valid && <p className="insert-video-summary" role="status">Replace {seconds(start)}–{seconds(resume)} of @{source?.address} with {seconds(duration)} of new footage. Result: {seconds(total!)}.</p>}
    </section>
  )
}
