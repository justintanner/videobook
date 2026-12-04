import { useSyncExternalStore } from 'react'
import { CONFIRM_SHEET_COMPACT_QUERY } from '@/videobook/confirm-sheet-chrome'

function mediaQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  return window.matchMedia(CONFIRM_SHEET_COMPACT_QUERY)
}

function subscribe(onChange: () => void): () => void {
  const query = mediaQuery()
  if (!query) return () => {}
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

function snapshot(): boolean {
  return mediaQuery()?.matches ?? false
}

export function useConfirmSheetCompact(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false)
}
