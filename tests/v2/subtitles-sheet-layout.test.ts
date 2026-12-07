import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { applyCaptionEdits } from '../../server/src/captions/edits'
import { DEFAULT_CAPTION_STYLE, type CaptionDocument } from '../../server/src/captions/model'
import { seedCaptionDocument } from '../../server/src/captions/seed'
import { SubtitlesControls } from '@/components/videobook/subtitles/SubtitlesControls'
import { SubtitlesSheet } from '@/components/videobook/subtitles/SubtitlesSheet'
import { SubtitlesTranscript } from '@/components/videobook/subtitles/SubtitlesTranscript'
import {
  facesSummary,
  languagesSummary,
  positionSummary,
  subtitlesLayout,
  subtitlesPhraseHint,
  subtitlesShowsTranscript,
  subtitlesTabLabel,
  subtitlesVisibleSections,
  timingSummary,
  toggledSection,
  type SubtitlesSection,
} from '@/components/videobook/subtitles/subtitles-sections'
import { parseSubtitlesRead } from '@/videobook/subtitles-model'
import { useSubtitleEditor, type SubtitleEditor, type SubtitleEditorState } from '@/videobook/useSubtitleEditor'

const css = readFileSync(new URL('../../src/components/videobook/subtitles/Subtitles.css', import.meta.url), 'utf8')
const palette = readFileSync(new URL('../../docs/palette.md', import.meta.url), 'utf8').toLowerCase()
const NO_SECTIONS: ReadonlySet<SubtitlesSection> = new Set()
const ALL_SECTIONS: readonly SubtitlesSection[] = ['look', 'position', 'timing', 'languages', 'faces']

function nightRide(): CaptionDocument {
  const words: Array<[string, number, number]> = [['We', 0.4, 0.6], ['ride', 0.65, 0.98], ['tonight.', 1, 1.5], ['Hold', 2, 2.3], ['on', 2.35, 2.5], ['tight.', 2.55, 3.1]]
  return seedCaptionDocument({
    source: { artifactId: 'night', mediaHash: 'hash', durationSeconds: 4, width: 1080, height: 1920, fps: 30 },
    bindings: { transcriptKey: 't', vocalKey: 'v', translationKey: null },
    language: 'original',
    sourceLanguage: 'en',
    wordTiming: 'measured',
    words: words.map(([text, start, end]) => ({ text, start, end, onset: start, energy: 0.5, speaker: null })),
  })
}

function translated(): CaptionDocument {
  const document = nightRide()
  return applyCaptionEdits(document, [
    { op: 'set_translations', translations: [{ language: 'es' }] },
    { op: 'set_phrase_translation', phrase_id: document.phrases[0]!.id, language: 'es', text: 'Rodamos esta noche.' },
    { op: 'set_position', y: 0.61 },
  ])
}

function wordId(document: CaptionDocument, text: string): string {
  return document.words.find((word) => word.text === text)!.id
}

function controls(overrides: Partial<Parameters<typeof SubtitlesControls>[0]> = {}): string {
  return renderToStaticMarkup(createElement(SubtitlesControls, {
    document: translated(),
    language: 'original',
    regionsStatus: 'unavailable',
    selectedPhraseId: null,
    positionTarget: 'all',
    guides: true,
    disabled: false,
    busy: false,
    lineProgress: [{ language: 'es', missing: 0, status: 'ready', available: true, error: null }],
    sections: ALL_SECTIONS,
    collapsible: true,
    expanded: NO_SECTIONS,
    showStyle: true,
    panel: undefined,
    onToggleSection: () => undefined,
    onEdit: () => true,
    onTranslateLines: () => undefined,
    onLanguage: () => undefined,
    onPositionTarget: () => undefined,
    onGuides: () => undefined,
    onAnalyzeRegions: () => undefined,
    ...overrides,
  }))
}

