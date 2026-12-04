import { describe, expect, it } from 'vitest'
import {
  CONFIRM_SHEET_COMPACT_MAX_WIDTH_PX,
  CONFIRM_SHEET_COMPACT_QUERY,
  CONFIRM_SHEET_NARROW_QUERY,
  CONFIRM_SHEET_TOUCH_QUERY,
  confirmSheetEffectInHeader,
  confirmSheetReadyParts,
  confirmSheetTone,
  confirmSheetToolTag,
  type ConfirmSheetChrome,
} from './confirm-sheet-chrome'

const desktop: ConfirmSheetChrome = { compact: false, narrow: false, touch: false }
const narrowWindow: ConfirmSheetChrome = { compact: false, narrow: true, touch: false }
const tablet: ConfirmSheetChrome = { compact: false, narrow: false, touch: true }
const phone: ConfirmSheetChrome = { compact: true, narrow: true, touch: true }

describe('confirm sheet chrome', () => {
  it('switches to the phone layout at the width the stylesheet uses', () => {
    expect(CONFIRM_SHEET_COMPACT_MAX_WIDTH_PX).toBe(600)
    expect(CONFIRM_SHEET_COMPACT_QUERY).toBe('(max-width: 600px)')
  })

  it('moves the effect out of a header too narrow to hold it', () => {
    expect(CONFIRM_SHEET_NARROW_QUERY).toBe('(max-width: 900px)')
    expect(confirmSheetEffectInHeader(desktop)).toBe(true)
    expect(confirmSheetEffectInHeader(tablet)).toBe(true)
    expect(confirmSheetEffectInHeader(narrowWindow)).toBe(false)
    expect(confirmSheetEffectInHeader(phone)).toBe(false)
  })

  it('shows the keys only where there is a keyboard and room, and the effect everywhere else', () => {
    expect(CONFIRM_SHEET_TOUCH_QUERY).toBe('(pointer: coarse)')
    expect(confirmSheetReadyParts(desktop)).toEqual({ effect: false, keys: true })
    expect(confirmSheetReadyParts(tablet)).toEqual({ effect: true, keys: false })
    expect(confirmSheetReadyParts(narrowWindow)).toEqual({ effect: true, keys: false })
    expect(confirmSheetReadyParts(phone)).toEqual({ effect: true, keys: false })
  })

  it('tints the kind badge with the medium the action produces', () => {
    expect(confirmSheetTone('generation')).toBe('video')
    expect(confirmSheetTone('split')).toBe('video')
    expect(confirmSheetTone('frame')).toBe('image')
    expect(confirmSheetTone('video-cleanup')).toBe('image')
    expect(confirmSheetTone('transcribe')).toBe('audio')
    expect(confirmSheetTone('subtitles')).toBe('audio')
    expect(confirmSheetTone('post')).toBe('post')
    expect(confirmSheetTone('post-delivery')).toBe('post')
  })

  it('falls back to a neutral badge for kinds without a medium', () => {
    expect(confirmSheetTone('routed')).toBe('neutral')
    expect(confirmSheetTone('notebook')).toBe('neutral')
    expect(confirmSheetTone('workspace-action')).toBe('neutral')
  })

  it('names a tool in words instead of its snake_case id', () => {
    expect(confirmSheetToolTag('change_video_speed')).toBe('CHANGE VIDEO SPEED')
    expect(confirmSheetToolTag('dub_video')).toBe('DUB VIDEO')
    expect(confirmSheetToolTag('generate_kie_seedance_2_5_video')).toBe('GENERATE KIE SEEDANCE 2 5 VIDEO')
    expect(confirmSheetToolTag('post')).toBe('POST')
  })
})
