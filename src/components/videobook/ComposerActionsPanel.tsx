import { ListFilter } from 'lucide-react'
import type { WorkspaceAction } from '../../../server/src/workspace-action-contract'
import { actionUnavailableReason, type WorkspaceActionContext } from '@/videobook/workspace-actions'
import { DockClose, DockHeader } from './dock/DockHeader'

const sentences = new Intl.Segmenter('en', { granularity: 'sentence' })

export function ComposerActionsPanel({ actions, groups, group, context, loading, error, listId, selectedIndex,
  onGroupChange, onClose, onSelect }: {
  actions: readonly WorkspaceAction[]
  groups: readonly string[]
  group: string
  context: WorkspaceActionContext
  loading: boolean
  error: string | null
  listId: string
  selectedIndex: number
  onGroupChange: (group: string) => void
  onClose: () => void
  onSelect: (action: WorkspaceAction) => void
}) {
  return <section className="command-suggestions composer-actions-panel dock-panel" aria-label="Actions" data-workspace-action-surface="launcher">
    <DockHeader
      icon={ListFilter}
      tone="neutral"
      kind="ACTIONS"
      title={loading ? 'Loading actions…' : `${actions.length} actions`}
      close={<DockClose accessibleLabel="Close action search" onClick={onClose} />}
    />
    <div className="composer-actions-toolbar">
      <label>Category<select aria-label="Action category" value={group} onChange={event => onGroupChange(event.target.value)}>
        <option value="">All categories</option>{groups.map(name => <option key={name}>{name}</option>)}
      </select></label>
      <span className="sr-only" role="status">{loading ? 'Loading actions…' : `${actions.length} actions`}</span>
    </div>
    {error && <p role="alert">{error}</p>}
    <div id={listId} role="listbox" aria-label="Available actions" className="workspace-actions-list">
      {actions.map((action, index) => {
        const unavailable = actionUnavailableReason(action, context)
        const summary = sentences.segment(action.description).containing(0)?.segment ?? ''
        const details = action.description.slice(summary.length)
        return <button type="button" role="option" id={`${listId}-option-${index}`} key={action.id}
          aria-selected={index === selectedIndex} className={index === selectedIndex ? 'active' : ''}
          data-action-id={action.id} data-command={action.command}
          onMouseDown={event => event.preventDefault()} onClick={() => onSelect(action)}>
          <span><strong>{action.title}</strong><code>{action.command}</code></span>
          <small className="composer-action-description" title={action.description}>
            {summary}{details && <span className="composer-action-details">{details}</span>}
          </small>
          {unavailable && <small className="composer-action-unavailable">{unavailable}</small>}
        </button>
      })}
      {!loading && !actions.length && <p>No matching actions. Try an operation, media type or command alias.</p>}
    </div>
    <p className="composer-actions-help">Choose an action to prepare its command. Submit when ready.</p>
  </section>
}
