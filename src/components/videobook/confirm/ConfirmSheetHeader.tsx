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
  type LucideIcon,
} from 'lucide-react'
import { confirmSheetEffectInHeader, type ConfirmSheetChrome } from '@/videobook/confirm-sheet-chrome'
import type { DockTone } from '@/videobook/dock-chrome'
import { DockClose, DockHeader, type DockEffect } from '../dock/DockHeader'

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
  apply,
  address,
  back = null,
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
  apply: ReactNode
  address: string | null
  back?: ReactNode
  busy: boolean
  cancelLabel: string
  chrome: ConfirmSheetChrome
  effect: DockEffect | null
  extras: ReactNode
  icon: LucideIcon | undefined
  kind: string
  onCancel: () => void
  tag: string
  title: string
  titleId: string
  tone: DockTone
}) {
  return (
    <DockHeader
      icon={icon ?? ICON_BY_KIND[kind] ?? SquareTerminal}
      tone={tone}
      kind={tag}
      title={title}
      titleId={titleId}
      address={address}
      back={back}
      effect={effect && confirmSheetEffectInHeader(chrome) ? effect : null}
      extras={extras}
      primary={apply}
      close={(
        <DockClose
          label={cancelLabel}
          disabled={busy}
          shortcut={!chrome.compact}
          onClick={onCancel}
        />
      )}
    />
  )
}
