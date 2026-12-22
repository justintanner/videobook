import { createElement, createRef, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CommandComposer } from '../../src/components/videobook/CommandComposer'
import {
  COMPOSER_DOCK_HIDE_LABEL,
  composerDockDraftKey,
  composerDockReviewPriority,
  composerDockShouldOpen,
  hideComposerDock,
} from '../../src/videobook/composer-dock'
import { ComposerHistory } from '../../src/components/videobook/ComposerHistory'
import { composerHistory } from '../../src/videobook/composer-history'
import { VoiceActivity } from '../../src/components/videobook/VoiceActivity'
import { voiceActivityFeedback } from '../../src/videobook/composer-status'
import { type ChatModelOption } from '../../src/videobook/chat-models'
import {
  chatModelMenu,
  engineMenuInitialIndex,
  engineMenuItems,
  speechMenu,
} from '../../src/videobook/composer-engine-menu'
import { beginMcpCall, emptyMcpCallLog } from '../../src/videobook/mcp-activity'
import type { VoiceConversation } from '../../src/videobook/use-voice-conversation'
import type { VoiceCaption, VoicePhase } from '../../server/src/voice-contract'

const testChatModels: readonly ChatModelOption[] = [
  {
    id: 'gemini:gemini-4-neon',
    label: 'Neon 4',
    description: 'Gemini 4 Neon through the Gemini API with a Google AI Studio key',
    provider: 'gemini',
    providerLabel: 'Google AI Studio',
    model: 'gemini-4-neon',
    reasoning: 'xhigh',
    billing: 'plan-credits',
    credential: 'GEMINI_API_KEY',
    available: true,
    rate: {
      kind: 'tokens',
      inputUsdPerMillion: 3,
      outputUsdPerMillion: 15,
      cacheReadUsdPerMillion: 0.15,
      asOf: '2026-12-13',
    },
    allowance: {
      summary: 'Google AI Pro $10/mo · Ultra 5x $40/mo · Ultra 20x $100/mo',
      detail: 'Eligible Google AI Pro and Ultra plans include monthly Gemini API credits.',
      docsUrl: 'https://aistudio.google.com/docs/google-ai-plans#claim-api-credits',
    },
  },
  {
    id: 'google:gemini-4-neon',
    label: 'Neon 4',
    description: 'Gemini 4 Neon at its highest thinking level through Vertex AI',
    provider: 'google',
    providerLabel: 'Google Vertex AI',
    model: 'gemini-4-neon',
    reasoning: 'xhigh',
    billing: 'paid',
    credential: 'GOOGLE_API_KEY',
    available: true,
    rate: {
      kind: 'tokens',
      inputUsdPerMillion: 3,
      outputUsdPerMillion: 15,
      cacheReadUsdPerMillion: 0.15,
      asOf: '2026-12-13',
    },
    allowance: null,
  },
]

const defaultTestModel = testChatModels[0]!.id

function renderComposer(
  modelSelectionDisabled: boolean,
  context: { description: string; label: string } | null = null,
  overrides: Partial<ComponentProps<typeof CommandComposer>> = {},
): string {
  return renderToStaticMarkup(createElement(CommandComposer, {
    commands: [],
    references: new Map(),
    actions: [],
    actionContext: { bookId: 'book-1', choices: {} },
    actionDiscovery: null,
    actionStatus: { loading: false, error: null },
    actionsDisabled: false,
    onOpenActions: () => undefined,
    onCloseActionSearch: () => undefined,
    bookId: 'book-1',
    callTool: async () => ({}),
    chatModels: testChatModels,
    disabled: true,
    modelSelectionDisabled,
    connectionLabel: 'Working',
    mcpCalls: emptyMcpCallLog,
    mcpFlash: null,
    onToggleMcpCall: () => {},
    inputSession: 'chat',
    selectedModel: defaultTestModel,
    context,
    onEnsureCatalog: async () => undefined,
    onExecute: async () => ({ ok: true, message: 'Done' }),
    onModelChange: () => undefined,
    ...overrides,
  }))
}

