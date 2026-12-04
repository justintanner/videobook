import { lazy } from 'react'
import { ConfirmSheet } from '../confirm/ConfirmSheet'
import type { SubtitleEditor } from '@/videobook/useSubtitleEditor'
import { subtitlesRenderBlocker, type SubtitleRenderOutput } from '@/videobook/subtitles-model'
import type { ConfirmSheetEffect } from '../confirm/ConfirmSheetHints'
import { SubtitlesHistory } from './SubtitlesHistory'
import { SubtitlesOutputActions } from './SubtitlesOutput'
import { useSubtitlesLayout } from './useSubtitlesLayout'

const SubtitlesBody = lazy(async () => ({ default: (await import('./SubtitlesBody')).SubtitlesBody }))

const OUTPUT_EFFECTS: Record<SubtitleRenderOutput, ConfirmSheetEffect> = {
  new: { label: 'New video cell · source kept', tone: 'default' },
  replace: { label: 'Replaces the video · earlier version kept', tone: 'warning' },
}

function SubtitlesKeyHints() {
  return (
    <span>
      <kbd>Space</kbd> plays · <kbd>←</kbd><kbd>→</kbd> step a frame · <kbd>⌘Z</kbd> undo · <kbd>⌘↵</kbd> renders from any field
    </span>
  )
}

export function SubtitlesSheet({ editor, applyFormId, onClose }: { editor: SubtitleEditor; applyFormId: string; onClose: () => void }) {
  const { state } = editor
  const { layout, historyInHeader } = useSubtitlesLayout()
  const blocking = subtitlesRenderBlocker(state.read, state.document, state.save === 'conflict')
  return (
    <ConfirmSheet
      kind="subtitles"
      ariaLabel="Subtitles editor"
      tag="SUBTITLES"
      title={`Subtitles · ${state.target?.label ?? 'video'}`}
      address={state.target?.address ? `@${state.target.address}` : null}
      applyLabel="Render"
      cancelLabel="Close"
      busy={state.rendering || state.renderQueued}
      busyLabel={state.renderQueued ? 'Preparing, then rendering…' : 'Queuing render…'}
      effect={OUTPUT_EFFECTS[state.output]}
      validation={{ blocking, notice: null }}
      applyFormId={applyFormId}
      onCancel={onClose}
      hints={<SubtitlesKeyHints />}
      headerActions={historyInHeader ? <SubtitlesHistory editor={editor} /> : null}
      secondaryActions={layout === 'compact' ? null : <SubtitlesOutputActions editor={editor} />}
    >
      <SubtitlesBody editor={editor} />
    </ConfirmSheet>
  )
}
