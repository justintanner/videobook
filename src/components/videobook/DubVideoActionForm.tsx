import { useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent } from 'react'
import { ChevronDown, LoaderCircle, Plus, Search, TriangleAlert, X } from 'lucide-react'
import { DUB_VIDEO_MAX_LANGUAGES, type DubQuality } from '../../../server/src/dub-video-contract'
import {
  dubClock,
  dubMoney,
  dubOutcome,
  dubRate,
  filterDubLanguages,
  toggleDubLanguage,
  type DubFormDraft,
  type DubPrice,
} from '@/videobook/dub-video-form'
import type { ActionChoice } from '@/videobook/workspace-actions'
import './DubVideoActionForm.css'

type DubSourceMedia = { url: string | null; duration?: number | null }
type DubChange = (name: string, value: unknown) => void
type MenuPlacement = { top?: number; bottom?: number; left: number; width: number; height: number }
type DubOption<Value extends string> = { value: Value; label: string; detail?: string; hint: string }

export type DubVideoActionFormProps = {
  draft: DubFormDraft
  assetId: string
  address: string | null
  catalog: readonly string[]
  sources: readonly ActionChoice[]
  media: DubSourceMedia | null
  price: DubPrice
  priceNote: string | null
  busy: boolean
  onChange: DubChange
}

const FEW_SPEAKERS = [1, 2] as const
const MORE_SPEAKERS = Array.from({ length: 8 }, (_, index) => index + 3)
const MENU_GAP = 4
const MENU_EDGE = 12
const MENU_MAX_HEIGHT = 340
const MENU_MIN_WIDTH = 360

function writeLanguages(onChange: DubChange, languages: readonly string[], unknown: readonly string[]) {
  onChange('language', [...languages, ...unknown])
}

function sourceDuration(media: DubSourceMedia | null): number | null {
  return typeof media?.duration === 'number' && media.duration > 0 ? media.duration : null
}

function menuPlacement(trigger: HTMLElement): MenuPlacement {
  const rect = trigger.getBoundingClientRect()
  const width = Math.min(Math.max(rect.width, MENU_MIN_WIDTH), window.innerWidth - MENU_EDGE * 2)
  const left = Math.max(MENU_EDGE, Math.min(rect.left, window.innerWidth - width - MENU_EDGE))
  const below = window.innerHeight - rect.bottom - MENU_GAP - MENU_EDGE
  const above = rect.top - MENU_GAP - MENU_EDGE
  if (below >= 240 || below >= above) return { top: rect.bottom + MENU_GAP, left, width, height: Math.min(MENU_MAX_HEIGHT, below) }
  return { bottom: window.innerHeight - rect.top + MENU_GAP, left, width, height: Math.min(MENU_MAX_HEIGHT, above) }
}

function showMenu(node: HTMLDivElement | null) {
  if (!node || typeof node.showPopover !== 'function' || node.matches(':popover-open')) return
  node.showPopover()
  node.querySelector('input')?.focus({ preventScroll: true })
}

function breakdown(draft: DubFormDraft, duration: number | null): string {
  return [String(draft.languages.length), duration ? dubClock(duration) : null, dubRate(draft.quality)].filter(Boolean).join(' × ')
}

function DubPriceStatus({ draft, price, priceNote, duration }: { draft: DubFormDraft; price: DubPrice; priceNote: string | null; duration: number | null }) {
  if (price.state === 'empty') return <span className="dub-form-price">Pick a language to see the price</span>
  if (price.state === 'estimating') {
    return <span className="dub-form-price" role="status"><LoaderCircle className="dub-form-spin" aria-hidden="true" />Estimating price…</span>
  }
  if (price.state === 'unavailable') {
    const note = priceNote ?? 'The dub price is unavailable.'
    return <span className="dub-form-price dub-form-price-error" role="alert"><TriangleAlert aria-hidden="true" /><span>{note}</span></span>
  }
  return <span className="dub-form-price" role="status" title="HeyGen bills by output length, so the final price can be higher.">
    <span>{breakdown(draft, duration)}</span><small>at least</small><strong>{dubMoney(price.usd)}</strong>
  </span>
}

