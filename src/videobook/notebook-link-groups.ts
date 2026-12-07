import type { NotebookDocument, NotebookGridSlot } from 'videobook-engine'
import { isNotebookTakeLink, notebookWires } from './notebook-wiring'

export type NotebookLinkPattern = 'dots' | 'cross' | 'lines'

export type NotebookLinkBorder = 'dotted' | 'dashed' | 'double'

export type NotebookLinkEmphasis = 'rest' | 'lit' | 'faint'

export type NotebookLinkEdgeStyle = 'solid' | 'dashed' | 'dotted'

export interface NotebookLinkTone {
  hex: string
  rgb: string
}

export interface NotebookLinkGroup {
  id: string
  members: readonly string[]
  tone: NotebookLinkTone
  pattern: NotebookLinkPattern
  border: NotebookLinkBorder
  level: number
}

export interface NotebookLinkCardLook {
  tint: string
  edge: string
  edgeStyle: NotebookLinkEdgeStyle
}

const notebookLinkTones: readonly NotebookLinkTone[] = [
  { hex: '#63c7d8', rgb: '99, 199, 216' },
  { hex: '#b794ff', rgb: '183, 148, 255' },
  { hex: '#f4b740', rgb: '244, 183, 64' },
  { hex: '#e58ac2', rgb: '229, 138, 194' },
]

const linkPatterns: readonly NotebookLinkPattern[] = ['dots', 'cross', 'lines']

const linkBorders: readonly NotebookLinkBorder[] = ['dotted', 'dashed', 'double']

interface PlacedGroup {
  members: ReadonlySet<string>
  level: number
}

function compareSlots(left: NotebookGridSlot, right: NotebookGridSlot): number {
  return left.row - right.row || left.column - right.column
}

function groupMembers(document: NotebookDocument): Map<string, Set<string>> {
  const cells = new Map(document.cells.map((cell) => [cell.id, cell]))
  const groups = new Map<string, Set<string>>()
  for (const wire of notebookWires(document)) {
    const source = cells.get(wire.source)
    const target = cells.get(wire.target)
    if (!source || !target) continue
    const owner = isNotebookTakeLink(source, target, wire.targetInput) ? source.id : target.id
    const members = groups.get(owner) ?? new Set([owner])
    members.add(source.id)
    members.add(target.id)
    groups.set(owner, members)
  }
  return groups
}

function freeLevel(members: ReadonlySet<string>, placed: readonly PlacedGroup[]): number {
  const taken = new Set(placed
    .filter((group) => [...members].some((id) => group.members.has(id)))
    .map((group) => group.level))
  let level = 0
  while (taken.has(level)) level += 1
  return level
}

export function notebookLinkGroups(document: NotebookDocument): NotebookLinkGroup[] {
  const slots = new Map(document.cells.map((cell) => [cell.id, cell.slot]))
  const bySlot = (left: string, right: string) => compareSlots(slots.get(left)!, slots.get(right)!)
  const owners = [...groupMembers(document)].sort(([left], [right]) => bySlot(left, right))
  const placed: PlacedGroup[] = []
  return owners.map(([owner, members], index) => {
    const level = freeLevel(members, placed)
    placed.push({ members, level })
    return {
      id: owner,
      members: [...members].sort(bySlot),
      tone: notebookLinkTones[index % notebookLinkTones.length],
      pattern: linkPatterns[index % linkPatterns.length],
      border: linkBorders[index % linkBorders.length],
      level,
    }
  })
}

export function notebookLinkEmphasis(
  group: NotebookLinkGroup,
  selectedCellId: string | null,
): NotebookLinkEmphasis {
  if (!selectedCellId) return 'rest'
  return group.members.includes(selectedCellId) ? 'lit' : 'faint'
}

function flatTint(group: NotebookLinkGroup, alpha: number): string {
  const tone = `rgba(${group.tone.rgb}, ${alpha})`
  return `linear-gradient(${tone}, ${tone})`
}

export function notebookLinkCardLook(
  groups: readonly NotebookLinkGroup[],
  cellId: string,
  selectedCellId: string | null,
): NotebookLinkCardLook | null {
  const active = groups.filter((group) => group.members.includes(cellId)
    && notebookLinkEmphasis(group, selectedCellId) !== 'faint')
  if (active.length === 0) return null
  const lit = selectedCellId !== null
  const tint = active.map((group) => flatTint(group, lit ? 0.08 : 0.055)).join(', ')
  if (active.length > 1) {
    return { tint, edge: `rgba(225, 255, 237, ${lit ? 0.28 : 0.16})`, edgeStyle: 'solid' }
  }
  const [group] = active
  return {
    tint,
    edge: `rgba(${group.tone.rgb}, ${lit ? 0.4 : 0.24})`,
    edgeStyle: group.border === 'double' ? 'solid' : group.border,
  }
}

export function notebookLinkCellTones(
  groups: readonly NotebookLinkGroup[],
): ReadonlyMap<string, readonly string[]> {
  const tones = new Map<string, string[]>()
  for (const group of groups) {
    for (const member of group.members) tones.set(member, [...(tones.get(member) ?? []), group.tone.hex])
  }
  return tones
}
