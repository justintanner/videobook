import { memo } from 'react'
import {
  BaseEdge,
  EdgeLabelRenderer,
  type EdgeProps,
  useStore,
} from '@xyflow/react'
import {
  notebookBusRiverPath,
  notebookSourcePortOffsets,
} from '@/videobook/notebook-routing'
import { notebookGrid, notebookGridDetailScale } from '@/videobook/notebook-grid'
import type { NotebookFlowEdge, NotebookWiredEdgeData } from '@/videobook/notebook-draft'

interface WireBounds {
  sourceLeftX: number
  sourceRightX: number
  sourceBottomY: number
  targetLeftX: number
  targetTopY: number
  targetWidth: number
  targetHeight: number
}

interface WireEnd {
  x: number
  y: number
  side: NotebookWiredEdgeData['targetSide']
}

const ARROW_LENGTH = 7
const ARROW_HALF_WIDTH = 3.5
const HEADER_MIDDLE = 15

function boundsEqual(left: WireBounds | null, right: WireBounds | null): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return left.sourceLeftX === right.sourceLeftX
    && left.sourceRightX === right.sourceRightX
    && left.sourceBottomY === right.sourceBottomY
    && left.targetLeftX === right.targetLeftX
    && left.targetTopY === right.targetTopY
    && left.targetWidth === right.targetWidth
    && left.targetHeight === right.targetHeight
}

function wireEnd(bounds: WireBounds, data: NotebookWiredEdgeData): WireEnd {
  const offset = notebookSourcePortOffsets[data.targetPortIndex] ?? notebookSourcePortOffsets[1]
  if (data.targetSide === 'left') {
    return { x: bounds.targetLeftX, y: bounds.targetTopY + bounds.targetHeight * offset, side: 'left' }
  }
  return { x: bounds.targetLeftX + bounds.targetWidth * offset, y: bounds.targetTopY, side: 'top' }
}

function arrowPath(end: WireEnd): string {
  if (end.side === 'left') {
    return `M ${end.x - ARROW_LENGTH} ${end.y - ARROW_HALF_WIDTH} L ${end.x} ${end.y} L ${end.x - ARROW_LENGTH} ${end.y + ARROW_HALF_WIDTH} Z`
  }
  return `M ${end.x - ARROW_HALF_WIDTH} ${end.y - ARROW_LENGTH} L ${end.x} ${end.y} L ${end.x + ARROW_HALF_WIDTH} ${end.y - ARROW_LENGTH} Z`
}

function tagPosition(end: WireEnd): { x: number; y: number } {
  if (end.side === 'left') return { x: end.x - notebookGrid.gap / 2, y: end.y - 13 }
  return { x: end.x, y: end.y - notebookGrid.gap / 2 }
}

function WireRail({ id, bounds, scale }: { id: string; bounds: WireBounds; scale: number }) {
  const y = bounds.targetTopY + HEADER_MIDDLE * scale
  return (
    <BaseEdge
      id={id}
      path={`M ${bounds.targetLeftX - notebookGrid.gap} ${y} H ${bounds.targetLeftX}`}
      interactionWidth={12}
    />
  )
}

export const WiredEdge = memo(function WiredEdge(props: EdgeProps<NotebookFlowEdge>) {
  const { id, source, sourceX, sourceY, target, data } = props
  const scale = useStore((state) => notebookGridDetailScale(state.transform[2]))
  const bounds = useStore((state): WireBounds | null => {
    const sourceNode = state.nodeLookup.get(source)
    const targetNode = state.nodeLookup.get(target)
    if (!sourceNode || !targetNode) return null
    const sourcePosition = sourceNode.internals?.positionAbsolute ?? sourceNode.position
    const targetPosition = targetNode.internals?.positionAbsolute ?? targetNode.position
    const sourceWidth = sourceNode.measured?.width ?? notebookGrid.cellWidth
    const sourceHeight = sourceNode.measured?.height ?? notebookGrid.cellHeight
    return {
      sourceLeftX: sourcePosition.x,
      sourceRightX: sourcePosition.x + sourceWidth,
      sourceBottomY: sourcePosition.y + sourceHeight,
      targetLeftX: targetPosition.x,
      targetTopY: targetPosition.y,
      targetWidth: targetNode.measured?.width ?? notebookGrid.cellWidth,
      targetHeight: targetNode.measured?.height ?? notebookGrid.cellHeight,
    }
  }, boundsEqual)
  if (!data || !bounds) return null
  if (data.kind === 'rail') return <WireRail id={id} bounds={bounds} scale={scale} />

  const end = wireEnd(bounds, data)
  const path = notebookBusRiverPath({
    sourceX,
    sourceY,
    targetX: end.side === 'left' ? end.x - ARROW_LENGTH + 1 : end.x,
    targetY: end.side === 'left' ? end.y : end.y - ARROW_LENGTH + 1,
    sourceLeftX: bounds.sourceLeftX,
    sourceRightX: bounds.sourceRightX,
    sourceBottomY: bounds.sourceBottomY,
    targetLeftX: bounds.targetLeftX,
    targetTopY: bounds.targetTopY,
    targetHeight: bounds.targetHeight,
  }, data)
  const tag = data.tag ? tagPosition(end) : null

  return (
    <>
      <BaseEdge id={id} path={path} interactionWidth={18} style={props.style} />
      <circle className="wire-dot" cx={sourceX} cy={sourceY} r={3} />
      <path className="wire-arrow" d={arrowPath(end)} />
      {tag && (
        <EdgeLabelRenderer>
          <span
            className={`wire-tag wire-tag-${data.family}${data.onRoute ? '' : ' wire-tag-off-route'}`}
            style={{ transform: `translate(-50%, -50%) translate(${tag.x}px, ${tag.y}px)` }}
          >
            {data.tag}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  )
})
