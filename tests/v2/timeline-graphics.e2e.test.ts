import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FFMPEG } from '../../server/src/ffmpeg.js'
import type { GraphicsRect, GraphicsTextLayout } from '../../server/src/graphics/layout.js'
import { layoutGraphics } from '../../server/src/graphics/layout.js'
import type { GraphicsDocument } from '../../server/src/graphics/model.js'
import { testBudget } from '../../server/src/test-budget.js'
import { TimelineBook } from './timeline-graphics-fixture.js'
import type { SavedGraphics, TimelineExport } from './timeline-graphics-fixture.js'

const execFileAsync = promisify(execFile)
const FRAME = { width: 1080, height: 1920 }
const PLATE = [224, 160, 32] as const
const CHANGED = 14
const BRIGHT = 150
const BAND = { x: 90, y: 440, width: 900, height: 272 }

const cue = (start: number, end: number, thai: string, english: string, extra: Record<string, unknown> = {}) => ({
  op: 'add_layer',
  layer: {
    kind: 'text',
    position: { anchor: 'center', x: 0.5, y: 0.3, space: 'frame' },
    plate: { color: '#E0A020', opacity: 0.8 },
    items: [{ text: thai, size: 0.08, shadow: false }, { text: english, size: 0.04, shadow: false }],
    ...extra,
    timing: { start, end, ...(extra.timing as Record<string, unknown> | undefined) },
  },
})

const CUES = [
  cue(0.5, 1.2, 'สวัสดีจ้า', 'Hello there'),
  cue(1.7, 2.5, 'น้ำแข็งใส', 'Shaved ice'),
  cue(3, 3.6, 'ไปกันเถอะ', 'Let us go', { opacity: 0.5, timing: { enter: 'pop', fade: 0.2 } }),
]

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from }, (_, index) => from + index)
}

async function raw(path: string, filter: string, pixelFormat: string, options: string[] = []): Promise<Buffer> {
  const { stdout } = await execFileAsync(FFMPEG, [
    '-v', 'error', '-i', path, '-an', '-vf', filter, ...options, '-f', 'rawvideo', '-pix_fmt', pixelFormat, 'pipe:1',
  ], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 })
  return stdout
}

function frameRgb(path: string, frame: number): Promise<Buffer> {
  return raw(path, `select=eq(n\\,${frame}),scale=in_range=tv:out_range=pc`, 'rgb24', ['-frames:v', '1'])
}

async function changedPixelsPerFrame(burned: string, plain: string): Promise<number[]> {
  const crop = `crop=${BAND.width}:${BAND.height}:${BAND.x}:${BAND.y},scale=450:136:flags=area`
  const [left, right] = await Promise.all([raw(burned, crop, 'gray'), raw(plain, crop, 'gray')])
  expect(left.length).toBe(right.length)
  const size = 450 * 136
  return range(0, left.length / size).map((frame) =>
    range(frame * size, (frame + 1) * size).filter((at) => Math.abs(left[at]! - right[at]!) > CHANGED).length)
}

function changedBox(burned: Buffer, plain: Buffer): GraphicsRect {
  const box = { left: FRAME.width, top: FRAME.height, right: -1, bottom: -1 }
  for (let at = 0; at < burned.length; at += 3) {
    const difference = Math.max(...[0, 1, 2].map((channel) => Math.abs(burned[at + channel]! - plain[at + channel]!)))
    if (difference <= 40) continue
    const x = (at / 3) % FRAME.width
    const y = Math.floor(at / 3 / FRAME.width)
    box.left = Math.min(box.left, x)
    box.right = Math.max(box.right, x)
    box.top = Math.min(box.top, y)
    box.bottom = Math.max(box.bottom, y)
  }
  return { x: box.left, y: box.top, width: box.right - box.left + 1, height: box.bottom - box.top + 1 }
}

function pixel(pixels: Buffer, x: number, y: number): number[] {
  const at = (Math.round(y) * FRAME.width + Math.round(x)) * 3
  return [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!]
}

