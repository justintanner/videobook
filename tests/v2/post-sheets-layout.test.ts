import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { PostView } from '../../server/src/posts/post-contract'
import { PostDeliveryBody } from '../../src/components/videobook/confirm/bodies/PostDeliveryBody'
import { PostDeliveryProgress } from '../../src/components/videobook/confirm/bodies/PostDeliveryProgress'
import { PostToXBody, PostToXSummary } from '../../src/components/videobook/confirm/bodies/PostToXBody'
import type { PostDeliveryReview } from '../../src/videobook/post-delivery-review'
import type { AssetRecord } from '../../src/videobook/workspace-responses'
import { initialXPostThreadReview } from '../../src/videobook/x-post-thread'
import { initialXConnectionState } from '../../src/videobook/x-connection'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const deliveryCss = read('../../src/components/videobook/confirm/bodies/PostDeliveryBody.css')
const postCss = read('../../src/components/videobook/confirm/bodies/PostToXBody.css')
const indexCss = read('../../src/index.css')
const palette = read('../../docs/palette.md')
const ignore = () => undefined

function hexToRgb(hex: string): string {
  const value = hex.slice(1)
  const full = value.length === 3 ? [...value].map((digit) => digit + digit).join('') : value
  return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16)).join(',')
}

function paletteRgbs(): Set<string> {
  const hexes = [...palette.matchAll(/#[0-9a-f]{6}\b/giu)].map((match) => hexToRgb(match[0]))
  const rgbas = [...palette.matchAll(/rgba\((\d+), (\d+), (\d+)/gu)].map((match) => `${match[1]},${match[2]},${match[3]}`)
  return new Set([...hexes, ...rgbas, '0,0,0'])
}

function cssColors(css: string): string[] {
  const hexes = [...css.matchAll(/#[0-9a-f]{3,6}\b/giu)].map((match) => hexToRgb(match[0]))
  const rgbas = [...css.matchAll(/rgba?\((\d+), (\d+), (\d+)/gu)].map((match) => `${match[1]},${match[2]},${match[3]}`)
  return [...hexes, ...rgbas]
}

function selectors(css: string): string[] {
  return [...css.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/([^{}]+)\{/gu)].map((match) => match[1]!.trim())
}

function rule(css: string, selector: string): string {
  const openAt = css.indexOf(`\n${selector} {`)
  expect(openAt, selector).toBeGreaterThan(-1)
  return css.slice(openAt + 1, css.indexOf('\n}', openAt + 1))
}

const post: PostView = {
  id: '01a13a51-c60a-77de-9db7-699805479eab',
  notebookId: 'notebook-1',
  address: '@c1',
  label: 'Post · tiktok',
  definition: {
    version: 1,
    platform: 'tiktok',
    account: '',
    caption: 'It only rains when you forget the umbrella.',
    credits: '',
    notes: '',
    createdAt: '2026-12-04T09:42:00.000Z',
    source: { cellId: 'source-cell', artifactId: 'source-artifact', revision: 'r1', objectHash: 'h1', filename: 'clip.mp4', snapshotArtifactId: 'snapshot-artifact' },
    lineage: [],
  },
  runtime: { status: 'draft', metrics: [] },
}

const asset = {
  id: 'snapshot-artifact',
  artifactId: 'snapshot-artifact',
  label: 'Umbrella cold open',
  type: 'video',
  mediaUrl: '/files/clip.mp4',
  thumbnailUrl: '/files/clip.jpg',
  width: 96,
  height: 160,
  duration: 3,
} as AssetRecord

const review: PostDeliveryReview = {
  bookId: 'book-1',
  notebookId: 'notebook-1',
  postId: post.id,
  entry: 'icloud',
  destination: 'icloud',
  pinnedDestination: false,
  copy: {
    language: 'en',
    platform: 'tiktok',
    tracks: { en: { versions: [{ body: 'It only rains when you forget the umbrella.', tags: ['fyp', 'bkk'], origin: 'auto', instruction: null }], index: 0 } },
    prompt: '',
    drafting: null,
    error: null,
  },
  icloud: { available: true, root: '/tmp/Videobook', shared: true, role: 'owner', reason: null },
  receipt: null,
  sync: null,
  download: null,
}

function deliveryBody(
  overrides: Partial<PostDeliveryReview> = {},
  view: PostView = post,
  copyModel: { label?: string | null; provider?: string | null } = { label: 'Neon 4', provider: 'Google AI Studio' },
): string {
  return renderToStaticMarkup(createElement(PostDeliveryBody, {
    post: view,
    asset,
    review: { ...review, ...overrides },
    copyModelLabel: copyModel.label,
    copyModelProvider: copyModel.provider,
    busy: false,
    downloadingClip: false,
    downloadBlocked: null,
    onCopyChange: ignore,
    onLanguage: ignore,
    onRegen: ignore,
    onDestination: ignore,
    onPostToX: ignore,
    onCopyCaption: async () => true,
    onDownloadClip: ignore,
    onOpenPost: ignore,
    onLink: async () => undefined,
  }))
}

function inOrder(html: string, parts: string[]): void {
  const positions = parts.map((part) => {
    const at = html.indexOf(part)
    expect(at, part).toBeGreaterThan(-1)
    return at
  })
  expect(positions).toEqual([...positions].sort((left, right) => left - right))
}

describe('Post to X sheet layout', () => {
  const thread = initialXPostThreadReview({
    steps: [{
      id: 'generation',
      prompt: 'A hooded figure on a rooftop',
      model: { label: 'Seedance 2.5', provider: 'Kie' },
      images: [{ assetId: 'image-1', label: '@b2', mediaUrl: '/files/b2.png', thumbnailUrl: null }],
    }],
    credits: [{ id: 'source', label: 'Source', url: 'https://x.com/source/status/123', xHandle: 'source' }],
  }, 25_000)
  const connection = {
    ...initialXConnectionState,
    status: {
      connected: true,
      pending: false,
      hasCredentials: true,
      error: null,
      expiresAt: '2099-01-01T00:00:00.000Z',
      account: { username: 'longposter', subscriptionType: 'Premium' },
      postMaxCharacters: 25_000,
    },
  }
  const html = renderToStaticMarkup(createElement(PostToXBody, {
    asset: { type: 'video', mediaUrl: '/files/b5.mp4', thumbnailUrl: null, duration: 8 },
    busy: false,
    connection,
    draft: { postText: 'The final cut is ready.', scheduledFor: null, orientation: 'portrait', followups: [] },
    onChange: ignore,
    onDestination: ignore,
    prompt: 'post @b5 to X',
    sourceLabel: '@b5',
    threadReview: thread,
  }))

  it('sends to X first and offers the other destinations as rows that leave the sheet', () => {
    inOrder(html, [
      'aria-label="Destination"',
      '<button type="button" aria-pressed="true"><b class="confirm-post-destination-mark" aria-hidden="true">X</b>X<small aria-hidden="true">@longposter</small></button>',
      'aria-pressed="false">iCloud · iPhone<svg',
      'aria-pressed="false">Download<svg',
    ])
    expect(html).not.toContain('confirm-routed')
    expect(html).not.toContain('aria-label="Action settings"')
  })

  it('picks publish timing and orientation from segmented controls', () => {
    expect(html).toContain('<fieldset class="dock-segmented" aria-label="Publish timing"><button type="button" aria-pressed="true">Now</button><button type="button" aria-pressed="false">Schedule</button></fieldset>')
    expect(html).toContain('aria-label="Video orientation"><button type="button" aria-pressed="false">Keep source</button><button type="button" aria-pressed="true">Portrait</button>')
  })

  it('previews the post under the account and numbers the thread replies', () => {
    inOrder(html, ['>longposter</strong>', '@longposter · now', 'id="x-post-title"', '<video'])
    expect(html).toContain('<label class="sr-only" for="x-post-title">Title</label>')
    expect(html).toContain('type="checkbox" role="switch" checked=""')
    inOrder(html, ['<span>Reply 1 ·</span><label for="x-post-thread-prompt-0">Prompt</label>', '<span>Reply 2 ·</span><label for="x-post-thread-credits">Credits</label>'])
    expect(renderToStaticMarkup(createElement(PostToXSummary, {
      asset: { type: 'video', mediaUrl: '/files/b5.mp4', thumbnailUrl: null, duration: 8 },
      threadReview: thread,
    }))).toBe('<span class="confirm-post-summary">1 post + 2 replies · video 0:08</span>')
  })

  it('lays out three columns on a desktop, two on an iPad and one on a phone', () => {
    expect(postCss).toMatch(/@container confirm-post \(min-width: 1400px\) \{\s*\.confirm-post-layout \{\s*grid-template-columns: 300px minmax\(0, 1fr\) 460px;/u)
    expect(postCss).toMatch(/@container confirm-post \(min-width: 700px\) \{\s*\.confirm-post-layout \{\s*min-height: 100%;\s*grid-template-columns: minmax\(0, 1fr\) minmax\(340px, 470px\);/u)
    expect(postCss).toMatch(/\.confirm-post-layout \{\s*display: grid;\s*grid-template-columns: minmax\(0, 1fr\);/u)
  })
})

describe('Post delivery sheet layout', () => {
  it('numbers the clip, caption and delivery columns and keeps every control', () => {
    const html = deliveryBody()
    inOrder(html, [
      'aria-label="Clip @c1"',
      '01 · Clip',
      'aria-label="Post copy"',
      '02 · <label for="post-delivery-caption">Caption</label>',
      'aria-label="Platform"',
      'aria-label="Caption language"',
      'id="post-delivery-caption"',
      'Copy caption',
      '<label for="post-delivery-tag">Tags</label>',
      '2 of 5 recommended',
      '<label class="sr-only" for="post-delivery-rewrite">Regen with Neon 4</label>',
      'aria-label="Delivery"',
      '03 · Deliver',
    ])
    expect(html).toContain('Tell Neon 4 how to rewrite')
    expect(html).toContain('Google AI Studio · video analysis + your note')
    expect(html).toContain('Drafted by Neon 4 from the video analysis · English')
    expect(html).not.toContain('Astra')
    expect(html).toContain('Download clip')
    expect(html).toContain('Appears on iPhone in Files › Shared › Videobook, named by date and time so the newest sorts last.')
    expect(html).not.toContain('post-delivery-folder')
    expect(html).toContain('04 · Posted on TikTok? Paste the link')
  })

  it('names the X destination so it is not confused with the X caption platform', () => {
    const html = deliveryBody()
    expect(html.match(/>X<\/button>/gu)).toHaveLength(1)
    expect(html).toContain('class="post-delivery-destination-x" aria-pressed="false">Post to X<svg')
  })

  it('asks for the published link once the clip has been delivered', () => {
    const delivered = { ...post, runtime: { ...post.runtime, icloud: { completedAt: '2026-12-04T10:00:00.000Z' } } }
    const html = deliveryBody({}, delivered)
    expect(html).toContain('aria-label="Published link"')
    expect(html).toContain('04 · Link')
    expect(html).not.toContain('<details class="post-delivery-link-details">')
    const progress = renderToStaticMarkup(createElement(PostDeliveryProgress, { post: delivered }))
    expect(progress).toContain('<ol class="post-delivery-progress" aria-label="Post progress">')
    expect(progress).toContain('<li class="post-delivery-progress-current" aria-current="step"><span class="post-delivery-progress-mark" aria-hidden="true"></span>Link</li>')
  })

  it('lays out three columns until a phone stacks them', () => {
    expect(deliveryCss).toMatch(/@container post-delivery \(min-width: 1300px\) \{\s*\.post-delivery-layout \{\s*grid-template-columns: 260px minmax\(0, 1fr\) 400px;/u)
    expect(deliveryCss).toMatch(/@container post-delivery \(min-width: 760px\) \{\s*\.post-delivery-layout \{\s*min-height: 100%;\s*grid-template-columns: 220px minmax\(0, 1fr\) 340px;/u)
    expect(deliveryCss).toMatch(/@container post-delivery \(max-width: 759\.98px\) \{\s*\.post-delivery-clip \{\s*display: grid;\s*grid-template-columns: 96px minmax\(0, 1fr\);/u)
  })
})

describe('post sheet styles', () => {
  it('leave the shared header, footer and buttons to the shell', () => {
    for (const selector of [...selectors(deliveryCss), ...selectors(postCss)]) {
      expect(selector).not.toMatch(/\.confirm-sheet-(head|actions|apply|foot|status|body)\b|(^|[\s,>])\.section-label\b/u)
    }
    expect(deliveryCss).not.toContain('Rajdhani')
    expect(deliveryCss).not.toContain('font-family: var(')
  })

  it('take every color from the palette', () => {
    const allowed = paletteRgbs()
    expect(cssColors(deliveryCss).filter((rgb) => !allowed.has(rgb))).toEqual([])
    expect(cssColors(postCss).filter((rgb) => !allowed.has(rgb))).toEqual([])
  })

  it('keep text at 11px or larger', () => {
    const sizes = [...`${deliveryCss}${postCss}`.matchAll(/font-size: (\d+)px/gu)].map((match) => Number(match[1]))
    expect(sizes.length).toBeGreaterThan(0)
    expect(sizes.filter((size) => size < 11)).toEqual([])
  })

  it('size buttons, fields and segmented rows from the dock tokens instead of fixed heights', () => {
    for (const selector of ['.post-delivery-destinations > button', '.post-delivery-downloads > a', '.post-delivery-link > button', '.post-delivery-link-details > summary']) {
      expect(rule(deliveryCss, selector), selector).toContain('min-height: var(--dock-control-h);')
    }
    expect(rule(postCss, '.confirm-post-destination-list')).toContain('height: var(--dock-control-h);')
    expect(rule(postCss, '.confirm-post-connection button')).toContain('min-height: var(--dock-control-h);')
    expect(rule(deliveryCss, '.post-delivery-versions > button')).toContain('width: var(--dock-control-compact-h);')
    expect(`${deliveryCss}${postCss}`).not.toMatch(/min-height: (40|44|48)px/u)
    expect(deliveryCss).not.toContain('.post-delivery-folder')
    expect(postCss).not.toContain(".confirm-post-thread-toggle input[type='checkbox']")
  })

  it('write captions and post text in the sans prose face at the prose size', () => {
    for (const [css, selector] of [
      [deliveryCss, '.confirm-sheet .post-delivery-caption-card textarea'],
      [postCss, '.confirm-sheet .confirm-post-text textarea'],
      [postCss, '.confirm-sheet .confirm-post-reply textarea'],
    ] as const) {
      expect(rule(css, selector), selector).toContain("font-family: 'Videobook Tile Sans', system-ui, sans-serif;")
      expect(rule(css, selector), selector).toContain('font-size: var(--dock-prose-font);')
    }
  })

  it('no longer style Post to X from the shared stylesheet', () => {
    expect(indexCss).not.toMatch(/\.confirm-post\b|\.x-post-/u)
  })
})
