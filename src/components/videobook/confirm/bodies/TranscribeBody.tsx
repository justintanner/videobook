import { Check } from 'lucide-react'
import { formatMediaTime } from '@/videobook/notebook-cell-presentation'
import { isTranscribeLanguageCode, type TranscribeClipChoice } from '@/videobook/transcribe-review'
import { SourceStage } from './SourceStage'
import './TranscribeBody.css'

interface TranscribeBodyProps {
  busy: boolean
  clip: TranscribeClipChoice | null
  choices: readonly TranscribeClipChoice[]
  languageCode: string
  diarize: boolean
  tagAudioEvents: boolean
  estimateUsd: number | null
  estimateLoading: boolean
  estimateUnavailable: boolean
  onClipChange: (assetId: string | null) => void
  onLanguageChange: (languageCode: string) => void
  onDiarizeChange: (diarize: boolean) => void
  onTagAudioEventsChange: (tagAudioEvents: boolean) => void
}

interface TranscribeEstimate {
  estimateUsd: number | null
  estimateLoading: boolean
  estimateUnavailable: boolean
}

interface LanguagePreset {
  code: string
  name: string
  short: string
  rest: string
}

const LANGUAGE_PRESETS: readonly LanguagePreset[] = [
  { code: '', name: 'Auto-detect', short: 'Auto', rest: '-detect' },
  { code: 'en', name: 'English (en)', short: 'en', rest: 'English · ' },
  { code: 'th', name: 'Thai (th)', short: 'th', rest: 'Thai · ' },
]

function estimateAmount(usd: number): string {
  return `$${usd.toFixed(usd < 0.01 ? 4 : 2)}`
}

function pricedEstimate({ estimateUsd, estimateLoading, estimateUnavailable }: TranscribeEstimate): number | null {
  if (estimateLoading || estimateUnavailable) return null
  return estimateUsd
}

function clipMeta(clip: TranscribeClipChoice): string {
  const duration = clip.duration !== null && clip.duration > 0 ? ` · ${formatMediaTime(clip.duration)}` : ''
  return `${clip.label} · ${clip.type}${duration}`
}

function outcomeItems(diarize: boolean, tagAudioEvents: boolean): string[] {
  return [
    'Transcript',
    ...(diarize ? ['Speakers labelled'] : []),
    ...(tagAudioEvents ? ['Audio events tagged'] : []),
  ]
}

function costLabel(estimate: TranscribeEstimate): string {
  if (estimate.estimateLoading) return '…'
  const priced = pricedEstimate(estimate)
  return priced === null ? '—' : estimateAmount(priced)
}

export function TranscribeCost(estimate: TranscribeEstimate) {
  return (
    <>
      <span>est.</span>
      {' '}
      <strong>{costLabel(estimate)}</strong>
    </>
  )
}

function ClipPicker({
  busy,
  choices,
  clip,
  onClipChange,
}: Pick<TranscribeBodyProps, 'busy' | 'choices' | 'clip' | 'onClipChange'>) {
  return (
    <label className="confirm-transcribe-pick">
      <span aria-hidden="true">
        {clip ? 'Change' : 'Choose'}
        <span className="confirm-transcribe-pick-rest"> clip</span>
      </span>
      <select
        aria-label="Clip"
        value={clip?.artifactId ?? ''}
        disabled={busy}
        onChange={(event) => onClipChange(event.target.value || null)}
      >
        <option value="">Choose a clip</option>
        {choices.map((choice) => (
          <option key={choice.artifactId} value={choice.artifactId}>
            {choice.label} · {choice.type}
          </option>
        ))}
      </select>
    </label>
  )
}

function ClipSection(props: Pick<TranscribeBodyProps, 'busy' | 'choices' | 'clip' | 'onClipChange'>) {
  const { clip } = props
  return (
    <section className="confirm-transcribe-clip" aria-label="Clip">
      <div className="confirm-transcribe-clip-head">
        <span className="confirm-section-label">Clip</span>
        {clip && <span className="confirm-transcribe-clip-meta">{clipMeta(clip)}</span>}
        <ClipPicker {...props} />
      </div>
      {clip ? (
        <SourceStage
          className="confirm-transcribe-stage"
          source={{
            address: clip.label,
            type: clip.type,
            mediaUrl: clip.mediaUrl,
            thumbnailUrl: clip.thumbnailUrl,
            duration: clip.duration,
          }}
        />
      ) : (
        <div className="confirm-stage confirm-transcribe-stage confirm-transcribe-empty">
          <strong>No clip</strong>
          <small>Choose a video or audio clip</small>
        </div>
      )}
    </section>
  )
}

