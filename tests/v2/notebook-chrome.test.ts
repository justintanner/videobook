import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { notebookGrid, notebookGridDetailScale } from '../../src/videobook/notebook-grid'

const css = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8')
const app = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8')
const timelineCss = readFileSync(new URL('../../src/components/videobook/TimelineEditor.css', import.meta.url), 'utf8')
const fullscreen = readFileSync(new URL('../../src/components/videobook/NotebookMediaFullscreen.tsx', import.meta.url), 'utf8')
const indexHtml = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
const postsCss = readFileSync(new URL('../../src/components/videobook/Posts.css', import.meta.url), 'utf8')
const wired = readFileSync(new URL('../../src/components/videobook/NotebookWired.css', import.meta.url), 'utf8')
const generationCss = readFileSync(new URL('../../src/components/videobook/confirm/bodies/GenerationBody.css', import.meta.url), 'utf8')
const dockStandardCss = readFileSync(new URL('../../src/components/videobook/dock/dock-standard.css', import.meta.url), 'utf8')
const dockHeaderCss = readFileSync(new URL('../../src/components/videobook/dock/DockHeader.css', import.meta.url), 'utf8')
const mediaCss = readFileSync(new URL('../../src/components/videobook/MediaCellInspector.css', import.meta.url), 'utf8')

function braceBlock(source: string, openAt: number): string {
  const bodyStart = source.indexOf('{', openAt)
  if (bodyStart < 0) {
    throw new Error('missing opening brace')
  }
  let depth = 0
  for (let index = bodyStart; index < source.length; index += 1) {
    const character = source[index]
    if (character === '{') depth += 1
    else if (character === '}') {
      depth -= 1
      if (depth === 0) return source.slice(bodyStart + 1, index)
    }
  }
  throw new Error('unclosed block')
}

function rule(source: string, selector: string): string {
  const needle = `${selector} {`
  const openAt = source.indexOf(needle)
  if (openAt < 0) {
    throw new Error(`missing rule ${selector}`)
  }
  return braceBlock(source, openAt)
}

function declaration(block: string, property: string): string {
  const match = block.match(new RegExp(`(?:^|\\n)\\s*${property}:\\s*([^;]+);`))
  if (!match?.[1]) {
    throw new Error(`missing ${property}`)
  }
  return match[1].trim()
}

function pixelCount(value: string): number {
  const match = value.match(/^(-?\d+(?:\.\d+)?)px$/)
  if (!match?.[1]) {
    throw new Error(`not a px value: ${value}`)
  }
  return Number(match[1])
}


