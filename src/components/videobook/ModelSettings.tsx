import { chatBillingLabel, type ChatBilling, type ChatModelOption } from '@/videobook/chat-models'
import { languageKeyRank } from '@/videobook/settings'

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

function modelName(model: ChatModelOption) {
  if (model.model === 'gemini-4-neon') return 'Gemini 4 Neon'
  if (model.model === 'gpt-6-astra') return 'GPT-6 Astra'
  if (model.model === 'gpt-6.3-astra' || model.model === 'gpt-6-3-astra') return 'GPT-6.3 Astra'
  if (model.model === 'gpt-5.6-sol' || model.model === 'gpt-5-6-sol') return 'GPT-5.6 Sol'
  return model.label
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
            {provider.providerLabel}{!provider.available ? ' · key required' : ''}
          </option>)}
        </select>
      </label>
      <label>Model
        <select aria-label={`${task} model`} value={selected} disabled={disabled || !current?.available}
          onChange={event => onChange(event.target.value)}>
          {choices.map(model => <option key={model.id} value={model.id} disabled={!model.available}>{modelName(model)}</option>)}
        </select>
      </label>
    </div>
    {current && !current.available && <span className="settings-model-missing">Add a key for {current.providerLabel} under API keys or choose another provider.</span>}
  </div>
}
