import { useId, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Trash2 } from 'lucide-react'
import type { NotebookCell } from 'videobook-engine'
import { notebookGridTag } from 'videobook-engine/notebook-grid'
import { PLATFORM_CAPTION_LIMITS } from '../../../server/src/posts/post-copy-format'
import type { PostDefinition, PostView } from '../../../server/src/posts/post-contract'
import { icloudProgressLabel, postDownloadFor } from '@/videobook/post-delivery-review'
import type { DeliveryDestination, ICloudSyncView } from '@/videobook/post-delivery-review'
import { postClipDuration, postClipShape } from '@/videobook/post-progress'
import { useIcloudSyncPoll } from '@/videobook/use-icloud-sync-poll'
import { usePostActions } from '@/videobook/use-post-actions'
import type { PostToolCall } from '@/videobook/use-post-actions'
import type { AssetRecord } from '@/videobook/workspace-responses'
import { useConfirmSheetCompact } from './confirm/useConfirmSheetChrome'
import { BusyIndicator } from './BusyIndicator'
import { PlatformPicker, PostPreview, PostProgress } from './PostInspectorParts'
import { PostRail } from './PostInspectorRail'
import type { PostLinkArgs } from './PostLinkField'
import './Posts.css'

const SOURCE_CELL_TYPES: ReadonlyArray<NotebookCell['type']> = ['image', 'video', 'generate_image', 'generate_video', 'concat', 'splice', 'split_video']

type SaveState = 'dirty' | 'locked' | 'saved'

const SAVE_STATE_LABELS: Readonly<Record<SaveState, string>> = {
  dirty: 'Unsaved changes',
  locked: 'Caption and platform are locked to this publication',
  saved: 'Saved',
}

function saveState(dirty: boolean, locked: boolean): SaveState {
  if (dirty) return 'dirty'
  return locked ? 'locked' : 'saved'
}

function isSaveChord(event: KeyboardEvent<HTMLElement>): boolean {
  return event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.nativeEvent.isComposing
}

function sourceDetails(post: PostView, asset?: AssetRecord): string | undefined {
  const version = post.definition.source?.revision
    ? `Clip version saved ${new Date(post.definition.createdAt).toLocaleString()}`
    : 'Historical media version unknown'
  return [version, postClipShape(asset?.width, asset?.height)].filter(Boolean).join(' · ')
}

function PostSaveButton({ formId, label, busy, disabled, wide }: { formId: string; label: string; busy: boolean; disabled: boolean; wide: boolean }) {
  const text = busy ? 'Saving…' : label
  if (wide) {
    return <button type="submit" form={formId} className="dock-primary-wide" aria-busy={busy || undefined} disabled={disabled}>
      <span className="dock-primary-wide-label">{busy && <BusyIndicator size={14} />}{text}</span>
    </button>
  }
  return <section className="dock-header-action" aria-label="Primary cell action">
    <button type="submit" form={formId} className="dock-primary" aria-busy={busy || undefined} disabled={disabled} aria-keyshortcuts="Meta+Enter Control+Enter" title={`${label} (⌘Enter / Ctrl+Enter)`}>
      {busy && <BusyIndicator size={14} />}
      {text}
      {!busy && <kbd aria-hidden="true">⌘↵</kbd>}
    </button>
  </section>
}

function PostFooter({ state, saveLabel, children }: { state: SaveState; saveLabel: string; children: ReactNode }) {
  return <footer className={`dock-footer post-footer post-footer-${state}`}>
    <span className="dock-footer-status" role="status"><i aria-hidden="true" />{SAVE_STATE_LABELS[state]}</span>
    <span className="post-footer-keys" aria-hidden="true"><kbd>⌘↵</kbd> {saveLabel.toLowerCase()} · <kbd>Esc</kbd> close</span>
    {children}
  </footer>
}

function PostSourceBox({ post, source, asset, onSelectCell }: { post: PostView; source?: NotebookCell; asset?: AssetRecord; onSelectCell: (id: string) => void }) {
  const tag = source ? notebookGridTag(source.slot) : null
  const name = source ? source.label ?? source.type : 'Source cell no longer on this canvas'
  const duration = postClipDuration(asset?.duration)
  return <div className="post-field post-source">
    <span className="post-label">Source clip</span>
    <div className="post-source-box" title={sourceDetails(post, asset)}>
      {asset?.thumbnailUrl && <img className="post-source-thumb" src={asset.thumbnailUrl} alt="" loading="lazy" decoding="async" />}
      {tag && <span className="post-source-address">{tag}</span>}
      <span className="post-source-name" title={name}>{name}</span>
      {duration && <span className="post-source-duration">{duration}</span>}
      {source && <button type="button" className="dock-button-quiet" aria-label={`Open ${tag}`} onClick={() => onSelectCell(source.id)}>Open</button>}
    </div>
  </div>
}

