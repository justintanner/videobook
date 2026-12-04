import { frameCaptureKey, useFrameCaptures } from '@/videobook/use-frame-captures'
import './SourceFilmstrip.css'

const SAMPLE_STEP_SECONDS = 1 / 30

function tileTimes(durationSeconds: number, count: number): number[] {
  if (!(durationSeconds > 0) || count <= 0) return []
  return Array.from({ length: count }, (_, index) => ((index + 0.5) / count) * durationSeconds)
}

export function SourceFilmstrip({
  count,
  durationSeconds,
  mediaUrl,
}: {
  count: number
  durationSeconds: number
  mediaUrl: string
}) {
  const times = tileTimes(durationSeconds, count)
  const { frames } = useFrameCaptures({ mediaUrl, times, frameStep: SAMPLE_STEP_SECONDS })
  return (
    <div className="source-filmstrip" aria-hidden="true">
      {times.map((seconds) => {
        const key = frameCaptureKey(seconds)
        const src = frames.get(key)
        return src
          ? <img key={key} src={src} alt="" draggable={false} />
          : <span key={key} />
      })}
    </div>
  )
}
