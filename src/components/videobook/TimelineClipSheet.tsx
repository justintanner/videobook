import { Film, Search } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { ConfirmValidation } from '@/videobook/confirm-validation'
import { restoreFocusElement } from '@/videobook/command-composer-focus'
import type { TimelineAsset } from '@/videobook/useTimelineAssembly'
import { BusyIndicator } from './BusyIndicator'
import { ConfirmSheet } from './confirm/ConfirmSheet'
import { LoadingScanBar, SkeletonRows } from './LoadingSkeleton'
import './TimelineClipSheet.css'

const TIMELINE_CLIP_FORM_ID = 'timeline-clip-form'

type TimelineClipSheetProps = {
  trackName: string
  items: readonly TimelineAsset[]
  selectedArtifactId: string | null
  hasMore: boolean
  busy: boolean
  error: string
  applyFormId?: string
  onSelect: (artifactId: string) => void
  onLoadMore: () => void
  onApply?: () => void
  onCancel: () => void
}

function clipValidation(selected: TimelineAsset | null, error: string): ConfirmValidation {
  if (!selected) return { blocking: error || 'Choose a clip to add.', notice: null }
  return { blocking: null, notice: error || null }
}

function clipClock(seconds: number): string {
  const whole = Math.round(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

function clipMeta(asset: TimelineAsset): string {
  const duration = typeof asset.duration === 'number' && asset.duration > 0 ? clipClock(asset.duration) : null
  return [asset.type, duration].filter(Boolean).join(' · ')
}

function clipCount(shown: number, total: number): string {
  return shown === total ? `${total} media` : `${shown} of ${total} media`
}

function ClipTile({ asset, pressed, busy, onSelect }: {
  asset: TimelineAsset
  pressed: boolean
  busy: boolean
  onSelect: (artifactId: string) => void
}) {
  return <button type="button" aria-pressed={pressed} disabled={busy} onClick={() => onSelect(asset.artifactId)}>
    {asset.thumbnailUrl
      ? <img src={asset.thumbnailUrl} alt="" loading="lazy" decoding="async" />
      : <span className="timeline-source-thumb" aria-hidden="true"><Film /></span>}
    <span className="timeline-source-text">
      <span className="timeline-source-label">{asset.label}</span>
      <span className="timeline-source-meta">{clipMeta(asset)}</span>
    </span>
  </button>
}

export function TimelineClipSheet({
  trackName,
  items,
  selectedArtifactId,
  hasMore,
  busy,
  error,
  applyFormId = TIMELINE_CLIP_FORM_ID,
  onSelect,
  onLoadMore,
  onApply,
  onCancel,
}: TimelineClipSheetProps) {
  const filterRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const selected = items.find((asset) => asset.artifactId === selectedArtifactId) ?? null
  const matches = items.filter((asset) => asset.label.toLowerCase().includes(query.trim().toLowerCase()))

  useLayoutEffect(() => {
    const trigger = document.activeElement
    filterRef.current?.focus({ preventScroll: true })
    return () => restoreFocusElement(trigger instanceof HTMLElement ? trigger : null)
  }, [])

  return <ConfirmSheet
    kind="timeline-clip"
    icon={Film}
    ariaLabel="Add a timeline clip"
    tag="TIMELINE"
    title={`Add a clip to ${trackName}`}
    address={selected?.label ?? null}
    effect={{ label: 'Appends 1 clip', tone: 'default' }}
    validation={clipValidation(selected, error)}
    busy={busy}
    busyLabel="Updating timeline…"
    applyLabel="Add clip"
    applyFormId={applyFormId}
    secondaryActions={hasMore
      ? (
        <button type="button" className="timeline-source-more" aria-busy={busy || undefined} disabled={busy} onClick={onLoadMore}>
          {busy && <BusyIndicator size={13} />}
          {busy ? 'Loading…' : 'Load more media'}
        </button>
      )
      : null}
    onCancel={onCancel}
  >
    <form id={TIMELINE_CLIP_FORM_ID} className="timeline-clip-form" onSubmit={(event) => {
      event.preventDefault()
      if (selected && !busy) onApply?.()
    }}>
      <div className="timeline-clip-bar">
        <label className="timeline-clip-filter">
          <Search aria-hidden="true" />
          <input ref={filterRef} type="text" aria-label="Filter timeline sources" placeholder="Filter media by name"
            value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        {items.length > 0 && <span className="timeline-clip-count">{clipCount(matches.length, items.length)}</span>}
      </div>
      <div className="timeline-source-list" role="group" aria-label="Timeline sources" aria-busy={busy || undefined}>
        {busy && matches.length > 0 && <LoadingScanBar label="Loading timeline media…" />}
        {matches.map((asset) => <ClipTile key={asset.artifactId} asset={asset} pressed={asset.artifactId === selectedArtifactId}
          busy={busy} onSelect={onSelect} />)}
        {matches.length === 0 && (
          busy
            ? <SkeletonRows count={4} label="Loading timeline media…" thumb />
            : <p>No matching media on this page.</p>
        )}
      </div>
    </form>
  </ConfirmSheet>
}
