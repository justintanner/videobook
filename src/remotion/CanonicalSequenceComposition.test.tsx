import { Thumbnail } from '@remotion/player'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Sequence } from 'videobook-engine'
import { graphicsDocumentFromLayers, type GraphicsLayerInput } from '../../server/src/graphics/model'
import { CanonicalSequencePlayer } from '@/components/videobook/CanonicalSequencePlayer'
import {
  CanonicalSequenceComposition,
  type CanonicalSequenceGraphics,
} from './CanonicalSequenceComposition'
import { sequenceDurationFrames } from '@/videobook/timeline-graphics'

const SEQUENCE_ID = '01990000-0000-7000-8000-000000000099'
const VIDEO_TRACK_ID = '01990000-0000-7000-8000-000000000001'
const CAPTION_TRACK_ID = '01990000-0000-7000-8000-000000000002'
const CLIP_ARTIFACT_ID = '01990000-0000-7000-8000-000000000010'
const LOGO_ARTIFACT_ID = '01990000-0000-7000-8000-000000000020'

function makeSequence(options: {
  width?: number
  height?: number
  fps?: number
  clipStartFrame?: number
  clipDurationFrames?: number
  captions?: Sequence['captions']
} = {}): Sequence {
  const fps = options.fps ?? 30
  const clipDurationFrames = options.clipDurationFrames ?? fps * 4
  return {
    sequenceId: SEQUENCE_ID,
    name: 'Main timeline',
    revision: 'rev-1',
    width: options.width ?? 1080,
    height: options.height ?? 1920,
    pixelAspect: { numerator: 1, denominator: 1 },
    frameRate: { numerator: fps, denominator: 1 },
    audioSampleRateHz: 48_000,
    audioChannelLayout: 'stereo',
    backgroundRgba: [0, 0, 0, 255],
    tracks: [
      {
        trackId: VIDEO_TRACK_ID,
        sequenceId: SEQUENCE_ID,
        kind: 'video',
        blendMode: 'normal',
        name: 'V1',
        ordinal: 0,
        enabled: true,
        locked: false,
      },
      {
        trackId: CAPTION_TRACK_ID,
        sequenceId: SEQUENCE_ID,
        kind: 'caption',
        name: 'Captions',
        ordinal: 1,
        enabled: true,
        locked: false,
      },
    ],
    clips: [
      {
        clipId: '01990000-0000-7000-8000-000000000011',
        trackId: VIDEO_TRACK_ID,
        timelineStartFrame: options.clipStartFrame ?? 0,
        durationFrames: clipDurationFrames,
        enabled: true,
        source: {
          kind: 'still',
          artifactId: CLIP_ARTIFACT_ID,
          sourcePath: 'original.png',
          objectHash: 'hash-still',
        },
      },
    ],
    transitions: [],
    captions: options.captions ?? [],
    createdAt: 1,
  }
}

function makeGraphics(
  layers: GraphicsLayerInput[],
  images: CanonicalSequenceGraphics['images'] = {},
): CanonicalSequenceGraphics {
  return {
    document: graphicsDocumentFromLayers(layers),
    images,
  }
}

function renderFrame(
  sequence: Sequence,
  frame: number,
  graphics: CanonicalSequenceGraphics | null,
): string {
  const fps = sequence.frameRate.numerator / sequence.frameRate.denominator
  const durationInFrames = sequenceDurationFrames(sequence)
  return renderToStaticMarkup(
    <Thumbnail
      component={CanonicalSequenceComposition}
      inputProps={{
        sequence,
        assets: [{ artifactId: CLIP_ARTIFACT_ID, mediaUrl: '/files/book/still.png' }],
        graphics,
        defaultFit: 'fit' as const,
      }}
      compositionWidth={sequence.width}
      compositionHeight={sequence.height}
      durationInFrames={durationInFrames}
      fps={fps}
      frameToDisplay={frame}
    />,
  )
}

function overlayMarkup(html: string): string {
  const index = html.indexOf('pointer-events:none')
  return index >= 0 ? html.slice(index) : ''
}

function twoLineCue(
  start: number,
  end: number,
  thai: string,
  english: string,
  extra: Partial<Extract<GraphicsLayerInput, { kind: 'text' }>> = {},
): GraphicsLayerInput {
  return {
    kind: 'text',
    position: { anchor: 'center', x: 0.5, y: 0.3, space: 'frame' },
    plate: { color: '#0B0B0F', opacity: 0.7 },
    items: [
      { text: thai, size: 0.06, shadow: false },
      { text: english, size: 0.035, shadow: false },
    ],
    ...extra,
    timing: { start, end, ...extra.timing },
  }
}

