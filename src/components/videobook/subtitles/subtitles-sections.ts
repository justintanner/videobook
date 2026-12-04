import { DEFAULT_CAPTION_POSITIONS } from '../../../../server/src/captions/layout'
import type { CaptionAspect, CaptionDocument, CaptionPreset, CaptionStyle } from '../../../../server/src/captions/model'
import { subtitleLanguageName } from '../../../../server/src/subtitle-languages'

export type SubtitlesLayout = 'columns' | 'tabs' | 'compact'
export type SubtitlesSection = 'look' | 'position' | 'timing' | 'languages' | 'faces'
export type SubtitlesTab = 'transcript' | 'look' | 'position' | 'timing' | 'languages'
export type SubtitlePositionTarget = 'all' | 'phrase'

export interface SubtitlePosition {
  value: number
  explicit: boolean
}

export interface SubtitlesPanelProps {
  id: string
  role: 'tabpanel'
  'aria-labelledby': string
}

export const SUBTITLES_TABS: readonly SubtitlesTab[] = ['transcript', 'look', 'position', 'timing', 'languages']

export const SUBTITLE_PRESET_LABELS: Record<CaptionPreset, string> = { karaoke: 'Karaoke', stack: 'Stack', punch: 'Punch' }

const ALL_SECTIONS: readonly SubtitlesSection[] = ['look', 'position', 'timing', 'languages', 'faces']

const TAB_SECTIONS: Record<SubtitlesTab, readonly SubtitlesSection[]> = {
  transcript: [],
  look: ['look'],
  position: ['position', 'faces'],
  timing: ['timing'],
  languages: ['languages'],
}

const TAB_LABELS: Record<SubtitlesTab, string> = {
  transcript: 'Transcript',
  look: 'Look',
  position: 'Position',
  timing: 'Timing',
  languages: 'Languages',
}

export function subtitlesLayout(compact: boolean, tabs: boolean): SubtitlesLayout {
  if (compact) return 'compact'
  return tabs ? 'tabs' : 'columns'
}

export function subtitlesTabId(prefix: string, tab: SubtitlesTab): string {
  return `${prefix}-tab-${tab}`
}

export function subtitlesTabLabel(tab: SubtitlesTab, compact: boolean): string {
  if (tab === 'transcript' && compact) return 'Words'
  return TAB_LABELS[tab]
}

export function subtitlesVisibleSections(layout: SubtitlesLayout, tab: SubtitlesTab): readonly SubtitlesSection[] {
  return layout === 'columns' ? ALL_SECTIONS : TAB_SECTIONS[tab]
}

export function subtitlesShowsTranscript(layout: SubtitlesLayout, tab: SubtitlesTab): boolean {
  return layout === 'columns' || tab === 'transcript'
}

export function toggledSection(open: ReadonlySet<SubtitlesSection>, section: SubtitlesSection): ReadonlySet<SubtitlesSection> {
  const next = new Set(open)
  if (next.has(section)) next.delete(section)
  else next.add(section)
  return next
}

export function subtitlesPhraseHint(count: number, touch: boolean): string {
  const phrases = `${count} ${count === 1 ? 'phrase' : 'phrases'}`
  return `${phrases} · ${touch ? 'tap a word to play from it and edit it' : 'click a word to play from it'}`
}

export function subtitlePosition(document: CaptionDocument, target: SubtitlePositionTarget, phraseId: string | null): SubtitlePosition {
  const aspect = document.aspect
  const global = document.positions[aspect]
  if (target === 'phrase' && phraseId) {
    const own = document.phrases.find((phrase) => phrase.id === phraseId)?.positions[aspect]
    if (own !== undefined) return { value: own, explicit: true }
  }
  if (target === 'all' && global !== undefined) return { value: global, explicit: true }
  return { value: global ?? DEFAULT_CAPTION_POSITIONS[aspect], explicit: false }
}

export function subtitlePercent(value: number): number {
  return Math.round(value * 1000) / 10
}

export function captionAspectLabel(aspect: CaptionAspect): string {
  return aspect === '9:16' ? '9:16 · TikTok' : aspect
}

export function positionSummary(document: CaptionDocument, target: SubtitlePositionTarget, phraseId: string | null): string {
  const position = subtitlePosition(document, target, phraseId)
  const percent = `${Math.round(position.value * 100)}%`
  const place = position.explicit ? percent : `Auto ${percent}`
  const scope = target === 'phrase' ? 'selected phrase' : 'all phrases'
  return `${place} · ${scope} · ${document.aspect}`
}

export function offsetLabel(offsetMs: number): string {
  return `${offsetMs > 0 ? '+' : ''}${offsetMs} ms`
}

function wordTimingLabel(style: CaptionStyle, estimated: boolean): string {
  if (estimated) return 'Estimated'
  return style.snapToOnsets ? 'Snap to onsets' : 'No snapping'
}

export function timingSummary(style: CaptionStyle, estimated: boolean): string {
  return `${wordTimingLabel(style, estimated)} · offset ${offsetLabel(style.offsetMs)}`
}

function subtitleLanguageLabel(document: CaptionDocument, language: string): string {
  if (language !== 'original') return subtitleLanguageName(language)
  return document.sourceLanguage ? `Original (${document.sourceLanguage})` : 'Original'
}

export function languagesSummary(document: CaptionDocument, language: string): string {
  const primary = subtitleLanguageLabel(document, language)
  const lines = (document.translations ?? []).map((line) => subtitleLanguageName(line.language))
  if (lines.length === 0) return primary
  return `${primary} + ${lines.join(', ')} ${lines.length === 1 ? 'line' : 'lines'}`
}

export function facesSummary(style: CaptionStyle): string {
  if (style.avoidFaces && style.avoidText) return 'Avoid faces and text'
  if (style.avoidFaces) return 'Avoid faces'
  if (style.avoidText) return 'Avoid on-screen text'
  return 'Off'
}
