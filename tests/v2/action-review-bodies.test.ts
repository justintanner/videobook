import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { NotebookActionBody } from '../../src/components/videobook/confirm/bodies/NotebookActionBody'
import { RoutedBody } from '../../src/components/videobook/confirm/bodies/RoutedBody'
import { LocalCost, RoutedCost } from '../../src/components/videobook/confirm/bodies/RoutedSettings'
import { SplicePreview } from '../../src/components/videobook/SplicePreview'
import { routedActionReview } from '../../src/videobook/chat-action-review'
import { notebookFrameSeconds } from '../../src/videobook/notebook-action-preview'
import {
  promptSegments,
  routedReviewSections,
  routedSourceMedia,
  routedToolBadge,
  spendParts,
} from '../../src/videobook/routed-review-layout'
import type { SplicePreviewMatch } from '../../src/videobook/use-splice-preview'

const BODY_STYLES = [
  'src/components/videobook/confirm/bodies/RoutedBody.css',
  'src/components/videobook/confirm/bodies/SourceStage.css',
  'src/components/videobook/confirm/bodies/TranscribeBody.css',
  'src/components/videobook/confirm/bodies/NotebookActionBody.css',
  'src/components/videobook/SplicePreview.css',
] as const

function read(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
}

function rule(css: string, selector: string): string {
  const openAt = css.indexOf(`${selector} {`)
  expect(openAt, selector).toBeGreaterThan(-1)
  return css.slice(openAt, css.indexOf('}', openAt))
}

function mediaBlock(css: string, query: string): string {
  const openAt = css.indexOf(`@media ${query} {`)
  expect(openAt, query).toBeGreaterThan(-1)
  return css.slice(openAt, css.indexOf('\n}\n', openAt))
}

function rgb(hex: string): string {
  const value = hex.length === 4
    ? hex.slice(1).split('').map((digit) => digit + digit).join('')
    : hex.slice(1)
  return [0, 2, 4].map((at) => parseInt(value.slice(at, at + 2), 16)).join(',')
}

