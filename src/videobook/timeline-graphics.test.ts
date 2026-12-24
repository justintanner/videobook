import { describe, expect, it } from 'vitest'
import { emptyGraphicsDocument, graphicsDocumentFromLayers } from '../../server/src/graphics/model'
import { parseTimelineGraphicsRead } from './timeline-graphics'
import { asInitialWorkspace } from './workspace-responses'

describe('parseTimelineGraphicsRead', () => {
  it('parses an empty timeline graphics response', () => {
    const empty = emptyGraphicsDocument()
    const parsed = parseTimelineGraphicsRead({
      timeline: true,
      saved: false,
      revision: 'default:abc',
      updated_at: null,
      document: empty,
    })

    expect(parsed).toEqual({
      revision: 'default:abc',
      saved: false,
      updatedAt: null,
      document: empty,
      images: {},
    })
  })

  it('parses layers and converts valid images into GraphicsOverlayImages', () => {
    const document = graphicsDocumentFromLayers([
      {
        kind: 'text',
        timing: { start: 0.5, end: 1.5 },
        plate: { color: '#0B0B0F', opacity: 0.7 },
        items: [{ text: 'สวัสดี', size: 0.06 }, { text: 'Hello', size: 0.035 }],
      },
      { kind: 'image', artifactId: 'img-ok' },
      { kind: 'image', artifactId: 'img-incomplete' },
    ])
    const parsed = parseTimelineGraphicsRead({
      timeline: true,
      saved: true,
      revision: 'rev-2',
      updated_at: '2026-12-24T09:00:00.000Z',
      document,
      images: {
        'img-ok': { label: 'Logo', url: '/files/book/logo.png', width: 120, height: 60 },
        'img-incomplete': { label: 'Broken', url: '/files/book/broken.png', width: null, height: 60 },
      },
    })

    expect(parsed).toEqual({
      revision: 'rev-2',
      saved: true,
      updatedAt: '2026-12-24T09:00:00.000Z',
      document,
      images: {
        'img-ok': { src: '/files/book/logo.png', width: 120, height: 60 },
      },
    })
  })

  it('loads all 200 timed layers in preview and rejects a document over the timeline limit', () => {
    const response = { timeline: true, saved: true, revision: 'rev-full', updated_at: null }
    const cues = Array.from({ length: 201 }, (_, i) => ({
      kind: 'text' as const,
      timing: { start: i, end: i + 1 },
      items: [{ text: `Subtitle ${i + 1}` }],
    }))
    const document = graphicsDocumentFromLayers(cues.slice(0, 200))
    expect(parseTimelineGraphicsRead({ ...response, document })?.document).toEqual(document)
    expect(parseTimelineGraphicsRead({ ...response, document: graphicsDocumentFromLayers(cues) })).toBeNull()
  })

  it('rejects non-timeline or malformed payloads', () => {
    expect(parseTimelineGraphicsRead(null)).toBeNull()
    expect(parseTimelineGraphicsRead({ timeline: false, saved: false, revision: 'r', updated_at: null, document: emptyGraphicsDocument() })).toBeNull()
    expect(parseTimelineGraphicsRead({ timeline: true, saved: true, revision: 'r', updated_at: null, document: { version: 99 } })).toBeNull()
  })

  it('decodes timelineGraphics in asInitialWorkspace', () => {
    const document = graphicsDocumentFromLayers([
      { kind: 'text', timing: { start: 1, end: 2 }, items: [{ text: 'Line 1' }] },
    ])
    const workspace = asInitialWorkspace({
      bookValue: [],
      commandValue: [],
      chatModelValue: null,
      bookId: 'book-1',
      notebookValue: [],
      notebookId: '',
      assetValue: [],
      sequenceValue: null,
      timelineGraphicsValue: {
        timeline: true,
        saved: true,
        revision: 'rev-initial',
        updated_at: '2026-12-24T09:00:00.000Z',
        document,
        images: {},
      },
      jobValue: [],
      ingestStatusValue: [],
      actionValue: [],
    })

    expect(workspace?.timelineGraphics).toEqual({
      revision: 'rev-initial',
      saved: true,
      updatedAt: '2026-12-24T09:00:00.000Z',
      document,
      images: {},
    })
  })
})
