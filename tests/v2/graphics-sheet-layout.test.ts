import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { applyGraphicsEdits } from '../../server/src/graphics/edits'
import { GRAPHICS_STARTERS } from '../../server/src/graphics/starters'
import { GraphicsBody } from '../../src/components/videobook/graphics/GraphicsBody'
import { GraphicsSheet } from '../../src/components/videobook/graphics/GraphicsSheet'
import { graphicsEditorTarget, graphicsWatermarkTarget, parseGraphicsRead, type GraphicsRead, type GraphicsTarget } from '../../src/videobook/graphics-model'
import type { GraphicsEditor, GraphicsEditorState } from '../../src/videobook/useGraphicsEditor'

const css = readFileSync(new URL('../../src/components/videobook/graphics/Graphics.css', import.meta.url), 'utf8')
const paletteDoc = readFileSync(new URL('../../docs/palette.md', import.meta.url), 'utf8')
const palette = paletteDoc.slice(0, paletteDoc.indexOf('## Not in the palette'))
const tokens = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8')
const FRAME = { width: 1280, height: 720 }
const ASSETS = [{ id: 'vid-1', artifactId: 'video-1', label: 'Night drive', type: 'video', status: 'ready', mediaUrl: '/files/book/video-1/proxy.mp4' }]
const MENTIONS = [{ artifactId: 'video-1', cellAddress: 'b5' }]

function look() {
  const filled = applyGraphicsEdits(GRAPHICS_STARTERS[0].build(FRAME), [{ op: 'set_slot_text', slot: 'headline', text: 'NIGHT DRIVE' }])
  if (!filled.ok) throw new Error(filled.error.message)
  return filled.document
}

function readOf(watermark: boolean): GraphicsRead {
  const document = look()
  return parseGraphicsRead({
    asset_id: 'video-1',
    address: '@b5',
    label: 'Night drive',
    source: { ...FRAME, duration_seconds: 3, fps: 30, source_hash: 'hash' },
    saved: true,
    revision: 'r1',
    updated_at: null,
    document,
    fill: { handle: 'nightdrive', profile_url: null, credit: null },
    starters: [],
    images: {},
    render: null,
    burned: null,
    watermark: watermark ? { platform: 'tiktok', template_id: null, template_name: null, look: document, qr: null } : null,
  })
}

function targetOf(watermark: boolean): GraphicsTarget {
  const resolved = graphicsEditorTarget({ reference: '@b5', image: undefined, watermark: watermark ? graphicsWatermarkTarget({}) : null, assets: ASSETS, mentions: MENTIONS, notebookId: 'nb' })
  if (!resolved.ok) throw new Error(resolved.message)
  return resolved.target
}

function editorOf(watermark = false): GraphicsEditor {
  const read = readOf(watermark)
  const state: GraphicsEditorState = {
    target: targetOf(watermark),
    loading: false,
    read,
    document: read.document,
    frame: read.frame,
    revision: read.revision,
    save: 'saved',
    saveError: null,
    conflictRevision: null,
    error: null,
    past: [],
    future: [],
    coalesceKey: null,
    rendering: false,
    output: 'new',
    subtitleLanguage: null,
    suggestions: {},
  }
  const done = async () => ({ ok: true, message: '' })
  return {
    state,
    bookId: 'book-1',
    open: () => undefined,
    close: () => undefined,
    edit: () => true,
    undo: () => undefined,
    redo: () => undefined,
    reload: async () => undefined,
    keepMine: async () => undefined,
    setOutput: () => undefined,
    setFrame: () => undefined,
    setSubtitleLanguage: () => undefined,
    render: done,
    flush: async () => true,
    saveTemplate: done,
    renameTemplate: done,
    deleteTemplate: done,
    setDefaultTemplate: done,
    copyTemplates: done,
    setLogoDefault: done,
    saveWatermark: done,
    resetWatermark: done,
    setPlatform: async () => undefined,
    suggest: async () => undefined,
    dismissSuggestions: () => undefined,
    findClearSpot: done,
  }
}

function sheet(): string {
  return renderToStaticMarkup(createElement(GraphicsSheet, {
    editor: editorOf(),
    assets: ASSETS,
    mentions: MENTIONS,
    books: [],
    applyFormId: 'command-composer-form',
    onClose: () => undefined,
    onOpenSource: () => undefined,
  }))
}

function body(watermark = false): string {
  return renderToStaticMarkup(createElement(GraphicsBody, { editor: editorOf(watermark), assets: ASSETS, mentions: MENTIONS, books: [], onOpenSource: () => undefined }))
}

function between(html: string, open: string, close: string): string {
  const from = html.indexOf(open)
  expect(from, open).toBeGreaterThan(-1)
  return html.slice(from, html.indexOf(close, from))
}

function inOrder(html: string, parts: string[]): void {
  const positions = parts.map((part) => {
    const at = html.indexOf(part)
    expect(at, part).toBeGreaterThan(-1)
    return at
  })
  expect(positions).toEqual([...positions].sort((a, b) => a - b))
}

function block(query: string): string {
  const openAt = css.lastIndexOf(`${query} {`)
  expect(openAt, query).toBeGreaterThan(-1)
  return css.slice(openAt, css.indexOf('\n}\n', openAt))
}

