import { ChevronLeft, ChevronRight } from 'lucide-react'
import { formatSplitTimestamp } from '@/videobook/notebook-split-command'
import { snapToFrame } from '@/videobook/scene-timeline-edits'
import { CutFrames } from './CutFrames'
import './CutInspector.css'

const FALLBACK_FRAME_STEP = 1 / 30

type CutInspectorProps = {
  activeCutIndex: number
  cutPointsSeconds: number[]
  frameStep: number | null
  mediaUrl: string
  onMoveCut: (index: number, seconds: number) => void
  onSelectCut: (index: number) => void
  sourceDurationSeconds: number
}

function pieceNumber(index: number): string {
  return String(index + 1).padStart(2, '0')
}

function frameMeta(cut: number, frameStep: number | null, durationSeconds: number): string | null {
  if (frameStep === null) return null
  const fps = Number((1 / frameStep).toFixed(2))
  const frame = Math.round(cut / frameStep)
  const total = Math.round(durationSeconds / frameStep)
  return `frame ${frame} of ${total} · ${fps} fps`
}

function EmptyInspector() {
  return (
    <section className="cut-inspector cut-inspector-empty" aria-label="Cut point">
      <span className="confirm-section-label">Cut point</span>
      <p className="confirm-help">Add a cut to compare the frames on either side.</p>
    </section>
  )
}

export function CutInspector({
  activeCutIndex,
  cutPointsSeconds,
  frameStep,
  mediaUrl,
  onMoveCut,
  onSelectCut,
  sourceDurationSeconds,
}: CutInspectorProps) {
  const step = frameStep ?? FALLBACK_FRAME_STEP
  const cut = cutPointsSeconds[activeCutIndex]
  if (cut === undefined) return <EmptyInspector />
  const time = formatSplitTimestamp(cut)
  const meta = frameMeta(cut, frameStep, sourceDurationSeconds)

  return (
    <section className="cut-inspector" aria-label="Cut point">
      <div className="cut-inspector-head">
        <span className="confirm-section-label">Cut {activeCutIndex + 1} of {cutPointsSeconds.length}</span>
        <div className="cut-inspector-switch">
          <button
            type="button"
            aria-label="Previous cut"
            disabled={activeCutIndex === 0}
            onClick={() => onSelectCut(activeCutIndex - 1)}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
          <strong>{time}</strong>
          <button
            type="button"
            aria-label="Next cut"
            disabled={activeCutIndex >= cutPointsSeconds.length - 1}
            onClick={() => onSelectCut(activeCutIndex + 1)}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
        {meta && <span className="cut-inspector-meta">{meta}</span>}
      </div>
      <CutFrames
        afterCaption={`piece ${pieceNumber(activeCutIndex + 1)} starts ${time}`}
        beforeCaption={`piece ${pieceNumber(activeCutIndex)} ends ${time}`}
        cut={cut}
        mediaUrl={mediaUrl}
        sourceDurationSeconds={sourceDurationSeconds}
        step={step}
        onMove={(seconds) => onMoveCut(activeCutIndex, snapToFrame(seconds, step))}
      />
    </section>
  )
}
