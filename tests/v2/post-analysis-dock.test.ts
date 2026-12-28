import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { NotebookCell, NotebookEdge } from 'videobook-engine'
import type { PostView } from '../../server/src/posts/post-contract'
import { NotebookCellInspector, type NotebookCellInspectorAsset } from '../../src/components/videobook/NotebookCellInspector'
import { PostInspector } from '../../src/components/videobook/PostInspector'

const indexCss = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8')
const postsCss = readFileSync(new URL('../../src/components/videobook/Posts.css', import.meta.url), 'utf8')
const analysisCss = readFileSync(new URL('../../src/components/videobook/AnalysisCellInspector.css', import.meta.url), 'utf8')
const palette = readFileSync(new URL('../../docs/palette.md', import.meta.url), 'utf8')
const postInspectorCss = postsCss.slice(0, postsCss.indexOf('\n.post-tile {'))

function hexChannels(hex: string): string {
  const value = hex.slice(1)
  const full = value.length === 3 ? [...value].map((digit) => digit + digit).join('') : value
  return [0, 2, 4].map((at) => String(parseInt(full.slice(at, at + 2), 16))).join(',')
}

const paletteChannels = new Set([
  ...[...palette.matchAll(/#[0-9a-f]{6}\b/giu)].map((match) => hexChannels(match[0])),
  ...[...palette.matchAll(/rgba\((\d+), (\d+), (\d+)/gu)].map((match) => `${match[1]},${match[2]},${match[3]}`),
  '0,0,0',
])

function offPalette(css: string): string[] {
  const hexes = [...css.matchAll(/#[0-9a-f]{3,6}\b/giu)].map((match) => match[0])
  const rgbas = [...css.matchAll(/rgba?\((\d+), (\d+), (\d+)/gu)].map((match) => `rgba(${match[1]}, ${match[2]}, ${match[3]})`)
  return [
    ...hexes.filter((hex) => !paletteChannels.has(hexChannels(hex))),
    ...rgbas.filter((color) => !paletteChannels.has(color.slice(5, -1).replaceAll(' ', ''))),
  ]
}

function pixelFontSizes(css: string): number[] {
  return [...css.matchAll(/font-size: (\d+(?:\.\d+)?)px/gu)].map((match) => Number(match[1]))
}

function inOrder(html: string, parts: string[]): void {
  const positions = parts.map((part) => {
    const at = html.indexOf(part)
    expect(at, part).toBeGreaterThan(-1)
    return at
  })
  expect(positions).toEqual([...positions].sort((left, right) => left - right))
}

function postView(runtime: Partial<PostView['runtime']> = {}): PostView {
  return {
    id: 'post-1',
    notebookId: 'notebook-1',
    address: '@e1',
    label: 'Post · x',
    definition: {
      version: 1,
      platform: 'x',
      account: '@nightdrive',
      caption: 'The final cut is ready.',
      credits: '',
      notes: '',
      createdAt: '2026-12-04T20:49:09.398Z',
      source: { cellId: 'clip', artifactId: 'clip-artifact', revision: 'r1', objectHash: 'h1', filename: 'clip.mp4', snapshotArtifactId: 'snapshot' },
      lineage: [],
    },
    runtime: { status: 'draft', metrics: [], ...runtime },
  }
}

function renderPost(post: PostView): string {
  const clip: NotebookCell = { id: 'clip', type: 'video', slot: { row: 1, column: 4 }, label: 'Rooftop', outputArtifactId: 'clip-artifact' }
  return renderToStaticMarkup(createElement(PostInspector, {
    post,
    cells: [clip],
    bookId: 'book-1',
    bookName: 'night-drive',
    call: async () => ({}),
    onRefresh: async () => undefined,
    onSelectCell: () => undefined,
    onReviewX: async () => undefined,
    onDelete: () => undefined,
  }))
}

describe('Post cell dock panel', () => {
  it('lays the post out as steps, preview, fields, delivery rail and a status footer', () => {
    const html = renderPost(postView())
    inOrder(html, [
      'class="post-progress"',
      'class="post-field post-source"',
      'class="post-field post-platforms"',
      'class="post-field post-account"',
      'class="post-field post-caption"',
      'class="post-field post-credits"',
      'class="post-field post-notes"',
      'aria-label="Deliver"',
      'class="post-side"',
      'class="dock-footer post-footer post-footer-saved"',
    ])
    expect(html).toContain('class="dock-segmented post-platform-options"')
    expect(html).toContain('class="dock-segmented dock-segmented-compact post-preview-toggle"')
    expect(html).toContain('<span class="post-source-address">@b5</span>')
    expect(html).toContain('aria-label="Open @b5"')
    expect(html).toContain('<b>23</b> / 280')
    expect(html).toContain('Download</button>')
    expect(html).toContain('Post to X…</button>')
    expect(html).not.toContain('Save to iPhone')
    expect(html).toContain('class="dock-button dock-button-danger post-delete"')
    expect(html).toContain('Delete cell')
    expect(html).not.toContain('Remove Post cell')
    expect(html).toContain('<span class="dock-footer-status" role="status"><i aria-hidden="true"></i>Saved</span>')
  })

  it('keeps the save button as the submit for the post form and moves it to the bottom bar without a header host', () => {
    const draft = renderPost(postView())
    expect(draft).toContain('<form id="post-form-post-1" class="post-form">')
    expect(draft).toContain('<button type="submit" form="post-form-post-1" class="dock-primary-wide"><span class="dock-primary-wide-label">Save draft</span></button>')
    const live = renderPost(postView({ status: 'posted', url: 'https://x.com/a/status/1', outbound: { artifactId: 'a', filename: 'clip.mp4', caption: 'c', frozenAt: 'now', revision: 'r', objectHash: 'h' } }))
    expect(live).toContain('<span class="dock-primary-wide-label">Save notes</span>')
    expect(live).toContain('post-footer-locked')
    expect(live).toContain('Caption and platform are locked to this publication')
    expect(live).toContain('Open published post ↗')
    expect(live).toContain('aria-labelledby')
    inOrder(live, ['class="post-receipt post-receipt-live"', 'class="post-results"'])
  })

  it('draws the post panel from the dock tokens and palette', () => {
    expect(offPalette(postInspectorCss)).toEqual([])
    expect(pixelFontSizes(postInspectorCss).filter((size) => size < 11)).toEqual([])
    expect(postInspectorCss).toContain('height: calc(var(--dock-h, 560px) - var(--dock-header-h));')
    expect(postInspectorCss).toContain("font-family: 'Videobook Tile Sans', system-ui, sans-serif;")
    expect(postInspectorCss).not.toContain('--post-label')
    expect(postInspectorCss).not.toContain('.post-delete {\n  min-height: 24px')
    expect(postsCss).not.toMatch(/\}\.post-/u)
  })
})

const video: NotebookCell = { id: 'video', type: 'video', slot: { row: 2, column: 0 }, outputArtifactId: 'video-artifact' }
const analyze: NotebookCell = { id: 'analyze', type: 'analyze', slot: { row: 0, column: 6 } }
const analysis: NotebookCell = {
  id: 'analysis',
  type: 'analysis',
  slot: { row: 0, column: 7 },
  inputs: { analysisRole: 'result', producerCellId: 'analyze' },
  outputArtifactId: 'analysis-artifact',
}
const edges: NotebookEdge[] = [
  { id: 'e1', source: 'video', target: 'analyze', targetInput: 'source' },
  { id: 'e2', source: 'analyze', target: 'analysis', targetInput: 'result' },
]

function analysisAsset(): NotebookCellInspectorAsset {
  return {
    artifactId: 'analysis-artifact',
    id: 'analysis-artifact',
    type: 'script',
    mediaUrl: null,
    thumbnailUrl: null,
    width: null,
    height: null,
    duration: 30,
    audioInfo: null,
    analysisInfo: {
      sourceDurationSeconds: 30,
      llmExchanges: [
        { provider: 'openai', model: 'gpt-5.6-sol', stage: 'notebook_shot_boundaries', responseFormat: { name: 'shot_boundaries', strict: true, type: 'json_schema' } },
        { provider: 'openai', model: 'gpt-5.6-mini', stage: 'notebook_shot_labels' },
      ],
      outputJson: null,
      outputUrl: null,
      shots: [
        { ordinal: 1, label: 'Highway light trails', startSeconds: 0, endSeconds: 4.7, durationSeconds: 4.7 },
        { ordinal: 2, label: 'City highway, overpass', startSeconds: 4.7, endSeconds: 12, durationSeconds: 7.3 },
      ],
    },
  }
}

function renderAnalysis(asset: NotebookCellInspectorAsset): string {
  return renderToStaticMarkup(createElement(NotebookCellInspector, {
    bookId: 'book',
    notebookId: 'notebook',
    cell: analysis,
    cells: [video, analyze, analysis],
    edges,
    asset,
    cellAssets: new Map([['video', { ...asset, artifactId: 'video-artifact', id: 'video-artifact', type: 'video', analysisInfo: null }]]),
    status: 'completed',
    error: null,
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

describe('Analysis cell dock panel', () => {
  it('shows the analyzed clip, readable shot rows and one card per LLM call', () => {
    const html = renderAnalysis(analysisAsset())
    inOrder(html, [
      'aria-label="Analyzed clip"',
      'class="analysis-side"',
      'class="analysis-shots"',
      'aria-label="LLM exchanges"',
    ])
    expect(html).toContain('<strong>@c1</strong><small>video · 0:30</small>')
    expect(html).toContain('<dt>Longest</dt><dd>7.3 s · shot 02</dd>')
    expect(html).toContain('normalized · 0:00 – 0:30')
    expect(html).toContain('<strong>City highway, overpass</strong><time>0:04.70 – 0:12</time><span class="analysis-shot-length">7.3 s</span>')
    expect(html).toContain('<span class="analysis-heading-meta">2 calls</span>')
    expect(html).toContain('<article class="dock-card analysis-call" aria-label="Call 02">')
    expect(html).toContain('<dt>Response format</dt><dd><span>Strict JSON schema</span><code>shot_boundaries</code></dd>')
    expect(html.match(/class="dock-button analysis-json-toggle" aria-expanded="false"/gu)).toHaveLength(4)
    expect(html).toContain('aria-label="Analysis view"')
    expect(html).toContain('Delete cell')
  })

  it('keeps the pending state and drops the call cards and view switch without an analysis', () => {
    const html = renderAnalysis({ ...analysisAsset(), analysisInfo: null })
    expect(html).toContain('Analysis pending')
    expect(html).toContain('Run the connected Analyze cell to populate normalized shots.')
    expect(html).not.toContain('aria-label="LLM exchanges"')
    expect(html).not.toContain('aria-label="Analysis view"')
    expect(html).toContain('aria-label="Analyzed clip"')
  })

  it('moves the analysis rules out of index.css onto the dock tokens', () => {
    expect(indexCss).not.toContain('.inspector-analysis-llm')
    expect(indexCss).not.toContain('.inspector-analysis-shots')
    expect(indexCss).not.toContain('.inspector-analysis-content')
    expect(offPalette(analysisCss)).toEqual([])
    expect(pixelFontSizes(analysisCss).filter((size) => size < 11)).toEqual([])
    expect(analysisCss).toContain('font-size: var(--dock-code-font);')
    expect(analysisCss).toContain("grid-template-columns: 320px minmax(0, 1fr) 480px;")
  })
})
