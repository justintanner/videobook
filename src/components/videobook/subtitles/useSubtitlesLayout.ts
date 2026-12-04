import { useSyncExternalStore } from 'react'
import { useCoarsePointer } from '@/videobook/use-coarse-pointer'
import { useConfirmSheetCompact } from '../confirm/useConfirmSheetChrome'
import { subtitlesLayout, type SubtitlesLayout } from './subtitles-sections'

const TABS_QUERY = '(pointer: coarse), (max-width: 1199px)'
const CROWDED_HEADER_QUERY = '(max-width: 1023px)'

interface MediaStore {
  subscribe: (onChange: () => void) => () => void
  snapshot: () => boolean
}

function mediaStore(query: string): MediaStore {
  const list = (): MediaQueryList | null => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
    return window.matchMedia(query)
  }
  return {
    subscribe: (onChange) => {
      const media = list()
      if (!media) return () => {}
      media.addEventListener('change', onChange)
      return () => media.removeEventListener('change', onChange)
    },
    snapshot: () => list()?.matches ?? false,
  }
}

const TABS = mediaStore(TABS_QUERY)
const CROWDED_HEADER = mediaStore(CROWDED_HEADER_QUERY)

function serverSnapshot(): boolean {
  return false
}

export interface SubtitlesLayoutState {
  layout: SubtitlesLayout
  touch: boolean
  historyInHeader: boolean
}

export function useSubtitlesLayout(): SubtitlesLayoutState {
  const compact = useConfirmSheetCompact()
  const tabs = useSyncExternalStore(TABS.subscribe, TABS.snapshot, serverSnapshot)
  const crowded = useSyncExternalStore(CROWDED_HEADER.subscribe, CROWDED_HEADER.snapshot, serverSnapshot)
  const touch = useCoarsePointer()
  return { layout: subtitlesLayout(compact, tabs), touch, historyInHeader: !compact && !crowded }
}