function DubSource({ assetId, address, sources, media, duration, busy, onChange }: {
  assetId: string
  address: string | null
  sources: readonly ActionChoice[]
  media: DubSourceMedia | null
  duration: number | null
  busy: boolean
  onChange: DubChange
}) {
  return <div className="dub-form-source">
    <div className="dub-form-label-row">
      <label className="dub-form-label" htmlFor="dub-form-source">Source</label>
      {duration && <span>{dubClock(duration)}</span>}
    </div>
    <div className="dub-form-preview" title="The source stays as it is. Each language becomes a new video beside it.">
      {media?.url
        ? <video src={media.url} preload="metadata" muted playsInline controls aria-label={`Preview ${address ?? 'source video'}`} />
        : <span>No preview</span>}
    </div>
    <select id="dub-form-source" value={assetId} disabled={busy} onChange={(event) => onChange('asset_id', event.target.value)}>
      {!sources.some((choice) => choice.value === assetId) && <option value={assetId}>{assetId || 'Choose a video'}</option>}
      {sources.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
    </select>
  </div>
}

function DubLanguageMenu({ catalog, draft, placement, onToggle, onClose }: {
  catalog: readonly string[]
  draft: DubFormDraft
  placement: MenuPlacement
  onToggle: (language: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const matches = filterDubLanguages(catalog, query)
  const full = draft.languages.length >= DUB_VIDEO_MAX_LANGUAGES
  const style: CSSProperties = { top: placement.top, bottom: placement.bottom, left: placement.left, width: placement.width, height: placement.height }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement) || event.target.type !== 'search') return
    event.preventDefault()
    event.stopPropagation()
    if (matches[0]) onToggle(matches[0])
  }
  return <div ref={showMenu} popover="manual" className="dub-form-menu" role="group" aria-label="Choose languages" tabIndex={-1}
    style={style} onKeyDown={onKeyDown}>
    <label className="dub-form-search"><Search aria-hidden="true" />
      <input type="search" aria-label="Search languages" placeholder={`Search ${catalog.length} languages`} value={query}
        autoComplete="off" onChange={(event) => setQuery(event.target.value)} />
    </label>
    <div className="dub-form-options">
      {matches.map((language) => {
        const checked = draft.languages.includes(language)
        return <label key={language} className="dub-form-option" title={language}>
          <input type="checkbox" checked={checked} disabled={!checked && full} onChange={() => onToggle(language)} />
          <span>{language}</span>
        </label>
      })}
      {!matches.length && <p>No language matches “{query}”.</p>}
    </div>
    <div className="dub-form-menu-foot">
      <span>{draft.languages.length} / {DUB_VIDEO_MAX_LANGUAGES} picked · up to {DUB_VIDEO_MAX_LANGUAGES} per dub</span>
      <button type="button" className="dock-button" onClick={onClose}>Done</button>
    </div>
  </div>
}

function rowPrice(price: DubPrice, count: number): string {
  if (price.state === 'estimating') return '…'
  return price.state === 'quoted' && count > 0 ? dubMoney(price.usd / count) : ''
}

function DubLanguageRows({ draft, price, busy, onChange }: { draft: DubFormDraft; price: DubPrice; busy: boolean; onChange: DubChange }) {
  const each = rowPrice(price, draft.languages.length)
  if (!draft.languages.length && !draft.unknown.length) {
    return <p className="dub-form-empty">No languages yet. Open the dropdown and pick up to {DUB_VIDEO_MAX_LANGUAGES}. Each one becomes its own video.</p>
  }
  return <ol className="dub-form-rows" aria-label="Languages to dub">
    {draft.languages.map((language) => <li key={language}>
      <span className="dub-form-row-name">{language}</span>
      <small>new video</small>
      <span className="dub-form-row-price">{each}</span>
      <button type="button" className="dub-form-remove" aria-label={`Remove ${language}`} disabled={busy}
        onClick={() => writeLanguages(onChange, draft.languages.filter((entry) => entry !== language), draft.unknown)}><X aria-hidden="true" /></button>
    </li>)}
    {draft.unknown.map((text) => <li key={`unknown:${text}`} className="dub-form-row-unknown">
      <TriangleAlert aria-hidden="true" />
      <span className="dub-form-row-name">{text}</span>
      <small>not a HeyGen language</small>
      <button type="button" className="dub-form-remove" aria-label={`Remove ${text}`} disabled={busy}
        onClick={() => writeLanguages(onChange, draft.languages, draft.unknown.filter((entry) => entry !== text))}><X aria-hidden="true" /></button>
    </li>)}
  </ol>
}

