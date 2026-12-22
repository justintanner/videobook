import { ArrowUpRight } from 'lucide-react'
import type { ChatModelCatalog } from '@/videobook/chat-models'
import { creditProviders, type ProviderBalance, type SettingsProvider } from '@/videobook/settings'
import { SkeletonRows } from './LoadingSkeleton'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const checkedAt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function Balance({ balance }: { balance: NonNullable<SettingsProvider['balance']> }) {
  if (balance.status === 'error') {
    return <span className="settings-error" role="status">Couldn’t load the balance. Check billing access and refresh.</span>
  }
  const { estimatedRemainingUsd, postedUsd, fetchedAt } = balance
  return <div className="settings-credit-balance">
    <strong>{usd.format(estimatedRemainingUsd ?? postedUsd)}</strong>
    <span>{estimatedRemainingUsd === null ? 'Posted balance' : 'Estimated remaining'}</span>
    <span className="settings-row-detail">
      {estimatedRemainingUsd === null ? 'Recent usage may be pending · ' : `${usd.format(postedUsd)} posted · `}
      <time dateTime={fetchedAt}>As of {checkedAt.format(new Date(fetchedAt))}</time>
    </span>
  </div>
}

const count = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

function formatBalance({ unit, remaining }: ProviderBalance): string {
  if (remaining === null) return 'Not available'
  return unit === 'USD' ? usd.format(remaining) : `${count.format(Math.trunc(remaining))} ${unit}`
}

function PublishedRow({ balance }: { balance: ProviderBalance }) {
  const { label, limit, resetsAt, readAt, remaining, stale } = balance
  return <article className="settings-row settings-credit" aria-label={`${label} balance`}>
    <div className="settings-credit-header"><h3>{label}</h3><strong>{formatBalance(balance)}</strong></div>
    <span className="settings-row-detail">
      {remaining !== null && limit !== null && `of ${count.format(limit)} · `}
      {resetsAt && `Refills ${day.format(new Date(resetsAt))} · `}
      {stale && 'Latest check failed · '}
      {readAt ? <time dateTime={readAt}>As of {checkedAt.format(new Date(readAt))}</time> : 'No reading yet'}
    </span>
  </article>
}

interface ProviderCreditsProps {
  providers: readonly SettingsProvider[]
  balances?: readonly ProviderBalance[]
  catalog: ChatModelCatalog
  loading: boolean
}

export function ProviderCredits({ providers, balances = [], catalog, loading }: ProviderCreditsProps) {
  if (loading && !providers.length && !catalog.models.length) return <SkeletonRows count={3} label="Loading credits…" />
  const models = [...catalog.models, ...(catalog.analysis?.models ?? [])]
  const vertex = providers.some(row => row.keyStatus === 'configured'
    && (row.envKey === 'GOOGLE_API_KEY' || row.envKey === 'GOOGLE_SERVICE_ACCOUNT_JSON'))
  return <div className="settings-list">
    {creditProviders.map(({ envKey, label, billingUrl }) => {
      const provider = providers.find(row => row.envKey === envKey)
      const allowance = provider?.allowance ?? models.find(model => model.credential === envKey)?.allowance
      const balance = provider?.balance
      const link = balance?.status === 'ok' ? 'View billing' : 'View balance'
      return <article key={envKey} className="settings-row settings-credit" aria-label={`${label} credits`}>
        <div className="settings-credit-header">
          <h3>{label}</h3>
          <a href={billingUrl} target="_blank" rel="noreferrer" aria-label={`${link} at ${label}`}>
            {link}<ArrowUpRight size={15} aria-hidden="true" />
          </a>
        </div>
        {balance && <Balance balance={balance} />}
        {allowance && <div className="settings-credit-plan">
          <div className="settings-row-detail">
            Monthly credits by plan
            {allowance.docsUrl && <> · <a href={allowance.docsUrl} target="_blank" rel="noreferrer"
              aria-label={`How to claim ${label} credits`}>How to claim</a></>}
          </div>
          <span title={allowance.detail}>{allowance.summary}</span>
        </div>}
        {envKey === 'GEMINI_API_KEY' && vertex && <span className="settings-row-detail">
          Vertex AI uses separate <a href="https://console.cloud.google.com/billing/credits" target="_blank" rel="noreferrer">Google Cloud credits</a>.
        </span>}
        {envKey === 'XAI_API_KEY' && !balance && <span className="settings-row-detail">
          {loading ? 'Checking prepaid balance…' : 'To see prepaid credits here, connect an xAI API key and a management key with billing access.'}
        </span>}
      </article>
    })}
    {balances.filter(balance => balance.id !== 'xai').map(balance => <PublishedRow key={balance.id} balance={balance} />)}
  </div>
}
