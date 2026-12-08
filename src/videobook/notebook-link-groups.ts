import type { NotebookCell, NotebookDocument, NotebookGridSlot } from 'videobook-engine'
import {
  notebookGroupRuns,
  type NotebookGroupActor,
  type NotebookGroupHeaders,
} from '../../server/src/notebook-group-facts'
import { isNotebookGenerationCellType } from './notebook-cell-types'
import { isNotebookTakeLink, notebookWires } from './notebook-wiring'

export type NotebookLinkEmphasis = 'rest' | 'lit' | 'faint'

export interface NotebookLinkTone {
  hex: string
  rgb: string
  ink: string
}

export interface NotebookLinkHeader {
  who: NotebookGroupActor | null
  what: string
  when: number | null
  why: string | null
}

export interface NotebookLinkGroup {
  id: string
  number: number
  tone: NotebookLinkTone
  members: readonly string[]
  related: readonly string[]
  ran: boolean
  header: NotebookLinkHeader
}

export interface NotebookLinkBadge {
  number: number
  tone: NotebookLinkTone
}

interface GroupLinks {
  takes: Map<string, string[]>
  inputs: Map<string, string[]>
  children: Map<string, string[]>
}

const notebookLinkTones: readonly NotebookLinkTone[] = [
  { hex: '#63c7d8', rgb: '99, 199, 216', ink: '#a3e3ee' },
  { hex: '#b794ff', rgb: '183, 148, 255', ink: '#d2bcff' },
  { hex: '#f4b740', rgb: '244, 183, 64', ink: '#f7cb6e' },
  { hex: '#e58ac2', rgb: '229, 138, 194', ink: '#f0b3d8' },
]

const fallbackWhat: Partial<Record<NotebookCell['type'], string>> = {
  generate_video: 'Generated a video',
  generate_image: 'Generated an image',
  generate_audio: 'Generated audio',
}

const WHY_EXCERPT = 60

function append(map: Map<string, string[]>, key: string, value: string): void {
  const values = map.get(key) ?? []
  if (!values.includes(value)) map.set(key, [...values, value])
}

function groupLinks(document: NotebookDocument, cells: ReadonlyMap<string, NotebookCell>): GroupLinks {
  const takes = new Map<string, string[]>()
  const inputs = new Map<string, string[]>()
  const children = new Map<string, string[]>()
  for (const wire of notebookWires(document)) {
    const source = cells.get(wire.source)
    const target = cells.get(wire.target)
    if (!source || !target) continue
    if (isNotebookTakeLink(source, target, wire.targetInput)) append(takes, source.id, target.id)
    else if (!wire.derived && isNotebookGenerationCellType(target.type)) append(inputs, target.id, source.id)
    if (!isNotebookGenerationCellType(target.type) && target.type !== 'timeline') append(children, source.id, target.id)
  }
  return { takes, inputs, children }
}

function finishesOf(
  takeIds: readonly string[],
  children: ReadonlyMap<string, readonly string[]>,
  takeOwner: ReadonlyMap<string, string>,
): string[] {
  const finishes: string[] = []
  const queue = [...takeIds]
  while (queue.length > 0) {
    const next = (children.get(queue.shift()!) ?? [])
      .filter((id) => !takeOwner.has(id) && !finishes.includes(id))
    finishes.push(...next)
    queue.push(...next)
  }
  return finishes
}