function paletteColors(): Set<string> {
  const palette = read('docs/palette.md').split('## Not in the palette')[0]
  const hexes = palette.match(/#[0-9a-f]{6}\b/giu) ?? []
  const rgbas = [...palette.matchAll(/rgba\((\d+),\s*(\d+),\s*(\d+)/gu)].map((match) => `${match[1]},${match[2]},${match[3]}`)
  return new Set([...hexes.map(rgb), ...rgbas, '0,0,0'])
}

function cssColors(css: string): string[] {
  const hexes = (css.match(/#[0-9a-f]{3,6}\b/giu) ?? []).map(rgb)
  const rgbas = [...css.matchAll(/rgba?\((\d+),\s*(\d+),\s*(\d+)/gu)].map((match) => `${match[1]},${match[2]},${match[3]}`)
  return [...hexes, ...rgbas]
}

const dub = routedActionReview({
  tool: 'dub_video',
  params: { asset_id: '@b8', language: ['Thai (Thailand)', 'Japanese'], quality: 'precision' },
  input: 'make a Thai and Japanese version of @b8',
  estimate: { usd: 1, warnings: ["fal 'fal-ai/heygen/v2/translate/precision': prices the source video's 42s across 2 languages at $0.10/s; HeyGen bills whole seconds of output video, which can differ from the source (more so with dynamic_duration), so this estimate is a lower bound"] },
})

const match: SplicePreviewMatch = {
  fps: 10,
  firstDuration: 3,
  secondDuration: 2,
  window: 2,
  windowStartFrame: 10,
  scores: [40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 9, 2, 3, 4, 5, 6, 7, 8, 1.5, 9],
}

function splice(props: Partial<Parameters<typeof SplicePreview>[0]> = {}): string {
  return renderToStaticMarkup(createElement(SplicePreview, {
    first: { address: '@b3', mediaUrl: '/files/b3.mp4', width: 1280, height: 720, duration: 3 },
    second: { address: '@b5', mediaUrl: '/files/b5.mp4', width: 1280, height: 720, duration: 2 },
    overlap: '0.2',
    busy: false,
    match,
    loading: false,
    error: null,
    onRetry: () => undefined,
    onOverlapChange: () => undefined,
    ...props,
  }))
}

describe('action review bodies', () => {
  it('takes every color from the palette', () => {
    const palette = paletteColors()
    for (const path of BODY_STYLES) {
      const offPalette = cssColors(read(path)).filter((color) => !palette.has(color))
      expect(offPalette, path).toEqual([])
    }
  })

  it('moves the routed, transcribe and notebook rules out of index.css', () => {
    const css = read('src/index.css')
    for (const selector of ['.confirm-routed {', '.confirm-routed-main', '.confirm-routed-with-preview', '.confirm-transcribe', '.confirm-plan', '.confirm-stages']) {
      expect(css, selector).not.toContain(selector)
    }
  })

  it('splits a routed review into what was asked, what will run and what it spends', () => {
    const sections = routedReviewSections(dub.settings)
    expect(sections.spend?.value).toBe('At least $1.00')
    expect(sections.pricing?.label).toBe('Pricing')
    expect(sections.settings.map((setting) => setting.label)).toEqual(['Source', 'Languages', 'Quality', 'Lip sync', 'Output'])
    expect(spendParts('At least $1.00')).toEqual({ qualifier: 'At least', amount: '$1.00' })
    expect(spendParts('$0.38')).toEqual({ qualifier: null, amount: '$0.38' })
    expect(spendParts('Unknown')).toEqual({ qualifier: null, amount: 'Unknown' })
    expect(promptSegments('dub @b8 into Thai')).toEqual([
      { text: 'dub ', mention: false },
      { text: '@b8', mention: true },
      { text: ' into Thai', mention: false },
    ])
    expect(routedToolBadge('dub_video')?.tone).toBe('audio')
    expect(routedToolBadge('splice_video')?.tone).toBe('video')
    expect(routedToolBadge('unknown_tool')).toBeNull()
  })

  it('finds the source media by artifact id or by grid address', () => {
    const candidates = [{ artifactId: 'vid-1', cellAddress: 'b8', type: 'video', mediaUrl: '/files/b8.mp4', thumbnailUrl: null, duration: 42 }]
    const expected = { address: '@b8', type: 'video', mediaUrl: '/files/b8.mp4', thumbnailUrl: null, duration: 42 }
    expect(routedSourceMedia('vid-1', candidates)).toEqual(expected)
    expect(routedSourceMedia('@B8', candidates)).toEqual(expected)
    expect(routedSourceMedia('@c1', candidates)).toBeNull()
    expect(routedSourceMedia({ $ref: { step_id: 'extract' } }, candidates)).toBeNull()
  })

  it('keeps a routed review without a prompt or a price to the settings column', () => {
    const generic = routedActionReview({ tool: 'download_video', params: { url: 'https://example.com/a.mp4', full: false }, input: '' })
    const html = renderToStaticMarkup(createElement(RoutedBody, { prompt: '', settings: generic.settings }))
    expect(html).toContain('data-columns="run"')
    expect(html).toContain('class="dock-setting-wide"')
    expect(html).not.toContain('aria-label="Request"')
    expect(html).not.toContain('aria-label="Spend"')
    const full = renderToStaticMarkup(createElement(RoutedBody, {
      prompt: '/splice @b3 @b5 0',
      settings: [],
      preview: createElement('section', { 'aria-label': 'Splice preview' }),
      previewLayout: 'full',
    }))
    expect(full).toContain('class="confirm-routed confirm-routed-full-preview"')
    expect(full).toContain('<p class="dock-prompt-echo">')
  })

  it('puts the estimate and the free local run in the footer cost slot', () => {
    const cost = renderToStaticMarkup(createElement(RoutedCost, { spend: routedReviewSections(dub.settings).spend! }))
    expect(cost).toBe('<span>At least</span> <strong class="confirm-routed-cost" data-tone="warning">$1.00</strong>')
    expect(renderToStaticMarkup(createElement(LocalCost))).toBe('<strong>Free</strong> <span>· local</span>')
  })

  it('sizes the transcribe controls, the routed prompt and the stage labels from the dock tokens', () => {
    const transcribe = read('src/components/videobook/confirm/bodies/TranscribeBody.css')
    expect(rule(transcribe, '.confirm-transcribe-pick')).toContain('height: var(--dock-control-h);')
    expect(rule(transcribe, '.confirm-transcribe-pick')).toContain('font-size: var(--dock-control-font);')
    expect(rule(transcribe, '.confirm-transcribe-code')).toContain('height: var(--dock-control-h);')
    expect(mediaBlock(transcribe, '(pointer: coarse)')).not.toMatch(/height: 44px/u)
    const routed = read('src/components/videobook/confirm/bodies/RoutedBody.css')
    expect(rule(routed, '.confirm-routed-prompt')).toContain('font-size: var(--dock-prose-font);')
    const notebook = read('src/components/videobook/confirm/bodies/NotebookActionBody.css')
    expect(rule(notebook, '.confirm-stages li > span')).toContain('font-size: var(--dock-label-font);')
    expect(rule(notebook, '.confirm-plan-reason')).toContain('font-size: var(--dock-prose-font);')
  })

  it('arranges the routed columns for desktop, iPad and iPhone', () => {
    const css = read('src/components/videobook/confirm/bodies/RoutedBody.css')
    expect(rule(css, ".confirm-routed[data-columns='ask run spend']")).toContain("grid-template-areas: 'ask run spend';")
    expect(rule(css, ".confirm-routed[data-columns='ask run spend']")).toContain('grid-template-columns: minmax(0, 500px) minmax(0, 1fr) minmax(0, 400px);')
    const tablet = mediaBlock(css, '(max-width: 1500px)')
    expect(tablet).toMatch(/grid-template-areas:\s*'ask run'\s*'ask spend';/u)
    const phone = mediaBlock(css, '(max-width: 600px)')
    expect(phone).toContain('grid-template-columns: 112px minmax(0, 1fr);')
    expect(rule(css, '.dock-settings.confirm-routed-settings dd')).toContain('white-space: normal;')
  })

  it('previews an extracted frame and lays out the source, the step and the result', () => {
    const html = renderToStaticMarkup(createElement(NotebookActionBody, {
      frameSeconds: 2.5,
      kindLabel: 'FRAME',
      local: true,
      reason: 'This request extracts a frame into a new image cell',
      result: 'New image cell',
      source: { address: '@b3', type: 'video', mediaUrl: '/files/b3.mp4', thumbnailUrl: null, duration: 8 },
      stageTitle: 'Extract frame at 2.5s',
    }))
    expect(html).toContain('aria-label="Frame preview"')
    expect(html).toContain('aria-label="@b3 at 0:02.50"')
    expect(html).toContain('--confirm-plan-at:31.25%')
    expect(html).toContain('<li data-role="source"><span>Source</span><strong>@b3 · video</strong><small>0:08 · untouched</small></li>')
    expect(html).toContain('<strong>Extract frame at 2.5s</strong><small>Free · runs on this computer</small>')
    expect(html).toContain('<li data-role="result"><span>Result</span><strong>New image cell</strong></li>')
    expect(html.match(/confirm-stages-arrow/gu)).toHaveLength(2)
  })

  it('shows a notebook edit as its one step without a preview', () => {
    const html = renderToStaticMarkup(createElement(NotebookActionBody, {
      kindLabel: 'NOTEBOOK',
      reason: 'This request moves a notebook cell to an empty square.',
      stageTitle: 'Move notebook cell',
    }))
    expect(html).toContain('<div class="confirm-plan">')
    expect(html).toContain('aria-label="Planned stages"')
    expect(html).toContain('<li data-role="step"><span>NOTEBOOK</span><strong>Move notebook cell</strong></li>')
    expect(html).not.toContain('confirm-stages-arrow')
    expect(html).not.toContain('Free')
  })

  it('finds where a first, timed or last frame sits', () => {
    expect(notebookFrameSeconds({ frameMode: 'first', sourceReference: 'b3' }, 8)).toBe(0)
    expect(notebookFrameSeconds({ frameMode: 'time', sourceReference: 'b3', timestampSeconds: 2.5 }, 8)).toBe(2.5)
    expect(notebookFrameSeconds({ frameMode: 'last', sourceReference: 'b3' }, 8)).toBeCloseTo(7.95)
    expect(notebookFrameSeconds({ frameMode: 'last', sourceReference: 'b3' }, null)).toBeNull()
  })

  it('steps the splice overlap a frame at a time beside a visible grip', () => {
    const html = splice()
    expect(html).toContain('aria-label="Less overlap"')
    expect(html).toContain('aria-label="More overlap"')
    expect(html).toContain('aria-label="Overlap seconds"')
    expect(html).toContain('class="splice-preview-curve-grip"')
    expect(html).toContain('last 2.00s of @b3')
    expect(html).toContain('<span class="splice-preview-label">Cut in @b3</span><strong class="splice-preview-cut-time">2.80s</strong>')
    expect(html).toContain('trims 0.20s · 4.80s total · difference 1.5 of 255')
    expect(html).toContain('@b3 · 2.80s</span>')
    expect(html).toContain('@b5 · 2.00s</span>')
    const css = read('src/components/videobook/SplicePreview.css')
    expect(rule(css, '.splice-preview-curve-grip')).toContain('width: var(--splice-grip-width);')
    expect(rule(css, '.splice-preview')).toContain('--splice-grip-width: 22px;')
    expect(mediaBlock(css, '(pointer: coarse)')).toContain('--splice-grip-width: 28px;')
  })

  it('keeps the splice scoring states', () => {
    expect(splice({ match: null, loading: true })).toContain('Scoring frames…')
    expect(splice({ match: null })).toContain('Frame scores unavailable')
    const failed = splice({ match: null, error: 'Failed to score splice frames: ffmpeg exited' })
    expect(failed).toContain('role="alert"')
    expect(failed).toContain('Retry')
  })
})
