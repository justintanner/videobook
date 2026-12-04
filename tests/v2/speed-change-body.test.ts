import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SpeedChangeBody } from '../../src/components/videobook/confirm/bodies/SpeedChangeBody'
import type { SpeedChangeDraft } from '../../src/videobook/speed-change-draft'

const speedCss = readFileSync(new URL('../../src/components/videobook/confirm/bodies/SpeedChangeBody.css', import.meta.url), 'utf8')
const indexCss = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8')

function body(draft: SpeedChangeDraft, mediaUrl: string | null = '/files/book/video/proxy.mp4'): string {
  return renderToStaticMarkup(createElement(SpeedChangeBody, {
    prompt: 'speed up @b6 to 1.3x',
    assetId: 'b6',
    sources: [{ assetId: 'b6', address: '@b6', durationSeconds: 3 }],
    durationSeconds: 3,
    draft,
    media: { mediaUrl, thumbnailUrl: null, unavailableReason: mediaUrl ? null : 'the source media is not loaded yet' },
    onChange: () => undefined,
  }))
}

function rule(css: string, selector: string): string {
  const openAt = css.indexOf(`${selector} {`)
  expect(openAt, selector).toBeGreaterThan(-1)
  return css.slice(openAt, css.indexOf('\n}', openAt))
}

describe('speed change body', () => {
  it('lays out the preview, the speed and what it applies to without the routed body classes', () => {
    const html = body({ speed: 1.3, targetSeconds: null, section: null })
    expect(html).not.toContain('confirm-routed')
    expect(html).toMatch(/<section class="confirm-speed-controls" aria-label="Speed">.*<strong>1\.3×<\/strong>/)
    expect(html).toContain('0.69s shorter')
    expect(html).toContain('class="confirm-speed-stage"><video')
    expect(html).toContain('controls=""')
    expect(html).toContain('<span class="confirm-speed-badge" aria-hidden="true">1.3×</span>')
    expect(html).toContain('Source duration')
    expect(html).toContain('<button type="button" aria-pressed="true">Whole clip</button>')
    expect(html).toContain('all 3.00 s')
    expect(html).toContain('Second half')
    expect(html).toContain('data-driving="speed"')
    expect(html).not.toContain('aria-label="Section start"')
  })

  it('shows the section range, its fields and the quick ranges for a section', () => {
    const html = body({ speed: 1.5, targetSeconds: null, section: { startSeconds: 1, endSeconds: 3 } })
    expect(html).toContain('<button type="button" aria-pressed="true">A section</button>')
    expect(html).toContain('aria-label="Section start"')
    expect(html).toContain('Start (s)')
    expect(html).toContain('End (s)')
    expect(html).toContain('0:01–0:03')
    expect(html).toContain('<button type="button" aria-pressed="true">1.5×</button>')
  })

  it('explains a missing preview and a blocked speed in place', () => {
    const html = body({ speed: 1, targetSeconds: null, section: null }, null)
    expect(html).toContain('Preview unavailable — the source media is not loaded yet.')
    expect(html).toContain('1× changes nothing. Pick another speed.')
  })

  it('keeps its styles in its own file, out of index.css, with touch targets', () => {
    expect(indexCss).not.toContain('.confirm-speed')
    expect(rule(speedCss, '.confirm-speed')).toMatch(/'preview speed scope'\s*'source speed scope'/)
    const presets = rule(speedCss, '.confirm-speed-presets > button,\n.confirm-speed-quick > button')
    expect(presets).toContain('min-height: var(--dock-control-h);')
    expect(presets).toContain('font-size: var(--dock-control-font);')
    expect(speedCss).not.toMatch(/min-height: (3[0-9]|4[0-8])px;/)
  })
})
