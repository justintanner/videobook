import type { CSSProperties } from 'react'
import { ViewportPortal } from '@xyflow/react'
import { MessageSquare, User, Workflow } from 'lucide-react'
import {
  notebookLinkEmphasis,
  type NotebookLinkEmphasis,
  type NotebookLinkGroup,
} from '@/videobook/notebook-link-groups'
import type { NotebookLinkHeaderBox, NotebookLinkRegion } from '@/videobook/notebook-link-regions'
import type { NotebookGroupActor } from '../../../server/src/notebook-group-facts'

interface NotebookLinkRegionsProps {
  regions: readonly NotebookLinkRegion[]
  selectedCellId: string | null
}

interface NotebookGroupHeaderProps {
  group: NotebookLinkGroup
  box: NotebookLinkHeaderBox
  emphasis: NotebookLinkEmphasis
}

const actorLabels: Record<NotebookGroupActor, string> = {
  you: 'You',
  astra: 'Astra',
  automation: 'Automation',
}

function ActorIcon({ who }: { who: NotebookGroupActor }) {
  if (who === 'astra') return <MessageSquare aria-hidden="true" />
  if (who === 'automation') return <Workflow aria-hidden="true" />
  return <User aria-hidden="true" />
}

function clockTime(when: number): string {
  return new Date(when).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
}

function headerSummary(group: NotebookLinkGroup): string {
  const { who, what, when, why } = group.header
  return [
    `Group ${group.number}`,
    who ? actorLabels[who] : null,
    what,
    when === null ? null : clockTime(when),
    why,
  ].filter(Boolean).join(' · ')
}

function NotebookGroupHeader({ group, box, emphasis }: NotebookGroupHeaderProps) {
  const { who, what, when, why } = group.header
  const style = {
    transform: `translate(${box.x}px, ${box.y}px)`,
    width: box.width,
    height: box.height,
    '--group-scale': box.scale,
    '--group-hex': group.tone.hex,
    '--group-ink': group.tone.ink,
  } as CSSProperties
  return (
    <div
      className={`notebook-group-header notebook-group-header-${emphasis}`}
      data-link-group={group.id}
      title={headerSummary(group)}
      style={style}
    >
      <span className="notebook-group-number">{group.number}</span>
      {who && (
        <span className="notebook-group-who">
          <ActorIcon who={who} />
          {actorLabels[who]}
        </span>
      )}
      <span className="notebook-group-what">{what}</span>
      {when !== null && <span className="notebook-group-when">{clockTime(when)}</span>}
      {why && <span className="notebook-group-why">{why}</span>}
    </div>
  )
}

export function NotebookLinkRegions({ regions, selectedCellId }: NotebookLinkRegionsProps) {
  if (regions.length === 0) return null
  return (
    <ViewportPortal>
      <svg className="notebook-link-regions" aria-hidden="true" width="1" height="1">
        {regions.map(({ group, path, band }) => (
          <g
            key={group.id}
            className={`notebook-link-region notebook-link-region-${notebookLinkEmphasis(group, selectedCellId)}${group.ran ? '' : ' notebook-link-region-unrun'}`}
            data-link-group={group.id}
            style={{ '--link-rgb': group.tone.rgb } as CSSProperties}
          >
            <path className="notebook-link-region-fill" d={path} />
            <path className="notebook-link-region-band" d={band} />
            <path className="notebook-link-region-edge" d={path} />
          </g>
        ))}
      </svg>
      {regions.map(({ group, header }) => (
        <NotebookGroupHeader
          key={group.id}
          group={group}
          box={header}
          emphasis={notebookLinkEmphasis(group, selectedCellId)}
        />
      ))}
    </ViewportPortal>
  )
}
