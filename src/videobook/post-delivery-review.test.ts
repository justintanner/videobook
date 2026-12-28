import { describe, expect, it } from 'vitest'
import type { NotebookCell } from 'videobook-engine'
import type { PostView } from '../../server/src/posts/post-contract'
import {
  copyWithCaption,
  deliveredPostFromTool,
  latestPostForSource,
  postAwaitingLink,
  postDeliveryArgs,
  postDeliveryBadges,
  postDeliveryReceipt,
  postDeliveryStages,
  postDeliveryTitle,
  postDeliveryValidation,
  postDownloadBlocking,
  postDownloadFor,
  postFrozen,
  postLinkPrompt,
  postReviewDraftArgs,
  postTileMetrics,
  postTileNextStep,
  postTilePostedOn,
  postTileStatus,
  resolveDeliveryPost,
  resolveDeliverySource,
  type PostDeliveryReview,
} from './post-delivery-review'
import { copyCaption, editCopyVersion, initialCopyState } from './post-copy-review'

const OUTBOUND = { artifactId: 'out', filename: 'clip.mp4', caption: 'Draft caption', frozenAt: '2026-10-14T10:00:00.000Z', revision: 'r2', objectHash: 'h2' }

function postView(overrides: Partial<PostView['runtime']> = {}, frozen = true): PostView {
  return {
    id: '01a13a51-c60a-77de-9db7-699805479eab',
    notebookId: 'notebook-1',
    address: '@b1',
    label: 'Post · tiktok',
    definition: {
      version: 1,
      platform: 'tiktok',
      account: '',
      caption: 'Draft caption',
      credits: '',
      notes: '',
      createdAt: '2026-10-14T09:42:00.000Z',
      source: frozen
        ? { cellId: 'source-cell', artifactId: 'source-artifact', revision: 'r1', objectHash: 'h1', filename: 'clip.mp4', snapshotArtifactId: 'snapshot-artifact' }
        : null,
      lineage: [],
    },
    runtime: { status: 'draft', metrics: [], ...overrides },
  }
}

function review(overrides: Partial<PostDeliveryReview> = {}): PostDeliveryReview {
  return {
    bookId: 'book-1',
    notebookId: 'notebook-1',
    postId: postView().id,
    copy: initialCopyState(postView()),
    receipt: null,
    download: null,
    ...overrides,
  }
}

const cells = [{ id: postView().id, type: 'post', outputArtifactId: 'snapshot-artifact', slot: { row: 1, column: 0 } }] as unknown as NotebookCell[]

