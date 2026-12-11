import { ListFilter } from 'lucide-react'
import type { WorkspaceAction } from '../../../server/src/workspace-action-contract'
import { actionSearchTitle, actionUnavailableReason, type WorkspaceActionContext } from '@/videobook/workspace-actions'
import { DockClose, DockHeader } from './dock/DockHeader'
import { LoadingScanBar, SkeletonRows } from './LoadingSkeleton'
import './ComposerActionsPanel.css'

const sentences = new Intl.Segmenter('en', { granularity: 'sentence' })

export function ComposerActionsPanel({ actions, groups, group, query, context, loading, error, listId, selectedIndex,
  onGroupChange, onClose, onSelect }: {
  actions: readonly WorkspaceAction[]
  groups: readonly string[]
  group: string
  query: string
  context: WorkspaceActionContext
  loading: boolean
  error: string | null
  listId: string
  selectedIndex: number
  onGroupChange: (group: string) => void
  onClose: () => void
  onSelect: (action: WorkspaceAction) => void
}) {
  const title = actionSearchTitle({ loading, count: actions.length, query })
  return <section className="composer-actions-panel dock-panel" aria-label="Actions" data-workspace-action-surface="launcher">
    <DockHeader
      icon={ListFilter}
      tone="neutral"
      kind="ACTIONS"
      title={title}
      close={<DockClose accessibleLabel="Close action search" onClick={onClose} />}
    />
    <div className="composer-actions-toolbar">
      <label className="composer-actions-category">Category<select aria-label="Action category" value={group} onChange={event => onGroupChange(event.target.value)}>
        <option value="">All categories</option>{groups.map(name => <option key={name}>{name}</option>)}
      </select></label>
      <ActionCategoryChips groups={groups} group={group} onGroupChange={onGroupChange} />
      <span className="composer-actions-hint composer-actions-hint-keys">↑↓ choose · ↵ prepare the command · Esc close</span>
      <span className="composer-actions-hint composer-actions-hint-touch">Tap an action to prepare its command</span>
      <span className="sr-only" role="status">{title}</span>
    </div>
    {error && <p className="composer-actions-error" role="alert">{error}</p>}
    <div id={listId} role="listbox" aria-label="Available actions" aria-busy={loading || undefined} className="workspace-actions-list">
      {loading && actions.length > 0 && <LoadingScanBar label="Refreshing actions…" />}
      {loading && actions.length === 0 && <SkeletonRows count={5} label="Loading actions…" pill />}
      {actions.map((action, index) => <ActionOption key={action.id} action={action} context={context}
        id={`${listId}-option-${index}`} selected={index === selectedIndex} onSelect={onSelect} />)}
      {!loading && !actions.length && <p className="composer-actions-empty">No matching actions. Try an operation, media type or command alias.</p>}
    </div>
  </section>
}

function ActionCategoryChips({ groups, group, onGroupChange }: {
  groups: readonly string[]
  group: string
  onGroupChange: (group: string) => void
}) {
  return <div className="composer-actions-chips dock-chips" role="group" aria-label="Action category">
    {['', ...groups].map(name => <button key={name || 'all'} type="button" aria-pressed={group === name}
      onMouseDown={event => event.preventDefault()} onClick={() => onGroupChange(name)}>{name || 'All'}</button>)}
  </div>
}

function ActionOption({ action, context, id, selected, onSelect }: {
  action: WorkspaceAction
  context: WorkspaceActionContext
  id: string
  selected: boolean
  onSelect: (action: WorkspaceAction) => void
}) {
  const unavailable = actionUnavailableReason(action, context)
  const summary = sentences.segment(action.description).containing(0)?.segment ?? ''
  const details = action.description.slice(summary.length)
  return <button type="button" role="option" id={id}
    aria-selected={selected} className={selected ? 'active' : ''}
    data-action-id={action.id} data-command={action.command}
    onMouseDown={event => event.preventDefault()} onClick={() => onSelect(action)}>
    <span className="composer-action-identity"><strong>{action.title}</strong><code>{action.command}</code></span>
    <small className="composer-action-description" title={action.description}>
      {summary}{details && <span className="composer-action-details">{details}</span>}
    </small>
    {unavailable
      ? <small className="composer-action-unavailable">{unavailable}</small>
      : <span className="composer-action-group">{action.group}</span>}
  </button>
}