function editorFixture(state: Partial<SubtitleEditorState>): SubtitleEditor {
  const document = translated()
  const idle = async () => undefined
  const full: SubtitleEditorState = {
    target: { artifactId: 'night', kind: 'video', label: 'Night ride', mediaUrl: '/night.mp4', address: 'b5', notebookId: null },
    language: 'original',
    loading: false,
    read: parseSubtitlesRead({
      asset_id: 'night',
      language: 'original',
      status: 'ready',
      message: null,
      source: { media_hash: 'hash', duration_seconds: 4, width: 1080, height: 1920, fps: 30, has_audio: true, label: 'Night ride' },
      components: {},
      paid_work: [],
      draft: null,
      graphics_revision: 'g1',
    }),
    document,
    revision: 'r1',
    save: 'saved',
    saveError: null,
    conflictRevision: null,
    error: null,
    past: [document],
    future: [],
    coalesceKey: null,
    preparing: false,
    renderQueued: false,
    rendering: false,
    output: 'new',
    withGraphics: false,
    ...state,
  }
  const editor = { state: full, open: idle, close: () => undefined, setLanguage: idle, prepare: idle, edit: () => true, undo: () => undefined, redo: () => undefined, reload: idle, keepMine: idle, resolve: idle, cancelPreparation: idle, setOutput: () => undefined, setWithGraphics: () => undefined, render: async () => ({ ok: true, message: '' }), flush: idle }
  return editor as unknown as SubtitleEditor
}

function section(html: string, tag: 'header' | 'footer'): string {
  const open = html.indexOf(tag === 'header' ? '<header class="dock-header' : '<footer class="confirm-sheet-')
  expect(open, tag).toBeGreaterThan(-1)
  return html.slice(open, html.indexOf(`</${tag}>`, open))
}

function rule(selector: string): string {
  const openAt = css.indexOf(`${selector} {`)
  expect(openAt, selector).toBeGreaterThan(-1)
  return css.slice(openAt, css.indexOf('}', openAt))
}

function mediaBlock(query: string): string {
  const openAt = css.indexOf(`@media ${query} {`)
  expect(openAt, query).toBeGreaterThan(-1)
  return css.slice(openAt, css.indexOf('\n}\n', openAt))
}