function triplet(hex: string): string {
  const value = hex.length === 4 ? hex.slice(1).split('').map((digit) => digit + digit).join('') : hex.slice(1)
  return [0, 2, 4].map((at) => parseInt(value.slice(at, at + 2), 16)).join(',')
}

function colors(text: string): Set<string> {
  const hexes = [...text.matchAll(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/giu)].map((match) => triplet(match[0].toLowerCase()))
  const rgbas = [...text.matchAll(/rgba?\((\d+),\s*(\d+),\s*(\d+)/gu)].map((match) => `${match[1]},${match[2]},${match[3]}`)
  return new Set([...hexes, ...rgbas])
}

describe('graphics sheet layout', () => {
  it('uses the shared one-line header and keeps the editor controls after the address', () => {
    const head = between(sheet(), '<header class="dock-header', '</header>')
    inOrder(head, [
      'dock-badge dock-badge-video',
      '>GRAPHICS<',
      '>Graphics · Night drive</h2>',
      '>@b5<',
      'New video cell · source kept',
      'class="graphics-save-state" data-state="saved">Saved<',
      'aria-label="Undo"',
      'aria-label="Redo"',
      'aria-label="Render output"',
      'class="dock-primary"',
      'class="dock-close" aria-label="Close"',
    ])
    expect(css).not.toMatch(/confirm-sheet-head|\.section-label/u)
  })

  it('names the graphics keys and says the render is free in the footer', () => {
    const foot = between(sheet(), '<footer class="confirm-sheet-foot', '</footer>')
    inOrder(foot, ['<strong>Ready</strong>', '<kbd>←↑↓→</kbd> nudge', '<kbd>⌥</kbd> drag ignores snap', '<kbd>⌘D</kbd> duplicate', 'class="confirm-sheet-cost"><span>Renders locally</span><strong>Free</strong>'])
    expect(foot).not.toContain('Render output')
  })

  it('lays the look, the preview, the selected layer and the timeline out as switchable panels', () => {
    const html = body()
    inOrder(html, [
      'class="dock-segmented graphics-panel-switch" role="group" aria-label="Editor panel"',
      'data-panel="text" aria-pressed="true">Text</button>',
      'data-panel="layer" aria-pressed="false">Layer</button>',
      'data-panel="look" aria-pressed="false">Templates</button>',
      'data-panel="frame" aria-pressed="false">Frame</button>',
      'class="graphics-side"',
      'class="graphics-panel" data-panel="text" data-active="true"',
      'Quick text',
      'class="graphics-panel" data-panel="look"><section class="graphics-templates" aria-label="Templates">',
      'aria-label="Logo"',
      'class="graphics-panel" data-panel="frame"><fieldset class="graphics-frame-control"',
      'class="graphics-panel graphics-inspector-panel" data-panel="layer"',
      'Select a layer in the timeline or the preview to edit it here.',
      'aria-label="Layers"',
    ])
    expect(body(true)).not.toContain('data-panel="frame"')
  })

  it('shows every panel side by side on a wide fine-pointer sheet and one at a time otherwise', () => {
    expect(css).toMatch(/\.graphics-panel:not\(\[data-active\]\),\n\.graphics-side:not\(:has\(> \[data-active\]\)\) \{\n {2}display: none;/u)
    const wide = between(css, '@media (pointer: fine) {\n  @container graphics-sheet (min-width: 1160px) {', '\n}\n')
    expect(wide).toContain("'side preview inspector'")
    expect(wide).toMatch(/\.dock-segmented\.graphics-panel-switch \{\n {6}display: none;/u)
    expect(wide).toMatch(/\.graphics-panel:not\(\[data-active\]\) \{\n {6}display: grid;/u)
    expect(between(css, '@container graphics-sheet (min-width: 860px) {', '\n}\n')).toContain("'preview switch'")
  })

  it('sizes controls from the dock tokens, so fingers get 44px targets, and keeps the phone transport on one line', () => {
    const square = /width: var\(--dock-control-h\);\n {2}height: var\(--dock-control-h\);/u
    expect(between(css, '\n.graphics-icon-button {', '\n}')).toMatch(square)
    expect(between(css, '\n.graphics-place > button {', '\n}')).toMatch(square)
    expect(between(css, '\n.graphics-logo-corners > button {', '\n}')).toMatch(square)
    expect(between(css, '\n.graphics-item-name {', '\n}')).toContain('min-height: var(--dock-control-h);')
    const touch = block('@media (pointer: coarse)')
    expect(touch).not.toMatch(/(?:width|height): 44px;/u)
    expect(touch).toMatch(/\.graphics-trim-handle \{[^}]*width: 12px;/u)
    expect(block('@media (max-width: 600px)')).toMatch(/\.graphics-time-total \{\n {4}display: none;/u)
  })

  it('keeps a long title, the address and Close on the first header row of a phone', () => {
    const phone = block('@media (max-width: 600px)')
    expect(phone).toMatch(/\.confirm-sheet-graphics \.dock-header > \.dock-title \{\n {4}max-width: max-content;\n {4}flex: 1000 1 0;/u)
  })

  it('takes every color from the palette, apart from black behind video', () => {
    const allowed = new Set([...colors(palette), ...colors(between(tokens, ':root {', '\n}\n')), '0,0,0'])
    const used = [...colors(css)].filter((color) => !allowed.has(color))
    expect(used).toEqual([])
    expect(css).not.toMatch(/font-size: (?:[0-9]|10)px/u)
  })
})
