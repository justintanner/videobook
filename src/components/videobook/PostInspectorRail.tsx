import { useId, useState, type FormEvent } from 'react'
import { POST_METRIC_NAMES } from '../../../server/src/posts/post-contract'
import type { PostMetricSnapshot, PostMetrics, PostView } from '../../../server/src/posts/post-contract'
import type { PostDownload } from '../../../server/src/posts/post-file-names'
import { icloudFileName, icloudPhoneReceipt } from '@/videobook/post-delivery-review'
import type { DeliveryDestination } from '@/videobook/post-delivery-review'
import { BusyIndicator } from './BusyIndicator'
import { DeliveryIcon } from './PostInspectorParts'
import { PostLinkField } from './PostLinkField'
import type { PostLinkArgs } from './PostLinkField'

type PostRun = (tool: string, args?: Record<string, unknown>) => Promise<boolean>

const X_BUSY_STATUSES: ReadonlyArray<PostView['runtime']['status']> = ['scheduled', 'needs_reconciliation', 'posting']
const X_RETRY_STATUSES: ReadonlyArray<PostView['runtime']['status']> = ['failed', 'draft']

function localObservationTime() {
  const now = new Date()
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 23)
}

function PostDelivery({ post, busy, canCall, dirty, onDeliver, onReviewX, onRun }: {
  post: PostView
  busy: boolean
  canCall: boolean
  dirty: boolean
  onDeliver: (destination: DeliveryDestination) => void
  onReviewX: (post: PostView) => Promise<unknown>
  onRun: PostRun
}) {
  const headingId = useId()
  const xBusy = X_BUSY_STATUSES.includes(post.runtime.status)
  const retryX = Boolean(post.definition.platform === 'x' && post.runtime.xRequest && X_RETRY_STATUSES.includes(post.runtime.status))
  const scheduledFor = post.runtime.status === 'scheduled' ? post.runtime.scheduledFor : undefined
  return <section className="post-delivery" aria-labelledby={headingId}>
    <h3 id={headingId} className="post-label">Deliver</h3>
    <div className="post-delivery-actions">
      <button type="button" className="dock-button" aria-pressed={post.definition.delivery === 'icloud'} onClick={() => onDeliver('icloud')}><DeliveryIcon to="icloud" />Save to iPhone</button>
      <button type="button" className="dock-button" aria-pressed={post.definition.delivery === 'download'} onClick={() => onDeliver('download')}><DeliveryIcon to="download" />Download</button>
      {!post.runtime.xRequest && !xBusy && <button type="button" className="dock-button" disabled={busy || !post.definition.source?.snapshotArtifactId || dirty} onClick={() => void onReviewX(post)}><DeliveryIcon to="x" />Post to X…</button>}
      {retryX && <button type="button" className="dock-button" disabled={busy} onClick={() => void onRun('post', { to: 'x' })}><DeliveryIcon to="x" />{post.runtime.status === 'failed' ? 'Retry saved X post' : 'Post to X now'}</button>}
    </div>
    {dirty && <p className="dock-help post-help-warning">Save your draft before posting.</p>}
    {scheduledFor && <p className="dock-help post-scheduled">
      <span>Scheduled for {new Date(scheduledFor).toLocaleString()}</span>
      <button type="button" className="dock-button-quiet" disabled={busy || !canCall} onClick={() => void onRun('update_post', { cancel_schedule: true })}>Cancel scheduled post</button>
    </p>}
  </section>
}

function PostReceipts({ post, download, icloudProgress }: { post: PostView; download: PostDownload | null; icloudProgress: string | null }) {
  const fileName = post.runtime.icloud?.completedAt ? icloudFileName(post) : null
  if (!fileName && !download) return null
  return <div className="post-receipts">
    {fileName && <p className="post-receipt post-receipt-icloud">
      <strong title={icloudPhoneReceipt(fileName)}>{icloudPhoneReceipt(fileName)}</strong>
      {icloudProgress && <small>{icloudProgress}</small>}
    </p>}
    {download && <p className="post-receipt">
      <strong>Downloaded for manual upload</strong>
      <a href={download.clip_url} download={download.filename}>{download.filename}</a>
      <a href={download.caption_url} download>caption.txt</a>
    </p>}
  </div>
}

function PostLiveReceipt({ post }: { post: PostView }) {
  return <div className="post-receipt post-receipt-live">
    <a className="dock-button" href={post.runtime.url} target="_blank" rel="noreferrer">Open published post ↗</a>
    <span>{post.runtime.postedAt ? new Date(post.runtime.postedAt).toLocaleString() : 'Publication time unknown'}</span>
    {post.runtime.x?.replies.map(reply => <a key={reply.tweet_id} href={reply.tweet_url} target="_blank" rel="noreferrer">Open reply ↗</a>)}
  </div>
}

