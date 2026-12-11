import type { CSSProperties } from 'react'
import { BusyIndicator } from './BusyIndicator'
import './LoadingSkeleton.css'

const ROW_WIDTHS = ['62%', '78%', '54%', '71%', '66%'] as const
const CODE_WIDTHS = ['86%', '68%', '92%', '54%', '76%'] as const
const MEDIA_CARD_KEYS = [0, 1, 2, 3, 4, 5, 6, 7] as const
const CANVAS_CARD_KEYS = [0, 1, 2, 3, 4, 5] as const

function SkeletonBlock({
  width = '100%',
  height = '12px',
  className,
}: {
  width?: string
  height?: string
  className?: string
}) {
  const style: CSSProperties = { width, height }
  return (
    <span
      className={className ? `vb-skeleton ${className}` : 'vb-skeleton'}
      style={style}
      aria-hidden="true"
    />
  )
}

export function TopbarActivityBar({
  active,
  label = 'Working…',
}: {
  active: boolean
  label?: string
}) {
  if (!active) return null
  return (
    <div
      className="vb-activity-bar"
      role="progressbar"
      aria-label={label}
      aria-valuetext={label}
    />
  )
}

export function LoadingScanBar({
  label = 'Loading…',
  className,
}: {
  label?: string
  className?: string
}) {
  return (
    <div
      className={className ? `vb-scan-bar ${className}` : 'vb-scan-bar'}
      role="progressbar"
      aria-label={label}
      aria-valuetext={label}
    />
  )
}

export function CanvasLoadingSkeleton({
  label = 'Loading notebook…',
}: {
  label?: string
}) {
  return (
    <div className="vb-canvas-skeleton" role="status" aria-live="polite" aria-busy="true">
      <div className="vb-canvas-skeleton-status">
        <BusyIndicator size={15} />
        <span>{label}</span>
      </div>
      <div className="vb-canvas-skeleton-grid" aria-hidden="true">
        {CANVAS_CARD_KEYS.map((index) => (
          <div key={index} className="vb-canvas-skeleton-card">
            <div className="vb-canvas-skeleton-head">
              <SkeletonBlock width="42px" height="12px" />
              <SkeletonBlock width="76px" height="10px" />
            </div>
            <SkeletonBlock className="vb-canvas-skeleton-media" width="100%" height="auto" />
            <SkeletonBlock width={ROW_WIDTHS[index % ROW_WIDTHS.length]} height="10px" />
          </div>
        ))}
      </div>
    </div>
  )
}

export function SheetLoadingSkeleton({
  label = 'Loading…',
  fields = 3,
}: {
  label?: string
  fields?: number
}) {
  return (
    <div className="vb-sheet-skeleton" role="status" aria-live="polite" aria-busy="true">
      <div className="vb-sheet-skeleton-status">
        <BusyIndicator size={14} />
        <span>{label}</span>
      </div>
      <LoadingScanBar label={label} />
      <div className="vb-sheet-skeleton-fields" aria-hidden="true">
        {Array.from({ length: fields }, (_, index) => (
          <div key={index} className="vb-sheet-skeleton-field">
            <SkeletonBlock width="38%" height="10px" />
            <SkeletonBlock width="100%" height="28px" />
          </div>
        ))}
      </div>
    </div>
  )
}

export function EditorWorkspaceSkeleton({
  label = 'Loading editor…',
  timeline = false,
}: {
  label?: string
  timeline?: boolean
}) {
  return (
    <div className="vb-editor-skeleton" role="status" aria-live="polite" aria-busy="true">
      <div className="vb-inline-status">
        <BusyIndicator size={14} />
        <span>{label}</span>
      </div>
      <div className="vb-editor-skeleton-columns" aria-hidden="true">
        <SkeletonBlock className="vb-editor-skeleton-stage" width="100%" height="auto" />
        <div className="vb-editor-skeleton-controls">
          <div className="vb-sheet-skeleton-field">
            <SkeletonBlock width="42%" height="10px" />
            <SkeletonBlock width="100%" height="32px" />
          </div>
          <div className="vb-sheet-skeleton-field">
            <SkeletonBlock width="55%" height="10px" />
            <SkeletonBlock width="100%" height="32px" />
          </div>
          <div className="vb-sheet-skeleton-field">
            <SkeletonBlock width="36%" height="10px" />
            <SkeletonBlock width="84%" height="14px" />
            <SkeletonBlock width="68%" height="14px" />
          </div>
        </div>
      </div>
      {timeline && (
        <div className="vb-editor-skeleton-timeline" aria-hidden="true">
          <SkeletonBlock width="100%" height="10px" />
          <SkeletonBlock width="100%" height="28px" />
        </div>
      )}
    </div>
  )
}

