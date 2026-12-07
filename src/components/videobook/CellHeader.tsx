import { useState, type ReactNode } from 'react'
import { Ellipsis, Layers2 } from 'lucide-react'
import type { NotebookCellFamily } from '@/videobook/notebook-cell-types'
import type { NotebookCellRole } from '@/videobook/notebook-cell-role'
import type { CellStateFlag } from '@/videobook/cell-state-flag'
import type { CellRefDragPoint } from '@/videobook/cell-ref-drag'
import { startsCellRefPointerDrag, trackCellRefPointerDrag, type CellRefLift } from '@/videobook/cell-ref-pointer-drag'
import { CellRefDragOverlay } from '@/components/videobook/CellRefDragOverlay'

export interface CellHeaderMenu {
  hidden: boolean
  expanded: boolean
  controls: string
  onOpen: (trigger: HTMLElement) => void
}

export interface CellHeaderVersion {
  active: number
  total: number
}

interface CellHeaderProps {
  cellId: string
  address: string
  family: NotebookCellFamily
  role: NotebookCellRole
  icon: ReactNode
  onRoute: boolean
  draggableAddress: boolean
  flag: CellStateFlag | null
  version: CellHeaderVersion | null
  action: ReactNode
  menu: CellHeaderMenu
  linkTones: readonly string[]
}

export function CellFlag({ flag }: { flag: CellStateFlag | null }) {
  if (!flag) return null
  return (
    <span className="cell-state-flag" data-tone={flag.tone} title={flag.label}>
      <span>{flag.label}</span>
    </span>
  )
}

function VersionCount({ version }: { version: CellHeaderVersion | null }) {
  if (!version) return null
  return (
    <span
      className="cell-version-count"
      aria-label={`Current output version ${version.active} of ${version.total}`}
      title={`Current output · version ${version.active} of ${version.total}`}
    >
      <Layers2 size={12} aria-hidden="true" />
      v{version.active}/{version.total}
    </span>
  )
}

function CellRefAddress({
  cellId,
  address,
  family,
  draggable,
}: {
  cellId: string
  address: string
  family: NotebookCellFamily
  draggable: boolean
}) {
  const [lift, setLift] = useState<CellRefLift | null>(null)
  const [pointer, setPointer] = useState<CellRefDragPoint | null>(null)
  if (!draggable) return <strong className="cell-ref-address">{address}</strong>
  return (
    <strong
      className={`cell-ref-address cell-ref-address-draggable nodrag nopan${lift ? ' cell-ref-address-lifted' : ''}`}
      data-hint="Drag into an input"
      onPointerDown={(event) => {
        if (!startsCellRefPointerDrag(event)) return
        trackCellRefPointerDrag(
          event.nativeEvent,
          event.currentTarget,
          { sourceCellId: cellId, from: null },
          { label: address, family },
          {
            onLift: (next, at) => {
              setLift(next)
              setPointer(at)
            },
            onMove: setPointer,
            onEnd: () => {
              setLift(null)
              setPointer(null)
            },
          },
        )
      }}
    >
      {address}
      {lift && pointer && <CellRefDragOverlay lift={lift} pointer={pointer} label={address} family={family} />}
    </strong>
  )
}

function CellLinkDots({ tones }: { tones: readonly string[] }) {
  if (tones.length === 0) return null
  return (
    <span
      className="cell-link-dots"
      role="img"
      aria-label={tones.length === 1 ? 'In 1 linked group' : `In ${tones.length} linked groups`}
    >
      {tones.map((tone, index) => (
        <span key={`${tone}-${index}`} style={{ background: tone }} />
      ))}
    </span>
  )
}

function CellMenuTrigger({ address, menu }: { address: string; menu: CellHeaderMenu }) {
  return (
    <button
      type="button"
      hidden={menu.hidden}
      className="cell-context-menu-trigger nodrag"
      aria-label={`Open ${address} cell menu`}
      aria-haspopup="menu"
      aria-expanded={menu.expanded}
      aria-controls={menu.controls}
      title="Cell actions"
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        menu.onOpen(event.currentTarget)
      }}
    >
      <Ellipsis size={16} aria-hidden="true" />
    </button>
  )
}

export function CellHeader({
  cellId,
  address,
  family,
  role,
  icon,
  onRoute,
  draggableAddress,
  flag,
  version,
  action,
  menu,
  linkTones,
}: CellHeaderProps) {
  return (
    <header className="cell-node-header">
      <span className="cell-node-role" data-tone={role.tone}>
        {icon}
        <span className="cell-node-role-label">{role.label}</span>
      </span>
      <span className="cell-node-header-end">
        {action}
        <VersionCount version={version} />
        <CellFlag flag={flag} />
        <CellLinkDots tones={linkTones} />
        <span className="cell-node-address">
          {onRoute && <span className="cell-route-pip" role="img" aria-label="On the way to the post" />}
          <CellRefAddress cellId={cellId} address={address} family={family} draggable={draggableAddress} />
        </span>
        <CellMenuTrigger address={address} menu={menu} />
      </span>
    </header>
  )
}
