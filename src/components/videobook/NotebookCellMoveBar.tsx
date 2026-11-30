import { Move } from 'lucide-react'
import { useEffect } from 'react'
import { cancelsNotebookCellMove } from '@/videobook/notebook-cell-move'

type NotebookCellMoveBarProps = {
  address: string
  onCancel: () => void
}

export function NotebookCellMoveBar({ address, onCancel }: NotebookCellMoveBarProps) {
  useEffect(() => {
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (cancelsNotebookCellMove(event)) onCancel()
    }
    window.addEventListener('keydown', cancelOnEscape)
    return () => window.removeEventListener('keydown', cancelOnEscape)
  }, [onCancel])

  return (
    <div className="notebook-move-bar" role="group" aria-label={`Moving ${address}`}>
      <Move size={15} aria-hidden="true" />
      <p role="status">
        <strong>Moving {address}</strong>
        <span aria-hidden="true"> · </span>
        <span>Tap a destination slot</span>
      </p>
      <button type="button" aria-label={`Cancel moving ${address}`} onClick={onCancel}>
        Cancel
      </button>
    </div>
  )
}
