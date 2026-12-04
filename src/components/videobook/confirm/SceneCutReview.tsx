import { useEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Undo2, Volume2, VolumeX, X } from 'lucide-react'
import type { SceneData } from '../../../../server/src/scene-cuts'
import { cutKey, type CutReviewRow } from '@/videobook/cut-review'
import { formatSplitTimestamp } from '@/videobook/notebook-split-command'
import type { SceneCutEdit } from '@/videobook/scene-timeline-edits'
import { CutFrames } from './CutFrames'
import { CutReviewTimeline } from './CutReviewTimeline'
import { SegmentLoopTile } from './SegmentLoopTile'
import { useSceneCutReview, type SceneCutReviewModel } from './useSceneCutReview'
import './SceneCutReview.css'

type SceneCutReviewProps = {
  cutPointsSeconds: number[]
  frameStep: number | null
  mediaUrl: string
  onChange: (edit: SceneCutEdit) => void
  scenes: SceneData
  sourceDurationSeconds: number
}

function StatusMark({ row, current }: { row: CutReviewRow; current: boolean }) {
  if (row.status === 'kept') return <Check size={16} aria-label="Kept" />
  if (row.status === 'removed') return <X size={16} aria-label="Removed" />
  return current ? <ChevronRight size={16} aria-label="Reviewing" /> : <span aria-label="Not reviewed">·</span>
}

function cutChip(row: CutReviewRow | null, short: boolean): string {
  if (row === null || row.score === null) return 'added by hand'
  return short ? `camera cut · ${row.score.toFixed(1)}` : `camera cut · score ${row.score.toFixed(1)}`
}

function weakerLabel(count: number): string {
  return `${count} weaker candidate${count === 1 ? '' : 's'} hidden`
}

function ReviewProgress({ done, total }: { done: number; total: number }) {
  return (
    <div className="cut-review-progress">
      <span>{done} of {total} reviewed</span>
      <span className="cut-review-meter" aria-hidden="true">
        <span style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </span>
    </div>
  )
}

function CutList({ review }: { review: SceneCutReviewModel }) {
  return (
    <nav className="cut-review-list" aria-label="Detected cuts">
      <span className="confirm-section-label">Detected cuts</span>
      <ReviewProgress {...review.progress} />
      <ol>
        {review.rows.map((row) => {
          const isCurrent = row.t === review.currentSeconds
          return (
            <li key={cutKey(row.t)}>
              <button
                type="button"
                className={`cut-review-row cut-review-row-${row.status}${isCurrent ? ' current' : ''}`}
                aria-current={isCurrent ? 'true' : undefined}
                onClick={() => row.status === 'removed' ? review.restore(row.t) : review.select(row.t)}
                title={row.status === 'removed' ? 'Restore this cut' : undefined}
              >
                <span className="cut-review-mark"><StatusMark row={row} current={isCurrent} /></span>
                <span className="cut-review-time">{formatSplitTimestamp(row.t)}</span>
                <span className="cut-review-score">{row.score === null ? 'manual' : row.score.toFixed(1)}</span>
                {row.status === 'removed' && <Undo2 size={14} aria-hidden="true" />}
              </button>
            </li>
          )
        })}
      </ol>
      {review.weaker.length > 0 && (
        <div className="cut-review-weaker">
          <span>{weakerLabel(review.weaker.length)}</span>
          <button type="button" onClick={review.addWeaker}>Add them for review</button>
        </div>
      )}
    </nav>
  )
}

function CutNav({ review }: { review: SceneCutReviewModel }) {
  const position = review.currentIndex >= 0 ? `Cut ${review.currentIndex + 1} of ${review.rows.length}` : 'No cut'
  return (
    <div className="cut-review-nav" role="group" aria-label="Cut navigation">
      <button type="button" aria-label="Previous cut" disabled={review.previousSeconds === null} onClick={review.previous}>
        <ChevronLeft size={18} aria-hidden="true" />
      </button>
      <div className="cut-review-nav-title">
        <span className="cut-review-nav-position">{position}</span>
        {review.current !== null && <strong>{formatSplitTimestamp(review.current)}</strong>}
        {review.current !== null && <span className="cut-review-chip">{cutChip(review.currentRow, true)}</span>}
      </div>
      <button type="button" aria-label="Next cut" disabled={review.nextSeconds === null} onClick={review.next}>
        <ChevronRight size={18} aria-hidden="true" />
      </button>
      <ReviewProgress {...review.progress} />
      {review.weaker.length > 0 && (
        <button type="button" className="cut-review-nav-weaker" title={weakerLabel(review.weaker.length)} onClick={review.addWeaker}>
          +{review.weaker.length} weaker
        </button>
      )}
    </div>
  )
}

