import type { DockEffect } from '../dock/DockHeader'

export type ConfirmSheetEffect = DockEffect

export function ConfirmSheetReadyHints() {
  return (
    <span>
      <kbd>↵</kbd> apply · <kbd>Esc</kbd> cancel · <kbd>⌘↵</kbd> apply from any field · <kbd>Tab</kbd> moves through settings
    </span>
  )
}
