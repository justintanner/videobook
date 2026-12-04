import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CommandComposer } from '../../src/components/videobook/CommandComposer'
import { SpeakCommandPreview } from '../../src/components/videobook/SpeakCommandPreview'
import { fallbackChatModelCatalog } from '../../src/videobook/chat-models'
import { emptyMcpCallLog } from '../../src/videobook/mcp-activity'
import {
  handleSpeakPreviewKey,
  nextSpeakVoiceId,
  resolveSpeakPreviewAction,
  resolveSpeakVoiceId,
  speakCommandText,
  speakExecuteContext,
  speakVoiceCategoryLabel,
  speakVoiceView,
  SPEAK_PREVIEW_PREFILL,
} from '../../src/videobook/speak-preview'
import type { SpeakVoice } from '../../src/videobook/use-elevenlabs-voices'

const voices: SpeakVoice[] = [
  {
    voiceId: 'voice-a',
    name: 'Ada',
    source: 'custom',
    category: 'cloned',
    previewUrl: 'https://example.test/ada.mp3',
  },
  {
    voiceId: 'voice-b',
    name: 'Bella',
    source: 'generic',
    category: 'premade',
    previewUrl: 'https://example.test/bella.mp3',
  },
  {
    voiceId: 'voice-c',
    name: 'Cora',
    source: 'generic',
  },
]

describe('speak preview helpers', () => {
  it('extracts speech text after /speak', () => {
    expect(speakCommandText('/speak')).toBe('')
    expect(speakCommandText('/speak welcome back everyone')).toBe('welcome back everyone')
  })

  it('prefers a stored voice and wraps arrow selection', () => {
    expect(resolveSpeakVoiceId(voices, 'voice-b')).toBe('voice-b')
    expect(resolveSpeakVoiceId(voices, 'missing')).toBe('voice-a')
    expect(nextSpeakVoiceId(voices, 'voice-a', 1)).toBe('voice-b')
    expect(nextSpeakVoiceId(voices, 'voice-c', 1)).toBe('voice-a')
    expect(nextSpeakVoiceId(voices, 'voice-a', -1)).toBe('voice-c')
  })

  it('passes the selected voice id on speak submit', () => {
    expect(speakExecuteContext('/speak welcome back', 'voice-b')).toEqual({
      speakVoiceId: 'voice-b',
    })
    expect(speakExecuteContext('/say hello', 'voice-b')).toEqual({ speakVoiceId: 'voice-b' })
    expect(speakExecuteContext('/trim @a1', 'voice-b')).toBeUndefined()
  })

  it('filters by category only when the catalog has categories that narrow it', () => {
    expect(speakVoiceView(voices, '').categories).toEqual(['cloned', 'premade'])
    expect(speakVoiceView(voices, 'cloned').voices.map((voice) => voice.voiceId)).toEqual(['voice-a'])
    expect(speakVoiceView(voices, 'missing')).toMatchObject({ category: '', voices })
    const uncategorized = voices.map(({ category: _category, ...voice }) => voice)
    expect(speakVoiceView(uncategorized, '').categories).toEqual([])
    const allCloned = voices.map((voice) => ({ ...voice, category: 'cloned' }))
    expect(speakVoiceView(allCloned, 'cloned')).toMatchObject({ categories: [], category: '' })
    expect(speakVoiceCategoryLabel('high_quality')).toBe('High quality')
  })

  it('prefills /speak when no text is given and keeps other commands out of generation', () => {
    expect(resolveSpeakPreviewAction({
      text: '',
      hasNotebook: false,
    })).toEqual({
      kind: 'prefill',
      nextInput: SPEAK_PREVIEW_PREFILL,
      message: 'Choose a voice, then type the speech text.',
    })
    expect(resolveSpeakPreviewAction({
      text: 'welcome back',
      voiceId: 'voice-b',
      hasNotebook: true,
    })).toEqual({
      kind: 'generate',
      text: 'welcome back',
      voiceId: 'voice-b',
    })
    expect(resolveSpeakPreviewAction({
      text: 'welcome back',
      voiceId: 'voice-b',
      hasNotebook: false,
    })).toMatchObject({ kind: 'error' })
  })
})

