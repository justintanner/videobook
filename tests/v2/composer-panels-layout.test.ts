import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { scopedEngine } from '../../server/src/engine.js'
import { getCanonicalCommands } from '../../server/src/tools/commands.js'
import { getAllToolDefs } from '../../server/src/tools/index.js'
import { buildWorkspaceActionCatalog } from '../../server/src/workspace-action-catalog.js'
import { CommandComposer } from '../../src/components/videobook/CommandComposer'
import { ComposerActionsPanel } from '../../src/components/videobook/ComposerActionsPanel'
import { ComposerStatusLine } from '../../src/components/videobook/ComposerStatusLine'
import { type ChatModelOption } from '../../src/videobook/chat-models'
import {
  chatModelMenu,
  combineEngineMenus,
  engineMenuItems,
  speechMenu,
} from '../../src/videobook/composer-engine-menu'
import { beginMcpCall, emptyMcpCallLog, settleMcpCall } from '../../src/videobook/mcp-activity'
import { actionSearchTitle, searchWorkspaceActions } from '../../src/videobook/workspace-actions'

const catalog = buildWorkspaceActionCatalog(getAllToolDefs(scopedEngine), getCanonicalCommands())

function source(path: string): string {
  return readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8')
}

const indexCss = source('index.css')
const composerCss = source('components/videobook/CommandComposer.css')
const historyCss = source('components/videobook/ComposerHistory.css')
const callCss = source('components/videobook/McpCallRows.css')
const statusCss = source('components/videobook/ComposerStatusLine.css')
const actionsCss = source('components/videobook/ComposerActionsPanel.css')
const modeCss = source('components/videobook/ComposerModeSwitch.css')
const editorCss = source('components/videobook/RichComposerEditor.css')

function rule(css: string, selector: string): string {
  const text = `\n\n${css}`
  const openAt = text.indexOf(`\n\n${selector} {`)
  expect(openAt, selector).toBeGreaterThan(-1)
  return text.slice(openAt + 2, text.indexOf('\n}', openAt + 2))
}

function mediaBlock(css: string, query: string): string {
  const blocks = css.split(`@media ${query} {`).slice(1)
  expect(blocks.length, query).toBeGreaterThan(0)
  return blocks.map((block) => block.slice(0, block.indexOf('\n}\n'))).join('\n')
}

const testChatModels: readonly ChatModelOption[] = [{
  id: 'xai:grok-4.7',
  label: 'Grok 4.7',
  description: 'Grok 4.7 through the xAI API',
  provider: 'xai',
  providerLabel: 'xAI',
  model: 'grok-4.7',
  reasoning: 'medium',
  billing: 'paid',
  credential: 'XAI_API_KEY',
  available: true,
}]

function composer(overrides: Partial<ComponentProps<typeof CommandComposer>> = {}): string {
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
    disabled: false,
    modelSelectionDisabled: false,
    connectionLabel: 'Ready',
    mcpCalls: emptyMcpCallLog,
    mcpFlash: null,
    onToggleMcpCall: () => undefined,
    inputSession: 'chat',
    selectedModel: testChatModels[0]!.id,
    onEnsureCatalog: async () => undefined,
    onExecute: async () => ({ ok: true, message: 'Done' }),
    onModelChange: () => undefined,
    ...overrides,
  }))
}

