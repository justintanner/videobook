import { useEffect, useRef, type RefObject } from 'react'
import { nextSegmentLoopAction } from '@/videobook/segment-loop-playback'

export type LoopWindow = {
  endSeconds: number
  startSeconds: number
}

type LoopCursor = {
  pendingSeek: { current: number | null }
  windowIndex: { current: number }
}

function loopWindowsKey(windows: readonly LoopWindow[]): string {
  return windows.map((window) => `${window.startSeconds}:${window.endSeconds}`).join('|')
}

function parseLoopWindows(key: string): LoopWindow[] {
  return key.split('|').flatMap((part) => {
    const [start, end] = part.split(':').map(Number)
    return Number.isFinite(start) && Number.isFinite(end) && end! > start!
      ? [{ startSeconds: start!, endSeconds: end! }]
      : []
  })
}

function settlePendingSeek(video: HTMLVideoElement, cursor: LoopCursor): void {
  const pending = cursor.pendingSeek.current
  if (pending !== null && Math.abs(video.currentTime - pending) <= 1 / 30) {
    cursor.pendingSeek.current = null
  }
}

function runLoop(
  video: HTMLVideoElement,
  windows: LoopWindow[],
  playbackRate: number,
  cursor: LoopCursor,
): () => void {
  cursor.windowIndex.current = 0
  const startSeconds = windows[0]?.startSeconds ?? 0
  const startPlayback = () => {
    video.currentTime = startSeconds
    cursor.pendingSeek.current = startSeconds
    video.playbackRate = playbackRate
    void video.play().catch(() => undefined)
  }
  let raf = 0
  let vfc: number | undefined
  let cancelled = false
  const tick = () => {
    if (cancelled) return
    const action = nextSegmentLoopAction({
      activeWindowIndex: cursor.windowIndex.current,
      currentTimeSeconds: video.currentTime,
      pendingSeekSeconds: cursor.pendingSeek.current,
      windows,
    })
    if (action.type === 'seek') {
      video.currentTime = action.timeSeconds
      cursor.pendingSeek.current = action.timeSeconds
      cursor.windowIndex.current = action.windowIndex
      void video.play().catch(() => undefined)
    } else {
      settlePendingSeek(video, cursor)
    }
    arm()
  }
  const arm = () => {
    if (cancelled) return
    if (typeof video.requestVideoFrameCallback === 'function') {
      vfc = video.requestVideoFrameCallback(() => tick())
      return
    }
    raf = requestAnimationFrame(() => tick())
  }
  if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
    startPlayback()
  } else {
    video.addEventListener('loadedmetadata', startPlayback, { once: true })
  }
  arm()
  return () => {
    cancelled = true
    if (vfc !== undefined && typeof video.cancelVideoFrameCallback === 'function') {
      video.cancelVideoFrameCallback(vfc)
    }
    if (raf) cancelAnimationFrame(raf)
    video.removeEventListener('loadedmetadata', startPlayback)
  }
}

export function useSegmentLoop(
  videoRef: RefObject<HTMLVideoElement | null>,
  input: {
    enabled: boolean
    mediaUrl: string
    playbackRate: number
    windows: readonly LoopWindow[]
  },
): void {
  const pendingSeek = useRef<number | null>(null)
  const windowIndex = useRef(0)
  const { enabled, mediaUrl, playbackRate } = input
  const windowsKey = loopWindowsKey(input.windows)

  useEffect(() => {
    const video = videoRef.current
    if (!video || !enabled || !mediaUrl) return
    return runLoop(video, parseLoopWindows(windowsKey), playbackRate, { pendingSeek, windowIndex })
  }, [enabled, mediaUrl, playbackRate, videoRef, windowsKey])

  useEffect(() => {
    const video = videoRef.current
    if (video) video.playbackRate = playbackRate
  }, [playbackRate, videoRef])
}
