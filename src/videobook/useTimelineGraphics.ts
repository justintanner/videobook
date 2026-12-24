import { useCallback, useRef, useState } from 'react'
import type { ChatExecution } from './chat-turns'
import { parseTimelineGraphicsRead, type TimelineGraphicsSnapshot } from './timeline-graphics'

type TimelineGraphicsCall = (
  tool: string,
  args: Record<string, unknown>,
  options?: { background?: boolean; chat?: ChatExecution },
) => Promise<unknown>

interface UseTimelineGraphicsOptions {
  bookId: string
  ready: boolean
  initialBookId: string
  initialGraphics: TimelineGraphicsSnapshot | null
  call: TimelineGraphicsCall
}

interface ScopedTimelineGraphics {
  bookId: string
  snapshot: TimelineGraphicsSnapshot | null
}

function sameTimelineGraphics(
  left: TimelineGraphicsSnapshot | null,
  right: TimelineGraphicsSnapshot | null,
): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right)
}

export function useTimelineGraphics({
  bookId,
  ready,
  initialBookId,
  initialGraphics,
  call,
}: UseTimelineGraphicsOptions) {
  const [state, setState] = useState<ScopedTimelineGraphics>(() => ({
    bookId: initialBookId,
    snapshot: initialGraphics,
  }))
  const [error, setError] = useState<string | null>(null)
  const requestRef = useRef(0)

  const apply = useCallback((targetBookId: string, next: TimelineGraphicsSnapshot | null) => {
    requestRef.current += 1
    setState((current) => (
      current.bookId === targetBookId && sameTimelineGraphics(current.snapshot, next)
        ? current
        : { bookId: targetBookId, snapshot: next }
    ))
    setError(null)
  }, [])

  const reset = useCallback(() => {
    requestRef.current += 1
    setState({ bookId: '', snapshot: null })
    setError(null)
  }, [])

  const read = useCallback((targetBookId: string, options?: { chat?: ChatExecution }) => (
    call('video_graphics', {
      book_id: targetBookId,
      op: 'get',
      timeline: true,
    }, { background: true, chat: options?.chat })
  ), [call])

  const refresh = useCallback(async (targetBookId = bookId, options?: { chat?: ChatExecution }) => {
    if (!ready || !targetBookId) return null
    const requestId = ++requestRef.current
    try {
      const next = parseTimelineGraphicsRead(await read(targetBookId, options))
      if (requestRef.current !== requestId) return null
      if (next) apply(targetBookId, next)
      return next
    } catch (cause) {
      if (requestRef.current === requestId) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
      return null
    }
  }, [apply, bookId, read, ready])

  const graphics = state.bookId === bookId ? state.snapshot : null
  return { graphics, error, read, apply, refresh, reset }
}