describe('SpeakCommandPreview panel', () => {
  it('renders the full catalog with selection, badges, and fallback warning', () => {
    const html = renderToStaticMarkup(createElement(SpeakCommandPreview, {
      voices,
      selectedVoiceId: 'voice-b',
      playingVoiceId: 'voice-a',
      warning: 'ELEVENLABS_API_KEY is not configured; showing configured custom IDs and generic fallback IDs.',
      loading: false,
      error: null,
      speakDisabled: false,
      onCategoryChange: () => undefined,
      onSelect: () => undefined,
      onTogglePreview: () => undefined,
      onRefresh: () => undefined,
      onSpeak: () => undefined,
      onClose: () => undefined,
    }))

    expect(html).toContain('data-testid="speak-command-preview"')
    expect(html).toContain('Ada')
    expect(html).toContain('Bella')
    expect(html).toContain('Cora')
    expect(html).toContain('custom · cloned')
    expect(html).toContain('generic · premade')
    expect(html).toContain('Pause')
    expect(html).toContain('Preview')
    expect(html).toContain('speak-preview-voice selected')
    expect(html).toContain('data-voice-id="voice-b"')
    expect(html).toContain('ELEVENLABS_API_KEY is not configured')
    expect(html).toContain('Bella')
    expect(html).toContain('↑↓ voice')
  })

  it('docks as a panel with its own header, filter, voice rows and footer', () => {
    const html = renderToStaticMarkup(createElement(SpeakCommandPreview, {
      voices,
      category: 'premade',
      selectedVoiceId: 'voice-b',
      playingVoiceId: 'voice-b',
      warning: null,
      loading: false,
      error: null,
      speakDisabled: false,
      onCategoryChange: () => undefined,
      onSelect: () => undefined,
      onTogglePreview: () => undefined,
      onRefresh: () => undefined,
      onSpeak: () => undefined,
      onClose: () => undefined,
    }))
    const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'))

    expect(html).toMatch(/^<section class="speak-preview dock-panel" aria-label="Voices"/u)
    expect(header).toContain('dock-badge-audio')
    expect(header).toContain('>VOICES<')
    expect(header).toContain('>ElevenLabs</h2>')
    expect(header).toContain('class="dock-primary"')
    expect(header).toContain('Speak <kbd>↵</kbd>')
    expect(header.indexOf('class="dock-primary"')).toBeLessThan(header.indexOf('class="dock-close"'))
    expect(html).toContain('role="group" aria-label="Voice category"')
    expect(html).toContain('aria-pressed="false">All · 3</button>')
    expect(html).toContain('aria-pressed="true">Premade</button>')
    expect(html).toContain('role="listbox" aria-label="ElevenLabs voices"')
    expect(html).toContain('data-voice-id="voice-b"')
    expect(html).not.toContain('data-voice-id="voice-a"')
    expect(html).toContain('aria-label="Pause Bella"')
    expect(html).toContain('class="speak-preview-bars"')
    expect(html).toContain('class="dock-footer speak-preview-footer"')
    expect(html).toContain('Speaks with <strong>Bella</strong>')
    expect(html).not.toContain('Loading voices…')
  })

  it('styles the voice panel on the dock tokens with violet previews', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../../src/components/videobook/SpeakCommandPreview.css'), 'utf8')
    const index = readFileSync(resolve(import.meta.dirname, '../../src/index.css'), 'utf8')
    expect(css).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));')
    expect(css).toMatch(/\.speak-preview-play \{[^}]*border: 1px solid rgba\(183, 148, 255, 0\.45\);[^}]*border-radius: 50%;/u)
    expect(css).toMatch(/\.speak-preview-badge \{[^}]*font-size: 11px;[^}]*text-transform: uppercase;/u)
    expect(css).not.toMatch(/font-size: (?:9|10)px/u)
    expect(index).not.toContain('.speak-preview')
  })

  it('shows a loading state before any voices arrive', () => {
    const html = renderToStaticMarkup(createElement(SpeakCommandPreview, {
      voices: [],
      selectedVoiceId: '',
      playingVoiceId: null,
      warning: null,
      loading: true,
      error: null,
      speakDisabled: true,
      onCategoryChange: () => undefined,
      onSelect: () => undefined,
      onTogglePreview: () => undefined,
      onRefresh: () => undefined,
      onSpeak: () => undefined,
      onClose: () => undefined,
    }))

    expect(html).toContain('Loading voices…')
  })
})

