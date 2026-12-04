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

export function ConfirmSheetApply({
  applyDisabled,
  applyFormId,
  applyLabel,
  busy,
  busyLabel,
  failed,
}: ApplyButtonProps) {
  return (
    <button
      type="submit"
      form={applyFormId}
      className="dock-primary"
      aria-busy={busy || undefined}
      disabled={busy || applyDisabled}
    >
      <ApplyLabel busy={busy} busyLabel={busyLabel} failed={failed} applyLabel={applyLabel} />
      {!busy && <> <kbd>↵</kbd></>}
    </button>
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
      className="dock-primary-wide"
      aria-busy={busy || undefined}
      disabled={busy || applyDisabled}
    >
      <span className="dock-primary-wide-label">
        <ApplyLabel busy={busy} busyLabel={busyLabel} failed={failed} applyLabel={applyLabel} />
      </span>
      {cost && !busy && <span className="dock-primary-wide-cost">{cost}</span>}
    </button>
  )
}
