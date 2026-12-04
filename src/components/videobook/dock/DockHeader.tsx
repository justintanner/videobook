import type { ReactNode, Ref } from 'react'
import { ArrowLeft, Check, TriangleAlert, X, type LucideIcon } from 'lucide-react'
import type { DockStatus, DockTone } from '@/videobook/dock-chrome'
import './DockHeader.css'

export interface DockEffect {
  label: string
  tone: 'default' | 'warning'
}

interface DockHeaderProps {
  address?: string | null
  back?: ReactNode
  className?: string
  close: ReactNode
  effect?: DockEffect | null
  extras?: ReactNode
  icon: LucideIcon
  kind: string
  primary?: ReactNode
  primaryHostRef?: Ref<HTMLDivElement>
  status?: DockStatus | null
  title?: string | null
  titleId?: string
  toggles?: ReactNode
  tone: DockTone
}

export function DockHeader({
  address = null,
  back = null,
  className,
  close,
  effect = null,
  extras = null,
  icon: Icon,
  kind,
  primary = null,
  primaryHostRef,
  status = null,
  title = null,
  titleId,
  toggles = null,
  tone,
}: DockHeaderProps) {
  return (
    <header className={['dock-header', title ? 'dock-header-titled' : '', className ?? ''].filter(Boolean).join(' ')}>
      {back}
      <span className={`dock-badge dock-badge-${tone}`} aria-hidden="true">
        <Icon />
      </span>
      <span className="dock-kind">{kind}</span>
      {title && <h2 id={titleId} className="dock-title" title={title}>{title}</h2>}
      {address && <span className="dock-address">{address}</span>}
      {status && <DockStatusPill status={status} />}
      {effect && <DockEffectChip effect={effect} />}
      <span className="dock-header-spacer" aria-hidden="true" />
      {extras && <div className="dock-header-extras">{extras}</div>}
      {toggles && <div className="dock-header-toggles">{toggles}</div>}
      {(primary || primaryHostRef) && (
        <>
          <span className="dock-header-divider" aria-hidden="true" />
          <div ref={primaryHostRef} className="dock-header-primary">{primary}</div>
        </>
      )}
      {close}
    </header>
  )
}

function DockStatusPill({ status }: { status: DockStatus }) {
  return (
    <span className={`dock-status dock-status-${status.tone}`} role="status">
      <i aria-hidden="true" />
      {status.label}
    </span>
  )
}

function DockEffectChip({ effect }: { effect: DockEffect }) {
  return (
    <span className={`dock-effect dock-effect-${effect.tone}`}>
      {effect.tone === 'warning'
        ? <TriangleAlert aria-hidden="true" />
        : <Check aria-hidden="true" />}
      {effect.label}
    </span>
  )
}

export function DockToggle({
  disabled = false,
  icon: Icon,
  label,
  onClick,
  pressed,
}: {
  disabled?: boolean
  icon: LucideIcon
  label: string
  onClick: () => void
  pressed: boolean
}) {
  return (
    <button
      type="button"
      className="dock-toggle"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon aria-hidden="true" />
    </button>
  )
}

export function DockBack({ address, onClick }: { address: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="dock-back"
      aria-label={`Back to ${address}`}
      title={`Back to ${address}`}
      onClick={onClick}
    >
      <ArrowLeft aria-hidden="true" />
      <span>{address}</span>
    </button>
  )
}

export function DockClose({
  accessibleLabel,
  disabled = false,
  hidesDock = false,
  label = 'Close',
  onClick,
  shortcut = true,
}: {
  accessibleLabel?: string
  disabled?: boolean
  hidesDock?: boolean
  label?: string
  onClick: () => void
  shortcut?: boolean
}) {
  return (
    <button
      type="button"
      className="dock-close"
      data-composer-dock-hide={hidesDock ? '' : undefined}
      aria-label={accessibleLabel ?? label}
      aria-keyshortcuts={shortcut ? 'Escape' : undefined}
      title={shortcut ? `${label} (Esc)` : label}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="dock-close-label">{label}</span>
      {shortcut && <kbd aria-hidden="true">Esc</kbd>}
      <X className="dock-close-icon" aria-hidden="true" />
    </button>
  )
}
