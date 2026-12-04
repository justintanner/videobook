import { useEffect, useEffectEvent } from 'react'

const BLOCKING_SURFACES = 'dialog[open], :popover-open, [aria-modal="true"], [role="menu"]'
const TEXT_ENTRY = 'input, textarea, select, [contenteditable="true"]'

export function useDockEscape({ enabled, scopeSelector, onEscape }: {
  enabled: boolean
  scopeSelector: string
  onEscape: () => void
}) {
  const escape = useEffectEvent(onEscape)
  useEffect(() => {
    if (!enabled) return
    const handle = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      const target = event.target
      if (!(target instanceof Element) || !target.closest(scopeSelector)) return
      if (target.closest(TEXT_ENTRY) || document.querySelector(BLOCKING_SURFACES)) return
      event.preventDefault()
      escape()
    }
    document.addEventListener('keydown', handle)
    return () => document.removeEventListener('keydown', handle)
  }, [enabled, scopeSelector])
}
