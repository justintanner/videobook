import { useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import { formatSplitTimestamp } from '@/videobook/notebook-split-command'
import type { SplitBound, SplitEditor, SplitNudge } from './useSplitEditor'

const BOUND_NAMES = { in: 'IN', out: 'OUT' } as const
const FRAME_STEP_LABEL = '1 frame'

type StepOption = { label: string; seconds: number }

function boundSeconds(editor: SplitEditor, bound: SplitBound): number {
  const selected = editor.selected
  if (!selected) return 0
  return bound === 'in' ? selected.startSeconds : selected.endSeconds
}

function boundMeta(seconds: number, frameStep: number | null, focused: boolean): string {
  const frame = frameStep === null ? '' : ` · frame ${Math.round(seconds / frameStep)}`
  return `${formatSplitTimestamp(seconds)}${frame}${focused ? ' · focused' : ''}`
}

function stepOptions(frameStep: number | null): StepOption[] {
  const seconds = [
    { label: '0.01 s', seconds: 0.01 },
    { label: '0.1 s', seconds: 0.1 },
    { label: '1 s', seconds: 1 },
  ]
  return frameStep === null ? seconds : [{ label: FRAME_STEP_LABEL, seconds: frameStep }, ...seconds]
}

function BoundInput({ bound, editor }: { bound: SplitBound; editor: SplitEditor }) {
  return (
    <input
      type="number"
      className="confirm-split-bound-input"
      aria-label={`${BOUND_NAMES[bound]} seconds`}
      step="0.001"
      value={editor.boundDraft(bound)}
      onFocus={() => editor.focusBound(bound)}
      onChange={(event) => editor.setBoundDraft(bound, event.target.value)}
      onBlur={editor.commitBounds}
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return
        event.preventDefault()
        editor.commitBounds()
      }}
    />
  )
}

function NudgeRow({
  label,
  nudges,
  onFocus,
}: {
  label: string
  nudges: SplitNudge[]
  onFocus?: () => void
}) {
  return (
    <div className="confirm-split-nudges" role="group" aria-label={label}>
      {nudges.map((nudge) => (
        <button
          key={nudge.delta}
          type="button"
          disabled={nudge.disabled}
          aria-label={nudge.ariaLabel}
          title={nudge.title}
          onFocus={onFocus}
          onClick={nudge.apply}
        >
          {nudge.label}
        </button>
      ))}
    </div>
  )
}

function PlayheadButton({ bound, editor }: { bound: SplitBound; editor: SplitEditor }) {
  return (
    <button
      type="button"
      className="confirm-split-set-playhead"
      onFocus={() => editor.focusBound(bound)}
      onClick={() => editor.setFromPlayer(bound)}
    >
      Set at playhead
    </button>
  )
}

function BoundCard({ bound, editor }: { bound: SplitBound; editor: SplitEditor }) {
  const name = BOUND_NAMES[bound]
  const focused = editor.focusedBound === bound
  return (
    <div
      className="confirm-split-bound"
      role="group"
      aria-label={`${name} point`}
      data-focused={focused || undefined}
    >
      <div className="confirm-split-bound-head">
        <span className="confirm-split-bound-name">{name}</span>
        <BoundInput bound={bound} editor={editor} />
        <span className="confirm-split-bound-meta">
          {boundMeta(boundSeconds(editor, bound), editor.frameStep, focused)}
        </span>
        <PlayheadButton bound={bound} editor={editor} />
      </div>
      <NudgeRow
        label={`Nudge ${name}`}
        nudges={editor.boundNudges(bound)}
        onFocus={() => editor.focusBound(bound)}
      />
    </div>
  )
}

function ValidationError({ message }: { message: string | null }) {
  if (!message) return null
  return <p className="confirm-field-error" role="alert">{message}</p>
}

export function SplitBounds({ editor }: { editor: SplitEditor }) {
  const selected = editor.selected
  if (!selected) return <ValidationError message={editor.validationError} />
  return (
    <section className="confirm-split-bounds" aria-label="Cut points">
      <BoundCard bound="in" editor={editor} />
      <BoundCard bound="out" editor={editor} />
      <div className="confirm-split-move">
        <span className="confirm-split-bound-name">MOVE</span>
        <output aria-label="Piece duration">{selected.durationSeconds.toFixed(3)}s</output>
        <NudgeRow label="Move piece" nudges={editor.moveNudges} />
      </div>
      <p className="confirm-split-keys">← → 0.1s · ⇧ 1s · ⌥ 0.01s on the focused bound · drag the handles below</p>
      <ValidationError message={editor.validationError} />
    </section>
  )
}

function BoundStepper({ bound, editor, step }: { bound: SplitBound; editor: SplitEditor; step: number }) {
  const name = BOUND_NAMES[bound]
  return (
    <div
      className="confirm-split-bound"
      role="group"
      aria-label={`${name} point`}
      data-focused={editor.focusedBound === bound || undefined}
    >
      <span className="confirm-split-bound-name">{name}</span>
      <div className="confirm-stepper">
        <button
          type="button"
          aria-label={`${name} earlier`}
          disabled={!editor.canNudge(bound, -step)}
          onFocus={() => editor.focusBound(bound)}
          onClick={() => editor.nudge(bound, -step)}
        >
          <Minus size={18} aria-hidden="true" />
        </button>
        <BoundInput bound={bound} editor={editor} />
        <button
          type="button"
          aria-label={`${name} later`}
          disabled={!editor.canNudge(bound, step)}
          onFocus={() => editor.focusBound(bound)}
          onClick={() => editor.nudge(bound, step)}
        >
          <Plus size={18} aria-hidden="true" />
        </button>
      </div>
      <PlayheadButton bound={bound} editor={editor} />
    </div>
  )
}

export function SplitBoundsCompact({ editor }: { editor: SplitEditor }) {
  const options = stepOptions(editor.frameStep)
  const [stepLabel, setStepLabel] = useState(editor.frameStep === null ? '0.1 s' : FRAME_STEP_LABEL)
  const step = options.find((option) => option.label === stepLabel)?.seconds ?? 0.1
  const selected = editor.selected
  if (!selected) return <ValidationError message={editor.validationError} />
  return (
    <section className="confirm-split-bounds confirm-split-bounds-compact" aria-label="Cut points">
      <div className="confirm-split-step">
        <span>Step</span>
        <div className="confirm-segmented" role="group" aria-label="Step size">
          {options.map((option) => (
            <button
              key={option.label}
              type="button"
              aria-pressed={option.label === stepLabel}
              onClick={() => setStepLabel(option.label)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      <div className="confirm-split-steppers">
        <BoundStepper bound="in" editor={editor} step={step} />
        <BoundStepper bound="out" editor={editor} step={step} />
      </div>
      <div className="confirm-split-move">
        <span className="confirm-split-bound-name">MOVE</span>
        <div className="confirm-stepper">
          <button
            type="button"
            aria-label="Move piece earlier"
            disabled={!editor.canMove(-step)}
            onClick={() => editor.movePiece(-step)}
          >
            <Minus size={18} aria-hidden="true" />
          </button>
          <output aria-label="Piece duration">{selected.durationSeconds.toFixed(3)}s</output>
          <button
            type="button"
            aria-label="Move piece later"
            disabled={!editor.canMove(step)}
            onClick={() => editor.movePiece(step)}
          >
            <Plus size={18} aria-hidden="true" />
          </button>
        </div>
      </div>
      <ValidationError message={editor.validationError} />
    </section>
  )
}
