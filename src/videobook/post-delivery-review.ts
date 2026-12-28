import type { NotebookCell } from 'videobook-engine'
import { notebookGridAddress } from 'videobook-engine/notebook-grid'
import type { PostView } from '../../server/src/posts/post-contract'
import { postDownloadLinks, type PostDownload } from '../../server/src/posts/post-file-names'
import type { ConfirmValidation } from './confirm-validation'
import { captionLanguage, copyCaption, copyLimitNotice, editCopyVersion, initialCopyState, type PostCopyState } from './post-copy-review'
import { PLATFORM_NAMES } from '../../server/src/posts/post-copy-format'

export type PostDeliveryReview = {
  bookId: string
  notebookId: string
  postId: string
  copy: PostCopyState
  receipt: string | null
  download: PostDownload | null
}

export type DeliveredPost = {
  post: PostView
  download: PostDownload | null
}

const BLOCKING_STATUSES: ReadonlySet<PostView['runtime']['status']> = new Set(['posting', 'needs_reconciliation', 'scheduled'])
export const POST_CAPTION_LIMIT = 25_000

function matchesPost(post: PostView, cells: readonly NotebookCell[], reference: string): boolean {
  const normalized = reference.replace(/^@/u, '').toLowerCase()
  if (post.id.toLowerCase() === normalized) return true
  if (post.address.replace(/^@/u, '').toLowerCase() === normalized) return true
  const cell = cells.find(item => item.id === post.id)
  const artifacts = [cell?.outputArtifactId, post.definition.source?.snapshotArtifactId, post.runtime.outbound?.artifactId]
  return artifacts.some(id => id?.toLowerCase() === normalized)
}

export function resolveDeliveryPost(
  posts: readonly PostView[],
  cells: readonly NotebookCell[],
  reference: string | undefined,
  selectedCellId: string | null,
): PostView | null {
  const trimmed = reference?.trim()
  if (trimmed) return posts.find(post => matchesPost(post, cells, trimmed)) ?? null
  return posts.find(post => post.id === selectedCellId) ?? null
}

const DELIVERABLE_SOURCE_TYPES: ReadonlySet<string> = new Set(['image', 'video', 'generate_image', 'generate_video', 'concat', 'splice', 'split_video'])

export function resolveDeliverySource(cells: readonly NotebookCell[], reference: string): NotebookCell | null {
  const normalized = reference.trim().replace(/^@/u, '').toLowerCase()
  return cells.find(cell => cell.type !== 'post'
    && Boolean(cell.outputArtifactId)
    && DELIVERABLE_SOURCE_TYPES.has(cell.type)
    && [cell.id, cell.outputArtifactId, notebookGridAddress(cell.slot)].some(id => id?.toLowerCase() === normalized)) ?? null
}

export function latestPostForSource(posts: readonly PostView[], sourceCellId: string): PostView | null {
  return posts
    .filter(post => post.definition.source?.cellId === sourceCellId)
    .reduce<PostView | null>((latest, post) => !latest || post.definition.createdAt > latest.definition.createdAt ? post : latest, null)
}

export function postDownloadFor(post: PostView, book: { bookId: string; name: string }): PostDownload | null {
  return post.runtime.outbound ? postDownloadLinks(book, post, post.runtime.outbound) : null
}

export function deliveryCaptionLocked(post: PostView): boolean {
  return Boolean(post.runtime.outbound)
}

export function postFrozen(post: PostView): boolean {
  return Boolean(post.runtime.outbound || post.runtime.url || post.runtime.status === 'scheduled')
}

export function copyWithCaption(post: PostView, caption: string | undefined): PostCopyState {
  const copy = initialCopyState(post)
  const text = caption?.trim()
  if (!text || deliveryCaptionLocked(post)) return copy
  return editCopyVersion({ ...copy, language: captionLanguage(text) }, { body: text })
}

export function postDownloadBlocking(post: PostView | null, caption?: string): string | null {
  if (!post) return 'This Post is no longer on the canvas.'
  if (!post.definition.source?.snapshotArtifactId) return `${post.address} has no saved source clip. Choose one in the Post panel.`
  if (BLOCKING_STATUSES.has(post.runtime.status)) return `Resolve or cancel ${post.address}'s current publication first.`
  if ((caption ?? post.definition.caption).length > POST_CAPTION_LIMIT) return `Shorten the caption to ${POST_CAPTION_LIMIT.toLocaleString()} characters.`
  return null
}

function copyBlocking(post: PostView | null, review: PostDeliveryReview, modelLabel?: string | null): string | null {
  if (!post || deliveryCaptionLocked(post)) return null
  if (review.copy.drafting) {
    const model = modelLabel?.trim()
    return model ? `${model} is writing the caption…` : 'Writing the caption…'
  }
  return null
}

function copyNotice(post: PostView | null, review: PostDeliveryReview, modelLabel?: string | null): string | null {
  return post && !deliveryCaptionLocked(post) ? copyLimitNotice(review.copy, modelLabel) : null
}

