import type { ReactNode } from 'react'
import {
  Captions,
  Clapperboard,
  Eraser,
  Image as ImageIcon,
  Mic,
  Scissors,
  Send,
  Smartphone,
  Sparkles,
  SquareTerminal,
  Type,
  Workflow,
  X,
  type LucideIcon,
} from 'lucide-react'
import {
  confirmSheetEffectInHeader,
  type ConfirmSheetChrome,
  type ConfirmSheetTone,
} from '@/videobook/confirm-sheet-chrome'
import { ConfirmSheetEffectChip, type ConfirmSheetEffect } from './ConfirmSheetHints'

const ICON_BY_KIND: Readonly<Record<string, LucideIcon>> = {
  'auto-edit': Clapperboard,
  frame: ImageIcon,
  generation: Sparkles,
  graphics: Type,
  notebook: Workflow,
  post: Send,
  'post-delivery': Smartphone,
  split: Scissors,
  subtitles: Captions,
  transcribe: Mic,
  'video-cleanup': Eraser,
}

export function ConfirmSheetHeader({
  actions,
  address,
  busy,
  cancelLabel,
  chrome,
  effect,
  extras,
  icon,
  kind,
  onCancel,
  tag,
  title,
  titleId,
  tone,
}: {
  actions: ReactNode
  address: string | null
  busy: boolean
  cancelLabel: string
  chrome: ConfirmSheetChrome
  effect: ConfirmSheetEffect | null
  extras: ReactNode
  icon: LucideIcon | undefined
  kind: string
  onCancel: () => void
  tag: string
  title: string
  titleId: string
  tone: ConfirmSheetTone
}) {
  const Icon = icon ?? ICON_BY_KIND[kind] ?? SquareTerminal
  return (
    <header className="confirm-sheet-head">
      <span className={`confirm-sheet-badge confirm-sheet-badge-${tone}`} aria-hidden="true">
        <Icon size={18} />
      </span>
      <span className="section-label confirm-sheet-tag">{tag}</span>
      <h2 id={titleId}>{title}</h2>
      {address && <span className="confirm-sheet-address">{address}</span>}
      <span className="confirm-sheet-spacer" aria-hidden="true" />
      {extras && <div className="confirm-sheet-head-extras">{extras}</div>}
      {effect && confirmSheetEffectInHeader(chrome) && <ConfirmSheetEffectChip effect={effect} />}
      {actions && (
        <>
          <span className="confirm-sheet-head-divider" aria-hidden="true" />
          {actions}
        </>
      )}
      {chrome.compact && (
        <button
          type="button"
          className="confirm-sheet-close"
          aria-label={cancelLabel}
          disabled={busy}
          onClick={onCancel}
        >
          <X size={20} aria-hidden="true" />
        </button>
      )}
    </header>
  )
}
