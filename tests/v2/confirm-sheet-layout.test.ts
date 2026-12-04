import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ConfirmSheet } from '@/components/videobook/confirm/ConfirmSheet'
import { ConfirmSheetWideApply } from '@/components/videobook/confirm/ConfirmSheetActions'
import { ConfirmSheetFooter } from '@/components/videobook/confirm/ConfirmSheetFooter'
import { ConfirmSheetHeader } from '@/components/videobook/confirm/ConfirmSheetHeader'

const css = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8')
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

function rule(selector: string): string {
  const openAt = css.indexOf(`${selector} {`)
  expect(openAt, selector).toBeGreaterThan(-1)
  return css.slice(openAt, css.indexOf('\n}', openAt))
}

function mediaBlock(query: string, after: string): string {
  const from = css.indexOf(after)
  expect(from, after).toBeGreaterThan(-1)
  const openAt = css.indexOf(`@media ${query} {`, from)
  expect(openAt, query).toBeGreaterThan(-1)
  return css.slice(openAt, css.indexOf('\n}\n', openAt))
}

function section(html: string, tag: 'header' | 'footer'): string {
  const open = html.indexOf(`<${tag} class="confirm-sheet-`)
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
  it('keeps the identity and both decisions on one line, Cancel before Apply', () => {
    const head = section(sheet(), 'header')
    inOrder(head, [
      'confirm-sheet-badge confirm-sheet-badge-video',
      '>GENERATION<',
      '>Animate the image at @a1.</h2>',
      'confirm-sheet-address',
      'Queues 1 job · new cell',
      'Cancel <kbd>Esc</kbd>',
      'class="confirm-sheet-apply"',
    ])
    expect(head).toContain('form="command-composer-form"')
    expect(head).not.toContain('confirm-sheet-close')
    expect(head).not.toContain('CHAT')
  })

  it('always shows the footer, with the keys while nothing stops Apply', () => {
    const foot = section(sheet(), 'footer')
    expect(foot).toContain('confirm-sheet-foot-ready')
    expect(foot).toContain('<strong>Ready</strong>')
    expect(foot).toContain('<kbd>⌘↵</kbd> apply from any field')
    expect(foot).not.toContain('confirm-sheet-apply')
  })

  it('says why Apply is unavailable in the footer and disables the button', () => {
    const html = sheet({ validation: { blocking: 'Add a prompt', notice: null } })
    const foot = section(html, 'footer')
    expect(foot).toContain('confirm-sheet-foot-blocking')
    expect(foot).toContain('role="alert"')
    expect(foot).toContain('Can’t apply — </strong>Add a prompt')
    expect(foot).not.toContain('<strong>Ready</strong>')
    expect(section(html, 'header')).toContain('class="confirm-sheet-apply" disabled=""')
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
      actions: null,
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
    expect(head).toContain('confirm-sheet-badge-audio')
    expect(head).toContain('class="confirm-sheet-close" aria-label="Cancel"')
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
    inOrder(foot, ['<strong>Ready</strong>', 'confirm-sheet-apply-wide', '>Transcribe<', '$0.06'])
  })

  it('styles Apply as the one solid button and the title in the sans face', () => {
    const apply = rule('.confirm-sheet-actions > .confirm-sheet-apply,\n.confirm-sheet-apply-wide')
    expect(apply).toContain('color: var(--surface-deep);')
    expect(apply).toContain('background: var(--green);')
    const title = rule('.confirm-sheet-head h2')
    expect(title).toContain("font-family: 'Videobook Tile Sans', system-ui, sans-serif;")
    expect(title).toContain('font-weight: 600;')
    expect(title).toContain('white-space: nowrap;')
    expect(rule('.confirm-sheet-aside')).toContain('flex-wrap: wrap;')
  })

  it('lets the header row grow in the resizable composer too', () => {
    const resizable = readFileSync(new URL('../../src/components/videobook/PaneResizeHandle.css', import.meta.url), 'utf8')
    const openAt = resizable.indexOf(".command-composer[data-resizable-review='true'] .command-composer-dock-body > .confirm-sheet {")
    expect(openAt).toBeGreaterThan(-1)
    expect(resizable.slice(openAt, resizable.indexOf('\n}', openAt))).toContain('grid-template-rows: auto minmax(0, 1fr) auto 8px;')
  })

  it('gives fingers 44px targets and no key hints on touch screens', () => {
    const touch = mediaBlock('(pointer: coarse)', '.confirm-sheet-apply-wide {\n  display: none;')
    expect(touch).toMatch(/\.confirm-sheet-actions > button,\s*\.confirm-sheet-aside > button \{\s*min-height: 44px;/)
    expect(touch).toMatch(/\.confirm-sheet kbd \{\s*display: none;/)
    const fields = mediaBlock('(pointer: coarse)', '/* ---- shared body vocabulary ---- */')
    expect(fields).toMatch(/\.confirm-sheet select \{\s*min-height: 44px;/)
    expect(fields).toMatch(/\.confirm-sheet input\[type='range'\] \{\s*height: 44px;/)
  })

  it('gives the title the tag\'s room once the window is narrower than a desktop', () => {
    const narrow = mediaBlock('(max-width: 1100px)', '.confirm-sheet-apply-wide {\n  display: none;')
    expect(narrow).toMatch(/\.confirm-sheet-head > \.confirm-sheet-tag \{\s*display: none;/)
  })

  it('drops the tag and shows the wide Apply on a phone, with text large enough that iOS does not zoom', () => {
    const phone = mediaBlock('(max-width: 600px)', '.confirm-sheet-apply-wide {\n  display: none;')
    expect(phone).toMatch(/\.confirm-sheet-head > \.confirm-sheet-tag,\s*\.confirm-sheet-head > \.confirm-sheet-spacer \{\s*display: none;/)
    expect(phone).toMatch(/\.confirm-sheet-apply-wide \{\s*display: flex;\s*min-height: 52px;/)
    const fields = mediaBlock('(max-width: 600px)', '/* ---- shared body vocabulary ---- */')
    expect(fields).toMatch(/\.confirm-sheet textarea \{\s*font-size: 16px;/)
  })
})
