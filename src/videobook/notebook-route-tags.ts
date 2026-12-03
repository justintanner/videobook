import type {
  NotebookCell,
  NotebookCellType,
  NotebookDocument,
  NotebookEdge,
} from 'videobook-engine'
import { notebookGridTag } from 'videobook-engine/notebook-grid'
import { generationInputMentions } from '../../server/src/generation-input-mentions'
import {
  isNotebookGenerationCellType,
  notebookCellFamily,
  type NotebookCellFamily,
} from './notebook-cell-types'
import { isPublishedPostCell } from './notebook-published-post'
import { nonBlankStringValue } from './value-decoders'

export interface NotebookRouteTag {
  address: string
  tokens: string[]
  type: NotebookCellType
  step?: string
}

export interface NotebookCellRouteTags {
  outgoing: NotebookRouteTag[]
  incoming: NotebookRouteTag[]
}

export interface NotebookRouteSegment {
  address: string
  slots: string[]
  family: NotebookCellFamily
}

export interface NotebookRouteBadge {
  segments: NotebookRouteSegment[]
  hidden: number
  tone: NotebookCellFamily | 'mixed'
  label: string
  step?: string
}

export type NotebookDerivedCell = Pick<NotebookCell, 'id' | 'type' | 'slot'>
  & Partial<Pick<NotebookCell, 'outputArtifactId' | 'inputs'>>

export interface NotebookDerivedParentLink<Cell extends NotebookDerivedCell = NotebookDerivedCell> {
  source: Cell
  target: Cell
  step: string | null
}

const listedAddressLimit = 3

const outgoingAddressLimit = 2

const derivedStepByOperation: Readonly<Record<string, string>> = {
  caption_video: 'Subtitles',
  render_captions: 'Subtitles',
  video_graphics: 'Graphics',
  render_graphics: 'Graphics',
  auto_edit: 'Edit',
  edit_video: 'Edit',
  render_auto_edit: 'Edit',
  remove_video_graphics: 'Clean OSG',
  goal_prepare: 'Clean OSG',
  duplicate_asset: 'Copy',
}

const derivedStepByTargetInput: Readonly<Record<string, string>> = {
  subtitles: 'Subtitles',
  graphics: 'Graphics',
  edit: 'Edit',
  cleanup: 'Clean OSG',
  copy: 'Copy',
}

export function notebookDerivedStepLabel(
  inputs: Record<string, unknown> | undefined,
  targetInputs?: readonly string[],
): string | null {
  const sourceOperation = nonBlankStringValue(inputs?.sourceOperation)
  if (sourceOperation && derivedStepByOperation[sourceOperation]) {
    return derivedStepByOperation[sourceOperation]
  }
  if (targetInputs) {
    for (const targetInput of targetInputs) {
      const step = derivedStepByTargetInput[targetInput]
      if (step) return step
    }
  }
  return null
}

function outputVersionIds(cell: NotebookDerivedCell): string[] {
  const versions = cell.inputs?.outputVersionArtifactIds
  return Array.isArray(versions)
    ? versions.filter((value): value is string => typeof value === 'string' && value.length > 0)
    : []
}

function derivedArtifactOwners<Cell extends NotebookDerivedCell>(
  cells: readonly Cell[],
): Map<string, Cell> {
  const owners = new Map<string, Cell>()
  for (const cell of cells) {
    if (cell.type === 'timeline' || cell.type === 'post' || isPublishedPostCell(cell)) continue
    const artifactId = nonBlankStringValue(cell.outputArtifactId)
    if (artifactId && !owners.has(artifactId)) owners.set(artifactId, cell)
  }
  for (const cell of cells) {
    if (cell.type === 'timeline' || cell.type === 'post' || isPublishedPostCell(cell)) continue
    for (const artifactId of outputVersionIds(cell)) {
      if (!owners.has(artifactId)) owners.set(artifactId, cell)
    }
  }
  return owners
}

