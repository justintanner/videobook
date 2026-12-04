import { ArrowRight, TriangleAlert } from 'lucide-react'

export interface ConfirmSheetEffect {
  label: string
  tone: 'default' | 'warning'
}

export function ConfirmSheetReadyHints() {
  return (
    <span>
      <kbd>↵</kbd> apply · <kbd>Esc</kbd> cancel · <kbd>⌘↵</kbd> apply from any field · <kbd>Tab</kbd> moves through settings
    </span>
  )
}

export function ConfirmSheetEffectChip({ effect }: { effect: ConfirmSheetEffect }) {
  return (
    <span className={`confirm-sheet-effect confirm-sheet-effect-${effect.tone}`}>
      {effect.tone === 'warning'
        ? <TriangleAlert size={14} aria-hidden="true" />
        : <ArrowRight size={14} aria-hidden="true" />}
      {effect.label}
    </span>
  )
}
