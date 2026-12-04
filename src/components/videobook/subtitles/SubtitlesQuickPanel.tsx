import type { ReactNode } from 'react'
import type { CaptionEdit } from '../../../../server/src/captions/edits'
import { CAPTION_PRESETS, type CaptionDocument } from '../../../../server/src/captions/model'
import { Segmented } from './SubtitlesFields'
import { SUBTITLE_PRESET_LABELS, subtitlePosition, type SubtitlePositionTarget } from './subtitles-sections'

type Edit = (edits: CaptionEdit[], coalesce?: string | null) => boolean

export function SubtitlesQuickPanel({ document, positionTarget, selectedPhraseId, disabled, history, onEdit }: {
  document: CaptionDocument
  positionTarget: SubtitlePositionTarget
  selectedPhraseId: string | null
  disabled: boolean
  history: ReactNode
  onEdit: Edit
}) {
  const position = subtitlePosition(document, positionTarget, selectedPhraseId)
  return (
    <div className="subtitles-quick">
      <div className="subtitles-quick-history">{history}</div>
      <span className="confirm-section-label">Style</span>
      <Segmented
        label="Subtitle style"
        value={document.style.preset}
        options={CAPTION_PRESETS}
        labels={SUBTITLE_PRESET_LABELS}
        disabled={disabled}
        stacked
        onChange={(preset) => onEdit([{ op: 'set_style', style: { preset } }])}
      />
      <span className="confirm-section-label">Position</span>
      <span className="subtitles-quick-position">{`${Math.round(position.value * 100)}% · drag`}</span>
      <p className="confirm-help">Drag the caption up or down on the video.</p>
    </div>
  )
}
