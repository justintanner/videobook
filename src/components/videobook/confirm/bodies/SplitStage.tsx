import type { RefObject } from 'react'
import { Volume2, VolumeX } from 'lucide-react'
import { formatSplitTimestamp } from '@/videobook/notebook-split-command'
import { useSegmentLoop, type LoopWindow } from '../useSegmentLoop'
import type { SplitLoopMode } from './useSplitEditor'

type SplitStageProps = {
  cutLoopLabel: string
  durationSeconds: number
  loopMode: SplitLoopMode
  loopWindows: readonly LoopWindow[]
  mediaUrl: string
  onLoopMode: (mode: SplitLoopMode) => void
  onSlow: () => void
  onSound: () => void
  pieceNumber: string
  playbackRate: number
  slow: boolean
  soundEnabled: boolean
  videoRef: RefObject<HTMLVideoElement | null>
}

function loopFlag(mode: SplitLoopMode, pieceNumber: string, cutLoopLabel: string): string | null {
  if (mode === 'piece') return `piece ${pieceNumber} · looping`
  if (mode === 'cut') return `${cutLoopLabel.toLowerCase()} · looping`
  return null
}

export function SplitStage({
  cutLoopLabel,
  durationSeconds,
  loopMode,
  loopWindows,
  mediaUrl,
  onLoopMode,
  onSlow,
  onSound,
  pieceNumber,
  playbackRate,
  slow,
  soundEnabled,
  videoRef,
}: SplitStageProps) {
  useSegmentLoop(videoRef, { enabled: loopMode !== null, mediaUrl, playbackRate, windows: loopWindows })
  const flag = loopFlag(loopMode, pieceNumber, cutLoopLabel)
  const toggleLoop = (mode: Exclude<SplitLoopMode, null>) => onLoopMode(loopMode === mode ? null : mode)
  return (
    <section className="confirm-split-source" aria-label="Source player">
      <div className="confirm-split-stage">
        <video
          ref={videoRef}
          aria-label="Source"
          src={mediaUrl}
          controls
          muted={!soundEnabled}
          playsInline
          preload="auto"
        />
        {flag && <span className="confirm-split-stage-flag">{flag}</span>}
      </div>
      <div className="confirm-split-transport">
        <span className="confirm-split-total">
          <strong>{formatSplitTimestamp(durationSeconds)}</strong> total
        </span>
        <div className="confirm-split-loop-modes" role="group" aria-label="Loop">
          <button type="button" aria-pressed={loopMode === 'piece'} onClick={() => toggleLoop('piece')}>
            Loop piece
          </button>
          <button type="button" aria-pressed={loopMode === 'cut'} onClick={() => toggleLoop('cut')}>
            {cutLoopLabel}
          </button>
          <button type="button" aria-pressed={slow} onClick={onSlow}>Slow ×0.25</button>
          <button type="button" aria-pressed={soundEnabled} onClick={onSound}>
            {soundEnabled ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
            {soundEnabled ? 'Sound on' : 'Sound off'}
          </button>
        </div>
      </div>
    </section>
  )
}
