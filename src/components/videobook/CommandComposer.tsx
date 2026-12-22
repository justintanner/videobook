import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  ListFilter,
  MessageSquare,
  MessageSquareText,
} from 'lucide-react'
import { createPortal } from 'react-dom'
import { DockClose, DockHeader } from './dock/DockHeader'
import { useDockEscape } from './dock/useDockEscape'
import { PaneResizeHandle } from './PaneResizeHandle'
import { ComposerHistory } from './ComposerHistory'
import {
  ComposerHistoryChromeContext,
  type ComposerHistoryChromeValue,
} from './composer-history-chrome'
import { ComposerStatusLine, type ComposerStatusAction } from './ComposerStatusLine'
import type { ServerCommand } from '@/lib/command-registry'
import type { AssetMentionCandidate } from '@/videobook/mention-suggestions'
import { composerReferenceDescription, composerReferenceSuggestions, replaceComposerMention, type ComposerReference } from '@/videobook/composer-references'
import type { ComposerSelection } from '@/videobook/composer-editor-model'
import type { EditorState } from 'prosemirror-state'
import type { WorkspaceAction } from '../../../server/src/workspace-action-contract'
import { searchWorkspaceActions, type WorkspaceActionContext } from '@/videobook/workspace-actions'
import { RichComposerEditor, type ComposerEditorHandle } from './RichComposerEditor'
import { ComposerActionsPanel } from './ComposerActionsPanel'
import { ArtifactThumb } from './ArtifactThumb'
import './CommandComposer.css'
import { applyReadlineEdit } from '@/videobook/readline'
import {
  commandSuggestionCandidates,
  hasExactCommandSuggestion,
} from '@/videobook/command-suggestions'
import { composerInputAfterOutcome } from '@/videobook/command-composer-outcome'
import { readComposerDrafts, saveComposerDrafts } from '@/videobook/composer-draft-storage'
import { captureCommandComposerFocus } from '@/videobook/command-composer-focus'
import {
  commandHistoryPage,
  navigateCommandHistory,
} from '@/videobook/command-history'
import { chatBillingLabel, chatModelDisplayName, type ChatModelOption } from '@/videobook/chat-models'
import { formatRateCompact } from '@/videobook/model-rate'
import {
  mcpCallsRunning,
  type McpCallLog,
  type McpFlash,
} from '@/videobook/mcp-activity'
import {
  composerHistory,
  composerHistoryEpoch,
  composerHistoryGeneration,
  historyAutoCloseHeld,
  historyIdle,
  scheduleHistoryAutoClose,
} from '@/videobook/composer-history'
import { composerActivityStatus, voiceActivityFeedback } from '@/videobook/composer-status'
import {
  handleSpeakPreviewKey,
  isSpeakCommandPreview,
  persistSpeakVoiceId,
  readStoredSpeakVoiceId,
  resolveSpeakVoiceId,
  speakExecuteContext,
  speakVoiceView,
} from '@/videobook/speak-preview'
import { useVoicePreviewPlayer } from '@/videobook/voice-preview-player'
import type { ElevenLabsVoicesState } from '@/videobook/use-elevenlabs-voices'
import { BusyIndicator } from '@/components/videobook/BusyIndicator'
import {
  ComposerDockContext,
  type ComposerDockControls,
} from '@/components/videobook/composer-dock-context'
import {
  ComposerOutcomeContext,
  type ComposerOutcomeSlot,
} from '@/components/videobook/composer-outcome-context'
import { SpeakCommandPreview } from '@/components/videobook/SpeakCommandPreview'
import { VoiceActivity } from './VoiceActivity'
import { ComposerModeSwitch } from './ComposerModeSwitch'
import type { VoiceConversation } from '@/videobook/use-voice-conversation'
import {
  COMPOSER_DOCK_HIDE_LABEL,
  composerDockCloseInPanel,
  composerDockReviewPriority,
  hideComposerDock,
  pauseComposerDockMedia,
} from '@/videobook/composer-dock'
import { chatTurnActive, type ChatExecution, type ChatTurn } from '@/videobook/chat-turns'

export interface ComposerOutcome {
  ok: boolean
  message: string
  nextInput?: string
  selectInput?: boolean
}

interface ComposerNotice {
  message: string
  tone: 'error' | 'info'
  action?: ComposerStatusAction
}

export const COMMAND_COMPOSER_FORM_ID = 'videobook-command-composer-form'

export interface ComposerActionDiscovery {
  key: number
  query: string
  values?: Record<string, unknown>
}

export interface ComposerExecuteContext {
  chat?: ChatExecution
  speakVoiceId?: string
  action?: { id: string; values?: Record<string, unknown> }
}

interface CommandComposerProps {
  chatTurns?: readonly ChatTurn[]
  previewTurnId?: number | null
  connected?: boolean
  onBeginTurn?: (input: string) => ChatExecution
  children?: ReactNode
  commands: ServerCommand[]
  references: ReadonlyMap<string, ComposerReference>
  actions: readonly WorkspaceAction[]
  actionContext: WorkspaceActionContext
  actionDiscovery: ComposerActionDiscovery | null
  actionStatus: { loading: boolean; error: string | null }
  actionsDisabled: boolean
  onOpenActions: () => void
  onCloseActionSearch: (prepared: boolean) => void
  onDismissComposer?: () => void
  dockOpen?: boolean
  onDockOpenChange?: (open: boolean) => void
  contextualContent?: ReactNode
  contextualHasHeader?: boolean
  bookId: string
  callTool: (tool: string, args: Record<string, unknown>, options?: { chat?: ChatExecution }) => Promise<unknown>
  chatModels: readonly ChatModelOption[]
  disabled: boolean
  hidden?: boolean
  modelSelectionDisabled: boolean
  connectionLabel: string
  mcpCalls: McpCallLog
  mcpFlash: McpFlash
  onToggleMcpCall: (id: number) => void
  selectedModel: string
  context?: {
    description: string
    label: string
  } | null
  mentionAssets?: readonly AssetMentionCandidate[]
  inputSession?: string | null
  placeholder?: string
  portalTarget?: Element | null
  pendingInput?: string
  replacePendingInput?: boolean
  notice?: ComposerNotice | null
  // Where execute outcomes and the notice render: the composer's own result
  // strip, or the footer of the confirm sheet passed as children.
  outcomeSlot?: 'composer' | 'sheet'
  onEnsureCatalog: () => Promise<void>
  onDismissNotice?: () => void
  onDismissPanel?: () => void
  onExecute: (
    input: string,
    context?: ComposerExecuteContext,
  ) => Promise<ComposerOutcome>
  onModelChange: (model: string) => void
  onStartVoice?: () => void
  onSendingChange?: (sending: boolean) => void
  onCommandRowHeightChange?: (height: number) => void
  onHeightChange?: (height: number) => void
  voiceCatalog?: ElevenLabsVoicesState
  voice?: VoiceConversation
}