export function TimelineLoadingFallback() {
  return (
    <div className="vb-timeline-modal-skeleton" role="status" aria-live="polite" aria-busy="true">
      <div className="vb-inline-status">
        <BusyIndicator size={15} />
        <span>Opening timeline preview…</span>
      </div>
      <EditorWorkspaceSkeleton label="Preparing sequence…" timeline />
    </div>
  )
}

export function MediaLibrarySkeleton({
  label = 'Loading recent media…',
  count = 8,
}: {
  label?: string
  count?: number
}) {
  return (
    <div className="vb-media-library-skeleton-wrap" role="status" aria-live="polite" aria-busy="true">
      <div className="vb-media-library-skeleton-status">
        <BusyIndicator size={16} />
        <span>{label}</span>
      </div>
      <div className="vb-media-library-skeleton-grid" aria-hidden="true">
        {MEDIA_CARD_KEYS.slice(0, count).map((index) => (
          <div key={index} className="vb-media-library-skeleton-card">
            <SkeletonBlock className="vb-media-library-skeleton-thumb" width="100%" height="auto" />
            <SkeletonBlock width={ROW_WIDTHS[index % ROW_WIDTHS.length]} height="11px" />
            <SkeletonBlock width="44%" height="9px" />
          </div>
        ))}
      </div>
    </div>
  )
}

export function SkeletonRows({
  count = 4,
  label,
  thumb = false,
  pill = false,
}: {
  count?: number
  label?: string
  thumb?: boolean
  pill?: boolean
}) {
  return (
    <div className="vb-rows-skeleton" role={label ? 'status' : undefined} aria-live={label ? 'polite' : undefined} aria-busy="true">
      {label && (
        <div className="vb-inline-status">
          <BusyIndicator size={13} />
          <span>{label}</span>
        </div>
      )}
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="vb-rows-skeleton-item" aria-hidden="true">
          {thumb && <SkeletonBlock className="vb-rows-skeleton-thumb" width="36px" height="36px" />}
          <div className="vb-rows-skeleton-copy">
            <SkeletonBlock width={ROW_WIDTHS[index % ROW_WIDTHS.length]} height="12px" />
            <SkeletonBlock width={ROW_WIDTHS[(index + 2) % ROW_WIDTHS.length]} height="9px" />
          </div>
          {pill && <SkeletonBlock className="vb-rows-skeleton-pill" width="64px" height="20px" />}
        </div>
      ))}
    </div>
  )
}

export function SkeletonMetricCards({
  count = 3,
  label,
}: {
  count?: number
  label?: string
}) {
  return (
    <div className="vb-rows-skeleton" role={label ? 'status' : undefined} aria-live={label ? 'polite' : undefined} aria-busy="true">
      {label && (
        <div className="vb-inline-status">
          <BusyIndicator size={13} />
          <span>{label}</span>
        </div>
      )}
      <div className="vb-metrics-skeleton" aria-hidden="true">
        {Array.from({ length: count }, (_, index) => (
          <div key={index} className="vb-metrics-skeleton-card">
            <SkeletonBlock width="48%" height="10px" />
            <SkeletonBlock width="72%" height="18px" />
          </div>
        ))}
      </div>
    </div>
  )
}

export function SkeletonCodeLines({
  lines = 4,
  label,
}: {
  lines?: number
  label?: string
}) {
  return (
    <div className="vb-code-skeleton" role={label ? 'status' : undefined} aria-live={label ? 'polite' : undefined} aria-busy="true">
      {label && (
        <div className="vb-inline-status">
          <BusyIndicator size={13} />
          <span>{label}</span>
        </div>
      )}
      {Array.from({ length: lines }, (_, index) => (
        <SkeletonBlock
          key={index}
          width={CODE_WIDTHS[index % CODE_WIDTHS.length]}
          height="11px"
        />
      ))}
    </div>
  )
}

export function MediaLoadingOverlay({
  label = 'Loading media…',
}: {
  label?: string
}) {
  return (
    <div className="vb-media-stage-loader" role="status" aria-live="polite">
      <BusyIndicator size={20} />
      <span>{label}</span>
      <LoadingScanBar label={label} className="vb-media-stage-loader-bar" />
    </div>
  )
}
