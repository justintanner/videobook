import { memo, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Eye, EyeOff, Merge, Plus, RotateCcw, Scissors } from 'lucide-react'
import type { CaptionEdit } from '../../../../server/src/captions/edits'
import type { CaptionLineMemory } from '../../../../server/src/captions/lines'
import { MAX_CAPTION_TRANSLATION_LENGTH, type CaptionDocument, type CaptionWord } from '../../../../server/src/captions/model'
import { effectiveWordTiming } from '../../../../server/src/captions/timing'
import { subtitleLanguageName } from '../../../../server/src/subtitle-languages'
import {
  formatCaptionTime,
  isCorrectedWord,
  phraseLinesOf,
  subtitlePhraseLines,
  subtitlePhraseRows,
  type SubtitlePhraseLine,
  type SubtitlePhraseRow,
} from '@/videobook/subtitles-model'
import { subtitlesPhraseHint, type SubtitlesPanelProps } from './subtitles-sections'

type Edit = (edits: CaptionEdit[], coalesce?: string | null) => boolean
type TimingField = 'start' | 'end'

type SubtitlesTranscriptProps = {
  document: CaptionDocument
  memory: CaptionLineMemory
  activeWordId: string | null
  selectedWordId: string | null
  selectedPhraseId: string | null
  disabled: boolean
  touch: boolean
  panel: SubtitlesPanelProps | undefined
  onSeek: (seconds: number) => void
  onSelectWord: (wordId: string, phraseId: string) => void
  onSelectPhrase: (phraseId: string) => void
  onEdit: Edit
}

type PhraseRowProps = {
  row: SubtitlePhraseRow
  document: CaptionDocument
  lines: SubtitlePhraseLine[]
  activeWordId: string | null
  selectedWordId: string | null
  selected: boolean
  disabled: boolean
  onSeek: (seconds: number) => void
  onSelectWord: (wordId: string, phraseId: string) => void
  onSelectPhrase: (phraseId: string) => void
  onEdit: Edit
}

const TIMING_LABELS: Record<TimingField, string> = { start: 'Start', end: 'End' }

function consumeEnter(event: KeyboardEvent<HTMLInputElement>, commit: () => void, cancel: () => void) {
  if (event.key === 'Enter') {
    event.preventDefault()
    commit()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    cancel()
  }
}

type TranslationFieldProps = {
  phraseId: string
  line: SubtitlePhraseLine
  disabled: boolean
  onEdit: Edit
}

