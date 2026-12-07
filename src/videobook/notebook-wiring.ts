import type {
  NotebookCell,
  NotebookCellType,
  NotebookDocument,
  NotebookEdge,
  NotebookGridSlot,
} from 'videobook-engine'
import { generationInputMentions } from '../../server/src/generation-input-mentions'
import { isNotebookGenerationCellType } from './notebook-cell-types'
import { notebookDerivedParentLinks } from './notebook-route-tags'
import { nonBlankStringValue } from './value-decoders'

export type NotebookWireKind = 'rail' | 'joint' | 'cable'

export type NotebookWireFamily = 'video' | 'image' | 'audio' | 'prompt' | 'post'

export interface NotebookWire {
  id: string
  source: string
  target: string
  targetInput: string
  kind: NotebookWireKind
  family: NotebookWireFamily
  tag: string | null
  onRoute: boolean
  derived: boolean
}

type WireLink = Pick<NotebookEdge, 'id' | 'source' | 'target' | 'targetInput'> & {
  derived: boolean
}

const DERIVED_TARGET_INPUT = 'derived'

const familyByType: Partial<Record<NotebookCellType, NotebookWireFamily>> = {
  video: 'video',
  generate_video: 'video',
  split_video: 'video',
  concat: 'video',
  splice: 'video',
  image: 'image',
  generate_image: 'image',
  character: 'image',
  audio: 'audio',
  generate_audio: 'audio',
  extract_audio: 'audio',
  post: 'post',
}

export function notebookCellWireFamily(type: NotebookCellType): NotebookWireFamily {
  return familyByType[type] ?? 'prompt'
}

function wireFamily(source: NotebookCell, target: NotebookCell): NotebookWireFamily {
  if (target.type === 'post') return 'post'
  const family = notebookCellWireFamily(source.type)
  return family === 'post' ? 'prompt' : family
}

export function isNotebookTakeLink(
  source: NotebookCell,
  target: NotebookCell,
  targetInput: string,
): boolean {
  if (!isNotebookGenerationCellType(source.type)) return false
  return target.inputs?.producerCellId === source.id || targetInput === 'media'
}

export function notebookWireKind(
  source: NotebookGridSlot,
  target: NotebookGridSlot,
  take: boolean,
): NotebookWireKind {
  const sameRow = source.row === target.row
  if (take && sameRow && target.column > source.column) return 'rail'
  if (sameRow && target.column === source.column + 1) return 'joint'
  if (source.column === target.column && target.row === source.row + 1) return 'joint'
  return 'cable'
}

function derivedLinks(document: NotebookDocument): WireLink[] {
  const linked = new Set(document.edges.map((edge) => `${edge.source}\u0000${edge.target}`))
  return notebookDerivedParentLinks(document.cells)
    .filter((link) => !linked.has(`${link.source.id}\u0000${link.target.id}`))
    .map((link) => ({
      id: `derived:${link.source.id}:${link.target.id}`,
      source: link.source.id,
      target: link.target.id,
      targetInput: DERIVED_TARGET_INPUT,
      derived: true,
    }))
}

function wireLinks(document: NotebookDocument): WireLink[] {
  return [
    ...document.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      targetInput: edge.targetInput,
      derived: false,
    })),
    ...derivedLinks(document),
  ]
}

function routeCellIds(
  cells: readonly NotebookCell[],
  links: readonly WireLink[],
): ReadonlySet<string> | null {
  const posts = cells.filter((cell) => cell.type === 'post').map((cell) => cell.id)
  if (posts.length === 0) return null
  const parents = new Map<string, string[]>()
  for (const link of links) parents.set(link.target, [...(parents.get(link.target) ?? []), link.source])
  const reached = new Set<string>()
  const pending = [...posts]
  while (pending.length > 0) {
    const id = pending.pop()!
    if (reached.has(id)) continue
    reached.add(id)
    pending.push(...(parents.get(id) ?? []))
  }
  return reached
}

export function notebookRouteCellIds(document: NotebookDocument): ReadonlySet<string> | null {
  return routeCellIds(document.cells, wireLinks(document))
}

function inputTags(document: NotebookDocument): Map<string, string> {
  const tags = new Map<string, string>()
  for (const cell of document.cells) {
    if (!isNotebookGenerationCellType(cell.type)) continue
    const mentions = generationInputMentions(
      cell.id,
      document.cells,
      document.edges,
      nonBlankStringValue(cell.inputs?.generationMode) ?? undefined,
    )
    for (const mention of mentions) {
      const key = `${mention.sourceCellId}\u0000${cell.id}`
      const previous = tags.get(key)
      tags.set(key, previous ? `${previous} ${mention.token}` : mention.token)
    }
  }
  return tags
}

export function notebookWires(document: NotebookDocument): NotebookWire[] {
  const cells = new Map(document.cells.map((cell) => [cell.id, cell]))
  const links = wireLinks(document)
  const route = routeCellIds(document.cells, links)
  const tags = inputTags(document)
  return links.flatMap((link) => {
    const source = cells.get(link.source)
    const target = cells.get(link.target)
    if (!source || !target) return []
    return [{
      id: link.id,
      source: link.source,
      target: link.target,
      targetInput: link.targetInput,
      kind: notebookWireKind(source.slot, target.slot, isNotebookTakeLink(source, target, link.targetInput)),
      family: wireFamily(source, target),
      tag: tags.get(`${link.source}\u0000${link.target}`) ?? null,
      onRoute: route === null || (route.has(link.source) && route.has(link.target)),
      derived: link.derived,
    }]
  })
}
