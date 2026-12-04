import { X } from 'lucide-react'
import './ComposerStatusLine.css'

export type ComposerStatusTone = 'error' | 'info'

export interface ComposerStatusAction {
  label: string
  onRun: () => void
}

export interface ComposerStatusLineProps {
  action?: ComposerStatusAction
  dismissLabel: string
  message: string
  onDismiss?: () => void
  tone: ComposerStatusTone
}

export function ComposerStatusLine({
  action,
  dismissLabel,
  message,
  onDismiss,
  tone,
}: ComposerStatusLineProps) {
  const failed = tone === 'error'
  return (
    <div
      className={`command-result ${failed ? 'command-result-error' : 'command-result-ok'}`}
      role={failed ? 'alert' : 'status'}
      aria-live="polite"
    >
      <span className="composer-history-kind">{failed ? 'ERROR' : 'STATUS'}</span>
      <span className="command-result-message">{message}</span>
      {action && (
        <button type="button" className="dock-button-quiet command-result-action" onClick={action.onRun}>
          {action.label}
        </button>
      )}
      {onDismiss && (
        <button
          type="button"
          className="command-result-dismiss"
          aria-label={dismissLabel}
          title={dismissLabel}
          onClick={onDismiss}
        >
          <X aria-hidden="true" />
        </button>
      )}
    </div>
  )
}