function PostLatestMetrics({ latest }: { latest: PostMetricSnapshot }) {
  return <>
    <div className="post-metric-grid">
      {POST_METRIC_NAMES.map(name => <div key={name}><strong>{latest.values[name]?.toLocaleString() ?? '—'}</strong><span>{name}</span></div>)}
    </div>
    <small className="post-meta">Observed {new Date(latest.observedAt).toLocaleString()} · {latest.source}</small>
    {latest.mediaViews !== undefined && <p className="dock-help">{latest.mediaViews.toLocaleString()} X media views · shared across posts using this media</p>}
  </>
}

function postMetricSchedule(post: PostView): string {
  if (post.runtime.nextMetricAt) return `Next check ${new Date(post.runtime.nextMetricAt).toLocaleString()}`
  return post.runtime.metricsPaused ? 'Automatic checks paused; reconnect X and refresh.' : 'Scheduled observations complete.'
}

function PostObservationForm({ busy, onRun }: { busy: boolean; onRun: PostRun }) {
  const [observedAt, setObservedAt] = useState(localObservationTime)
  const [metrics, setMetrics] = useState<Record<string, string>>({})
  const record = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const values: PostMetrics = {}
    for (const name of POST_METRIC_NAMES) if (metrics[name]?.trim()) values[name] = Number(metrics[name])
    void onRun('record_post_metrics', { observed_at: new Date(observedAt).toISOString(), values })
  }
  return <details className="post-disclosure" onToggle={event => { if (event.currentTarget.open) setObservedAt(localObservationTime()) }}>
    <summary>Add manual observation</summary>
    <form className="post-observation" onSubmit={record}>
      <label className="post-field"><span className="post-label">Observed at</span><input type="datetime-local" step="0.001" required value={observedAt} onChange={event => setObservedAt(event.target.value)} /></label>
      <div className="post-metric-inputs">
        {POST_METRIC_NAMES.map(name => <label key={name} className="post-field"><span className="post-label">{name}</span><input type="number" min="0" step="1" placeholder="Unknown" value={metrics[name] ?? ''} onChange={event => setMetrics({ ...metrics, [name]: event.target.value })} /></label>)}
      </div>
      <button className="dock-button" aria-busy={busy || undefined} disabled={busy || !Object.values(metrics).some(Boolean)}>
        {busy && <BusyIndicator size={13} />}
        {busy ? 'Saving…' : 'Save observation'}
      </button>
    </form>
  </details>
}

function PostObservationHistory({ metrics }: { metrics: readonly PostMetricSnapshot[] }) {
  return <details className="post-disclosure">
    <summary>Observation history ({metrics.length})</summary>
    <div className="post-history">
      {[...metrics].reverse().map(entry => <p key={entry.id ?? `${entry.observedAt}-${entry.source}`}>
        <strong>{new Date(entry.observedAt).toLocaleString()} · {entry.source}</strong>
        <span>{Object.entries(entry.values).map(([name, value]) => `${name}: ${value?.toLocaleString() ?? '—'}`).join(' · ')}</span>
      </p>)}
    </div>
  </details>
}

function PostResults({ post, busy, onRun }: { post: PostView; busy: boolean; onRun: PostRun }) {
  const headingId = useId()
  const latest = post.runtime.metrics.at(-1)
  return <section className="post-results" aria-labelledby={headingId}>
    <h3 id={headingId} className="post-label">Results</h3>
    {latest ? <PostLatestMetrics latest={latest} /> : <p className="dock-help">No observations yet. Unknown metrics appear as —.</p>}
    {post.definition.platform === 'x' && <div className="post-metric-refresh">
      <button type="button" className="dock-button" aria-busy={busy || undefined} disabled={busy} onClick={() => void onRun('record_post_metrics')}>
        {busy && <BusyIndicator size={13} />}
        {busy ? 'Refreshing…' : 'Refresh now'}
      </button>
      <small className="post-meta">{postMetricSchedule(post)}</small>
      {post.runtime.metricsError && <p className="dock-field-error post-error">{post.runtime.metricsError}</p>}
    </div>}
    <PostObservationForm busy={busy} onRun={onRun} />
    {post.runtime.metrics.length > 0 && <PostObservationHistory metrics={post.runtime.metrics} />}
  </section>
}

export function PostRail({ post, busy, canCall, dirty, download, icloudProgress, onDeliver, onReviewX, onRun, onLink }: {
  post: PostView
  busy: boolean
  canCall: boolean
  dirty: boolean
  download: PostDownload | null
  icloudProgress: string | null
  onDeliver: (destination: DeliveryDestination) => void
  onReviewX: (post: PostView) => Promise<unknown>
  onRun: PostRun
  onLink: (args: PostLinkArgs) => Promise<unknown>
}) {
  const live = Boolean(post.runtime.url)
  return <aside className="post-rail" aria-label="Deliver">
    {!live && <PostDelivery post={post} busy={busy} canCall={canCall} dirty={dirty} onDeliver={onDeliver} onReviewX={onReviewX} onRun={onRun} />}
    <PostReceipts post={post} download={download} icloudProgress={icloudProgress} />
    {live
      ? <PostLiveReceipt post={post} />
      : <PostLinkField post={post} disabled={busy || !canCall || dirty} className="post-link-field" onLink={onLink} />}
    {live && <PostResults post={post} busy={busy} onRun={onRun} />}
  </aside>
}
