import type { DockTone } from './dock-chrome'

export const CONFIRM_SHEET_COMPACT_MAX_WIDTH_PX = 600

export const CONFIRM_SHEET_COMPACT_QUERY = `(max-width: ${CONFIRM_SHEET_COMPACT_MAX_WIDTH_PX}px)`

const CONFIRM_SHEET_NARROW_MAX_WIDTH_PX = 900

export const CONFIRM_SHEET_NARROW_QUERY = `(max-width: ${CONFIRM_SHEET_NARROW_MAX_WIDTH_PX}px)`

export const CONFIRM_SHEET_TOUCH_QUERY = '(pointer: coarse)'

export interface ConfirmSheetChrome {
  compact: boolean
  narrow: boolean
  touch: boolean
}

export interface ConfirmSheetReadyParts {
  effect: boolean
  keys: boolean
}

export function confirmSheetReadyParts(chrome: ConfirmSheetChrome): ConfirmSheetReadyParts {
  const keys = !chrome.touch && !chrome.narrow && !chrome.compact
  return { effect: !keys, keys }
}

export function confirmSheetEffectInHeader(chrome: ConfirmSheetChrome): boolean {
  return !chrome.narrow && !chrome.compact
}

const TONE_BY_KIND: Readonly<Record<string, DockTone>> = {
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

export function confirmSheetTone(kind: string): DockTone {
  return TONE_BY_KIND[kind] ?? 'neutral'
}

export function confirmSheetToolTag(tool: string): string {
  return tool.replace(/[_-]+/g, ' ').trim().toUpperCase()
}