function LanguageField({
  busy,
  languageCode,
  onLanguageChange,
}: Pick<TranscribeBodyProps, 'busy' | 'languageCode' | 'onLanguageChange'>) {
  const code = languageCode.trim().toLowerCase()
  return (
    <div className="confirm-transcribe-language">
      <span className="confirm-section-label">Language</span>
      <div className="confirm-transcribe-language-row">
        <div className="confirm-segmented" role="group" aria-label="Language presets">
          {LANGUAGE_PRESETS.map((preset) => (
            <button
              key={preset.name}
              type="button"
              aria-label={preset.name}
              aria-pressed={code === preset.code}
              disabled={busy}
              onClick={() => onLanguageChange(preset.code)}
            >
              <span>
                {preset.code
                  ? <><span className="confirm-transcribe-preset-rest">{preset.rest}</span>{preset.short}</>
                  : <>{preset.short}<span className="confirm-transcribe-preset-rest">{preset.rest}</span></>}
              </span>
            </button>
          ))}
        </div>
        <label className="confirm-transcribe-code">
          <span>Code</span>
          <input
            type="text"
            aria-label="Language"
            placeholder="Auto-detect"
            value={languageCode}
            aria-invalid={code !== '' && !isTranscribeLanguageCode(code)}
            disabled={busy}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            onChange={(event) => onLanguageChange(event.target.value)}
          />
        </label>
      </div>
      <p className="confirm-help">
        Leave the code blank to auto-detect. Pick a language when the speech is short or mixes languages.
      </p>
    </div>
  )
}

function OptionRow({
  busy,
  checked,
  description,
  label,
  onChange,
}: {
  busy: boolean
  checked: boolean
  description: string
  label: string
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="confirm-transcribe-option">
      <span className="confirm-transcribe-option-copy">
        <span>{label}</span>
        <small>{description}</small>
      </span>
      <span className="confirm-transcribe-only">ElevenLabs only</span>
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        disabled={busy}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  )
}

function OptionsField({
  busy,
  diarize,
  onDiarizeChange,
  onTagAudioEventsChange,
  tagAudioEvents,
}: Pick<TranscribeBodyProps, 'busy' | 'diarize' | 'onDiarizeChange' | 'onTagAudioEventsChange' | 'tagAudioEvents'>) {
  return (
    <div className="confirm-transcribe-options">
      <span className="confirm-section-label">
        Options<span className="confirm-transcribe-options-note"> · ElevenLabs only</span>
      </span>
      <OptionRow
        busy={busy}
        checked={diarize}
        description="Label who speaks when"
        label="Diarize speakers"
        onChange={onDiarizeChange}
      />
      <OptionRow
        busy={busy}
        checked={tagAudioEvents}
        description="Mark laughter, music and other non-speech sounds"
        label="Tag audio events"
        onChange={onTagAudioEventsChange}
      />
    </div>
  )
}

function EstimateLine(estimate: TranscribeEstimate) {
  const priced = pricedEstimate(estimate)
  if (estimate.estimateLoading) {
    return <p className="confirm-transcribe-estimate"><span>Updating estimate…</span></p>
  }
  if (priced === null) {
    return <p className="confirm-transcribe-estimate"><span>Cost estimate unavailable</span></p>
  }
  return (
    <p className="confirm-transcribe-estimate">
      <span>est.</span>
      {' '}
      <strong>{estimateAmount(priced)}</strong>
      {' '}
      <small>USD · estimated provider cost</small>
    </p>
  )
}

function OutcomeSection({
  clip,
  diarize,
  estimate,
  tagAudioEvents,
}: {
  clip: TranscribeClipChoice | null
  diarize: boolean
  estimate: TranscribeEstimate
  tagAudioEvents: boolean
}) {
  return (
    <section className="confirm-transcribe-outcome" aria-label="Estimate">
      <span className="confirm-section-label">You get</span>
      <ul>
        {outcomeItems(diarize, tagAudioEvents).map((item) => (
          <li key={item}><Check size={16} aria-hidden="true" />{item}</li>
        ))}
      </ul>
      {clip && (
        <p className="confirm-transcribe-attach">
          The transcript attaches to <span>{clip.label}</span>.
        </p>
      )}
      <EstimateLine {...estimate} />
    </section>
  )
}

export function TranscribeBody({
  busy,
  clip,
  choices,
  languageCode,
  diarize,
  tagAudioEvents,
  estimateUsd,
  estimateLoading,
  estimateUnavailable,
  onClipChange,
  onLanguageChange,
  onDiarizeChange,
  onTagAudioEventsChange,
}: TranscribeBodyProps) {
  return (
    <div className="confirm-transcribe">
      <ClipSection busy={busy} choices={choices} clip={clip} onClipChange={onClipChange} />
      <section className="confirm-transcribe-settings" aria-label="Settings">
        <LanguageField busy={busy} languageCode={languageCode} onLanguageChange={onLanguageChange} />
        <OptionsField
          busy={busy}
          diarize={diarize}
          tagAudioEvents={tagAudioEvents}
          onDiarizeChange={onDiarizeChange}
          onTagAudioEventsChange={onTagAudioEventsChange}
        />
        <p className="confirm-transcribe-provider">
          ElevenLabs returns word timing when the clip has an audio track and the key is set. Otherwise OpenAI returns a plain transcript.
        </p>
      </section>
      <OutcomeSection
        clip={clip}
        diarize={diarize}
        estimate={{ estimateUsd, estimateLoading, estimateUnavailable }}
        tagAudioEvents={tagAudioEvents}
      />
    </div>
  )
}
