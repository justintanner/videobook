import type { MouseEvent } from 'react'
import { Mic, Pause, Play, RefreshCw } from 'lucide-react'
import type { SpeakVoice } from '@/videobook/use-elevenlabs-voices'
import { speakVoiceCategoryLabel, speakVoiceView } from '@/videobook/speak-preview'
import { DockClose, DockHeader } from './dock/DockHeader'
import { useConfirmSheetCompact } from './confirm/useConfirmSheetChrome'
import { LoadingScanBar, SkeletonRows } from './LoadingSkeleton'
import './SpeakCommandPreview.css'

function keepInputFocus(event: MouseEvent) {
  event.preventDefault()
}

export function VoiceOptionList({
  voices,
  selectedVoiceId,
  playingVoiceId,
  disabled = false,
  onSelect,
  onTogglePreview,
}: {
  voices: readonly SpeakVoice[]
  selectedVoiceId: string
  playingVoiceId: string | null
  disabled?: boolean
  onSelect: (voiceId: string) => void
  onTogglePreview: (voiceId: string, previewUrl: string) => void
}) {
  return (
    <>
      {voices.map((voice) => (
        <VoiceOption
          key={voice.voiceId}
          voice={voice}
          selected={voice.voiceId === selectedVoiceId}
          playing={playingVoiceId === voice.voiceId}
          disabled={disabled}
          onSelect={onSelect}
          onTogglePreview={onTogglePreview}
        />
      ))}
    </>
  )
}

function VoiceOption({
  voice,
  selected,
  playing,
  disabled,
  onSelect,
  onTogglePreview,
}: {
  voice: SpeakVoice
  selected: boolean
  playing: boolean
  disabled: boolean
  onSelect: (voiceId: string) => void
  onTogglePreview: (voiceId: string, previewUrl: string) => void
}) {
  const previewUrl = voice.previewUrl
  const previewLabel = `${playing ? 'Pause' : 'Preview'} ${voice.name}`
  return (
    <div
      className={selected ? 'speak-preview-voice selected' : 'speak-preview-voice'}
      role="option"
      aria-selected={selected}
      data-voice-id={voice.voiceId}
      data-playing={playing || undefined}
    >
      {previewUrl && (
        <button
          type="button"
          className="speak-preview-play"
          aria-label={previewLabel}
          title={previewLabel}
          disabled={disabled}
          onMouseDown={keepInputFocus}
          onClick={() => onTogglePreview(voice.voiceId, previewUrl)}
        >
          {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
        </button>
      )}
      <button
        type="button"
        className={selected ? 'active speak-preview-select' : 'speak-preview-select'}
        disabled={disabled}
        onMouseDown={keepInputFocus}
        onClick={() => onSelect(voice.voiceId)}
      >
        <strong>{voice.name}</strong>
        <span className="speak-preview-badge">
          {voice.source}
          {voice.category ? ` · ${voice.category}` : ''}
        </span>
      </button>
      {playing && <span className="speak-preview-bars" aria-hidden="true"><i /><i /><i /><i /><i /></span>}
    </div>
  )
}

function refreshLabel(loading: boolean, error: string | null, count: number): string {
  if (loading) return 'Loading voices…'
  if (error) return 'Retry voices'
  return count === 0 ? 'Load voices' : 'Refresh voices'
}

function VoiceCategoryFilter({ categories, category, total, onCategoryChange }: {
  categories: readonly string[]
  category: string
  total: number
  onCategoryChange: (category: string) => void
}) {
  if (categories.length === 0) return null
  return (
    <div className="dock-segmented speak-preview-filter" role="group" aria-label="Voice category">
      <button type="button" aria-pressed={category === ''} onMouseDown={keepInputFocus} onClick={() => onCategoryChange('')}>
        All · {total}
      </button>
      {categories.map((name) => (
        <button key={name} type="button" aria-pressed={category === name} onMouseDown={keepInputFocus} onClick={() => onCategoryChange(name)}>
          {speakVoiceCategoryLabel(name)}
        </button>
      ))}
    </div>
  )
}

export function SpeakCommandPreview({
  voices,
  category = '',
  selectedVoiceId,
  playingVoiceId,
  warning,
  loading,
  error,
  speakDisabled,
  onCategoryChange,
  onSelect,
  onTogglePreview,
  onRefresh,
  onSpeak,
  onClose,
}: {
  voices: readonly SpeakVoice[]
  category?: string
  selectedVoiceId: string
  playingVoiceId: string | null
  warning: string | null
  loading: boolean
  error: string | null
  speakDisabled: boolean
  onCategoryChange: (category: string) => void
  onSelect: (voiceId: string) => void
  onTogglePreview: (voiceId: string, previewUrl: string) => void
  onRefresh: () => void
  onSpeak: () => void
  onClose: () => void
}) {
  const compact = useConfirmSheetCompact()
  const view = speakVoiceView(voices, category)
  const selected = voices.find((voice) => voice.voiceId === selectedVoiceId)
  const speak = (
    <button type="button" className="dock-primary" disabled={speakDisabled} onMouseDown={keepInputFocus} onClick={onSpeak}>
      Speak <kbd>↵</kbd>
    </button>
  )

  return (
    <section
      className="speak-preview dock-panel"
      aria-label="Voices"
      data-testid="speak-command-preview"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        onClose()
      }}
    >
      <DockHeader
        icon={Mic}
        tone="audio"
        kind="VOICES"
        title="ElevenLabs"
        primary={compact ? null : speak}
        close={<DockClose shortcut={!compact} onClick={onClose} />}
      />
      <div className="speak-preview-toolbar">
        <VoiceCategoryFilter categories={view.categories} category={view.category} total={voices.length} onCategoryChange={onCategoryChange} />
        <button
          type="button"
          className="dock-button-quiet speak-preview-refresh"
          aria-busy={loading || undefined}
          disabled={loading}
          onMouseDown={keepInputFocus}
          onClick={onRefresh}
        >
          <RefreshCw className={loading ? 'vb-spin' : undefined} aria-hidden="true" />
          <span className="speak-preview-refresh-label">{refreshLabel(loading, error, voices.length)}</span>
        </button>
      </div>
      {loading && voices.length > 0 && <LoadingScanBar label="Refreshing voices…" />}
      {loading && voices.length === 0 && (
        <div className="speak-preview-status">
          <SkeletonRows count={4} label="Loading voices…" pill />
        </div>
      )}
      {error && <p className="speak-preview-error" role="alert">{error}</p>}
      {warning && <p className="speak-preview-warning">{warning}</p>}
      <div className="speak-preview-list" role="listbox" aria-label="ElevenLabs voices">
        <VoiceOptionList
          voices={view.voices}
          selectedVoiceId={selectedVoiceId}
          playingVoiceId={playingVoiceId}
          onSelect={onSelect}
          onTogglePreview={onTogglePreview}
        />
      </div>
      {compact ? (
        <footer className="speak-preview-bar">
          <button type="button" className="dock-primary-wide" disabled={speakDisabled} onMouseDown={keepInputFocus} onClick={onSpeak}>
            <span className="dock-primary-wide-label">{selected ? `Speak as ${selected.name}` : 'Speak'}</span>
          </button>
        </footer>
      ) : (
        <footer className="dock-footer speak-preview-footer">
          <span className="dock-footer-status">
            {selected && <span>Speaks with <strong>{selected.name}</strong></span>}
            <kbd>↑↓ voice · Tab pick · Ctrl+Space preview · ↵ speak · Esc close</kbd>
          </span>
        </footer>
      )}
    </section>
  )
}
