import { ViewportPortal } from '@xyflow/react'
import {
  notebookGrid,
  notebookGridAddress,
  notebookGridTag,
  notebookGridPosition,
  notebookGridRowTop,
  notebookGridSlotKey,
  type NotebookGridMetrics,
  type NotebookGridSlot,
} from '@/videobook/notebook-grid'
import type { NotebookReviewRole } from '@/videobook/notebook-review-focus'
import type { NotebookLaneSection } from '@/videobook/notebook-lane-policy'
import type { NotebookRowBand } from '@/videobook/notebook-row-bands'

interface NotebookGridBoardProps {
  sections: readonly NotebookLaneSection[]
  metrics: NotebookGridMetrics
  occupiedSlots: readonly NotebookGridSlot[]
  rowBands: readonly NotebookRowBand[]
  previewSlot: NotebookGridSlot | null
  mediaDropActive: boolean
  mediaDropSlot: NotebookGridSlot | null
  // What an open review is about, by grid address. A target with no cell in it
  // yet is marked here, on the empty square itself.
  reviewRoles: ReadonlyMap<string, NotebookReviewRole>
  moveTargets: ReadonlySet<string> | null
}

// How far a lane band reaches past its squares, so a cell never sits flush
// against the band's edge. Under half the gap, so stacked lanes stay apart.
const LANE_BAND_INSET = 10

const ROW_BAND_SIDE = 16
const ROW_BAND_EDGE = 10

function rowBandStyle(row: number, metrics: NotebookGridMetrics) {
  const width = notebookGrid.columnCount * notebookGrid.columnPitch - notebookGrid.gap
  const y = notebookGridRowTop(row, metrics.cellHeight, metrics.headerRows) - ROW_BAND_EDGE
  return {
    width: width + ROW_BAND_SIDE * 2,
    height: metrics.cellHeight + ROW_BAND_EDGE * 2,
    transform: `translate(${notebookGrid.originX - ROW_BAND_SIDE}px, ${y}px)`,
  }
}

function laneBandStyle(section: NotebookLaneSection, metrics: NotebookGridMetrics) {
  const width = notebookGrid.columnCount * notebookGrid.columnPitch - notebookGrid.gap
  const top = notebookGridRowTop(section.startRow, metrics.cellHeight, metrics.headerRows)
  const bottom = notebookGridRowTop(section.startRow + section.rowCount - 1, metrics.cellHeight, metrics.headerRows)
    + metrics.cellHeight
  const height = bottom - top
  const x = notebookGrid.originX - LANE_BAND_INSET
  const y = top - LANE_BAND_INSET
  return {
    width: width + LANE_BAND_INSET * 2,
    height: height + LANE_BAND_INSET * 2,
    transform: `translate(${x}px, ${y}px)`,
  }
}

export function NotebookGridBoard({
  sections,
  metrics,
  occupiedSlots,
  rowBands,
  previewSlot,
  mediaDropActive,
  mediaDropSlot,
  reviewRoles,
  moveTargets,
}: NotebookGridBoardProps) {
  const previewPosition = previewSlot ? notebookGridPosition(previewSlot, metrics.cellHeight, metrics.headerRows) : null
  const occupiedSlotKeys = new Set(occupiedSlots.map(notebookGridSlotKey))
  const mediaDropSlotKey = mediaDropSlot
    ? notebookGridSlotKey(mediaDropSlot)
    : null
  return (
    <ViewportPortal>
      <div
        className="notebook-grid-board"
        style={{
          width: metrics.width,
          height: metrics.height,
        }}
      >
        {sections.map((section) => {
          const family = section.family ?? 'mixed'
          return (
            <div
              className={`notebook-lane notebook-lane-${family}${section.kind === 'starter' ? ' notebook-lane-starter' : ''}${section.kind === 'mixed' ? ' notebook-lane-mixed' : ''}`}
              data-lane-caption={section.caption}
              data-lane-family={family}
              data-lane-kind={section.kind}
              data-lane-row-count={section.rowCount}
              data-lane-start-row={section.startRow}
              key={`lane-${section.startRow}-${family}`}
              style={laneBandStyle(section, metrics)}
            />
          )
        })}
        {rowBands.map((band) => (
          <div
            key={`band-${band.row}`}
            className={`notebook-row-band notebook-row-band-${band.tone}`}
            data-row-band={band.row}
            style={rowBandStyle(band.row, metrics)}
          />
        ))}
        {Array.from({ length: metrics.rowCount }, (_, row) => (
          Array.from({ length: metrics.columnCount }, (_, index) => {
            const column = metrics.minColumn + index
            const slot = { row, column }
            const slotKey = notebookGridSlotKey(slot)
            const occupied = occupiedSlotKeys.has(slotKey)
            const mediaDropzone = mediaDropActive && !occupied
            const mediaDropTarget = mediaDropzone && slotKey === mediaDropSlotKey
            const moveTarget = moveTargets?.has(slotKey) ?? false
            const reviewRole = occupied
              ? undefined
              : reviewRoles.get(notebookGridAddress(slot))
            // The square that opens a run of empty ones is the only one
            // labelled at rest; the rest read their address from this one.
            const runStart = !occupied && (
              index === 0
              || occupiedSlotKeys.has(notebookGridSlotKey({ row, column: column - 1 }))
            )
            const className = `notebook-grid-square${occupied
              ? ' notebook-grid-square-occupied'
              : ''}${runStart
              ? ' notebook-grid-square-run-start'
              : ''}${mediaDropzone
              ? ' notebook-grid-square-dropzone'
              : ''}${mediaDropTarget
              ? ' notebook-grid-square-drop-target'
              : ''}${reviewRole
              ? ` notebook-grid-square-review notebook-review-${reviewRole}`
              : ''}${moveTarget
              ? ' notebook-grid-square-move-target'
              : ''}`
            return (
              <span
                className={className}
                key={slotKey}
                style={{
                  width: notebookGrid.cellWidth,
                  height: metrics.cellHeight,
                  transform: `translate(${notebookGrid.originX + index * notebookGrid.columnPitch}px, ${notebookGridRowTop(row, metrics.cellHeight, metrics.headerRows)}px)`,
                }}
              >
                <span className="notebook-grid-square-label">
                  {notebookGridTag(slot)}
                </span>
              </span>
            )
          })
        ))}
        {previewPosition && (
          <div
            className="notebook-grid-preview"
            style={{
              width: notebookGrid.cellWidth,
              height: metrics.cellHeight,
              transform: `translate(${previewPosition.x}px, ${previewPosition.y}px)`,
            }}
          />
        )}
      </div>
    </ViewportPortal>
  )
}
