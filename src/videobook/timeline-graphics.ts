import type { Sequence } from 'videobook-engine'
import { z } from 'zod'
import { parseGraphicsDocument, type GraphicsDocument } from '../../server/src/graphics/model'
import { graphicsOverlayImages, type GraphicsOverlayImages } from './graphics-model'

const timelineGraphicsImageSchema = z.object({
  label: z.string().nullable().default(null),
  url: z.string().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
})

const timelineGraphicsReadSchema = z.object({
  timeline: z.literal(true),
  saved: z.boolean(),
  revision: z.string(),
  updated_at: z.string().nullable(),
  document: z.unknown(),
  images: z.record(z.string(), timelineGraphicsImageSchema).default({}),
})

export interface TimelineGraphicsSnapshot {
  revision: string
  saved: boolean
  updatedAt: string | null
  document: GraphicsDocument
  images: GraphicsOverlayImages
}

export function sequenceDurationFrames(sequence: Sequence): number {
  return Math.max(
    1,
    ...sequence.clips.map((clip) =>
      clip.timelineStartFrame + clip.durationFrames),
    ...sequence.captions.map((cue) =>
      cue.timelineStartFrame + cue.durationFrames),
  )
}

export function parseTimelineGraphicsRead(value: unknown): TimelineGraphicsSnapshot | null {
  const parsed = timelineGraphicsReadSchema.safeParse(value)
  if (!parsed.success) return null
  const document = parseGraphicsDocument(parsed.data.document, 'timeline')
  if (!document.ok) return null
  return {
    revision: parsed.data.revision,
    saved: parsed.data.saved,
    updatedAt: parsed.data.updated_at,
    document: document.document,
    images: graphicsOverlayImages({ images: parsed.data.images }),
  }
}
