import type { NotebookGridSlot } from 'videobook-engine'
import { notebookCellOccupiedSlots } from 'videobook-engine/notebook-grid'
import { notebookGrid, type NotebookHeaderRows } from './notebook-grid'
import type { NotebookLinkGroup } from './notebook-link-groups'

export interface NotebookLinkRegionGrid {
  originX: number
  originY: number
  cellWidth: number
  cellHeight: number
  columnGap: number
  rowGap: number
  headerRows?: NotebookHeaderRows
}

export interface NotebookLinkHeaderSpan {
  row: number
  firstColumn: number
  lastColumn: number
  height: number
}

export interface NotebookLinkRegionInput {
  members: readonly NotebookGridSlot[]
  blocked: readonly NotebookGridSlot[]
  grid: NotebookLinkRegionGrid
  header: NotebookLinkHeaderSpan | null
}

export interface NotebookLinkRegionRect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface NotebookLinkHeaderBox {
  x: number
  y: number
  width: number
  height: number
  scale: number
}

export interface NotebookLinkRegion {
  group: NotebookLinkGroup
  path: string
  band: string
  header: NotebookLinkHeaderBox
}

interface RegionCell {
  id: string
  type: string
  slot: NotebookGridSlot
}

interface Frame {
  grid: NotebookLinkRegionGrid
  pad: number
}

interface Tile {
  row: number
  column: number
}

interface Bounds {
  top: number
  left: number
  bottom: number
  right: number
}

interface LatticeEdge {
  from: Tile
  to: Tile
}

interface Point {
  x: number
  y: number
}

interface QueueEntry {
  key: string
  cost: number
  order: number
}

type Direction = 'up' | 'down' | 'left' | 'right'

type Links = Map<string, Set<Direction>>

export const NOTEBOOK_LINK_REGION_PAD = 6
const LANE_WIDTH = 5
const BLOCKED_SIDE_COST = 4
const SHARED_GUTTER_COST = 20
const CONVEX_RADIUS = 12
const CONCAVE_RADIUS = 5
const HEADER_HEIGHT = 26
const HEADER_CARD_GAP = 6
const HEADER_CLEARANCE = 4
const HEADER_SIDE_INSET = 8

const steps: ReadonlyArray<{ direction: Direction; row: number; column: number }> = [
  { direction: 'up', row: -1, column: 0 },
  { direction: 'left', row: 0, column: -1 },
  { direction: 'right', row: 0, column: 1 },
  { direction: 'down', row: 1, column: 0 },
]

const opposite: Record<Direction, Direction> = { up: 'down', down: 'up', left: 'right', right: 'left' }

function tileKey(row: number, column: number): string {
  return `${row}:${column}`
}

function parseTile(key: string): Tile {
  const [row, column] = key.split(':').map(Number)
  return { row, column }
}

function slotTileKey(slot: NotebookGridSlot): string {
  return tileKey(2 * slot.row + 1, 2 * slot.column + 1)
}

function isOdd(value: number): boolean {
  return Math.abs(value % 2) === 1
}

function isCellTile(tile: Tile): boolean {
  return isOdd(tile.row) && isOdd(tile.column)
}

function columnLeft(frame: Frame, column: number): number {
  return frame.grid.originX + column * (frame.grid.cellWidth + frame.grid.columnGap)
}

function headerRoom(frame: Frame, row: number, gap: number): number {
  return row === 0 ? gap : gap - frame.grid.rowGap
}

function rowTop(frame: Frame, row: number): number {
  const top = frame.grid.originY + row * (frame.grid.cellHeight + frame.grid.rowGap)
  const headerRows = frame.grid.headerRows
  if (!headerRows) return top
  let room = 0
  for (const headerRow of headerRows.rows) {
    if (headerRow >= 0 && headerRow <= row) room += headerRoom(frame, headerRow, headerRows.gap)
  }
  return top + room
}

function gapAbove(frame: Frame, row: number): number {
  const headerRows = frame.grid.headerRows
  return headerRows?.rows.has(row) ? headerRows.gap : frame.grid.rowGap
}

function columnGap(frame: Frame, index: number): [number, number] {
  const right = columnLeft(frame, index)
  return [right - frame.grid.columnGap, right]
}

function rowGap(frame: Frame, index: number): [number, number] {
  const bottom = rowTop(frame, index)
  return [bottom - gapAbove(frame, index), bottom]
}

