import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  MediaLibraryPanel,
  type MediaLibraryKind,
  type MediaLibraryPanelState,
} from '@/components/videobook/MediaLibraryPanel'
import type { LibraryAssetRecord } from '@/videobook/workspace-responses'

function read(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8')
}

const panelCss = read('../../src/components/videobook/MediaLibraryPanel.css')
const indexCss = read('../../src/index.css')
const palette = read('../../docs/palette.md')
const ignore = () => undefined

const asset: LibraryAssetRecord = {
  id: 'asset-1',
  artifactId: 'artifact-1',
  label: 'Rooftop turn',
  objectHash: null,
  type: 'video',
  createdAt: '2026-12-01T00:00:00.000Z',
  mediaUrl: '/files/book-2/artifact-1/original.mp4',
  thumbnailUrl: '/files/book-2/artifact-1/thumb.jpg',
  status: 'ready',
  origin: null,
  prompt: null,
  width: 1920,
  height: 1080,
  duration: 8,
  fps: 24,
  waveform: null,
  audioInfo: null,
  analysisInfo: null,
  transcript: null,
  visionAnalysis: null,
  tags: {
    effective: [{ facet: 'places', key: 'rooftop', label: 'rooftop', origin: 'manual', entityId: null }],
    manual: [],
    automatic: [],
    dismissed: [],
    analysis: null,
    fingerprint: 'f',
  },
  errorMessage: null,
  owningBookId: 'book-2',
  owningBookName: 'night-drive',
  lastUsedAt: null,
}

function state(overrides: Partial<MediaLibraryPanelState> = {}): MediaLibraryPanelState {
  return {
    unindexedVisualAssets: 0,
    preparingIndex: false,
    cellId: null,
    query: '',
    draftQuery: '',
    assets: [asset],
    page: { offset: 0, limit: 24, total: 312, hasMore: true },
    booksWithErrors: [],
    loading: false,
    loadingMore: false,
    error: null,
    activeArtifactId: null,
    tagFilters: [],
    tagSuggestions: [],
    mode: 'text',
    reference: null,
    referenceStartSeconds: '',
    referenceDurationSeconds: '',
    preparingReference: false,
    uploading: false,
    ...overrides,
  }
}

function panel(overrides: Partial<MediaLibraryPanelState> = {}, kind: MediaLibraryKind = 'all'): string {
  return renderToStaticMarkup(createElement(MediaLibraryPanel, {
    disabled: false,
    state: state(overrides),
    kind,
    accept: 'image/*,video/*',
    targetBookId: 'book-1',
    onClose: ignore,
    onMode: ignore,
    onDraftQuery: ignore,
    onSearch: ignore,
    onLoadMore: ignore,
    onAttach: ignore,
    onUpload: ignore,
    onReferenceFile: ignore,
    onClearReference: ignore,
    onReferenceStart: ignore,
    onReferenceDuration: ignore,
    onSimilar: ignore,
    onRepairIndexes: ignore,
    onToggleTagFilter: ignore,
    onClearTagFilters: ignore,
    onTagQuery: ignore,
  }))
}

function rule(source: string, selector: string): string {
  const text = `\n\n${source}`
  const openAt = text.indexOf(`\n\n${selector} {`)
  expect(openAt, selector).toBeGreaterThan(-1)
  return text.slice(openAt + 2, text.indexOf('\n}', openAt + 2))
}

function mediaBlock(source: string, query: string): string {
  const blocks = source.split(`@media ${query} {`).slice(1)
  expect(blocks.length, query).toBeGreaterThan(0)
  return blocks.map((block) => block.slice(0, block.indexOf('\n}\n'))).join('\n')
}

function inOrder(html: string, parts: string[]): void {
  const positions = parts.map((part) => {
    const at = html.indexOf(part)
    expect(at, part).toBeGreaterThan(-1)
    return at
  })
  expect(positions).toEqual([...positions].sort((a, b) => a - b))
}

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