describe('composer chat log', () => {
  const turn = {
    id: 7,
    bookId: 'book-1',
    notebookId: 'notebook-1',
    text: 'Make @b5 a little warmer',
    status: 'working' as const,
    reply: 'Grading @b5 warmer first.',
    executing: true,
    work: [],
  }

  it('labels both sides of a typed turn and names the assistant after the chat model', () => {
    const calls = settleMcpCall(beginMcpCall(emptyMcpCallLog, { id: 8, turnId: 7, tool: 'color_grade', args: [] }), 8, {
      phase: 'done',
      elapsedMs: 4000,
      detail: '',
    })
    const html = composer({ dockOpen: true, chatTurns: [turn], mcpCalls: calls })
    const log = html.slice(html.indexOf('role="log"'))

    expect(log).toContain('<div class="chat-message chat-message-user"><span class="composer-history-kind" aria-hidden="true">YOU</span><p class="chat-bubble chat-bubble-user" aria-label="Your message">Make @b5 a little warmer</p></div>')
    expect(log).toContain('<span class="composer-history-kind" aria-hidden="true">Grok 4.7</span><p class="chat-bubble chat-bubble-assistant" aria-label="Grok 4.7 reply">Grading @b5 warmer first.</p>')
    expect(log.indexOf('Grok 4.7 reply')).toBeLessThan(log.indexOf('class="chat-turn-details"'))
    expect(log).toContain('class="mcp-call mcp-call-done" data-tool="color_grade"')
    expect(log).not.toContain('COPILOT')
    expect(log).not.toContain('Astra')
  })

  it('sets bubbles in Tile Sans with the canvas radii and fills', () => {
    const bubble = rule(historyCss, '.chat-bubble')
    expect(bubble).toContain("font-family: 'Videobook Tile Sans', system-ui, sans-serif;")
    expect(bubble).toContain('font-size: var(--dock-prose-font);')
    expect(bubble).toContain('padding: 8px 12px;')
    expect(bubble).toContain('border-radius: 10px;')
    expect(rule(historyCss, '.chat-bubble-user')).toContain('background: rgba(114, 231, 170, 0.13);')
    expect(rule(historyCss, '.chat-bubble-assistant')).toContain('background: var(--dock-card-bg);')
    expect(rule(historyCss, '.composer-history-kind')).toContain('font-size: var(--dock-label-font);')
    expect(rule(historyCss, '.chat-turn-details > summary')).toContain('color: #7fa992;')
    expect(rule(historyCss, '.voice-captions-latest')).toContain('border-radius: 13px;')
    expect(mediaBlock(historyCss, '(pointer: coarse)')).toContain('padding: 10px 14px;')
    expect(mediaBlock(historyCss, '(max-width: 600px)')).toContain('border-radius: 14px;')
  })

  it('draws ACTION rows 40px tall with the cyan edge, 52px on touch', () => {
    const head = rule(callCss, '.mcp-call-head')
    expect(head).toContain('min-height: 40px;')
    expect(head).toContain('border: 1px solid rgba(99, 199, 216, 0.28);')
    expect(head).toContain('border-radius: 8px;')
    expect(rule(callCss, '.mcp-call-head .mcp-call-channel')).toContain('color: #a3e3ee;')
    expect(rule(callCss, '.mcp-call-done .mcp-call-state')).toContain('color: #b5f5d2;')
    expect(mediaBlock(callCss, '(pointer: coarse)')).toContain('min-height: 52px;')
  })

  it('shows a failure as an ERROR notice with a quiet action and a dismiss', () => {
    const html = renderToStaticMarkup(createElement(ComposerStatusLine, {
      tone: 'error',
      message: 'ElevenLabs has no key yet, so captions are paused.',
      action: { label: 'Open settings', onRun: () => undefined },
      dismissLabel: 'Dismiss error',
      onDismiss: () => undefined,
    }))
    expect(html).toMatch(/^<div class="command-result command-result-error" role="alert"/u)
    expect(html).toContain('<span class="composer-history-kind">ERROR</span><span class="command-result-message">')
    expect(html).toContain('class="dock-button-quiet command-result-action">Open settings</button>')
    expect(html).toContain('aria-label="Dismiss error"')
    const error = rule(statusCss, '.command-result-error')
    expect(error).toContain('border-color: rgba(240, 126, 126, 0.45);')
    expect(error).toContain('color: #f5a3a3;')
    expect(rule(statusCss, '.command-result-message')).toContain("font-family: 'Videobook Tile Sans', system-ui, sans-serif;")
  })
})

