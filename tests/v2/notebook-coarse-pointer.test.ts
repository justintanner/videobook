import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ReactFlow, type Node } from '@xyflow/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startsCellRefPointerDrag } from '../../src/videobook/cell-ref-pointer-drag'
import {
  COARSE_POINTER_QUERY,
  NOTEBOOK_NODE_DRAG_THRESHOLD_PX,
  coarsePointerSnapshot,
  notebookFlowPointerProps,
  subscribeCoarsePointer,
  useCoarsePointer,
  type NotebookFlowPointerProps,
} from '../../src/videobook/use-coarse-pointer'

const app = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8')
const canvasNodes = readFileSync(new URL('../../src/components/videobook/NotebookCanvasNodes.tsx', import.meta.url), 'utf8')

class PointerQueryList extends EventTarget {
  readonly media: string
  matches: boolean

  constructor(media: string, matches: boolean) {
    super()
    this.media = media
    this.matches = matches
  }

  change(matches: boolean): void {
    this.matches = matches
    this.dispatchEvent(new Event('change'))
  }
}

function installPointerQuery(matches: boolean): { list: PointerQueryList; queries: string[] } {
  const queries: string[] = []
  const list = new PointerQueryList(COARSE_POINTER_QUERY, matches)
  vi.stubGlobal('window', {
    matchMedia: (query: string) => {
      queries.push(query)
      return list
    },
  })
  return { list, queries }
}

function flowMarkup(pointer: NotebookFlowPointerProps): string {
  const nodes: Node[] = [{ id: 'a1', position: { x: 0, y: 0 }, data: { label: '@a1' }, width: 240, height: 200 }]
  return renderToStaticMarkup(createElement(ReactFlow, {
    nodes,
    edges: [],
    width: 1044,
    height: 600,
    selectionKeyCode: null,
    ...pointer,
  }))
}

function classesOf(markup: string, element: string): string[][] {
  return [...markup.matchAll(new RegExp(`class="(${element}(?: [^"]*)?)"`, 'gu'))]
    .map((match) => (match[1] ?? '').split(' '))
}

