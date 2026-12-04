import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SplitBody } from '../../src/components/videobook/confirm/bodies/SplitBody'
import { SplitBoundsCompact } from '../../src/components/videobook/confirm/bodies/SplitBounds'
import { useSplitEditor, type SplitEditorInput } from '../../src/components/videobook/confirm/bodies/useSplitEditor'
import { writeFileSync } from 'node:fs'
const DRAWER_DUMP = process.env.VIDEO_SEGMENT_SPLIT_HTML_PATH

const splitCss = readFileSync(new URL('../../src/components/videobook/confirm/bodies/SplitBody.css', import.meta.url), 'utf8')
const indexCss = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8')

function body(props: Partial<Parameters<typeof SplitBody>[0]> = {}): string {
  return renderToStaticMarkup(createElement(SplitBody, {
    cutPointsSeconds: [0.03, 0.11],
    destination: 'new',
    mediaUrl: '/files/book/video/proxy.mp4',
    onChange: () => undefined,
    onDestinationChange: () => undefined,
    outputMode: 'keep',
    selectedIndex: 1,
    sourceDurationSeconds: 30,
    sourceFps: 24,
    ...props,
  }))
}

function rule(css: string, selector: string): string {
  const openAt = css.indexOf(`${selector} {`)
  expect(openAt, selector).toBeGreaterThan(-1)
  return css.slice(openAt, css.indexOf('\n}', openAt))
}

function CompactBounds(props: SplitEditorInput) {
  return createElement(SplitBoundsCompact, { editor: useSplitEditor(props) })
}

describe('video segment split', () => {
  it('trims on one stage with loop modes, IN and OUT cards and the output beside them', () => {
    const html = body()
    if (DRAWER_DUMP) writeFileSync(DRAWER_DUMP, html)
    expect(html).toContain('data-view="trim"')
    expect(html.match(/<video/g)).toHaveLength(1)
    expect(html).toContain('controls')
    expect(html).toContain('Loop piece')
    expect(html).toContain('Across cut ±1s')
    expect(html).toContain('Slow ×0.25')
    expect(html).toContain('Sound off')
    expect(html).toContain('Keep piece')
    expect(html).toContain('Remove piece')
    expect(html).toContain('All pieces')
    expect(html).toContain('role="radiogroup" aria-label="Destination"')
    expect(html).toContain('aria-label="IN seconds"')
    expect(html).toContain('aria-label="OUT seconds"')
    expect(html).toContain('+0.01s')
    expect(html).toContain('−0.01s')
    expect(html.match(/Set at playhead/g)).toHaveLength(2)
    expect(html).toContain('aria-label="Previous frame"')
    expect(html).toContain('aria-label="Next frame"')
    expect(html).toContain('aria-label="Piece duration"')
    expect(html).toContain('<dt>Before</dt>')
    expect(html).toContain('aria-label="IN handle at 0:00.030"')
    expect(html).toContain('aria-label="OUT handle at 0:00.110"')
    expect(html).toContain('aria-label="Pieces"')
    expect(html).toContain('Split piece in half')
    expect(html).toContain('Merge with next')
    expect(html).not.toContain('Delete this cut')
    expect(html).not.toContain('aria-label="Cut point"')
    expect(html).not.toContain('type="range"')
    expect(html).toContain('0:00.030')
    expect(html).toContain('0:00.110')
  })

  it('previews the join and hatches the removed piece when removing it', () => {
    const html = body({ outputMode: 'remove' })
    expect(html).toContain('Join preview')
    expect(html).toContain('class="confirm-split-removed" data-mode="remove"')
    expect(html).toContain('removed')
  })

  it('splits around the cut inspector with the pieces listed beside it', () => {
    const html = body({ cutPointsSeconds: [15], outputMode: 'all', selectedIndex: 0, sourceFps: null })
    expect(html).toContain('data-view="split"')
    expect(html).toContain('aria-label="Cut point"')
    expect(html).toContain('aria-label="Frames around the cut"')
    expect(html).toContain('Delete this cut')
    expect(html).toContain('Apply creates 2 cells')
    expect(html).not.toContain('role="radiogroup" aria-label="Destination"')
    expect(html.indexOf('aria-label="Cut point"')).toBeLessThan(html.indexOf('aria-label="Source player"'))
    expect(html).not.toContain('aria-label="Previous frame"')
    expect(html).not.toContain('aria-label="Next frame"')
    expect(html).not.toContain('type="range"')
  })

  it('steps IN, OUT and the whole piece by a chosen step on a phone', () => {
    const html = renderToStaticMarkup(createElement(CompactBounds, {
      cutPointsSeconds: [2.5, 5],
      destination: 'new',
      onChange: () => undefined,
      outputMode: 'keep',
      selectedIndex: 1,
      sourceDurationSeconds: 8,
      sourceFps: 24,
    }))
    expect(html).toContain('aria-label="Step size"')
    expect(html).toContain('<button type="button" aria-pressed="true">1 frame</button>')
    expect(html).toContain('class="dock-stepper"')
    expect(html).toContain('aria-label="IN earlier"')
    expect(html).toContain('aria-label="OUT later"')
    expect(html).toContain('aria-label="Move piece earlier"')
    expect(html).toContain('aria-label="IN seconds"')
  })

  it('keeps its styles in its own file, out of index.css', () => {
    expect(indexCss).not.toContain('.confirm-split')
    expect(rule(splitCss, ".confirm-split[data-view='trim']")).toMatch(/'stage bounds output'\s*'timeline timeline timeline'/)
    expect(rule(splitCss, '.confirm-split-handle')).toContain('touch-action: none;')
    const nudge = rule(splitCss, '.confirm-split-nudges > button')
    expect(nudge).toContain('min-height: var(--dock-control-h);')
    expect(nudge).toContain('padding: 0 4px;')
    expect(nudge).toContain('font-size: var(--dock-control-font);')
    expect(splitCss).not.toMatch(/min-height: (2[0-9]|3[0-9]|44)px;/)
    const touch = splitCss.slice(splitCss.indexOf('@media (pointer: coarse)'))
    expect(touch).toMatch(/\.confirm-split-piece-actions > button \{\s*padding: 0 16px;/)
    const phone = splitCss.slice(splitCss.indexOf('@media (max-width: 600px)'))
    expect(phone).toMatch(/\.confirm-split-steppers \{\s*display: grid;\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/)
  })

  it('opens the composer as tall as the other editing sheets', () => {
    expect(splitCss).toMatch(/:has\(\.confirm-sheet-split\) \{\s*height: var\(--composer-review-height, min\(880px, 84dvh\)\);/)
  })
})