function countUses(lists: Iterable<readonly string[]>): Map<string, number> {
  const counts = new Map<string, number>()
  for (const list of lists) {
    for (const id of list) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return counts
}

function compareSlots(left: NotebookGridSlot, right: NotebookGridSlot): number {
  return left.row - right.row || left.column - right.column
}

function touches(left: NotebookGridSlot, right: NotebookGridSlot): boolean {
  return Math.abs(left.row - right.row) + Math.abs(left.column - right.column) === 1
}

function touchesAny(id: string, members: readonly string[], cells: ReadonlyMap<string, NotebookCell>): boolean {
  const slot = cells.get(id)?.slot
  if (!slot) return false
  return members.some((member) => {
    const memberSlot = cells.get(member)?.slot
    return memberSlot !== undefined && touches(slot, memberSlot)
  })
}

function frameMembers(
  owned: readonly string[],
  candidates: readonly string[],
  cells: ReadonlyMap<string, NotebookCell>,
): string[] {
  const members = [...owned]
  const pending = [...candidates]
  let next = pending.find((id) => touchesAny(id, members, cells))
  while (next !== undefined) {
    members.push(next)
    pending.splice(pending.indexOf(next), 1)
    next = pending.find((id) => touchesAny(id, members, cells))
  }
  return members
}

function promptExcerpt(prompt: string | undefined): string | null {
  const text = prompt?.replace(/\s+/gu, ' ').trim()
  if (!text) return null
  return text.length > WHY_EXCERPT ? `${text.slice(0, WHY_EXCERPT - 1).trimEnd()}…` : text
}

function storyOrder(
  owners: readonly NotebookCell[],
  firstRunAt: (id: string) => string | null,
): NotebookCell[] {
  return [...owners].sort((left, right) => {
    const leftTime = firstRunAt(left.id)
    const rightTime = firstRunAt(right.id)
    if (leftTime && rightTime && leftTime !== rightTime) return leftTime.localeCompare(rightTime)
    if (leftTime && !rightTime) return -1
    if (!leftTime && rightTime) return 1
    return compareSlots(left.slot, right.slot)
  })
}

export function notebookLinkGroups(
  document: NotebookDocument,
  headers: NotebookGroupHeaders = {},
): NotebookLinkGroup[] {
  const cells = new Map(document.cells.map((cell) => [cell.id, cell]))
  const { takes, inputs, children } = groupLinks(document, cells)
  const owners = document.cells.filter((cell) =>
    isNotebookGenerationCellType(cell.type) && ((takes.get(cell.id)?.length ?? 0) > 0 || (inputs.get(cell.id)?.length ?? 0) > 0))
  const runs = notebookGroupRuns(document, new Map(owners.map((owner) => [owner.id, takes.get(owner.id) ?? []])))
  const takeOwner = new Map([...takes].flatMap(([owner, ids]) => ids.map((id) => [id, owner] as const)))
  const finishes = new Map(owners.map((owner) => [owner.id, finishesOf(takes.get(owner.id) ?? [], children, takeOwner)]))
  const uses = countUses(owners.map((owner) => inputs.get(owner.id) ?? []))
  const finishUses = countUses(finishes.values())
  const exclusive = (id: string) => !takeOwner.has(id) && !finishUses.has(id) && uses.get(id) === 1
    && cells.get(id)?.type !== 'timeline'
  return storyOrder(owners, (id) => runs.get(id)?.firstRunAt ?? null).map((owner, index) => {
    const owned = [owner.id, ...(takes.get(owner.id) ?? [])]
    const ownInputs = inputs.get(owner.id) ?? []
    const ownFinishes = finishes.get(owner.id) ?? []
    const candidates = [...ownInputs.filter(exclusive), ...ownFinishes.filter((id) => finishUses.get(id) === 1)]
    const members = frameMembers(owned, candidates, cells)
    const run = runs.get(owner.id)
    const header = headers[owner.id]
    const when = run?.firstRunAt ? Date.parse(run.firstRunAt) : Number.NaN
    return {
      id: owner.id,
      number: index + 1,
      tone: notebookLinkTones[index % notebookLinkTones.length],
      members,
      related: [...new Set([...members, ...ownInputs, ...ownFinishes])],
      ran: (takes.get(owner.id)?.length ?? 0) > 0,
      header: {
        who: run?.ranBy ?? header?.who ?? null,
        what: header?.what ?? fallbackWhat[owner.type] ?? 'Generated',
        when: Number.isFinite(when) ? when : null,
        why: header?.why ?? promptExcerpt(owner.prompt),
      },
    }
  })
}

export function notebookLinkEmphasis(
  group: NotebookLinkGroup,
  selectedCellId: string | null,
): NotebookLinkEmphasis {
  if (!selectedCellId) return 'rest'
  return group.related.includes(selectedCellId) ? 'lit' : 'faint'
}

export function notebookLinkBadges(
  groups: readonly NotebookLinkGroup[],
): ReadonlyMap<string, readonly NotebookLinkBadge[]> {
  const badges = new Map<string, NotebookLinkBadge[]>()
  for (const group of groups) {
    const members = new Set(group.members)
    for (const id of group.related) {
      if (members.has(id)) continue
      badges.set(id, [...(badges.get(id) ?? []), { number: group.number, tone: group.tone }])
    }
  }
  return badges
}
