import type { KeyboardEvent } from 'react'
import { SUBTITLES_TABS, subtitlesTabId, subtitlesTabLabel, type SubtitlesTab } from './subtitles-sections'

const STEP_KEYS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 }

function nextTab(current: SubtitlesTab, key: string): SubtitlesTab | null {
  if (key === 'Home') return SUBTITLES_TABS[0]
  if (key === 'End') return SUBTITLES_TABS[SUBTITLES_TABS.length - 1]
  const step = STEP_KEYS[key]
  if (step === undefined) return null
  const at = SUBTITLES_TABS.indexOf(current)
  return SUBTITLES_TABS[(at + step + SUBTITLES_TABS.length) % SUBTITLES_TABS.length]
}

export function SubtitlesTabs({ active, compact, idPrefix, panelId, onSelect }: {
  active: SubtitlesTab
  compact: boolean
  idPrefix: string
  panelId: string
  onSelect: (tab: SubtitlesTab) => void
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = nextTab(active, event.key)
    if (!next) return
    event.preventDefault()
    onSelect(next)
    event.currentTarget.querySelector<HTMLButtonElement>(`#${CSS.escape(subtitlesTabId(idPrefix, next))}`)?.focus()
  }
  return (
    <div className="confirm-segmented subtitles-tabs" role="tablist" aria-label="Subtitle sections" onKeyDown={onKeyDown}>
      {SUBTITLES_TABS.map((tab) => (
        <button
          key={tab}
          id={subtitlesTabId(idPrefix, tab)}
          type="button"
          role="tab"
          aria-selected={tab === active}
          aria-controls={panelId}
          tabIndex={tab === active ? 0 : -1}
          onClick={() => onSelect(tab)}
        >
          {subtitlesTabLabel(tab, compact)}
        </button>
      ))}
    </div>
  )
}
