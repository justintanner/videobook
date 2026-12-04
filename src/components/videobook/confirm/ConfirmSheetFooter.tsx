import type { ReactNode } from 'react'
import { Ban, Check, CircleAlert, Info, TriangleAlert, X } from 'lucide-react'
import type { ConfirmSheetStatus } from '@/videobook/confirm-validation'
import { confirmSheetReadyParts, type ConfirmSheetChrome } from '@/videobook/confirm-sheet-chrome'
import { ConfirmSheetReadyHints, type ConfirmSheetEffect } from './ConfirmSheetHints'

function StatusIcon({ state }: { state: ConfirmSheetStatus['state'] }) {
  if (state === 'ready') return <Check size={16} aria-hidden="true" />
  if (state === 'blocking') return <Ban size={16} aria-hidden="true" />
  if (state === 'failed') return <CircleAlert size={16} aria-hidden="true" />
  if (state === 'notice') return <TriangleAlert size={16} aria-hidden="true" />
  if (state === 'info') return <Info size={16} aria-hidden="true" />
  return (
    <span className="confirm-sheet-signal" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  )
}

function ReadyStatus({
  chrome,
  effect,
  hints,
}: {
  chrome: ConfirmSheetChrome
  effect: ConfirmSheetEffect | null
  hints: ReactNode
}) {
  const parts = confirmSheetReadyParts(chrome)
  return (
    <span className="confirm-sheet-ready">
      <strong>Ready</strong>
      {parts.keys && <span className="confirm-sheet-keys">{hints ?? <ConfirmSheetReadyHints />}</span>}
      {parts.effect && effect && (
        <span className={`confirm-sheet-ready-effect confirm-sheet-ready-effect-${effect.tone}`}>{effect.label}</span>
      )}
    </span>
  )
}

export function ConfirmSheetFooter({
  apply,
  chrome,
  cost,
  effect,
  hints,
  onDismissStatus,
  secondaryActions,
  status,
  statusId,
}: {
  apply: ReactNode
  chrome: ConfirmSheetChrome
  cost: ReactNode
  effect: ConfirmSheetEffect | null
  hints: ReactNode
  onDismissStatus: () => void
  secondaryActions: ReactNode
  status: ConfirmSheetStatus
  statusId: string
}) {
  const alert = status.state === 'blocking' || status.state === 'failed'
  return (
    <footer className={`confirm-sheet-foot confirm-sheet-foot-${status.state}`}>
      <div
        id={statusId}
        className={`confirm-sheet-status confirm-sheet-status-${status.state}`}
        role={alert ? 'alert' : 'status'}
        aria-live={alert ? 'assertive' : 'polite'}
      >
        <StatusIcon state={status.state} />
        {status.state === 'ready'
          ? <ReadyStatus chrome={chrome} effect={effect} hints={hints} />
          : (
              <span>
                {status.state === 'blocking' && <strong>Can’t apply — </strong>}
                {status.state === 'failed' && <strong>Apply failed — </strong>}
                {status.message}
              </span>
            )}
        {status.dismissible && (
          <button
            type="button"
            className="confirm-sheet-status-dismiss"
            aria-label="Dismiss message"
            onClick={onDismissStatus}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      {secondaryActions && (
        <div className="confirm-sheet-aside">
          {secondaryActions}
        </div>
      )}
      {cost && <span className="confirm-sheet-cost">{cost}</span>}
      {apply}
    </footer>
  )
}
