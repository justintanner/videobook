import type { ReactNode } from 'react'

interface ApplyButtonProps {
  applyDisabled: boolean
  applyFormId: string
  applyLabel: string
  busy: boolean
  busyLabel: string
  failed: boolean
}

function ApplyLabel({ busy, busyLabel, failed, applyLabel }: Pick<ApplyButtonProps, 'busy' | 'busyLabel' | 'failed' | 'applyLabel'>) {
  if (busy) {
    return (
      <>
        <span className="confirm-sheet-signal" aria-hidden="true"><i /><i /><i /></span>
        {busyLabel}
      </>
    )
  }
  return <>{failed ? 'Retry' : applyLabel}</>
}

export function ConfirmSheetActions({
  applyDisabled,
  applyFormId,
  applyLabel,
  busy,
  busyLabel,
  cancelLabel = 'Cancel',
  failed,
  onCancel,
}: ApplyButtonProps & {
  cancelLabel?: string
  onCancel: () => void
}) {
  return (
    <div className="confirm-sheet-actions">
      <button type="button" disabled={busy} onClick={onCancel}>
        {cancelLabel} <kbd>Esc</kbd>
      </button>
      <button
        type="submit"
        form={applyFormId}
        className="confirm-sheet-apply"
        aria-busy={busy || undefined}
        disabled={busy || applyDisabled}
      >
        <ApplyLabel busy={busy} busyLabel={busyLabel} failed={failed} applyLabel={applyLabel} />
        {!busy && <> <kbd>↵</kbd></>}
      </button>
    </div>
  )
}

export function ConfirmSheetWideApply({
  applyDisabled,
  applyFormId,
  applyLabel,
  busy,
  busyLabel,
  cost,
  failed,
}: ApplyButtonProps & { cost: ReactNode }) {
  return (
    <button
      type="submit"
      form={applyFormId}
      className="confirm-sheet-apply confirm-sheet-apply-wide"
      aria-busy={busy || undefined}
      disabled={busy || applyDisabled}
    >
      <span className="confirm-sheet-apply-label">
        <ApplyLabel busy={busy} busyLabel={busyLabel} failed={failed} applyLabel={applyLabel} />
      </span>
      {cost && !busy && <span className="confirm-sheet-apply-cost">{cost}</span>}
    </button>
  )
}
