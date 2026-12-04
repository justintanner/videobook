import { useState, type KeyboardEvent } from 'react'
import type { SceneData, SceneMarker } from '../../../../server/src/scene-cuts'
import {
  cutKey,
  cutReviewRows,
  nextPendingCut,
  previousCut,
  reviewProgress,
  weakerCandidates,
  type CutReviewRow,
} from '@/videobook/cut-review'
import {
  addSceneCut,
  moveSceneCut,
  removeSceneCut,
  snapToFrame,
  type SceneCutEdit,
} from '@/videobook/scene-timeline-edits'

const FALLBACK_FRAME_STEP = 1 / 30
const REVIEW_KEYS = new Set(['k', 'x', 'j', 'delete', 'backspace', 'arrowleft', 'arrowright'])

type ReviewState = {
  currentSeconds: number | null
  removedSeconds: number[]
  reviewedKeys: ReadonlySet<string>
}

export type SceneCutReviewModel = {
  addCut: (seconds: number) => void
  addWeaker: () => void
  current: number | null
  currentIndex: number
  currentRow: CutReviewRow | null
  currentSeconds: number | null
  handleKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
  keep: () => void
  moveTo: (seconds: number) => void
  next: () => void
  nextSeconds: number | null
  pick: (seconds: number) => void
  previous: () => void
  previousSeconds: number | null
  progress: { done: number; total: number }
  remove: () => void
  restore: (seconds: number) => void
  rows: CutReviewRow[]
  select: (seconds: number) => void
  step: number
  weaker: SceneMarker[]
}

function withoutKey(keys: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(keys)
  next.delete(key)
  return next
}

function nextCutAfter(rows: readonly CutReviewRow[], after: number | null): number | null {
  if (after === null) return null
  return rows.find((row) => row.status !== 'removed' && row.t > after)?.t ?? null
}

function reviewKey(event: KeyboardEvent<HTMLDivElement>): string | null {
  if (event.target instanceof HTMLInputElement || event.metaKey || event.ctrlKey) return null
  const key = event.key.toLowerCase()
  return REVIEW_KEYS.has(key) ? key : null
}

export function useSceneCutReview(input: {
  cutPointsSeconds: number[]
  frameStep: number | null
  onChange: (edit: SceneCutEdit) => void
  scenes: SceneData
  sourceDurationSeconds: number
}): SceneCutReviewModel {
  const { cutPointsSeconds, frameStep, onChange, scenes, sourceDurationSeconds } = input
  const step = frameStep ?? FALLBACK_FRAME_STEP
  const [review, setReview] = useState<ReviewState>(() => ({
    currentSeconds: cutPointsSeconds[0] ?? null,
    removedSeconds: [],
    reviewedKeys: new Set(),
  }))
  const rows = cutReviewRows({
    cutPointsSeconds,
    frameStep,
    removedSeconds: review.removedSeconds,
    reviewedKeys: review.reviewedKeys,
    scenes,
  })
  const weaker = weakerCandidates({ cutPointsSeconds, frameStep, removedSeconds: review.removedSeconds, scenes })
  const currentIndex = review.currentSeconds === null ? -1 : cutPointsSeconds.indexOf(review.currentSeconds)
  const current = currentIndex >= 0 ? cutPointsSeconds[currentIndex]! : null
  const currentRow = rows.find((row) => row.t === review.currentSeconds) ?? null
  const previousSeconds = review.currentSeconds === null ? null : previousCut(rows, review.currentSeconds)
  const nextSeconds = nextCutAfter(rows, review.currentSeconds)

  const select = (seconds: number) => setReview((state) => ({ ...state, currentSeconds: seconds }))
  const keep = () => {
    if (current === null) return
    const reviewedKeys = new Set(review.reviewedKeys).add(cutKey(current))
    const nextRows = rows.map((row) => row.t === current ? { ...row, status: 'kept' as const } : row)
    setReview({ ...review, reviewedKeys, currentSeconds: nextPendingCut(nextRows, current) ?? current })
  }
  const remove = () => {
    if (current === null) return
    const nextRows = rows.map((row) => row.t === current ? { ...row, status: 'removed' as const } : row)
    onChange(removeSceneCut({ cutPointsSeconds, index: currentIndex }))
    setReview({
      reviewedKeys: withoutKey(review.reviewedKeys, cutKey(current)),
      removedSeconds: [...review.removedSeconds, current],
      currentSeconds: nextPendingCut(nextRows, current) ?? current,
    })
  }
  const restore = (seconds: number) => {
    const edit = addSceneCut({ cutPointsSeconds, seconds, sourceDurationSeconds })
    if (!edit) return
    onChange(edit)
    setReview({
      ...review,
      removedSeconds: review.removedSeconds.filter((t) => t !== seconds),
      currentSeconds: seconds,
    })
  }
  const pick = (seconds: number) => {
    const row = rows.find((candidate) => candidate.t === seconds)
    if (row?.status === 'removed') restore(seconds)
    else select(seconds)
  }
  const addCut = (seconds: number) => {
    const edit = addSceneCut({ cutPointsSeconds, seconds, sourceDurationSeconds })
    if (!edit) return
    onChange(edit)
    select(seconds)
  }
  const addWeaker = () => {
    const added = weaker.reduce<number[]>((cuts, marker) =>
      addSceneCut({ cutPointsSeconds: cuts, seconds: marker.t, sourceDurationSeconds })?.cutPointsSeconds ?? cuts,
    cutPointsSeconds)
    onChange({ cutPointsSeconds: added, selectedIndex: 0 })
  }
  const moveTo = (seconds: number) => {
    if (current === null) return
    const edit = moveSceneCut({ cutPointsSeconds, index: currentIndex, seconds: snapToFrame(seconds, step), sourceDurationSeconds })
    const moved = edit.cutPointsSeconds[currentIndex]!
    onChange(edit)
    const reviewedKeys = review.reviewedKeys.has(cutKey(current))
      ? new Set(withoutKey(review.reviewedKeys, cutKey(current))).add(cutKey(moved))
      : review.reviewedKeys
    setReview({ ...review, reviewedKeys, currentSeconds: moved })
  }
  const previous = () => {
    if (previousSeconds !== null) select(previousSeconds)
  }
  const next = () => {
    if (nextSeconds !== null) select(nextSeconds)
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const key = reviewKey(event)
    if (key === null || current === null) return
    event.preventDefault()
    event.stopPropagation()
    if (key === 'k') keep()
    else if (key === 'x' || key === 'delete' || key === 'backspace') remove()
    else if (key === 'j') previous()
    else moveTo(current + (key === 'arrowleft' ? -1 : 1) * (event.shiftKey ? 0.1 : step))
  }

  return {
    addCut,
    addWeaker,
    current,
    currentIndex,
    currentRow,
    currentSeconds: review.currentSeconds,
    handleKeyDown,
    keep,
    moveTo,
    next,
    nextSeconds,
    pick,
    previous,
    previousSeconds,
    progress: reviewProgress(rows),
    remove,
    restore,
    rows,
    select,
    step,
    weaker,
  }
}
