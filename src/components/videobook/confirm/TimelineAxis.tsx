import { timelineTicks } from '@/videobook/timeline-ticks'
import './TimelineAxis.css'

function tickEdge(percent: number): 'start' | 'end' | undefined {
  if (percent <= 0) return 'start'
  if (percent >= 97) return 'end'
  return undefined
}

export function TimelineAxis({ durationSeconds }: { durationSeconds: number }) {
  return (
    <div className="timeline-axis" aria-hidden="true">
      {timelineTicks(durationSeconds).map((tick) => (
        <span key={tick.seconds} data-edge={tickEdge(tick.percent)} style={{ left: `${tick.percent}%` }}>
          {tick.label}
        </span>
      ))}
    </div>
  )
}