function memberRect(frame: Frame, tile: Tile): NotebookLinkRegionRect {
  const left = columnLeft(frame, (tile.column - 1) / 2)
  const top = rowTop(frame, (tile.row - 1) / 2)
  return {
    left: left - frame.pad,
    top: top - frame.pad,
    right: left + frame.grid.cellWidth + frame.pad,
    bottom: top + frame.grid.cellHeight + frame.pad,
  }
}

function fillRect(frame: Frame, tile: Tile): NotebookLinkRegionRect {
  if (isOdd(tile.row)) {
    const [left, right] = columnGap(frame, tile.column / 2)
    const top = rowTop(frame, (tile.row - 1) / 2)
    return { left, right, top: top - frame.pad, bottom: top + frame.grid.cellHeight + frame.pad }
  }
  if (isOdd(tile.column)) {
    const [top, bottom] = rowGap(frame, tile.row / 2)
    const left = columnLeft(frame, (tile.column - 1) / 2)
    return { top, bottom, left: left - frame.pad, right: left + frame.grid.cellWidth + frame.pad }
  }
  const [left, right] = columnGap(frame, tile.column / 2)
  const [top, bottom] = rowGap(frame, tile.row / 2)
  return { left, right, top, bottom }
}

function laneRects(frame: Frame, tile: Tile, directions: ReadonlySet<Direction>): NotebookLinkRegionRect[] {
  const half = LANE_WIDTH / 2
  if (isOdd(tile.row)) {
    const [gapLeft, gapRight] = columnGap(frame, tile.column / 2)
    const middle = (gapLeft + gapRight) / 2
    const top = rowTop(frame, (tile.row - 1) / 2)
    return [{
      left: directions.has('left') ? gapLeft : middle - half,
      right: directions.has('right') ? gapRight : middle + half,
      top,
      bottom: top + frame.grid.cellHeight,
    }]
  }
  if (isOdd(tile.column)) {
    const [gapTop, gapBottom] = rowGap(frame, tile.row / 2)
    const middle = (gapTop + gapBottom) / 2
    const left = columnLeft(frame, (tile.column - 1) / 2)
    return [{
      left,
      right: left + frame.grid.cellWidth,
      top: directions.has('up') ? gapTop : middle - half,
      bottom: directions.has('down') ? gapBottom : middle + half,
    }]
  }
  return jointRects(frame, tile, directions)
}

function jointRects(frame: Frame, tile: Tile, directions: ReadonlySet<Direction>): NotebookLinkRegionRect[] {
  const half = LANE_WIDTH / 2
  const [gapLeft, gapRight] = columnGap(frame, tile.column / 2)
  const [gapTop, gapBottom] = rowGap(frame, tile.row / 2)
  const middleX = (gapLeft + gapRight) / 2
  const middleY = (gapTop + gapBottom) / 2
  const rects: NotebookLinkRegionRect[] = []
  if (directions.has('up') || directions.has('down')) {
    rects.push({
      left: middleX - half,
      right: middleX + half,
      top: directions.has('up') ? gapTop : middleY - half,
      bottom: directions.has('down') ? gapBottom : middleY + half,
    })
  }
  if (directions.has('left') || directions.has('right')) {
    rects.push({
      top: middleY - half,
      bottom: middleY + half,
      left: directions.has('left') ? gapLeft : middleX - half,
      right: directions.has('right') ? gapRight : middleX + half,
    })
  }
  return rects
}

function adjacencyFills(slots: readonly NotebookGridSlot[]): Set<string> {
  const keys = new Set(slots.map(slotTileKey))
  const has = (row: number, column: number) => keys.has(slotTileKey({ row, column }))
  const fills = new Set<string>()
  for (const { row, column } of slots) {
    const right = has(row, column + 1)
    const down = has(row + 1, column)
    if (right) fills.add(tileKey(2 * row + 1, 2 * column + 2))
    if (down) fills.add(tileKey(2 * row + 2, 2 * column + 1))
    if (right && down && has(row + 1, column + 1)) fills.add(tileKey(2 * row + 2, 2 * column + 2))
  }
  return fills
}

function tileBounds(slots: readonly NotebookGridSlot[]): Bounds {
  const rows = slots.map((slot) => slot.row)
  const columns = slots.map((slot) => slot.column)
  return {
    top: 2 * Math.min(...rows),
    bottom: 2 * Math.max(...rows) + 2,
    left: 2 * Math.min(...columns),
    right: 2 * Math.max(...columns) + 2,
  }
}