function brightMask(pixels: Buffer, area: GraphicsRect): boolean[] {
  return range(Math.floor(area.y), Math.ceil(area.y + area.height)).flatMap((y) =>
    range(Math.floor(area.x), Math.ceil(area.x + area.width)).map((x) => Math.min(...pixel(pixels, x, y)) > BRIGHT))
}

function brightHeight(pixels: Buffer, area: GraphicsRect): number {
  const rows = range(Math.floor(area.y), Math.ceil(area.y + area.height)).filter((y) =>
    brightMask(pixels, { ...area, y, height: 1 }).some(Boolean))
  return rows.length === 0 ? 0 : rows.at(-1)! - rows[0]! + 1
}

function blended(background: readonly number[], opacity: number): number[] {
  return background.map((value, channel) => value * (1 - opacity) + PLATE[channel]! * opacity)
}

function expectNear(actual: readonly number[], expected: readonly number[], tolerance: number): void {
  actual.forEach((value, channel) => expect(Math.abs(value - expected[channel]!), `${actual.join()} near ${expected.join()}`).toBeLessThanOrEqual(tolerance))
}

async function framesShown(video: TimelineExport, baseline: TimelineExport): Promise<{ none: number[]; full: number[] }> {
  const changed = await changedPixelsPerFrame(video.path, baseline.path)
  const settled = Math.max(...changed)
  return {
    none: range(0, changed.length).filter((frame) => changed[frame]! < 20),
    full: range(0, changed.length).filter((frame) => changed[frame]! > settled * 0.6),
  }
}