describe('tile fonts', () => {
  it('loads the tile weights under tile-only names so the rest of the app keeps its fonts', () => {
    const googleFonts = indexHtml.match(/https:\/\/fonts\.googleapis\.com\/css2\?[^"]+/u)?.[0] ?? ''
    expect(googleFonts).toContain('family=JetBrains+Mono:wght@400;700&')
    expect(googleFonts).not.toContain('Inter')
    const faces = [...css.matchAll(/@font-face \{([^}]*)\}/gu)].map((match) => match[1] ?? '')
    const mono = faces.filter((face) => face.includes("font-family: 'Videobook Tile Mono'"))
    const sans = faces.filter((face) => face.includes("font-family: 'Videobook Tile Sans'"))
    expect(mono.length).toBeGreaterThan(0)
    expect(mono.every((face) => face.includes('font-weight: 400 700;') && face.includes('https://fonts.gstatic.com/s/jetbrainsmono/'))).toBe(true)
    expect(sans.length).toBeGreaterThan(0)
    expect(sans.every((face) => face.includes('font-weight: 400 700;') && face.includes('https://fonts.gstatic.com/s/inter/'))).toBe(true)
    expect(faces.some((face) => /font-family: '(?:JetBrains Mono|Inter)'/u.test(face))).toBe(false)
    expect(declaration(rule(css, ':root'), 'font-family')).toBe("'JetBrains Mono', 'SFMono-Regular', Consolas, monospace")
    expect(declaration(rule(css, '\n.cell-node'), 'font-family')).toMatch(/^'Videobook Tile Mono', 'JetBrains Mono'/u)
    expect(declaration(rule(css, '.cell-ref-address-draggable::after'), 'font-family')).toBe("'Videobook Tile Sans', system-ui, sans-serif")
    const tileStacks = [...css.matchAll(/font-family: ([^;]*'JetBrains Mono'[^;]*);/gu)].map((match) => match[1] ?? '')
    expect(tileStacks.filter((stack) => !stack.startsWith("'Videobook Tile Mono'"))).toEqual(["'JetBrains Mono', 'SFMono-Regular', Consolas, monospace"])
    expect([...postsCss.matchAll(/font-family:\s*([^;]*JetBrains Mono[^;]*);/gu)].every((match) => match[1]?.startsWith("'Videobook Tile Mono'"))).toBe(true)
  })
})
describe('notebook chrome tokens', () => {
  it('keeps grid origins at zero so the chrome inset owns the gutter', () => {
    const shell = rule(css, '.app-shell')
    const gutter = declaration(shell, '--app-gutter')
    expect(pixelCount(gutter)).toBe(28)
    expect(notebookGrid.originX).toBe(0)
    expect(notebookGrid.originY).toBe(0)
    expect(pixelCount(declaration(shell, '--app-gap'))).toBe(10)
  })

  it('routes header, composer, and canvas chrome through the gutter token', () => {
    expect(declaration(rule(css, '.brand-project-home'), 'padding'))
      .toContain('var(--app-gutter)')
    expect(declaration(rule(css, '.header-navigation'), 'margin-right'))
      .toBe('var(--app-gutter)')
    const composer = rule(css, '.command-composer')
    expect(declaration(composer, 'left')).toBe('var(--app-gutter)')
    expect(declaration(composer, 'right')).toBe('var(--app-gutter)')
    expect(declaration(composer, 'bottom')).toBe('var(--app-gutter)')
    const canvas = rule(css, '.canvas')
    expect(declaration(canvas, '--notebook-chrome-inset')).toBe('var(--app-gutter)')
    expect(declaration(canvas, '--notebook-chrome-top')).toBe('8px')
    expect(rule(css, '.notebook-flow-frame')).not.toContain('margin-top')
    expect(canvas).not.toContain('padding-bottom')
  })

  it('pads every cell band from one detail-scaled gutter', () => {
    // Anchored on a line start: the review rules' `> .cell-node {` come first.
    const cell = rule(css, '\n.cell-node')
    expect(declaration(cell, '--cell-gutter'))
      .toBe('calc(22px * var(--notebook-detail-scale, 1))')
    expect(declaration(cell, '--cell-gutter-tight'))
      .toBe('calc(14px * var(--notebook-detail-scale, 1))')
    const header = rule(css, '.cell-node-header')
    expect(declaration(header, 'min-height'))
      .toBe('max(36px, calc(24px * var(--notebook-detail-scale, 1)))')
    expect(declaration(header, 'padding')).toBe('3px var(--cell-gutter)')
    expect(declaration(rule(css, '\n.cell-copy-text'), 'padding'))
      .toBe('var(--cell-gutter-tight) var(--cell-gutter)')
    expect(declaration(rule(css, '.cell-copy-analysis'), 'padding'))
      .toBe('12px var(--cell-gutter)')
    expect(declaration(rule(css, '.cell-media-rail'), 'padding'))
      .toBe('0 var(--cell-gutter)')
  })

  it('draws cells flat, with no resting drop shadow and no scrim over media', () => {
    const cell = rule(css, '\n.cell-node')
    expect(cell).not.toMatch(/(?:^|\n)\s*box-shadow:/u)
    expect(declaration(cell, 'height')).toBe(`var(--notebook-cell-height, ${notebookGrid.cellHeight}px)`)
    expect(pixelCount(declaration(cell, 'width'))).toBe(notebookGrid.cellWidth)
    expect(css).not.toContain('.cell-node-media-tile .cell-media::after')
    expect(declaration(rule(css, '.cell-media-rail'), 'background')).not.toContain('gradient')
    const tileFooter = rule(css, '.cell-node-media-tile .cell-node-footer')
    expect(declaration(tileFooter, 'position')).toBe('relative')
    expect(declaration(tileFooter, 'background')).toBe('var(--surface)')
  })

  it('hangs link badges off the card edges without crossing the gutter', () => {
    const overhang = css.match(/\n\s*--route-overhang:\s*([^;]+);/u)?.[1]
    expect(overhang).toBe('min(14px * var(--notebook-detail-scale, 1), 14px)')
    const knockout = Number(declaration(rule(css, '.cell-route-badge'), 'padding').match(/^calc\((\d+)px \*/u)?.[1])
    const frameOverhang = pixelCount(overhang?.match(/(\d+px)\)$/u)?.[1] ?? '') - 1 - knockout
    expect(frameOverhang).toBe(11)
    expect(2 * frameOverhang).toBeLessThan(notebookGrid.gap)
    expect(declaration(rule(css, '.cell-route-badge-incoming'), 'top')).toBe('calc(-1 * var(--route-overhang))')
    const outgoing = rule(css, '.cell-route-badge-outgoing')
    expect(declaration(outgoing, 'flex')).toBe('none')
    expect(declaration(outgoing, 'margin-bottom')).toBe('calc(-1 * var(--route-overhang))')
    expect(declaration(outgoing, 'margin-right')).toBe('calc(-5px * var(--notebook-detail-scale, 1) - var(--route-overhang-side))')
    expect(declaration(outgoing, 'margin-left')).toBe('calc(-4px * var(--notebook-detail-scale, 1))')
    expect(css).toContain('padding: 0 calc(5px * var(--notebook-detail-scale, 1)) 0 calc(16px * var(--notebook-detail-scale, 1));')
    expect(declaration(rule(css, '.cell-route-badge-fill'), 'font-family')).toContain('JetBrains Mono')
    expect(css).not.toContain('.cell-node-has-inputs:not(.cell-node-media-tile):not(.cell-node-generation) .cell-node-header')
    expect(css).not.toContain('.cell-node:not(.cell-node-generation) .cell-node-header')
  })

  it('starts the incoming tab on the cell gutter, clear of the corner mark at every zoom', () => {
    const incoming = rule(css, '.cell-route-badge-incoming')
    expect(declaration(incoming, 'left')).toBe('calc(var(--cell-gutter) - 2px * var(--route-scale))')
    expect(declaration(incoming, 'max-width')).toBe('calc(100% - var(--cell-gutter) - 2px * var(--route-scale))')
    const badge = rule(css, '.cell-route-badge')
    expect(declaration(badge, '--route-scale')).toBe('var(--notebook-detail-scale, 1)')
    const knockout = Number(declaration(badge, 'padding').match(/^calc\((\d+)px \* var\(--route-scale\)\)$/u)?.[1])
    const gutter = Number(declaration(rule(css, '\n.cell-node'), '--cell-gutter').match(/^calc\((\d+)px \*/u)?.[1])
    const corner = rule(css, '.cell-node::before')
    expect(declaration(corner, 'left')).toBe('-1px')
    expect(declaration(corner, 'height')).toBe(declaration(corner, 'width'))
    const arm = pixelCount(declaration(corner, 'width').match(/^min\((\d+px), calc\(\d+px \* var\(--notebook-detail-scale, 1\)\)\)$/u)?.[1] ?? '')
    expect(knockout).toBe(2)
    expect(gutter).toBe(22)
    expect(arm).toBe(17)
    for (const zoom of [0.4, 0.5, 0.75, 0.89, 1, 1.25, 1.5, 2]) {
      const scale = notebookGridDetailScale(zoom)
      const armEnd = Math.min(arm, arm * scale) - 1
      const tabStart = (gutter - knockout) * scale
      expect((tabStart - armEnd) * zoom).toBeGreaterThanOrEqual(3)
    }
  })

  it('shows whole metadata items in the footer and beside the audio duration', () => {
    const meta = rule(css, '.cell-media-badges,\n.cell-node-footer-meta')
    expect(declaration(meta, 'flex')).toBe('1 1 0')
    expect(declaration(meta, 'flex-wrap')).toBe('wrap')
    expect(declaration(meta, 'height')).toBe('1.5em')
    expect(declaration(meta, 'overflow')).toBe('hidden')
    expect(declaration(rule(css, '\n.cell-media-badge'), 'flex')).toBe('none')
    expect(declaration(rule(css, '.cell-media-meter'), 'flex')).toBe('none')
    expect(declaration(rule(css, '.cell-node-footer-meter'), 'flex')).toBe('none')
    expect(declaration(rule(css, '.cell-media-badges::before,\n.cell-node-footer-meta::before'), 'width')).toBe('0')
    const flag = rule(css, '\n.cell-state-flag')
    expect(declaration(flag, 'flex')).toBe('0 1 auto')
    expect(declaration(flag, 'min-width')).toBe('0')
    expect(declaration(flag, 'white-space')).toBe('nowrap')
    expect(declaration(flag, 'font-size')).toBe('calc(10px * var(--notebook-detail-scale, 1))')
    expect(declaration(rule(css, '.cell-state-flag > span'), 'text-overflow')).toBe('ellipsis')
    expect(css).not.toContain('.cell-status-slot')
    expect(css).not.toContain('.cell-ref-grip')
  })

  it('rings the primary selection twice as wide as the rest of a multi-selection', () => {
    expect(declaration(rule(css, '\n.cell-node-selected'), 'box-shadow').replace(/\s+/gu, ' '))
      .toBe('0 0 0 2px var(--selection-accent), 0 0 22px rgba(79, 183, 125, 0.22)')
    expect(declaration(rule(css, '.cell-node-selected:not(.cell-node-primary)'), 'box-shadow'))
      .toBe('0 0 0 1px rgba(79, 183, 125, 0.3)')
    expect(declaration(rule(css, '.cell-node-primary .cell-context-menu-trigger'), 'opacity')).toBe('1')
  })

  it('prints generation settings as plain text so a dense header keeps one line', () => {
    // Outlined chips are what wrapped GEN VID · 10s · adaptive onto a second
    // line once the gutter grew.
    const setting = rule(css, '.cell-aspect-ratio')
    expect(setting).not.toContain('border')
    expect(setting).not.toContain('padding')
    expect(declaration(setting, 'white-space')).toBe('nowrap')
    expect(declaration(rule(css, '.cell-aspect-ratio + .cell-aspect-ratio::before'), 'content'))
      .toBe("'·'")
  })

  it('runs the grid under the composer and chat input without fading it', () => {
    const scroll = rule(css, '.notebook-horizontal-scroll')
    expect(declaration(scroll, 'padding-bottom')).toBe('var(--notebook-scroll-reserve, 0px)')
    expect(scroll).not.toContain('mask-image')
    expect(rule(css, '.canvas')).not.toContain('--notebook-fade-height')
    expect(app).toContain('bottomReserve: notebookSurface.bottomReserve')
    expect(app).toContain("'--notebook-scroll-reserve'")
    expect(declaration(rule(css, '.command-composer'), 'background')).toBe('transparent')
    const glass = rule(css, '.command-composer::before')
    expect(declaration(glass, 'background')).toBe('rgba(5, 21, 13, 0.8)')
    expect(declaration(glass, 'backdrop-filter')).toBe('blur(10px)')
    expect(declaration(glass, 'z-index')).toBe('-1')
    expect(rule(wired, '.notebook-flow,\n.cell-jobs-panel')).toContain('--wired-bg: var(--surface-deep);')
  })

  it('labels every empty square with its address where a card shows its own', () => {
    const label = rule(wired, '.notebook-flow .notebook-grid-square > .notebook-grid-square-label')
    expect(label).not.toContain('visibility')
    expect(declaration(label, 'right')).toBe('calc(12px * var(--notebook-detail-scale, 1))')
    expect(declaration(label, 'color')).toBe('var(--wired-address)')
    expect(declaration(rule(wired, '.notebook-flow .notebook-grid-square-occupied > .notebook-grid-square-label'), 'visibility'))
      .toBe('hidden')
    const board = readFileSync(new URL('../../src/components/videobook/NotebookGridBoard.tsx', import.meta.url), 'utf8')
    expect(board).toContain("' notebook-grid-square-occupied'")
  })

  it('keeps equal gutters as scroll padding so groups can overflow top, left and right', () => {
    const scroll = rule(css, '.notebook-horizontal-scroll')
    expect(declaration(scroll, 'margin')).toBe('0')
    expect(declaration(scroll, 'height')).toBe('100%')
    expect(declaration(scroll, 'box-sizing')).toBe('border-box')
    expect(declaration(scroll, 'padding-top')).toBe('var(--notebook-chrome-top)')
    expect(declaration(scroll, 'padding-right'))
      .toBe('calc(var(--notebook-chrome-inset) - var(--notebook-scrollbar-size))')
    expect(declaration(scroll, 'padding-left')).toBe('var(--notebook-chrome-inset)')
    expect(declaration(scroll, 'overflow-x')).toBe('hidden')
    expect(declaration(scroll, 'overflow-y')).toBe('auto')
    expect(declaration(scroll, 'scrollbar-gutter')).toBe('stable')
    expect(declaration(scroll, 'scrollbar-width')).toBe('auto')
    expect(declaration(scroll, 'scrollbar-color')).toBe('auto')
    const bar = rule(css, '.notebook-horizontal-scroll::-webkit-scrollbar')
    expect(declaration(bar, 'width')).toBe('var(--notebook-scrollbar-size)')
    expect(declaration(bar, 'height')).toBe('var(--notebook-scrollbar-size)')
    expect(declaration(rule(css, '.canvas'), '--notebook-scrollbar-size'))
      .toBe('10px')
    expect(declaration(rule(css, '.notebook-flow.react-flow'), 'overflow')).toBe('visible !important')
    const viewport = rule(css, '.notebook-flow .react-flow__viewport')
    expect(declaration(viewport, 'width')).toBe('0')
    expect(declaration(viewport, 'height')).toBe('0')
  })

  it('fits the grid to the width on desktop and keeps the phone floor scrollable', () => {
    expect(declaration(rule(css, '.canvas'), '--notebook-minimum-zoom')).toBe('0')
    const phone = braceBlock(css, css.indexOf('@media (max-width: 720px) {'))
    expect(declaration(rule(phone, '.canvas'), '--notebook-minimum-zoom')).toBe('0.5')
    expect(declaration(rule(phone, '.notebook-horizontal-scroll'), 'overflow-x')).toBe('auto')
    expect(css).not.toContain('.canvas-zoom-panel')
  })

  it('does not reserve a side column for notebook inspector chrome', () => {
    const shell = rule(css, '.app-shell')
    expect(declaration(shell, 'grid-template')).toBe(
      'auto minmax(0, 1fr) / minmax(0, 1fr)',
    )
    expect(shell).not.toContain('--inspector-width')
    expect(css).not.toContain('.app-shell.inspector-hidden')
    expect(declaration(rule(css, '.app-screen-notebook .command-composer'), 'right'))
      .toBe('var(--app-gutter)')
    expect(app).toContain('composer-notebook-dock')
    expect(app).toContain('contextualContent={notebookDockContent}')
    expect(app).not.toContain('className="inspector-reopen"')
  })

  it('splits fullscreen into a full-bleed viewer and a three-column image editor, and gives the timeline editor side columns it can hide', () => {
    expect(fullscreen).toContain("editing ? 'image-editor' : 'media-viewer'")
    expect(fullscreen).not.toContain('dockPortal')
    expect(declaration(rule(css, '.media-fullscreen-stage'), 'inset')).toBe('0')
    expect(declaration(rule(css, '.notebook-media-fullscreen.image-editor'), 'grid-template-columns'))
      .toBe('76px minmax(0, 1fr) minmax(320px, 400px)')
    expect(rule(timelineCss, '.timeline-editor-main')).toContain("'library preview inspector' 'timeline timeline timeline'")
    expect(rule(timelineCss, '.timeline-editor-main.tools-hidden')).toContain("'preview' 'timeline'")
  })

  it('keeps confirm sheet actions outside the scrollable body', () => {
    const sheet = rule(css, '.confirm-sheet')
    expect(declaration(sheet, 'display')).toBe('grid')
    expect(declaration(sheet, 'grid-template-rows')).toBe('auto minmax(0, 1fr) auto')
    const body = rule(css, '.confirm-sheet-body')
    expect(declaration(body, 'min-height')).toBe('0')
    expect(declaration(body, 'overflow')).toBe('auto')
    const foot = rule(css, '.confirm-sheet-foot')
    expect(declaration(foot, 'display')).toBe('flex')
    expect(declaration(foot, 'flex-wrap')).toBe('wrap')
  })

  it('keeps the generation body responsive arrangements', () => {
    const editor = rule(generationCss, '.confirm-generation')
    expect(declaration(editor, 'grid-template-areas').replace(/\s+/g, ' '))
      .toBe(`'inputs editor source'`)
    expect(declaration(editor, 'grid-template-columns').replace(/\s+/g, ' '))
      .toBe('var(--generation-review-inputs-width) minmax(0, 1fr) var(--generation-review-payload-width)')
    const source = rule(generationCss, ".confirm-generation[data-view='source']")
    expect(declaration(source, 'grid-template-areas').replace(/\s+/g, ' '))
      .toBe(`'inputs dolt mcp'`)
    expect(declaration(source, 'grid-template-columns'))
      .toBe('var(--generation-review-inputs-width) minmax(0, 1fr) minmax(0, 1fr)')
    expect(declaration(editor, '--generation-review-inputs-width')).toBe('minmax(260px, 340px)')
    expect(declaration(editor, '--generation-review-payload-width')).toBe('minmax(280px, 380px)')
    expect(declaration(editor, 'gap')).toBe('16px')
    const touch = braceBlock(generationCss, generationCss.indexOf('@media (pointer: coarse) and (min-width: 901px) {'))
    expect(declaration(rule(touch, ".confirm-generation[data-view='form']"), 'grid-template-areas').replace(/\s+/g, ' '))
      .toBe(`'inputs editor' 'inputs source'`)
    const folded = braceBlock(generationCss, generationCss.indexOf('@media (pointer: coarse), (max-width: 900px) {'))
    expect(declaration(
      rule(folded, ".confirm-generation[data-view='form'] > .generation-review-source-section:not([data-open='true']) > .generation-review-json"),
      'display',
    )).toBe('none')
    const narrow = braceBlock(generationCss, generationCss.indexOf('@media (max-width: 900px) {'))
    expect(declaration(rule(narrow, '.confirm-generation'), 'grid-template-columns'))
      .toBe('minmax(0, 1fr)')
    expect(declaration(rule(narrow, '.confirm-generation'), 'align-self')).toBe('start')
    expect(declaration(rule(narrow, ".confirm-generation[data-view='source']"), 'grid-template-areas').replace(/\s+/g, ' '))
      .toBe(`'inputs' 'dolt' 'mcp'`)
    expect(css).not.toContain('.confirm-generation')
  })

  it('sizes generation review source cards like the dock input slots', () => {
    const preview = rule(generationCss, '.generation-review-source-preview')
    expect(declaration(preview, 'width')).toBe('64px')
    expect(declaration(preview, 'height')).toBe('36px')
    const media = rule(
      generationCss,
      '.generation-review-source-preview > .media-library-asset-placeholder',
    )
    expect(declaration(media, 'height')).toBe('36px')
    expect(declaration(media, 'object-fit')).toBe('cover')
    expect(declaration(rule(generationCss, '.generation-review-source'), 'min-height')).toBe('48px')
    expect(declaration(rule(generationCss, '.generation-review-text-input'), 'min-height'))
      .toBe('48px')
    expect(declaration(rule(generationCss, '.generation-review-source-add'), 'min-height'))
      .toBe('40px')
  })

  it('lets the generation settings grow instead of clipping', () => {
    expect(declaration(rule(generationCss, '.confirm-generation'), 'grid-template-rows'))
      .toBe('auto')
    const settings = rule(generationCss, '.generation-review-settings')
    expect(declaration(settings, 'grid-template-columns'))
      .toBe('repeat(auto-fit, minmax(min(100%, 150px), 1fr))')
    expect(declaration(settings, 'min-height')).toBe('0')
    expect(settings).not.toContain('overflow')
    const section = rule(generationCss, '.generation-review-settings-section')
    expect(declaration(section, 'grid-template-rows')).toBe('minmax(0, 1fr)')
    expect(css).not.toContain('.inspector-generation-primary')
  })

  it('drops the UA outline on the notebook canvas without a global * focus wipe', () => {
    expect(css).not.toMatch(/\*\s*(?:,[^{]+)?\{[^}]*outline:\s*none/)
    const focusRule = [...css.matchAll(
      /([^{}]+?)\s*\{([^{}]*outline:\s*none[^{}]*)\}/g,
    )].find((match) => match[1]?.includes('.notebook-horizontal-scroll:focus'))
    expect(focusRule?.[1]).toContain('.media-library-results:focus')
    expect(focusRule?.[1]).toContain('.analysis-cell-output-json-scroll:focus')
    expect(focusRule?.[1]).toContain('.inspector-analysis-json-scroll:focus')
    expect(declaration(focusRule?.[2] ?? '', 'outline')).toBe('none')
    const controlFocus = rule(css, 'textarea:focus-visible')
    expect(declaration(controlFocus, 'outline')).toBe('1px solid var(--green)')
  })

  it('sizes the fullscreen close and editor icon buttons alike', () => {
    const buttons = rule(css, '.media-fullscreen-edit,\n.notebook-media-capture-button,\n.notebook-media-fullscreen-close,\n.image-editor-icon-button')
    expect(pixelCount(declaration(buttons, 'height'))).toBe(42)
    expect(pixelCount(declaration(buttons, 'min-width'))).toBe(42)
    expect(declaration(rule(css, '.notebook-media-fullscreen-actions'), 'display'))
      .toBe('flex')
    expect(css).not.toContain('.notebook-media-more-actions')
    expect(css).not.toContain('notebook-subject-panel[data-collapsed')
  })

  it('gives every docked panel one 48px header row from the dock tokens', () => {
    const composer = rule(css, '.command-composer')
    expect(declaration(composer, '--dock-h')).toBe('min(560px, 56dvh)')
    expect(composer).not.toContain('--dock-header-h')
    expect(declaration(rule(dockStandardCss, ':root'), '--dock-header-h')).toBe('48px')
    expect(declaration(rule(dockHeaderCss, '.dock-header'), 'min-height')).toBe('var(--dock-header-h, 48px)')
    expect(declaration(rule(mediaCss, '.inspector-media-row-content'), '--media-row-h')).toBe(
      'calc(var(--dock-h, 560px) - var(--dock-header-h, 48px) - 2 * var(--dock-body-pad, 16px))',
    )
    expect(declaration(rule(mediaCss, '.inspector-media-row-content'), 'padding')).toBe('var(--media-row-pad) 0')
    expect(declaration(rule(mediaCss, '.inspector-media-body'), 'padding')).toBe('0 var(--dock-body-pad, 16px)')
    expect(css).not.toContain('.inspector-media-row-content {')
    expect(app).not.toContain('<ComposerHistoryControls />')
    expect(fullscreen).not.toContain('<ComposerHistoryControls />')
  })

  it('gives every docked panel the same Close, far right in its own header', () => {
    const close = rule(dockHeaderCss, '.dock-close')
    expect(pixelCount(declaration(close, 'height'))).toBe(32)
    expect(css).not.toContain('.composer-dock-close')
    expect(css).not.toContain('.command-composer-dock-bar')
    expect(app).toMatch(/<ComposerDockClose\s/)
    expect(app).toMatch(/<DockHeader\s/)
  })

  it('overrides only the gutter token at the 720px breakpoint', () => {
    const queryAt = css.indexOf('@media (max-width: 720px) {')
    expect(queryAt).toBeGreaterThan(-1)
    const mobile = braceBlock(css, queryAt)
    const mobileGap = declaration(rule(css, '.app-shell'), '--app-gap')
    expect(declaration(rule(mobile, '.app-shell'), '--app-gutter')).toBe(mobileGap)
  })
})

describe('notebook touch scrolling', () => {
  const xyflowCss = readFileSync(new URL('../../node_modules/@xyflow/react/dist/style.css', import.meta.url), 'utf8')

  function coarseNotebookBlock(): { block: string; at: number } {
    const query = '@media (pointer: coarse) {'
    for (let at = css.indexOf(query); at >= 0; at = css.indexOf(query, at + 1)) {
      const block = braceBlock(css, at)
      if (block.includes('.notebook-flow .react-flow__node')) return { block, at }
    }
    throw new Error('missing coarse pointer notebook block')
  }

  it('lets a touch on an empty square pan the scroll instead of the pane swallowing it', () => {
    expect(declaration(rule(xyflowCss, '.react-flow__pane'), 'touch-action')).toBe('none')
    expect(declaration(rule(css, '.notebook-flow .react-flow__pane'), 'touch-action')).toBe('pan-x pan-y')
  })

  it('keeps every layer under a coarse pointer scrollable in both axes', () => {
    const { block, at } = coarseNotebookBlock()
    expect(block).toContain('.notebook-flow,\n  .notebook-flow .react-flow__renderer,\n  .notebook-flow .react-flow__pane {')
    expect(declaration(rule(block, '.notebook-flow .react-flow__pane'), 'touch-action')).toBe('pan-x pan-y')
    expect(declaration(rule(block, '.notebook-flow .react-flow__node'), 'touch-action')).toBe('pan-x pan-y !important')
    const address = rule(block, '.cell-ref-address-draggable')
    expect(declaration(address, 'touch-action')).toBe('pan-x pan-y')
    expect(declaration(address, 'cursor')).toBe('default')
    expect(declaration(rule(block, '.notebook-horizontal-scroll'), '-webkit-overflow-scrolling')).toBe('touch')
    expect(declaration(rule(css, '.cell-ref-address-draggable'), 'touch-action')).toBe('none')
    expect(at).toBeGreaterThan(css.indexOf('.cell-ref-address-draggable {'))
  })

  it('lets a phone scroll the last column fully into view, group frame and outgoing badge included', () => {
    const phone = braceBlock(css, css.indexOf('@media (max-width: 720px) {'))
    const phoneScroll = rule(phone, '.notebook-horizontal-scroll')
    expect(declaration(phoneScroll, 'overflow-x')).toBe('auto')
    expect(declaration(phoneScroll, 'padding-right'))
      .toBe('calc(var(--notebook-chrome-inset) + var(--notebook-scrollbar-size))')
    expect(declaration(rule(css, '.notebook-flow.react-flow'), 'overflow')).toBe('visible !important')
    expect(css.indexOf('.notebook-flow.react-flow {')).toBeLessThan(css.indexOf('@media (max-width: 720px) {'))
  })
})

describe('cell menu trigger on touch', () => {
  function coarseTriggerBlock(): { block: string; at: number } {
    const query = '@media (pointer: coarse) {'
    for (let at = css.indexOf(query); at >= 0; at = css.indexOf(query, at + 1)) {
      const block = braceBlock(css, at)
      if (block.includes('.cell-context-menu-trigger {')) return { block, at }
    }
    throw new Error('missing coarse pointer menu trigger block')
  }

  function detailPixels(value: string): number {
    const match = value.match(/^calc\((\d+(?:\.\d+)?)px \* var\(--notebook-detail-scale, 1\)\)$/u)
    if (!match?.[1]) throw new Error(`not a detail-scaled px value: ${value}`)
    return Number(match[1])
  }

  it('keeps the 28px desktop trigger for a fine pointer', () => {
    const base = rule(css, '\n.cell-context-menu-trigger')
    expect(declaration(base, 'width')).toBe('28px')
    expect(declaration(base, 'height')).toBe('28px')
    expect(declaration(base, 'opacity')).toBe('0.72')
  })

  it('draws the trigger at least 32px on screen at the phone zoom and above, visible without a hover', () => {
    const { block, at } = coarseTriggerBlock()
    expect(at).toBeGreaterThan(css.indexOf('\n.cell-context-menu-trigger {'))
    const trigger = rule(block, '.cell-context-menu-trigger')
    const icon = rule(block, '.cell-context-menu-trigger > svg')
    for (const zoom of [0.5, 0.75, 1]) {
      const screen = notebookGridDetailScale(zoom) * zoom
      expect(detailPixels(declaration(trigger, 'width')) * screen).toBeGreaterThanOrEqual(32)
      expect(detailPixels(declaration(trigger, 'height')) * screen).toBeGreaterThanOrEqual(32)
      expect(detailPixels(declaration(icon, 'width')) * screen).toBe(16)
      expect(detailPixels(declaration(icon, 'height')) * screen).toBe(16)
    }
    expect(Number(declaration(trigger, 'opacity'))).toBeGreaterThanOrEqual(0.88)
  })

  it('grows the header for the larger trigger so it never shrinks below the touch target', () => {
    const wiredQuery = '@media (pointer: coarse) {'
    const block = braceBlock(wired, wired.indexOf(wiredQuery))
    const header = rule(block, '.notebook-flow .cell-node-header')
    const trigger = rule(block, '.notebook-flow .cell-node-header .cell-context-menu-trigger')
    expect(declaration(header, 'height')).toBe('calc(36px * var(--s))')
    expect(declaration(trigger, 'width')).toBe('calc(32px * var(--s))')
    expect(declaration(trigger, 'height')).toBe('calc(32px * var(--s))')
    expect(declaration(rule(wired, '\n.notebook-flow .cell-node'), '--s')).toBe('var(--notebook-detail-scale, 1)')
  })
})

describe('Move to slot chrome', () => {
  it('lets a tap inside a tile reach only the tile while a cell moves', () => {
    expect(declaration(rule(css, '.notebook-flow-moving .react-flow__node *'), 'pointer-events')).toBe('none !important')
    expect(declaration(rule(css, '.react-flow__node.notebook-move-source'), 'outline'))
      .toBe('calc(2px * var(--notebook-detail-scale, 1)) dashed var(--green)')
    expect(declaration(rule(css, '.notebook-grid-square-move-target'), 'border'))
      .toBe('calc(1px * var(--notebook-detail-scale, 1)) dashed rgba(114, 231, 170, 0.6)')
  })

  it('floats the move bar over the canvas with a Cancel target of at least 32px', () => {
    const bar = rule(css, '.notebook-move-bar')
    expect(declaration(bar, 'position')).toBe('absolute')
    expect(declaration(bar, 'top')).toBe('var(--notebook-chrome-gap)')
    expect(Number(declaration(bar, 'z-index'))).toBeGreaterThan(Number(declaration(rule(css, '.inspector-reopen'), 'z-index')))
    const cancel = rule(css, '.notebook-move-bar > button')
    expect(pixelCount(declaration(cancel, 'min-width'))).toBeGreaterThanOrEqual(32)
    expect(pixelCount(declaration(cancel, 'min-height'))).toBeGreaterThanOrEqual(32)
  })
})

describe('compact mobile top bar', () => {
  const usageCss = readFileSync(new URL('../../src/components/videobook/BookUsageCounter.css', import.meta.url), 'utf8')
  const usageTsx = readFileSync(new URL('../../src/components/videobook/BookUsageCounter.tsx', import.meta.url), 'utf8')
  const toolbarTsx = readFileSync(new URL('../../src/components/videobook/NotebookToolbar.tsx', import.meta.url), 'utf8')

  function mediaBlocks(source: string, query: string): string[] {
    const blocks: string[] = []
    for (let at = source.indexOf(`${query} {`); at >= 0; at = source.indexOf(`${query} {`, at + 1)) {
      blocks.push(braceBlock(source, at))
    }
    return blocks
  }

  function mediaRule(source: string, query: string, selector: string): string {
    const found = mediaBlocks(source, query)
      .filter((block) => block.includes(`${selector} {`))
      .map((block) => rule(block, selector))
    if (found.length !== 1) throw new Error(`expected one ${selector} rule in ${query}, found ${found.length}`)
    return found[0] ?? ''
  }

  function inline(block: string, property: string): string {
    const match = block.match(new RegExp(`(?:^|[\\n;])\\s*${property}:\\s*([^;]+);`))
    if (!match?.[1]) throw new Error(`missing ${property}`)
    return match[1].trim()
  }

  const phone = '@media (max-width: 720px)'

  it('stacks the phone header in two slim rows: a 40px book and tools row over the canvas controls', () => {
    expect(declaration(mediaRule(css, phone, '.topbar'), 'grid-template-rows')).toBe('40px auto')
    expect(declaration(rule(braceBlock(css, css.indexOf('@media (max-width: 1280px) {')), '.topbar'), 'grid-template-columns'))
      .toBe('minmax(0, 1fr) auto')
    expect(mediaBlocks(css, '@media (max-width: 560px)').some((block) => block.includes('.topbar {'))).toBe(false)
    expect(css).not.toContain('grid-template: 48px 48px auto')
    expect(mediaBlocks(usageCss, '@media (max-width: 560px)').some((block) => block.includes('.topbar-tools'))).toBe(false)
  })

  it('keeps the phone header within 80px on the notebook and one 40px row elsewhere', () => {
    const row = pixelCount(declaration(mediaRule(css, phone, '.topbar'), 'grid-template-rows').split(' ')[0] ?? '')
    const toolbar = mediaRule(css, phone, '.canvas-toolbar')
    expect(declaration(toolbar, 'padding')).toBe('2px var(--app-gutter)')
    expect(declaration(toolbar, 'gap')).toBe('6px')
    const controlHeight = Math.max(
      pixelCount(declaration(rule(css, '.canvas-add-menu summary'), 'height')),
      pixelCount(declaration(rule(css, '\n.canvas-auto-arrange'), 'height')),
    )
    const border = 1
    const toolbarRow = 2 * 2 + controlHeight + border
    expect(toolbarRow).toBe(37)
    expect(border + row + toolbarRow + border).toBeLessThanOrEqual(80)
    expect(border + row + border).toBeLessThanOrEqual(44)
  })

  it('gives every phone header control at least a 32px target', () => {
    const navigation = mediaRule(css, phone, '.header-navigation button')
    expect(pixelCount(declaration(navigation, 'width'))).toBe(32)
    expect(pixelCount(declaration(navigation, 'height'))).toBe(32)
    expect(mediaBlocks(css, phone).some((block) => block.includes('\n  .header-navigation {'))).toBe(false)
    const home = mediaRule(css, phone, '.brand-project-home')
    expect(pixelCount(declaration(home, 'min-width'))).toBe(32)
    expect(declaration(home, 'padding')).toBe('0 6px 0 var(--app-gutter)')
    const trigger = mediaRule(usageCss, phone, '.book-usage-trigger')
    expect(pixelCount(inline(trigger, 'height'))).toBe(32)
    expect(pixelCount(inline(trigger, 'min-width'))).toBe(32)
    expect(inline(trigger, 'padding')).toBe('0 7px')
    expect(inline(mediaRule(usageCss, phone, '.topbar-tools'), 'gap')).toBe('4px')
  })

  it('lets the book name take the free width of the first row', () => {
    expect(declaration(mediaRule(css, phone, '.brand-project'), 'flex')).toBe('1 1 auto')
    const toggle = mediaRule(css, phone, '.brand-project-menu-toggle')
    expect(declaration(toggle, 'flex')).toBe('1 1 auto')
    expect(declaration(toggle, 'justify-content')).toBe('flex-start')
    expect(declaration(toggle, 'min-width')).toBe('0')
    expect(declaration(toggle, 'max-width')).toBe('none')
    expect(declaration(mediaRule(css, phone, '.brand-project-menu-toggle strong'), 'max-width')).toBe('none')
    expect(css).not.toContain('max-width: 18vw')
    const narrow = '@media (max-width: 560px)'
    expect(declaration(mediaRule(css, narrow, '.brand-project-menu-toggle strong'), 'font-size')).toBe('13px')
    expect(declaration(mediaRule(css, narrow, '.brand-project-menu-toggle .book-project-active-count'), 'display')).toBe('none')
    expect(rule(css, '.brand-project-menu-toggle strong')).toContain('text-overflow: ellipsis')
  })

  it('shows only the cost in the phone usage pill and keeps tokens for the label and desktop', () => {
    expect(usageTsx).toContain('<span className="book-usage-tokens">{tokens}<small> tokens</small></span>')
    expect(usageTsx).toContain('aria-label={`Book usage: ${tokens} tokens, ${cost}')
    expect(inline(mediaRule(usageCss, phone, '.book-usage-tokens, .book-usage-divider'), 'display')).toBe('none')
    expect(usageCss.indexOf('.book-usage-tokens')).toBeGreaterThan(usageCss.indexOf(`${phone} {`))
  })

  it('drops the unlabeled Image and Video shortcuts on a phone and keeps them in Add cell', () => {
    expect(declaration(mediaRule(css, phone, '.canvas-primary-actions .canvas-quick-add'), 'display')).toBe('none')
    expect(css).not.toContain('.canvas-quick-add > span')
    expect(css).not.toContain('@media (max-width: 360px) {\n  .canvas-quick-add')
    expect(toolbarTsx.match(/className="canvas-auto-arrange canvas-quick-add canvas-quick-add-(?:image|video)"/gu)).toHaveLength(2)
    expect(declaration(mediaRule(css, phone, '.canvas-primary-actions .canvas-auto-arrange > span'), 'display')).toBe('none')
  })

  it('starts the phone grid 6px under the header with the badge clearance still inside the scroll', () => {
    expect(declaration(mediaRule(css, phone, '.canvas'), '--notebook-chrome-top')).toBe('6px')
    expect(declaration(rule(css, '.canvas'), '--notebook-chrome-top')).toBe('8px')
    expect(notebookGrid.badgeClearance).toBe(12)
  })
})
