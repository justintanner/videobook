import { chatBillingLabel, type ChatBilling, type ChatModelOption } from '@/videobook/chat-models'

interface AstraSettingsProps {
  models: readonly ChatModelOption[]
  selected: string
  onChange: (model: string) => void
}

export function BillingBadge({ billing }: { billing: ChatBilling }) {
  return <span className={`settings-billing settings-billing-${billing}`}>{chatBillingLabel(billing)}</span>
}

function billingSummary(models: readonly ChatModelOption[]): string {
  const plan = models.filter(model => model.billing === 'plan').length
  return `${plan} on usage plans · ${models.length - plan} paid`
}

function routeDetail(model: ChatModelOption): string {
  return [model.providerLabel, model.model, model.reasoning].filter(Boolean).join(' · ')
}

function AstraRoute({ model, checked, onChange }: {
  model: ChatModelOption
  checked: boolean
  onChange: (model: string) => void
}) {
  const id = `astra-route-${model.id.replace(/[^a-z0-9]+/giu, '-')}`
  return <label className="settings-row settings-astra-route" htmlFor={id}
    data-unavailable={model.available ? undefined : true}>
    <span className="settings-row-main">
      <input id={id} type="radio" name="astra-route" value={model.id} checked={checked}
        disabled={!model.available} onChange={() => onChange(model.id)} />
      <span className="settings-row-copy">
        <strong>{model.label}</strong>
        <span className="settings-row-detail">{routeDetail(model)}</span>
        {!model.available && model.credential
          && <span className="settings-row-detail settings-astra-missing">Set {model.credential} to use this route</span>}
      </span>
      <BillingBadge billing={model.billing} />
    </span>
  </label>
}

export function AstraSettings({ models, selected, onChange }: AstraSettingsProps) {
  return <section className="settings-section settings-astra" aria-labelledby="settings-astra-heading">
    <div className="settings-section-heading">
      <h2 id="settings-astra-heading">Astra</h2>
      {models.length > 0 && <span>{billingSummary(models)}</span>}
    </div>
    <p className="settings-note">The model that routes every composer request. Usage plan routes draw on a subscription; paid routes bill each request.</p>
    <fieldset className="settings-list settings-astra-routes">
      <legend className="settings-visually-hidden">Astra provider and model</legend>
      {models.map(model => <AstraRoute key={model.id} model={model} checked={model.id === selected} onChange={onChange} />)}
    </fieldset>
  </section>
}
