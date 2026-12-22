import { useEffect, useId, useRef } from 'react'
import type { UsageEntry } from 'videobook-engine'
import type { BookUsageSnapshot } from '@/videobook/book-usage'
import { formatUsageCost, formatUsageTokens, usageActivityLabels, usageCostLabel, usageModelInfo } from '@/videobook/book-usage'
import { chatBillingLabel, chatModelDisplayName, type ChatBilling, type ChatModelOption } from '@/videobook/chat-models'
import { formatRateCompact, formatRateDetail } from '@/videobook/model-rate'
import { usageTotalFigures } from '@/videobook/usage-cost'
import { SkeletonMetricCards } from './LoadingSkeleton'
import './BookUsageCounter.css'

type Props = {
  bookName: string
  enabled: boolean
  snapshot: BookUsageSnapshot | null
  stale: boolean
  onRetry: () => void
  activeChatModel?: ChatModelOption | null
  activeAnalysisModel?: ChatModelOption | null
}

function entryCost(entry: UsageEntry): string {
  if (entry.basis === 'free') return entry.status === 'failed' ? 'Not billed' : formatUsageCost(0)
  if (entry.costUsd === null || (entry.status !== 'completed' && entry.basis !== 'reported' && entry.inputTokens === null && entry.outputTokens === null)) return 'Unpriced'
  return `${entry.basis === 'estimated' ? '~' : ''}${formatUsageCost(entry.costUsd)}`
}

function UsageBillingBadge({ billing }: { billing: ChatBilling }) {
  return <span className={`book-usage-billing book-usage-billing-${billing}`}>{chatBillingLabel(billing)}</span>
}

function ActiveModelRow({ task, model }: { task: 'Chat' | 'Analysis'; model: ChatModelOption }) {
  return (
    <div className="book-usage-active-row">
      <div className="book-usage-active-head">
        <span className="book-usage-active-task">{task}</span>
        <UsageBillingBadge billing={model.billing} />
      </div>
      <strong className="book-usage-active-model">{model.providerLabel} · {chatModelDisplayName(model)}</strong>
      <small className="book-usage-rate">{formatRateDetail(model.rate, model.billing)}</small>
      {model.allowance && <small className="book-usage-allowance">{model.allowance.summary}</small>}
    </div>
  )
}

function triggerTitle(activeChatModel: ChatModelOption | null | undefined, activeAnalysisModel: ChatModelOption | null | undefined): string {
  const parts = ['Tokens and cost for this book']
  if (activeChatModel) {
    const rate = formatRateCompact(activeChatModel.rate, activeChatModel.billing)
    parts.push(`Chat: ${activeChatModel.providerLabel} ${chatModelDisplayName(activeChatModel)} (${chatBillingLabel(activeChatModel.billing)}${rate ? ` · ${rate}` : ''})`)
  }
  if (activeAnalysisModel) {
    const rate = formatRateCompact(activeAnalysisModel.rate, activeAnalysisModel.billing)
    parts.push(`Analysis: ${activeAnalysisModel.providerLabel} ${chatModelDisplayName(activeAnalysisModel)} (${chatBillingLabel(activeAnalysisModel.billing)}${rate ? ` · ${rate}` : ''})`)
  }
  return parts.join(' · ')
}

function recentMeasure(entry: UsageEntry): string | null {
  if (entry.inputTokens !== null || entry.outputTokens !== null) {
    return `${formatUsageTokens((entry.inputTokens ?? 0) + (entry.outputTokens ?? 0))} tokens`
  }
  if (entry.units !== null && entry.unit) {
    return `${formatUsageTokens(entry.units)} ${entry.unit}`
  }
  return null
}

