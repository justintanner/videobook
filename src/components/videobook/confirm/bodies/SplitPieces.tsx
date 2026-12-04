import { Scissors } from 'lucide-react'
import { formatSplitTimestamp, type NotebookSplitOutputMode } from '@/videobook/notebook-split-command'
import type { SplitSegment } from './useSplitEditor'

type SplitPiecesProps = {
  layout: 'labels' | 'list'
  onSelect: (index: number) => void
  outputMode: NotebookSplitOutputMode
  segments: readonly SplitSegment[]
  selectedIndex: number
}

function pieceNumber(index: number): string {
  return String(index + 1).padStart(2, '0')
}

function pieceRange(segment: SplitSegment): string {
  return `${formatSplitTimestamp(segment.startSeconds)}–${formatSplitTimestamp(segment.endSeconds)}`
}

function pieceLength(segment: SplitSegment): string {
  return `${Number(segment.durationSeconds.toFixed(3))} s`
}

function pieceState(outputMode: NotebookSplitOutputMode, selected: boolean): string | null {
  if (!selected || outputMode === 'all') return null
  return outputMode === 'keep' ? 'kept' : 'removed'
}

export function SplitPieces({
  layout,
  onSelect,
  outputMode,
  segments,
  selectedIndex,
}: SplitPiecesProps) {
  return (
    <ol className="confirm-split-pieces" data-layout={layout} aria-label="Pieces">
      {segments.map((segment) => {
        const selected = segment.index === selectedIndex
        const state = pieceState(outputMode, selected)
        return (
          <li
            key={`${segment.startSeconds}:${segment.endSeconds}`}
            style={layout === 'labels' ? { flexGrow: Math.max(segment.durationSeconds, 0.001) } : undefined}
          >
            <button
              type="button"
              aria-pressed={selected}
              data-state={state ?? undefined}
              title={`${pieceNumber(segment.index)} · ${pieceRange(segment)}`}
              onClick={() => onSelect(segment.index)}
            >
              <span className="confirm-split-piece-number">{pieceNumber(segment.index)}</span>
              <span className="confirm-split-piece-range">{pieceRange(segment)}</span>
              {state && <span className="confirm-split-piece-state">{state}</span>}
              <span className="confirm-split-piece-length">{pieceLength(segment)}</span>
            </button>
          </li>
        )
      })}
    </ol>
  )
}

export function SplitPieceActions({
  canDeleteCut = false,
  canMerge,
  canSplit,
  onDeleteCut,
  onMerge,
  onSplit,
}: {
  canDeleteCut?: boolean
  canMerge: boolean
  canSplit: boolean
  onDeleteCut?: () => void
  onMerge: () => void
  onSplit: () => void
}) {
  return (
    <div className="confirm-split-piece-actions">
      <button type="button" disabled={!canSplit} onClick={onSplit}>
        <Scissors size={14} aria-hidden="true" />Split piece in half
      </button>
      <button type="button" disabled={!canMerge} onClick={onMerge}>
        Merge with next
      </button>
      {onDeleteCut && (
        <button type="button" className="confirm-split-delete-cut" disabled={!canDeleteCut} onClick={onDeleteCut}>
          Delete this cut
        </button>
      )}
    </div>
  )
}