describe('timeline graphics burned into an export', () => {
  let book: TimelineBook
  let clips: string[]
  let document: GraphicsDocument
  let burned: TimelineExport
  let plain: TimelineExport

  beforeAll(async () => {
    book = await TimelineBook.open()
    clips = [await book.clip('first', '0x2060a0', 2), await book.clip('second', '0x208040', 2)]
    await book.edit({ kind: 'insert', artifact_id: clips[0], timeline_start_frame: 0 })
    await book.edit({ kind: 'insert', artifact_id: clips[1], timeline_start_frame: 60 })
    const fresh = await book.call<SavedGraphics>('video_graphics', { op: 'get', asset_id: clips[0] })
    await book.call('video_graphics', {
      op: 'update', asset_id: clips[0], expected_revision: fresh.revision,
      edits: [...fresh.document.layers.map((layer) => ({ op: 'remove_layer', layer_id: layer.id })), ...CUES],
    })
    document = (await book.call<SavedGraphics>('video_graphics', { op: 'get', asset_id: clips[0] })).document
    await book.saveGraphics({ document })
    burned = await book.export('burn-in')
    plain = await book.export('omit')
  }, testBudget(400_000))

  afterAll(async () => {
    await book?.close()
  }, testBudget(60_000))

  function lineAreas(index: number, box: GraphicsRect): GraphicsRect[] {
    const layouts = layoutGraphics({ document, frame: FRAME, measure: (text, font) => text.length * font.size * 0.4 })
    return (layouts[index] as GraphicsTextLayout).items.map((item) => ({ x: box.x + 8, width: box.width - 16, y: item.box.y, height: item.box.height }))
  }

  it('draws each cue on exactly its own frames', async () => {
    const { none, full } = await framesShown(burned, plain)
    expect(none.filter((frame) => frame < 90 || frame > 107)).toEqual([...range(0, 15), ...range(36, 51), ...range(75, 90), ...range(108, 120)])
    expect(none.filter((frame) => frame > 90 && frame < 107)).toEqual([])
    expect(full).toEqual(expect.arrayContaining([...range(15, 36), ...range(51, 75), ...range(96, 102)]))
  })

  it('puts two lines, the second one smaller, on the box at the chosen place and opacity', async () => {
    for (const { index, frame, background, opacity } of [
      { index: 0, frame: 25, background: [0x20, 0x60, 0xa0], opacity: 0.8 },
      { index: 1, frame: 65, background: [0x20, 0x80, 0x40], opacity: 0.8 },
      { index: 2, frame: 99, background: [0x20, 0x80, 0x40], opacity: 0.4 },
    ]) {
      const [withCue, without] = await Promise.all([frameRgb(burned.path, frame), frameRgb(plain.path, frame)])
      const box = changedBox(withCue, without)
      expect(Math.abs(box.x + box.width / 2 - FRAME.width * 0.5)).toBeLessThanOrEqual(3)
      expect(Math.abs(box.y + box.height / 2 - FRAME.height * 0.3)).toBeLessThanOrEqual(3)
      expectNear(pixel(withCue, box.x + 12, box.y + box.height / 2), blended(background, opacity), 12)
      const [thai, english] = lineAreas(index, box)
      if (opacity < 0.8) continue
      expect(brightHeight(withCue, thai!)).toBeGreaterThan(50)
      expect(brightHeight(withCue, english!)).toBeGreaterThan(20)
      expect(brightHeight(withCue, english!)).toBeLessThan(brightHeight(withCue, thai!) * 0.7)
    }
  }, testBudget(120_000))

  it('draws Thai as letters, not as empty boxes', async () => {
    const [first, second] = await Promise.all([frameRgb(burned.path, 25), frameRgb(burned.path, 65)])
    const [area] = lineAreas(0, { x: 300, y: 0, width: 480, height: 0 })
    const [left, right] = [brightMask(first, area!), brightMask(second, area!)]
    const either = left.filter((value, at) => value || right[at]).length
    const both = left.filter((value, at) => value && right[at]).length
    expect([...'สวัสดีจ้า']).toHaveLength([...'น้ำแข็งใส'].length)
    expect(either).toBeGreaterThan(4000)
    expect(both / either).toBeLessThan(0.6)
  }, testBudget(120_000))

  it('keeps every cue at its timeline time after a clip is moved', async () => {
    const before = await framesShown(burned, plain)
    const sequence = await book.call<{ clips: Array<{ clipId: string; trackId: string; timelineStartFrame: number }> }>('get_primary_sequence')
    const second = sequence.clips.find((clip) => clip.timelineStartFrame === 60)!
    const moved = await book.edit({ kind: 'move', clip_id: second.clipId, track_id: second.trackId, timeline_start_frame: 75 })
    expect(moved.sequence.clips.map((clip) => clip.timelineStartFrame).sort((left, right) => left - right)).toEqual([0, 75])
    expect((await book.readGraphics()).document).toEqual(document)
    const [again, baseline] = [await book.export('burn-in'), await book.export('omit')]
    const after = await framesShown(again, baseline)
    expect(after.full).toEqual(before.full)
    expect(after.none).toEqual([...before.none, ...range(120, 135)])
    expectNear(pixel(await frameRgb(again.path, 65), 20, 20), [0, 0, 0], 6)
  }, testBudget(400_000))
})

describe('timeline graphics on a 24 fps timeline', () => {
  let book: TimelineBook

  beforeAll(async () => {
    book = await TimelineBook.open()
  }, testBudget(60_000))

  afterAll(async () => {
    await book?.close()
  }, testBudget(60_000))

  it('rounds a cue to the nearest frames and gives neighbouring cues no shared frame', async () => {
    await book.call('set_sequence_frame_rate', { frame_rate: 24 })
    await book.edit({ kind: 'insert', artifact_id: await book.clip('flow', '0x2060a0', 2), timeline_start_frame: 0 })
    await book.saveGraphics({ edits: [cue(0.5, 1.2, 'สวัสดีจ้า', 'Hello there')] })
    const [burned, plain] = [await book.export('burn-in'), await book.export('omit')]
    const { none, full } = await framesShown(burned, plain)
    expect(full).toEqual(range(12, 29))
    expect(none).toEqual([...range(0, 12), ...range(29, 48)])
    await book.saveGraphics({ edits: [cue(1.2, 1.8, 'สวัสดีจ้า', 'Hello there')] })
    const both = await framesShown(await book.export('burn-in'), plain)
    expect(both.full).toEqual(range(12, 43))
  }, testBudget(400_000))
})
