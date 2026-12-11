import { useId, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { Pause, Play, Plus, Trash2 } from 'lucide-react'
import { cleanupPixelBox, validateCleanupRegions, type CleanupMethod, type CleanupRegion } from '../../../server/src/video-cleanup/model'
import { CLEANUP_HANDLES, cleanupHandlePoint } from '@/videobook/cleanup-region-drag'
import { useCleanupRegionDrag, type CleanupRegionDragHandlers } from '@/videobook/useCleanupRegionDrag'
import type { VideoCleanupEditor } from '@/videobook/useVideoCleanup'
import { ConfirmSheet } from './confirm/ConfirmSheet'
import { EditorWorkspaceSkeleton } from './LoadingSkeleton'
import './VideoCleanupSheet.css'

type CleanupSource = { width: number; height: number; fps: number; duration_seconds: number }
type BoxField = 'x' | 'y' | 'width' | 'height'

const MAX_REGIONS = 80
const BOX_FIELDS: ReadonlyArray<{ name: BoxField; label: string }> = [
  { name: 'x', label: 'Left' },
  { name: 'y', label: 'Top' },
  { name: 'width', label: 'Width' },
  { name: 'height', label: 'Height' },
]
const METHOD_HELP: Readonly<Record<CleanupMethod, string>> = {
  lama: 'AI fills each frame. Moving or detailed backgrounds can flicker; large covered objects cannot be recovered exactly.',
  fill: 'Fills from surrounding pixels. Best for small overlays on plain backgrounds.',
}

function blocker(editor: VideoCleanupEditor): string | null {
  const { read, regions, method, busy } = editor.state
  if (busy) return busy
  if (!read) return 'Load a video first.'
  if (method === 'lama' && !read.models.lama) return 'Download the local models or choose Fast fill.'
  try { validateCleanupRegions(regions, read.source.duration_seconds); return null } catch (error) {
    return error instanceof Error && error.name !== 'ZodError' ? error.message : 'Keep regions inside the picture, with an end time after the start.'
  }
}

function percent(value: number): string {
  return `${(value * 100).toFixed(3)}%`
}

function activeAt(region: CleanupRegion, time: number): boolean {
  return time >= region.start && time < region.end
}

function regionTimes(region: CleanupRegion, duration: number): string {
  if (duration > 0 && region.start <= 0.001 && region.end >= duration - 0.001) return 'whole clip'
  return `${region.start.toFixed(2)}–${region.end.toFixed(2)}s`
}

function windowStyle(region: CleanupRegion, duration: number): CSSProperties {
  const span = duration > 0 ? duration : 1
  return { '--from': Math.min(1, region.start / span), '--to': Math.min(1, region.end / span) } as CSSProperties
}

function tagStyle(region: CleanupRegion): CSSProperties {
  return { left: percent(region.x), '--cleanup-tag-y': percent(region.y) } as CSSProperties
}

function RegionFields({ region, disabled, duration, onChange }: { region: CleanupRegion; disabled: boolean; duration: number; onChange: (patch: Partial<CleanupRegion>) => void }) {
  return (
    <div className="cleanup-fields">
      <div className="cleanup-fields-box">
        {BOX_FIELDS.map(({ name, label }) => (
          <label key={name} className="dock-field">
            {label} (%)
            <input type="number" min={0} max={100} step={0.1} value={Number((region[name] * 100).toFixed(2))} disabled={disabled}
              onChange={(event) => onChange({ [name]: Number(event.target.value) / 100 })} />
          </label>
        ))}
      </div>
      <div className="cleanup-fields-time">
        <label className="dock-field">From (s)<input type="number" min={0} max={duration} step={0.05} value={Number(region.start.toFixed(3))} disabled={disabled} onChange={(event) => onChange({ start: Number(event.target.value) })} /></label>
        <label className="dock-field">Until (s)<input type="number" min={0} max={duration} step={0.05} value={Number(region.end.toFixed(3))} disabled={disabled} onChange={(event) => onChange({ end: Number(event.target.value) })} /></label>
      </div>
    </div>
  )
}

function RegionHandles({ region }: { region: CleanupRegion }) {
  return <>
    {CLEANUP_HANDLES.map((handle) => {
      const point = cleanupHandlePoint(region, handle)
      return <span key={handle} className="cleanup-handle" data-region={region.id} data-handle={handle} style={{ left: percent(point.x), top: percent(point.y) }} />
    })}
  </>
}

function CleanupStage({ source, mediaUrl, regions, selected, time, videoRef, drag, onTime, onPlaying }: {
  source: CleanupSource | null
  mediaUrl: string | null
  regions: readonly CleanupRegion[]
  selected: CleanupRegion | undefined
  time: number
  videoRef: RefObject<HTMLVideoElement | null>
  drag: CleanupRegionDragHandlers
  onTime: (seconds: number) => void
  onPlaying: (playing: boolean) => void
}) {
  const shown = regions.map((region, index) => ({ region, index })).filter(({ region }) => activeAt(region, time))
  const ratio = source ? source.width / source.height : 16 / 9
  const style = { aspectRatio: source ? `${source.width}/${source.height}` : '16/9', '--cleanup-ratio': ratio } as CSSProperties
  return (
    <div className="cleanup-stage-frame">
      <div className="cleanup-stage dock-stage" style={style} {...drag}>
        <video ref={videoRef} src={mediaUrl ?? undefined} playsInline preload="metadata"
          onTimeUpdate={(event) => onTime(event.currentTarget.currentTime)} onPlay={() => onPlaying(true)} onPause={() => onPlaying(false)} />
        <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-label="Draw removal regions">
          {shown.map(({ region }) => <g key={region.id} data-region={region.id} data-selected={region.id === selected?.id}>
            <rect x={region.x * 1000} y={region.y * 1000} width={region.width * 1000} height={region.height * 1000} />
          </g>)}
        </svg>
        <div className="cleanup-overlay" aria-hidden="true">
          {shown.map(({ region, index }) => (
            <span key={region.id} className="cleanup-region-tag" data-selected={region.id === selected?.id} style={tagStyle(region)}>{index + 1}</span>
          ))}
          {selected && activeAt(selected, time) && <RegionHandles region={selected} />}
        </div>
      </div>
    </div>
  )
}

function CleanupTransport({ source, playing, time, duration, onToggle }: { source: CleanupSource | null; playing: boolean; time: number; duration: number; onToggle: () => void }) {
  return (
    <div className="cleanup-transport">
      <button type="button" className="cleanup-play" aria-label={playing ? 'Pause' : 'Play'} disabled={!source} onClick={onToggle}>
        {playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
      </button>
      <output className="cleanup-clock"><strong>{time.toFixed(2)}</strong> / {duration.toFixed(2)}s</output>
      <p className="cleanup-hint">Drag to draw a region. Drag a box to move it or a handle to resize it. Review the whole clip before removing.</p>
    </div>
  )
}

function CleanupTimeline({ source, regions, selected, time, duration, onSeek }: { source: CleanupSource | null; regions: readonly CleanupRegion[]; selected: CleanupRegion | undefined; time: number; duration: number; onSeek: (seconds: number) => void }) {
  const at = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0
  return (
    <div className="cleanup-timeline" role="group" aria-label="Region time windows" style={{ '--cleanup-at': at } as CSSProperties}>
      <div className="cleanup-timeline-row">
        <span className="cleanup-timeline-label">Playhead</span>
        <span className="cleanup-timeline-track cleanup-timeline-scrub">
          <input aria-label="Playback position" type="range" min={0} max={duration || 1} step={source ? 1 / source.fps : 0.01} value={Math.min(time, duration)} onChange={(event) => onSeek(Number(event.target.value))} />
        </span>
      </div>
      {regions.length > 0 && <div className="cleanup-windows">
        {regions.map((region, index) => (
          <div key={region.id} className="cleanup-timeline-row" data-selected={region.id === selected?.id}>
            <span className="cleanup-timeline-label">Region {index + 1}</span>
            <span className="cleanup-timeline-track" aria-hidden="true">
              <span className="cleanup-window" style={windowStyle(region, duration)} />
              <span className="cleanup-timeline-playhead" />
            </span>
          </div>
        ))}
      </div>}
    </div>
  )
}

function CleanupRegionList({ regions, selected, duration, disabled, canAdd, onChoose, onAdd }: { regions: readonly CleanupRegion[]; selected: CleanupRegion | undefined; duration: number; disabled: boolean; canAdd: boolean; onChoose: (region: CleanupRegion) => void; onAdd: () => void }) {
  return (
    <div className="cleanup-region-list">
      <div className="dock-section-heading">
        <span>{regions.length ? `Regions · ${regions.length}` : 'Regions'}</span>
        <button type="button" disabled={!canAdd} onClick={onAdd}><Plus size={14} aria-hidden="true" />Add region</button>
      </div>
      {regions.length > 0 && <div className="cleanup-regions" role="group" aria-label="Removal regions">
        {regions.map((region, index) => (
          <button key={region.id} type="button" aria-pressed={region.id === selected?.id} disabled={disabled} onClick={() => onChoose(region)}>
            <b aria-hidden="true">{index + 1}</b>Region {index + 1} <span>{regionTimes(region, duration)}</span>
          </button>
        ))}
      </div>}
    </div>
  )
}

function SelectedRegion({ region, index, source, duration, disabled, onChange, onStartAtPlayhead, onEndAtPlayhead, onDelete }: {
  region: CleanupRegion
  index: number
  source: CleanupSource | null
  duration: number
  disabled: boolean
  onChange: (patch: Partial<CleanupRegion>) => void
  onStartAtPlayhead: () => void
  onEndAtPlayhead: () => void
  onDelete: () => void
}) {
  const box = source ? cleanupPixelBox(region, source.width, source.height) : null
  return (
    <section className="cleanup-selected dock-section" aria-label="Selected removal region">
      <div className="dock-section-heading">
        <span>{`Region ${index + 1}`}</span>
        {box && <strong>{box.width} × {box.height} pixels</strong>}
      </div>
      <RegionFields region={region} disabled={disabled} duration={duration} onChange={onChange} />
      <div className="dock-actions-row cleanup-selected-actions">
        <button type="button" disabled={disabled} onClick={onStartAtPlayhead}>Start at playhead</button>
        <button type="button" disabled={disabled} onClick={onEndAtPlayhead}>End at playhead</button>
        <button type="button" className="cleanup-delete" aria-label="Delete region" title="Delete region" disabled={disabled} onClick={onDelete}>
          <Trash2 size={15} aria-hidden="true" />
        </button>
      </div>
    </section>
  )
}

export function CleanupRegionEditor({ source, mediaUrl, regions, disabled, onChange, controls }: {
  source: CleanupSource | null
  mediaUrl: string | null
  regions: CleanupRegion[]
  disabled: boolean
  onChange: (regions: CleanupRegion[]) => void
  controls?: ReactNode
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  const selected = regions.find((r) => r.id === selectedId) ?? regions[0]
  const selectedIndex = selected ? regions.indexOf(selected) : -1
  const duration = source?.duration_seconds ?? 0
  const seek = (at: number) => { if (video.current) video.current.currentTime = at; setTime(at) }
  const choose = (r: CleanupRegion) => { setSelectedId(r.id); video.current?.pause(); seek(r.start) }
  const replace = (next: CleanupRegion) => onChange(regions.some((r) => r.id === next.id) ? regions.map((r) => r.id === next.id ? next : r) : [...regions, next])
  const drag = useCleanupRegionDrag({
    regions,
    duration,
    disabled,
    maxRegions: MAX_REGIONS,
    onStart: (r) => { video.current?.pause(); setSelectedId(r.id) },
    onChange: replace,
  })
  const togglePlay = () => { if (video.current?.paused) void video.current.play().catch(() => {}); else video.current?.pause() }
  const addRegion = () => {
    const next = { id: crypto.randomUUID(), x: 0.25, y: 0.4, width: 0.5, height: 0.15, start: 0, end: duration }
    replace(next)
    choose(next)
  }

  return <div className="video-cleanup-body">
    <div className="cleanup-preview">
      <CleanupStage source={source} mediaUrl={mediaUrl} regions={regions} selected={selected} time={time} videoRef={video} drag={drag} onTime={setTime} onPlaying={setPlaying} />
      <CleanupTransport source={source} playing={playing} time={time} duration={duration} onToggle={togglePlay} />
      <CleanupTimeline source={source} regions={regions} selected={selected} time={time} duration={duration} onSeek={seek} />
    </div>
    <div className="cleanup-controls">
      {controls}
      <CleanupRegionList regions={regions} selected={selected} duration={duration} disabled={disabled} canAdd={!disabled && Boolean(source) && regions.length < MAX_REGIONS} onChoose={choose} onAdd={addRegion} />
      {selected && <SelectedRegion region={selected} index={selectedIndex} source={source} duration={duration} disabled={disabled}
        onChange={(patch) => replace({ ...selected, ...patch })}
        onStartAtPlayhead={() => replace({ ...selected, start: time })}
        onEndAtPlayhead={() => replace({ ...selected, end: time })}
        onDelete={() => onChange(regions.filter((r) => r.id !== selected.id))} />}
    </div>
  </div>
}

function CleanupMethodPicker({ method, disabled, onChange }: { method: CleanupMethod; disabled: boolean; onChange: (method: CleanupMethod) => void }) {
  const labelId = useId()
  return (
    <div className="cleanup-method">
      <span id={labelId} className="dock-section-label">Removal method</span>
      <div className="dock-segmented" role="group" aria-labelledby={labelId}>
        <button type="button" aria-pressed={method === 'lama'} disabled={disabled} onClick={() => onChange('lama')}>Local AI · LaMa</button>
        <button type="button" aria-pressed={method === 'fill'} disabled={disabled} onClick={() => onChange('fill')}>Fast fill</button>
      </div>
      <p className="dock-help">{METHOD_HELP[method]}</p>
    </div>
  )
}

function CleanupControls({ editor }: { editor: VideoCleanupEditor }) {
  const { read, regions, busy, error, method } = editor.state
  const disabled = Boolean(busy)
  const modelsMissing = Boolean(read && (!read.models.detector || !read.models.lama))
  const canRepair = Boolean(error && read?.models.detector && read.models.lama)
  return <>
    <div className="cleanup-detect">
      <button type="button" className="cleanup-primary" disabled={disabled || !read?.models.detector} onClick={editor.detect}>{regions.length ? 'Replace regions with detection' : 'Detect text'}</button>
      {read && <p className="dock-help">Text sampled every {read.interval.toFixed(2)}s. Short titles may be missed. Keep scene text you want; add non-text graphics manually.</p>}
    </div>
    {read && modelsMissing && <div className="cleanup-models dock-section">
      <p className="dock-help">Download local models once ({Math.ceil(read.models.download_bytes / 1_000_000)} MB). Your video stays on this computer.</p>
      <div className="dock-actions-row"><button type="button" disabled={disabled} onClick={() => void editor.install()}>Download models</button></div>
    </div>}
    <CleanupMethodPicker method={method} disabled={disabled} onChange={editor.setMethod} />
    {error && <p className="dock-field-error" role="alert">{error}</p>}
    {canRepair && <div className="dock-actions-row"><button type="button" disabled={disabled} onClick={() => void editor.install()}>Repair local models</button></div>}
  </>
}

function CleanupBody({ editor }: { editor: VideoCleanupEditor }) {
  const { read, target, regions, busy } = editor.state
  if (!read && busy) return <EditorWorkspaceSkeleton label={busy} timeline />
  return <CleanupRegionEditor source={read?.source ?? null} mediaUrl={target?.mediaUrl ?? null} regions={regions} disabled={Boolean(busy)} onChange={editor.setRegions} controls={<CleanupControls editor={editor} />} />
}

export function VideoCleanupSheet({ editor, applyFormId, onClose }: { editor: VideoCleanupEditor; applyFormId: string; onClose: () => void }) {
  const { target, busy, jobId } = editor.state
  return <ConfirmSheet kind="video-cleanup" ariaLabel="Video graphics remover" tag="REMOVE GRAPHICS"
    title={`Remove graphics · ${target?.label ?? 'video'}`} address={target?.address ? `@${target.address}` : null}
    applyLabel="Remove into copy" cancelLabel="Close" busy={Boolean(busy)} busyLabel={busy ?? undefined}
    cost={<><strong>Free</strong><span>· local</span></>}
    effect={{ label: 'Cleaned copy · original kept', tone: 'default' }}
    secondaryActions={jobId ? <button type="button" onClick={() => void editor.cancel()}>Stop</button> : null}
    validation={{ blocking: blocker(editor), notice: null }} applyFormId={applyFormId} onCancel={onClose}>
    <CleanupBody key={target?.artifactId} editor={editor} />
  </ConfirmSheet>
}