function PostSourcePicker({ cells, busy, onSave }: { cells: readonly NotebookCell[]; busy: boolean; onSave: (sourceCellId: string) => void }) {
  const [sourceId, setSourceId] = useState('')
  const selectId = useId()
  const choices = cells.filter(cell => cell.outputArtifactId && SOURCE_CELL_TYPES.includes(cell.type))
  return <form className="post-field post-source post-source-pick" onSubmit={event => { event.preventDefault(); onSave(sourceId) }}>
    <label className="post-label" htmlFor={selectId}>Source clip</label>
    <div className="post-source-pick-row">
      <select id={selectId} aria-label="Source clip" value={sourceId} onChange={event => setSourceId(event.target.value)} required>
        <option value="">Choose a finished image or video</option>
        {choices.map(cell => <option key={cell.id} value={cell.id}>{notebookGridTag(cell.slot)} · {cell.label ?? cell.type}</option>)}
      </select>
      <button className="dock-button" aria-busy={busy || undefined} disabled={busy || !sourceId}>
        {busy && <BusyIndicator size={13} />}
        {busy ? 'Saving…' : 'Save source version'}
      </button>
    </div>
    <p className="dock-help">Choose the finished clip this publication will represent.</p>
  </form>
}

function PostLineageItem({ item, cells, onSelectCell }: { item: PostView['definition']['lineage'][number]; cells: readonly NotebookCell[]; onSelectCell: (id: string) => void }) {
  const current = cells.find(cell => cell.id === item.cellId)
  return <div>
    {current
      ? <button type="button" className="dock-button-quiet" onClick={() => onSelectCell(current.id)}>{notebookGridTag(current.slot)} · {item.label ?? item.type}</button>
      : <strong>{item.label ?? item.type}</strong>}
    {item.prompt && <p className="dock-prose">{item.prompt}</p>}
  </div>
}

function PostLineage({ post, cells, onSelectCell }: { post: PostView; cells: readonly NotebookCell[]; onSelectCell: (id: string) => void }) {
  return <details className="post-disclosure post-lineage">
    <summary>Idea → clip → post ({post.definition.lineage.length} source cells)</summary>
    <div className="post-lineage-list">
      {post.definition.lineage.map(item => <PostLineageItem key={item.cellId} item={item} cells={cells} onSelectCell={onSelectCell} />)}
    </div>
  </details>
}

