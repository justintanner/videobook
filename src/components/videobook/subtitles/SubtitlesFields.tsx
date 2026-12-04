import type { ReactNode } from 'react'

export function Segmented<T extends string>({ label, value, options, labels, disabled, stacked = false, onChange }: {
  label: string
  value: T
  options: readonly T[]
  labels: Record<T, string>
  disabled: boolean
  stacked?: boolean
  onChange: (value: T) => void
}) {
  return (
    <div className={`confirm-segmented subtitles-segmented${stacked ? ' subtitles-segmented-stacked' : ''}`} role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option} type="button" aria-pressed={option === value} disabled={disabled} onClick={() => onChange(option)}>
          {labels[option]}
        </button>
      ))}
    </div>
  )
}

export function Toggle({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="subtitles-toggle">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}</span>
    </label>
  )
}

export function SettingRow({ label, value, children }: { label: string; value?: ReactNode; children: ReactNode }) {
  return (
    <div className={value === undefined ? 'subtitles-row' : 'subtitles-row subtitles-row-value'}>
      <span className="subtitles-row-label">{label}</span>
      {children}
      {value !== undefined && <output className="subtitles-row-output">{value}</output>}
    </div>
  )
}

export function Swatch({ label, ariaLabel, value, disabled, onChange }: {
  label: string
  ariaLabel: string
  value: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <label className="subtitles-swatch">
      <input type="color" value={value.toLowerCase()} disabled={disabled} aria-label={ariaLabel} onChange={(event) => onChange(event.target.value.toUpperCase())} />
      <span>{label}</span>
    </label>
  )
}
