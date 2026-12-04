import type { RefObject } from 'react'
import type { TimelineCommitResult } from '@/components/videobook/TimelineEditor'
import type { EditPreview, Sequence } from 'videobook-engine'
import type { EditCommandStage } from './command-plan'
import { editPreviewError } from './command-plan-edit'
import { sequenceContentRevision } from './sequence-revision'
import { asString, recordValue } from './value-decoders'
import { asCommandPlan, asSequence } from './workspace-responses'

type TimelineEditingOptions = {
  bookId: string
  ready: boolean
  call: (
    tool: string,
    args: Record<string, unknown>,
  ) => Promise<unknown>
  setSequence: (sequence: Sequence) => void
  watchSnapshotClockRef: RefObject<number>
}

export function useTimelineEditing({
  bookId,
  ready,
  call,
  setSequence,
  watchSnapshotClockRef,
}: TimelineEditingOptions) {
  const commitTimelineEdit = async (
    request: Record<string, unknown>,
    expectedSequence: Sequence,
  ): Promise<TimelineCommitResult> => {
    if (!ready) throw new Error('Connect to the book before editing the timeline.')
    if (!bookId) throw new Error('Load or create a book first.')
    const plan = asCommandPlan(await call('plan_sequence_edit', {
      book_id: bookId,
      source_surface: 'ui',
      actor: 'videobook-user',
      expected_revision: await sequenceContentRevision(expectedSequence),
      edits: [request],
    }))
    const stage = plan.stages.find(
      (candidate): candidate is EditCommandStage => candidate.kind === 'edit',
    )
    if (!stage) throw new Error('The sequence plan has no edit stage')
    const preview = await call('preview_edit_intent', {
      book_id: bookId,
      intent: stage.intent,
    }) as EditPreview
    const invalid = editPreviewError(preview)
    if (invalid) throw new Error(invalid)
    const committed = recordValue(await call('commit_edit_intent', {
      book_id: bookId,
      intent: stage.intent,
      preview_hash: preview.previewHash,
    }))
    const nextSequence = asSequence(committed?.sequence)
    const actionId = asString(committed?.actionId)
    if (!nextSequence || !actionId) {
      throw new Error('The server returned an invalid sequence edit commit')
    }
    watchSnapshotClockRef.current = performance.now()
    setSequence(nextSequence)
    return {
      sequence: nextSequence,
      actionId,
      beforeRevision: stage.intent.baseRevision,
    }
  }

  const restoreTimelineRevision = async (
    targetRevision: string,
    expectedRevision: string,
  ): Promise<TimelineCommitResult> => {
    if (!ready) throw new Error('Connect to the book before editing the timeline.')
    if (!bookId) throw new Error('Load or create a book first.')
    const restored = recordValue(await call('restore_edit_action', {
      book_id: bookId,
      target_revision: targetRevision,
      base_revision: expectedRevision,
      actor: 'videobook-user',
      source_surface: 'ui',
    }))
    const nextSequence = asSequence(restored?.sequence)
    const actionId = asString(restored?.actionId)
    if (!nextSequence || !actionId) {
      throw new Error('The server returned an invalid sequence restore')
    }
    watchSnapshotClockRef.current = performance.now()
    setSequence(nextSequence)
    return {
      sequence: nextSequence,
      actionId,
      beforeRevision: expectedRevision,
    }
  }

  return { commitTimelineEdit, restoreTimelineRevision }
}
