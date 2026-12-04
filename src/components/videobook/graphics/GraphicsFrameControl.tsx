import { useRef, type CSSProperties, type PointerEvent } from 'react'
import type { GraphicsFraming } from '../../../../server/src/graphics/frame'
import { graphicsFocusPoint } from '@/videobook/graphics-pointer'

const ASPECTS: readonly GraphicsFraming['aspect'][] = ['original', '9:16', '1:1', '4:5', '16:9']
const FITS: readonly GraphicsFraming['fit'][] = ['crop', 'blur']
const FIT_LABELS: Record<GraphicsFraming['fit'], string> = { crop: 'Crop', blur: 'Blur' }

function focusMark(focus: GraphicsFraming['focus']): CSSProperties {
  return { left: `${focus.x * 100}%`, top: `${focus.y * 100}%` }
}

function Segments<T extends string>({ label, value, options, labels, onChange }: {
  label: string
  value: T
  options: readonly T[]
  labels: (option: T) => string
  onChange: (value: T) => void
}) {
  return (
    <div className="confirm-segmented graphics-frame-segments" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option} type="button" aria-pressed={option === value} onClick={() => onChange(option)}>{labels(option)}</button>
      ))}
    </div>
  )
}

export function GraphicsFrameControl({ frame, source, mediaUrl, disabled, subtitleAspect, onChange }: {
  frame: GraphicsFraming
  source: { width: number; height: number }
  mediaUrl: string
  disabled: boolean
  subtitleAspect?: string
  onChange: (frame: GraphicsFraming, coalesce?: string | null) => void
}) {
  const drag = useRef(0)
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    const focus = graphicsFocusPoint({ x: event.clientX, y: event.clientY }, event.currentTarget.getBoundingClientRect())
    onChange({ ...frame, focus }, `frame-focus:${drag.current}`)
  }
  return (
    <fieldset className="graphics-frame-control" disabled={disabled}>
      <legend className="confirm-section-label">Frame</legend>
      {subtitleAspect && <p className="confirm-help">Using the subtitle draft’s {subtitleAspect} frame and background. Turn off “With subtitles” to choose another frame.</p>}
      <Segments label="Frame aspect" value={frame.aspect} options={ASPECTS} labels={(aspect) => (aspect === 'original' ? 'Original' : aspect)} onChange={(aspect) => onChange({ ...frame, aspect })} />
      {frame.aspect !== 'original' && <Segments label="Frame fit" value={frame.fit} options={FITS} labels={(fit) => FIT_LABELS[fit]} onChange={(fit) => onChange({ ...frame, fit })} />}
      {frame.aspect !== 'original' && frame.fit === 'crop' && <>
        <p className="confirm-help">Drag the focus point to choose what stays in the frame.</p>
        <div className="graphics-focus-map" role="group" aria-label="Crop focus point" style={{ aspectRatio: `${source.width}/${source.height}` }}
          onPointerDown={(event) => { if (disabled) return; drag.current += 1; event.currentTarget.setPointerCapture(event.pointerId); move(event) }}
          onPointerMove={move}
          onPointerUp={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }}>
          <video src={mediaUrl} muted preload="metadata" />
          <span className="graphics-focus-mark" aria-hidden="true" style={focusMark(frame.focus)}>⊕</span>
        </div>
        <div className="graphics-focus-ranges">
          <label className="confirm-field">Horizontal focus <input aria-label="Horizontal crop focus" type="range" min={0} max={1} step={0.01} value={frame.focus.x} onChange={(event) => onChange({ ...frame, focus: { ...frame.focus, x: Number(event.target.value) } })} /></label>
          <label className="confirm-field">Vertical focus <input aria-label="Vertical crop focus" type="range" min={0} max={1} step={0.01} value={frame.focus.y} onChange={(event) => onChange({ ...frame, focus: { ...frame.focus, y: Number(event.target.value) } })} /></label>
        </div>
      </>}
    </fieldset>
  )
}