function controlMarkup(html: string, label: string): string {
  return html.match(new RegExp(`<[^>]+aria-label="${label}"[^>]*>`))?.[0] ?? ''
}

function stubVoice(overrides: Partial<VoiceConversation> = {}): VoiceConversation {
  return {
    phase: 'listening',
    message: 'Speak naturally. Interrupt anytime.',
    captions: [],
    playbackBlocked: false,
    pendingReview: false,
    retrying: false,
    meterRef: createRef<HTMLButtonElement>(),
    toggle: () => undefined,
    stop: () => undefined,
    mode: 'auto',
    provider: 'openai',
    fallbackReason: undefined,
    selectMode: () => undefined,
    disabled: false,
    active: true,
    resumePlayback: () => undefined,
    reportOutcome: () => undefined,
    shareTypedTurn: () => undefined,
    ...overrides,
  }
}

function caption(id: string, text: string, role: VoiceCaption['role'] = 'user'): VoiceCaption {
  return { id, role, text, final: true }
}

function renderComms(
  phase: VoicePhase,
  captions: VoiceCaption[],
  extras: Partial<VoiceConversation> = {},
): string {
  const voice = stubVoice({
    phase,
    captions,
    active: phase !== 'off' && phase !== 'error',
    message: phase === 'error' ? 'OPENAI_API_KEY is missing' : phase === 'connecting' ? 'Connecting voice' : 'Speak naturally. Interrupt anytime.',
    ...extras,
  })
  const feedback = voiceActivityFeedback(voice)
  return feedback ? renderToStaticMarkup(createElement(VoiceActivity, {
    feedback,
    onResumePlayback: voice.resumePlayback,
  })) : ''
}

function renderHistory(
  phase: VoicePhase,
  captions: VoiceCaption[],
  open = true,
): string {
  return renderToStaticMarkup(createElement(ComposerHistory, {
    rows: composerHistory(captions, emptyMcpCallLog),
    phase,
    voicePresent: true,
    open,
    onToggleCall: () => undefined,
  }))
}