describe('subtitles sheet layout', () => {
  it('shows three columns on a desktop, tabs on an iPad and a style panel beside the stage on a phone', () => {
    expect(subtitlesLayout(false, false)).toBe('columns')
    expect(subtitlesLayout(false, true)).toBe('tabs')
    expect(subtitlesLayout(true, true)).toBe('compact')
    expect(subtitlesVisibleSections('columns', 'transcript')).toEqual(ALL_SECTIONS)
    expect(subtitlesShowsTranscript('columns', 'look')).toBe(true)
    expect(subtitlesVisibleSections('tabs', 'transcript')).toEqual([])
    expect(subtitlesVisibleSections('tabs', 'position')).toEqual(['position', 'faces'])
    expect(subtitlesShowsTranscript('tabs', 'look')).toBe(false)
    expect(subtitlesShowsTranscript('compact', 'transcript')).toBe(true)
    expect(subtitlesTabLabel('transcript', false)).toBe('Transcript')
    expect(subtitlesTabLabel('transcript', true)).toBe('Words')
    expect([...toggledSection(toggledSection(NO_SECTIONS, 'timing'), 'faces')]).toEqual(['timing', 'faces'])
    expect([...toggledSection(new Set<SubtitlesSection>(['timing']), 'timing')]).toEqual([])
  })

  it('sums up each folded group in a line short enough for the settings column', () => {
    const document = translated()
    expect(positionSummary(document, 'all', null)).toBe('61% · all phrases · 9:16')
    expect(positionSummary(nightRide(), 'all', null)).toBe('Auto 68% · all phrases · 9:16')
    expect(timingSummary(DEFAULT_CAPTION_STYLE, false)).toBe('Snap to onsets · offset 0 ms')
    expect(timingSummary({ ...DEFAULT_CAPTION_STYLE, snapToOnsets: false, offsetMs: 120 }, false)).toBe('No snapping · offset +120 ms')
    expect(timingSummary(DEFAULT_CAPTION_STYLE, true)).toBe('Estimated · offset 0 ms')
    expect(languagesSummary(document, 'original')).toBe('Original (en) + Spanish line')
    expect(languagesSummary(nightRide(), 'th')).toBe('Thai')
    expect(facesSummary(DEFAULT_CAPTION_STYLE)).toBe('Avoid faces and text')
    expect(facesSummary({ ...DEFAULT_CAPTION_STYLE, avoidFaces: false, avoidText: false })).toBe('Off')
    expect(subtitlesPhraseHint(1, false)).toBe('1 phrase · click a word to play from it')
    expect(subtitlesPhraseHint(2, true)).toBe('2 phrases · tap a word to play from it and edit it')
  })

  it('keeps Look open on a desktop and folds the other groups into toggles that show their summary', () => {
    const folded = controls()
    expect(folded).toContain('role="region" aria-label="Look and settings"')
    expect(folded).toContain('aria-label="Subtitle style"')
    expect(folded.match(/aria-expanded="false"/g)).toHaveLength(4)
    expect(folded).toContain('61% · all phrases · 9:16')
    expect(folded).toContain('Original (en) + Spanish line')
    expect(folded).not.toContain('Subtitle vertical position, percent from top')
    expect(folded).not.toContain('Add a translated line')
    const open = controls({ expanded: new Set<SubtitlesSection>(['position', 'languages']) })
    expect(open.match(/aria-expanded="true"/g)).toHaveLength(2)
    expect(open).toContain('Subtitle vertical position, percent from top')
    expect(open).toContain('aria-label="Output aspect ratio"')
    expect(open).toContain('Add a translated line')
  })

  it('shows one tab panel at a time on an iPad, with Faces under Position and no toggles', () => {
    const panel = controls({ sections: ['position', 'faces'], collapsible: false, panel: { id: 'p', role: 'tabpanel', 'aria-labelledby': 't' } })
    expect(panel).toContain('role="tabpanel" aria-labelledby="t"')
    expect(panel).not.toContain('aria-expanded')
    expect(panel).toContain('Subtitle vertical position, percent from top')
    expect(panel).toContain('<span class="dock-section-label">Faces &amp; text</span>')
    expect(panel).toContain('Avoid on-screen text')
    expect(controls({ sections: ['look'], collapsible: false, showStyle: false })).not.toContain('aria-label="Subtitle style"')
  })

  it('edits the selected word inside its phrase, with steppers for its timing', () => {
    const document = translated()
    const html = renderToStaticMarkup(createElement(SubtitlesTranscript, {
      document,
      memory: {},
      activeWordId: null,
      selectedWordId: wordId(document, 'ride'),
      selectedPhraseId: document.phrases[0]!.id,
      disabled: false,
      touch: false,
      panel: undefined,
      onSeek: () => undefined,
      onSelectWord: () => undefined,
      onSelectPhrase: () => undefined,
      onEdit: () => true,
    }))
    const selected = html.slice(html.indexOf('<li class="subtitles-phrase" data-selected="true">'), html.indexOf('</li>'))
    expect(selected).toContain('role="group" aria-label="Edit word ride"')
    expect(selected).toContain('<span class="dock-stepper"><button type="button" aria-label="start 50 ms earlier">−</button>')
    expect(selected).toContain('aria-label="Spanish line"')
    expect(selected).toContain('written by you')
    expect(html.match(/aria-label="Edit word/g)).toHaveLength(1)
    expect(html).toContain('2 phrases · click a word to play from it')
  })

  it('puts undo, redo and the save state in the header and the render choices in the footer, without repeating the save state', () => {
    const html = renderToStaticMarkup(createElement(SubtitlesSheet, { editor: editorFixture({ save: 'dirty' }), applyFormId: 'command-composer-form', onClose: () => undefined }))
    const head = section(html, 'header')
    const foot = section(html, 'footer')
    expect(head).toContain('aria-label="Undo"')
    expect(head).toContain('aria-label="Redo"')
    expect(head).toContain('<span class="subtitles-save-state" data-state="dirty">Unsaved changes</span>')
    expect(foot).toContain('<strong>Ready</strong>')
    expect(foot).not.toContain('Unsaved changes')
    expect(foot).toContain('<kbd>Space</kbd> plays')
    expect(foot).toContain('class="dock-segmented subtitles-output" role="group" aria-label="Render output"')
    expect(foot).toContain('With graphics')
    expect(foot).toContain('aria-label="Export subtitles"')
  })

  it('offers the saved graphics with the switch off, so Render makes subtitles only until the operator turns them on', () => {
    const toggle = (state: Partial<SubtitleEditorState>) => {
      const foot = section(renderToStaticMarkup(createElement(SubtitlesSheet, { editor: editorFixture(state), applyFormId: 'command-composer-form', onClose: () => undefined })), 'footer')
      return foot.slice(foot.lastIndexOf('<label', foot.indexOf('With graphics')), foot.indexOf('With graphics'))
    }
    expect(toggle({})).toContain('role="switch"')
    expect(toggle({})).not.toContain('checked')
    expect(toggle({ withGraphics: true })).toContain('checked=""')
    const opened: SubtitleEditorState[] = []
    const Probe = () => {
      opened.push(useSubtitleEditor({ bookId: 'book-1', ready: true, call: async () => ({}) }).state)
      return null
    }
    renderToStaticMarkup(createElement(Probe))
    expect(opened.map((state) => state.withGraphics)).toEqual([false])
  })

  it('takes every color from the palette and keeps text at 11px or more', () => {
    const colors = [...css.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((match) => match[0].toLowerCase())
    expect(colors.length).toBeGreaterThan(0)
    expect(colors.filter((color) => !palette.includes(color))).toEqual([])
    const sizes = [...css.matchAll(/font-size: (\d+)px/g)].map((match) => Number(match[1]))
    expect(sizes.filter((size) => size < 11)).toEqual([])
    expect(rule('.subtitles-word')).toContain("font-family: 'Videobook Tile Sans', system-ui, sans-serif;")
  })

  it('sizes its controls from the dock tokens, so fingers get 44px targets on touch screens, and fits the sheet header in the resizable composer', () => {
    expect(css).toMatch(/\.subtitles-icon-button,\s*\.subtitles-history-button,\s*\.subtitles-transport-button \{\s*display: inline-grid;\s*width: var\(--dock-control-h\);\s*height: var\(--dock-control-h\);/)
    for (const selector of ['.subtitles-word', '.subtitles-toggle', '.subtitles-swatch']) {
      expect(rule(selector)).toContain('min-height: var(--dock-control-h);')
    }
    expect(rule('.subtitles-phrase-head')).toContain('min-height: var(--dock-control-compact-h);')
    expect(rule('.subtitles-export')).toContain('height: var(--dock-control-h);')
    expect(rule('.subtitles-row-label')).toContain('font-size: var(--dock-label-font);')
    expect(rule(".confirm-subtitles[data-portrait='true'] .subtitles-segmented-stacked")).toContain('height: auto;')
    expect(mediaBlock('(pointer: coarse)')).not.toMatch(/\.subtitles-(icon|history|transport)-button[^{]*\{[^}]*height: 44px/)
    const composer = rule(".command-composer[data-resizable-review='true'] .command-composer-dock-body > .confirm-sheet-subtitles")
    expect(composer).toContain('grid-template-rows: auto minmax(0, 1fr) auto 8px;')
  })
})