describe('speak preview keyboard flow', () => {
  it('moves selection with arrows and submits the selected voice id', async () => {
    let selectedVoiceId = 'voice-a'
    const down = handleSpeakPreviewKey(
      { key: 'ArrowDown', code: 'ArrowDown', ctrlKey: false },
      voices,
      selectedVoiceId,
    )
    expect(down).toEqual({ type: 'select', voiceId: 'voice-b' })
    if (down.type === 'select') selectedVoiceId = down.voiceId

    const tab = handleSpeakPreviewKey(
      { key: 'Tab', code: 'Tab', ctrlKey: false },
      voices,
      selectedVoiceId,
    )
    expect(tab).toEqual({ type: 'select', voiceId: 'voice-b' })

    const preview = handleSpeakPreviewKey(
      { key: ' ', code: 'Space', ctrlKey: true },
      voices,
      selectedVoiceId,
    )
    expect(preview).toEqual({ type: 'toggle' })

    const calls: Array<{ input: string; context?: { speakVoiceId?: string } }> = []
    const onExecute = async (
      input: string,
      context?: { speakVoiceId?: string },
    ) => {
      calls.push({ input, context })
      return { ok: true, message: '@a1 queued' }
    }
    const outcome = await onExecute(
      '/speak welcome back',
      speakExecuteContext('/speak welcome back', selectedVoiceId),
    )

    expect(outcome).toEqual({ ok: true, message: '@a1 queued' })
    expect(calls[0]).toEqual({
      input: '/speak welcome back',
      context: { speakVoiceId: 'voice-b' },
    })
    expect(handleSpeakPreviewKey(
      { key: 'Escape', code: 'Escape', ctrlKey: false },
      voices,
      selectedVoiceId,
    )).toEqual({ type: 'dismiss' })
  })
})

describe('CommandComposer /voices prefill', () => {
  it('renders the speak preview when input is prefilled to /speak ', () => {
    const html = renderToStaticMarkup(createElement(CommandComposer, {
      commands: [{
        command: '/speak',
        description: 'Generate ElevenLabs speech into the notebook from the inline voice preview',
        category: 'action',
        icon: 'Mic',
        size: 'default',
        variant: 'pink',
        chevron: 'right',
        params: [],
        uiAction: 'speak_preview',
      }],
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
      chatModels: fallbackChatModelCatalog.models,
      disabled: false,
      modelSelectionDisabled: false,
      connectionLabel: 'Ready',
      mcpCalls: emptyMcpCallLog,
      mcpFlash: null,
      onToggleMcpCall: () => {},
      selectedModel: fallbackChatModelCatalog.defaultModel,
      pendingInput: '/speak ',
      voiceCatalog: {
        voices,
        status: 'fallback',
        warning: 'ELEVENLABS_API_KEY is not configured; showing configured custom IDs and generic fallback IDs.',
        loading: false,
        error: null,
        ensureLoaded: async () => ({
          voices,
          status: 'fallback' as const,
          warning: null,
        }),
        refresh: async () => ({
          voices,
          status: 'fallback' as const,
          warning: null,
        }),
      },
      onEnsureCatalog: async () => undefined,
      onExecute: async () => ({ ok: true, message: 'Done' }),
      onModelChange: () => undefined,
    }))

    expect(html).toContain('data-testid="speak-command-preview"')
    expect(html).toContain('Ada')
    expect(html).toContain('Refresh voices')
    expect(html).toContain('>/speak </div>')
    expect(html.indexOf('data-testid="speak-command-preview"')).toBeLessThan(html.indexOf('<form'))
    expect(html.indexOf('data-testid="speak-command-preview"')).toBeGreaterThan(html.indexOf('class="command-composer-dock-body"'))
    expect(html).not.toContain('speak-backdrop')
    expect(html).not.toContain('Speak dialog')
  })
})

describe('speak dialog retirement', () => {
  it('keeps App on the inline preview and drops SpeakDialog plumbing', () => {
    const app = readFileSync(resolve(import.meta.dirname, '../../src/App.tsx'), 'utf8')
    const css = readFileSync(resolve(import.meta.dirname, '../../src/index.css'), 'utf8')
    expect(app).toContain('useElevenLabsVoices')
    expect(app).toContain('runSpeakGeneration')
    expect(app).toContain('voiceCatalog={elevenLabsVoices}')
    expect(app).not.toContain('SpeakDialog')
    expect(app).not.toContain('openSpeakDialog')
    expect(app).not.toContain('show_voices')
    expect(app).not.toContain('open_speak')
    expect(css).not.toContain('.speak-backdrop')
    expect(css).not.toContain('.speak-dialog')
  })
})
