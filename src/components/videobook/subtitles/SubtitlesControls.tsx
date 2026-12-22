import { useId, type ChangeEvent, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import type { CaptionEdit } from '../../../../server/src/captions/edits'
import {
  CAPTION_ASPECTS,
  CAPTION_FONT_SCALE_RANGE,
  CAPTION_MOTIONS,
  CAPTION_OUTLINE_RANGE,
  CAPTION_PRESETS,
  MAX_CAPTION_OFFSET_MS,
  type CaptionAspect,
  type CaptionDocument,
  type CaptionStyle,
} from '../../../../server/src/captions/model'
import { SUBTITLE_LANGUAGE_NAMES } from '../../../../server/src/subtitle-languages'
import type { SubtitleLineProgress } from '@/videobook/subtitles-model'
import {
  captionAspectLabel,
  facesSummary,
  languagesSummary,
  offsetLabel,
  positionSummary,
  SUBTITLE_PRESET_LABELS,
  subtitlePercent,
  subtitlePosition,
  timingSummary,
  type SubtitlePositionTarget,
  type SubtitlesPanelProps,
  type SubtitlesSection,
} from './subtitles-sections'
import { Segmented, SettingRow, Swatch, Toggle } from './SubtitlesFields'
import { SubtitlesTranslationLines } from './SubtitlesTranslationLines'

type Edit = (edits: CaptionEdit[], coalesce?: string | null) => boolean
type SetStyle = (patch: Partial<CaptionStyle>, coalesce?: string | null) => void
type GroupHeading = 'toggle' | 'label' | 'none'

type SubtitlesControlsProps = {
  document: CaptionDocument
  language: string
  regionsStatus: string | null
  selectedPhraseId: string | null
  positionTarget: SubtitlePositionTarget
  guides: boolean
  disabled: boolean
  busy: boolean
  lineProgress: SubtitleLineProgress[]
  sections: readonly SubtitlesSection[]
  collapsible: boolean
  expanded: ReadonlySet<SubtitlesSection>
  showStyle: boolean
  panel: SubtitlesPanelProps | undefined
  onToggleSection: (section: SubtitlesSection) => void
  onEdit: Edit
  onTranslateLines: (again: boolean) => void
  onLanguage: (language: string) => void
  onPositionTarget: (target: SubtitlePositionTarget) => void
  onGuides: (guides: boolean) => void
  onAnalyzeRegions: () => void
}

const MOTION_LABELS: Record<CaptionStyle['motion'], string> = { pop: 'Pop', slam: 'Slam', rise: 'Rise' }
const BACKGROUND_LABELS: Record<CaptionStyle['background'], string> = { blur: 'Blurred fill', black: 'Black bars' }
const TARGET_LABELS: Record<SubtitlePositionTarget, string> = { all: 'All phrases', phrase: 'Selected phrase' }
const ASPECT_LABELS = Object.fromEntries(CAPTION_ASPECTS.map((aspect) => [aspect, captionAspectLabel(aspect)])) as Record<CaptionAspect, string>
const SECTION_TITLES: Record<SubtitlesSection, string> = {
  look: 'Look',
  position: 'Position',
  timing: 'Timing',
  languages: 'Languages',
  faces: 'Faces & text',
}
const SECTION_NAMES: Record<SubtitlesSection, string> = {
  look: 'Look',
  position: 'Position',
  timing: 'Timing',
  languages: 'Languages',
  faces: 'Faces and on-screen text',
}

function groupHeading(section: SubtitlesSection, index: number, collapsible: boolean): GroupHeading {
  if (collapsible) return section === 'look' ? 'label' : 'toggle'
  return index === 0 ? 'none' : 'label'
}

function SettingsGroup({ section, heading, summary, expanded, onToggle, children }: {
  section: SubtitlesSection
  heading: GroupHeading
  summary: string
  expanded: boolean
  onToggle: () => void
  children: ReactNode
}) {
  const bodyId = useId()
  const open = heading !== 'toggle' || expanded
  return (
    <section className="subtitles-group" data-section={section} aria-label={SECTION_NAMES[section]}>
      {heading === 'label' && <span className="dock-section-label">{SECTION_TITLES[section]}</span>}
      {heading === 'toggle' && (
        <button type="button" className="subtitles-group-toggle" aria-expanded={expanded} aria-controls={expanded ? bodyId : undefined} onClick={onToggle}>
          <span className="subtitles-group-title">{SECTION_TITLES[section]}</span>
          <span className="subtitles-group-summary">{summary}</span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      )}
      {open && <div className="subtitles-group-body" id={bodyId}>{children}</div>}
    </section>
  )
}

function LookControls({ style, disabled, showStyle, setStyle }: { style: CaptionStyle; disabled: boolean; showStyle: boolean; setStyle: SetStyle }) {
  return (
    <>
      {showStyle && (
        <SettingRow label="Style">
          <Segmented label="Subtitle style" value={style.preset} options={CAPTION_PRESETS} labels={SUBTITLE_PRESET_LABELS} disabled={disabled} onChange={(preset) => setStyle({ preset })} />
        </SettingRow>
      )}
      {style.preset !== 'karaoke' && (
        <SettingRow label="Entrance">
          <Segmented label="Word entrance" value={style.motion} options={CAPTION_MOTIONS} labels={MOTION_LABELS} disabled={disabled} onChange={(motion) => setStyle({ motion })} />
        </SettingRow>
      )}
      <SettingRow label="Fill">
        <Segmented label="Padding" value={style.background} options={['blur', 'black'] as const} labels={BACKGROUND_LABELS} disabled={disabled} onChange={(background) => setStyle({ background })} />
      </SettingRow>
      <SettingRow label="Size" value={`${Math.round(style.fontScale * 100)}%`}>
        <input
          type="range"
          min={CAPTION_FONT_SCALE_RANGE.min}
          max={CAPTION_FONT_SCALE_RANGE.max}
          step={0.05}
          value={style.fontScale}
          disabled={disabled}
          aria-label="Subtitle size"
          onChange={(event) => setStyle({ fontScale: Number(event.target.value) }, 'font-scale')}
        />
      </SettingRow>
      <SettingRow label="Colors">
        <div className="subtitles-swatches">
          <Swatch label="Text" ariaLabel="Text color" value={style.textColor} disabled={disabled} onChange={(textColor) => setStyle({ textColor }, 'text-color')} />
          <Swatch label="Highlight" ariaLabel="Highlight color" value={style.highlightColor} disabled={disabled} onChange={(highlightColor) => setStyle({ highlightColor }, 'highlight-color')} />
          <Swatch label="Outline" ariaLabel="Outline color" value={style.outlineColor} disabled={disabled} onChange={(outlineColor) => setStyle({ outlineColor }, 'outline-color')} />
        </div>
      </SettingRow>
      <SettingRow label="Outline" value={`${style.outlineWidth}px`}>
        <input
          type="range"
          min={CAPTION_OUTLINE_RANGE.min}
          max={CAPTION_OUTLINE_RANGE.max}
          step={1}
          value={style.outlineWidth}
          disabled={disabled}
          aria-label="Outline width"
          onChange={(event) => setStyle({ outlineWidth: Number(event.target.value) }, 'outline-width')}
        />
      </SettingRow>
      <div className="subtitles-toggles">
        <Toggle label="Shadow" checked={style.shadow} disabled={disabled} onChange={(shadow) => setStyle({ shadow })} />
        <Toggle label="Uppercase" checked={style.uppercase} disabled={disabled} onChange={(uppercase) => setStyle({ uppercase })} />
        {style.preset !== 'karaoke' && <Toggle label="Size by vocal energy" checked={style.energySizing} disabled={disabled} onChange={(energySizing) => setStyle({ energySizing })} />}
      </div>
    </>
  )
}

function PositionControls({ document, disabled, phraseTarget, positionTarget, selectedPhraseId, guides, onEdit, onPositionTarget, onGuides }: {
  document: CaptionDocument
  disabled: boolean
  phraseTarget: boolean
  positionTarget: SubtitlePositionTarget
  selectedPhraseId: string | null
  guides: boolean
  onEdit: Edit
  onPositionTarget: (target: SubtitlePositionTarget) => void
  onGuides: (guides: boolean) => void
}) {
  const position = subtitlePosition(document, phraseTarget ? 'phrase' : 'all', selectedPhraseId)
  const waiting = positionTarget === 'phrase' && !selectedPhraseId
  const setPosition = (y: number | null, coalesce: string | null) => {
    const edit: CaptionEdit = phraseTarget && selectedPhraseId
      ? { op: 'set_phrase_position', phrase_id: selectedPhraseId, y }
      : { op: 'set_position', y }
    onEdit([edit], coalesce)
  }
  const percentChange = (event: ChangeEvent<HTMLInputElement>) => {
    const value = Number(event.target.value)
    if (Number.isFinite(value)) setPosition(Math.max(0, Math.min(100, value)) / 100, `position:${phraseTarget ? selectedPhraseId : 'all'}`)
  }
  return (
    <>
      <SettingRow label="Applies to">
        <Segmented
          label="Position applies to"
          value={phraseTarget ? 'phrase' : 'all'}
          options={['all', 'phrase'] as const}
          labels={TARGET_LABELS}
          disabled={disabled}
          onChange={onPositionTarget}
        />
      </SettingRow>
      <SettingRow label="From top">
        <div className="subtitles-position">
          <input
            type="range"
            min={0}
            max={100}
            step={0.5}
            value={subtitlePercent(position.value)}
            disabled={disabled || waiting}
            aria-label={phraseTarget ? 'Selected phrase vertical position, percent from top' : 'Subtitle vertical position, percent from top'}
            onChange={percentChange}
          />
          <span className="subtitles-percent">
            <input
              type="number"
              min={0}
              max={100}
              step={0.5}
              value={subtitlePercent(position.value)}
              disabled={disabled || waiting}
              aria-label="Vertical position in percent"
              onChange={percentChange}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.preventDefault()
              }}
            />
            <span aria-hidden="true">%</span>
          </span>
        </div>
      </SettingRow>
      <div className="dock-actions-row subtitles-position-actions">
        <button type="button" disabled={disabled || !position.explicit} onClick={() => setPosition(null, null)}>
          {phraseTarget ? 'Use all-phrase position' : 'Automatic'}
        </button>
        <Toggle label="Safe-area guides" checked={guides} disabled={false} onChange={onGuides} />
      </div>
      {waiting && <p className="dock-help">Select a phrase in the transcript or drag one in the preview.</p>}
      <SettingRow label="Frame">
        <Segmented
          label="Output aspect ratio"
          value={document.aspect}
          options={CAPTION_ASPECTS}
          labels={ASPECT_LABELS}
          disabled={disabled}
          onChange={(aspect) => onEdit([{ op: 'set_aspect', aspect }])}
        />
      </SettingRow>
    </>
  )
}

