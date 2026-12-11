import { Suspense, useContext, useId, useState, type CSSProperties, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { PaneResizeHandle } from '../PaneResizeHandle'
import { SheetLoadingSkeleton } from '../LoadingSkeleton'
import { ComposerOutcomeContext } from '@/components/videobook/composer-outcome-context'
import {
  confirmSheetStatus,
  type ConfirmValidation,
} from '@/videobook/confirm-validation'
import { confirmSheetTone } from '@/videobook/confirm-sheet-chrome'
import type { DockTone } from '@/videobook/dock-chrome'
import { ConfirmSheetApply, ConfirmSheetWideApply } from './ConfirmSheetActions'
import { ConfirmSheetFooter } from './ConfirmSheetFooter'
import { ConfirmSheetHeader } from './ConfirmSheetHeader'
import type { ConfirmSheetEffect } from './ConfirmSheetHints'
import { useConfirmSheetChrome } from './useConfirmSheetChrome'
import { ConfirmSheetInitialFocus, useConfirmSheetKeys } from './useConfirmSheetKeys'

interface ConfirmSheetProps {
  address?: string | null
  applyFormId: string
  // Stable accessible name for the dialog ("Graphics editor"); the visible
  // title is the sheet's first heading and changes with the draft.
  ariaLabel: string
  applyLabel?: string
  back?: ReactNode
  busy: boolean
  cancelLabel?: string
  busyLabel?: string
  children: ReactNode
  cost?: ReactNode
  effect?: ConfirmSheetEffect | null
  headerActions?: ReactNode
  hints?: ReactNode
  icon?: LucideIcon
  kind: string
  onCancel: () => void
  secondaryActions?: ReactNode
  tag: string
  title: string
  tone?: DockTone
  validation: ConfirmValidation
}

// The one shell every pending action renders through: a one-line identity
// strip that ends in Cancel and Apply, the body, and a footer whose single
// status slot explains why Apply is or isn't available, beside what it costs.
// On a phone the strip keeps only the title and a close button, and Apply
// moves to the bottom of the sheet where a thumb reaches it.
export function ConfirmSheet({
  address = null,
  applyFormId,
  applyLabel = 'Apply',
  ariaLabel,
  back = null,
  busy,
  busyLabel = 'Applying…',
  cancelLabel = 'Cancel',
  children,
  cost = null,
  effect = null,
  headerActions = null,
  hints = null,
  icon,
  kind,
  onCancel,
  secondaryActions = null,
  tag,
  title,
  tone,
  validation,
}: ConfirmSheetProps) {
  const id = useId()
  const titleId = `${id}-title`
  const statusId = `${id}-status`
  const composer = useContext(ComposerOutcomeContext)
  const [reviewHeight, setReviewHeight] = useState<number | null>(null)
  // Messages that predate this sheet belong to whatever came before it.
  const [staleOutcome] = useState(() => composer?.outcome ?? null)
  const [staleNotice] = useState(() => composer?.notice ?? null)
  const outcome = composer && composer.outcome !== staleOutcome ? composer.outcome : null
  const notice = composer && composer.notice !== staleNotice ? composer.notice : null
  const status = confirmSheetStatus({ busy, busyLabel, validation, outcome, notice })
  const chrome = useConfirmSheetChrome()
  const compact = chrome.compact
  const applyDisabled = validation.blocking !== null
  const failed = status.state === 'failed'
  const { sheetRef, onKeyDown } = useConfirmSheetKeys({
    applyFormId,
    applyDisabled,
    busy,
    onCancel,
  })

  const dismissStatus = () => {
    if (outcome) composer?.dismissOutcome()
    else if (notice) composer?.dismissNotice()
  }

  const applyProps = {
    applyDisabled,
    applyFormId,
    applyLabel,
    busy,
    busyLabel: status.message ?? busyLabel,
    failed,
  }

  return (
    <aside
      ref={sheetRef}
      className={`confirm-sheet confirm-sheet-${kind} dock-panel${compact ? ' confirm-sheet-compact' : ''}`}
      style={reviewHeight === null ? undefined : { '--confirm-review-height': `${reviewHeight}px` } as CSSProperties}
      role="dialog"
      aria-label={ariaLabel}
      aria-describedby={statusId}
      aria-keyshortcuts="Escape Meta+Enter Control+Enter"
      onKeyDown={onKeyDown}
    >
      <ConfirmSheetHeader
        apply={compact ? null : <ConfirmSheetApply {...applyProps} />}
        address={address}
        back={back}
        busy={busy}
        cancelLabel={cancelLabel}
        chrome={chrome}
        effect={effect}
        extras={headerActions}
        icon={icon}
        kind={kind}
        onCancel={onCancel}
        tag={tag}
        title={title}
        titleId={titleId}
        tone={tone ?? confirmSheetTone(kind)}
      />
      <div className="confirm-sheet-body">
        <Suspense fallback={<SheetLoadingSkeleton label="Loading review…" />}>
          {children}
          <ConfirmSheetInitialFocus sheetRef={sheetRef} />
        </Suspense>
      </div>
      <ConfirmSheetFooter
        apply={compact ? <ConfirmSheetWideApply {...applyProps} cost={cost} /> : null}
        chrome={chrome}
        cost={compact ? null : cost}
        effect={effect}
        hints={hints}
        onDismissStatus={dismissStatus}
        secondaryActions={secondaryActions}
        status={status}
        statusId={statusId}
      />
      <PaneResizeHandle
        label="Resize review and log"
        targetSelector=".confirm-sheet"
        edge="bottom"
        minimum={180}
        reserve={36}
        onResize={setReviewHeight}
      />
    </aside>
  )
}
