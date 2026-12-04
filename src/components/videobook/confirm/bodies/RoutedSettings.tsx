import type { ReactNode } from 'react'
import type { RoutedActionSetting } from '@/videobook/chat-action-review'
import {
  promptSegments,
  routedSettingValueParts,
  spendParts,
} from '@/videobook/routed-review-layout'

// The user's own words, echoed above the settings the router derived from them.
export function PromptEcho({ prompt }: { prompt: string }) {
  if (!prompt.trim()) return null
  return (
    <p className="confirm-prompt-echo">
      <b aria-hidden="true">›</b>
      <span>{prompt}</span>
    </p>
  )
}

function settingClassName(setting: RoutedActionSetting): string | undefined {
  return [
    setting.wide ? 'confirm-setting-wide' : '',
    setting.tone === 'warning' ? 'confirm-setting-warning' : '',
  ].join(' ').trim() || undefined
}

export function RoutedSettings({
  columns,
  settings,
}: {
  columns: number
  settings: readonly RoutedActionSetting[]
}) {
  return (
    <dl
      className="confirm-settings"
      aria-label="Action settings"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {settings.map((setting) => (
        <div key={setting.label} className={settingClassName(setting)}>
          <dt>{setting.label}</dt>
          <dd>{setting.value}</dd>
        </div>
      ))}
    </dl>
  )
}

function RoutedSettingValue({ value }: { value: string }) {
  const parts = routedSettingValueParts(value)
  if (!parts.aside) return value
  return (
    <>
      {parts.main}
      <span className="confirm-routed-aside">{parts.aside}</span>
    </>
  )
}

export function RoutedSettingGrid({ settings }: { settings: readonly RoutedActionSetting[] }) {
  return (
    <dl className="confirm-settings confirm-routed-settings" aria-label="Action settings">
      {settings.map((setting) => (
        <div key={setting.label} className={settingClassName(setting)}>
          <dt>{setting.label}</dt>
          <dd><RoutedSettingValue value={setting.value} /></dd>
        </div>
      ))}
    </dl>
  )
}

function RoutedPrompt({ prompt }: { prompt: string }) {
  return (
    <p className="confirm-routed-prompt">
      <b aria-hidden="true">›</b>
      <span>
        {promptSegments(prompt).map((segment, index) => segment.mention
          ? <span key={index} className="confirm-routed-mention">{segment.text}</span>
          : segment.text)}
      </span>
    </p>
  )
}

export function RoutedAsk({
  label,
  media,
  prompt,
}: {
  label: string
  media: ReactNode
  prompt: string
}) {
  const asked = prompt.trim().length > 0
  return (
    <section className="confirm-routed-ask" aria-label="Request">
      <span className="confirm-section-label">{asked ? label : 'Source'}</span>
      {asked && <RoutedPrompt prompt={prompt} />}
      {media}
    </section>
  )
}

export function RoutedSpend({
  pricing,
  spend,
}: {
  pricing: RoutedActionSetting | null
  spend: RoutedActionSetting
}) {
  const parts = spendParts(spend.value)
  return (
    <section className="confirm-routed-spend" aria-label="Spend" data-tone={spend.tone}>
      <span className="confirm-section-label">Spend</span>
      <p className="confirm-routed-spend-value">
        {parts.qualifier && <><span>{parts.qualifier}</span>{' '}</>}
        <strong>{parts.amount}</strong>
      </p>
      {pricing && <p className="confirm-routed-spend-detail">{pricing.value}</p>}
    </section>
  )
}

export function RoutedReadyHints() {
  return (
    <span>
      <kbd>↵</kbd> apply · <kbd>Esc</kbd> cancel · reply in chat to change a setting
    </span>
  )
}

export function ChainStepReadyHints() {
  return (
    <span>
      <kbd>↵</kbd> apply this step · <kbd>Esc</kbd> cancel the chain
    </span>
  )
}

export function LocalCost() {
  return (
    <>
      <strong>Free</strong>
      {' '}
      <span>· local</span>
    </>
  )
}

export function RoutedCost({ spend }: { spend: RoutedActionSetting }) {
  const parts = spendParts(spend.value)
  return (
    <>
      <span>{parts.qualifier ?? 'Estimate'}</span>
      {' '}
      <strong className="confirm-routed-cost" data-tone={spend.tone}>{parts.amount}</strong>
    </>
  )
}
