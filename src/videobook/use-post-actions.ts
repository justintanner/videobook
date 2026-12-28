import { useState } from 'react'

export type PostToolCall = (tool: string, args: Record<string, unknown>, options?: { background?: boolean }) => Promise<unknown>

export function usePostActions(call: PostToolCall | undefined, bookId: string, refresh: () => Promise<unknown>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const invoke = async (tool: string, args: Record<string, unknown> = {}): Promise<{ ok: true; value: unknown } | { ok: false }> => {
    if (!call || busy) return { ok: false }
    setBusy(true)
    setError(null)
    try {
      const value = await call(tool, { book_id: bookId, ...args })
      await refresh()
      return { ok: true, value }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      return { ok: false }
    } finally {
      setBusy(false)
    }
  }
  const run = async (tool: string, args: Record<string, unknown> = {}) => (await invoke(tool, args)).ok
  return { busy, error, run, invoke }
}
