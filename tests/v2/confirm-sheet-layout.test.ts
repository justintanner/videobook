import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ConfirmSheet } from '@/components/videobook/confirm/ConfirmSheet'
import { ConfirmSheetWideApply } from '@/components/videobook/confirm/ConfirmSheetActions'
import { ConfirmSheetFooter } from '@/components/videobook/confirm/ConfirmSheetFooter'
import { ConfirmSheetHeader } from '@/components/videobook/confirm/ConfirmSheetHeader'

const css = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8')
const headerCss = readFileSync(new URL('../../src/components/videobook/dock/DockHeader.css', import.meta.url), 'utf8')
const standardCss = readFileSync(new URL('../../src/components/videobook/dock/dock-standard.css', import.meta.url), 'utf8')
const effect = { label: 'Queues 1 job · new cell', tone: 'default' } as const

function sheet(props: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(createElement(ConfirmSheet, {
    kind: 'generation',
    ariaLabel: 'Generation action review',
    tag: 'GENERATION',
    title: 'Animate the image at @a1.',
    address: '@a1',
    effect,
    validation: { blocking: null, notice: null },
    busy: false,
    applyFormId: 'command-composer-form',
    onCancel: () => undefined,
    children: createElement('div', { className: 'confirm-generation' }),
    ...props,
  } as never))
}

function rule(source: string, selector: string): string {
  const text = `\n\n${source}`
  const openAt = text.indexOf(`\n\n${selector} {`)
  expect(openAt, selector).toBeGreaterThan(-1)
  return text.slice(openAt + 2, text.indexOf('\n}', openAt + 2))
}

function mediaBlock(source: string, query: string): string {
  const blocks = source.split(`@media ${query} {`).slice(1)
  expect(blocks.length, query).toBeGreaterThan(0)
  return blocks.map((block) => block.slice(0, block.indexOf('\n}\n'))).join('\n')
}

function section(html: string, tag: 'header' | 'footer'): string {
  const open = html.indexOf(tag === 'header' ? '<header class="dock-header' : '<footer class="confirm-sheet-')
  const close = html.indexOf(`</${tag}>`, open)
  expect(open, tag).toBeGreaterThan(-1)
  return html.slice(open, close)
}

function inOrder(html: string, parts: string[]): void {
  const positions = parts.map((part) => {
    const at = html.indexOf(part)
    expect(at, part).toBeGreaterThan(-1)
    return at
  })
  expect(positions).toEqual([...positions].sort((a, b) => a - b))
}