function PointerProbe() {
  return createElement('output', null, useCoarsePointer() ? 'coarse' : 'fine')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('coarse pointer detection', () => {
  it('reads the coarse pointer query and follows its change events', () => {
    const { list, queries } = installPointerQuery(true)
    expect(coarsePointerSnapshot()).toBe(true)
    expect(queries).toEqual(['(pointer: coarse)'])
    let changes = 0
    const unsubscribe = subscribeCoarsePointer(() => {
      changes += 1
    })
    list.change(false)
    expect(changes).toBe(1)
    expect(coarsePointerSnapshot()).toBe(false)
    unsubscribe()
    list.change(true)
    expect(changes).toBe(1)
    expect(coarsePointerSnapshot()).toBe(true)
  })

  it('treats a page without matchMedia as a fine pointer', () => {
    expect(typeof window).toBe('undefined')
    expect(coarsePointerSnapshot()).toBe(false)
    expect(() => subscribeCoarsePointer(() => {})()).not.toThrow()
    vi.stubGlobal('window', {})
    expect(coarsePointerSnapshot()).toBe(false)
    expect(() => subscribeCoarsePointer(() => {})()).not.toThrow()
  })

  it('renders the fine pointer layout on a server pass', () => {
    installPointerQuery(true)
    expect(renderToStaticMarkup(createElement(PointerProbe))).toBe('<output>fine</output>')
  })
})

describe('notebook flow pointer settings', () => {
  it('never pans the canvas on drag and needs a 6px move before a desktop tile drag', () => {
    for (const coarse of [false, true]) {
      const pointer = notebookFlowPointerProps(coarse)
      expect(pointer.panOnDrag).toBe(false)
      expect(pointer.nodeDragThreshold).toBe(NOTEBOOK_NODE_DRAG_THRESHOLD_PX)
    }
    expect(NOTEBOOK_NODE_DRAG_THRESHOLD_PX).toBe(6)
    expect(notebookFlowPointerProps(true)).toBe(notebookFlowPointerProps(true))
    expect(notebookFlowPointerProps(false)).toBe(notebookFlowPointerProps(false))
  })

  it('keeps tile drags, marquee selection and handle links on a fine pointer', () => {
    expect(notebookFlowPointerProps(false)).toEqual({
      panOnDrag: false,
      nodeDragThreshold: 6,
      nodesDraggable: true,
      nodesConnectable: true,
      selectionOnDrag: true,
      elementsSelectable: true,
    })
    const markup = flowMarkup(notebookFlowPointerProps(false))
    const [pane] = classesOf(markup, 'react-flow__pane')
    expect(pane).toContain('selection')
    expect(pane).not.toContain('draggable')
    const [node] = classesOf(markup, 'react-flow__node')
    expect(node).toContain('draggable')
    expect(node).toContain('selectable')
  })

  it('leaves a touch swipe to native scrolling: no tile drag, marquee or handle link', () => {
    expect(notebookFlowPointerProps(true)).toEqual({
      panOnDrag: false,
      nodeDragThreshold: 6,
      nodesDraggable: false,
      nodesConnectable: false,
      selectionOnDrag: false,
      elementsSelectable: true,
    })
    const markup = flowMarkup(notebookFlowPointerProps(true))
    const [pane] = classesOf(markup, 'react-flow__pane')
    expect(pane).toEqual(['react-flow__pane'])
    const [node] = classesOf(markup, 'react-flow__node')
    expect(node).not.toContain('draggable')
    expect(node).toContain('selectable')
  })

  it('makes a moving cell\'s board tap-only: no drag, marquee or handle link', () => {
    expect(notebookFlowPointerProps(false, true)).toBe(notebookFlowPointerProps(true, true))
    expect(notebookFlowPointerProps(false, true).elementsSelectable).toBe(false)
    const markup = flowMarkup(notebookFlowPointerProps(false, true))
    const [pane] = classesOf(markup, 'react-flow__pane')
    expect(pane).toEqual(['react-flow__pane'])
    const [node] = classesOf(markup, 'react-flow__node')
    expect(node).not.toContain('draggable')
  })

  it('feeds the notebook ReactFlow from the live pointer type and Move mode', () => {
    expect(app).toContain('const coarsePointer = useCoarsePointer()')
    expect(app).toContain('const notebookFlowPointer = notebookFlowPointerProps(coarsePointer, movingCellId !== null)')
    expect(app).not.toContain('notebookPanOnDragButtons')
    for (const prop of ['panOnDrag', 'nodeDragThreshold', 'nodesDraggable', 'nodesConnectable', 'selectionOnDrag', 'elementsSelectable']) {
      expect(app).toContain(`${prop}={notebookFlowPointer.${prop}}`)
    }
    expect(app).not.toMatch(/\n\s*selectionOnDrag\n/u)
  })
})

describe('cell footer address drags', () => {
  it('starts a ref drag from a primary mouse or pen press but never from a touch', () => {
    expect(startsCellRefPointerDrag({ button: 0, isPrimary: true, pointerType: 'mouse' })).toBe(true)
    expect(startsCellRefPointerDrag({ button: 0, isPrimary: true, pointerType: 'pen' })).toBe(true)
    expect(startsCellRefPointerDrag({ button: 0, isPrimary: true, pointerType: 'touch' })).toBe(false)
    expect(startsCellRefPointerDrag({ button: 2, isPrimary: true, pointerType: 'mouse' })).toBe(false)
    expect(startsCellRefPointerDrag({ button: 0, isPrimary: false, pointerType: 'mouse' })).toBe(false)
  })

  it('guards the footer address press with the touch check', () => {
    const address = canvasNodes.slice(canvasNodes.indexOf('function CellRefAddress('))
    const press = address.slice(address.indexOf('onPointerDown='), address.indexOf('trackCellRefPointerDrag('))
    expect(press).toContain('if (!startsCellRefPointerDrag(event)) return')
  })
})