function useUsagePopover() {
  const id = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const position = () => {
    if (!buttonRef.current || !panelRef.current) return
    const bounds = buttonRef.current.getBoundingClientRect()
    const top = Math.min(bounds.bottom + 8, window.innerHeight - 100)
    panelRef.current.style.top = `${top}px`
    panelRef.current.style.maxHeight = `${Math.max(80, window.innerHeight - top - 12)}px`
  }
  useEffect(() => {
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [])
  return { id, buttonRef, panelRef, position }
}

export function BookUsageCounter({
  bookName,
  enabled,
  snapshot,
  stale,
  onRetry,
  activeChatModel,
  activeAnalysisModel,
}: Props) {
  const { id, buttonRef, panelRef, position } = useUsagePopover()
  const totals = snapshot?.totals
  const tokens = totals ? formatUsageTokens(totals.inputTokens + totals.outputTokens) : '—'
  const cost = totals ? usageCostLabel(totals) : '— cost'
  const partial = !!totals && (totals.unpriced > 0 || totals.missingTokens > 0 || snapshot?.incomplete)
  const activities = [...new Set(snapshot?.groups.map((group) => group.activity) ?? [])]
  const quoted = snapshot?.rollup && snapshot.rollup.count > 0 ? usageTotalFigures(snapshot.rollup) : null
  return (
    <div className="book-usage" data-composer-focus="preserve">
      <button ref={buttonRef} type="button" className="book-usage-trigger" popoverTarget={id} disabled={!enabled}
        aria-label={`Book usage: ${tokens} tokens, ${cost}${stale ? ', stale' : partial ? ', incomplete' : ''}`}
        title={triggerTitle(activeChatModel, activeAnalysisModel)}>
        <span className="book-usage-tokens">{tokens}<small> tokens</small></span>
        <span className="book-usage-divider" aria-hidden="true">·</span>
        <span>{cost}</span>
        {(stale || partial) && <span className="book-usage-indicator" aria-hidden="true" />}
      </button>
      <div ref={panelRef} id={id} popover="auto" role="dialog" aria-label="Book usage" className="book-usage-popover" onToggle={position}>
        <header><div><h2>Book usage</h2><p>{bookName}</p></div><button type="button" popoverTarget={id} popoverTargetAction="hide" aria-label="Close book usage">×</button></header>
        {(activeChatModel || activeAnalysisModel) && (
          <section className="book-usage-active" aria-label="Active models">
            <h3>Active models</h3>
            {activeChatModel && <ActiveModelRow task="Chat" model={activeChatModel} />}
            {activeAnalysisModel && <ActiveModelRow task="Analysis" model={activeAnalysisModel} />}
          </section>
        )}
        {stale && <p className="book-usage-notice">Usage may be out of date. <button type="button" onClick={onRetry}>Retry</button></p>}
        {!snapshot
          ? stale
            ? <p className="book-usage-empty">Usage is unavailable.</p>
            : <SkeletonMetricCards count={2} label="Loading usage…" />
          : <>
          <div className="book-usage-totals">
            <div><small>Reported tokens</small><strong>{formatUsageTokens(snapshot.totals.inputTokens + snapshot.totals.outputTokens, true)}</strong></div>
            <div><small>Known cost · USD</small><strong>{usageCostLabel(snapshot.totals)}</strong></div>
          </div>
          {quoted && <section className="book-usage-quote" aria-label="Estimate against actual">
            <div className="book-usage-totals">
              <div><small>Quoted estimate · USD</small><strong>{quoted.estimate ?? '—'}</strong></div>
              <div><small>Actual · USD</small><strong>{quoted.actual ?? '—'}</strong></div>
            </div>
            {quoted.partial && <p className="book-usage-notice">{quoted.partial}. Calls still running or without an actual are left out of both.</p>}
          </section>}
          <dl className="book-usage-facts">
            <div><dt>Input / output</dt><dd>{formatUsageTokens(snapshot.totals.inputTokens, true)} / {formatUsageTokens(snapshot.totals.outputTokens, true)}</dd></div>
            <div><dt>Cached input <small>(included)</small></dt><dd>{formatUsageTokens(snapshot.totals.cachedTokens, true)}</dd></div>
            <div><dt>Reported charges</dt><dd>{formatUsageCost(snapshot.totals.reportedUsd)}</dd></div>
            <div><dt>Estimated charges</dt><dd>{formatUsageCost(snapshot.totals.estimatedUsd)}</dd></div>
          </dl>
          {partial && <p className="book-usage-notice">{snapshot.totals.unpriced > 0 && `${snapshot.totals.unpriced} ${snapshot.totals.unpriced === 1 ? 'request has an unavailable price' : 'requests have unavailable prices'}. `}{snapshot.totals.missingTokens > 0 && `${snapshot.totals.missingTokens} ${snapshot.totals.missingTokens === 1 ? 'request has' : 'requests have'} missing token counts. `}{snapshot.incomplete && 'Some usage could not be recorded.'}</p>}
          {snapshot.totals.pendingCount > 0 && <p className="book-usage-pending">{snapshot.totals.pendingCount} in progress · {formatUsageCost(snapshot.totals.pendingUsd)} estimated, excluded from total</p>}
          <section aria-label="Usage by activity" className="book-usage-breakdown">
            {activities.map((activity) => {
              const groups = snapshot.groups.filter((group) => group.activity === activity)
              const usd = groups.reduce((sum, group) => sum + group.reportedUsd + group.estimatedUsd, 0)
              const unpriced = groups.reduce((sum, group) => sum + group.unpriced, 0)
              const estimated = groups.some((group) => group.estimatedUsd > 0)
              return <details key={activity}><summary><span>{usageActivityLabels[activity]}</span><span>{usd === 0 && unpriced ? 'Unpriced' : `${estimated ? '~' : ''}${formatUsageCost(usd)}`}</span></summary>
                {groups.map((group) => {
                  const info = usageModelInfo(snapshot, group.provider, group.model)
                  const rate = formatRateCompact(info.rate, info.billing)
                  const groupTokens = group.inputTokens + group.outputTokens
                  return <div key={`${group.provider}:${group.model}`} className="book-usage-model">
                    <div>
                      <div className="book-usage-entry-head">
                        <strong title={group.model}>{info.providerLabel} · {info.modelLabel}</strong>
                        <UsageBillingBadge billing={info.billing} />
                      </div>
                      {rate && <small className="book-usage-rate">{rate}</small>}
                      {info.allowance && <small className="book-usage-allowance">{info.allowance.summary}</small>}
                      <small>{group.count} {group.count === 1 ? 'request' : 'requests'}{groupTokens > 0 ? ` · ${formatUsageTokens(groupTokens)} tokens` : ''}</small>
                    </div>
                    <span>{usageCostLabel(group)}</span>
                  </div>
                })}
              </details>
            })}
          </section>
          {snapshot.recent.length > 0 ? <section className="book-usage-recent" aria-label="Recent usage"><h3>Recent usage</h3>{snapshot.recent.map((entry) => {
            const info = usageModelInfo(snapshot, entry.provider, entry.model)
            const rate = formatRateCompact(info.rate, info.billing)
            const measure = recentMeasure(entry)
            return <div key={entry.id}>
              <div>
                <div className="book-usage-entry-head">
                  <strong title={entry.model}>{info.providerLabel} · {info.modelLabel}</strong>
                  <UsageBillingBadge billing={info.billing} />
                </div>
                {rate && <small className="book-usage-rate">{rate}</small>}
                <small>{usageActivityLabels[entry.activity]} · {entry.status} · {new Date(entry.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}{measure ? ` · ${measure}` : ''}</small>
              </div>
              <span>{entry.status === 'pending' ? 'Pending' : entryCost(entry)}</span>
            </div>
          })}</section> : <p className="book-usage-empty">New AI activity will appear here.</p>}
          <footer>Tracked since {new Date(snapshot.trackedSince).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.<br />Rates from Apicity. Eligible plan credits offset provider API charges. Earlier usage is not included.</footer>
        </>}
      </div>
    </div>
  )
}
