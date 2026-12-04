import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { SegmentSource } from '../../server/src/auto-edit/plan'
import { buildAutoEditPlan, CRASH_REPLAY, DEFAULT_AUTO_EDIT_SECTIONS, type AutoEditAnchors } from '../../server/src/auto-edit/style'
import { AutoEditBody, AutoEditSheet } from '@/components/videobook/auto-edit/AutoEditSheet'
import { buildAutoEditSegmentRanges } from '@/videobook/auto-edit-preview'
import { buildAutoEditLaneItems, buildAutoEditTimelineLayout } from '@/videobook/auto-edit-review'
import type { AutoEditEditor, AutoEditState } from '@/videobook/useAutoEdit'

const css = readFileSync(new URL('../../src/components/videobook/auto-edit/AutoEditSheet.css', import.meta.url), 'utf8')
const palette = readFileSync(new URL('../../docs/palette.md', import.meta.url), 'utf8')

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

const SOURCE: SegmentSource = {
  artifactId: '0195a000-0000-7000-8000-000000000010',
  sourceHash: 'hash-fixed',
  fps: 30,
  frames: 300,
  width: 1080,
  height: 1920,
  hasAudio: true,
}

const FIXED_ANCHORS: AutoEditAnchors = {
  hook: { start: 1.5, end: 3.5 },
  moment: { start: 6.0, peak: 6.5, end: 7.2 },
  focus: {
    start: { x: 0.35, y: 0.4 },
    peak: { x: 0.65, y: 0.6 },
    end: { x: 0.5, y: 0.5 },
  },
  keep: { start: 0.5, end: 10.0 },
  cuts: [],
}

function makeEditor(overrides: Partial<AutoEditState> = {}): AutoEditEditor {
  const sections = overrides.sections ?? DEFAULT_AUTO_EDIT_SECTIONS
  const built = buildAutoEditPlan(SOURCE, overrides.anchors ?? FIXED_ANCHORS, sections)
  const state: AutoEditState = {
    target: {
      artifactId: SOURCE.artifactId,
      label: 'Clip',
      mediaUrl: '/files/book/clip/original.mp4',
      address: 'a1',
      notebookId: 'nb-1',
    },
    bookId: 'book-1',
    loading: false,
    rendering: false,
    error: null,
    source: {
      artifact_id: SOURCE.artifactId,
      label: 'Clip',
      source_hash: SOURCE.sourceHash,
      duration: 10,
      fps: SOURCE.fps,
      frames: SOURCE.frames,
      width: SOURCE.width,
      height: SOURCE.height,
      has_audio: true,
    },
    sections,
    style: CRASH_REPLAY,
    styles: [{ id: CRASH_REPLAY.id, name: CRASH_REPLAY.name, beats: [] }, { id: 'learned-1', name: 'Smart Local', beats: [] }],
    plan: built.plan,
    cues: built.cues,
    changes: overrides.changes ?? built.changes,
    analysisAvailable: overrides.analysisAvailable ?? true,
    analysisPhase: overrides.analysisPhase ?? { step: 'idle' },
    focusAnchor: 'peak',
    playheadSeconds: 1.5,
    ...overrides,
    anchors: built.anchors,
  }
  return {
    state,
    open: () => undefined,
    close: () => undefined,
    setAnchors: () => null,
    setSection: () => undefined,
    setBeat: () => undefined,
    setStyle: async () => undefined,
    setFocusAnchor: () => undefined,
    setFocusPoint: () => undefined,
    setPlayheadSeconds: () => undefined,
    requestAnalysisEstimate: async () => undefined,
    dismissAnalysisEstimate: () => undefined,
    confirmAnalysis: async () => undefined,
    render: async () => ({ ok: true, message: 'done' }),
  }
}

