import { captionsToSubtitleFile, type CaptionExportFormat } from '../../../../server/src/captions/export'
import type { CaptionDocument } from '../../../../server/src/captions/model'
import type { SubtitleEditor } from '@/videobook/useSubtitleEditor'
import { resolvedSubtitleDocument, type SubtitlesRead } from '@/videobook/subtitles-model'
import { Toggle } from './SubtitlesFields'

const EXPORT_FORMATS: readonly CaptionExportFormat[] = ['srt', 'vtt']

function download(document: CaptionDocument, label: string, format: CaptionExportFormat) {
  const blob = new Blob([captionsToSubtitleFile(document, format)], { type: format === 'srt' ? 'application/x-subrip' : 'text/vtt' })
  const url = URL.createObjectURL(blob)
  const anchor = window.document.createElement('a')
  anchor.href = url
  anchor.download = `${label.replace(/[^\p{L}\p{N}._ -]+/gu, '').trim() || 'subtitles'}.${format}`
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function OutputChoice({ editor }: { editor: SubtitleEditor }) {
  const { state } = editor
  const replaceable = state.target?.kind === 'video'
  return (
    <div className="confirm-segmented subtitles-output" role="group" aria-label="Render output">
      <button type="button" aria-pressed={state.output === 'new'} disabled={state.rendering} onClick={() => editor.setOutput('new')}>New video</button>
      <button type="button" aria-pressed={state.output === 'replace'} disabled={state.rendering || !replaceable}
        title={replaceable ? undefined : 'An exported timeline can only render a new copy.'} onClick={() => editor.setOutput('replace')}>Replace video</button>
    </div>
  )
}

function ExportChoice({ document, read, label }: { document: CaptionDocument | null; read: SubtitlesRead | null; label: string }) {
  return (
    <div className="subtitles-export" role="group" aria-label="Export subtitles">
      <span aria-hidden="true">Export</span>
      {EXPORT_FORMATS.map((format) => (
        <button key={format} type="button" disabled={!document} onClick={() => document && download(resolvedSubtitleDocument(document, read), label, format)}>
          {format.toUpperCase()}
        </button>
      ))}
    </div>
  )
}

export function SubtitlesOutputActions({ editor }: { editor: SubtitleEditor }) {
  const { state } = editor
  return (
    <>
      <OutputChoice editor={editor} />
      {state.read?.graphics_revision && (
        <Toggle label="With graphics" checked={state.withGraphics ?? true} disabled={state.rendering || state.renderQueued} onChange={editor.setWithGraphics} />
      )}
      <ExportChoice document={state.document} read={state.read} label={state.target?.label ?? 'video'} />
    </>
  )
}