function insideBounds(tile: Tile, bounds: Bounds): boolean {
  return tile.row >= bounds.top && tile.row <= bounds.bottom
    && tile.column >= bounds.left && tile.column <= bounds.right
}

function neighbourTiles(tile: Tile): Array<{ direction: Direction; tile: Tile }> {
  return steps.map((step) => ({
    direction: step.direction,
    tile: { row: tile.row + step.row, column: tile.column + step.column },
  }))
}

function memberComponent(start: string, members: ReadonlySet<string>, fills: ReadonlySet<string>): Set<string> {
  const component = new Set<string>([start])
  const pending = [start]
  while (pending.length > 0) {
    const tile = parseTile(pending.pop()!)
    for (const { tile: next } of neighbourTiles(tile)) {
      const key = tileKey(next.row, next.column)
      if (component.has(key) || (!fills.has(key) && !members.has(key))) continue
      component.add(key)
      pending.push(key)
    }
  }
  return component
}

function gutterCost(tile: Tile, blocked: ReadonlySet<string>): number {
  const sides = isOdd(tile.row)
    ? [tileKey(tile.row, tile.column - 1), tileKey(tile.row, tile.column + 1)]
    : [tileKey(tile.row - 1, tile.column), tileKey(tile.row + 1, tile.column)]
  const blockedSides = sides.filter((key) => blocked.has(key)).length
  if (blockedSides === 2) return SHARED_GUTTER_COST
  return 1 + BLOCKED_SIDE_COST * blockedSides
}

function enterCost(tile: Tile, members: ReadonlySet<string>, blocked: ReadonlySet<string>): number | null {
  const key = tileKey(tile.row, tile.column)
  if (members.has(key)) return 0
  if (isCellTile(tile)) return null
  if (!isOdd(tile.row) && !isOdd(tile.column)) return 1
  return gutterCost(tile, blocked)
}

function popCheapest(queue: QueueEntry[]): QueueEntry {
  let best = 0
  for (let index = 1; index < queue.length; index += 1) {
    const entry = queue[index]
    const current = queue[best]
    if (entry.cost < current.cost || (entry.cost === current.cost && entry.order < current.order)) best = index
  }
  return queue.splice(best, 1)[0]
}

function shortestPath(
  sources: ReadonlySet<string>,
  members: ReadonlySet<string>,
  blocked: ReadonlySet<string>,
  bounds: Bounds,
): string[] | null {
  const costs = new Map<string, number>()
  const parents = new Map<string, string>()
  const queue: QueueEntry[] = []
  let order = 0
  for (const key of sources) {
    costs.set(key, 0)
    queue.push({ key, cost: 0, order: order++ })
  }
  while (queue.length > 0) {
    const entry = popCheapest(queue)
    if (entry.cost > (costs.get(entry.key) ?? Infinity)) continue
    if (members.has(entry.key) && !sources.has(entry.key)) return tracePath(entry.key, parents)
    for (const { tile } of neighbourTiles(parseTile(entry.key))) {
      if (!insideBounds(tile, bounds)) continue
      const step = enterCost(tile, members, blocked)
      if (step === null) continue
      const key = tileKey(tile.row, tile.column)
      const cost = entry.cost + step
      if (cost >= (costs.get(key) ?? Infinity)) continue
      costs.set(key, cost)
      parents.set(key, entry.key)
      queue.push({ key, cost, order: order++ })
    }
  }
  return null
}

function tracePath(end: string, parents: ReadonlyMap<string, string>): string[] {
  const path = [end]
  let current = parents.get(end)
  while (current !== undefined) {
    path.unshift(current)
    current = parents.get(current)
  }
  return path
}

function directionBetween(from: Tile, to: Tile): Direction {
  if (to.row < from.row) return 'up'
  if (to.row > from.row) return 'down'
  return to.column < from.column ? 'left' : 'right'
}

function addLink(links: Links, key: string, direction: Direction): void {
  const directions = links.get(key) ?? new Set<Direction>()
  directions.add(direction)
  links.set(key, directions)
}