function comboText(count: number): string {
  if (count >= DUB_VIDEO_MAX_LANGUAGES) return `${DUB_VIDEO_MAX_LANGUAGES} of ${DUB_VIDEO_MAX_LANGUAGES} picked · remove one to add another`
  return count ? 'Add another language' : 'Choose languages'
}

function DubLanguages({ draft, catalog, price, busy, onChange }: {
  draft: DubFormDraft
  catalog: readonly string[]
  price: DubPrice
  busy: boolean
  onChange: DubChange
}) {
  const [placement, setPlacement] = useState<MenuPlacement | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const count = draft.languages.length
  const close = (refocus: boolean) => {
    setPlacement(null)
    if (refocus) trigger.current?.focus({ preventScroll: true })
  }
  const toggle = () => {
    if (placement || !trigger.current) setPlacement(null)
    else setPlacement(menuPlacement(trigger.current))
  }
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (placement && !event.currentTarget.contains(event.relatedTarget as Node | null)) close(false)
  }
  return <div className="dub-form-languages" onBlur={onBlur}>
    <div className="dub-form-label-row">
      <span className="dub-form-label" id="dub-form-languages-label">Languages</span>
      <span>{count} of {DUB_VIDEO_MAX_LANGUAGES}</span>
      {(count > 0 || draft.unknown.length > 0) && <button type="button" className="dock-button-quiet dub-form-clear" disabled={busy}
        onClick={() => onChange('language', [])}>Clear all</button>}
    </div>
    <div className="dub-form-list">
      <DubLanguageRows draft={draft} price={price} busy={busy} onChange={onChange} />
      <button ref={trigger} type="button" className="dub-form-combo" aria-haspopup="true" aria-expanded={placement !== null}
        aria-labelledby="dub-form-languages-label" disabled={busy || !catalog.length} onClick={toggle}>
        <Plus aria-hidden="true" />
        <span>{catalog.length ? comboText(count) : 'Loading languages…'}</span>
        <ChevronDown aria-hidden="true" />
      </button>
    </div>
    {placement && <DubLanguageMenu catalog={catalog} draft={draft} placement={placement} onClose={() => close(true)}
      onToggle={(language) => writeLanguages(onChange, toggleDubLanguage(draft.languages, language), draft.unknown)} />}
  </div>
}

function DubChoice<Value extends string>({ id, label, value, options, busy, onPick }: {
  id: string
  label: string
  value: Value
  options: readonly DubOption<Value>[]
  busy: boolean
  onPick: (value: Value) => void
}) {
  return <div className="dub-form-setting" role="group" aria-labelledby={id}>
    <span className="dub-form-label" id={id}>{label}</span>
    <div className="dock-segmented dub-form-segmented">
      {options.map((option) => <button key={option.value} type="button" aria-pressed={option.value === value} disabled={busy}
        title={option.hint} onClick={() => onPick(option.value)}>{option.label}{option.detail && <small>{option.detail}</small>}</button>)}
    </div>
  </div>
}