interface CommandSuggestion {
  value: string
  label: string
  description: string
  aliases?: readonly string[]
  type: 'command'
}

type Suggestion = CommandSuggestion | {
  value: string
  label: string
  description: string
  type: 'cell'
  reference: ComposerReference
}

const COMMAND_HISTORY_PAGE_SIZE = 250

export function CommandComposer({
  chatTurns = [],
  previewTurnId = null,
  connected = true,
  onBeginTurn,
  children,
  commands,
  references,
  actions,
  actionContext,
  actionDiscovery,
  actionStatus,
  actionsDisabled,
  onOpenActions,
  onCloseActionSearch,
  onDismissComposer,
  dockOpen,
  onDockOpenChange,
  contextualContent = null,
  contextualHasHeader = false,
  bookId,
  callTool,
  chatModels,
  disabled,
  hidden = false,
  modelSelectionDisabled,
  connectionLabel,
  mcpCalls,
  mcpFlash,
  onToggleMcpCall,
  selectedModel,
  context = null,
  mentionAssets = [],
  inputSession = null,
  placeholder,
  portalTarget = null,
  pendingInput,
  replacePendingInput = false,
  notice,
  outcomeSlot = 'composer',
  onEnsureCatalog,
  onDismissNotice,
  onDismissPanel,
  onExecute,
  onModelChange,
  onStartVoice,
  onSendingChange,
  onCommandRowHeightChange,
  onHeightChange,
  voiceCatalog,
  voice,
}: CommandComposerProps) {
  const [inputDrafts, setInputDrafts] = useState(readComposerDrafts)
  const [input, setInput] = useState(() => pendingInput ?? inputDrafts.get(inputSession) ?? '')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [dismissed, setDismissed] = useState(
    () => pendingInput !== undefined && !isSpeakCommandPreview(pendingInput),
  )
  const [selectedVoiceId, setSelectedVoiceId] = useState(
    () => readStoredSpeakVoiceId() ?? '',
  )
  const [voiceCategory, setVoiceCategory] = useState('')
  const previewPlayer = useVoicePreviewPlayer()
  const [sending, setSending] = useState(false)
  const draftVersionRef = useRef(0)
  const sendingRef = useRef(false)
  const [activityDetailsOpen, setActivityDetailsOpen] = useState(false)
  const [outcome, setOutcome] = useState<ComposerOutcome | null>(null)
  const [renderedPendingInput, setRenderedPendingInput] = useState(pendingInput)
  const [voiceReviewDraft, setVoiceReviewDraft] = useState(false)
  const [renderedInputSession, setRenderedInputSession] = useState(inputSession)
  const inputRef = useRef<ComposerEditorHandle>(null)
  const composerRootRef = useRef<HTMLElement | null>(null)
  const commandRowRef = useRef<HTMLFormElement | null>(null)
  const [reviewHeight, setReviewHeight] = useState<number | null>(null)

  useLayoutEffect(() => {
    const row = commandRowRef.current
    const root = composerRootRef.current
    if (hidden || portalTarget || !row || !root || (!onCommandRowHeightChange && !onHeightChange)) return
    const sync = () => {
      const style = getComputedStyle(root)
      onCommandRowHeightChange?.(row.getBoundingClientRect().height
        + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth))
      onHeightChange?.(root.getBoundingClientRect().height)
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(row)
    observer.observe(root)
    return () => observer.disconnect()
  }, [hidden, onCommandRowHeightChange, onHeightChange, portalTarget])
  const [uncontrolledDockOpen, setUncontrolledDockOpen] = useState(false)
  const dockRequestedOpen = dockOpen ?? uncontrolledDockOpen
  const dockWasOpenRef = useRef(dockRequestedOpen)
  const setDockOpen = (open: boolean) => {
    if (dockOpen === undefined) setUncontrolledDockOpen(open)
    onDockOpenChange?.(open)
  }
  const [editorSessions] = useState(() => new Map<string, EditorState>())
  const [selection, setSelection] = useState<ComposerSelection>({ start: input.length, end: input.length })
  const [actionQuery, setActionQuery] = useState(actionDiscovery?.query ?? '')
  const [actionGroup, setActionGroup] = useState('')
  const [renderedActionKey, setRenderedActionKey] = useState(actionDiscovery?.key)
  const [preparedAction, setPreparedAction] = useState<{ action: WorkspaceAction; values?: Record<string, unknown> } | null>(null)
  const suggestionId = useId()
  const historyCaptionId = useId()
  const inputSessionRef = useRef(inputSession)
  const killBufferRef = useRef('')
  const historyRef = useRef<string[]>([])
  const historyCursorRef = useRef(-1)
  const historyDraftRef = useRef('')
  const loadedHistoryProjectRef = useRef('')
  const latestVoiceTurn = voice?.captions.filter(caption => caption.role === 'user' && caption.final).at(-1)?.id
  const loadedCatalogProjectRef = useRef<string | null>(null)
  const composingRef = useRef(false)
  const historyLoadRef = useRef<{
    bookId: string
    promise: Promise<void>
  } | null>(null)
  const successTimerRef = useRef(0)
  const [historyOpen, setHistoryOpen] = useState(true)
  const [voiceStartHistoryEpoch, setVoiceStartHistoryEpoch] = useState(0)
  const historyRows = useMemo(
    () => composerHistory(voice?.captions ?? [], mcpCalls, chatTurns),
    [chatTurns, mcpCalls, voice?.captions],
  )
  const historyEpoch = composerHistoryEpoch(historyRows)
  const historyGeneration = composerHistoryGeneration(historyRows)
  const voiceFeedback = voiceActivityFeedback(voice)
  const noticeForLog = outcomeSlot === 'composer' && notice
    && !chatTurns.some(turn => turn.reply === notice.message) ? notice : null
  const outcomeForLog = outcomeSlot === 'composer' && outcome
    && outcome.message !== notice?.message ? outcome : null
  const feedbackPresent = Boolean(voiceFeedback || noticeForLog || outcomeForLog)
  const feedbackKey = JSON.stringify([voiceFeedback, noticeForLog, outcomeForLog])
  const activity = composerActivityStatus({
    sending,
    mcpRunning: mcpCallsRunning(mcpCalls),
    voicePhase: voice?.phase,
    voiceMessage: voice?.message,
    retrying: voice?.retrying,
    pendingReview: voice?.pendingReview,
  })
  const transmitting = activity.busy && activity.kind !== 'connecting' && activity.kind !== 'permission'
  const mcpSucceeded = !transmitting && mcpFlash === 'success'
  const mcpFailed = !transmitting && mcpFlash === 'error'
  const historyHeld = historyAutoCloseHeld({
    runningCalls: mcpCallsRunning(mcpCalls),
    voicePhase: voice?.phase,
  }) || mcpCalls.calls.some((call) => call.expanded) || chatTurns.some(chatTurnActive) || activityDetailsOpen
    || Boolean(voiceFeedback?.error || voiceFeedback?.playbackBlocked)
    || noticeForLog?.tone === 'error' || outcomeForLog?.ok === false
  const lastHistoryEpochRef = useRef(historyEpoch)
  const lastFeedbackKeyRef = useRef(feedbackKey)

  useLayoutEffect(() => {
    inputSessionRef.current = inputSession
  }, [inputSession])

  useEffect(() => {
    saveComposerDrafts(inputDrafts, inputSession, input === pendingInput ? '' : input)
  }, [input, inputDrafts, inputSession, pendingInput])

  useEffect(() => {
    if (historyEpoch > lastHistoryEpochRef.current
      || (feedbackPresent && feedbackKey !== lastFeedbackKeyRef.current)) setHistoryOpen(true)
    lastHistoryEpochRef.current = historyEpoch
    lastFeedbackKeyRef.current = feedbackKey
  }, [feedbackKey, feedbackPresent, historyEpoch])

  useEffect(() => scheduleHistoryAutoClose({
    open: historyOpen,
    held: historyHeld,
    onClose: () => setHistoryOpen(false),
  }), [historyOpen, historyHeld, historyGeneration, feedbackKey])

  useLayoutEffect(() => { if (latestVoiceTurn) loadedHistoryProjectRef.current = '' }, [latestVoiceTurn])

  useEffect(() => {
    window.clearTimeout(successTimerRef.current)
  }, [inputSession])

  if (inputSession !== renderedInputSession) {
    const nextDrafts = new Map(inputDrafts)
    nextDrafts.set(renderedInputSession, input === renderedPendingInput ? '' : input)
    setInputDrafts(nextDrafts)
    setRenderedInputSession(inputSession)
    setRenderedPendingInput(pendingInput)
    setVoiceReviewDraft(false)
    setInput(pendingInput ?? nextDrafts.get(inputSession) ?? '')
    setOutcome(null)
    setPreparedAction(null)
    setDismissed(pendingInput !== undefined && !isSpeakCommandPreview(pendingInput))
  } else if (pendingInput !== renderedPendingInput) {
    const replaceDraft = replacePendingInput || !input.trim() || input === renderedPendingInput
    setRenderedPendingInput(pendingInput)
    if (voice?.pendingReview || voiceReviewDraft) {
      setVoiceReviewDraft(pendingInput !== undefined)
    } else if (replaceDraft) setInput(pendingInput ?? '')
    setDismissed(pendingInput !== undefined && !isSpeakCommandPreview(pendingInput))
  }

  if (actionDiscovery?.key !== renderedActionKey) {
    setRenderedActionKey(actionDiscovery?.key)
    setActionQuery(actionDiscovery?.query ?? '')
    setActionGroup('')
    setSelectedIndex(0)
  }

  const speakPreviewOpen = !actionDiscovery && !context && !dismissed && isSpeakCommandPreview(input)
  const voiceStatusOnly = voice?.active
    && !contextualContent
    && !children
    && !notice
    && !outcome
    && !actionDiscovery
    && !speakPreviewOpen
    && historyEpoch <= voiceStartHistoryEpoch
    && !(historyOpen && historyRows.length > 0)
    && !voice.playbackBlocked
    && !feedbackPresent
  const dockIsOpen = dockRequestedOpen && !voiceStatusOnly
  const catalogVoices = voiceCatalog?.voices ?? []
  const activeVoiceId = resolveSpeakVoiceId(catalogVoices, selectedVoiceId)
  const voiceView = speakVoiceView(catalogVoices, voiceCategory)
  const stopPreview = previewPlayer.stop

  useEffect(() => {
    if (!speakPreviewOpen) stopPreview()
  }, [speakPreviewOpen, stopPreview])

  const ensureVoiceCatalog = () => {
    if (!voiceCatalog) return
    void voiceCatalog.ensureLoaded().catch(() => undefined)
  }

  const ensureVoicesForInput = (value: string) => {
    if (!context && isSpeakCommandPreview(value)) ensureVoiceCatalog()
  }

  const refreshVoiceCatalog = () => {
    if (!voiceCatalog) return
    void voiceCatalog.refresh().catch(() => undefined)
  }

  const focusInput = (select = false) => {
    captureCommandComposerFocus(
      () => inputRef.current?.element() ?? null,
      () => { if (select) inputRef.current?.select() },
    )()
  }

  const hideDock = () => {
    setDismissed(true)
    if (actionDiscovery) onCloseActionSearch(false)
    hideComposerDock({
      setOpen: setDockOpen,
      stopVoice: voice?.stop,
      pauseMedia: () => pauseComposerDockMedia(composerRootRef.current),
    })
    focusInput()
  }

  const switchToText = Boolean(voice?.active) && !actionDiscovery && !input.trim()

  const toggleVoice = () => {
    if (!voice) return
    if (voice.active) {
      voice.stop()
      focusInput()
      return
    }
    if (voice.disabled || sending) return
    previewPlayer.stop()
    pauseComposerDockMedia(composerRootRef.current)
    setInput('')
    setSelection({ start: 0, end: 0 })
    setVoiceReviewDraft(false)
    setPreparedAction(null)
    setOutcome(null)
    setDismissed(true)
    setHistoryOpen(false)
    setVoiceStartHistoryEpoch(historyEpoch)
    historyCursorRef.current = -1
    historyDraftRef.current = ''
    if (actionDiscovery) onCloseActionSearch(false)
    onDismissNotice?.()
    onStartVoice?.()
    setDockOpen(true)
    voice.toggle()
    focusInput()
  }

  useEffect(() => {
    const wasOpen = dockWasOpenRef.current
    dockWasOpenRef.current = dockRequestedOpen
    if (!wasOpen || dockRequestedOpen) return
    previewPlayer.stop()
    voice?.stop()
    pauseComposerDockMedia(composerRootRef.current)
  }, [dockRequestedOpen, previewPlayer, voice])

  const outcomeSlotValue = useMemo<ComposerOutcomeSlot>(() => ({
    outcome,
    notice: notice ?? null,
    dismissOutcome: () => setOutcome(null),
    dismissNotice: () => onDismissNotice?.(),
  }), [notice, onDismissNotice, outcome])

  const suggestions = useMemo<Suggestion[]>(() => {
    if (actionDiscovery || dismissed || isSpeakCommandPreview(input)) return []
    if (pendingInput && /^\/(?:apply|cancel)(?:\s|$)/iu.test(input)) return []
    const commandMatch = input.match(/^\/([\w-]*)$/)
    if (commandMatch && !context) {
      const filter = commandMatch[1].toLowerCase()
      return commandSuggestionCandidates(commands, filter)
        .map((command) => ({
          value: `${command.command} `,
          label: command.command,
          description: command.description,
          aliases: command.aliases,
          type: 'command',
        }))
    }
    const allowed = context ? new Set(mentionAssets.map(asset => asset.artifactId)) : undefined
    return composerReferenceSuggestions(references, input, selection.start, selection.end, allowed).map(reference => ({
      value: reference.token,
      label: reference.token,
      description: composerReferenceDescription(reference),
      type: 'cell',
      reference,
    }))
  }, [actionDiscovery, commands, context, dismissed, input, mentionAssets, pendingInput, references, selection])

  const actionMatches = useMemo(() => searchWorkspaceActions(actions, actionQuery)
    .filter(action => !actionGroup || action.group === actionGroup), [actionGroup, actionQuery, actions])
  const actionGroups = useMemo(() => [...new Set(actions.map(action => action.group))].sort(), [actions])
  const activeActionIndex = Math.min(selectedIndex, Math.max(0, actionMatches.length - 1))
  const actionListId = `${suggestionId}-actions`
  const preparedCommandMatches = preparedAction?.action.command === input.trim().split(/\s/u)[0]
  const inputDisabled = preparedCommandMatches && preparedAction?.action.scope === 'global' ? actionsDisabled : disabled

  useLayoutEffect(() => {
    if (!actionDiscovery) return
    captureCommandComposerFocus(() => inputRef.current?.element() ?? null)()
  }, [actionDiscovery, portalTarget])

  const showOutcome = (next: ComposerOutcome) => {
    window.clearTimeout(successTimerRef.current)
    setOutcome(next)
    if (next.ok) {
      successTimerRef.current = window.setTimeout(() => setOutcome(null), 3200)
    }
  }

  const loadHistory = async (targetBookId: string): Promise<string[]> => {
    const newestFirst: string[] = []
    let offset = 0
    while (true) {
      const result = await callTool('list_prompt_history', {
        book_id: targetBookId,
        surface: 'chat',
        limit: COMMAND_HISTORY_PAGE_SIZE,
        offset,
      })
      const page = commandHistoryPage(result)
      newestFirst.push(...page.values)
      if (!page.hasMore) return newestFirst.reverse()
      const nextOffset = page.offset + page.values.length
      if (nextOffset <= offset) {
        throw new Error('Prompt history pagination did not advance')
      }
      offset = nextOffset
    }
  }

  const ensureHistory = async (): Promise<void> => {
    const targetBookId = bookId
    if (!targetBookId) return
    const activeLoad = historyLoadRef.current
    if (activeLoad?.bookId === targetBookId) {
      await activeLoad.promise
      return
    }
    if (loadedHistoryProjectRef.current === targetBookId) return
    loadedHistoryProjectRef.current = targetBookId
    historyRef.current = []
    historyCursorRef.current = -1
    historyDraftRef.current = ''
    const promise = (async () => {
      try {
        const history = await loadHistory(targetBookId)
        if (loadedHistoryProjectRef.current === targetBookId) {
          historyRef.current = history
        }
      } catch {
        if (loadedHistoryProjectRef.current === targetBookId) {
          loadedHistoryProjectRef.current = ''
        }
      }
    })()
    historyLoadRef.current = { bookId: targetBookId, promise }
    await promise
    if (historyLoadRef.current?.promise === promise) {
      historyLoadRef.current = null
    }
  }

  const focusAndLoad = () => {
    if (!context) {
      if (loadedCatalogProjectRef.current !== bookId) {
        loadedCatalogProjectRef.current = bookId
        void onEnsureCatalog().catch(() => {
          if (loadedCatalogProjectRef.current === bookId) loadedCatalogProjectRef.current = null
        })
      }
      void ensureHistory()
    }
    if (speakPreviewOpen) ensureVoiceCatalog()
  }

  const recordHistory = async (message: string, chat?: ChatExecution) => {
    historyRef.current = [...historyRef.current, message]
    historyCursorRef.current = -1
    if (!bookId) return
    await callTool('record_prompt', {
      book_id: bookId,
      surface: 'chat',
      prompt: message,
      params: { model: selectedModel },
    }, { chat }).catch(() => undefined)
  }

  const execute = async (reviewCommand?: string) => {
    const preserveDraft = reviewCommand !== undefined
    const message = (reviewCommand ?? input).trim()
    if (!message || sendingRef.current || inputDisabled || actionDiscovery || composingRef.current) return
    setDockOpen(true)
    if (!preserveDraft) setVoiceReviewDraft(false)
    const chosenAction = preparedAction?.action.command === message.split(/\s/u)[0] ? preparedAction : null
    const executionSession = inputSession
    const chat = onBeginTurn?.(message)
    const inScope = () => chat ? chat.isInScope() : inputSessionRef.current === executionSession
    const draftVersion = draftVersionRef.current
    const untouchedDraft = () => draftVersionRef.current === draftVersion && inputSessionRef.current === executionSession
    sendingRef.current = true
    setSending(true)
    setHistoryOpen(true)
    setOutcome(null)
    if (!preserveDraft) setInput('')
    setDismissed(true)
    onSendingChange?.(true)
    let settled = false
    let selectInput = false
    const restoreFocus = captureCommandComposerFocus(
      () => inputRef.current?.element() ?? null,
      () => { if (selectInput) inputRef.current?.select() },
    )
    try {
      if (!context || chosenAction) {
        await ensureHistory()
        if (!inScope()) return
        await recordHistory(message, chat)
      }
      if (!inScope()) return
      const loadedVoiceCatalog = !context && isSpeakCommandPreview(message)
        ? await voiceCatalog?.ensureLoaded()
        : null
      if (!inScope()) return
      const voiceId = resolveSpeakVoiceId(
        loadedVoiceCatalog?.voices ?? catalogVoices,
        selectedVoiceId,
      )
      const voiceContext = speakExecuteContext(message, voiceId)
      if (voiceContext?.speakVoiceId) persistSpeakVoiceId(voiceContext.speakVoiceId)
      const nextOutcome = await onExecute(message, {
        chat,
        ...voiceContext,
        ...(chosenAction ? { action: { id: chosenAction.action.id, values: chosenAction.values } } : {}),
      })
      settled = true
      if (!inScope() || (chat && !chat.isCurrent())) return
      setPreparedAction(null)
      if (!chat || (!nextOutcome.ok && outcomeSlot === 'sheet')) showOutcome(nextOutcome)
      const inputDecision = composerInputAfterOutcome(nextOutcome, pendingInput)
      if (inputDecision && !preserveDraft && untouchedDraft()) {
        setInput(inputDecision.value)
        setDismissed(!isSpeakCommandPreview(inputDecision.value))
        ensureVoicesForInput(inputDecision.value)
        selectInput = inputDecision.select
      }
    } catch (error) {
      const failure = {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
      chat?.finish(failure)
      settled = true
      if (!inScope()) return
      if (!chat) showOutcome(failure)
      if (pendingInput !== undefined && !preserveDraft && untouchedDraft()) {
        setInput(pendingInput)
        setDismissed(true)
        selectInput = true
      }
    } finally {
      if (!settled) chat?.finish({ ok: true, status: 'cancelled', message: 'Workspace changed before the command was sent.' })
      sendingRef.current = false
      setSending(false)
      onSendingChange?.(false)
      if (inScope() && (!chat || chat.isCurrent())) restoreFocus()
    }
  }

  const acceptSuggestion = (suggestion: Suggestion) => {
    if (suggestion.type === 'command') {
      inputRef.current?.replace(suggestion.value)
      setDismissed(!isSpeakCommandPreview(suggestion.value))
      ensureVoicesForInput(suggestion.value)
    } else {
      const current = inputRef.current?.selection() ?? selection
      const replacement = replaceComposerMention(input, suggestion.value, current.start, current.end)
      if (!replacement) return
      inputRef.current?.replace(replacement.value, { start: replacement.caret, end: replacement.caret })
      setDismissed(true)
    }
    historyCursorRef.current = -1
    focusInput()
  }

  const acceptAction = (action: WorkspaceAction) => {
    setPreparedAction({ action, values: actionDiscovery?.values })
    setInput(`${action.command} `)
    setDismissed(true)
    setSelectedIndex(0)
    onCloseActionSearch(true)
    focusInput()
  }

  const closeActionSearch = () => {
    onCloseActionSearch(false)
    if (!onDismissComposer) focusInput()
  }

  const selectVoice = (voiceId: string) => {
    setSelectedVoiceId(voiceId)
    persistSpeakVoiceId(voiceId)
    if (previewPlayer.playingVoiceId && previewPlayer.playingVoiceId !== voiceId) {
      previewPlayer.stop()
    }
  }

  const chooseVoiceCategory = (category: string) => {
    setVoiceCategory(category)
    const shown = speakVoiceView(catalogVoices, category).voices
    if (shown[0] && !shown.some((entry) => entry.voiceId === activeVoiceId)) selectVoice(shown[0].voiceId)
  }

  const closeSpeakPreview = () => {
    previewPlayer.stop()
    setDismissed(true)
    focusInput()
  }

  const toggleSelectedPreview = () => {
    const voice = catalogVoices.find((entry) => entry.voiceId === activeVoiceId)
    if (!voice?.previewUrl) return
    previewPlayer.toggle(voice.voiceId, voice.previewUrl)
  }

  const navigateHistory = async (direction: -1 | 1) => {
    const session = inputSession
    await ensureHistory()
    if (session !== inputSessionRef.current) return
    const next = navigateCommandHistory({
      values: historyRef.current,
      cursor: historyCursorRef.current,
      draft: historyDraftRef.current,
      current: input,
      direction,
    })
    if (!next) return
    historyCursorRef.current = next.cursor
    historyDraftRef.current = next.draft
    setInput(next.value)
    setDismissed(true)
    ensureVoicesForInput(next.value)
  }

  const applyInputReadline = (event: KeyboardEvent, value = input) => {
    const current = inputRef.current?.selection() ?? selection
    const edit = applyReadlineEdit({
      value,
      selectionStart: current.start,
      selectionEnd: current.end,
      key: event.key,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      yankText: killBufferRef.current,
      multiline: false,
    })
    if (!edit) return false
    event.preventDefault()
    if (edit.value === value) inputRef.current?.setSelection({ start: edit.selectionStart, end: edit.selectionEnd })
    else inputRef.current?.replace(edit.value, { start: edit.selectionStart, end: edit.selectionEnd })
    ensureVoicesForInput(edit.value)
    if (edit.killedText !== undefined) killBufferRef.current = edit.killedText
    return true
  }

  const handleInputKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      const popover = document.querySelector<HTMLElement>('.mcp-call-popover:popover-open')
      if (popover) {
        event.preventDefault()
        event.stopPropagation()
        popover.hidePopover()
        return
      }
    }

    if (composingRef.current || event.isComposing || event.keyCode === 229) {
      if (event.key === 'Enter') event.preventDefault()
      return
    }
    if (actionDiscovery) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeActionSearch()
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault()
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? actionMatches.length - 1
          : (activeActionIndex + (event.key === 'ArrowDown' ? 1 : -1) + actionMatches.length) % Math.max(1, actionMatches.length)
        setSelectedIndex(Math.max(0, next))
        document.getElementById(`${actionListId}-option-${next}`)?.scrollIntoView({ block: 'nearest' })
      } else if ((event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) && actionMatches[activeActionIndex]) {
        event.preventDefault()
        acceptAction(actionMatches[activeActionIndex]!)
      } else applyInputReadline(event, actionQuery)
      return
    }
    if (speakPreviewOpen) {
      const action = handleSpeakPreviewKey(event, voiceView.voices, activeVoiceId)
      if (action.type !== 'ignore') event.preventDefault()
      if (action.type === 'select') {
        selectVoice(action.voiceId)
        return
      }
      if (action.type === 'toggle') {
        toggleSelectedPreview()
        return
      }
      if (action.type === 'dismiss') {
        previewPlayer.stop()
        setDismissed(true)
        return
      }
    }
    if (suggestions.length > 0) {
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault()
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? suggestions.length - 1
          : (selectedIndex + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length
        setSelectedIndex(next)
        document.getElementById(`${suggestionId}-option-${next}`)?.scrollIntoView({ block: 'nearest' })
        return
      }
      if (event.key === 'Tab' && !event.shiftKey) {
        event.preventDefault()
        acceptSuggestion(suggestions[Math.min(selectedIndex, suggestions.length - 1)]!)
        return
      }
      if (event.key === 'Enter') {
        const exact = hasExactCommandSuggestion(input, suggestions)
        if (!exact) {
          event.preventDefault()
          acceptSuggestion(suggestions[Math.min(selectedIndex, suggestions.length - 1)]!)
          return
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDismissed(true)
        return
      }
    }
    if (event.key === 'Escape' && dockIsOpen && historyVisible && historyOpen && !historyIdle(voice?.phase, historyRows.length, Boolean(voice))) {
      event.preventDefault()
      setHistoryOpen(false)
      return
    }
    if (event.key === 'Escape' && (onDismissPanel || onDismissComposer)) {
      event.preventDefault()
      if (onDismissPanel) onDismissPanel()
      else onDismissComposer?.()
      return
    }
    if (!context && event.ctrlKey && event.key.toLowerCase() === 'p') {
      event.preventDefault()
      void navigateHistory(-1)
      return
    }
    if (!context && event.ctrlKey && event.key.toLowerCase() === 'n') {
      event.preventDefault()
      void navigateHistory(1)
      return
    }
    if (!context && event.key === 'ArrowUp') {
      event.preventDefault()
      void navigateHistory(-1)
      return
    }
    if (!context && event.key === 'ArrowDown') {
      event.preventDefault()
      void navigateHistory(1)
      return
    }
    if (applyInputReadline(event)) return
    if (event.key === 'Enter') {
      event.preventDefault()
      void execute()
    }
  }

  const reviewPriority = composerDockReviewPriority(Boolean(children))
  const latestTurn = chatTurns.at(-1)
  const currentPreview = latestTurn !== undefined && latestTurn.id === previewTurnId
  const historyVisible = !contextualContent || reviewPriority || currentPreview
  const logVisible = historyVisible || feedbackPresent
  const visibleHistoryRows = !historyVisible ? []
    : contextualContent && !reviewPriority && currentPreview
      ? historyRows.filter(row => row.kind === 'caption' && row.turn?.id === latestTurn.id)
      : historyRows
  /* The row above the dock body is the dock's own header, so it stands down
     whenever a contextual panel draws one of its own for the close to sit in. */
  const closeOwner = {
    dockOpen: dockIsOpen,
    panelHasHeader: contextualHasHeader,
    reviewPriority,
  }
  const closeInPanel = composerDockCloseInPanel(closeOwner)
  const chatHeaderVisible = dockIsOpen && !closeInPanel && !reviewPriority && !actionDiscovery
  const selectedChatModelOption = chatModels.find(model => model.id === selectedModel) ?? null
  const chatTitle = selectedChatModelOption ? chatModelDisplayName(selectedChatModelOption) : null
  const chatHeadRate = selectedChatModelOption ? formatRateCompact(selectedChatModelOption.rate, selectedChatModelOption.billing) : null
  useDockEscape({
    enabled: closeInPanel,
    scopeSelector: '.command-composer-contextual',
    onEscape: hideDock,
  })
  const historyChrome: ComposerHistoryChromeValue = {
    captionId: historyCaptionId,
  }
  const dockControls: ComposerDockControls = {
    hide: hideDock,
    hideLabel: COMPOSER_DOCK_HIDE_LABEL,
  }
  const logFeedback = feedbackPresent ? (
    <>
      {noticeForLog && (
        <ComposerStatusLine
          action={noticeForLog.action}
          message={noticeForLog.message}
          tone={noticeForLog.tone}
          dismissLabel="Dismiss notice"
          onDismiss={onDismissNotice}
        />
      )}
      {outcomeForLog && (
        <ComposerStatusLine
          message={outcomeForLog.message}
          tone={outcomeForLog.ok ? 'info' : 'error'}
          dismissLabel="Dismiss error"
          onDismiss={outcomeForLog.ok ? undefined : () => setOutcome(null)}
        />
      )}
      {voiceFeedback && voice && (
        <VoiceActivity feedback={voiceFeedback} onResumePlayback={voice.resumePlayback} />
      )}
    </>
  ) : null

  const composer = (
    <ComposerOutcomeContext.Provider value={outcomeSlotValue}>
    <ComposerDockContext.Provider value={dockControls}>
    <ComposerHistoryChromeContext.Provider value={historyChrome}>
    <section
      ref={composerRootRef}
      className="command-composer"
      data-composer-focus="return"
      data-dock-open={dockIsOpen ? 'true' : 'false'}
      data-resizable-review={reviewPriority && dockIsOpen ? 'true' : undefined}
      style={reviewHeight === null ? undefined : { '--composer-review-height': `${reviewHeight}px` } as CSSProperties}
      data-voice-phase={voice?.phase}
      hidden={hidden}
      onKeyDown={event => {
        if (!actionDiscovery || event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        closeActionSearch()
      }}
    >
      {reviewPriority && dockIsOpen && (
        <PaneResizeHandle
          label="Resize review pane"
          targetSelector=".command-composer"
          edge="top"
          minimum={280}
          onResize={setReviewHeight}
        />
      )}
      {chatHeaderVisible && (
        <DockHeader
          className="command-composer-chat-head"
          icon={MessageSquare}
          tone="neutral"
          kind="CHAT"
          title={chatTitle}
          extras={selectedChatModelOption ? (
            <span className="composer-chat-head-meta">
              <span>{selectedChatModelOption.providerLabel}</span>
              <span className={`composer-engine-billing composer-engine-billing-${selectedChatModelOption.billing}`}>
                {chatBillingLabel(selectedChatModelOption.billing)}
              </span>
              {chatHeadRate && <span className="composer-chat-head-rate">{chatHeadRate}</span>}
            </span>
          ) : null}
          close={(
            <DockClose
              label={COMPOSER_DOCK_HIDE_LABEL}
              hidesDock
              shortcut={false}
              onClick={hideDock}
            />
          )}
        />
      )}
      <div
        className="command-composer-dock-body"
        hidden={!dockIsOpen}
        inert={!dockIsOpen ? true : undefined}
      >
      {contextualContent && (
        <div
          className="command-composer-contextual"
          hidden={reviewPriority}
          inert={reviewPriority ? true : undefined}
        >
          {contextualContent}
        </div>
      )}
      {!hidden && !context && children}

      {actionDiscovery && <ComposerActionsPanel
        actions={actionMatches} groups={actionGroups} group={actionGroup} query={actionQuery} context={actionContext}
        loading={actionStatus.loading} error={actionStatus.error} listId={actionListId} selectedIndex={activeActionIndex}
        onGroupChange={group => { setActionGroup(group); setSelectedIndex(0); focusInput() }}
        onClose={closeActionSearch} onSelect={acceptAction} />}

      {!hidden && logVisible && (
        <ComposerHistory
          rows={visibleHistoryRows}
          connected={connected}
          assistantName={chatTitle}
          onDetailsChange={setActivityDetailsOpen}
          phase={voice?.phase}
          voicePresent={Boolean(voice)}
          open={historyOpen && dockIsOpen}
          onToggleCall={onToggleMcpCall}
        >
          {logFeedback}
        </ComposerHistory>
      )}
      </div>

      {speakPreviewOpen && (
        <SpeakCommandPreview
          voices={catalogVoices}
          category={voiceView.category}
          selectedVoiceId={activeVoiceId}
          playingVoiceId={previewPlayer.playingVoiceId}
          warning={voiceCatalog?.warning ?? null}
          loading={voiceCatalog?.loading ?? false}
          error={voiceCatalog?.error ?? null}
          speakDisabled={inputDisabled || sending || !input.trim()}
          onCategoryChange={chooseVoiceCategory}
          onSelect={selectVoice}
          onTogglePreview={(voiceId, previewUrl) => { voice?.stop(); previewPlayer.toggle(voiceId, previewUrl) }}
          onRefresh={refreshVoiceCatalog}
          onSpeak={() => { void execute() }}
          onClose={closeSpeakPreview}
        />
      )}

      <form
        ref={commandRowRef}
        id={COMMAND_COMPOSER_FORM_ID}
        className={`command-line-shell ${transmitting ? 'command-line-shell-transmitting' : ''} ${mcpSucceeded ? 'command-line-shell-success' : ''} ${mcpFailed ? 'command-line-shell-error' : ''}`}
        aria-busy={transmitting}
        onSubmit={(event) => {
          event.preventDefault()
          if (actionDiscovery && actionMatches[activeActionIndex]) acceptAction(actionMatches[activeActionIndex]!)
          else {
            const submitter = (event.nativeEvent as SubmitEvent).submitter
            const reviewSubmit = submitter?.getAttribute('form') === COMMAND_COMPOSER_FORM_ID || (!submitter && document.activeElement?.closest('.confirm-sheet'))
            const reviewing = pendingInput !== undefined && reviewSubmit
              && !/^\/apply(?:\s|$)/iu.test(input)
            void execute(reviewing ? pendingInput : undefined)
          }
        }}
      >
        {!speakPreviewOpen && suggestions.length > 0 && (
          <div className="command-suggestions" id={`${suggestionId}-list`} role="listbox" aria-label="Command suggestions">
            {suggestions.map((suggestion, index) => (
              <button
                type="button"
                role="option"
                id={`${suggestionId}-option-${index}`}
                aria-selected={index === selectedIndex}
                key={`${suggestion.type}:${suggestion.label}`}
                className={`${index === selectedIndex ? 'active ' : ''}${suggestion.type === 'cell' ? 'composer-reference-suggestion' : 'command-command-suggestion'}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => acceptSuggestion(suggestion)}
              >
                {suggestion.type === 'cell' ? <>
                  <ArtifactThumb asset={suggestion.reference.asset} kindHint={suggestion.reference.type} />
                  <span className="composer-reference-copy"><strong>{suggestion.label}</strong>
                    {suggestion.reference.label && <span>{suggestion.reference.label}</span>}
                    <small>{suggestion.description}</small></span>
                </> : <><strong>{suggestion.label}</strong><span>{suggestion.description}</span></>}
              </button>
            ))}
          </div>
        )}
        <div className="command-actions-controls">
          <button type="button" className="command-actions-toggle dock-icon-button" aria-label="Open actions" aria-expanded={Boolean(actionDiscovery)}
            data-workspace-action-surface="button" aria-keyshortcuts="Control+Shift+K Meta+Shift+K"
            disabled={actionsDisabled || sending} onClick={actionDiscovery ? closeActionSearch : onOpenActions}>
            <ListFilter aria-hidden="true" />
          </button>

        </div>
        <RichComposerEditor
          ref={inputRef}
          value={actionDiscovery ? actionQuery : input}
          session={`${inputSession ?? 'chat'}:${actionDiscovery ? `actions-${actionDiscovery.key}` : 'draft'}`}
          sessions={editorSessions}
          references={references}
          disabled={actionDiscovery ? actionsDisabled : inputDisabled}
          rich={!actionDiscovery}
          placeholder={actionDiscovery ? 'Search actions by name, operation or alias…' : disabled
            ? connectionLabel : placeholder ?? 'Type a message or /command…'}
          expanded={Boolean(actionDiscovery) || (!speakPreviewOpen && suggestions.length > 0)}
          controls={actionDiscovery ? actionListId : !speakPreviewOpen && suggestions.length > 0 ? `${suggestionId}-list` : undefined}
          activeDescendant={actionDiscovery && actionMatches[activeActionIndex] ? `${actionListId}-option-${activeActionIndex}`
            : !speakPreviewOpen && suggestions[selectedIndex] ? `${suggestionId}-option-${selectedIndex}` : undefined}
          onFocus={focusAndLoad}
          onCompositionChange={composing => { composingRef.current = composing }}
          onSelectionChange={setSelection}
          onChange={(value, nextSelection) => {
            setSelection(nextSelection)
            setSelectedIndex(0)
            if (actionDiscovery) { setActionQuery(value); return }
            draftVersionRef.current += 1
            setInput(value)
            setDismissed(false)
            historyCursorRef.current = -1
            ensureVoicesForInput(value)
          }}
          onKeyDown={handleInputKey}
        />
        {/* The phone and the send button each carry their engine's menu:
            ComposerModeSwitch owns the whole cluster, so this row has one
            control per job. */}
        <ComposerModeSwitch
          chatModels={chatModels}
          selectedModel={selectedModel}
          modelSelectionDisabled={modelSelectionDisabled}
          sending={sending}
          context={context}
          voice={voice}
          onModelChange={onModelChange}
          onToggleVoice={toggleVoice}
          sendButton={
            <button
              type={switchToText ? 'button' : 'submit'}
              className="command-send"
              data-switch-to-text={switchToText || undefined}
              disabled={switchToText ? false : actionDiscovery ? actionsDisabled || actionMatches.length === 0 || actionStatus.loading : inputDisabled || sending || !input.trim()}
              aria-label={switchToText ? 'Switch to text' : actionDiscovery ? 'Prepare action' : 'Send command'}
              title={switchToText ? 'Hang up and type instead' : undefined}
              onClick={switchToText ? toggleVoice : undefined}
            >
              {sending ? <BusyIndicator size={14} /> : <MessageSquareText size={17} />}
            </button>
          }
        />
        {transmitting && <span className="command-transmit-scan" aria-hidden="true" />}
      </form>
    </section>
    </ComposerHistoryChromeContext.Provider>
    </ComposerDockContext.Provider>
    </ComposerOutcomeContext.Provider>
  )

  return portalTarget ? createPortal(composer, portalTarget) : composer
}