function recordPath(path: readonly string[], links: Links, laneTile: (key: string) => boolean): void {
  for (let index = 1; index < path.length; index += 1) {
    const from = parseTile(path[index - 1])
    const to = parseTile(path[index])
    const direction = directionBetween(from, to)
    if (laneTile(path[index - 1])) addLink(links, path[index - 1], direction)
    if (laneTile(path[index])) addLink(links, path[index], opposite[direction])
  }
}

function connectMembers(
  members: ReadonlySet<string>,
  blocked: ReadonlySet<string>,
  fills: ReadonlySet<string>,
  bounds: Bounds,
): Links {
  const links: Links = new Map()
  const [first] = members
  const connected = memberComponent(first, members, fills)
  const laneTile = (key: string) => !members.has(key) && !fills.has(key)
  while ([...members].some((key) => !connected.has(key))) {
    const path = shortestPath(connected, members, blocked, bounds)
    if (!path) break
    recordPath(path, links, laneTile)
    for (const key of path) connected.add(key)
    for (const key of memberComponent(path[path.length - 1], members, fills)) connected.add(key)
  }
  return links
}

function headerRect(frame: Frame, header: NotebookLinkHeaderSpan): NotebookLinkRegionRect {
  const top = rowTop(frame, header.row)
  return {
    left: columnLeft(frame, header.firstColumn) - frame.pad,
    right: columnLeft(frame, header.lastColumn) + frame.grid.cellWidth + frame.pad,
    top: top - HEADER_CARD_GAP - header.height,
    bottom: top - frame.pad,
  }
}

export function notebookLinkRegionRects(input: NotebookLinkRegionInput): NotebookLinkRegionRect[] {
  if (input.members.length === 0) return []
  const frame: Frame = { grid: input.grid, pad: NOTEBOOK_LINK_REGION_PAD }
  const members = new Set(input.members.map(slotTileKey))
  const blocked = new Set(input.blocked.map(slotTileKey).filter((key) => !members.has(key)))
  const fills = adjacencyFills(input.members)
  const links = connectMembers(members, blocked, fills, tileBounds(input.members))
  return [
    ...[...members].map((key) => memberRect(frame, parseTile(key))),
    ...[...fills].map((key) => fillRect(frame, parseTile(key))),
    ...[...links].flatMap(([key, directions]) => laneRects(frame, parseTile(key), directions)),
    ...(input.header ? [headerRect(frame, input.header)] : []),
  ]
}

function sortedUnique(values: readonly number[]): number[] {
  return [...new Set(values)].sort((left, right) => left - right)
}

function coverage(rects: readonly NotebookLinkRegionRect[], xs: readonly number[], ys: readonly number[]): boolean[][] {
  return ys.slice(0, -1).map((top, row) => {
    const y = (top + ys[row + 1]) / 2
    return xs.slice(0, -1).map((left, column) => {
      const x = (left + xs[column + 1]) / 2
      return rects.some((rect) => rect.left < x && x < rect.right && rect.top < y && y < rect.bottom)
    })
  })
}

function boundaryEdges(covered: readonly boolean[][]): LatticeEdge[] {
  const filled = (row: number, column: number) => covered[row]?.[column] === true
  const edges: LatticeEdge[] = []
  covered.forEach((cells, row) => cells.forEach((inside, column) => {
    if (!inside) return
    if (!filled(row - 1, column)) edges.push({ from: { row, column }, to: { row, column: column + 1 } })
    if (!filled(row, column + 1)) edges.push({ from: { row, column: column + 1 }, to: { row: row + 1, column: column + 1 } })
    if (!filled(row + 1, column)) edges.push({ from: { row: row + 1, column: column + 1 }, to: { row: row + 1, column } })
    if (!filled(row, column - 1)) edges.push({ from: { row: row + 1, column }, to: { row, column } })
  }))
  return edges
}

function turnScore(current: LatticeEdge, next: LatticeEdge): number {
  const inX = current.to.column - current.from.column
  const inY = current.to.row - current.from.row
  const outX = next.to.column - next.from.column
  const outY = next.to.row - next.from.row
  return inX * outY - inY * outX
}

function nextEdge(current: number, edges: readonly LatticeEdge[], outgoing: ReadonlyMap<string, number[]>, used: readonly boolean[]): number | undefined {
  const end = edges[current].to
  const candidates = (outgoing.get(tileKey(end.row, end.column)) ?? []).filter((index) => !used[index])
  return candidates.sort((left, right) => turnScore(edges[current], edges[right]) - turnScore(edges[current], edges[left]))[0]
}

