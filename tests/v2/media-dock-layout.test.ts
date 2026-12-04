import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { NotebookCell, NotebookEdge } from 'videobook-engine'
import {
  NotebookCellInspector,
  type NotebookCellInspectorAsset,
} from '@/components/videobook/NotebookCellInspector'

const css = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8')
const mediaCss = readFileSync(new URL('../../src/components/videobook/MediaCellInspector.css', import.meta.url), 'utf8')
const doltCss = readFileSync(new URL('../../src/components/videobook/DoltCellSource.css', import.meta.url), 'utf8')

const videoCell: NotebookCell = {
  id: '01900000-0000-7000-8000-000000000001',
  type: 'video',
  label: 'rooftop-turn',
  slot: { row: 1, column: 4 },
  outputArtifactId: '01900000-0000-7000-8000-000000000002',
}

const videoAsset: NotebookCellInspectorAsset = {
  artifactId: videoCell.outputArtifactId!,
  id: 'rooftop-turn',
  type: 'video',
  mediaUrl: '/files/rooftop/original.mp4',
  thumbnailUrl: '/files/rooftop/thumb.jpg',
  width: 1920,
  height: 1080,
  duration: 8,
  audioInfo: null,
  transcript: {
    plain: { kind: 'plain', languageCode: null, text: 'Keep walking.', wordCount: 2, words: [] },
    elevenlabs: {
      kind: 'timed',
      languageCode: 'eng',
      text: 'Keep walking.',
      wordCount: 2,
      words: [{ text: 'Keep', start: 1, end: 1.4 }, { text: 'walking.', start: 1.5, end: 2 }],
    },
  },
  tags: null,
}

const producer: NotebookCell = {
  id: '01900000-0000-7000-8000-000000000010',
  type: 'generate_video',
  label: 'dolly',
  slot: { row: 0, column: 5 },
  prompt: 'A dolly through @image1',
  provider: 'kie',
  model: 'Kling21RequestSchema',
}

const output: NotebookCell = {
  id: '01900000-0000-7000-8000-000000000011',
  type: 'video',
  label: 'generated video',
  slot: { row: 0, column: 6 },
  inputs: { mediaRole: 'generate-video-output' },
}

const producerEdge: NotebookEdge = {
  id: 'edge-gen',
  source: producer.id,
  target: output.id,
  targetInput: 'media',
}

const handlers = {
  onUpdate: async () => undefined,
  onSetInput: async () => undefined,
  onRun: async () => undefined,
  onDelete: async () => undefined,
  onOpenFullscreen: () => undefined,
}

function render(props: Record<string, unknown>): string {
  return renderToStaticMarkup(createElement(NotebookCellInspector, {
    bookId: 'book',
    notebookId: 'notebook',
    cell: videoCell,
    cells: [videoCell],
    edges: [],
    asset: videoAsset,
    status: 'completed',
    error: null,
    busy: false,
    deleting: false,
    sourceVisible: false,
    ...handlers,
    ...props,
  } as never))
}

function section(html: string, label: string): string {
  const mark = html.indexOf(`aria-label="${label}"`)
  expect(mark, label).toBeGreaterThan(-1)
  const start = html.lastIndexOf('<section', mark)
  return html.slice(start, html.indexOf('</section>', mark))
}

function rule(source: string, selector: string): string {
  const openAt = source.indexOf(`\n${selector} {`)
  expect(openAt, selector).toBeGreaterThan(-1)
  return source.slice(openAt + 1, source.indexOf('\n}', openAt + 1))
}

describe('media dock layout', () => {
  it('draws the toolbar and Delete cell from the standard buttons', () => {
    const html = render({ onTranscribeAsset: () => undefined, onOpenGraphics: () => undefined })
    const toolbar = section(html, 'Media actions')
    expect(toolbar.match(/class="dock-button inspector-media-file-action"/g)?.length).toBe(5)
    expect(toolbar).toContain('<span>Copy file</span>')
    expect(toolbar).toContain('aria-label="Copy video"')
    expect(html).toMatch(/class="dock-button dock-button-danger inspector-delete-cell-button"[^>]*>.*Delete cell/)
    expect(html).not.toContain('danger-button inspector-delete-cell-button')
  })

  it('heads each transcript card with a compact segmented view switch and quiet copy buttons', () => {
    const html = render({ onTranscribeAsset: () => undefined, onDownloadTranscriptSrt: () => undefined })
    const eleven = section(html, 'ElevenLabs Transcript')
    expect(eleven).toContain('class="dock-segmented dock-segmented-compact inspector-transcript-tabs" role="tablist"')
    expect(eleven).toContain('>Text</button>')
    expect(eleven).toContain('class="dock-button-quiet inspector-prompt-copy"')
    expect(eleven).toContain('data-format="cues"')
    expect(section(html, 'GPT-4o Translation')).toContain('data-format="prose"')
  })

  it('labels the tags and offers a dashed add chip', () => {
    const html = render({ assetTools: async () => undefined })
    expect(html).toContain('<span class="inspector-media-field-label" aria-hidden="true">Tags</span>')
    expect(html).toContain('placeholder="+ Add tag"')
    expect(html).toContain('aria-label="Add a tag"')
    expect(rule(mediaCss, '.asset-tag-input-row')).toContain('border: 1px dashed #385847')
    expect(rule(mediaCss, '.asset-tag-chip')).toContain('border-radius: 12px')
  })

  it('splits the source view into History and the Dolt row with a phone switch', () => {
    const html = render({
      sourceVisible: true,
      history: { revisions: [], loading: false, error: null },
    })
    expect(html).toContain('data-pane="dolt"')
    expect(html).toContain('class="dock-segmented inspector-source-switch" role="group" aria-label="Source view"')
    expect(html).toContain('History · 0</button>')
    expect(html).toContain('aria-pressed="true">Dolt row</button>')
    expect(html.indexOf('aria-label="Asset history"')).toBeLessThan(html.indexOf('aria-label="Raw Dolt cells row"'))
    expect(mediaCss).toContain(".inspector-source-split[data-pane='dolt'] .inspector-source-history-pane")
  })

  it('keeps run controls standard and shows the run state in the body only where the header hides it', () => {
    const failed = render({
      cell: output,
      cells: [producer, output],
      edges: [producerEdge],
      asset: undefined,
      runErrors: { [output.id]: 'Provider rejected the request' },
    })
    expect(failed).toMatch(/class="dock-button"[^>]*>.*Retry<\/button>/)
    expect(failed).toMatch(/class="dock-button dock-button-danger"[^>]*>.*Delete<\/button>/)
    expect(failed).toContain('class="dock-status dock-status-error inspector-media-generating-pill"')
    expect(failed).toContain('RUN FAILED')
    expect(rule(mediaCss, '.inspector-media-generating-status > .inspector-media-generating-pill')).toContain('display: none')
  })

  it('moves the media rules out of index.css and keeps them on the dock tokens and palette', () => {
    for (const selector of ['.inspector-media-row-content', '.inspector-made-with', '.asset-tag-chip', '.inspector-dolt-table', '.inspector-history']) {
      expect(css).not.toContain(`\n${selector} {`)
    }
    const sizes = [...`${mediaCss}\n${doltCss}`.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map((match) => Number(match[1]))
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(11)
    expect(`${mediaCss}\n${doltCss}`).not.toContain('var(--muted)')
  })
})