describe('CanonicalSequenceComposition timeline graphics preview', () => {
  it('draws two-line boxed subtitles on their exact frames with no overlap on shared boundaries', () => {
    const sequence = makeSequence({ fps: 30, clipDurationFrames: 120 })
    const graphics = makeGraphics([
      twoLineCue(0.5, 1.5, 'สวัสดี', 'Hello'),
      twoLineCue(1.5, 3, 'ไปกันเถอะ', 'Let us go'),
    ])

    expect(renderFrame(sequence, 0, graphics)).not.toContain('สวัสดี')
    expect(renderFrame(sequence, 14, graphics)).not.toContain('สวัสดี')

    const cueOneStart = renderFrame(sequence, 15, graphics)
    expect(cueOneStart).toContain('สวัสดี')
    expect(cueOneStart).toContain('Hello')
    expect(cueOneStart).toContain('fill="#0B0B0F"')
    expect(cueOneStart).toContain('fill-opacity="0.7"')
    expect(cueOneStart).not.toContain('ไปกันเถอะ')

    const fontSizes = [...cueOneStart.matchAll(/font-size:([\d.]+)px/gu)].map((match) => Number(match[1]))
    expect(fontSizes).toHaveLength(2)
    expect(fontSizes[0]).toBeGreaterThan(fontSizes[1]!)

    const cueOneLast = renderFrame(sequence, 44, graphics)
    expect(cueOneLast).toContain('สวัสดี')
    expect(cueOneLast).not.toContain('ไปกันเถอะ')

    const boundary = renderFrame(sequence, 45, graphics)
    expect(boundary).not.toContain('สวัสดี')
    expect(boundary).toContain('ไปกันเถอะ')
    expect(boundary).toContain('Let us go')

    expect(renderFrame(sequence, 89, graphics)).toContain('ไปกันเถอะ')
    expect(renderFrame(sequence, 90, graphics)).not.toContain('ไปกันเถอะ')
  })

  it('rounds cues to the 24 fps frame grid and keeps adjacent cues off the same frame', () => {
    const sequence = makeSequence({ fps: 24, clipDurationFrames: 48 })
    const graphics = makeGraphics([
      twoLineCue(0.5, 1.2, 'สวัสดีจ้า', 'Hello there'),
      twoLineCue(1.2, 1.8, 'ไปกันเถอะ', 'Let us go'),
    ])

    expect(renderFrame(sequence, 11, graphics)).not.toContain('สวัสดีจ้า')
    expect(renderFrame(sequence, 12, graphics)).toContain('สวัสดีจ้า')
    expect(renderFrame(sequence, 28, graphics)).toContain('สวัสดีจ้า')
    expect(renderFrame(sequence, 28, graphics)).not.toContain('ไปกันเถอะ')

    const handoff = renderFrame(sequence, 29, graphics)
    expect(handoff).not.toContain('สวัสดีจ้า')
    expect(handoff).toContain('ไปกันเถอะ')

    expect(renderFrame(sequence, 42, graphics)).toContain('ไปกันเถอะ')
    expect(renderFrame(sequence, 43, graphics)).not.toContain('ไปกันเถอะ')
  })

  it('applies layer opacity and enter pop and exit fade motions over the cue window', () => {
    const sequence = makeSequence({ fps: 30, clipDurationFrames: 120 })
    const graphics = makeGraphics([
      twoLineCue(3, 3.6, 'ไปกันเถอะ', 'Let us go', {
        opacity: 0.5,
        timing: { enter: 'pop', fade: 0.2 },
      }),
    ])

    expect(renderFrame(sequence, 89, graphics)).not.toContain('ไปกันเถอะ')

    const entering = renderFrame(sequence, 90, graphics)
    expect(entering).toContain('ไปกันเถอะ')
    expect(entering).toContain('scale(0.85)')

    const midPop = renderFrame(sequence, 93, graphics)
    expect(midPop).toContain('scale(0.98125)')

    const settledOverlay = overlayMarkup(renderFrame(sequence, 99, graphics))
    expect(settledOverlay).toContain('ไปกันเถอะ')
    expect(settledOverlay).toContain('opacity:0.5')
    expect(settledOverlay).not.toContain('scale(')

    const exiting = overlayMarkup(renderFrame(sequence, 107, graphics))
    expect(exiting).toContain('ไปกันเถอะ')
    expect(exiting).toMatch(/opacity:0\.16/u)

    expect(renderFrame(sequence, 108, graphics)).not.toContain('ไปกันเถอะ')
  })

  it('draws timeline graphics above plain caption cues', () => {
    const sequence = makeSequence({
      fps: 30,
      clipDurationFrames: 90,
      captions: [
        {
          cueId: '01990000-0000-7000-8000-000000000030',
          trackId: CAPTION_TRACK_ID,
          timelineStartFrame: 15,
          durationFrames: 30,
          text: 'Plain caption cue',
          styleId: 'clean',
        },
      ],
    })
    const graphics = makeGraphics([
      twoLineCue(0.5, 1.5, 'Boxed subtitle', 'Sub line'),
    ])

    const html = renderFrame(sequence, 25, graphics)
    const plainIndex = html.indexOf('Plain caption cue')
    const graphicsIndex = html.indexOf('Boxed subtitle')
    expect(plainIndex).toBeGreaterThan(-1)
    expect(graphicsIndex).toBeGreaterThan(plainIndex)
  })

  it('draws image, box, scrim, and QR layers and skips missing images without crashing', () => {
    const sequence = makeSequence({ fps: 30, clipDurationFrames: 60 })
    const graphics = makeGraphics(
      [
        { kind: 'scrim', edge: 'bottom', height: 0.25, strength: 0.6 },
        { kind: 'box', width: 0.3, height: 0.1, color: '#112233' },
        { kind: 'qr', url: 'https://example.com', size: 0.15 },
        { kind: 'image', artifactId: LOGO_ARTIFACT_ID, size: 0.2 },
        { kind: 'image', artifactId: 'missing-image', size: 0.2 },
      ],
      {
        [LOGO_ARTIFACT_ID]: { src: '/files/book/logo.png', width: 200, height: 100 },
      },
    )

    const overlay = overlayMarkup(renderFrame(sequence, 10, graphics))
    expect(overlay).toContain('linear-gradient(to top')
    expect(overlay).toContain('#112233')
    expect(overlay).toContain('shape-rendering="crispEdges"')
    expect(overlay.match(/<img\b/gu)).toHaveLength(1)
    expect(overlay).toContain('width:216px;height:108px')
  })

  it('keeps subtitles anchored to timeline time when a clip moves', () => {
    const graphics = makeGraphics([twoLineCue(0.5, 1.2, 'สวัสดี', 'Hello')])
    const original = makeSequence({ fps: 30, clipStartFrame: 0, clipDurationFrames: 60 })
    const moved = makeSequence({ fps: 30, clipStartFrame: 30, clipDurationFrames: 60 })

    expect(renderFrame(original, 20, graphics)).toContain('สวัสดี')
    expect(renderFrame(moved, 20, graphics)).toContain('สวัสดี')
    expect(renderFrame(moved, 36, graphics)).not.toContain('สวัสดี')
  })

  it('renders no overlay for empty, hidden, or out-of-range timeline graphics', () => {
    const sequence = makeSequence({ fps: 30, clipDurationFrames: 60 })
    const empty = makeGraphics([])
    const hiddenAndLate = makeGraphics([
      twoLineCue(0.2, 1, 'Hidden', 'Line', { visible: false }),
      twoLineCue(5, 6, 'Late', 'Outside'),
    ])

    expect(renderFrame(sequence, 15, empty)).not.toContain('<svg')
    expect(renderFrame(sequence, 15, hiddenAndLate)).not.toContain('<svg')
  })

  it('draws the timeline graphics inside CanonicalSequencePlayer at initialFrame', () => {
    const sequence = makeSequence({ fps: 30, clipDurationFrames: 90 })
    const graphics = makeGraphics([twoLineCue(0.5, 1.5, 'สวัสดี', 'Hello')])
    const assets = [{ artifactId: CLIP_ARTIFACT_ID, mediaUrl: '/files/book/still.png' }]

    const atZero = renderToStaticMarkup(
      <CanonicalSequencePlayer
        sequence={sequence}
        assets={assets}
        graphics={graphics}
        initialFrame={0}
        onFrameUpdate={() => undefined}
        onKeyboardAction={() => undefined}
      />,
    )
    const atCue = renderToStaticMarkup(
      <CanonicalSequencePlayer
        sequence={sequence}
        assets={assets}
        graphics={graphics}
        initialFrame={25}
        onFrameUpdate={() => undefined}
        onKeyboardAction={() => undefined}
      />,
    )

    expect(atZero).not.toContain('สวัสดี')
    expect(atCue).toContain('สวัสดี')
    expect(atCue).toContain('Hello')
    expect(atCue).toContain('fill="#0B0B0F"')
  })
})
