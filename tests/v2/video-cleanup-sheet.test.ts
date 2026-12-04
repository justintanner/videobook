import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { CleanupRegion } from '../../server/src/video-cleanup/model'
import { CleanupRegionEditor, VideoCleanupSheet } from '@/components/videobook/VideoCleanupSheet'
import type { VideoCleanupEditor } from '@/videobook/useVideoCleanup'

type CleanupState = VideoCleanupEditor['state']

const css = readFileSync(new URL('../../src/components/videobook/VideoCleanupSheet.css', import.meta.url), 'utf8')
const palette = readFileSync(new URL('../../docs/palette.md', import.meta.url), 'utf8')

const REGIONS: CleanupRegion[] = [
  { id: 'bug', x: 0.835, y: 0.05, width: 0.12, height: 0.12, start: 0, end: 12 },
  { id: 'lower', x: 0.08, y: 0.72, width: 0.4, height: 0.17, start: 2, end: 8.5 },
]

function rgbTriples(text: string): string[] {
  const hexes = [...text.matchAll(/#([0-9a-f]{6})\b/gi)].map((match) => {
    const value = match[1]!
    return [0, 2, 4].map((at) => Number.parseInt(value.slice(at, at + 2), 16)).join(',')
  })
  const rgbas = [...text.matchAll(/rgba?\((\d+),\s*(\d+),\s*(\d+)/g)].map((match) => `${match[1]},${match[2]},${match[3]}`)
  return [...hexes, ...rgbas]
}

function offPalette(sheet: string): string[] {
  const allowed = new Set([...rgbTriples(palette), '0,0,0'])
  return [...new Set(rgbTriples(sheet))].filter((triple) => !allowed.has(triple))
}

function makeEditor(overrides: Partial<CleanupState> = {}): VideoCleanupEditor {
  const state: CleanupState = {
    target: {
      artifactId: '0195a000-0000-7000-8000-000000000020',
      kind: 'video',
      label: 'Interview take 2',
      mediaUrl: '/files/book/clip/original.mp4',
      address: 'b8',
      notebookId: 'nb-1',
      image: null,
      text: null,
      watermark: null,
    },
    bookId: 'book-1',
    read: {
      source: { width: 1280, height: 720, duration_seconds: 12, fps: 30, source_hash: 'hash' },
      models: { detector: true, lama: true, download_bytes: 212_400_000 },
      interval: 0.5,
      detection: { status: 'done', jobId: null, error: null, value: { regions: REGIONS, interval: 0.5, samples: 24 } },
    },
    regions: REGIONS,
    method: 'lama',
    busy: null,
    jobId: null,
    error: null,
    ...overrides,
  }
  return {
    state,
    open: () => undefined,
    install: async () => undefined,
    render: async () => ({ ok: true, message: 'queued' }),
    cancel: async () => undefined,
    close: () => undefined,
    detect: () => undefined,
    setRegions: () => undefined,
    setMethod: () => undefined,
  }
}

function sheet(overrides: Partial<CleanupState> = {}): string {
  return renderToStaticMarkup(createElement(VideoCleanupSheet, { editor: makeEditor(overrides), applyFormId: 'composer-form', onClose: () => undefined }))
}

function between(html: string, open: string, close: string): string {
  const from = html.indexOf(open)
  expect(from, open).toBeGreaterThan(-1)
  return html.slice(from, html.indexOf(close, from))
}

describe('video graphics remover sheet', () => {
  it('lays the stage, its time windows and the settings out like the canvas', () => {
    const html = sheet()
    expect(html).toContain('class="cleanup-stage confirm-stage"')
    expect(html).toContain('aria-label="Draw removal regions"')
    expect(html).toContain('role="group" aria-label="Region time windows"')
    expect(html).toContain('aria-label="Playback position"')
    expect(html.match(/class="cleanup-window"/g)).toHaveLength(2)
    expect(html.match(/class="cleanup-handle"/g)).toHaveLength(8)
    expect(html).toContain('aria-pressed="true"><b aria-hidden="true">1</b>Region 1 <span>whole clip</span></button>')
    expect(html).toContain('<b aria-hidden="true">2</b>Region 2 <span>2.00–8.50s</span></button>')
    expect(html).toMatch(/<div class="confirm-segmented" role="group" aria-labelledby="[^"]+"><button type="button" aria-pressed="true">Local AI · LaMa<\/button><button type="button" aria-pressed="false">Fast fill<\/button><\/div>/)
    expect(html).toContain('aria-label="Delete region"')
    expect(html).toContain('Add region</button>')
    expect(html).toContain('<label class="confirm-field">Left (%)<input')
    expect(html).toContain('<strong>155 × 87 pixels</strong>')
    expect(html).toMatch(/<span class="confirm-sheet-cost"><strong>Free<\/strong><span>· local<\/span><\/span>/)
    expect(html).not.toContain('>Stop</button>')
  })

  it('shows work and Stop in the footer instead of the body, and why Apply is blocked', () => {
    const busy = sheet({ busy: 'Detecting text…', jobId: 12 })
    expect(between(busy, '<div class="confirm-sheet-body">', '<footer')).not.toContain('Detecting text…')
    expect(between(busy, '<footer', '</footer>')).toContain('Detecting text…')
    expect(between(busy, '<footer', '</footer>')).toContain('<div class="confirm-sheet-aside"><button type="button">Stop</button></div>')

    const blocked = sheet({ read: { ...makeEditor().state.read!, models: { detector: true, lama: false, download_bytes: 212_400_000 } } })
    expect(blocked).toContain('Download local models once (213 MB). Your video stays on this computer.')
    expect(between(blocked, '<footer', '</footer>')).toContain('Download the local models or choose Fast fill.')

    const failed = sheet({ error: 'Found more than 80 text regions. Trim the clip or mark the regions manually.' })
    expect(failed).toContain('<p class="confirm-field-error" role="alert">Found more than 80 text regions.')
    expect(failed).toContain('>Repair local models</button>')
  })

  it('keeps the shared editor usable outside the sheet', () => {
    const html = renderToStaticMarkup(createElement(CleanupRegionEditor, {
      source: { width: 180, height: 320, fps: 12, duration_seconds: 6 },
      mediaUrl: null,
      regions: [],
      disabled: false,
      onChange: () => undefined,
      controls: createElement('label', null, 'Removal method'),
    }))
    expect(html).toContain('style="aspect-ratio:180/320;--cleanup-ratio:0.5625"')
    expect(html).toContain('Add region</button>')
    expect(html).not.toContain('Selected removal region')
    expect(html).not.toContain('class="cleanup-windows"')
  })

  it('opens at editor height with touch and phone layouts, in palette colors', () => {
    expect(css).toMatch(/\.command-composer\[data-resizable-review='true'\]:has\(\.confirm-sheet-video-cleanup\) \{\s*height: var\(--composer-review-height, min\(880px, 84dvh\)\);/)
    expect(css).toMatch(/\.confirm-sheet\.confirm-sheet-video-cleanup \{\s*flex-basis: var\(--confirm-review-height, 85%\);\s*grid-template-rows: auto minmax\(0, 1fr\) auto 8px;/)
    expect(css).toMatch(/@media \(pointer: coarse\) \{[\s\S]*\.cleanup-handle::before \{\s*position: absolute;\s*inset: -11px;/)
    expect(css).toMatch(/@media \(max-width: 600px\) \{[\s\S]*\.confirm-sheet-video-cleanup \.video-cleanup-body \{\s*grid-template-columns: minmax\(0, 1fr\);/)
    expect(css).not.toMatch(/font-size: (8|9|10)px/)
    expect(css).not.toContain('.confirm-sheet-head')
    expect(offPalette(css)).toEqual([])
  })
})