function TimingControls({ style, estimated, disabled, setStyle }: { style: CaptionStyle; estimated: boolean; disabled: boolean; setStyle: SetStyle }) {
  return (
    <>
      <div className="subtitles-toggles">
        <Toggle label="Snap words to vocal onsets" checked={style.snapToOnsets} disabled={disabled || estimated} onChange={(snapToOnsets) => setStyle({ snapToOnsets })} />
      </div>
      <SettingRow label="Offset" value={offsetLabel(style.offsetMs)}>
        <input
          type="range"
          min={-MAX_CAPTION_OFFSET_MS}
          max={MAX_CAPTION_OFFSET_MS}
          step={10}
          value={style.offsetMs}
          disabled={disabled}
          aria-label="Subtitle timing offset in milliseconds"
          onChange={(event) => setStyle({ offsetMs: Number(event.target.value) }, 'offset')}
        />
      </SettingRow>
      {estimated && <p className="dock-help">Translated subtitles use estimated word timing, so words are not highlighted one by one.</p>}
    </>
  )
}

function LanguageControls({ document, language, disabled, onLanguage }: { document: CaptionDocument; language: string; disabled: boolean; onLanguage: (language: string) => void }) {
  return (
    <SettingRow label="Language">
      <select value={language} disabled={disabled} aria-label="Subtitle language" onChange={(event) => onLanguage(event.target.value)}>
        <option value="original">Original{document.sourceLanguage ? ` (${document.sourceLanguage})` : ''}</option>
        {Object.entries(SUBTITLE_LANGUAGE_NAMES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </select>
    </SettingRow>
  )
}

function FacesControls({ style, disabled, regionsStatus, setStyle, onAnalyzeRegions }: {
  style: CaptionStyle
  disabled: boolean
  regionsStatus: string | null
  setStyle: SetStyle
  onAnalyzeRegions: () => void
}) {
  return (
    <>
      <div className="subtitles-toggles">
        <Toggle label="Avoid faces" checked={style.avoidFaces} disabled={disabled} onChange={(avoidFaces) => setStyle({ avoidFaces })} />
        <Toggle label="Avoid on-screen text" checked={style.avoidText} disabled={disabled} onChange={(avoidText) => setStyle({ avoidText })} />
      </div>
      {regionsStatus === 'unavailable' && <p className="dock-help">Set the analysis provider’s API key in Settings to detect faces and text. Subtitles still work without it.</p>}
      {(regionsStatus === 'missing' || regionsStatus === 'failed') && (
        <div className="dock-actions-row">
          <button type="button" disabled={disabled} onClick={onAnalyzeRegions}>Check frames for faces and text (paid)</button>
        </div>
      )}
      {(regionsStatus === 'queued' || regionsStatus === 'running') && <p className="dock-help" role="status">Checking frames for faces and text…</p>}
    </>
  )
}

function sectionSummary(section: SubtitlesSection, props: SubtitlesControlsProps, phraseTarget: boolean): string {
  const { document } = props
  if (section === 'position') return positionSummary(document, phraseTarget ? 'phrase' : 'all', props.selectedPhraseId)
  if (section === 'timing') return timingSummary(document.style, document.wordTiming === 'estimated')
  if (section === 'languages') return languagesSummary(document, props.language)
  if (section === 'faces') return facesSummary(document.style)
  return ''
}

function SectionControls({ section, props, phraseTarget, setStyle }: { section: SubtitlesSection; props: SubtitlesControlsProps; phraseTarget: boolean; setStyle: SetStyle }) {
  const { document, disabled } = props
  if (section === 'look') return <LookControls style={document.style} disabled={disabled} showStyle={props.showStyle} setStyle={setStyle} />
  if (section === 'position') {
    return (
      <PositionControls
        document={document}
        disabled={disabled}
        phraseTarget={phraseTarget}
        positionTarget={props.positionTarget}
        selectedPhraseId={props.selectedPhraseId}
        guides={props.guides}
        onEdit={props.onEdit}
        onPositionTarget={props.onPositionTarget}
        onGuides={props.onGuides}
      />
    )
  }
  if (section === 'timing') return <TimingControls style={document.style} estimated={document.wordTiming === 'estimated'} disabled={disabled} setStyle={setStyle} />
  if (section === 'faces') return <FacesControls style={document.style} disabled={disabled} regionsStatus={props.regionsStatus} setStyle={setStyle} onAnalyzeRegions={props.onAnalyzeRegions} />
  return (
    <>
      <LanguageControls document={document} language={props.language} disabled={disabled} onLanguage={props.onLanguage} />
      <SubtitlesTranslationLines
        document={document}
        progress={props.lineProgress}
        disabled={disabled}
        busy={props.busy}
        onEdit={props.onEdit}
        onTranslate={props.onTranslateLines}
      />
    </>
  )
}

export function SubtitlesControls(props: SubtitlesControlsProps) {
  const { onEdit, selectedPhraseId, positionTarget } = props
  const setStyle: SetStyle = (patch, coalesce = null) => onEdit([{ op: 'set_style', style: patch }], coalesce)
  const phraseTarget = positionTarget === 'phrase' && selectedPhraseId !== null
  const landmark = props.panel ?? { role: 'region', 'aria-label': 'Look and settings' }
  return (
    <div className="subtitles-controls" {...landmark}>
      {props.sections.map((section, index) => (
        <SettingsGroup
          key={section}
          section={section}
          heading={groupHeading(section, index, props.collapsible)}
          summary={sectionSummary(section, props, phraseTarget)}
          expanded={props.expanded.has(section)}
          onToggle={() => props.onToggleSection(section)}
        >
          <SectionControls section={section} props={props} phraseTarget={phraseTarget} setStyle={setStyle} />
        </SettingsGroup>
      ))}
    </div>
  )
}