function withoutStraightPoints(points: readonly Tile[]): Tile[] {
  return points.filter((point, index) => {
    const previous = points[(index - 1 + points.length) % points.length]
    const next = points[(index + 1) % points.length]
    const sameColumn = previous.column === point.column && point.column === next.column
    const sameRow = previous.row === point.row && point.row === next.row
    return !sameColumn && !sameRow
  })
}

function traceLoops(edges: readonly LatticeEdge[]): Tile[][] {
  const outgoing = new Map<string, number[]>()
  edges.forEach((edge, index) => {
    const key = tileKey(edge.from.row, edge.from.column)
    outgoing.set(key, [...(outgoing.get(key) ?? []), index])
  })
  const used = edges.map(() => false)
  const loops: Tile[][] = []
  edges.forEach((_, start) => {
    if (used[start]) return
    const loop: Tile[] = []
    let current: number | undefined = start
    while (current !== undefined && !used[current]) {
      used[current] = true
      loop.push(edges[current].from)
      current = nextEdge(current, edges, outgoing, used)
    }
    loops.push(withoutStraightPoints(loop))
  })
  return loops.filter((loop) => loop.length >= 4)
}

function unionLoops(rects: readonly NotebookLinkRegionRect[]): Point[][] {
  const xs = sortedUnique(rects.flatMap((rect) => [rect.left, rect.right]))
  const ys = sortedUnique(rects.flatMap((rect) => [rect.top, rect.bottom]))
  return traceLoops(boundaryEdges(coverage(rects, xs, ys)))
    .map((loop) => loop.map((point) => ({ x: xs[point.column], y: ys[point.row] })))
}

function rounded(value: number): number {
  return Math.round(value * 100) / 100
}

function pointText(point: Point): string {
  return `${rounded(point.x)} ${rounded(point.y)}`
}

function cornerArc(previous: Point, point: Point, next: Point) {
  const inLength = Math.hypot(point.x - previous.x, point.y - previous.y)
  const outLength = Math.hypot(next.x - point.x, next.y - point.y)
  const turn = (point.x - previous.x) * (next.y - point.y) - (point.y - previous.y) * (next.x - point.x)
  const convex = turn > 0
  const radius = Math.min(convex ? CONVEX_RADIUS : CONCAVE_RADIUS, inLength / 2, outLength / 2)
  return {
    radius,
    sweep: convex ? 1 : 0,
    start: {
      x: point.x - ((point.x - previous.x) / inLength) * radius,
      y: point.y - ((point.y - previous.y) / inLength) * radius,
    },
    end: {
      x: point.x + ((next.x - point.x) / outLength) * radius,
      y: point.y + ((next.y - point.y) / outLength) * radius,
    },
  }
}

function roundedLoopPath(points: readonly Point[]): string {
  const arcs = points.map((point, index) => cornerArc(
    points[(index - 1 + points.length) % points.length],
    point,
    points[(index + 1) % points.length],
  ))
  const parts = arcs.flatMap((arc, index) => [
    `${index === 0 ? 'M' : 'L'} ${pointText(arc.start)}`,
    `A ${rounded(arc.radius)} ${rounded(arc.radius)} 0 0 ${arc.sweep} ${pointText(arc.end)}`,
  ])
  return `${parts.join(' ')} Z`
}

export function notebookLinkRegionPath(input: NotebookLinkRegionInput): string {
  const rects = notebookLinkRegionRects(input)
  if (rects.length === 0) return ''
  return unionLoops(rects).map(roundedLoopPath).join(' ')
}

export function notebookLinkHeaderScale(detailScale: number): number {
  const room = (notebookGrid.headerRowGap - HEADER_CARD_GAP - HEADER_CLEARANCE - NOTEBOOK_LINK_REGION_PAD) / HEADER_HEIGHT
  const scale = Number.isFinite(detailScale) && detailScale > 0 ? detailScale : 1
  return Math.min(scale, room)
}

function headerSpan(
  ownerSlot: NotebookGridSlot,
  memberSlots: readonly NotebookGridSlot[],
  height: number,
): NotebookLinkHeaderSpan {
  const columns = new Set(memberSlots.filter((slot) => slot.row === ownerSlot.row).map((slot) => slot.column))
  let firstColumn = ownerSlot.column
  let lastColumn = ownerSlot.column
  while (columns.has(firstColumn - 1)) firstColumn -= 1
  while (columns.has(lastColumn + 1)) lastColumn += 1
  return { row: ownerSlot.row, firstColumn, lastColumn, height }
}

