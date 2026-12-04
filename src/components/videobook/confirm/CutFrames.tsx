import { formatSplitTimestamp } from '@/videobook/notebook-split-command'
import { snapToFrame } from '@/videobook/scene-timeline-edits'
import { frameCaptureKey, useFrameCaptures } from '@/videobook/use-frame-captures'
import './CutFrames.css'

const STRIP_OFFSETS = [-4, -3, -2, -1, 0, 1, 2, 3] as const

type CutNudge = { label: string; seconds: number } | { label: string; frames: number }

const NUDGES: readonly CutNudge[] = [
  { label: '−1s', seconds: -1 },
  { label: '−0.1s', seconds: -0.1 },
  { label: '−1 frame', frames: -1 },
  { label: '+1 frame', frames: 1 },
  { label: '+0.1s', seconds: 0.1 },
  { label: '+1s', seconds: 1 },
]

type CutFramesProps = {
  afterCaption: string
  beforeCaption: string
  cut: number
  mediaUrl: string
  onMove: (seconds: number) => void
  sourceDurationSeconds: number
  step: number
}

function stripTimes(cut: number, step: number, durationSeconds: number): number[] {
  return STRIP_OFFSETS
    .map((offset) => snapToFrame(cut + offset * step, step))
    .filter((seconds) => seconds >= 0 && seconds < durationSeconds)
}

function nudgeTarget(cut: number, step: number, nudge: CutNudge): number {
  return cut + ('frames' in nudge ? nudge.frames * step : nudge.seconds)
}

function FrameImage({ src, label }: { src: string | undefined; label: string }) {
  return src
    ? <img src={src} alt={label} draggable={false} />
    : <span className="cut-frames-pending" role="img" aria-label={`${label} loading`} />
}

function StripFrame({
  cut,
  onMove,
  seconds,
  src,
  step,
}: {
  cut: number
  onMove: (seconds: number) => void
  seconds: number
  src: string | undefined
  step: number
}) {
  const time = formatSplitTimestamp(seconds)
  const first = Math.abs(seconds - cut) < step / 2
  const after = seconds >= cut - step / 2
  return (
    <button
      type="button"
      className={after ? 'after' : 'before'}
      title={`Start the next clip at ${time}`}
      aria-label={`Cut at ${time}`}
      aria-pressed={first}
      onClick={() => onMove(seconds)}
    >
      <FrameImage src={src} label={time} />
      <span className="cut-frames-time" aria-hidden="true">{time}</span>
    </button>
  )
}

export function CutFrames({
  afterCaption,
  beforeCaption,
  cut,
  mediaUrl,
  onMove,
  sourceDurationSeconds,
  step,
}: CutFramesProps) {
  const times = stripTimes(cut, step, sourceDurationSeconds)
  const { frames, error } = useFrameCaptures({ mediaUrl, times, frameStep: step })
  const frameAt = (seconds: number) => frames.get(frameCaptureKey(snapToFrame(seconds, step)))
  return (
    <div className="cut-frames">
      <div className="cut-frames-pair">
        <figure>
          <FrameImage src={frameAt(cut - step)} label="Last frame before the cut" />
          <figcaption><b>BEFORE</b> · {beforeCaption}</figcaption>
        </figure>
        <span className="cut-frames-divider" aria-hidden="true" />
        <figure className="cut-frames-after">
          <FrameImage src={frameAt(cut)} label="First frame after the cut" />
          <figcaption><b>AFTER</b> · {afterCaption}</figcaption>
        </figure>
      </div>
      <div className="cut-frames-strip" role="group" aria-label="Frames around the cut">
        {times.map((seconds) => (
          <StripFrame
            key={frameCaptureKey(seconds)}
            cut={cut}
            seconds={seconds}
            src={frames.get(frameCaptureKey(seconds))}
            step={step}
            onMove={onMove}
          />
        ))}
      </div>
      <div className="cut-frames-nudges" role="group" aria-label="Move the cut">
        {NUDGES.map((nudge) => (
          <button key={nudge.label} type="button" onClick={() => onMove(nudgeTarget(cut, step, nudge))}>
            {nudge.label}
          </button>
        ))}
      </div>
      {error && <p className="confirm-field-error" role="alert">{error}</p>}
    </div>
  )
}