export function PostInspector({ post, cells, asset, bookId, bookName, call, headerActionHost = null, onRefresh, onSelectCell, onDeliver, onReviewX, onDelete }: {
  post: PostView
  cells: readonly NotebookCell[]
  asset?: AssetRecord
  bookId: string
  bookName: string
  call?: PostToolCall
  headerActionHost?: HTMLElement | null
  onRefresh: () => Promise<unknown>
  onSelectCell: (id: string) => void
  onDeliver: (destination: DeliveryDestination) => void
  onReviewX: (post: PostView) => Promise<unknown>
  onDelete: () => void
}) {
  const actions = usePostActions(call, bookId, onRefresh)
  const [draft, setDraft] = useState<Partial<PostDefinition>>({})
  const platform = draft.platform ?? post.definition.platform
  const caption = draft.caption ?? post.definition.caption
  const credits = draft.credits ?? post.definition.credits
  const account = draft.account ?? post.definition.account
  const notes = draft.notes ?? post.definition.notes
  const [sync, setSync] = useState<ICloudSyncView | null>(null)
  useIcloudSyncPoll(Boolean(post.runtime.icloud?.completedAt), call, bookId, post.id, setSync)
  const compact = useConfirmSheetCompact()
  const locked = Boolean(post.runtime.outbound || post.runtime.url || post.runtime.status === 'scheduled')
  const source = cells.find(cell => cell.id === post.definition.source?.cellId)
  const download = post.runtime.download ? postDownloadFor(post, { bookId, name: bookName }) : null
  const dirty = platform !== post.definition.platform || caption !== post.definition.caption || credits !== post.definition.credits || account !== post.definition.account
  const captionLimit = PLATFORM_CAPTION_LIMITS[platform]
  const captionId = `post-caption-${post.id}`
  const formId = `post-form-${post.id}`
  const saveLabel = locked ? 'Save notes' : 'Save draft'
  const saveDisabled = actions.busy || !call
  const headerSave = Boolean(headerActionHost) && !compact
  const run = (tool: string, args: Record<string, unknown> = {}) => actions.run(tool, { post_cell_id: post.id, ...args })
  const update = (patch: Partial<PostDefinition>) => setDraft({ ...draft, ...patch })
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run('update_post', locked ? { notes } : { platform, caption, credits, account, notes }).then(saved => { if (saved) setDraft({}) })
  }
  const saveOnChord = (event: KeyboardEvent<HTMLFormElement>) => {
    if (!isSaveChord(event)) return
    event.preventDefault()
    if (!saveDisabled) event.currentTarget.requestSubmit()
  }
  const link = async (args: PostLinkArgs) => {
    if (!call) return
    await call('update_post', { book_id: bookId, post_cell_id: post.id, ...args })
    await onRefresh()
  }
  return <section className="post-inspector" aria-label="Post details">
    {headerSave && headerActionHost && createPortal(<PostSaveButton formId={formId} label={saveLabel} busy={actions.busy} disabled={saveDisabled} wide={false} />, headerActionHost)}
    <PostProgress post={post} />
    <div className="post-layout">
      <div className="post-main">
        <div className={post.definition.source ? 'post-fields' : 'post-fields is-unsourced'}>
          {post.definition.source
            ? <PostSourceBox post={post} source={source} asset={asset} onSelectCell={onSelectCell} />
            : <PostSourcePicker cells={cells} busy={actions.busy} onSave={sourceCellId => void run('update_post', { source_cell_id: sourceCellId })} />}
          <form id={formId} className="post-form" onSubmit={save} onKeyDown={saveOnChord}>
            <PlatformPicker value={platform} disabled={locked} onChange={next => update({ platform: next })} />
            <label className="post-field post-account"><span className="post-label">Account</span><input type="text" value={account} disabled={locked} placeholder="@account" onChange={event => update({ account: event.target.value })} /></label>
            <div className="post-field post-caption">
              <span className="post-label-row">
                <label className="post-label" htmlFor={captionId}>Caption</label>
                <span className={caption.length > captionLimit ? 'post-count post-count-over' : 'post-count'}><b>{caption.length.toLocaleString()}</b> / {captionLimit.toLocaleString()}</span>
              </span>
              <textarea id={captionId} value={caption} disabled={locked} rows={3} onChange={event => update({ caption: event.target.value })} placeholder="What will this post say?" />
            </div>
            <label className="post-field post-credits"><span className="post-label">Credits</span><textarea value={credits} disabled={locked} rows={1} onChange={event => update({ credits: event.target.value })} placeholder="Creator and source credits" /></label>
            <label className="post-field post-notes"><span className="post-label">Notes</span><textarea value={notes} rows={1} onChange={event => update({ notes: event.target.value })} placeholder="What worked? What would you change?" /></label>
          </form>
          {actions.error && <p role="alert" className="dock-field-error post-error">{actions.error}</p>}
          {post.runtime.error && <p role="alert" className="dock-field-error post-error">{post.runtime.error}</p>}
          <PostLineage post={post} cells={cells} onSelectCell={onSelectCell} />
        </div>
      </div>
      <PostRail post={post} busy={actions.busy} canCall={Boolean(call)} dirty={dirty} download={download}
        icloudProgress={icloudProgressLabel(sync?.phase ?? null, sync?.error)}
        onDeliver={onDeliver} onReviewX={onReviewX} onRun={run} onLink={link} />
      <div className="post-side">
        <PostPreview post={post} asset={asset} caption={caption} credits={credits} account={account} eyebrow={post.runtime.url ? 'Published' : 'As it will appear'} />
        <button type="button" className="dock-button dock-button-danger post-delete" onClick={onDelete}><Trash2 aria-hidden="true" />Delete cell</button>
      </div>
    </div>
    <PostFooter state={saveState(dirty, locked)} saveLabel={saveLabel}>
      {!headerSave && <PostSaveButton formId={formId} label={saveLabel} busy={actions.busy} disabled={saveDisabled} wide />}
    </PostFooter>
  </section>
}
