import type { ReactNode } from 'react'
import {
  formatSplitTimestamp,
  type NotebookSplitDestination,
  type NotebookSplitOutputMode,
} from '@/videobook/notebook-split-command'
import type { SplitResultTimeline } from '@/videobook/split-result-timeline'

const OUTPUT_MODES = [
  ['keep', 'Keep piece'],
  ['remove', 'Remove piece'],
  ['all', 'All pieces'],
] as const

const DESTINATIONS = [
  ['new', 'New cell'],
  ['in_place', 'In place'],
] as const

type SplitOutputProps = {
  children?: ReactNode
  destination: NotebookSplitDestination
  onDestinationChange: (destination: NotebookSplitDestination) => void
  onOutputMode: (mode: NotebookSplitOutputMode) => void
  outputMode: NotebookSplitOutputMode
  pieceCount: number
  result: SplitResultTimeline | null
  summary: string
}

export function SplitResultStats({ result }: { result: SplitResultTimeline }) {
  return (
    <dl className="confirm-split-stats">
      <div>
        <dt>Before</dt>
        <dd>{formatSplitTimestamp(result.sourceSeconds)}</dd>
      </div>
      <div>
        <dt>Removed</dt>
        <dd data-tone="removed">{formatSplitTimestamp(result.removedSeconds)}</dd>
      </div>
      <div>
        <dt>After</dt>
        <dd data-tone="kept">{formatSplitTimestamp(result.keptSeconds)}</dd>
      </div>
    </dl>
  )
}

export function SplitOutput({
  children,
  destination,
  onDestinationChange,
  onOutputMode,
  outputMode,
  pieceCount,
  result,
  summary,
}: SplitOutputProps) {
  return (
    <section className="confirm-split-output" aria-label="Output">
      <span className="confirm-section-label">Output</span>
      <div className="confirm-segmented" role="group" aria-label="Output mode">
        {OUTPUT_MODES.map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            aria-pressed={outputMode === mode}
            disabled={mode === 'remove' && pieceCount < 2}
            onClick={() => onOutputMode(mode)}
          >
            {label}
          </button>
        ))}
      </div>
      {outputMode !== 'all' && (
        <div className="confirm-segmented" role="radiogroup" aria-label="Destination">
          {DESTINATIONS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={destination === value}
              onClick={() => onDestinationChange(value)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {result && <SplitResultStats result={result} />}
      {summary && <p className="confirm-help">{summary}</p>}
      {children}
    </section>
  )
}