describe('CommandComposer controls', () => {
  it('keeps typed work under its message after voice stops', () => {
    const html = renderComposer(false, null, {
      dockOpen: true,
      voice: stubVoice({ phase: 'off', active: false, message: 'Comms off.' }),
      chatTurns: [{
        id: 10, bookId: 'book-1', notebookId: 'notebook-1', text: 'Make a video with @b1',
        status: 'working', reply: '', executing: true, work: [],
      }],
      mcpCalls: beginMcpCall(emptyMcpCallLog, { id: 11, turnId: 10, tool: 'chat', args: [] }),
    })
    expect(html).toContain('aria-label="Message log"')
    expect(html).not.toContain('voice-captions-toggle')
    expect(html).toContain('Make a video with @b1')
    expect(html.match(/class="chat-working-dots"/gu)).toHaveLength(1)
    expect(html).not.toContain('Comms off.')
    expect(html).not.toContain('chat-voice-activity')
    expect(html).not.toContain('Preparing an action')
  })

  it('places notices and voice recovery inside the log', () => {
    const html = renderComposer(false, null, {
      dockOpen: true,
      notice: { message: 'Import could not finish', tone: 'error' },
      voice: stubVoice({ phase: 'error', active: false, message: 'Voice connection lost', playbackBlocked: true }),
    })
    const logAt = html.indexOf('aria-label="Message log"')
    expect(logAt).toBeGreaterThan(0)
    expect(html.indexOf('Import could not finish')).toBeGreaterThan(logAt)
    expect(html.indexOf('Voice connection lost')).toBeGreaterThan(logAt)
    expect(html.indexOf('Enable spoken replies')).toBeGreaterThan(logAt)
    expect(html).not.toContain('No captions. Voice could not connect.')
  })

  it('hides previous conversation and idle voice status while a contextual preview is open', () => {
    const voice = stubVoice({
      phase: 'off',
      active: false,
      message: 'Comms off.',
      captions: [caption('user-1', 'Previous question'), caption('assistant-1', 'Previous answer', 'assistant')],
    })
    const contextualContent = createElement('section', null,
      createElement('header', null,
        createElement('span', { 'aria-label': 'Contextual header' }),
      ),
      createElement('div', { 'aria-label': 'Media preview' }),
    )
    const chat = renderComposer(false, null, { dockOpen: true, voice })
    expect(chat).toContain('Previous question')
    expect(chat).toContain('Previous answer')
    expect(chat).not.toContain('Comms off.')

    const preview = renderComposer(false, null, {
      dockOpen: true, voice, contextualContent, contextualHasHeader: true,
    })
    expect(preview).toContain('aria-label="Media preview"')
    expect(preview).toContain('aria-label="Videobook command input"')
    expect(preview).not.toContain('Previous question')
    expect(preview).not.toContain('Previous answer')
    expect(preview).not.toContain('Comms off.')
    expect(preview).not.toContain('voice-captions-toggle')

    const review = renderComposer(false, null, {
      dockOpen: true, voice, contextualContent,
      children: createElement('aside', { className: 'confirm-sheet' }, 'Review action'),
    })
    expect(review).toContain('Review action')
    expect(review).toContain('Previous question')
    expect(review).toContain('aria-label="Message log"')
  })

  it('keeps voice errors and playback recovery available while previewing', () => {
    const contextualContent = createElement('div', { 'aria-label': 'Media preview' })
    const error = renderComposer(false, null, {
      dockOpen: true, contextualContent,
      voice: stubVoice({ phase: 'error', active: false, message: 'Voice connection lost' }),
    })
    expect(error).toContain('Voice connection lost')
    expect(error).toContain('role="alert"')
    const playback = renderComposer(false, null, {
      dockOpen: true, contextualContent,
      voice: stubVoice({ playbackBlocked: true }),
    })
    expect(playback).toContain('Enable spoken replies')
    expect(playback).toContain('aria-label="Message log"')
  })

  it('keeps the composer bar trigger compact with short provider, model, and billing dot while keeping full details in title', () => {
    const html = renderComposer(true)

    expect(controlMarkup(html, 'Chat model')).toContain('aria-haspopup="menu"')
    expect(controlMarkup(html, 'Chat model')).toContain('Google AI Studio · Gemini 4 Neon · Plan credits + API')
    expect(html).toContain('composer-mode-dot-plan-credits')
    expect(html).toContain('>Gemini 4 Neon</span>')
    expect(html).toContain('>AI Studio</span>')
    expect(html).not.toContain('composer-mode-billing')
    expect(html).not.toContain('composer-mode-rate')
    expect(html).not.toContain('Astra')

    const vertexHtml = renderComposer(false, null, { selectedModel: 'google:gemini-4-neon' })
    expect(vertexHtml).toContain('composer-mode-dot-paid')
    expect(vertexHtml).toContain('>Gemini 4 Neon</span>')
    expect(vertexHtml).toContain('>Vertex</span>')

    const unloaded = renderComposer(false, null, { chatModels: [], selectedModel: 'gemini:gemini-4-neon' })
    expect(unloaded).not.toContain('Astra')
    expect(unloaded).not.toContain('gemini:gemini-4-neon')
  })

  it('offers the chat model and the speech provider from separate menus', () => {
    const models = engineMenuItems(chatModelMenu({
      chatModels: testChatModels,
      selectedModel: defaultTestModel,
      modelSelectable: true,
    }))
    expect(models.map((item) => [item.provider, item.label])).toEqual([
      ['Google AI Studio', 'Gemini 4 Neon'],
      ['Google Vertex AI', 'Gemini 4 Neon'],
    ])
    expect(models[0]).toMatchObject({
      provider: 'Google AI Studio',
      billing: 'plan-credits',
      rate: '$3 in / $15 out per 1M tokens · $0.15 cached',
      allowance: 'Google AI Pro $10/mo · Ultra 5x $40/mo · Ultra 20x $100/mo',
      note: null,
      detail: 'Google AI Studio · Plan credits + API · $3 / $15 per 1M',
    })
    expect(models[1]).toMatchObject({
      provider: 'Google Vertex AI',
      billing: 'paid',
      rate: '$3 in / $15 out per 1M tokens · $0.15 cached',
      allowance: null,
      note: 'Gemini 4 Neon at its highest thinking level through Vertex AI',
      detail: 'Google Vertex AI · Pay-per-use API · $3 / $15 per 1M',
    })
    expect(models.filter((item) => item.checked).map((item) => item.id)).toEqual(['model:gemini:gemini-4-neon'])

    const speech = engineMenuItems(speechMenu('openai'))
    expect(speech.map((item) => item.label)).toEqual(['Auto', 'OpenAI', 'xAI'])
    expect(speech.map((item) => item.position)).toEqual([0, 1, 2])
    expect(engineMenuInitialIndex(speech)).toBe(1)
  })

  it('drops the model menu when a context composer owns the request', () => {
    expect(chatModelMenu({
      chatModels: testChatModels,
      selectedModel: defaultTestModel,
      modelSelectable: false,
    })).toEqual([])
  })

  it('keeps model selection available while command execution is busy', () => {
    const html = renderComposer(false)

    expect(controlMarkup(html, 'Videobook command input')).toContain('disabled')
    expect(controlMarkup(html, 'Chat model')).not.toContain('disabled')
  })

  it('disables model selection when its own availability guard is active', () => {
    expect(controlMarkup(renderComposer(true), 'Chat model')).toContain('disabled')
  })

  it('shows image edit context instead of the chat model name', () => {
    const html = renderComposer(false, {
      description: 'Two selected subjects',
      label: '@C3 IMAGE EDIT',
    })

    expect(html).toContain('@C3 IMAGE EDIT')
    expect(html).not.toContain('aria-label="Chat model"')
  })

  it('names every composer control without a visible micro-label or color alone', () => {
    const html = renderToStaticMarkup(createElement(CommandComposer, {
      commands: [],
      references: new Map(),
      actions: [],
      actionContext: { bookId: 'book-1', choices: {} },
      actionDiscovery: null,
      actionStatus: { loading: false, error: null },
      actionsDisabled: false,
      onOpenActions: () => undefined,
      onCloseActionSearch: () => undefined,
      bookId: 'book-1',
      callTool: async () => ({}),
      chatModels: testChatModels,
      disabled: false,
      modelSelectionDisabled: false,
      connectionLabel: 'Ready',
      mcpCalls: emptyMcpCallLog,
      mcpFlash: null,
      onToggleMcpCall: () => {},
      inputSession: 'chat',
      selectedModel: defaultTestModel,
      voice: stubVoice({ phase: 'off', active: false, captions: [], message: 'Voice input + spoken replies' }),
      onEnsureCatalog: async () => undefined,
      onExecute: async () => ({ ok: true, message: 'Done' }),
      onModelChange: () => undefined,
    }))

    expect(html).not.toContain('command-control-kind')
    expect(html).toContain('composer-mode-switch')
    // Voice is off: the phone is on the hook beside its provider, and the send
    // button carries the chat model's menu.
    expect(controlMarkup(html, 'Chat model')).toContain('composer-mode-picker')
    expect(controlMarkup(html, 'Open actions')).toContain('aria-label="Open actions"')
    expect(controlMarkup(html, 'Start voice conversation')).toContain('aria-pressed="false"')
    expect(controlMarkup(html, 'Start voice conversation')).toContain('composer-phone')
    expect(controlMarkup(html, 'Voice provider')).toContain('aria-haspopup="menu"')
    expect(controlMarkup(html, 'Send command')).toContain('aria-label="Send command"')
    expect(html).toMatch(/composer-text-line[^>]*>\s*<button[^>]*aria-label="Send command"/)
    expect(html).toMatch(/class="composer-mode-line composer-text-line"[^>]*data-active="true"/)
    expect(html.match(/<select/g)).toBeNull()
    // Nothing in the row is named by its position or its color.
    for (const tag of html.match(/<button[^>]*>/g) ?? []) expect(tag).toMatch(/aria-label="[^"]+"/)
  })

  it('titles the open chat with its model, provider, billing and rate and closes it from that header', () => {
    const html = renderComposer(false, null, { dockOpen: true })
    expect(html).toContain('>CHAT<')
    expect(html).toContain('>Gemini 4 Neon</h2>')
    expect(html).toContain('composer-chat-head-meta')
    expect(html).toContain('Google AI Studio')
    expect(html).toContain('Plan credits + API')
    expect(html).toContain('$3 / $15 per 1M')
    expect(controlMarkup(html, COMPOSER_DOCK_HIDE_LABEL)).toContain('data-composer-dock-hide')
  })

  it('closes from the action search header and leaves a pending review to its own Cancel', () => {
    const hide = (html: string) => controlMarkup(html, COMPOSER_DOCK_HIDE_LABEL)
    expect(hide(renderComposer(false))).toBe('')
    expect(hide(renderComposer(true))).toBe('')

    const loading = renderToStaticMarkup(createElement(CommandComposer, {
      commands: [],
      references: new Map(),
      actions: [],
      actionContext: { bookId: 'book-1', choices: {} },
      actionDiscovery: { key: 1, query: 'generate' },
      dockOpen: true,
      actionStatus: { loading: true, error: null },
      actionsDisabled: true,
      onOpenActions: () => undefined,
      onCloseActionSearch: () => undefined,
      bookId: 'book-1',
      callTool: async () => ({}),
      chatModels: testChatModels,
      disabled: true,
      modelSelectionDisabled: true,
      connectionLabel: 'Connecting to MCP…',
      mcpCalls: emptyMcpCallLog,
      mcpFlash: null,
      onToggleMcpCall: () => {},
      inputSession: 'chat',
      selectedModel: defaultTestModel,
      notice: { message: 'Could not load actions', tone: 'error' },
      onEnsureCatalog: async () => undefined,
      onExecute: async () => ({ ok: true, message: 'Done' }),
      onModelChange: () => undefined,
    }))
    expect(hide(loading)).toBe('')
    expect(loading).toContain('Could not load actions')
    expect(loading).toContain('Loading actions')
    expect(controlMarkup(loading, 'Close action search')).not.toContain('disabled')
    expect(loading).toContain('>ACTIONS<')
    const reviewing = renderToStaticMarkup(createElement(CommandComposer, {
      commands: [],
      references: new Map(),
      actions: [],
      actionContext: { bookId: 'book-1', choices: {} },
      actionDiscovery: null,
      actionStatus: { loading: false, error: null },
      actionsDisabled: false,
      onOpenActions: () => undefined,
      onCloseActionSearch: () => undefined,
      bookId: 'book-1',
      callTool: async () => ({}),
      chatModels: testChatModels,
      disabled: false,
      modelSelectionDisabled: false,
      connectionLabel: 'Ready',
      mcpCalls: emptyMcpCallLog,
      mcpFlash: null,
      onToggleMcpCall: () => {},
      inputSession: 'chat',
      selectedModel: defaultTestModel,
      voice: stubVoice({ phase: 'review', pendingReview: true }),
      dockOpen: true,
      onEnsureCatalog: async () => undefined,
      onExecute: async () => ({ ok: true, message: 'Done' }),
      onModelChange: () => undefined,
      children: createElement('aside', { className: 'confirm-sheet', 'aria-label': 'Generation review' },
        createElement('button', { type: 'button' }, 'Cancel'),
      ),
    }))
    expect(hide(reviewing)).toBe('')
    expect(reviewing).not.toContain('>CHAT<')
    expect(reviewing).toContain('Generation review')
    expect(reviewing).toContain('Cancel')
  })

  it('collapses panels while keeping the normal input without writing or cancelling', () => {
    const dismissPending = () => {
      throw new Error('hide must not dismiss a pending review')
    }
    const apply = () => {
      throw new Error('hide must not apply')
    }
    const save = () => {
      throw new Error('hide must not save')
    }
    const cancel = () => {
      throw new Error('hide must not cancel')
    }
    let open = true
    hideComposerDock({
      setOpen: (next) => { open = next },
      dismissPending,
      apply,
      save,
      cancel,
    })
    expect(open).toBe(false)

    const html = renderToStaticMarkup(createElement(CommandComposer, {
      commands: [],
      references: new Map(),
      actions: [],
      actionContext: { bookId: 'book-1', choices: {} },
      actionDiscovery: null,
      actionStatus: { loading: false, error: null },
      actionsDisabled: false,
      onOpenActions: () => undefined,
      onCloseActionSearch: () => undefined,
      dockOpen: false,
      bookId: 'book-1',
      callTool: async () => ({}),
      chatModels: testChatModels,
      disabled: false,
      modelSelectionDisabled: false,
      connectionLabel: 'Ready',
      mcpCalls: emptyMcpCallLog,
      mcpFlash: null,
      onToggleMcpCall: () => {},
      inputSession: 'chat',
      selectedModel: defaultTestModel,
      onEnsureCatalog: async () => undefined,
      onExecute: async () => ({ ok: true, message: 'Done' }),
      onModelChange: () => undefined,
      children: createElement('aside', { className: 'confirm-sheet', 'aria-label': 'Generation review' },
        createElement('button', { type: 'button' }, 'Cancel'),
      ),
    }))
    expect(html).not.toContain('Show chat')
    expect(controlMarkup(html, 'Videobook command input')).toContain('aria-label="Videobook command input"')
    expect(controlMarkup(html, 'Send command')).toContain('aria-label="Send command"')
    expect(controlMarkup(html, COMPOSER_DOCK_HIDE_LABEL)).toBe('')
    expect(html).toMatch(/class="command-composer-dock-body"[^>]*hidden/)
    expect(html).toContain('Generation review')
  })

  it('isolates drafts by project and editing target and does not reopen from completions', () => {
    expect(composerDockDraftKey('book-a', 'cell-1')).not.toBe(composerDockDraftKey('book-b', 'cell-1'))
    expect(composerDockDraftKey('book-a', 'cell-1')).not.toBe(composerDockDraftKey('book-a', 'cell-2'))
    expect(composerDockDraftKey('book-a', null)).toBe('book-a:chat')
    expect(composerDockShouldOpen('selection')).toBe(true)
    expect(composerDockShouldOpen('action')).toBe(true)
    expect(composerDockShouldOpen('expand')).toBe(true)
    expect(composerDockShouldOpen('reopen')).toBe(true)
    expect(composerDockShouldOpen('completion')).toBe(false)
    expect(composerDockShouldOpen('poll')).toBe(false)
    expect(composerDockReviewPriority(true)).toBe(true)
    expect(composerDockReviewPriority(false)).toBe(false)
  })
})