function TranslationField({ phraseId, line, disabled, onEdit }: TranslationFieldProps) {
  const [draft, setDraft] = useState(line.text ?? '')
  const committed = useRef(false)
  const name = subtitleLanguageName(line.language)
  const setLine = (text: string | null) => onEdit([{ op: 'set_phrase_translation', phrase_id: phraseId, language: line.language, text }], `translation:${phraseId}:${line.language}`)
  const commit = () => {
    if (committed.current || draft === (line.text ?? '')) return
    committed.current = true
    if (!setLine(draft)) {
      committed.current = false
      setDraft(line.text ?? '')
    }
  }
  return (
    <div className="subtitles-phrase-translation" data-edited={line.edited ? 'true' : undefined} data-missing={line.text === null ? 'true' : undefined}>
      <span className="subtitles-translation-tag" title={name}>{line.language.toUpperCase()}</span>
      <input
        type="text"
        value={draft}
        maxLength={MAX_CAPTION_TRANSLATION_LENGTH}
        placeholder="Not translated yet"
        disabled={disabled}
        aria-label={`${name} line`}
        title={line.edited ? 'Written by you' : undefined}
        onChange={(event) => {
          committed.current = false
          setDraft(event.target.value)
        }}
        onBlur={commit}
        onKeyDown={(event) => consumeEnter(event, commit, () => setDraft(line.text ?? ''))}
      />
      {line.edited && <span className="subtitles-translation-note">written by you</span>}
      {line.edited && (
        <button type="button" className="subtitles-icon-button" disabled={disabled} aria-label={`Use the machine ${name} translation`} title="Use the machine translation" onClick={() => setLine(null)}>
          <RotateCcw size={15} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

function seconds(value: string): number | null {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.round(parsed * 1000) / 1000 : null
}

type WordEditorProps = {
  document: CaptionDocument
  word: CaptionWord
  phraseId: string
  disabled: boolean
  onEdit: Edit
  onSeek: (seconds: number) => void
}

function WordEditor({ document, word, phraseId, disabled, onEdit, onSeek }: WordEditorProps) {
  const [text, setText] = useState(word.text)
  const [start, setStart] = useState(word.start.toFixed(2))
  const [end, setEnd] = useState(word.end.toFixed(2))
  const phrase = document.phrases.find((candidate) => candidate.id === phraseId)
  const isPhraseStart = phrase?.wordIds[0] === word.id
  const phraseIndex = document.phrases.findIndex((candidate) => candidate.id === phraseId)
  const hasNext = phraseIndex >= 0 && phraseIndex < document.phrases.length - 1

  const commitText = () => {
    if (text.trim() === word.text) return
    if (!onEdit([{ op: 'set_word_text', word_id: word.id, text }])) setText(word.text)
  }
  const commitTiming = (nextStart: number | null, nextEnd: number | null) => {
    if (nextStart === null || nextEnd === null) return
    if (nextStart === word.start && nextEnd === word.end) return
    if (onEdit([{ op: 'set_word_timing', word_id: word.id, start: nextStart, end: nextEnd }], `timing:${word.id}`)) {
      setStart(nextStart.toFixed(2))
      setEnd(nextEnd.toFixed(2))
      onSeek(nextStart)
    }
  }
  const nudge = (field: TimingField, delta: number) => {
    const nextStart = Math.max(0, Math.round((word.start + (field === 'start' ? delta : 0)) * 1000) / 1000)
    const nextEnd = Math.round((word.end + (field === 'end' ? delta : 0)) * 1000) / 1000
    commitTiming(nextStart, nextEnd)
  }
  const resetTiming = () => {
    setStart(word.start.toFixed(2))
    setEnd(word.end.toFixed(2))
  }
  const insertAfter = () => {
    const at = document.words.findIndex((candidate) => candidate.id === word.id)
    const next = document.words.slice(at + 1).find((candidate) => !candidate.hidden)
    const begin = Math.round(word.end * 1000) / 1000
    const finish = Math.round(Math.min(next ? next.start : word.end + 0.4, begin + 0.4) * 1000) / 1000
    onEdit([{ op: 'insert_word', after_word_id: word.id, text: 'new', start: begin, end: Math.max(finish, begin + 0.05) }])
  }

  return (
    <div className="subtitles-word-editor" role="group" aria-label={`Edit word ${word.text}`}>
      <div className="subtitles-word-fields">
        <label className="subtitles-word-field subtitles-word-text">
          <span>Word</span>
          <input
            type="text"
            value={text}
            disabled={disabled}
            aria-label="Word text"
            onChange={(event) => setText(event.target.value)}
            onBlur={commitText}
            onKeyDown={(event) => consumeEnter(event, commitText, () => setText(word.text))}
          />
        </label>
        {(['start', 'end'] as const).map((field) => (
          <div className="subtitles-word-field" key={field}>
            <span>{TIMING_LABELS[field]}</span>
            <span className="confirm-stepper">
              <button type="button" disabled={disabled} aria-label={`${field} 50 ms earlier`} onClick={() => nudge(field, -0.05)}>−</button>
              <input
                type="number"
                step={0.01}
                min={0}
                disabled={disabled}
                aria-label={`Word ${field} in seconds`}
                value={field === 'start' ? start : end}
                onChange={(event) => (field === 'start' ? setStart(event.target.value) : setEnd(event.target.value))}
                onBlur={() => commitTiming(seconds(start), seconds(end))}
                onKeyDown={(event) => consumeEnter(event, () => commitTiming(seconds(start), seconds(end)), resetTiming)}
              />
              <button type="button" disabled={disabled} aria-label={`${field} 50 ms later`} onClick={() => nudge(field, 0.05)}>+</button>
            </span>
          </div>
        ))}
      </div>
      <div className="confirm-actions-row subtitles-word-actions">
        <button type="button" disabled={disabled} onClick={() => onEdit([{ op: 'hide_word', word_id: word.id, hidden: !word.hidden }])}>
          {word.hidden ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}
          {word.hidden ? 'Show' : 'Hide'}
        </button>
        <button type="button" disabled={disabled || !word.analysed || !isCorrectedWord(word)} onClick={() => onEdit([{ op: 'reset_word', word_id: word.id }])}>
          <RotateCcw size={14} aria-hidden="true" />Reset
        </button>
        <button type="button" disabled={disabled || isPhraseStart} onClick={() => onEdit([{ op: 'split_phrase', word_id: word.id }])}>
          <Scissors size={14} aria-hidden="true" />New phrase here
        </button>
        <button type="button" disabled={disabled || !hasNext} onClick={() => onEdit([{ op: 'merge_phrase', phrase_id: phraseId }])}>
          <Merge size={14} aria-hidden="true" />Join next phrase
        </button>
        <button type="button" disabled={disabled} onClick={insertAfter}>
          <Plus size={14} aria-hidden="true" />Add word after
        </button>
      </div>
    </div>
  )
}

const PhraseRow = memo(function PhraseRow({ row, document, lines, activeWordId, selectedWordId, selected, disabled, onSeek, onSelectWord, onSelectPhrase, onEdit }: PhraseRowProps) {
  const override = document.phrases[row.index]?.positions[document.aspect]
  const selectedWord = selectedWordId ? row.words.find((word) => word.id === selectedWordId) ?? null : null
  return (
    <li className="subtitles-phrase" data-selected={selected ? 'true' : undefined}>
      <button
        type="button"
        className="subtitles-phrase-head"
        aria-pressed={selected}
        disabled={disabled}
        onClick={() => {
          onSelectPhrase(row.id)
          onSeek(row.start)
        }}
      >
        <span className="subtitles-phrase-index">{row.index + 1}</span>
        <span>{formatCaptionTime(row.start)}</span>
        {override !== undefined && <span className="subtitles-phrase-pin" title="This phrase has its own position">{Math.round(override * 100)}%</span>}
      </button>
      <div className="subtitles-words">
        {row.words.map((word) => (
          <button
            key={word.id}
            type="button"
            className="subtitles-word"
            data-active={word.id === activeWordId ? 'true' : undefined}
            data-corrected={isCorrectedWord(word) ? 'true' : undefined}
            data-hidden={word.hidden ? 'true' : undefined}
            aria-pressed={word.id === selectedWordId}
            disabled={disabled}
            title={`${formatCaptionTime(effectiveWordTiming(word, document.style).start)} · click to play from here`}
            onClick={() => {
              onSelectWord(word.id, row.id)
              onSeek(effectiveWordTiming(word, document.style).start)
            }}
          >
            {word.text}
          </button>
        ))}
      </div>
      {selectedWord && (
        <WordEditor
          key={`${selectedWord.id}:${selectedWord.text}:${selectedWord.start}:${selectedWord.end}`}
          document={document}
          word={selectedWord}
          phraseId={row.id}
          disabled={disabled}
          onEdit={onEdit}
          onSeek={onSeek}
        />
      )}
      {lines.map((line) => (
        <TranslationField key={`${line.language}:${line.edited}:${line.text ?? ''}`} phraseId={row.id} line={line} disabled={disabled} onEdit={onEdit} />
      ))}
    </li>
  )
})

export function SubtitlesTranscript(props: SubtitlesTranscriptProps) {
  const { document, activeWordId, selectedWordId, selectedPhraseId, disabled } = props
  const rows = useMemo(() => subtitlePhraseRows(document), [document])
  const lines = useMemo(() => subtitlePhraseLines(document, props.memory), [document, props.memory])
  const landmark = props.panel ?? { 'aria-label': 'Transcript' }
  return (
    <section className="subtitles-transcript" {...landmark}>
      <div className="subtitles-section-head">
        <span className="confirm-section-label">Transcript</span>
        <span className="subtitles-hint">{subtitlesPhraseHint(rows.length, props.touch)}</span>
      </div>
      <ol className="subtitles-phrases">
        {rows.map((row) => {
          const contains = (id: string | null) => (id && row.words.some((word) => word.id === id) ? id : null)
          return (
            <PhraseRow
              key={row.id}
              row={row}
              document={document}
              lines={phraseLinesOf(lines, row.id)}
              activeWordId={contains(activeWordId)}
              selectedWordId={contains(selectedWordId)}
              selected={row.id === selectedPhraseId}
              disabled={disabled}
              onSeek={props.onSeek}
              onSelectWord={props.onSelectWord}
              onSelectPhrase={props.onSelectPhrase}
              onEdit={props.onEdit}
            />
          )
        })}
      </ol>
    </section>
  )
}