export function postDeliveryValidation(post: PostView | null, review: PostDeliveryReview, modelLabel?: string | null): ConfirmValidation {
  const blocking = postDownloadBlocking(post, copyCaption(review.copy)) ?? copyBlocking(post, review, modelLabel)
  return { blocking, notice: blocking ? null : copyNotice(post, review, modelLabel) }
}

export function postReviewDraftArgs(post: PostView, review: PostDeliveryReview): Record<string, unknown> {
  if (deliveryCaptionLocked(post)) return {}
  const caption = copyCaption(review.copy)
  return {
    ...(review.copy.platform !== post.definition.platform ? { platform: review.copy.platform } : {}),
    ...(caption !== post.definition.caption ? { caption } : {}),
  }
}

export function postDeliveryArgs(post: PostView, review: PostDeliveryReview): Record<string, unknown> {
  const { caption, ...draft } = postReviewDraftArgs(post, review)
  return {
    book_id: review.bookId,
    to: 'download',
    post_cell_id: post.id,
    ...draft,
    ...(caption === undefined ? {} : { text: caption }),
  }
}

function stringField(value: Record<string, unknown>, name: string): string | null {
  return typeof value[name] === 'string' ? value[name] : null
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function downloadFromTool(value: unknown): PostDownload | null {
  const download = record(value)
  const clipUrl = stringField(download, 'clip_url')
  const captionUrl = stringField(download, 'caption_url')
  const filename = stringField(download, 'filename')
  if (!clipUrl || !captionUrl || !filename) return null
  return { clip_url: clipUrl, caption_url: captionUrl, filename, caption: stringField(download, 'caption') ?? '' }
}

export function deliveredPostFromTool(value: unknown): DeliveredPost {
  const result = record(value)
  return { post: result.post as PostView, download: downloadFromTool(result.download) }
}

export function postDeliveryBadges(post: PostView): Array<'Downloaded'> {
  return post.runtime.download?.completedAt ? ['Downloaded'] : []
}

export function postAwaitingLink(post: PostView): boolean {
  return !post.runtime.url && postDeliveryBadges(post).length > 0
}

export type PostStageId = 'platform' | 'caption' | 'deliver' | 'link'

export type PostStageState = 'done' | 'current' | 'todo'

export type PostStage = { id: PostStageId; label: string; state: PostStageState }

export function postDeliveryStages(post: PostView): PostStage[] {
  const delivered = postDeliveryBadges(post).length > 0
  const linked = Boolean(post.runtime.url)
  return [
    { id: 'platform', label: 'Platform', state: 'done' },
    { id: 'caption', label: 'Caption', state: delivered || linked ? 'done' : 'current' },
    { id: 'deliver', label: 'Download', state: delivered ? 'done' : 'todo' },
    { id: 'link', label: 'Link', state: linked ? 'done' : delivered ? 'current' : 'todo' },
  ]
}

export function postLinkPrompt(post: PostView): string {
  const platform = post.definition.platform
  return platform === 'other' ? 'Posted it? Paste the link' : `Posted on ${PLATFORM_NAMES[platform]}? Paste the link`
}

export function postDeliveryTitle(post: PostView | null, review: PostDeliveryReview): string {
  if (!post) return 'Download for manual upload'
  const platform = deliveryCaptionLocked(post) ? post.definition.platform : review.copy.platform
  const name = platform === 'other' ? null : PLATFORM_NAMES[platform]
  return `Download ${post.address} to upload${name ? ` to ${name}` : ' by hand'}`
}

export type PostTileMetric = { label: 'views' | 'impressions' | 'likes'; value: string }

export function postPlatformName(post: PostView): string {
  return PLATFORM_NAMES[post.definition.platform]
}

export function postTileStatus(post: PostView): string {
  return postAwaitingLink(post) ? 'needs_link' : post.runtime.status
}

export function postTileNextStep(post: PostView): string | null {
  if (post.runtime.postedAt || post.runtime.url) return null
  if (postAwaitingLink(post)) return post.definition.platform === 'other' ? 'Paste the published link' : `Paste ${postPlatformName(post)} link`
  return post.definition.platform === 'other' ? 'Download or paste link' : `Download or paste ${postPlatformName(post)} link`
}

export function postTilePostedOn(post: PostView): string | null {
  if (!post.runtime.postedAt) return null
  return new Date(post.runtime.postedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function postTileMetrics(post: PostView): PostTileMetric[] {
  const values = post.runtime.metrics.at(-1)?.values
  if (!values) return []
  const reach: PostTileMetric['label'] = values.views != null ? 'views' : 'impressions'
  return ([reach, 'likes'] as const)
    .filter(label => values[label] != null)
    .map(label => ({ label, value: compactCount(values[label]!) }))
}

function compactCount(value: number): string {
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
}

export function postDeliveryReceipt(delivered: DeliveredPost): string {
  const { post, download } = delivered
  return download ? `Downloaded ${post.address} as ${download.filename}` : `${post.address} is ready to download`
}