function roundedTop(rect: NotebookLinkRegionRect, left: boolean, right: boolean): string {
  const leftRadius = left ? CONVEX_RADIUS : 0
  const rightRadius = right ? CONVEX_RADIUS : 0
  return [
    `M ${rounded(rect.left)} ${rounded(rect.bottom)}`,
    `V ${rounded(rect.top + leftRadius)}`,
    left ? `A ${leftRadius} ${leftRadius} 0 0 1 ${rounded(rect.left + leftRadius)} ${rounded(rect.top)}` : '',
    `H ${rounded(rect.right - rightRadius)}`,
    right ? `A ${rightRadius} ${rightRadius} 0 0 1 ${rounded(rect.right)} ${rounded(rect.top + rightRadius)}` : '',
    `V ${rounded(rect.bottom)} Z`,
  ].filter(Boolean).join(' ')
}

function headerBand(frame: Frame, span: NotebookLinkHeaderSpan, memberSlots: readonly NotebookGridSlot[]): string {
  const above = new Set(memberSlots.filter((slot) => slot.row === span.row - 1).map((slot) => slot.column))
  return roundedTop(headerRect(frame, span), !above.has(span.firstColumn), !above.has(span.lastColumn))
}

function headerBox(frame: Frame, span: NotebookLinkHeaderSpan, scale: number): NotebookLinkHeaderBox {
  const top = rowTop(frame, span.row)
  const left = columnLeft(frame, span.firstColumn)
  return {
    x: left - frame.pad + HEADER_SIDE_INSET,
    y: top - HEADER_CARD_GAP - span.height,
    width: columnLeft(frame, span.lastColumn) + frame.grid.cellWidth - left + 2 * (frame.pad - HEADER_SIDE_INSET),
    height: span.height - frame.pad + HEADER_CARD_GAP,
    scale,
  }
}

export function notebookLinkHeaderGap(detailScale: number): number {
  const header = HEADER_HEIGHT * notebookLinkHeaderScale(detailScale)
  return Math.max(notebookGrid.rowGap, header + HEADER_CARD_GAP + HEADER_CLEARANCE + NOTEBOOK_LINK_REGION_PAD)
}

export function notebookLinkHeaderRows(
  groups: readonly NotebookLinkGroup[],
  cells: readonly RegionCell[],
): Set<number> {
  const rows = new Map(cells.map((cell) => [cell.id, cell.slot.row]))
  return new Set(groups.flatMap((group) => {
    const row = rows.get(group.id)
    return row === undefined ? [] : [row]
  }))
}

export function notebookLinkRegions(
  groups: readonly NotebookLinkGroup[],
  cells: readonly RegionCell[],
  cellHeight: number,
  detailScale = 1,
  headerRows: NotebookHeaderRows = { rows: notebookLinkHeaderRows(groups, cells), gap: notebookLinkHeaderGap(detailScale) },
): NotebookLinkRegion[] {
  const footprints = new Map(cells.map((cell) => [cell.id, notebookCellOccupiedSlots(cell)]))
  const grid: NotebookLinkRegionGrid = {
    originX: notebookGrid.originX,
    originY: notebookGrid.originY,
    cellWidth: notebookGrid.cellWidth,
    cellHeight,
    columnGap: notebookGrid.gap,
    rowGap: notebookGrid.rowGap,
    headerRows,
  }
  const frame: Frame = { grid, pad: NOTEBOOK_LINK_REGION_PAD }
  const scale = notebookLinkHeaderScale(detailScale)
  return groups.flatMap((group) => {
    const memberIds = new Set(group.members)
    const members = group.members.flatMap((id) => footprints.get(id) ?? [])
    const owner = cells.find((cell) => cell.id === group.id)
    if (members.length === 0 || !owner) return []
    const blocked = cells
      .filter((cell) => !memberIds.has(cell.id))
      .flatMap((cell) => footprints.get(cell.id) ?? [])
    const span = headerSpan(owner.slot, members, HEADER_HEIGHT * scale)
    return [{
      group,
      path: notebookLinkRegionPath({ members, blocked, grid, header: span }),
      band: headerBand(frame, span, members),
      header: headerBox(frame, span, scale),
    }]
  })
}
