export const CONFIRM_SHEET_COMPACT_MAX_WIDTH_PX = 600

export const CONFIRM_SHEET_COMPACT_QUERY = `(max-width: ${CONFIRM_SHEET_COMPACT_MAX_WIDTH_PX}px)`

export type ConfirmSheetTone = 'video' | 'image' | 'audio' | 'post' | 'review' | 'neutral'

const TONE_BY_KIND: Readonly<Record<string, ConfirmSheetTone>> = {
  'auto-edit': 'video',
  frame: 'image',
  generation: 'video',
  graphics: 'video',
  post: 'post',
  'post-delivery': 'post',
  split: 'video',
  subtitles: 'audio',
  transcribe: 'audio',
  'video-cleanup': 'image',
}

export function confirmSheetTone(kind: string): ConfirmSheetTone {
  return TONE_BY_KIND[kind] ?? 'neutral'
}

export function confirmSheetToolTag(tool: string): string {
  return tool.replace(/[_-]+/g, ' ').trim().toUpperCase()
}
