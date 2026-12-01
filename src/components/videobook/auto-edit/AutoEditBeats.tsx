import { useId } from 'react'
import type { AutoEditBeat } from '@/videobook/auto-edit-review'

export function AutoEditBeats({
  beats,
  disabled,
  onToggle,
}: {
  beats: readonly AutoEditBeat[]
  disabled: boolean
  onToggle: (beat: AutoEditBeat, enabled: boolean) => void
}) {
  const idPrefix = useId()
  return (
    <section className="auto-edit-panel auto-edit-beats" aria-label="Beats">
      <h3 className="auto-edit-panel-title">Beats</h3>
      <ul>
        {beats.map((beat) => {
          const detailId = `${idPrefix}-${beat.id}`
          return (
            <li key={beat.id}>
              <label className="auto-edit-beat" data-on={beat.on ? 'true' : 'false'} title={beat.detail}>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={beat.label}
                  aria-describedby={detailId}
                  checked={beat.on}
                  disabled={disabled}
                  onChange={(event) => onToggle(beat, event.target.checked)}
                />
                <span className="auto-edit-beat-swatch" data-tone={beat.tone} aria-hidden="true" />
                <span className="auto-edit-beat-text">
                  <span className="auto-edit-beat-name">{beat.label}</span>
                  <span id={detailId} className="auto-edit-beat-detail">{beat.detail}</span>
                </span>
                <span className="auto-edit-beat-amount">{beat.on ? beat.amount : 'off'}</span>
              </label>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
