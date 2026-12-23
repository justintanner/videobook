import { useCallback, useMemo, useState } from 'react'

const STORAGE_PREFIX = 'videobook:dismissed-jobs:'
const KEPT_PER_BOOK = 500

function storedKeys(bookId: string): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(`${STORAGE_PREFIX}${bookId}`) ?? '[]')
    return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : []
  } catch {
    return []
  }
}

function storeKeys(bookId: string, keys: readonly string[]): void {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${bookId}`, JSON.stringify(keys))
  } catch {
    return
  }
}

export function useDismissedJobs(bookId: string): {
  dismissed: ReadonlySet<string>
  dismiss: (keys: readonly string[]) => void
} {
  const [added, setAdded] = useState<Readonly<Record<string, readonly string[]>>>({})
  const keys = useMemo(() => added[bookId] ?? storedKeys(bookId), [added, bookId])
  const dismissed = useMemo(() => new Set(keys), [keys])
  const dismiss = useCallback((next: readonly string[]) => {
    if (next.length === 0) return
    const kept = [...new Set([...storedKeys(bookId), ...next])].slice(-KEPT_PER_BOOK)
    storeKeys(bookId, kept)
    setAdded((current) => ({ ...current, [bookId]: kept }))
  }, [bookId])
  return { dismissed, dismiss }
}