describe('confirm sheet layout', () => {
  it('keeps the identity on one line with Apply before Cancel, so the dismiss control stays far right', () => {
    const head = section(sheet(), 'header')
    inOrder(head, [
      'dock-badge dock-badge-video',
      '>GENERATION<',
      '>Animate the image at @a1.</h2>',
      'class="dock-address"',
      'Queues 1 job · new cell',
      'class="dock-primary"',
      'class="dock-close"',
    ])
    expect(head).toContain('form="command-composer-form"')
    expect(head).toContain('aria-label="Cancel"')
    expect(head).toContain('<kbd aria-hidden="true">Esc</kbd>')
    expect(head).not.toContain('data-composer-dock-hide')
    expect(head).not.toContain('CHAT')
  })

  it('always shows the footer, with the keys while nothing stops Apply', () => {
    const foot = section(sheet(), 'footer')
    expect(foot).toContain('confirm-sheet-foot-ready')
    expect(foot).toContain('<strong>Ready</strong>')
    expect(foot).toContain('<kbd>⌘↵</kbd> apply from any field')
    expect(foot).not.toContain('dock-primary')
  })

  it('says why Apply is unavailable in the footer and disables the button', () => {
    const html = sheet({ validation: { blocking: 'Add a prompt', notice: null } })
    const foot = section(html, 'footer')
    expect(foot).toContain('confirm-sheet-foot-blocking')
    expect(foot).toContain('role="alert"')
    expect(foot).toContain('Can’t apply — </strong>Add a prompt')
    expect(foot).not.toContain('<strong>Ready</strong>')
    expect(section(html, 'header')).toContain('class="dock-primary" disabled=""')
    expect(section(html, 'header')).toContain('Queues 1 job · new cell')
    expect(section(sheet({ busy: true, busyLabel: 'Queueing…' }), 'header')).toContain('Queueing…')
  })

  it('shows the cost and optional actions in the footer so the title keeps its room', () => {
    const html = sheet({
      cost: createElement('strong', null, '$0.42'),
      secondaryActions: createElement(
        'button',
        { type: 'button', className: 'confirm-sheet-secondary' },
        'Extra action' as ReactNode,
      ),
    })
    const head = section(html, 'header')
    const foot = section(html, 'footer')
    expect(head).not.toContain('Extra action')
    expect(head).not.toContain('$0.42')
    inOrder(foot, ['confirm-sheet-status', 'confirm-sheet-aside', 'Extra action', 'confirm-sheet-cost', '$0.42'])
  })

  it('closes from the header and applies from a full-width footer button on a phone', () => {
    const head = renderToStaticMarkup(createElement(ConfirmSheetHeader, {
      apply: null,
      address: '@a1',
      busy: false,
      cancelLabel: 'Cancel',
      chrome: { compact: true, narrow: true, touch: true },
      effect,
      extras: null,
      icon: undefined,
      kind: 'transcribe',
      onCancel: () => undefined,
      tag: 'TRANSCRIBE',
      title: 'Transcribe interview.mov',
      titleId: 'title',
      tone: 'audio',
    }))
    expect(head).toContain('dock-badge-audio')
    expect(head).toContain('class="dock-close" aria-label="Cancel"')
    expect(head).not.toContain('<kbd')
    expect(head).not.toContain('dock-primary')
    expect(head).not.toContain('Queues 1 job')
    const foot = renderToStaticMarkup(createElement(ConfirmSheetFooter, {
      apply: createElement(ConfirmSheetWideApply, {
        applyDisabled: false,
        applyFormId: 'command-composer-form',
        applyLabel: 'Transcribe',
        busy: false,
        busyLabel: 'Queueing…',
        cost: '$0.06',
        failed: false,
      }),
      chrome: { compact: true, narrow: true, touch: true },
      cost: null,
      effect,
      hints: null,
      onDismissStatus: () => undefined,
      secondaryActions: null,
      status: { state: 'ready', message: null, dismissible: false },
      statusId: 'status',
    }))
    expect(foot).toContain('Queues 1 job · new cell')
    expect(foot).not.toContain('<kbd>')
    inOrder(foot, ['<strong>Ready</strong>', 'dock-primary-wide', '>Transcribe<', '$0.06'])
  })

  it('draws the 48px header, the one solid primary and the sans title from the dock standard', () => {
    expect(rule(headerCss, '.dock-header')).toContain('min-height: var(--dock-header-h, 48px);')
    const primary = rule(headerCss, '.dock-primary')
    expect(primary).toContain('height: 32px;')
    expect(primary).toContain('color: var(--surface-deep);')
    expect(primary).toContain('background: var(--green);')
    const title = rule(headerCss, '.dock-header > .dock-title')
    expect(title).toContain("font-family: 'Videobook Tile Sans', system-ui, sans-serif;")
    expect(title).toContain('font-size: 15px;')
    expect(title).toContain('white-space: nowrap;')
    expect(rule(headerCss, '.dock-address')).toContain('color: var(--cyan);')
    expect(rule(standardCss, ':root')).toContain('--dock-control-h: 32px;')
    expect(rule(css, '.confirm-sheet-aside')).toContain('flex-wrap: wrap;')
  })

  it('lets the header row grow in the resizable composer too', () => {
    const resizable = readFileSync(new URL('../../src/components/videobook/PaneResizeHandle.css', import.meta.url), 'utf8')
    const openAt = resizable.indexOf(".command-composer[data-resizable-review='true'] .command-composer-dock-body > .confirm-sheet {")
    expect(openAt).toBeGreaterThan(-1)
    expect(resizable.slice(openAt, resizable.indexOf('\n}', openAt))).toContain('grid-template-rows: auto minmax(0, 1fr) auto 8px;')
  })

  it('gives fingers 44px targets and no key hints on touch screens', () => {
    const header = mediaBlock(headerCss, '(pointer: coarse)')
    expect(header).toMatch(/\.dock-primary \{\s*height: 44px;/)
    expect(header).toMatch(/\.dock-header kbd,\s*\.dock-primary kbd \{\s*display: none;/)
    const tokens = mediaBlock(standardCss, '(pointer: coarse)')
    expect(tokens).toContain('--dock-header-h: 60px;')
    expect(tokens).toContain('--dock-control-h: 44px;')
    expect(tokens).toMatch(/\.dock-panel input\[type='range'\] \{\s*height: 44px;/)
    expect(mediaBlock(css, '(pointer: coarse)')).toBeTruthy()
    expect(css).toMatch(/\.confirm-sheet kbd \{\s*display: none;/)
  })

  it('turns Close into a round ✕ on a phone, drops the kind beside a title and keeps fields at 16px', () => {
    const phone = mediaBlock(headerCss, '(max-width: 600px)')
    expect(phone).toMatch(/\.dock-header-titled > \.dock-kind,/)
    expect(phone).toMatch(/\.dock-close > \.dock-close-label \{\s*display: none;/)
    expect(phone).toMatch(/\.dock-close > \.dock-close-icon \{\s*display: block;/)
    const tokens = mediaBlock(standardCss, '(max-width: 600px)')
    expect(tokens).toContain('--dock-header-h: 68px;')
    expect(tokens).toContain('--dock-field-font: 16px;')
    expect(rule(standardCss, '.dock-primary-wide')).toContain('min-height: 48px;')
  })
})
