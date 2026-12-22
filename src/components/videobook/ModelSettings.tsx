import { chatBillingLabel, chatModelDisplayName, type ChatBilling, type ChatModelOption } from '@/videobook/chat-models'
import { formatRateCompact, formatRateDetail } from '@/videobook/model-rate'
import { hasCreditRow, languageKeyRank } from '@/videobook/settings'

interface ModelPickerProps {
  task: 'Chat' | 'Analysis'
  detail: string
  models: readonly ChatModelOption[]
  selected: string
  disabled: boolean
  onChange: (model: string) => void
}

export function BillingBadge({ billing }: { billing: ChatBilling }) {
  return <span className={`settings-billing settings-billing-${billing}`}>{chatBillingLabel(billing)}</span>
}

export function ModelPicker({ task, detail, models, selected, disabled, onChange }: ModelPickerProps) {
  const current = models.find(model => model.id === selected)
  const providers = models.filter((model, index) => models.findIndex(other => other.provider === model.provider) === index)
    .sort((left, right) => languageKeyRank(left.credential) - languageKeyRank(right.credential))
  const choices = models.filter(model => model.provider === current?.provider)
  const hint = `settings-${task.toLowerCase()}-hint`
  return <div className="settings-row settings-model">
    <div className="settings-row-main">
      <div className="settings-row-copy">
        <strong>{task}</strong>
        <span className="settings-row-detail" id={hint}>{detail}</span>
      </div>
      {current && <BillingBadge billing={current.billing} />}
    </div>
    <div className="settings-model-fields">
      <label>Provider
        <select aria-label={`${task} provider`} aria-describedby={hint} value={current?.provider ?? ''} disabled={disabled}
          onChange={event => {
            const next = models.find(model => model.provider === event.target.value && model.available)
            if (next) onChange(next.id)
          }}>
          {providers.map(provider => <option key={provider.provider} value={provider.provider} disabled={!provider.available}>
            {provider.providerLabel} · {chatBillingLabel(provider.billing)}{!provider.available ? ' · key required' : ''}
          </option>)}
        </select>
      </label>
      <label>Model
        <select aria-label={`${task} model`} value={selected} disabled={disabled || !current?.available}
          onChange={event => onChange(event.target.value)}>
          {choices.map(model => {
            const rate = formatRateCompact(model.rate, model.billing)
            return <option key={model.id} value={model.id} disabled={!model.available}>
              {chatModelDisplayName(model)}{rate ? ` · ${rate}` : ''}
            </option>
          })}
        </select>
      </label>
    </div>
    {current && <div className="settings-model-rate">
      <div className="settings-model-rate-row">
        <span className="settings-model-rate-route">{current.providerLabel} · {chatModelDisplayName(current)}</span>
        <span className="settings-model-rate-price">{formatRateDetail(current.rate, current.billing)}</span>
      </div>
      {current.allowance && !hasCreditRow(current.credential) && <div className="settings-model-allowance" title={current.allowance.detail}>
        <span>Monthly plan credits: {current.allowance.summary}</span>
        {current.allowance.docsUrl && <a href={current.allowance.docsUrl} target="_blank" rel="noreferrer">How to claim</a>}
      </div>}
    </div>}
    {current && !current.available && <span className="settings-model-missing">Add a key for {current.providerLabel} under API keys or choose another provider.</span>}
  </div>
}