describe('composer actions panel', () => {
  const dub = searchWorkspaceActions(catalog.actions, 'dub')

  it('titles the search with the query and its match count', () => {
    expect(actionSearchTitle({ loading: false, count: 6, query: 'dub' })).toBe('6 match “dub”')
    expect(actionSearchTitle({ loading: false, count: 1, query: ' dub ' })).toBe('1 matches “dub”')
    expect(actionSearchTitle({ loading: false, count: 0, query: 'zzz' })).toBe('No actions match “zzz”')
    expect(actionSearchTitle({ loading: false, count: 212, query: '' })).toBe('212 actions')
    expect(actionSearchTitle({ loading: false, count: 1, query: '' })).toBe('1 action')
    expect(actionSearchTitle({ loading: true, count: 0, query: 'dub' })).toBe('Loading actions…')
  })

  it('keeps the category select, adds touch chips and the key hint, and tags every row with its group', () => {
    const groups = [...new Set(catalog.actions.map((action) => action.group))].sort()
    const html = renderToStaticMarkup(createElement(ComposerActionsPanel, {
      actions: dub,
      groups,
      group: '',
      query: 'dub',
      context: { bookId: 'book-1', notebookId: 'notebook-1', choices: {} },
      loading: false,
      error: 'Catalog failed to refresh',
      listId: 'actions',
      selectedIndex: 0,
      onGroupChange: () => undefined,
      onClose: () => undefined,
      onSelect: () => undefined,
    }))
    const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'))

    expect(header).toContain('>ACTIONS<')
    expect(header).toContain(`>${dub.length} ${dub.length === 1 ? 'matches' : 'match'} “dub”</h2>`)
    expect(header).toContain('aria-label="Close action search"')
    expect(html).toContain('<select aria-label="Action category">')
    expect(html).toContain('class="composer-actions-chips dock-chips" role="group" aria-label="Action category"')
    expect(html).toContain('aria-pressed="true">All</button>')
    expect(html).toContain('↑↓ choose · ↵ prepare the command · Esc close')
    expect(html).toContain('Tap an action to prepare its command')
    expect(html).toContain('<p class="composer-actions-error" role="alert">Catalog failed to refresh</p>')
    expect(html).toContain('role="listbox" aria-label="Available actions"')
    expect(html).toContain('<span class="composer-action-identity"><strong>Dub video</strong><code>/dub</code></span><small class="composer-action-description"')
    expect(html).toContain('<span class="composer-action-group">Video</span>')
    expect(html).toMatch(/aria-selected="true" class="active" data-action-id="[^"]+" data-command="\/dub"/u)
    expect(html).not.toContain('command-suggestions')
  })

  it('lays rows out on the canvas sizes and the selected row on the green wash', () => {
    const row = rule(actionsCss, '.composer-actions-panel .workspace-actions-list > button')
    expect(row).toContain('min-height: 48px;')
    expect(row).toContain('grid-template-columns: minmax(0, 436px) minmax(0, 1fr) auto;')
    const selected = rule(actionsCss, '.composer-actions-panel .workspace-actions-list > button.active')
    expect(selected).toContain('border-color: rgba(114, 231, 170, 0.6);')
    expect(selected).toContain('background: rgba(114, 231, 170, 0.12);')
    expect(rule(actionsCss, '.composer-action-identity > code')).toContain('color: #b5f5d2;')
    expect(rule(actionsCss, '.composer-actions-error')).toContain('color: #f5a3a3;')
    const touch = mediaBlock(actionsCss, '(pointer: coarse)')
    expect(touch).toContain('.composer-actions-category,\n  .composer-actions-hint-keys {\n    display: none;')
    expect(mediaBlock(actionsCss, '(pointer: coarse), (max-width: 600px)')).toContain('min-height: 64px;')
    expect(mediaBlock(actionsCss, '(max-width: 600px)')).toContain('min-height: 72px;')
  })
})

describe('composer command row', () => {
  it('draws the row 52px tall with standard controls and moves its rules out of index.css', () => {
    const row = rule(composerCss, '.command-line-shell')
    expect(row).toContain('min-height: 52px;')
    expect(row).toContain('padding: 0 10px;')
    expect(mediaBlock(composerCss, '(pointer: coarse)')).toContain('min-height: 64px;')
    expect(mediaBlock(composerCss, '(max-width: 600px)')).toContain('padding: 0 8px env(safe-area-inset-bottom);')
    const html = composer()
    expect(html).toMatch(/class="command-actions-toggle dock-icon-button" aria-label="Open actions"/u)
    expect(rule(editorCss, '.command-rich-input')).toContain('font-size: 14px;')
    expect(mediaBlock(editorCss, '(pointer: coarse)')).toContain('font-size: 16px;')
    for (const selector of ['.command-line-shell', '.command-suggestions', '.composer-history', '.mcp-call-head', '.command-result', '.command-send', '.command-asset-preview', '.speak-preview']) {
      expect(indexCss, selector).not.toContain(`${selector} {`)
      expect(indexCss, selector).not.toContain(`${selector},`)
    }
  })

  it('keeps every composer stylesheet on the palette and above 10px text', () => {
    for (const css of [composerCss, historyCss, callCss, statusCss, actionsCss, modeCss, editorCss]) {
      expect(css).not.toMatch(/font-size: (?:9|10)px/u)
      expect(css).not.toMatch(/#(?:8fffb8|0b3a22|103421|f2c46a|ff9b8a|f2dcaa|ffae9f|bce6cf|6e9880|c4ead5|cdeedb|8fbba1|081a12|9fc0ad|789d8b|cfead9|dfd3a1|a8cdb7|e3b869|ffaaaa|ffb3b3|8edeb3|8fcbd3|608e98|f3a0a0)\b/u)
    }
    expect(rule(composerCss, '.command-suggestions')).toContain('border-radius: var(--dock-card-radius);')
    expect(rule(modeCss, '.composer-mode-switch')).toContain('height: var(--dock-control-h);')
  })

  it('folds the speech provider into the chat model menu with one roving order', () => {
    const groups = combineEngineMenus([
      ...chatModelMenu({ chatModels: testChatModels, selectedModel: testChatModels[0]!.id, modelSelectable: true }),
      ...speechMenu('openai'),
    ])
    expect(groups.map((group) => group.label)).toEqual(['Chat model', 'Speech'])
    expect(engineMenuItems(groups).map((item) => [item.label, item.position])).toEqual([
      ['Grok 4.7', 0], ['Auto', 1], ['OpenAI', 2], ['xAI', 3],
    ])
  })
})
