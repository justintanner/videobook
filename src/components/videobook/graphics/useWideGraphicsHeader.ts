import { useSyncExternalStore } from 'react'

const WIDE_HEADER_QUERY = '(pointer: fine) and (min-width: 1600px)'

function mediaQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  return window.matchMedia(WIDE_HEADER_QUERY)
}

function subscribe(onChange: () => void): () => void {
  const query = mediaQuery()
  if (!query) return () => {}
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

function snapshot(): boolean {
  return mediaQuery()?.matches ?? true
}

export function useWideGraphicsHeader(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => true)
}