function CutStage({ mediaUrl, review, sourceDurationSeconds }: {
  mediaUrl: string
  review: SceneCutReviewModel
  sourceDurationSeconds: number
}) {
  const current = review.current
  if (current === null) {
    return (
      <section className="cut-review-stage" aria-label="Cut point">
        <p className="cut-review-empty">No cuts left. Add one from the strip below, or apply to keep the video whole.</p>
      </section>
    )
  }
  const time = formatSplitTimestamp(current)
  return (
    <section className="cut-review-stage" aria-label="Cut point">
      <div className="cut-review-title">
        <span className="confirm-section-label">Cut {review.currentIndex + 1}</span>
        <strong>{time}</strong>
        <span className="cut-review-chip">{cutChip(review.currentRow, false)}</span>
      </div>
      <CutFrames
        afterCaption={`starts ${time}`}
        beforeCaption={`ends ${time}`}
        cut={current}
        mediaUrl={mediaUrl}
        sourceDurationSeconds={sourceDurationSeconds}
        step={review.step}
        onMove={review.moveTo}
      />
    </section>
  )
}

function CutDecision({ mediaUrl, review, sourceDurationSeconds }: {
  mediaUrl: string
  review: SceneCutReviewModel
  sourceDurationSeconds: number
}) {
  const [soundOn, setSoundOn] = useState(false)
  const [slow, setSlow] = useState(false)
  const current = review.current
  return (
    <aside className="cut-review-decide" aria-label="Decision">
      <span className="confirm-section-label">Play across the cut</span>
      {current !== null && (
        <SegmentLoopTile
          label="±1s"
          mediaUrl={mediaUrl}
          muted={!soundOn}
          playbackRate={slow ? 0.25 : 1}
          windows={[{
            startSeconds: Math.max(0, current - 1),
            endSeconds: Math.min(sourceDurationSeconds, current + 1),
          }]}
        />
      )}
      <div className="cut-review-toggles">
        <button type="button" aria-pressed={soundOn} onClick={() => setSoundOn((on) => !on)}>
          {soundOn ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
          {soundOn ? 'Sound on' : 'Sound off'}
        </button>
        <button type="button" aria-pressed={slow} onClick={() => setSlow((on) => !on)}>Slow ×0.25</button>
      </div>
    </aside>
  )
}

function CutDecisionButtons({ review }: { review: SceneCutReviewModel }) {
  return (
    <div className="cut-review-decisions">
      <button type="button" className="cut-review-keep" disabled={review.current === null} onClick={review.keep}>
        Keep, next <kbd>K</kbd>
      </button>
      <button type="button" className="cut-review-remove" disabled={review.current === null} onClick={review.remove}>
        Remove <kbd>X</kbd>
      </button>
      <span className="cut-review-keys">← → one frame · ⇧ 0.1s · J previous</span>
    </div>
  )
}

export function SceneCutReview({
  cutPointsSeconds,
  frameStep,
  mediaUrl,
  onChange,
  scenes,
  sourceDurationSeconds,
}: SceneCutReviewProps) {
  const review = useSceneCutReview({ cutPointsSeconds, frameStep, onChange, scenes, sourceDurationSeconds })
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const frame = requestAnimationFrame(() => rootRef.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [])

  return (
    <div ref={rootRef} className="cut-review" tabIndex={-1} aria-label="Review scene cuts" onKeyDown={review.handleKeyDown}>
      <CutList review={review} />
      <CutNav review={review} />
      <CutStage mediaUrl={mediaUrl} review={review} sourceDurationSeconds={sourceDurationSeconds} />
      <CutDecision mediaUrl={mediaUrl} review={review} sourceDurationSeconds={sourceDurationSeconds} />
      <CutDecisionButtons review={review} />
      <CutReviewTimeline
        candidates={review.weaker}
        currentSeconds={review.currentSeconds}
        frameStep={frameStep}
        rows={review.rows}
        scenes={scenes}
        onAdd={review.addCut}
        onSelect={review.pick}
      />
    </div>
  )
}
