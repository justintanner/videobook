import { useState, type CSSProperties } from 'react'
import { Link2 } from 'lucide-react'
import { formatSpeedMultiplier } from '@/videobook/chat-action-review'
import { formatMediaTime } from '@/videobook/notebook-cell-presentation'
import {
  clampSection,
  lastSecondsSection,
  SPEED_MAX,
  SPEED_MIN,
  SPEED_PRESETS,
  speedChangeOutcome,
  type SpeedChangeDraft,
  type SpeedChangeOutcome,
  type SpeedChangeSection,
} from '@/videobook/speed-change-draft'
import { SourceFilmstrip } from '../SourceFilmstrip'
import { PromptEcho } from './RoutedSettings'
import { SpeedChangePreview } from './SpeedChangePreview'
import './SpeedChangeBody.css'

export interface SpeedChangeSource {
  assetId: string
  address: string
  durationSeconds: number | null
}

export interface SpeedChangeMedia {
  mediaUrl: string | null
  thumbnailUrl: string | null
  unavailableReason: string | null
}

export interface SpeedChangeEdit {
  assetId: string
  draft: SpeedChangeDraft
}

type SpeedChangeBodyProps = {
  prompt: string
  assetId: string
  sources: readonly SpeedChangeSource[]
  durationSeconds: number | null
  draft: SpeedChangeDraft
  media: SpeedChangeMedia
  onChange: (edit: SpeedChangeEdit) => void
}

const QUICK_SECTIONS = [
  { label: 'Last 3s', seconds: 3 },
  { label: 'Last 6s', seconds: 6 },
] as const

const STRIP_TILES = 6

function percent(value: number, total: number): string {
  return `${Math.max(0, Math.min(100, (value / total) * 100))}%`
}

function speedLabel(speed: number | null): string {
  return speed === null ? '—' : `${formatSpeedMultiplier(speed)}×`
}

function durationDelta(outcome: SpeedChangeOutcome, durationSeconds: number | null): string | null {
  if (outcome.outputSeconds === null || durationSeconds === null) return null
  const delta = outcome.outputSeconds - durationSeconds
  if (Math.abs(delta) < 0.005) return null
  return `${Math.abs(delta).toFixed(2)}s ${delta < 0 ? 'shorter' : 'longer'}`
}

function NumberField({
  className,
  label,
  value,
  min,
  max,
  step,
  invalid = false,
  onCommit,
}: {
  className?: string
  label: string
  value: number | null
  min: number
  max?: number
  step: number
  invalid?: boolean
  onCommit: (value: number) => void
}) {
  const [text, setText] = useState<string | null>(null)
  return (
    <label className={`confirm-speed-field${className ? ` ${className}` : ''}`}>
      <span>{label}</span>
      <input
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        aria-invalid={invalid || undefined}
        value={text ?? (value === null ? '' : String(Number(value.toFixed(2))))}
        onChange={(event) => {
          setText(event.target.value)
          const next = Number(event.target.value)
          if (event.target.value.trim() !== '' && Number.isFinite(next)) onCommit(next)
        }}
        onBlur={() => setText(null)}
      />
    </label>
  )
}

function SectionTrack({
  durationSeconds,
  mediaUrl,
  section,
}: {
  durationSeconds: number
  mediaUrl: string | null
  section: SpeedChangeSection | null
}) {
  const highlight: CSSProperties = section
    ? {
        left: percent(section.startSeconds, durationSeconds),
        width: percent(section.endSeconds - section.startSeconds, durationSeconds),
      }
    : { left: '0%', width: '100%' }
  const scope = section
    ? `${formatMediaTime(section.startSeconds)}–${formatMediaTime(section.endSeconds)}`
    : `all ${durationSeconds.toFixed(2)} s`
  return (
    <div className="confirm-speed-strip">
      <div className="confirm-speed-track" aria-hidden="true">
        {mediaUrl && <SourceFilmstrip count={STRIP_TILES} durationSeconds={durationSeconds} mediaUrl={mediaUrl} />}
        <div className="confirm-speed-track-section" style={highlight} />
      </div>
      <div className="confirm-speed-strip-axis">
        <span>0:00</span>
        <span>{scope}</span>
        <span>{formatMediaTime(durationSeconds)}</span>
      </div>
    </div>
  )
}

function SectionControls({
  durationSeconds,
  section,
  onSection,
}: {
  durationSeconds: number
  section: SpeedChangeSection
  onSection: (section: SpeedChangeSection) => void
}) {
  const commit = (next: SpeedChangeSection) => onSection(clampSection(next, durationSeconds))
  return (
    <>
      <input
        className="confirm-speed-section-start"
        type="range"
        aria-label="Section start"
        min={0}
        max={durationSeconds}
        step={0.01}
        value={section.startSeconds}
        onChange={(event) => onSection(clampSection(
          { startSeconds: Number(event.target.value), endSeconds: section.endSeconds },
          durationSeconds,
        ))}
      />
      <div className="confirm-speed-fields">
        <NumberField
          label="Start (s)"
          value={section.startSeconds}
          min={0}
          max={durationSeconds}
          step={0.01}
          onCommit={(startSeconds) => commit({ ...section, startSeconds })}
        />
        <NumberField
          label="End (s)"
          value={section.endSeconds}
          min={0}
          max={durationSeconds}
          step={0.01}
          onCommit={(endSeconds) => commit({ ...section, endSeconds })}
        />
        <div className="confirm-speed-field">
          <span>Length</span>
          <output>{formatMediaTime(section.endSeconds - section.startSeconds)}</output>
        </div>
      </div>
    </>
  )
}