function resolvedDerivedParent<Cell extends NotebookDerivedCell>(
  cell: Cell,
  cellsById: ReadonlyMap<string, Cell>,
  owners: ReadonlyMap<string, Cell>,
): Cell | null {
  if (cell.type === 'timeline' || cell.type === 'post' || isPublishedPostCell(cell)) return null
  const sourceCellId = nonBlankStringValue(cell.inputs?.sourceCellId)
  if (sourceCellId) {
    const byId = cellsById.get(sourceCellId)
    if (byId && byId.id !== cell.id && byId.type !== 'timeline') return byId
  }
  const sourceArtifactId = nonBlankStringValue(cell.inputs?.sourceArtifactId)
    ?? nonBlankStringValue(cell.inputs?.source_asset_id)
  if (!sourceArtifactId) return null
  const byArtifact = owners.get(sourceArtifactId)
  return byArtifact && byArtifact.id !== cell.id && byArtifact.type !== 'timeline'
    ? byArtifact
    : null
}

export function notebookDerivedParentLinks<Cell extends NotebookDerivedCell>(
  cells: readonly Cell[],
): Array<NotebookDerivedParentLink<Cell>> {
  const cellsById = new Map(cells.map((cell) => [cell.id, cell]))
  const owners = derivedArtifactOwners(cells)
  const links: Array<NotebookDerivedParentLink<Cell>> = []
  for (const cell of cells) {
    const source = resolvedDerivedParent(cell, cellsById, owners)
    if (!source) continue
    links.push({
      source,
      target: cell,
      step: notebookDerivedStepLabel(cell.inputs),
    })
  }
  return links
}

function edgeDerivedStep(
  edge: Pick<NotebookEdge, 'source' | 'target' | 'targetInput'>,
  target: NotebookCell,
  derivedParentByTarget: ReadonlyMap<string, NotebookDerivedParentLink<NotebookCell>>,
): string | null {
  const fromPort = derivedStepByTargetInput[edge.targetInput]
  if (fromPort) return fromPort
  const derived = derivedParentByTarget.get(target.id)
  if (derived && derived.source.id === edge.source && derived.step) return derived.step
  if (edge.targetInput === 'segment') return notebookDerivedStepLabel(target.inputs)
  return null
}

function inputTokensByTarget(
  document: NotebookDocument,
): Map<string, Map<string, string[]>> {
  const targetIds = new Set(document.edges.map((edge) => edge.target))
  return new Map(document.cells
    .filter((cell) => targetIds.has(cell.id) && isNotebookGenerationCellType(cell.type))
    .map((cell) => {
      const mentions = generationInputMentions(
        cell.id,
        document.cells,
        document.edges,
        nonBlankStringValue(cell.inputs?.generationMode) ?? undefined,
      )
      const tokensBySource = new Map<string, string[]>()
      for (const mention of mentions) {
        tokensBySource.set(mention.sourceCellId, [
          ...(tokensBySource.get(mention.sourceCellId) ?? []),
          mention.token,
        ])
      }
      return [cell.id, tokensBySource]
    }))
}

function appendRouteTag(
  tags: NotebookRouteTag[],
  link: NotebookRouteTag,
): NotebookRouteTag[] {
  const existing = tags.find((tag) => tag.address === link.address)
  if (!existing) {
    return [
      ...tags,
      {
        address: link.address,
        tokens: [...link.tokens],
        type: link.type,
        ...(link.step ? { step: link.step } : {}),
      },
    ]
  }
  return tags.map((tag) => tag === existing
    ? {
        ...tag,
        tokens: [...new Set([...tag.tokens, ...link.tokens])],
        ...(!tag.step && link.step ? { step: link.step } : {}),
      }
    : tag)
}

