import { useState } from 'react'
import {
  Check,
  CircleAlert,
  Copy,
  Download,
} from 'lucide-react'
import { SkeletonCodeLines } from './LoadingSkeleton'
import {
  canDownloadTranscriptSrt,
  ELEVENLABS_TRANSCRIPT_CARD_TITLE,
  PLAIN_TRANSCRIPT_CARD_TITLE,
  resolveTranscriptCardView,
  transcriptBodyFormat,
  transcriptSourceBody,
  transcriptSourceCopyText,
  transcriptSourceEmptyMessage,
  transcriptSourceMeta,
  type MediaTranscript,
  type MediaTranscriptSources,
  type TranscriptBodyFormat,
  type TranscriptCardView,
  type TranscriptSidecarSource,
} from '@/videobook/media-insights'

type CopyState = 'idle' | 'copied' | 'failed'

type MediaInsightsPanelProps = {
  artifactId: string
  transcript: MediaTranscriptSources | null
  busy: boolean
  error: string | null
  onLoadTranscriptJson?: (
    source: TranscriptSidecarSource,
  ) => Promise<{ text: string; file: string }>
  onDownloadTranscriptSrt?: () => void
}

function copyLabel(state: CopyState): string {
  if (state === 'copied') return 'Copied'
  return state === 'failed' ? 'Retry' : 'Copy'
}

function TranscriptText({
  text,
  label,
  format,
}: {
  text: string
  label: string
  format: TranscriptBodyFormat
}) {
  return (
    <pre
      className="inspector-transcript-text"
      data-format={format}
      tabIndex={0}
      aria-label={label}
    >
      {text}
    </pre>
  )
}