function QuickSections({
  durationSeconds,
  onSection,
}: {
  durationSeconds: number
  onSection: (section: SpeedChangeSection) => void
}) {
  return (
    <div className="confirm-speed-quick" role="group" aria-label="Quick ranges">
      {QUICK_SECTIONS.map((quick) => (
        <button
          key={quick.label}
          type="button"
          disabled={quick.seconds >= durationSeconds}
          onClick={() => onSection(lastSecondsSection(quick.seconds, durationSeconds))}
        >
          {quick.label}
        </button>
      ))}
      <button
        type="button"
        onClick={() => onSection(lastSecondsSection(durationSeconds / 2, durationSeconds))}
      >
        Second half
      </button>
    </div>
  )
}

function SpeedControls({
  draft,
  durationSeconds,
  outcome,
  prompt,
  onDraft,
}: {
  draft: SpeedChangeDraft
  durationSeconds: number | null
  outcome: SpeedChangeOutcome
  prompt: string
  onDraft: (draft: SpeedChangeDraft) => void
}) {
  const setSpeed = (speed: number) => onDraft({ ...draft, speed, targetSeconds: null })
  const speed = outcome.effectiveSpeed
  const delta = durationDelta(outcome, durationSeconds)
  const driving = draft.speed === null ? 'target' : 'speed'
  return (
    <section className="confirm-speed-controls" aria-label="Speed">
      <PromptEcho prompt={prompt} />
      <div className="confirm-speed-readout">
        <span className="confirm-section-label">Speed</span>
        <strong>{speedLabel(speed)}</strong>
        <span className="confirm-speed-limits">{`${SPEED_MIN}× to ${SPEED_MAX}×`}</span>
        {delta && <span className="confirm-speed-delta">{delta}</span>}
      </div>
      <input
        className="confirm-speed-slider"
        type="range"
        aria-label="Speed"
        min={SPEED_MIN}
        max={SPEED_MAX}
        step={0.05}
        value={speed ?? 1}
        onChange={(event) => setSpeed(Number(event.target.value))}
      />
      <div className="confirm-speed-presets" role="group" aria-label="Speed presets">
        {SPEED_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            aria-pressed={speed === preset}
            onClick={() => setSpeed(preset)}
          >
            {`${preset}×`}
          </button>
        ))}
      </div>
      <div className="confirm-speed-linked" data-driving={driving}>
        <NumberField
          className="confirm-speed-field-speed"
          label="Speed (×)"
          value={speed}
          min={SPEED_MIN}
          max={SPEED_MAX}
          step={0.05}
          invalid={outcome.error !== null && draft.speed !== null}
          onCommit={setSpeed}
        />
        <Link2 className="confirm-speed-link" size={18} aria-hidden="true" />
        <NumberField
          className="confirm-speed-field-target"
          label="Target duration (s)"
          value={outcome.outputSeconds}
          min={0.1}
          step={0.01}
          invalid={outcome.error !== null && draft.speed === null}
          onCommit={(targetSeconds) => onDraft({ ...draft, speed: null, targetSeconds })}
        />
      </div>
      {outcome.error
        ? <p className="confirm-field-error" role="alert">{outcome.error}</p>
        : <p className="confirm-help">Speed and target duration are linked. Edit either one.</p>}
    </section>
  )
}

function DurationBar({
  durationSeconds,
  end,
  sped,
  start,
  tone,
}: {
  durationSeconds: number
  end: number
  sped: number
  start: number
  tone: 'before' | 'after'
}) {
  return (
    <div className="confirm-speed-bar" data-tone={tone}>
      <i style={{ width: percent(start, durationSeconds) }} />
      <i className="sped" style={{ width: percent(sped, durationSeconds) }} />
      <i style={{ width: percent(durationSeconds - end, durationSeconds) }} />
    </div>
  )
}

function DurationComparison({
  durationSeconds,
  outcome,
}: {
  durationSeconds: number
  outcome: SpeedChangeOutcome
}) {
  const end = outcome.sectionEndSeconds ?? durationSeconds
  const start = outcome.sectionStartSeconds
  const sped = outcome.effectiveSpeed ? (end - start) / outcome.effectiveSpeed : end - start
  const output = outcome.outputSeconds
  return (
    <div className="confirm-speed-compare" role="group" aria-label="Duration change">
      <span>Before</span>
      <DurationBar durationSeconds={durationSeconds} end={end} sped={end - start} start={start} tone="before" />
      <output>{formatMediaTime(durationSeconds)}</output>
      <span>After</span>
      <DurationBar durationSeconds={durationSeconds} end={end} sped={sped} start={start} tone="after" />
      <output>{output === null ? '—' : formatMediaTime(output)}</output>
    </div>
  )
}

