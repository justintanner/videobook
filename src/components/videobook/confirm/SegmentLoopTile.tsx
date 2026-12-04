import { useRef } from 'react'
import { formatSplitTimestamp } from '@/videobook/notebook-split-command'
import { useSegmentLoop, type LoopWindow } from './useSegmentLoop'
import './SegmentLoopTile.css'

type LoopTileProps = {
  label: string
  mediaUrl: string
  muted: boolean
  playbackRate: number
  windows: readonly LoopWindow[]
}

function loopSpan(windows: readonly LoopWindow[]): string {
  const first = windows[0]
  const last = windows.at(-1)
  if (!first || !last) return ''
  return `${formatSplitTimestamp(first.startSeconds)}–${formatSplitTimestamp(last.endSeconds)}`
}

export function SegmentLoopTile({
  label,
  mediaUrl,
  muted,
  playbackRate,
  windows,
}: LoopTileProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  useSegmentLoop(videoRef, { enabled: true, mediaUrl, playbackRate, windows })
  const span = loopSpan(windows)

  return (
    <div className="segment-loop">
      <video
        ref={videoRef}
        aria-label={label}
        src={mediaUrl}
        muted={muted}
        playsInline
        preload="auto"
      />
      <span className="segment-loop-flag">{span ? `${label} · ${span}` : label}</span>
    </div>
  )
}