describe('media library panel layout', () => {
  it('lays the toolbar out as search, mode switch, tags and Upload on the dock vocabulary', () => {
    const html = panel()
    inOrder(html, [
      '<form class="media-library-search" role="search">',
      'aria-label="Search library"',
      'class="dock-segmented media-library-modes" role="tablist" aria-label="Search mode"',
      'class="dock-button media-library-tags-toggle" aria-expanded="false"',
      'class="media-library-tag-row"',
      'aria-label="Filter by tag"',
      'class="dock-button media-library-upload"',
    ])
    expect(html).toContain('placeholder="Search media in every book"')
    const tabs = [...html.matchAll(/role="tab" aria-selected="(true|false)"[^>]*>([^<]+)<\/button>/gu)]
      .map((match) => [match[2], match[1]])
    expect(tabs).toEqual([['Text', 'true'], ['Like an image', 'false'], ['Like a video', 'false']])
    const toggle = /aria-controls="([^"]+)"/u.exec(html)?.[1]
    expect(html).toContain(`id="${toggle}" class="media-library-tag-row"`)
  })

  it('drops the mode switch for audio and keeps the reverse note in place of the field', () => {
    expect(panel({}, 'audio')).not.toContain('role="tablist"')
    const reverse = panel({ mode: 'image-reverse' })
    expect(reverse).toContain('class="media-library-search media-library-search-reverse"')
    expect(reverse).toContain('Reverse search across every book')
    expect(reverse).toContain('role="tab" aria-selected="true">Like an image</button>')
  })

  it('shows active tag filters as removable chips inside the field, with Clear tags beside it', () => {
    const html = panel({ tagFilters: [{ facet: 'places', key: 'night', label: 'night' }] })
    inOrder(html, [
      'class="media-library-tag-filters"',
      'class="dock-chip media-library-tag-filter" aria-label="Remove tag filter night"',
      'class="media-library-tag-input"',
      'class="dock-button-quiet media-library-tag-clear"',
    ])
    expect(html).toContain('<span class="media-library-tags-count">1</span>')
  })

  it('draws a tile with its medium badge, hover actions and the Use target', () => {
    const html = panel({ assets: [{ ...asset, lastUsedAt: new Date(Date.now() - 5 * 60_000).toISOString() }] })
    inOrder(html, [
      'class="media-library-asset-badge media-library-asset-badge-video"',
      'class="media-library-asset-used">Used 5m ago<',
      'class="asset-tag-summary"',
      'class="media-library-asset-aspect">16:9<',
      'class="media-library-asset-similar"',
      '<span class="media-library-asset-similar-label">Similar</span>',
      'class="media-library-asset-use-hint" aria-hidden="true">Use<',
      '<small>from night-drive</small>',
      'aria-label="Use Rooftop turn from night-drive"',
    ])
  })

  it('puts the result line and Load more in a dock footer', () => {
    const html = panel()
    const footer = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'))
    expect(footer).toContain('class="dock-footer media-library-footer"')
    expect(footer).toContain('<strong>Recently used</strong> <span>· 1 of 312 media</span>')
    expect(footer).toContain('class="dock-button-quiet media-library-load-more"')
    expect(footer).toContain('Load more')
  })

  it('shows errors and warnings as notices, the index repair with its button', () => {
    const html = panel({ error: 'The library is offline', unindexedVisualAssets: 3, booksWithErrors: [{ bookId: 'b', message: 'x' }] })
    expect(html).toContain('class="media-library-notice media-library-error" role="alert"')
    expect(html).toContain('<span>The library is offline</span>')
    inOrder(html, [
      'class="media-library-notice media-library-warning" role="status"',
      '3 media assets are missing from Similar search.',
      'class="dock-button-quiet"',
      'Index missing media',
      '1 book could not be searched.',
    ])
    expect(rule(panelCss, '.media-library-error')).toContain('color: #f5a3a3;')
    expect(rule(panelCss, '.media-library-warning')).toContain('color: #f7cb6e;')
  })

  it('puts the reverse search reference on the vocabulary, with sized range fields', () => {
    const html = panel({
      mode: 'video-reverse',
      reference: { referenceId: 'r', kind: 'video', name: 'clip.mp4', durationMs: 8_000, expiresAt: 0 },
    })
    inOrder(html, [
      'class="reverse-search-dropzone"',
      'class="dock-button reverse-search-upload"',
      'class="dock-button reverse-search-clear"',
      'class="dock-help media-library-similar-hint"',
      'class="dock-field">Start seconds',
      'class="dock-field">Duration seconds',
      '8.0s available',
      'class="dock-button media-library-reverse-submit"',
    ])
    expect(rule(panelCss, '.reverse-search-range > .dock-field')).toContain('width: 140px;')
    expect(rule(panelCss, '.reverse-search-upload > input')).not.toContain('display: none')
  })

  it('sizes controls from the dock tokens and collapses tags behind the toggle on touch and phones', () => {
    expect(rule(panelCss, '.media-library-search')).toContain('height: var(--dock-control-h);')
    expect(rule(panelCss, '.media-library-search')).toContain('border-radius: var(--dock-radius);')
    expect(rule(panelCss, '.media-library-tag-filters')).toContain('background: var(--dock-field-bg);')
    expect(rule(panelCss, '.media-library-tags-toggle')).toContain('display: none;')
    const collapsible = mediaBlock(panelCss, '(pointer: coarse), (max-width: 600px)')
    expect(collapsible).toContain('.media-library-tags-toggle {\n    display: inline-flex;')
    expect(collapsible).toContain('.media-library-tag-row:not([data-open]) {\n    display: none;')
    expect(mediaBlock(panelCss, '(hover: none)')).toContain('opacity: 1;')
    expect(mediaBlock(panelCss, '(max-width: 600px)')).toContain('.media-library-button-label {')
  })

  it('takes every color from the palette and keeps text at 11px or larger', () => {
    const allowed = paletteRgbs()
    expect(cssColors(panelCss).filter((rgb) => !allowed.has(rgb))).toEqual([])
    const sizes = [...panelCss.matchAll(/font-size: (\d+)px/gu)].map((match) => Number(match[1]))
    expect(sizes.length).toBeGreaterThan(0)
    expect(sizes.filter((size) => size < 11)).toEqual([])
  })

  it('no longer styles the library from the shared stylesheet, but keeps the shared preview', () => {
    expect(indexCss).not.toMatch(/\.media-library-(?:panel|toolbar|search|modes|tag|upload|grid|footer|notice|error|warning|empty|loading)\b/u)
    expect(indexCss).not.toMatch(/\.reverse-search-|\.asset-tag-summary/u)
    expect(indexCss).toContain('.media-library-asset-preview,\n.media-library-asset-placeholder {')
    expect(indexCss).toContain('.media-library-results:focus,')
  })
})