describe('post delivery review', () => {
  it('resolves a Post by address, cell id, resolved artifact id or selection, and nothing else', () => {
    const posts = [postView()]
    expect(resolveDeliveryPost(posts, cells, '@B1', null)?.id).toBe(posts[0]!.id)
    expect(resolveDeliveryPost(posts, cells, posts[0]!.id, null)?.id).toBe(posts[0]!.id)
    expect(resolveDeliveryPost(posts, cells, 'snapshot-artifact', null)?.id).toBe(posts[0]!.id)
    expect(resolveDeliveryPost(posts, cells, undefined, posts[0]!.id)?.id).toBe(posts[0]!.id)
    expect(resolveDeliveryPost(posts, cells, '@a3', posts[0]!.id)).toBeNull()
    expect(resolveDeliveryPost(posts, cells, undefined, 'other-cell')).toBeNull()
  })

  it('resolves a clip cell by address, cell id or artifact id and finds its newest Post', () => {
    const clips = [
      ...cells,
      { id: 'source-cell', type: 'video', outputArtifactId: 'source-artifact', slot: { row: 3, column: 1 } },
      { id: 'empty-cell', type: 'video', outputArtifactId: null, slot: { row: 3, column: 2 } },
    ] as unknown as NotebookCell[]
    expect(resolveDeliverySource(clips, '@D2')?.id).toBe('source-cell')
    expect(resolveDeliverySource(clips, 'source-cell')?.id).toBe('source-cell')
    expect(resolveDeliverySource(clips, 'source-artifact')?.id).toBe('source-cell')
    expect(resolveDeliverySource(clips, '@d3')).toBeNull()
    expect(resolveDeliverySource(clips, '@b1')).toBeNull()
    const older = postView()
    const newer = { ...postView(), id: 'newer-post', definition: { ...postView().definition, createdAt: '2026-10-15T09:42:00.000Z' } }
    expect(latestPostForSource([older, newer], 'source-cell')?.id).toBe('newer-post')
    expect(latestPostForSource([older, newer], 'other-cell')).toBeNull()
  })

  it('explains each reason a download is unavailable', () => {
    expect(postDeliveryValidation(null, review()).blocking).toBe('This Post is no longer on the canvas.')
    expect(postDeliveryValidation(postView({}, false), review()).blocking).toContain('has no saved source clip')
    expect(postDeliveryValidation(postView({ status: 'scheduled' }), review()).blocking).toContain('current publication')
    expect(postDeliveryValidation(postView(), review())).toEqual({ blocking: null, notice: null })
    expect(postDownloadBlocking(postView({}, false))).toContain('has no saved source clip')
    expect(postDownloadBlocking(postView())).toBeNull()
  })

  it('downloads in one call with the caption and platform only when they changed and are still editable', () => {
    expect(postDeliveryArgs(postView(), review())).toEqual({ book_id: 'book-1', to: 'download', post_cell_id: postView().id })
    const edited = { ...editCopyVersion(initialCopyState(postView()), { body: 'New', tags: ['rain'] }), platform: 'instagram' as const }
    expect(postDeliveryArgs(postView(), review({ copy: edited }))).toEqual({ book_id: 'book-1', to: 'download', post_cell_id: postView().id, platform: 'instagram', text: 'New\n\n#rain' })
    const frozen = postView({ outbound: OUTBOUND })
    expect(postDeliveryArgs(frozen, review({ copy: edited }))).toEqual({ book_id: 'book-1', to: 'download', post_cell_id: postView().id })
  })

  it('saves the reviewed caption and platform with the published link of a Post that skipped delivery', () => {
    expect(postReviewDraftArgs(postView(), review())).toEqual({})
    const edited = { ...editCopyVersion(initialCopyState(postView()), { body: 'New', tags: ['rain'] }), platform: 'instagram' as const }
    expect(postReviewDraftArgs(postView(), review({ copy: edited }))).toEqual({ platform: 'instagram', caption: 'New\n\n#rain' })
    expect(postReviewDraftArgs(postView({ outbound: OUTBOUND }), review({ copy: edited }))).toEqual({})
  })

  it('prefills a caption typed after /post unless the Post was already delivered', () => {
    expect(copyCaption(copyWithCaption(postView(), '  Skate day  '))).toBe('Skate day')
    expect(copyCaption(copyWithCaption(postView(), undefined))).toBe('Draft caption')
    expect(copyCaption(copyWithCaption(postView({ outbound: OUTBOUND }), 'Changed'))).toBe('Draft caption')
    expect(postFrozen(postView())).toBe(false)
    expect(postFrozen(postView({ outbound: OUTBOUND }))).toBe(true)
    expect(postFrozen(postView({ status: 'scheduled' }))).toBe(true)
  })

  it('builds download links for the frozen clip and reads them from the post result', () => {
    expect(postDownloadFor(postView(), { bookId: 'book-1', name: 'My Book' })).toBeNull()
    const links = postDownloadFor(postView({ outbound: OUTBOUND }), { bookId: 'book-1', name: 'My Book' })
    expect(links).toEqual({
      clip_url: '/files/book-1/out/clip.mp4?download=my-book-post-b1-479eab.mp4',
      caption_url: '/files/book-1/out/caption.txt?download=my-book-post-b1-479eab.txt',
      filename: 'my-book-post-b1-479eab.mp4',
      caption: 'Draft caption',
    })
    expect(deliveredPostFromTool({ post: postView(), download: links }).download).toEqual(links)
    expect(deliveredPostFromTool({ post: postView() }).download).toBeNull()
    expect(deliveredPostFromTool({ post: postView(), download: { clip_url: '/files/x' } }).download).toBeNull()
    expect(postDeliveryReceipt({ post: postView(), download: links })).toBe('Downloaded @b1 as my-book-post-b1-479eab.mp4')
    expect(postDeliveryReceipt({ post: postView(), download: null })).toBe('@b1 is ready to download')
    expect(postDeliveryBadges(postView())).toEqual([])
    expect(postDeliveryBadges(postView({ download: { completedAt: '2026-10-15T00:00:00.000Z' } }))).toEqual(['Downloaded'])
  })

  it('waits for the live analysis model and warns past the platform limit', () => {
    const drafting = { ...initialCopyState(postView()), drafting: { requestId: 'r', language: 'en' as const } }
    expect(postDeliveryValidation(postView(), review({ copy: drafting }), 'Neon 4').blocking).toBe('Neon 4 is writing the caption…')
    expect(postDeliveryValidation(postView(), review({ copy: drafting })).blocking).toBe('Writing the caption…')
    const long = editCopyVersion({ ...initialCopyState(postView()), platform: 'x' }, { body: 'a'.repeat(281) })
    expect(postDeliveryValidation(postView(), review({ copy: long }), 'Neon 4')).toEqual({ blocking: null, notice: "Over X's 280-character limit. Shorten it or regen with Neon 4." })
    expect(postDeliveryValidation(postView(), review({ copy: long }))).toEqual({ blocking: null, notice: "Over X's 280-character limit. Shorten it or regen." })
  })

  it('asks for the published link once a Post is downloaded and until it is linked', () => {
    const delivered = postView({ status: 'ready', download: { completedAt: '2026-10-15T00:00:00.000Z' } })
    expect(postAwaitingLink(postView())).toBe(false)
    expect(postAwaitingLink(delivered)).toBe(true)
    expect(postAwaitingLink(postView({ ...delivered.runtime, url: 'https://www.tiktok.com/@jtbkk/video/1', postedAt: '2026-10-15T01:00:00.000Z' }))).toBe(false)
    expect(postLinkPrompt(delivered)).toBe('Posted on TikTok? Paste the link')
    expect(postDeliveryTitle(postView(), review())).toBe('Download @b1 to upload to TikTok')
    expect(postDeliveryTitle(postView(), review({ copy: { ...review().copy, platform: 'other' } }))).toBe('Download @b1 to upload by hand')
    expect(postDeliveryTitle(postView({ outbound: OUTBOUND }), review({ copy: { ...review().copy, platform: 'x' } }))).toBe('Download @b1 to upload to TikTok')
    expect(postDeliveryTitle(null, review())).toBe('Download for manual upload')
    expect(postTileNextStep(postView())).toBe('Download or paste TikTok link')
    expect(postTileNextStep(delivered)).toBe('Paste TikTok link')
    expect(postTileStatus(postView())).toBe('draft')
    expect(postTileStatus(delivered)).toBe('needs_link')
  })

  it('tracks a Post from its caption through download to the published link', () => {
    const states = (post: PostView) => postDeliveryStages(post).map(stage => `${stage.label}:${stage.state}`)
    const delivered = { status: 'ready' as const, download: { completedAt: '2026-10-15T00:00:00.000Z' } }
    expect(states(postView())).toEqual(['Platform:done', 'Caption:current', 'Download:todo', 'Link:todo'])
    expect(states(postView(delivered))).toEqual(['Platform:done', 'Caption:done', 'Download:done', 'Link:current'])
    expect(states(postView({ ...delivered, url: 'https://www.tiktok.com/@jtbkk/video/1' }))).toEqual(['Platform:done', 'Caption:done', 'Download:done', 'Link:done'])
    expect(states(postView({ url: 'https://www.tiktok.com/@jtbkk/video/1' }))).toEqual(['Platform:done', 'Caption:done', 'Download:todo', 'Link:done'])
  })

  it('shows a posted tile with its date and latest results', () => {
    const posted = postView({ status: 'posted', url: 'https://www.tiktok.com/@jtbkk/video/1', postedAt: '2026-10-15T12:00:00.000Z' })
    expect(postTileNextStep(posted)).toBeNull()
    expect(postTileStatus(posted)).toBe('posted')
    expect(postTilePostedOn(posted)).toBe(new Date('2026-10-15T12:00:00.000Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))
    expect(postTileMetrics(posted)).toEqual([])
    const measured = postView({ ...posted.runtime, metrics: [{ observedAt: '2026-10-16T00:00:00.000Z', source: 'manual', values: { views: 12400, likes: 860, impressions: 99 } }] })
    expect(postTileMetrics(measured).map(metric => metric.label)).toEqual(['views', 'likes'])
    const impressionsOnly = postView({ ...posted.runtime, metrics: [{ observedAt: '2026-10-16T00:00:00.000Z', source: 'x', values: { impressions: 50, likes: null } }] })
    expect(postTileMetrics(impressionsOnly).map(metric => metric.label)).toEqual(['impressions'])
  })
})