describe('AutoEditSheet server render', () => {
  const segmentNames = (html: string) => [...html.matchAll(/<span class="auto-edit-segment-name">([^<]+)<\/span>/g)].map((m) => m[1])

  it('renders the timeline with readable segments, markers, beats, and the key-missing reason', () => {
    const editor = makeEditor({ analysisAvailable: false })
    const html = renderToStaticMarkup(createElement(AutoEditBody, { editor }))
    const items = buildAutoEditLaneItems(buildAutoEditSegmentRanges(editor.state.plan!), editor.state.anchors!, CRASH_REPLAY)
    const blocks = buildAutoEditTimelineLayout(items)

    expect(segmentNames(html)).toEqual(['Cold open', 'Body', 'Replay ×2', 'Push-in', 'Crash', 'Ending'])
    expect(blocks).toHaveLength(items.length)
    for (const block of blocks) {
      expect(html).toContain(`left:${block.leftPercent.toFixed(3)}%;width:${block.widthPercent.toFixed(3)}%`)
    }

    for (const label of ['Cold open', 'Replay', 'Zoom 2nd pass 1.9×', 'Push-in', 'Crash', 'Sounds']) {
      expect(html).toMatch(new RegExp(`role="switch" aria-label="${label}"[^>]*checked=""`))
    }
    expect(html).toContain('+2.00 s')
    expect(html).toContain('riser, impact ×2, glitch, shutdown')

    for (const marker of ['Body start 0.50s', 'Body end 10.00s', 'Hook start 1.50s', 'Hook end 3.50s', 'Moment start 6.00s', 'Moment peak 6.50s', 'Moment end 7.20s']) {
      expect(html).toContain(`aria-label="${marker}"`)
    }
    expect(html).toContain('aria-label="Cold open segment"')
    expect(html).toContain('>Remove Cold open</button>')
    expect(html).toContain('Treatment')

    expect(html).toContain('disabled=""')
    expect(html).toContain('OPENAI_API_KEY')
    expect(html).toContain('Preview approximates looks and slow motion; the render is exact.')
  })

  it('omits switched-off blocks and shows normalizeAnchors changes as non-blocking notices', () => {
    const notice = 'Moved the cold-open hook inside the kept range.'
    const editor = makeEditor({
      anchors: { ...FIXED_ANCHORS, cuts: [{ start: 2, end: 2.5 }] },
      sections: { ...DEFAULT_AUTO_EDIT_SECTIONS, coldOpen: false, crash: false },
      changes: [notice],
      analysisPhase: { step: 'ready', summary: 'Person leaps across sofa.', confidence: 'high' },
    })
    const html = renderToStaticMarkup(createElement(AutoEditSheet, {
      editor,
      applyFormId: 'composer-form',
      onClose: () => undefined,
    }))

    expect(segmentNames(html)).toEqual(['Body', 'Replay ×2', 'Push-in', 'Ending'])
    expect(html).not.toContain('aria-label="Hook start')
    expect(html).toMatch(/<span class="auto-edit-segment-length">[\d.]+s · 1 cut<\/span>/)
    expect(html).toContain('class="auto-edit-segment-cut"')
    expect(html).toContain('aria-label="Body segment"')
    expect(html).not.toContain('>Remove Body<')
    expect(html).toContain('Cut 2.00–2.50 s')
    expect(html).toContain('Keep this part')
    expect(html).toContain('aria-label="Trim Body"')
    expect(html).toContain('aria-label="Body start in seconds"')
    expect(html).toContain('aria-label="Body end in seconds"')
    expect(html).toContain('Shared with Replay ×2, Push-in')
    expect(html).toContain('<summary>All timing markers</summary>')

    expect(html).toContain(`role="status"`)
    expect(html).toContain(notice)
    expect(html).toContain('High confidence')
    expect(html).toContain('Person leaps across sofa.')
    expect(html).toContain('Edit · Crash replay')
    expect(html).toContain('>EDIT<')
    expect(html).toMatch(/<select[^>]*><option value="crash_replay" selected="">Crash replay<\/option><option value="learned-1">Smart Local<\/option><\/select>/)
    expect(html.replace(/<[^>]+>/g, '')).toMatch(/1080×1920 · 10\.00s · 30 fps → [\d.]+s edit/)
    expect(html).toContain('<span class="auto-edit-summary-frame">1080×1920 · </span>10.00s<span class="auto-edit-summary-frame"> · 30 fps</span>')
    expect(html).toMatch(/<span class="confirm-sheet-cost"><strong>Free<\/strong><span>· local render<\/span><\/span>/)

    const renderPos = html.indexOf('Render <kbd>↵</kbd>')
    const cancelPos = html.indexOf('class="dock-close" aria-label="Cancel"')
    expect(renderPos).toBeGreaterThan(-1)
    expect(cancelPos).toBeGreaterThan(renderPos)
  })

  it('keeps the selected segment, its trim fields and the preset together at every size', () => {
    const editor = makeEditor({ anchors: { ...FIXED_ANCHORS, cuts: [{ start: 2, end: 2.5 }] } })
    const html = renderToStaticMarkup(createElement(AutoEditSheet, { editor, applyFormId: 'composer-form', onClose: () => undefined }))
    const selected = html.indexOf('aria-label="Selected"')
    expect(selected).toBeGreaterThan(html.indexOf('aria-label="Timeline"'))
    expect(html.indexOf('aria-label="Trim Cold open"')).toBeGreaterThan(selected)
    expect(html).toContain('<label class="auto-edit-trim-label"')
    expect(html).toContain('>Start (source)</label>')
    expect(html).toContain('class="auto-edit-mode dock-segmented"')
    expect(html).toContain('class="auto-edit-stage dock-stage"')
    expect(html).toContain('data-orientation="portrait"')
    expect(html.indexOf('aria-label="Back one frame"')).toBeLessThan(html.indexOf('aria-label="Play"'))

    expect(css).not.toContain('.confirm-sheet-head')
    expect(css).not.toMatch(/@media \(max-width: (760|900)px\)/)
    expect(css).toMatch(/@media \(max-width: 600px\) \{[\s\S]*\.auto-edit-body \{\s*grid-template-columns: minmax\(0, 1fr\);/)
    expect(css).toMatch(/\.auto-edit-body \.auto-edit-icon-button \{\s*display: inline-grid;\s*width: var\(--dock-control-h\);\s*height: var\(--dock-control-h\);/)
    expect(css).toMatch(/:where\(\.auto-edit-body button\) \{\s*min-height: var\(--dock-control-h\);/)
    expect(css).toMatch(/\.auto-edit-trim-field-row \{[^}]*height: var\(--dock-control-h\);/)
    expect(css).not.toMatch(/\.auto-edit-preset select \{[^}]*min-height: \d+px/)
    expect(css).toMatch(/grid-template-rows: auto minmax\(0, 1fr\) auto 8px;/)
    expect(css).not.toMatch(/font-size: (8|9|10)px/)
    expect(offPalette(css)).toEqual([])
  })
})
