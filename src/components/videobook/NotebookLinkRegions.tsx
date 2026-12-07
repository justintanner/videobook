import { useId } from 'react'
import { ViewportPortal } from '@xyflow/react'
import {
  notebookLinkEmphasis,
  type NotebookLinkPattern,
} from '@/videobook/notebook-link-groups'
import type { NotebookLinkRegion } from '@/videobook/notebook-link-regions'

interface NotebookLinkRegionsProps {
  regions: readonly NotebookLinkRegion[]
  selectedCellId: string | null
}

function LinkPattern({ id, pattern }: { id: string; pattern: NotebookLinkPattern }) {
  if (pattern === 'dots') {
    return (
      <pattern id={id} patternUnits="userSpaceOnUse" width="10" height="10">
        <circle cx="5" cy="5" r="0.9" />
      </pattern>
    )
  }
  if (pattern === 'lines') {
    return (
      <pattern id={id} patternUnits="userSpaceOnUse" width="9" height="9">
        <rect width="9" height="0.8" />
      </pattern>
    )
  }
  return (
    <pattern id={id} patternUnits="userSpaceOnUse" width="11" height="11" patternTransform="rotate(45)">
      <rect width="0.8" height="11" />
      <rect width="11" height="0.8" />
    </pattern>
  )
}

export function NotebookLinkRegions({ regions, selectedCellId }: NotebookLinkRegionsProps) {
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  if (regions.length === 0) return null
  return (
    <ViewportPortal>
      <svg className="notebook-link-regions" aria-hidden="true" width="1" height="1">
        {regions.map(({ group, path }) => {
          const patternId = `link-${baseId}-${group.id}`
          return (
            <g
              key={group.id}
              className={`notebook-link-region notebook-link-region-${notebookLinkEmphasis(group, selectedCellId)}`}
              data-link-group={group.id}
              style={{ color: group.tone.hex }}
            >
              <defs>
                <LinkPattern id={patternId} pattern={group.pattern} />
              </defs>
              <path className="notebook-link-region-fill" d={path} />
              <path className="notebook-link-region-texture" d={path} fill={`url(#${patternId})`} />
              <path className={`notebook-link-region-edge notebook-link-region-edge-${group.border}`} d={path} />
              {group.border === 'double' && <path className="notebook-link-region-gap" d={path} />}
            </g>
          )
        })}
      </svg>
    </ViewportPortal>
  )
}
