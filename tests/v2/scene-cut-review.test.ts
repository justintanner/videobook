import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SceneCutReview } from '../../src/components/videobook/confirm/SceneCutReview'
import type { SceneData } from '../../server/src/scene-cuts'
import { timelineTicks } from '../../src/videobook/timeline-ticks'

const reviewCss = readFileSync(new URL('../../src/components/videobook/confirm/SceneCutReview.css', import.meta.url), 'utf8')

const scenes: SceneData = {
  assetId: 'c1',
  durationSeconds: 30,
  fps: 30,
  cuts: [
    { t: 4.7, score: 24.8 },
    { t: 8.15, score: 11.5 },
    { t: 9.6, score: 4.2 },
    { t: 25.3, score: 4.3 },
  ],
  settles: [],
  filmstrip: null,
}

function review(): string {
  return renderToStaticMarkup(createElement(SceneCutReview, {
    cutPointsSeconds: [4.7, 8.15, 12],
    frameStep: 1 / 30,
    mediaUrl: '/files/book/video/proxy.mp4',
    onChange: () => undefined,
    scenes,
    sourceDurationSeconds: 30,
  }))
}

describe('scene cut review', () => {
  it('lists the cuts, compares the frames around the current one and decides beside them', () => {
    const html = review()
    expect(html).toContain('aria-label="Detected cuts"')
    expect(html).toContain('0 of 3 reviewed')
    expect(html).toContain('2 weaker candidates hidden')
    expect(html).toContain('camera cut · score 24.8')
    expect(html).toContain('aria-label="Frames around the cut"')
    expect(html.match(/aria-label="Cut at 0:0\d\.\d{3}"/g)).toHaveLength(8)
    expect(html).toContain('aria-label="Cut at 0:04.700" aria-pressed="true"')
    expect(html).toContain('−1 frame')
    expect(html).toContain('Keep, next <kbd>K</kbd>')
    expect(html).toContain('Remove <kbd>X</kbd>')
    expect(html).toContain('Slow ×0.25')
  })

  it('steps through cuts from a navigation row on touch screens', () => {
    const html = review()
    expect(html).toContain('aria-label="Cut navigation"')
    expect(html).toContain('aria-label="Previous cut" disabled=""')
    expect(html).toContain('aria-label="Next cut"')
    expect(html).toContain('+2 weaker')
    const tablet = reviewCss.slice(reviewCss.indexOf('@media (max-width: 1500px)'))
    expect(tablet).toMatch(/\.cut-review-list,\s*\.cut-review-title \{\s*display: none;/)
    expect(tablet).toMatch(/\.cut-review-nav \{\s*display: flex;/)
  })

  it('adds a cut at a placed playhead as well as by double-click, and marks hidden candidates', () => {
    const html = review()
    expect(html).toMatch(/<button type="button" disabled=""><svg[^>]*>.*?<\/svg>Add cut at playhead<\/button>/)
    expect(html.match(/class="cut-review-candidate"/g)).toHaveLength(2)
    expect(html).toContain('class="cut-review-flag"')
    const touch = reviewCss.slice(reviewCss.indexOf('@media (pointer: coarse)'))
    expect(touch).toMatch(/\.cut-review-tick \{\s*width: 44px;/)
  })

  it('keeps the phone decision buttons in reach at the bottom of the sheet', () => {
    const narrow = reviewCss.slice(reviewCss.indexOf('@media (max-width: 900px)'))
    expect(narrow).toMatch(/\.cut-review-decisions \{\s*position: sticky;\s*bottom: -12px;/)
  })

  it('labels the timeline at round intervals', () => {
    expect(timelineTicks(30).map((tick) => tick.label)).toEqual(['0:00', '0:05', '0:10', '0:15', '0:20', '0:25', '0:30'])
    expect(timelineTicks(8).map((tick) => tick.label)).toEqual(['0:00', '0:01', '0:02', '0:03', '0:04', '0:05', '0:06', '0:07', '0:08'])
    expect(timelineTicks(3).map((tick) => tick.label)).toEqual(['0:00.0', '0:00.5', '0:01.0', '0:01.5', '0:02.0', '0:02.5', '0:03.0'])
    expect(timelineTicks(0)).toEqual([])
  })
})
