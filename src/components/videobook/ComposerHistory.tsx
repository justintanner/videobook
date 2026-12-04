import { useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ChevronRight } from 'lucide-react'
import { McpCallRow } from './McpCallRows'
import {
  captionsEmptyCopy,
} from '@/videobook/voice-captions'
import {
  historyIdle,
  type ComposerHistoryRow,
} from '@/videobook/composer-history'
import type { McpCall } from '@/videobook/mcp-activity'
import type { VoiceCaption, VoicePhase } from '../../../server/src/voice-contract'
import { ComposerHistoryChromeContext } from './composer-history-chrome'
import { chatTurnActive, chatTurnLabel, type ChatTurn } from '@/videobook/chat-turns'
import './ComposerHistory.css'

const PIN_THRESHOLD_PX = 28
const VOICE_ASSISTANT_LABEL = 'COPILOT'

export function ComposerHistory({
  rows,
  phase,
  voicePresent,
  open,
  onToggleCall,
  connected = true,
  assistantName = null,
  onDetailsChange,
  children,
}: {
  rows: readonly ComposerHistoryRow[]
  phase: VoicePhase | undefined
  voicePresent: boolean
  open: boolean
  onToggleCall: (id: number) => void
  connected?: boolean
  assistantName?: string | null
  onDetailsChange?: (open: boolean) => void
  children?: ReactNode
}) {
  const localCaptionId = useId()
  const chrome = useContext(ComposerHistoryChromeContext)
  const captionId = chrome?.captionId ?? localCaptionId
  const scrollerRef = useRef<HTMLDivElement>(null)
  const pinnedRef = useRef(true)
  const newestTurnRef = useRef<number | undefined>(undefined)
  const [showLatest, setShowLatest] = useState(false)
  const idle = !children && historyIdle(phase, rows.length, voicePresent)

  useLayoutEffect(() => {
    const element = scrollerRef.current
    onDetailsChange?.(open && Boolean(element?.querySelector('.chat-turn-details[open]')))
    if (idle || !element || !open) return
    const newestTurn = rows.filter(row => row.kind === 'caption' && row.turn).at(-1)?.sequence
    if (newestTurn !== newestTurnRef.current) pinnedRef.current = true
    newestTurnRef.current = newestTurn
    if (pinnedRef.current) element.scrollTop = element.scrollHeight
    const pinned = element.scrollHeight - element.scrollTop - element.clientHeight < PIN_THRESHOLD_PX
    pinnedRef.current = pinned
    setShowLatest(!pinned && rows.length > 0)
  }, [children, idle, onDetailsChange, open, rows])

  if (idle) return null

  return (
    <div className="composer-history-panel" data-history-open={open ? 'true' : 'false'}>
      <div
        ref={scrollerRef}
        id={captionId}
        className="composer-history voice-captions"
        data-testid="composer-history"
        hidden={!open}
        aria-label="Message log"
        role="log"
        aria-live="off"
        onScroll={(event) => {
          const element = event.currentTarget
          const pinned = element.scrollHeight - element.scrollTop - element.clientHeight < PIN_THRESHOLD_PX
          pinnedRef.current = pinned
          setShowLatest(!pinned && rows.length > 0)
        }}
      >
        {rows.length === 0 && !children
          ? <p className="composer-history-entry composer-history-status voice-captions-empty"><span className="composer-history-kind">STATUS</span><span className="composer-history-text">{captionsEmptyCopy(phase ?? 'off')}</span></p>
          : rows.map((row) => <HistoryRow key={rowKey(row)} row={row} active={open} connected={connected}
            assistantName={assistantName ?? 'Copilot'} onToggleCall={onToggleCall}
            onDetailsChange={() => onDetailsChange?.(Boolean(scrollerRef.current?.querySelector('.chat-turn-details[open]')))} />)}
        {children}
      </div>
      {open && showLatest && (
        <button
          type="button"
          className="voice-captions-latest"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            pinnedRef.current = true
            setShowLatest(false)
            const element = scrollerRef.current
            if (element) element.scrollTop = element.scrollHeight
          }}
        >
          <ArrowDown aria-hidden="true" />
          Latest
        </button>
      )}
    </div>
  )
}

