import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { Check, ChevronDown, Phone, WandSparkles } from 'lucide-react'
import {
  chatBillingLabel,
  chatModelDisplayName,
  chatProviderShortLabel,
  type ChatBilling,
  type ChatModelOption,
} from '@/videobook/chat-models'
import { formatRateDetail } from '@/videobook/model-rate'
import type { VoiceConversation } from '@/videobook/use-voice-conversation'
import type { VoicePhase } from '../../../server/src/voice-contract'
import { composerActivityStatus } from '@/videobook/composer-status'
import { usePhoneRing } from '@/videobook/use-phone-ring'
import {
  chatModelMenu,
  combineEngineMenus,
  engineMenuInitialIndex,
  engineMenuItems,
  engineMenuStep,
  speechMenu,
  voiceModeLabel,
  type EngineMenuChoice,
  type EngineMenuGroup,
} from '@/videobook/composer-engine-menu'
import { useConfirmSheetCompact } from './confirm/useConfirmSheetChrome'
import './ComposerModeSwitch.css'

// Two split buttons on the actions button's 32px tier. The voice half is a
// phone: click it and it rings over line static while the call connects, stays
// lit while you are on the line, and turns over into a hang-up on hover. Its
// chevron picks the speech provider. The text half is the send button joined to
// the chat model's menu, so the assistant you are typing to is named where you
// send to it.

export interface ComposerModeSwitchProps {
  chatModels: readonly ChatModelOption[]
  selectedModel: string
  modelSelectionDisabled: boolean
  sending: boolean
  context?: { description: string; label: string } | null
  voice?: VoiceConversation
  sendButton?: ReactNode
  onModelChange: (model: string) => void
  onToggleVoice: () => void
}

interface EngineMenuState {
  rootRef: RefObject<HTMLDivElement | null>
  triggerRef: RefObject<HTMLButtonElement | null>
  menuRef: RefObject<HTMLUListElement | null>
  open: boolean
  index: number
  toggle: () => void
  close: (restoreFocus: boolean) => void
  handleKey: (event: ReactKeyboardEvent<HTMLUListElement>) => void
}

interface EnginePickerProps {
  label: string
  menuLabel: string
  title?: string
  provider?: string | null
  name: string | null
  billing?: ChatBilling | null
  icon?: ReactNode
  groups: readonly EngineMenuGroup[]
  disabled: boolean
  voicePhase?: string
  onChoose: (choice: EngineMenuChoice) => void
}

const MENU_ITEM_SELECTOR = 'button[role="menuitemradio"]'

function menuButtons(list: HTMLUListElement | null): HTMLButtonElement[] {
  return Array.from(list?.querySelectorAll<HTMLButtonElement>(MENU_ITEM_SELECTOR) ?? [])
}

