import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { NotebookCell, NotebookEdge } from 'videobook-engine'
import { GenerationBody, type GenerationReviewSource } from '../../src/components/videobook/confirm/bodies/GenerationBody'
import { NotebookCellInspector, type NotebookCellInspectorAsset } from '../../src/components/videobook/NotebookCellInspector'
import { asNotebookGenerationActions } from '../../src/videobook/notebook-generation-actions'
import { listNotebookActions } from '../../server/src/notebook-action-catalog'

const stylesheets = [
  'confirm/bodies/GenerationBody.css',
  'GenerationInputSlots.css',
  'InsertVideoEditor.css',
  'ExecutableCellInspector.css',
  'PromptHistoryControls.css',
  'SplitCellRange.css',
  'SplicePreview.css',
].map((path) => [path, readFileSync(new URL(`../../src/components/videobook/${path}`, import.meta.url), 'utf8')] as const)

const palette = new Set(
  [...readFileSync(new URL('../../docs/palette.md', import.meta.url), 'utf8').matchAll(/#[0-9a-f]{3,8}\b/giu)]
    .map((match) => match[0].toLowerCase()),
)

const insertAction = asNotebookGenerationActions({ actions: listNotebookActions() })
  .find((action) => action.model === 'fal:minimax/h3-max/insert-video')!

const original: GenerationReviewSource = {
  cellId: '01900000-0000-7000-8000-0000000000b2',
  address: 'b2',
  type: 'video',
  targetInput: 'video',
  asset: {
    artifactId: '01900000-0000-7000-8000-0000000009b2',
    type: 'video',
    mediaUrl: '/files/01900000-0000-7000-8000-0000000009b2/original.mp4',
    thumbnailUrl: '/files/01900000-0000-7000-8000-0000000009b2/original.jpg',
    duration: 9.04,
  },
}

function insertBody(resume: number): string {
  return renderToStaticMarkup(createElement(GenerationBody, {
    actions: [insertAction],
    busy: false,
    draft: {
      action: insertAction,
      cell: {
        id: '01900000-0000-7000-8000-0000000000b7',
        type: 'generate_video',
        slot: { row: 1, column: 6 },
        prompt: 'The hooded figure steps out of the alley',
        inputs: { generationMode: 'default', generationSettings: { start_time: 2, resume_time: resume, duration: 5 } },
      },
      connections: [{ sourceCellId: original.cellId, targetInput: 'video' }],
      sourceCellIds: [original.cellId],
      sourceAddresses: ['b2'],
    },
    modes: insertAction.inputContract.modes,
    preview: null,
    previewError: null,
    previewLoading: false,
    previewStale: false,
    sources: [original],
    sourceOptions: [],
    estimateInPayload: false,
    onActionChange: () => undefined,
    onAddSource: () => undefined,
    onModeChange: () => undefined,
    onPromptChange: () => undefined,
    onRefreshPreview: () => undefined,
    onRemoveSource: () => undefined,
    onSelectSource: () => undefined,
    onSettingChange: () => undefined,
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

const splitSource: NotebookCell = {
  id: '01900000-0000-7000-8000-0000000000b3',
  type: 'video',
  label: 'windshield',
  slot: { row: 1, column: 2 },
  outputArtifactId: '01900000-0000-7000-8000-0000000009b3',
}

const splitAsset: NotebookCellInspectorAsset = {
  artifactId: '01900000-0000-7000-8000-0000000009b3',
  id: '01900000-0000-7000-8000-0000000009b3',
  type: 'video',
  mediaUrl: '/files/01900000-0000-7000-8000-0000000009b3/original.mp4',
  thumbnailUrl: '/files/01900000-0000-7000-8000-0000000009b3/thumb.jpg',
  width: 1920,
  height: 1080,
  duration: 8,
  audioInfo: null,
}

function splitInspector(endSeconds: number, error: string | null): string {
  const split: NotebookCell = {
    id: '01900000-0000-7000-8000-0000000000a7',
    type: 'split_video',
    label: 'split-a7',
    slot: { row: 0, column: 6 },
    operation: 'split_range',
    provider: 'local',
    tool: 'ffmpeg',
    inputs: { startSeconds: 2, endSeconds },
  }
  const output: NotebookCell = {
    id: '01900000-0000-7000-8000-0000000000a8',
    type: 'video',
    slot: { row: 0, column: 7 },
  }
  const edges: NotebookEdge[] = [{
    id: '01900000-0000-7000-8000-0000000000e1',
    source: splitSource.id,
    target: split.id,
    targetInput: 'video',
  }, {
    id: '01900000-0000-7000-8000-0000000000e2',
    source: split.id,
    target: output.id,
    targetInput: 'media',
  }]
  return renderToStaticMarkup(createElement(NotebookCellInspector, {
    bookId: '01900000-0000-7000-8000-000000000002',
    notebookId: '01900000-0000-7000-8000-000000000003',
    cell: split,
    cells: [split, splitSource, output],
    edges,
    asset: undefined,
    cellAssets: new Map([[splitSource.id, splitAsset]]),
    status: error ? 'error' : 'completed',
    error,
    busy: false,
    deleting: false,
    sourceVisible: false,
    onUpdate: async () => undefined,
    onSetInput: async () => undefined,
    onRun: async () => undefined,
    onDelete: async () => undefined,
    onOpenFullscreen: () => undefined,
  }))
}

function generatorInspector(status: string, error: string | null): string {
  const generator: NotebookCell = {
    id: '01900000-0000-7000-8000-0000000000b7',
    type: 'generate_video',
    slot: { row: 1, column: 6 },
    prompt: 'The hooded figure steps out of the alley',
    provider: insertAction.provider,
    model: insertAction.model,
    operation: insertAction.operation,
    tool: insertAction.tool,
    inputs: { generationMode: 'default', generationSettings: { start_time: 2, resume_time: 4, duration: 5 } },
  }
  const edge: NotebookEdge = {
    id: '01900000-0000-7000-8000-0000000000e7',
    source: splitSource.id,
    target: generator.id,
    targetInput: 'video',
  }
  return renderToStaticMarkup(createElement(NotebookCellInspector, {
    bookId: '01900000-0000-7000-8000-000000000002',
    notebookId: '01900000-0000-7000-8000-000000000003',
    cell: generator,
    cells: [generator, splitSource],
    edges: [edge],
    asset: undefined,
    cellAssets: new Map([[splitSource.id, splitAsset]]),
    status,
    error,
    busy: false,
    deleting: false,
    sourceVisible: false,
    generationActions: [insertAction],
    onUpdate: async () => undefined,
    onSetInput: async () => undefined,
    onRun: async () => undefined,
    onDelete: async () => undefined,
    onOpenFullscreen: () => undefined,
  }))
}

function footerOf(html: string): string {
  return html.slice(html.indexOf('<footer class="dock-footer'), html.indexOf('</footer>') + '</footer>'.length)
}

describe('generation sheet layout', () => {
  it('shows the insert editor as a monitor, stepped times and a cut track with amber handles', () => {
    const html = insertBody(4)
    inOrder(html, [
      'aria-label="Insert scene timing"',
      'class="dock-stage insert-video-stage"',
      'aria-label="Original video for insert"',
      '>Replace from here<',
      'class="insert-video-fields"',
      '<span>Replace from</span> <small>(seconds)</small>',
      'aria-label="Replace from 0.1 s earlier"',
      'aria-label="Replace from 0.1 s later"',
      'aria-label="New scene length 1 s later"',
      'class="insert-video-tracks"',
      'aria-label="Original: keep 0 to 2s, replace 2 to 4s, keep 4 to 9.04s"',
      'class="insert-video-handles"',
      'aria-label="Replace from slider"',
      'aria-label="Resume original at slider"',
      'Result: 12.04s.',
    ])
    const track = html.slice(html.indexOf('role="img" aria-label="Original:'), html.indexOf('class="insert-video-handles"'))
    expect(track).not.toContain('type="range"')
    expect(html).not.toContain('New scene length slider')
    expect(html).toMatch(/class="insert-video-handles" style="width:75\.08\d*%;--insert-min:1\.625;--insert-max:9\.04;--insert-total:9\.04"/u)
  })

  it('marks every time invalid and keeps the summary out when the resume point comes first', () => {
    const html = insertBody(1.8)
    expect(html).toContain('data-invalid="true"')
    expect(html).toContain('role="alert"')
    expect(html).not.toContain('class="insert-video-summary"')
  })

  it('shows the Seed Audio 1.5 spoken-words-in-quotes rule in plain words before sending', () => {
    const seedAudio = asNotebookGenerationActions({ actions: listNotebookActions() })
      .find((action) => action.model === 'kie:bytedance/seed-audio-1-5-text-to-audio')!
    const html = renderToStaticMarkup(createElement(GenerationBody, {
      actions: [seedAudio],
      busy: false,
      draft: {
        action: seedAudio,
        cell: {
          id: '01900000-0000-7000-8000-0000000000d1',
          type: 'generate_audio',
          slot: { row: 1, column: 0 },
          prompt: '',
          inputs: { generationMode: 't2a', generationSettings: {} },
        },
        connections: [],
        sourceCellIds: [],
        sourceAddresses: [],
      },
      modes: seedAudio.inputContract.modes,
      preview: null,
      previewError: null,
      previewLoading: false,
      previewStale: false,
      sources: [],
      sourceOptions: [],
      estimateInPayload: false,
      onActionChange: () => undefined,
      onAddSource: () => undefined,
      onModeChange: () => undefined,
      onPromptChange: () => undefined,
      onRefreshPreview: () => undefined,
      onRemoveSource: () => undefined,
      onSelectSource: () => undefined,
      onSettingChange: () => undefined,
    }))
    expect(html).toContain('Put every spoken word inside quotes')
  })

  it('lays an action cell out as inputs and Delete, the kept range, then the last run above a status footer', () => {
    const html = splitInspector(6, 'ffmpeg exited with code 1\nEnd time exceeds the source duration')
    inOrder(html, [
      'class="inspector-executable-inputs"',
      '<h3>Inputs</h3>',
      '<small>video · 0:08</small>',
      'Delete cell',
      'class="inspector-cell-form"',
      '<span class="dock-section-label">Keep</span>',
      'aria-label="Split by"',
      'class="split-cell-strip"',
      'aria-label="Start handle at 0:02"',
      'aria-label="End handle at 0:06"',
      'Start seconds',
      'aria-label="Start 0.1 s earlier"',
      'End seconds',
      'Keeps 2s to 6s · a 4s clip',
      'Output lands in <span class="cell-output-address">@a8</span> · @b3 is not changed',
      'class="inspector-executable-runs"',
      'Split again',
      '<span class="dock-section-label">Last run</span>',
      'Run failed',
      'class="dock-footer inspector-executable-foot"',
      'The last run failed',
      '⌘↵</kbd> split again · <kbd>Esc</kbd> close',
      'Free',
    ])
    expect(html).toMatch(/<button type="button" aria-pressed="true">By range<\/button><button type="button" aria-pressed="false" disabled="" title="Fixed when the split is created">By points<\/button>/u)
    expect(html).toContain('aria-keyshortcuts="Meta+Enter Control+Enter"')
  })

  it('names the prompt history Past prompts and keeps its controls quiet beside Copy', () => {
    const html = generatorInspector('ready', null)
    inOrder(html, [
      '<header class="inspector-prompt-header"><h3>Prompt</h3>',
      'aria-label="Older prompt"',
      'aria-label="Newer prompt"',
      '<span>Past prompts</span>',
      'class="dock-button-quiet inspector-prompt-copy"',
    ])
    expect(html).not.toContain('<span>History</span>')
  })

  it('puts the generator status and cell cost in a dock footer below the form', () => {
    const html = generatorInspector('ready', null)
    const footer = footerOf(html)
    expect(html.indexOf('class="generation-cell-form"')).toBeLessThan(html.indexOf('<footer class="dock-footer cell-dock-footer">'))
    expect(footer).toContain('class="dock-footer-status cell-footer-status')
    expect(footer).toContain('class="dock-footer-cost cell-footer-cost"')
    expect(html).not.toContain('inspector-dirty-notice')
  })

  it('shows a busy primary and a working footer while a run is in flight', () => {
    const html = generatorInspector('generating', null)
    expect(html).toMatch(/<button type="button" class="inspector-run-action" aria-busy="true"[^>]*title="A run is already in progress for this cell" disabled=""><span class="dock-signal" aria-hidden="true"><i><\/i><i><\/i><i><\/i><\/span>Generating…<\/button>/u)
    expect(footerOf(html)).toContain('data-tone="working" role="status"')
    expect(footerOf(html)).toContain('Generating…')
  })

  it('summarizes a failed generator run in the footer and keeps the full error in the danger card', () => {
    const html = generatorInspector('error', 'Kie rejected the reference video\nIt is over 10 s')
    const footer = footerOf(html)
    expect(html).toContain('<section class="inspector-run-error" role="alert" aria-label="Cell run error">')
    expect(html).toContain('<pre class="inspector-run-error-log">Kie rejected the reference video\nIt is over 10 s</pre>')
    expect(footer).toMatch(/data-tone="(?:failed|blocked)"/u)
    if (footer.includes('data-tone="failed"')) expect(footer).toContain('Run failed · Kie rejected the reference video')
  })

  it('keeps the dock signal dots still for people who reduce motion', () => {
    const header = readFileSync(new URL('../../src/components/videobook/dock/DockHeader.css', import.meta.url), 'utf8')
    const reduced = header.slice(header.indexOf('@media (prefers-reduced-motion: reduce) {'))
    expect(reduced).toMatch(/\.dock-signal > i \{\s*animation: none;/u)
  })

  it('offers to pull the end back to the source length when it runs past the clip', () => {
    const html = splitInspector(30, null)
    expect(html).toContain('End is past the end of @b3 (8s).')
    expect(html).toContain('Set end to 8s')
    expect(html).not.toContain('Keeps 2s')
  })

  it('keeps the restyled sheets on the palette and at readable sizes', () => {
    for (const [path, css] of stylesheets) {
      for (const [hex] of css.matchAll(/#[0-9a-f]{3,8}\b/giu)) {
        expect(palette.has(hex.toLowerCase()), `${path} ${hex}`).toBe(true)
      }
      for (const [, size] of css.matchAll(/font-size: (\d+(?:\.\d+)?)px/gu)) {
        expect(Number(size), `${path} font-size ${size}px`).toBeGreaterThanOrEqual(11)
      }
    }
  })

  it('takes field and control sizes from the dock tokens: 32px on desktop, 44px on touch, 16px phone text', () => {
    for (const [path, css] of stylesheets) {
      expect(css, path).not.toMatch(/(?:select|input\[type='(?:text|number)'\])[^{}]*\{[^}]*(?:min-)?height: (?:3[3-9]|4\d)px;/u)
    }
    const [, generation] = stylesheets[0]!
    expect(generation).not.toMatch(/\.generation-review-editor select/u)
    expect(generation).toMatch(/font-size: var\(--dock-prose-font\);/u)
    expect(generation).toMatch(/\.generation-review-json \.inspector-source-json \{[^}]*font-size: var\(--dock-code-font\);\s*line-height: 1\.6;/u)
    const [, insert] = stylesheets[2]!
    expect(insert).toMatch(/\.insert-video-stepper \{[^}]*height: var\(--dock-control-h\);/u)
    expect(insert).toMatch(/\.insert-video-editor \.insert-video-stepper > input \{[^}]*font-size: var\(--dock-field-font\);/u)
    const standard = readFileSync(new URL('../../src/components/videobook/dock/dock-standard.css', import.meta.url), 'utf8')
    const touch = standard.slice(standard.indexOf('@media (pointer: coarse) {'))
    expect(touch).toMatch(/--dock-control-h: 44px;/u)
    const phone = standard.slice(standard.indexOf('@media (max-width: 600px) {'))
    expect(phone).toMatch(/--dock-field-font: 16px;/u)
  })
})
