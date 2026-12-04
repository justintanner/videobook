import { Fragment, type CSSProperties } from 'react'
import { ArrowRight } from 'lucide-react'
import { formatMediaTime } from '@/videobook/notebook-cell-presentation'
import type { RoutedSourceMedia } from '@/videobook/routed-review-layout'
import { SourceStage } from './SourceStage'
import './NotebookActionBody.css'

type PlanStageRole = 'source' | 'step' | 'result'

interface PlanStage {
  role: PlanStageRole
  kind: string
  title: string
  detail: string | null
}

interface NotebookActionBodyProps {
  frameSeconds?: number | null
  kindLabel: string
  local?: boolean
  reason: string
  result?: string | null
  source?: RoutedSourceMedia | null
  stageTitle: string
}

function sourceDetail(source: RoutedSourceMedia): string {
  if (source.duration === null || source.duration <= 0) return 'untouched'
  return `${formatMediaTime(source.duration)} · untouched`
}

function planStages({
  kindLabel,
  local = false,
  result = null,
  source = null,
  stageTitle,
}: NotebookActionBodyProps): PlanStage[] {
  return [
    ...(source ? [{ role: 'source' as const, kind: 'Source', title: `${source.address} · ${source.type}`, detail: sourceDetail(source) }] : []),
    { role: 'step', kind: kindLabel, title: stageTitle, detail: local ? 'Free · runs on this computer' : null },
    ...(result ? [{ role: 'result' as const, kind: 'Result', title: result, detail: null }] : []),
  ]
}

function FrameRuler({ duration, seconds }: { duration: number; seconds: number }) {
  const at = Math.min(100, Math.max(0, (seconds / duration) * 100))
  return (
    <div className="confirm-plan-ruler" style={{ '--confirm-plan-at': `${at}%` } as CSSProperties} aria-hidden="true">
      <span className="confirm-plan-ruler-track"><i /></span>
      <span className="confirm-plan-ruler-axis">
        <span>0:00</span>
        <span>{formatMediaTime(duration)}</span>
      </span>
    </div>
  )
}

function PlanPreview({
  frameSeconds,
  source,
}: {
  frameSeconds: number | null
  source: RoutedSourceMedia
}) {
  const frame = frameSeconds !== null
  return (
    <section className="confirm-plan-preview" aria-label={frame ? 'Frame preview' : 'Source preview'}>
      <div className="confirm-plan-heading">
        <span className="confirm-section-label">{frame ? 'The frame' : 'Source'}</span>
        {frame && <span>{`${source.address} at ${formatMediaTime(frameSeconds)}`}</span>}
      </div>
      <SourceStage className="confirm-plan-stage" frameSeconds={frameSeconds} source={source} />
      {frame && source.duration !== null && source.duration > 0 && (
        <FrameRuler duration={source.duration} seconds={frameSeconds} />
      )}
    </section>
  )
}

export function NotebookActionReadyHints() {
  return (
    <span>
      <kbd>↵</kbd> apply · <kbd>Esc</kbd> cancel
    </span>
  )
}

export function NotebookActionBody(props: NotebookActionBodyProps) {
  const { frameSeconds = null, reason, source = null } = props
  const stages = planStages(props)
  return (
    <div className="confirm-plan" data-preview={source ? true : undefined}>
      {source && <PlanPreview frameSeconds={frameSeconds} source={source} />}
      <section className="confirm-plan-context" aria-label="Plan">
        <div className="confirm-plan-heading">
          <span className="confirm-section-label">Plan</span>
          <span>1 step</span>
        </div>
        <ol className="confirm-stages" aria-label="Planned stages">
          {stages.map((stage, index) => (
            <Fragment key={stage.role}>
              {index > 0 && (
                <li className="confirm-stages-arrow" aria-hidden="true">
                  <ArrowRight size={20} />
                </li>
              )}
              <li data-role={stage.role}>
                <span>{stage.kind}</span>
                <strong>{stage.title}</strong>
                {stage.detail && <small>{stage.detail}</small>}
              </li>
            </Fragment>
          ))}
        </ol>
        <p className="confirm-plan-reason">{reason}</p>
      </section>
    </div>
  )
}
