import { useSyncExternalStore } from 'react'
import {
  CONFIRM_SHEET_COMPACT_QUERY,
  CONFIRM_SHEET_NARROW_QUERY,
  CONFIRM_SHEET_TOUCH_QUERY,
  type ConfirmSheetChrome,
} from '@/videobook/confirm-sheet-chrome'

const QUERIES = [CONFIRM_SHEET_COMPACT_QUERY, CONFIRM_SHEET_NARROW_QUERY, CONFIRM_SHEET_TOUCH_QUERY] as const

function mediaQueries(): MediaQueryList[] {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return []
  return QUERIES.map((query) => window.matchMedia(query))
}

function subscribe(onChange: () => void): () => void {
  const lists = mediaQueries()
  for (const list of lists) list.addEventListener('change', onChange)
  return () => {
    for (const list of lists) list.removeEventListener('change', onChange)
  }
}

function snapshot(): string {
  return mediaQueries().map((list) => (list.matches ? '1' : '0')).join('')
}

function serverSnapshot(): string {
  return ''
}

function chromeFromKey(key: string): ConfirmSheetChrome {
  return { compact: key[0] === '1', narrow: key[1] === '1', touch: key[2] === '1' }
}

export function useConfirmSheetChrome(): ConfirmSheetChrome {
  return chromeFromKey(useSyncExternalStore(subscribe, snapshot, serverSnapshot))
}

export function useConfirmSheetCompact(): boolean {
  return useConfirmSheetChrome().compact
}