function rowKey(row: ComposerHistoryRow): string {
  if (row.kind === 'status') return `status:${row.sequence}`
  return row.kind === 'caption' ? `caption:${row.caption.id}` : `call:${row.call.id}`
}

function HistoryRow({
  row,
  active,
  onToggleCall,
  connected,
  assistantName,
  onDetailsChange,
}: {
  row: ComposerHistoryRow
  active: boolean
  onToggleCall: (id: number) => void
  connected: boolean
  assistantName: string
  onDetailsChange: () => void
}) {
  if (row.kind === 'call') {
    return <McpCallRow call={row.call} active={active} onToggle={onToggleCall} />
  }
  if (row.kind === 'status') return (
    <p className="composer-history-entry composer-history-status" data-role="status" data-goal-id={row.goalId}>
      <span className="composer-history-kind">STATUS</span>
      <span className="composer-history-text">{row.text}</span>
    </p>
  )
  if (row.turn) {
    return <ChatTurnRow turn={row.turn} calls={row.calls} active={active} connected={connected}
      assistantName={assistantName} onToggleCall={onToggleCall} onDetailsChange={onDetailsChange} />
  }
  return <CaptionRow caption={row.caption} />
}

function ChatTurnRow({
  turn,
  calls,
  active,
  connected,
  assistantName,
  onToggleCall,
  onDetailsChange,
}: {
  turn: ChatTurn
  calls: readonly McpCall[] | undefined
  active: boolean
  connected: boolean
  assistantName: string
  onToggleCall: (id: number) => void
  onDetailsChange: () => void
}) {
  const moving = connected && chatTurnActive(turn) && turn.status !== 'review'
  const label = chatTurnLabel(turn, connected)
  return (
    <article className="chat-turn" data-turn-id={turn.id} data-status={turn.status}>
      <div className="chat-message chat-message-user">
        <span className="composer-history-kind" aria-hidden="true">YOU</span>
        <p className="chat-bubble chat-bubble-user" aria-label="Your message">{turn.text}</p>
      </div>
      {turn.reply && (
        <div className="chat-message chat-message-assistant">
          <span className="composer-history-kind" aria-hidden="true">{assistantName}</span>
          <p className="chat-bubble chat-bubble-assistant" aria-label={`${assistantName} reply`}>{turn.reply}</p>
        </div>
      )}
      <details className="chat-turn-details" onToggle={onDetailsChange}>
        <summary aria-label={`Message activity: ${label}`}>
          <ChevronRight className="chat-turn-chevron" aria-hidden="true" />
          <span className="chat-turn-status" role="status" aria-live="polite">
            {moving && <span className="chat-working-dots" aria-hidden="true"><i /><i /><i /></span>}
            <span>{label}</span>
          </span>
        </summary>
        <div className="chat-turn-work">
          {turn.work.map(work => <p key={work.key}><span>{work.label}</span><span>{work.detail ?? work.state}</span></p>)}
          {calls?.map(call => <McpCallRow key={call.id} call={call} active={active} onToggle={onToggleCall} />)}
        </div>
      </details>
    </article>
  )
}

function CaptionRow({ caption }: { caption: VoiceCaption }) {
  return (
    <p className={`composer-history-entry chat-message chat-message-${caption.role}`} data-final={caption.final} data-role={caption.role}>
      <span className="composer-history-kind">{caption.role === 'user' ? 'YOU' : VOICE_ASSISTANT_LABEL}</span>
      <span className={`composer-history-text chat-bubble chat-bubble-${caption.role}`}>{caption.text}{caption.interrupted && <em> · interrupted</em>}</span>
    </p>
  )
}
