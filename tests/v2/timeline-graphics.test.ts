import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { testBudget } from '../../server/src/test-budget.js'
import { TimelineBook } from './timeline-graphics-fixture.js'
import type { SavedGraphics } from './timeline-graphics-fixture.js'

const cue = (start: number, end: number, thai: string, english: string) => ({
  kind: 'text',
  position: { anchor: 'center', x: 0.5, y: 0.3, space: 'frame' },
  plate: { color: '#0B0B0F', opacity: 0.7 },
  timing: { start, end },
  items: [{ text: thai, size: 0.06 }, { text: english, size: 0.035 }],
})
const addLayer = (layer: Record<string, unknown>) => ({ op: 'add_layer', layer })

interface Validation {
  valid: boolean
  graphics: { revision: string; layers: number } | null
  errors: Array<{ code: string; layerId?: string }>
  warnings: Array<{ code: string; layerId?: string }>
}

describe('timeline graphics', () => {
  let book: TimelineBook

  beforeEach(async () => {
    book = await TimelineBook.open()
  })

  afterEach(async () => {
    await book?.close()
  })

  const validate = (captions: string) => book.call<Validation>('validate_sequence_export', book.exportSettings(captions))

  it('starts empty, saves edits against the revision and reads them back', async () => {
    const empty = await book.readGraphics()
    expect(empty).toMatchObject({ timeline: true, saved: false, document: { version: 1, layers: [], nextId: 1 }, images: {} })
    const saved = await book.saveGraphics({ edits: [addLayer(cue(1, 3, 'สวัสดี', 'Hello'))] })
    expect(saved.document.layers).toMatchObject([{
      kind: 'text', timing: { start: 1, end: 3 }, plate: { color: '#0B0B0F', opacity: 0.7 },
      items: [{ text: 'สวัสดี', size: 0.06 }, { text: 'Hello', size: 0.035 }],
    }])
    expect(await book.readGraphics()).toMatchObject({ saved: true, revision: saved.revision, document: saved.document })
    expect(await book.refusal('video_graphics', { op: 'update', timeline: true, expected_revision: empty.revision, edits: [] }))
      .toMatchObject({ status: 'conflict', revision: saved.revision })
  })

  it('takes the document of a video as it is', async () => {
    const assetId = await book.clip('street', 'gray', 1)
    const fresh = await book.call<SavedGraphics>('video_graphics', { op: 'get', asset_id: assetId })
    await book.call('video_graphics', {
      op: 'update', asset_id: assetId, expected_revision: fresh.revision, edits: [addLayer(cue(0.2, 0.8, 'สวัสดี', 'Hello'))],
    })
    const video = await book.call<SavedGraphics>('video_graphics', { op: 'get', asset_id: assetId })
    const moved = await book.saveGraphics({ document: video.document })
    expect(moved.document).toEqual(video.document)
    expect((await book.call<SavedGraphics>('video_graphics', { op: 'get', asset_id: assetId })).revision).toBe(video.revision)
  })

  it('refuses what the timeline cannot do and saves nothing', async () => {
    const { revision } = await book.readGraphics()
    const refuse = (args: Record<string, unknown>) => book.refusal('video_graphics', { timeline: true, ...args })
    expect(await refuse({ op: 'render' })).toMatchObject({ status: 'invalid', message: expect.stringMatching(/enqueue_sequence_export/u) })
    expect(await refuse({ op: 'get', asset_id: '@a1' })).toMatchObject({ status: 'invalid', message: expect.stringMatching(/asset_id/u) })
    expect(await refuse({ op: 'update', edits: [] })).toMatchObject({ message: expect.stringMatching(/expected_revision/u) })
    expect(await refuse({ op: 'update', expected_revision: revision })).toMatchObject({ message: expect.stringMatching(/edits or document/u) })
    expect(await refuse({ op: 'update', expected_revision: revision, edits: [addLayer({ kind: 'image', artifactId: 'missing' })] }))
      .toMatchObject({ status: 'invalid', message: expect.stringMatching(/not an image artifact/u) })
    expect(await book.readGraphics()).toMatchObject({ saved: false, revision })
  })

  it('keeps the graphics when the editor saves, moves a clip and restores an older cut', async () => {
    const assetId = await book.clip('street', 'gray', 1)
    const saved = await book.saveGraphics({ edits: [addLayer(cue(0.2, 0.8, 'สวัสดี', 'Hello'))] })
    const inserted = await book.edit({ kind: 'insert', artifact_id: assetId, timeline_start_frame: 0 })
    const [clip] = inserted.sequence.clips
    const moved = await book.edit({ kind: 'move', clip_id: clip!.clipId, track_id: clip!.trackId, timeline_start_frame: 15 })
    expect(moved.sequence.clips[0]!.timelineStartFrame).toBe(15)
    await book.call('restore_edit_action', {
      target_action_id: moved.actionId, base_revision: book.engine.head, actor: 'timeline-graphics-test', source_surface: 'ui',
    })
    expect(await book.readGraphics()).toMatchObject({ saved: true, revision: saved.revision, document: saved.document })
  })

  it('writes a plain sidecar from the cues and the timed text as they were when queued', async () => {
    const assetId = await book.clip('street', 'gray', 2)
    await book.edit({ kind: 'insert', artifact_id: assetId, timeline_start_frame: 0 })
    await book.edit({ kind: 'caption', timeline_start_frame: 30, duration_frames: 15, text: 'Plain cue', style_id: 'clean' })
    const saved = await book.saveGraphics({ edits: [
      addLayer(cue(1.6, 1.9, 'ไปกันเถอะ', 'Let us go')),
      addLayer(cue(0.2, 0.8, 'สวัสดี', 'Hello')),
      addLayer({ kind: 'text', items: [{ text: '@handle' }] }),
      addLayer({ ...cue(0.2, 0.8, 'ซ่อน', 'Hidden'), visible: false }),
    ] })
    const revision = book.engine.head
    expect(await book.queueExport('sidecar')).toMatchObject({ status: 'enqueued', graphics: { revision: saved.revision, layers: 4 } })
    await book.saveGraphics({ document: { version: 1, layers: [], nextId: 1 } })
    const sidecar = await book.finishedExport('sidecar', revision)
    expect(await readFile(join(sidecar.directory, 'captions.vtt'), 'utf8')).toBe([
      'WEBVTT', '',
      '00:00:00.200 --> 00:00:00.800', 'สวัสดี', 'Hello', '',
      '00:00:01.000 --> 00:00:01.500', 'Plain cue', '',
      '00:00:01.600 --> 00:00:01.900', 'ไปกันเถอะ', 'Let us go', '',
    ].join('\n'))
    expect(sidecar.provenance.graphics).toEqual({ revision: saved.revision, document: saved.document })
  }, testBudget(90_000))

  it('leaves the graphics out of an omit export', async () => {
    const assetId = await book.clip('street', 'gray', 1)
    await book.edit({ kind: 'insert', artifact_id: assetId, timeline_start_frame: 0 })
    await book.saveGraphics({ edits: [addLayer(cue(0.2, 0.8, 'สวัสดี', 'Hello'))] })
    expect(await validate('omit')).toMatchObject({ valid: true, graphics: null, warnings: [] })
    expect((await book.export('omit')).provenance.graphics).toBeUndefined()
  }, testBudget(90_000))

  it('reports a layer outside the timeline and an image that is gone before the export is queued', async () => {
    const assetId = await book.clip('street', 'gray', 1)
    await book.edit({ kind: 'insert', artifact_id: assetId, timeline_start_frame: 0 })
    const logo = await book.engine.artifacts.create('image', 'logo')
    if (!logo.ok) throw new Error(logo.error.message)
    const { artifactId } = logo.value
    const png = await sharp({ create: { width: 40, height: 20, channels: 4, background: '#E11D48' } }).png().toBuffer()
    expect((await book.engine.files.write(artifactId, 'original.png', png)).ok).toBe(true)
    await book.saveGraphics({ edits: [addLayer(cue(5, 6, 'สาย', 'Late')), addLayer({ kind: 'image', artifactId })] })
    expect(await book.readGraphics()).toMatchObject({
      images: {
        [artifactId]: {
          label: 'logo',
          url: expect.stringContaining(artifactId),
          width: 40,
          height: 20,
        },
      },
    })
    expect(await validate('burn-in')).toMatchObject({
      valid: true, graphics: { layers: 2 }, errors: [], warnings: [{ code: 'GRAPHICS_OUTSIDE_TIMELINE', layerId: 'l1' }],
    })
    expect((await book.engine.files.delete(artifactId, 'original.png')).ok).toBe(true)
    expect(await validate('burn-in')).toMatchObject({ valid: false, errors: [{ code: 'MISSING_GRAPHICS_IMAGE', layerId: 'l4' }] })
    expect(await book.call('enqueue_sequence_export', { ...book.exportSettings('burn-in'), confirm: true })).toMatchObject({ kind: 'invalid-export' })
    expect(await validate('sidecar')).toMatchObject({ valid: true, errors: [] })
  })
})