export function notebookCellRouteTags(
  document: NotebookDocument,
): Map<string, NotebookCellRouteTags> {
  const cellsById = new Map(document.cells.map((cell) => [cell.id, cell]))
  const tokensByTarget = inputTokensByTarget(document)
  const derivedLinks = notebookDerivedParentLinks(document.cells)
  const derivedByTarget = new Map(derivedLinks.map((link) => [link.target.id, link]))
  const linkedPairs = new Set<string>()
  const tags = new Map<string, NotebookCellRouteTags>()
  const tagsFor = (cellId: string) =>
    tags.get(cellId) ?? { outgoing: [], incoming: [] }
  const recordLink = (
    source: NotebookCell,
    target: NotebookCell,
    tokens: string[],
    step: string | null,
  ) => {
    const sourceTags = tagsFor(source.id)
    tags.set(source.id, {
      ...sourceTags,
      outgoing: appendRouteTag(sourceTags.outgoing, {
        address: notebookGridTag(target.slot),
        tokens,
        type: target.type,
        ...(step ? { step } : {}),
      }),
    })
    const targetTags = tagsFor(target.id)
    tags.set(target.id, {
      ...targetTags,
      incoming: appendRouteTag(targetTags.incoming, {
        address: notebookGridTag(source.slot),
        tokens,
        type: source.type,
        ...(step ? { step } : {}),
      }),
    })
  }
  for (const edge of document.edges) {
    const source = cellsById.get(edge.source)
    const target = cellsById.get(edge.target)
    if (!source || !target) continue
    linkedPairs.add(`${source.id}\u0000${target.id}`)
    const tokens = tokensByTarget.get(edge.target)?.get(edge.source) ?? []
    const step = tokens.length > 0 ? null : edgeDerivedStep(edge, target, derivedByTarget)
    recordLink(source, target, tokens, step)
  }
  for (const link of derivedLinks) {
    if (linkedPairs.has(`${link.source.id}\u0000${link.target.id}`)) continue
    linkedPairs.add(`${link.source.id}\u0000${link.target.id}`)
    recordLink(link.source, link.target, [], link.step)
  }
  return tags
}

function routeSegment(tag: NotebookRouteTag, showSlots: boolean): NotebookRouteSegment {
  return {
    address: tag.address.replace(/^@/u, ''),
    slots: showSlots ? [...tag.tokens] : [],
    family: notebookCellFamily(tag.type),
  }
}

function routeTone(
  segments: readonly NotebookRouteSegment[],
): NotebookCellFamily | 'mixed' {
  const [first, ...rest] = segments
  if (!first) return 'mixed'
  return rest.every((segment) => segment.family === first.family)
    ? first.family
    : 'mixed'
}

function listedRoutes(
  tags: readonly NotebookRouteTag[],
  describe: (tag: NotebookRouteTag) => string,
): string {
  const listed = tags.slice(0, listedAddressLimit).map(describe)
  const hidden = tags.length - listed.length
  return hidden > 0
    ? `${listed.join(', ')} and ${hidden} more`
    : listed.join(', ')
}

function routeBadge(
  tags: readonly NotebookRouteTag[],
  showSlots: boolean,
  label: string,
  limit: number,
): NotebookRouteBadge {
  const segments = tags
    .slice(0, limit)
    .map((tag) => routeSegment(tag, showSlots))
  return {
    segments,
    hidden: tags.length - segments.length,
    tone: routeTone(segments),
    label,
  }
}

function routeBadgeStep(tags: readonly NotebookRouteTag[]): string | undefined {
  const steps = [...new Set(tags.flatMap((tag) => (tag.step ? [tag.step] : [])))]
  return steps.length > 0 ? steps.join(', ') : undefined
}

export function notebookIncomingRouteBadge(
  tags: readonly NotebookRouteTag[],
): NotebookRouteBadge | null {
  if (tags.length === 0) return null
  const sources = listedRoutes(tags, (tag) => tag.tokens.length > 0
    ? `${tag.address} into ${tag.tokens.join(' and ')}`
    : tag.address)
  const step = routeBadgeStep(tags)
  const label = step ? `Fed by ${sources} · ${step}` : `Fed by ${sources}`
  const badge = routeBadge(tags, true, label, listedAddressLimit)
  return step ? { ...badge, step } : badge
}

function outgoingListedCount(count: number): number {
  return Math.min(count, outgoingAddressLimit)
}

export function notebookOutgoingRouteBadge(
  tags: readonly NotebookRouteTag[],
): NotebookRouteBadge | null {
  if (tags.length === 0) return null
  const single = tags.length === 1
  const targets = listedRoutes(tags, (tag) => single && tag.tokens.length > 0
    ? `${tag.address} as ${tag.tokens.join(' and ')}`
    : tag.address)
  return routeBadge(tags, false, `Feeds ${targets}`, outgoingListedCount(tags.length))
}
