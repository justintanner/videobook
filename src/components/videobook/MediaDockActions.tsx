import { Captions, ClipboardCopy, Download, Layers, Maximize2 } from 'lucide-react'
import type { MediaDockKind } from '@/videobook/media-dock'
import { useMediaFileActions, type MediaFileToolCall } from '@/videobook/use-media-file-actions'
import { BusyIndicator } from './BusyIndicator'
import { DubVideoAction } from './DubVideoAction'

type MediaDockFullscreenAction = {
  address: string
  onOpen: () => void
}

export type MediaDockTranscribeAction = {
  label: string
  running: boolean
  disabled: boolean
  onRun: () => void
}

export type MediaDockGraphicsAction = {
  address: string
  disabled: boolean
  onOpen: () => void
}

function FullscreenAction({ address, onOpen }: MediaDockFullscreenAction) {
  const label = `Open @${address} fullscreen`
  return (
    <button
      type="button"
      className="dock-button inspector-media-file-action"
      aria-label={label}
      title={label}
      onClick={onOpen}
    >
      <Maximize2 size={15} aria-hidden="true" />
      <span>Fullscreen</span>
    </button>
  )
}

function TranscribeAction({ label, running, disabled, onRun }: MediaDockTranscribeAction) {
  return (
    <button
      type="button"
      className="dock-button inspector-media-file-action"
      aria-label={label}
      title={label}
      aria-busy={running}
      disabled={disabled}
      onClick={onRun}
    >
      {running ? <BusyIndicator size={15} /> : <Captions size={15} aria-hidden="true" />}
      <span>{running ? 'Transcribing…' : label}</span>
    </button>
  )
}

function GraphicsAction({ address, disabled, onOpen }: MediaDockGraphicsAction) {
  const label = `Open graphics for @${address}`
  return (
    <button type="button" className="dock-button inspector-media-file-action" aria-label={label} title={label} disabled={disabled} onClick={onOpen}>
      <Layers size={15} aria-hidden="true" />
      <span>Graphics</span>
    </button>
  )
}

export function MediaDockActions({
  bookId,
  artifactId,
  kind,
  busy,
  call,
  fullscreen,
  transcribe,
  graphics,
  dub,
}: {
  bookId: string
  artifactId: string
  kind: MediaDockKind
  busy: boolean
  call: MediaFileToolCall | undefined
  fullscreen?: MediaDockFullscreenAction
  transcribe?: MediaDockTranscribeAction
  graphics?: MediaDockGraphicsAction
  dub?: { notebookId: string; cellId: string; onRefresh: () => Promise<unknown> }
}) {
  const { state, available, run } = useMediaFileActions({ call, bookId, artifactId })
  const running = state.phase === 'running'
  const disabled = busy || !available || running

  return (
    <section className="inspector-media-file-actions" aria-label="Media actions">
      <div className="inspector-media-file-buttons">
        {fullscreen && <FullscreenAction {...fullscreen} />}
        <button
          type="button"
          className="dock-button inspector-media-file-action"
          disabled={disabled}
          aria-label={`Copy ${kind}`}
          aria-busy={running && state.action === 'copy'}
          title="Copy the original media file to the clipboard"
          onClick={() => void run('copy')}
        >
          {running && state.action === 'copy'
            ? <BusyIndicator size={15} />
            : <ClipboardCopy size={15} aria-hidden="true" />}
          <span>{running && state.action === 'copy' ? 'Copying…' : 'Copy file'}</span>
        </button>
        <button
          type="button"
          className="dock-button inspector-media-file-action"
          disabled={disabled}
          aria-label={`Download ${kind}`}
          aria-busy={running && state.action === 'download'}
          title="Save the original media file to Downloads"
          onClick={() => void run('download')}
        >
          {running && state.action === 'download'
            ? <BusyIndicator size={15} />
            : <Download size={15} aria-hidden="true" />}
          <span>{running && state.action === 'download' ? 'Downloading…' : 'Download'}</span>
        </button>
        {transcribe && <TranscribeAction {...transcribe} />}
        {kind === 'video' && dub && <DubVideoAction {...dub} bookId={bookId} call={call} busy={busy} />}
        {graphics && <GraphicsAction {...graphics} />}
      </div>
      {state.phase === 'done' && <p className="inspector-media-file-status" role="status">{state.message}</p>}
      {state.phase === 'failed' && (
        <p className="inspector-media-file-status inspector-insight-error" role="alert">{state.message}</p>
      )}
    </section>
  )
}