function SpeedPreviewPane({
  media,
  outcome,
  durationSeconds,
  sectioned,
}: {
  media: SpeedChangeMedia
  outcome: SpeedChangeOutcome
  durationSeconds: number | null
  sectioned: boolean
}) {
  return (
    <section className="confirm-speed-preview" aria-label="Speed change preview">
      {media.unavailableReason === null && media.mediaUrl ? (
        <SpeedChangePreview
          key={media.mediaUrl}
          effectiveSpeed={outcome.effectiveSpeed}
          mediaUrl={media.mediaUrl}
          thumbnailUrl={media.thumbnailUrl}
          sectionStartSeconds={sectioned ? outcome.sectionStartSeconds : 0}
          sectionEndSeconds={sectioned ? outcome.sectionEndSeconds : null}
        />
      ) : (
        <p className="confirm-speed-fallback">
          {`Preview unavailable — ${media.unavailableReason ?? 'the source media is not loaded yet'}.`}
        </p>
      )}
      {durationSeconds !== null && <DurationComparison durationSeconds={durationSeconds} outcome={outcome} />}
    </section>
  )
}

function SpeedSource({
  assetId,
  durationSeconds,
  sources,
  onSource,
}: {
  assetId: string
  durationSeconds: number | null
  sources: readonly SpeedChangeSource[]
  onSource: (assetId: string) => void
}) {
  return (
    <section className="confirm-speed-source" aria-label="Source">
      <label className="confirm-speed-field">
        <span>Source</span>
        <select value={assetId} onChange={(event) => onSource(event.target.value)}>
          {sources.map((source) => (
            <option key={source.assetId} value={source.assetId}>{source.address}</option>
          ))}
        </select>
      </label>
      <div className="confirm-speed-field">
        <span>Source duration</span>
        <output>{durationSeconds === null ? 'Unknown' : formatMediaTime(durationSeconds)}</output>
      </div>
    </section>
  )
}

function SpeedScope({
  durationSeconds,
  mediaUrl,
  section,
  onSection,
}: {
  durationSeconds: number | null
  mediaUrl: string | null
  section: SpeedChangeSection | null
  onSection: (section: SpeedChangeSection | null) => void
}) {
  return (
    <section className="confirm-speed-scope" aria-label="Apply to">
      <span className="confirm-section-label">Apply to</span>
      <div className="confirm-segmented" role="group" aria-label="Apply to">
        <button type="button" aria-pressed={section === null} onClick={() => onSection(null)}>
          Whole clip
        </button>
        <button
          type="button"
          aria-pressed={section !== null}
          disabled={durationSeconds === null}
          onClick={() => onSection(lastSecondsSection(Math.min(6, durationSeconds! / 2), durationSeconds!))}
        >
          A section
        </button>
      </div>
      {durationSeconds !== null && (
        <>
          <SectionTrack durationSeconds={durationSeconds} mediaUrl={mediaUrl} section={section} />
          {section
            ? <SectionControls durationSeconds={durationSeconds} section={section} onSection={onSection} />
            : <p className="confirm-help">Pick “A section” to retime part of the clip, or use a quick range.</p>}
          <QuickSections durationSeconds={durationSeconds} onSection={onSection} />
        </>
      )}
    </section>
  )
}

export function SpeedChangeBody({
  prompt,
  assetId,
  sources,
  durationSeconds,
  draft,
  media,
  onChange,
}: SpeedChangeBodyProps) {
  const outcome = speedChangeOutcome(draft, durationSeconds)
  const sectioned = draft.section !== null && durationSeconds !== null
  const section = sectioned
    ? clampSection(draft.section!, durationSeconds!)
    : null
  const onDraft = (next: SpeedChangeDraft) => onChange({ assetId, draft: next })
  const onSection = (next: SpeedChangeSection | null) => onDraft({ ...draft, section: next })
  const onSource = (nextAssetId: string) => {
    const next = sources.find((source) => source.assetId === nextAssetId)
    const nextSection = draft.section && next?.durationSeconds
      ? clampSection(draft.section, next.durationSeconds)
      : null
    onChange({ assetId: nextAssetId, draft: { ...draft, section: nextSection } })
  }
  return (
    <div className="confirm-speed">
      <SpeedPreviewPane
        media={media}
        outcome={outcome}
        durationSeconds={durationSeconds}
        sectioned={sectioned}
      />
      <SpeedSource
        assetId={assetId}
        durationSeconds={durationSeconds}
        sources={sources}
        onSource={onSource}
      />
      <SpeedControls
        draft={draft}
        durationSeconds={durationSeconds}
        outcome={outcome}
        prompt={prompt}
        onDraft={onDraft}
      />
      <SpeedScope
        durationSeconds={durationSeconds}
        mediaUrl={media.unavailableReason === null ? media.mediaUrl : null}
        section={section}
        onSection={onSection}
      />
    </div>
  )
}