function TranscriptSourceCard({
  source,
  title,
  transcript,
  busy,
  onLoadTranscriptJson,
  onDownloadTranscriptSrt,
}: {
  source: TranscriptSidecarSource
  title: string
  transcript: MediaTranscript | null
  busy: boolean
  onLoadTranscriptJson?: MediaInsightsPanelProps['onLoadTranscriptJson']
  onDownloadTranscriptSrt?: () => void
}) {
  const [requestedView, setRequestedView] = useState<TranscriptCardView | null>(
    null,
  )
  const [copyState, setCopyState] = useState<CopyState>('idle')
  const [jsonText, setJsonText] = useState<string | null>(null)
  const [jsonFile, setJsonFile] = useState<string | null>(null)
  const [jsonError, setJsonError] = useState<string | null>(null)
  const [jsonLoading, setJsonLoading] = useState(false)
  const view = resolveTranscriptCardView(transcript, requestedView)
  const showSrt = source === 'elevenlabs'
  const canDownload = showSrt && canDownloadTranscriptSrt(transcript)
  const body = transcriptSourceBody({
    source,
    transcript,
    view,
    jsonText,
  })
  const meta = transcriptSourceMeta({
    transcript,
    view,
    jsonFile,
  })
  const copyText = transcriptSourceCopyText({
    source,
    transcript,
    view,
    jsonText,
  })
  const emptyMessage = transcriptSourceEmptyMessage({
    source,
    transcript,
    view,
    jsonLoading,
    jsonError,
    body,
  })
  const format = transcriptBodyFormat({ source, transcript, view })
  const jsonEnabled = Boolean(transcript)
  const canCopy = Boolean(copyText)

  const copy = async () => {
    if (!copyText) return
    try {
      await navigator.clipboard.writeText(copyText)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }

  const selectView = (next: TranscriptCardView) => {
    if (next === 'json' && !jsonEnabled) return
    setRequestedView(next)
    if (
      next !== 'json'
      || jsonText !== null
      || jsonLoading
      || !onLoadTranscriptJson
    ) {
      return
    }
    setJsonLoading(true)
    setJsonError(null)
    void onLoadTranscriptJson(source)
      .then((result) => {
        setJsonText(result.text)
        setJsonFile(result.file)
      })
      .catch((error: unknown) => {
        setJsonError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        setJsonLoading(false)
      })
  }

  return (
    <section className="inspector-insight-block" aria-label={title}>
      <header className="inspector-insight-header">
        <span className="inspector-media-field-label">{title}</span>
        <div
          className="dock-segmented dock-segmented-compact inspector-transcript-tabs"
          role="tablist"
          aria-label={`${title} view`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={view === 'text'}
            className={view === 'text'
              ? 'inspector-transcript-tab active'
              : 'inspector-transcript-tab'}
            onClick={() => selectView('text')}
          >
            Text
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'json'}
            aria-disabled={!jsonEnabled}
            disabled={!jsonEnabled}
            title={jsonEnabled
              ? 'JSON'
              : source === 'plain'
                ? 'No GPT-4o translation'
                : 'No ElevenLabs transcript'}
            className={view === 'json'
              ? 'inspector-transcript-tab active'
              : 'inspector-transcript-tab'}
            onClick={() => selectView('json')}
          >
            JSON
          </button>
        </div>
        <div className="inspector-insight-header-actions">
          {canCopy && (
            <button
              type="button"
              className={`dock-button-quiet inspector-prompt-copy${copyState === 'copied' ? ' copied' : ''}`}
              aria-label={copyState === 'copied'
                ? `${title} copied`
                : `Copy ${title}`}
              title={copyState === 'copied'
                ? `${title} copied`
                : `Copy ${title}`}
              onClick={() => void copy()}
            >
              {copyState === 'copied'
                ? <Check size={14} aria-hidden="true" />
                : <Copy size={14} aria-hidden="true" />}
              <span aria-live="polite">{copyLabel(copyState)}</span>
            </button>
          )}
          {showSrt && (
            <button
              type="button"
              className="dock-button-quiet inspector-prompt-copy"
              aria-label={canDownload
                ? 'Download SRT'
                : 'Download SRT unavailable'}
              title={canDownload
                ? 'Download SRT'
                : 'No word-timed ElevenLabs transcript'}
              disabled={!canDownload || busy || !onDownloadTranscriptSrt}
              onClick={() => onDownloadTranscriptSrt?.()}
            >
              <Download size={14} aria-hidden="true" />
              <span>SRT</span>
            </button>
          )}
        </div>
      </header>
      <div className="inspector-insight-body" aria-busy={jsonLoading || undefined}>
        {meta && <p className="inspector-insight-meta">{meta}</p>}
        {body && !emptyMessage
          ? <TranscriptText text={body} label={`${title} ${view}`} format={format} />
          : jsonLoading
            ? (
              <div className="inspector-insight-empty">
                <SkeletonCodeLines lines={4} label={emptyMessage ?? 'Loading JSON…'} />
              </div>
            )
            : (
              <div className="inspector-insight-empty">
                <p>{emptyMessage ?? 'No transcript yet.'}</p>
              </div>
            )}
      </div>
    </section>
  )
}

export function MediaInsightsPanel({
  artifactId,
  transcript,
  busy,
  error,
  onLoadTranscriptJson,
  onDownloadTranscriptSrt,
}: MediaInsightsPanelProps) {
  return (
    <div className="inspector-media-insights">
      <TranscriptSourceCard
        key={`${artifactId}:plain`}
        source="plain"
        title={PLAIN_TRANSCRIPT_CARD_TITLE}
        transcript={transcript?.plain ?? null}
        busy={busy}
        onLoadTranscriptJson={onLoadTranscriptJson}
      />
      <TranscriptSourceCard
        key={`${artifactId}:elevenlabs`}
        source="elevenlabs"
        title={ELEVENLABS_TRANSCRIPT_CARD_TITLE}
        transcript={transcript?.elevenlabs ?? null}
        busy={busy}
        onLoadTranscriptJson={onLoadTranscriptJson}
        onDownloadTranscriptSrt={onDownloadTranscriptSrt}
      />
      {error && (
        <p className="inspector-insight-error" role="alert">
          <CircleAlert size={12} aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </div>
  )
}
