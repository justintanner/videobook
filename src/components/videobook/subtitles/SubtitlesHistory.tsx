import { Redo2, Undo2 } from 'lucide-react'
import type { SubtitleEditor, SubtitleSaveState } from '@/videobook/useSubtitleEditor'

const SAVE_LABELS: Record<SubtitleSaveState, string> = {
  saved: 'Saved',
  dirty: 'Unsaved changes',
  saving: 'Saving…',
  error: 'Not saved',
  conflict: 'Changed elsewhere',
}

export function SubtitlesHistory({ editor }: { editor: SubtitleEditor }) {
  const { state } = editor
  return (
    <>
      <button type="button" className="subtitles-history-button" aria-label="Undo" title="Undo (⌘Z)" disabled={state.past.length === 0 || state.rendering} onClick={editor.undo}><Undo2 size={16} aria-hidden="true" /></button>
      <button type="button" className="subtitles-history-button" aria-label="Redo" title="Redo (⇧⌘Z)" disabled={state.future.length === 0 || state.rendering} onClick={editor.redo}><Redo2 size={16} aria-hidden="true" /></button>
      <span className="subtitles-save-state" data-state={state.save}>{SAVE_LABELS[state.save]}</span>
    </>
  )
}