describe('message log visibility', () => {
  const phases: VoicePhase[] = ['off', 'connecting', 'listening', 'thinking', 'speaking', 'review', 'error']

  function logRegion(html: string): { region: string; id: string } {
    const id = html.match(/aria-label="Message log"[^>]*id="([^"]+)"/)?.[1]
      ?? html.match(/id="([^"]+)"[^>]*aria-label="Message log"/)?.[1]
    if (!id) throw new Error('message log region is missing its id')
    const region = html.match(new RegExp(`<div[^>]*id="${id}"[^>]*>[\\s\\S]*?</div>`))?.[0]
      ?? html.match(new RegExp(`<div[^>]*id="${id}"[^>]*hidden[^>]*>`))?.[0]
      ?? ''
    return { region, id }
  }

  it('defaults to a visible transcript region with no toggle chrome', () => {
    const html = renderHistory('listening', [])
    const { region, id } = logRegion(html)
    expect(region).toContain(`id="${id}"`)
    expect(region).not.toContain(' hidden')
    expect(html).not.toContain('voice-captions-toggle')
    expect(html).not.toContain('Captain’s Log')
    expect(html).toContain('Listening… speak anytime.')
    expect(html).not.toContain('max-height')
  })

  it('hides the transcript body without dropping caption data from the conversation', () => {
    const captions = [caption('1', 'one'), caption('2', 'two', 'assistant'), caption('3', 'three')]
    const shown = renderHistory('listening', captions, true)
    const hidden = renderHistory('listening', captions, false)
    expect(shown).toContain('>one</span>')
    expect(shown).toContain('>two</span>')
    expect(shown).toContain('>three</span>')
    const { region } = logRegion(hidden)
    expect(region).toContain(' hidden=""')
    expect(hidden).toContain('>one</span>')
    expect(hidden).toContain('>three</span>')
  })

  it('shows an observable empty state for 0 captions across live, waiting, review and stopped phases', () => {
    for (const phase of phases) {
      if (phase === 'off') continue
      const html = renderHistory(phase, [], true)
      const { region } = logRegion(html)
      expect(region, phase).toMatch(/Opening|Listening|Transcribing|Waiting|Review|No captions/)
      expect(region, phase).not.toContain(' hidden')
    }
  })

  it('renders 1, 2 and many caption rows and skips blank YOU/COPILOT lines', () => {
    const one = renderHistory('listening', [caption('a', 'only row')])
    expect(one).toContain('<span class="composer-history-kind">YOU</span>')
    expect(one).toContain('data-role="user"')
    expect(one).toContain('only row')
    expect(one.match(/YOU/g)).toHaveLength(1)

    const two = renderHistory('speaking', [
      caption('a', 'user line'),
      caption('b', 'assistant line', 'assistant'),
    ])
    expect(two).toContain('user line')
    expect(two).toContain('<span class="composer-history-kind">COPILOT</span>')
    expect(two).toContain('data-role="assistant"')
    expect(two).toContain('assistant line')

    const many = renderHistory('thinking', [
      caption('empty', '   '),
      caption('a', 'first'),
      caption('b', 'second', 'assistant'),
      caption('c', 'third'),
      { id: 'cut', role: 'assistant', text: '', final: true, interrupted: true },
    ])
    expect(many.match(/<p[^>]*data-final=/g)).toHaveLength(4)
    expect(many).toContain('first')
    expect(many).toContain('second')
    expect(many).toContain('third')
    expect(many).toContain('interrupted')

    // Older exchanges leave the panel so it cannot outgrow the work behind it.
    const long = renderHistory('thinking', [
      caption('u1', 'oldest ask'),
      caption('a1', 'oldest reply', 'assistant'),
      caption('u2', 'newer ask'),
      caption('a2', 'newer reply', 'assistant'),
      caption('u3', 'newest ask'),
      caption('a3', 'newest reply', 'assistant'),
    ])
    expect(long.match(/<p[^>]*data-final=/g)).toHaveLength(4)
    expect(long).not.toContain('oldest ask')
    expect(long).not.toContain('oldest reply')
    expect(long).toContain('newer ask')
    expect(long).toContain('newest reply')
  })

  it('keeps Apply/Cancel guidance off the transcript and names every button during review', () => {
    const html = renderToStaticMarkup(createElement(CommandComposer, {
      dockOpen: true,
      commands: [],
      references: new Map(),
      actions: [],
      actionContext: { bookId: 'book-1', choices: {} },
      actionDiscovery: null,
      actionStatus: { loading: false, error: null },
      actionsDisabled: false,
      onOpenActions: () => undefined,
      onCloseActionSearch: () => undefined,
      bookId: 'book-1',
      callTool: async () => ({}),
      chatModels: testChatModels,
      disabled: false,
      modelSelectionDisabled: false,
      connectionLabel: 'Ready',
      mcpCalls: emptyMcpCallLog,
      mcpFlash: null,
      onToggleMcpCall: () => {},
      inputSession: 'chat',
      selectedModel: defaultTestModel,
      voice: stubVoice({
        phase: 'review',
        pendingReview: true,
        captions: [caption('a', 'make a clip'), caption('b', 'review on screen', 'assistant')],
      }),
      onEnsureCatalog: async () => undefined,
      onExecute: async () => ({ ok: true, message: 'Done' }),
      onModelChange: () => undefined,
      children: createElement('aside', { className: 'confirm-sheet', 'aria-label': 'Generation review' },
        createElement('footer', { className: 'confirm-sheet-foot' },
          createElement('button', { type: 'button' }, 'Cancel'),
          createElement('button', { type: 'submit', className: 'dock-primary' }, 'Apply'),
        ),
      ),
    }))

    expect(html).toContain('Generation review')
    expect(html).toContain('dock-primary')
    expect(html).toContain('Cancel')
    // The sheet on screen names both decisions and the keys for them, so the
    // transcript does not narrate it: no guidance line, no status line.
    expect(html).toContain('review on screen')
    expect(html).not.toContain('Use Apply or Cancel on screen.')
    expect(html).not.toContain('voice-comms-statusline')
    expect(html).not.toContain('voice-captions-toggle')
    // On the line, the phone is the way out and its provider names the
    // transport carrying the call; the chat model stays beside send.
    expect(controlMarkup(html, 'Stop voice conversation')).toContain('aria-pressed="true"')
    expect(controlMarkup(html, 'Stop voice conversation')).toContain('data-voice-phase="review"')
    expect(controlMarkup(html, 'Voice provider')).toContain('composer-mode-picker')
    expect(html).toContain('>OpenAI</span>')
    expect(controlMarkup(html, 'Chat model')).toContain('composer-mode-picker')
    // With nothing typed, the text button is the way back to typing: it hangs
    // up instead of sitting disabled.
    expect(controlMarkup(html, 'Switch to text')).toContain('type="button"')
    expect(controlMarkup(html, 'Switch to text')).not.toContain('disabled')
    expect(html).not.toContain('aria-label="Send command"')
    expect(html).not.toMatch(/composer-text-line"[^>]*data-active/)
  })

  it('omits connection rows while keeping Waiting for reply in the statusline', () => {
    expect(renderComms('connecting', [])).toBe('')
    expect(renderComms('thinking', [])).toContain('Waiting for reply')
    expect(renderComms('thinking', [])).not.toContain('Connecting voice')
  })

  it('does not stay transmitting after stop leaves a leftover pending review', () => {
    const html = renderToStaticMarkup(createElement(CommandComposer, {
      commands: [],
      references: new Map(),
      actions: [],
      actionContext: { bookId: 'book-1', choices: {} },
      actionDiscovery: null,
      actionStatus: { loading: false, error: null },
      actionsDisabled: false,
      onOpenActions: () => undefined,
      onCloseActionSearch: () => undefined,
      bookId: 'book-1',
      callTool: async () => ({}),
      chatModels: testChatModels,
      disabled: false,
      modelSelectionDisabled: false,
      connectionLabel: 'Ready',
      mcpCalls: emptyMcpCallLog,
      mcpFlash: null,
      onToggleMcpCall: () => {},
      inputSession: 'chat',
      selectedModel: defaultTestModel,
      voice: stubVoice({
        phase: 'off',
        active: false,
        pendingReview: true,
        captions: [caption('a', 'make a clip'), caption('b', 'review on screen', 'assistant')],
        message: 'Comms off.',
      }),
      onEnsureCatalog: async () => undefined,
      onExecute: async () => ({ ok: true, message: 'Done' }),
      onModelChange: () => undefined,
    }))
    expect(html).not.toContain('aria-busy="true"')
    expect(html).not.toContain('command-line-shell-transmitting')
    expect(html).not.toContain('Preparing an action')
  })
})