function DubSpeakers({ speakers, busy, onChange }: { speakers: number | null; busy: boolean; onChange: DubChange }) {
  const more = speakers !== null && speakers > 2
  return <div className="dub-form-setting" role="group" aria-labelledby="dub-form-speakers">
    <span className="dub-form-label" id="dub-form-speakers">Speakers</span>
    <div className="dock-segmented dub-form-segmented">
      <button type="button" aria-pressed={speakers === null} disabled={busy} onClick={() => onChange('speakers', undefined)}>Auto</button>
      {FEW_SPEAKERS.map((count) => <button key={count} type="button" aria-pressed={speakers === count} disabled={busy}
        onClick={() => onChange('speakers', count)}>{count}</button>)}
      <select aria-label="More speakers" className="dub-form-more" data-picked={more || undefined} value={more ? String(speakers) : ''}
        disabled={busy} onChange={(event) => onChange('speakers', Number(event.target.value))}>
        <option value="" disabled>3+</option>
        {MORE_SPEAKERS.map((count) => <option key={count} value={count}>{count}</option>)}
      </select>
    </div>
  </div>
}

const QUALITY_OPTIONS: readonly DubOption<DubQuality>[] = [
  { value: 'speed', label: 'Speed', detail: dubRate('speed'), hint: 'Default tier.' },
  { value: 'precision', label: 'Precision', detail: dubRate('precision'), hint: 'Better lip sync at twice the rate.' },
]

const LIP_OPTIONS: readonly DubOption<'sync' | 'voice'>[] = [
  { value: 'sync', label: 'Lip sync', hint: 'Re-syncs mouths to the new speech.' },
  { value: 'voice', label: 'Voice only', hint: 'Swaps the voice. Lips stay as filmed.' },
]

function lengthOptions(duration: number | null): readonly DubOption<'fit' | 'keep'>[] {
  return [
    { value: 'fit', label: 'Fit to speech', hint: 'HeyGen may stretch or shorten the video to fit the translated speech. You pay for the output length.' },
    { value: 'keep', label: duration ? `Keep ${dubClock(duration)}` : 'Keep length', hint: 'The dub keeps the length of the source.' },
  ]
}

function DubSettings({ draft, duration, busy, onChange }: { draft: DubFormDraft; duration: number | null; busy: boolean; onChange: DubChange }) {
  return <div className="dub-form-settings">
    <DubChoice id="dub-form-quality" label="Quality" value={draft.quality} options={QUALITY_OPTIONS} busy={busy}
      onPick={(quality) => onChange('quality', quality)} />
    <DubChoice id="dub-form-lips" label="Lips" value={draft.lipSync ? 'sync' : 'voice'} options={LIP_OPTIONS} busy={busy}
      onPick={(lips) => onChange('lip_sync', lips === 'sync')} />
    <DubSpeakers speakers={draft.speakers} busy={busy} onChange={onChange} />
    <DubChoice id="dub-form-length" label="Length" value={draft.dynamicDuration ? 'fit' : 'keep'} options={lengthOptions(duration)} busy={busy}
      onPick={(length) => onChange('dynamic_duration', length === 'fit' ? true : undefined)} />
  </div>
}

function DubSummary({ draft, address, price, priceNote, duration }: {
  draft: DubFormDraft
  address: string | null
  price: DubPrice
  priceNote: string | null
  duration: number | null
}) {
  return <div className="dub-form-summary">
    <span className="dub-form-label">What happens</span>
    <ul className="dub-form-outcome">
      {dubOutcome(draft, address).map((line) => <li key={line}>{line}</li>)}
    </ul>
    <span className="dub-form-label">Price</span>
    <DubPriceStatus draft={draft} price={price} priceNote={priceNote} duration={duration} />
  </div>
}

export function DubVideoActionForm({ draft, assetId, address, catalog, sources, media, price, priceNote, busy, onChange }: DubVideoActionFormProps) {
  const duration = sourceDuration(media)
  return <div className="dub-form-columns">
    <DubSource assetId={assetId} address={address} sources={sources} media={media} duration={duration} busy={busy} onChange={onChange} />
    <div className="dub-form-main">
      <DubLanguages draft={draft} catalog={catalog} price={price} busy={busy} onChange={onChange} />
      <DubSettings draft={draft} duration={duration} busy={busy} onChange={onChange} />
    </div>
    <DubSummary draft={draft} address={address} price={price} priceNote={priceNote} duration={duration} />
  </div>
}