function useEngineMenu(groups: readonly EngineMenuGroup[]): EngineMenuState {
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLUListElement>(null)
  const [open, setOpen] = useState(false)
  const [index, setIndex] = useState(0)
  const items = engineMenuItems(groups)

  useEffect(() => {
    if (!open) return
    const root = rootRef.current
    const handleOutside = (event: PointerEvent | FocusEvent) => {
      if (root?.contains(event.target as Node)) return
      setOpen(false)
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', handleOutside)
    document.addEventListener('focusin', handleOutside)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handleOutside)
      document.removeEventListener('focusin', handleOutside)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [open])

  const close = (restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }

  const toggle = () => {
    if (open) { close(true); return }
    setIndex(engineMenuInitialIndex(items))
    setOpen(true)
  }

  const handleKey = (event: ReactKeyboardEvent<HTMLUListElement>) => {
    const next = engineMenuStep(items, index, event.key)
    if (next === null) return
    event.preventDefault()
    setIndex(next)
    menuButtons(menuRef.current)[next]?.focus()
  }

  return { rootRef, triggerRef, menuRef, open, index, toggle, close, handleKey }
}

function EngineMenuList({ menuRef, index, label, groups, onKeyDown, onPick }: {
  menuRef: RefObject<HTMLUListElement | null>
  index: number
  label: string
  groups: readonly EngineMenuGroup[]
  onKeyDown: (event: ReactKeyboardEvent<HTMLUListElement>) => void
  onPick: (choice: EngineMenuChoice) => void
}) {
  return <ul
    ref={menuRef}
    className="composer-engine-menu"
    role="menu"
    aria-label={label}
    onKeyDown={onKeyDown}
  >
    {groups.map((group: EngineMenuGroup) => [
      <li key={`${group.id}-label`} role="presentation" className="composer-engine-group">{group.label}</li>,
      ...group.items.map((item) => {
        const noteId = `${item.id.replace(':', '-')}-note`
        const describedBy = item.allowance || item.note ? noteId : undefined
        const accessibleName = item.provider ? `${item.provider} · ${item.label}` : item.label
        return <li key={item.id} role="none">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={item.checked}
            aria-label={accessibleName}
            aria-describedby={describedBy}
            autoFocus={item.position === index}
            tabIndex={item.position === index ? 0 : -1}
            className="composer-engine-item"
            onClick={() => onPick(item.choice)}
          >
            <span className="composer-engine-check" aria-hidden="true">
              {item.checked && <Check size={13} />}
            </span>
            <span className="composer-engine-copy">
              <span className="composer-engine-head">
                <span className="composer-engine-identity">
                  <strong>{item.label}</strong>
                  {item.provider && <span className="composer-engine-provider">{item.provider}</span>}
                </span>
                {item.billing
                  ? <span className={`composer-engine-billing composer-engine-billing-${item.billing}`}>{chatBillingLabel(item.billing)}</span>
                  : item.detail && <small>{item.detail}</small>}
              </span>
              {item.rate && <small className="composer-engine-rate">{item.rate}</small>}
              {item.allowance && <small id={noteId} className="composer-engine-allowance">{item.allowance}</small>}
              {!item.allowance && item.note && <small id={noteId} className="composer-engine-note">{item.note}</small>}
            </span>
          </button>
        </li>
      }),
    ])}
  </ul>
}

function EnginePicker({ label, menuLabel, title, provider, name, billing, icon, groups, disabled, voicePhase, onChoose }: EnginePickerProps) {
  const { rootRef, triggerRef, menuRef, open, index, toggle, close, handleKey } = useEngineMenu(groups)
  const closed = disabled || groups.length === 0
  const pick = (choice: EngineMenuChoice) => {
    onChoose(choice)
    close(true)
  }
  return <div ref={rootRef} className="composer-picker" data-open={open || undefined}>
    <button
      ref={triggerRef}
      type="button"
      className="composer-mode-cell composer-mode-picker"
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      data-voice-phase={voicePhase}
      disabled={closed}
      title={title}
      onClick={toggle}
    >
      {icon}
      {billing && <span className={`composer-mode-dot composer-mode-dot-${billing}`} aria-hidden="true" />}
      {name && <span className="composer-mode-engine">{name}</span>}
      {name && provider && <span className="composer-mode-sep" aria-hidden="true">·</span>}
      {provider && <span className="composer-mode-provider">{provider}</span>}
      {(!closed || (!name && groups.length > 0)) && <ChevronDown className="composer-mode-chevron" aria-hidden="true" />}
    </button>
    {open && <EngineMenuList
      menuRef={menuRef}
      index={index}
      label={menuLabel}
      groups={groups}
      onKeyDown={handleKey}
      onPick={pick}
    />}
  </div>
}

function PhoneButton({ meterRef, phase, active, disabled, statusId, title, onToggle }: {
  meterRef: RefObject<HTMLButtonElement | null>
  phase: VoicePhase
  active: boolean
  disabled: boolean
  statusId: string
  title: string
  onToggle: () => void
}) {
  usePhoneRing(phase === 'connecting')
  return <button
    ref={meterRef}
    type="button"
    className="composer-mode-cell composer-phone"
    data-voice-phase={phase}
    aria-label={active ? 'Stop voice conversation' : 'Start voice conversation'}
    aria-describedby={statusId}
    aria-pressed={active}
    aria-busy={phase === 'connecting'}
    disabled={!active && disabled}
    title={title}
    onClick={onToggle}
  >
    <Phone className="composer-phone-handset" aria-hidden="true" />
  </button>
}

function voiceTitle(active: boolean, statusLabel: string, engineName: string, fallbackReason: string | undefined): string {
  if (!active) return 'Call: voice input + spoken replies'
  return [statusLabel, engineName, fallbackReason, 'Click to hang up'].filter(Boolean).join(' · ')
}

export function ComposerModeSwitch({
  chatModels,
  selectedModel,
  modelSelectionDisabled,
  sending,
  context,
  voice,
  sendButton,
  onModelChange,
  onToggleVoice,
}: ComposerModeSwitchProps) {
  const voiceStatusId = useId()
  const compact = useConfirmSheetCompact()
  const meterRef = voice?.meterRef
  const voicePhase = voice?.phase ?? 'off'
  const voiceActive = Boolean(voice?.active)
  const voiceDisabled = Boolean(voice?.disabled)
  const voiceMode = voice?.mode ?? 'auto'
  const voiceEngineName = voiceModeLabel(voiceActive ? voice?.provider ?? voiceMode : voiceMode)
  const voiceStatus = composerActivityStatus({
    sending: false,
    mcpRunning: 0,
    voicePhase: voice?.phase,
    voiceMessage: voice?.message,
    retrying: voice?.retrying,
    pendingReview: voice?.pendingReview,
  })
  const modelGroups = chatModelMenu({ chatModels, selectedModel, modelSelectable: !context })
  const speechInChatMenu = compact && Boolean(voice) && !context
  const chatGroups = speechInChatMenu ? combineEngineMenus([...modelGroups, ...speechMenu(voiceMode)]) : modelGroups
  const selectedModelOption = chatModels.find((model) => model.id === selectedModel) ?? chatModels[0]
  const engineProvider = !context && selectedModelOption
    ? chatProviderShortLabel(selectedModelOption.provider, selectedModelOption.providerLabel)
    : null
  const engineName = context ? context.label : selectedModelOption ? chatModelDisplayName(selectedModelOption) : null
  const engineBilling = !context && selectedModelOption ? selectedModelOption.billing : null
  const engineTitle = context
    ? context.description
    : selectedModelOption
      ? [
          `${selectedModelOption.providerLabel} · ${chatModelDisplayName(selectedModelOption)}`,
          chatBillingLabel(selectedModelOption.billing),
          formatRateDetail(selectedModelOption.rate, selectedModelOption.billing),
          selectedModelOption.allowance?.summary,
        ].filter(Boolean).join(' · ')
      : undefined

  const chooseEngine = (choice: EngineMenuChoice) => {
    if (choice.kind === 'model') onModelChange(choice.model)
    else voice?.selectMode(choice.mode)
  }
  const callTitle = voiceTitle(voiceActive, voiceStatus.label, voiceEngineName, voice?.fallbackReason)

  return <div className="composer-mode-switch" role="group" aria-label="Input mode">
    {voice && meterRef && <div className="composer-mode-line composer-voice-line" role="group" aria-label="Voice call"
      data-provider-in-menu={speechInChatMenu || undefined}>
      <PhoneButton
        meterRef={meterRef}
        phase={voicePhase}
        active={voiceActive}
        disabled={voiceDisabled || sending}
        statusId={voiceStatusId}
        title={callTitle}
        onToggle={onToggleVoice}
      />
      <EnginePicker
        label="Voice provider"
        menuLabel="Voice provider"
        title={callTitle}
        name={voiceEngineName}
        groups={speechMenu(voiceMode)}
        disabled={sending}
        voicePhase={voicePhase}
        onChoose={chooseEngine}
      />
      <span id={voiceStatusId} className="sr-only" role="status">{voiceStatus.label}</span>
    </div>}

    <div
      className="composer-mode-line composer-text-line"
      role="group"
      aria-label="Text message"
      data-active={!voiceActive || undefined}
    >
      {sendButton}
      <EnginePicker
        label={context ? 'Composer context' : 'Chat model'}
        menuLabel={speechInChatMenu ? 'Chat model and speech' : 'Chat model'}
        title={engineTitle}
        provider={compact ? null : engineProvider}
        name={compact && !context ? null : engineName}
        billing={compact ? null : engineBilling}
        icon={context ? <WandSparkles size={13} aria-hidden="true" /> : undefined}
        groups={chatGroups}
        disabled={modelSelectionDisabled || sending}
        onChoose={chooseEngine}
      />
    </div>
  </div>
}
