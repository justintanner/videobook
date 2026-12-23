import { mkdtemp, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { NotebookCell, NotebookDocument } from 'videobook-engine'
import { BookManager } from '../../server/src/book-manager.js'
import { scopedBookEngine, withBookContext } from '../../server/src/book-context.js'
import { videobookDomainDefs } from '../../server/src/tools/videobook-domain.js'
import type { ToolDef } from '../../server/src/tools/tool-def.js'
import { NotebookCellContextMenu } from '../../src/components/videobook/NotebookCellContextMenu'
import { NotebookCellMoveBar } from '../../src/components/videobook/NotebookCellMoveBar'
import {
  activeNotebookCellMove,
  cancelsNotebookCellMove,
  notebookCellMoveTargets,
  resolveNotebookCellMove,
  type NotebookCellMoveOutcome,
} from '../../src/videobook/notebook-cell-move'
import { notebookNodes } from '../../src/videobook/notebook-draft'
import type { NotebookCellData } from '../../src/videobook/notebook-draft'
import { notebookGridMetrics, notebookGridSlotKey } from '../../src/videobook/notebook-grid'
import { notebookFlowPointerProps } from '../../src/videobook/use-coarse-pointer'

const app = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8')
const board = readFileSync(new URL('../../src/components/videobook/NotebookGridBoard.tsx', import.meta.url), 'utf8')

function cell(id: string, row: number, column: number, type: NotebookCell['type'] = 'image'): NotebookCell {
  return { id, type, label: id, prompt: id, slot: { row, column } }
}

function notebook(cells: NotebookCell[]): NotebookDocument {
  return { id: 'notebook', name: 'Move', cells, edges: [], createdAt: '2026-11-30T00:00:00.000Z' }
}

const board4 = notebook([
  cell('a1', 0, 0),
  cell('b2', 1, 1, 'video'),
  cell('c3', 2, 2, 'generate_video'),
  cell('timeline', 3, 0, 'timeline'),
])
const nodes = notebookNodes(board4)
const grid = notebookGridMetrics(nodes.map((node) => node.data.slot))

function slotsOf(outcome: NotebookCellMoveOutcome<NotebookCellData>): Record<string, string> {
  if (outcome.kind !== 'moved') throw new Error(`expected a move, got ${outcome.kind}`)
  return Object.fromEntries(outcome.moved.map((node) => [node.id, notebookGridSlotKey(node.data.slot)]))
}

function resultJson(result: Awaited<ReturnType<ToolDef['handler']>>): unknown {
  expect(result.isError, result.content[0]?.text).toBeUndefined()
  return JSON.parse(result.content[0]!.text) as unknown
}

function value<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

describe('Move to slot placement', () => {
  it('moves a cell into a tapped empty square', () => {
    const outcome = resolveNotebookCellMove(nodes, 'a1', { slot: { row: 0, column: 4 } })
    expect(slotsOf(outcome)).toEqual({ a1: '0:4' })
    expect(outcome.kind === 'moved' && outcome.message).toBe('Moved @a1 to @a5')
    if (outcome.kind !== 'moved') return
    expect(outcome.nodes.find((node) => node.id === 'a1')?.data.slot).toEqual({ row: 0, column: 4 })
    expect(outcome.nodes.find((node) => node.id === 'b2')).toBe(nodes.find((node) => node.id === 'b2'))
  })

  it('swaps two cells when another cell is tapped', () => {
    const outcome = resolveNotebookCellMove(nodes, 'a1', { cellId: 'c3' })
    expect(slotsOf(outcome)).toEqual({ a1: '2:2', c3: '0:0' })
    expect(outcome.kind === 'moved' && outcome.message).toBe('Swapped @a1 with @c3')
  })

  it('cancels without a change when the moving cell itself is tapped', () => {
    expect(resolveNotebookCellMove(nodes, 'b2', { cellId: 'b2' })).toEqual({ kind: 'cancelled' })
    expect(resolveNotebookCellMove(nodes, 'gone', { slot: { row: 0, column: 5 } })).toEqual({ kind: 'cancelled' })
  })

  it('keeps timeline rows whole: no swap with a timeline, and a timeline needs an empty row', () => {
    expect(resolveNotebookCellMove(nodes, 'b2', { cellId: 'timeline' })).toEqual({
      kind: 'refused',
      message: '@d1 is a timeline row: tap an empty square or another cell',
    })
    expect(resolveNotebookCellMove(nodes, 'timeline', { slot: { row: 1, column: 6 } })).toEqual({
      kind: 'refused',
      message: '@d1 is a timeline: tap a square in an empty row',
    })
    expect(resolveNotebookCellMove(nodes, 'timeline', { cellId: 'a1' }).kind).toBe('refused')
    const outcome = resolveNotebookCellMove(nodes, 'timeline', { slot: { row: 4, column: 5 } })
    expect(slotsOf(outcome)).toEqual({ timeline: '4:0' })
    expect(outcome.kind === 'moved' && outcome.message).toBe('Moved @d1 to @e1')
  })

  it('refuses a cell that is not on the board yet, such as a pending take', () => {
    expect(resolveNotebookCellMove(nodes, 'a1', { cellId: 'pending-take' })).toEqual({
      kind: 'refused',
      message: 'That cell is still being added: tap another slot',
    })
  })
})

describe('Move to slot targets', () => {
  it('marks exactly the empty squares a tap would move the cell into', () => {
    for (const moving of ['a1', 'b2', 'timeline']) {
      const targets = notebookCellMoveTargets(nodes, moving, grid)
      for (let row = 0; row < grid.rowCount; row += 1) {
        for (let column = 0; column < grid.columnCount; column += 1) {
          const key = notebookGridSlotKey({ row, column })
          const free = !nodes.some((node) => node.data.kind === 'timeline'
            ? node.data.slot.row === row
            : notebookGridSlotKey(node.data.slot) === key)
          const moves = free && resolveNotebookCellMove(nodes, moving, { slot: { row, column } }).kind === 'moved'
          expect(targets.has(key), `${moving} -> ${key}`).toBe(moves)
        }
      }
    }
  })

  it('offers a cell every empty square and a timeline only empty rows', () => {
    const cellTargets = notebookCellMoveTargets(nodes, 'a1', grid)
    expect(cellTargets.size).toBe(grid.rowCount * grid.columnCount - 3 - 8)
    expect(cellTargets.has('0:0')).toBe(false)
    expect(cellTargets.has('3:4')).toBe(false)
    expect(cellTargets.has('0:7')).toBe(true)
    const timelineTargets = notebookCellMoveTargets(nodes, 'timeline', grid)
    expect([...new Set([...timelineTargets].map((key) => Number(key.split(':')[0])))])
      .toEqual(Array.from({ length: grid.rowCount - 4 }, (_, index) => index + 4))
    expect(notebookCellMoveTargets(nodes, 'gone', grid).size).toBe(0)
  })
})

describe('Move to slot scope', () => {
  const move = { bookId: 'book', notebookId: 'notebook', cellId: 'b2' }
  const scope = { bookId: 'book', notebookId: 'notebook', screen: 'notebook' }

  it('stays active only for its own book, notebook, screen and a cell still on the board', () => {
    expect(activeNotebookCellMove(move, scope, nodes)?.id).toBe('b2')
    expect(activeNotebookCellMove(null, scope, nodes)).toBeNull()
    expect(activeNotebookCellMove(move, { ...scope, bookId: 'other' }, nodes)).toBeNull()
    expect(activeNotebookCellMove(move, { ...scope, notebookId: 'other' }, nodes)).toBeNull()
    expect(activeNotebookCellMove(move, { ...scope, notebookId: null }, nodes)).toBeNull()
    expect(activeNotebookCellMove(move, { ...scope, screen: 'jobs' }, nodes)).toBeNull()
    expect(activeNotebookCellMove(move, scope, nodes.filter((node) => node.id !== 'b2'))).toBeNull()
  })

  it('cancels on Escape, even one the chat input also handled, but not while an IME composes', () => {
    expect(cancelsNotebookCellMove({ key: 'Escape', isComposing: false })).toBe(true)
    expect(cancelsNotebookCellMove({ key: 'Escape', isComposing: true })).toBe(false)
    expect(cancelsNotebookCellMove({ key: 'Enter', isComposing: false })).toBe(false)
    const bar = readFileSync(new URL('../../src/components/videobook/NotebookCellMoveBar.tsx', import.meta.url), 'utf8')
    expect(bar).toContain("window.addEventListener('keydown', cancelOnEscape)")
    expect(bar).toContain('if (cancelsNotebookCellMove(event)) onCancel()')
    expect(bar).not.toContain('defaultPrevented')
  })

  it('turns the board tap-only while a cell moves, on either pointer', () => {
    for (const coarse of [false, true]) {
      expect(notebookFlowPointerProps(coarse, true)).toEqual({
        panOnDrag: false,
        nodeDragThreshold: 6,
        nodesDraggable: false,
        nodesConnectable: false,
        selectionOnDrag: false,
        elementsSelectable: false,
      })
    }
  })
})

describe('Move to slot wiring', () => {
  it('offers Move to slot in the cell menu with the move icon', () => {
    const html = renderToStaticMarkup(createElement(NotebookCellContextMenu, {
      actions: [
        { id: 'inspect', label: 'Inspect cell', icon: 'inspect' },
        { id: 'move', label: 'Move to slot', icon: 'move' },
        { id: 'move-busy', label: 'Move to slot', icon: 'move', disabled: true },
      ],
      address: '@b2',
      cellType: 'VIDEO',
      menuId: 'cell-context-menu-b2',
      position: { x: 10, y: 10 },
      returnFocus: null,
      onAction: () => undefined,
      onClose: () => undefined,
    }))
    expect(html).toMatch(/data-cell-action="move"><svg[^>]*lucide-move[^>]*>.*?<span>Move to slot<\/span>/u)
    expect(html).toContain('data-cell-action="move-busy" disabled=""')
  })

  it('adds the menu item for any cell on the board, disabled while busy or offline, and starts Move mode', () => {
    const menu = app.slice(app.indexOf('const contextMenuActions: NotebookCellContextAction[] = []'), app.indexOf('const slotContextMenuActions'))
    expect(menu).toContain(`if (nodes.some((node) => node.id === contextMenuCell.id)) {
      contextMenuActions.push({
        id: 'move',
        label: 'Move to slot',
        icon: 'move',
        disabled: busy || mcp.state !== 'ready',
      })`)
    expect(menu.indexOf("id: 'move'")).toBeLessThan(menu.indexOf("id: 'duplicate'"))
    expect(app).toContain(`if (actionId === 'move') {
      startCellMove(contextMenuCell.id)
      return
    }`)
  })

  it('places the moving cell on a tapped cell or empty square instead of selecting', () => {
    const nodeClick = app.slice(app.indexOf('onNodeClick={(event, node) => {'), app.indexOf('const currentSelection = selectedCellIdsRef.current'))
    expect(nodeClick).toContain('if (movingNode) {\n                          placeMovingCell(node.data.jobTile ? { slot: node.data.slot } : { cellId: node.id })\n                          return')
    const paneClick = app.slice(app.indexOf('onPaneClick={(event) => {'), app.indexOf('onPaneContextMenu='))
    expect(paneClick).toContain('clearNotebookSelection()')
    expect(paneClick).toContain('const slot = emptyGridSlotAt(event.clientX, event.clientY)\n                        if (slot) placeMovingCell({ slot })')
    expect(app).toContain('if (movingNode || slotContextMenuActions.length === 0) return')
    expect(app).toContain('elementsSelectable={notebookFlowPointer.elementsSelectable}')
    expect(app).toContain("className={`notebook-flow${selectedCellId ? '' : ' notebook-flow-at-rest'}${movingCellId ? ' notebook-flow-moving' : ''}`}")
    expect(app).toContain("node.id === movingCellId ? 'notebook-move-source' : ''")
    expect(app).toContain('moveTargets={notebookMoveTargets}')
    expect(board).toContain("' notebook-grid-square-move-target'")
  })

  it('persists a placement with move_notebook_cells and leaves Move mode first', () => {
    const place = app.slice(app.indexOf('const placeMovingCell = '), app.indexOf('const autoArrangeNotebook = '))
    const leave = place.indexOf('setCellMove(null)')
    expect(leave).toBeGreaterThan(place.indexOf("setNotice(outcome.message, 'error')"))
    expect(leave).toBeLessThan(place.indexOf("if (outcome.kind === 'cancelled') return"))
    expect(place.indexOf('setNodes(outcome.nodes)')).toBeGreaterThan(leave)
    expect(place).toContain('void persistSlots(outcome.moved)')
    const persist = app.slice(app.indexOf('const persistSlots = '), app.indexOf('const cancelCellMove = '))
    expect(persist).toContain("await call('move_notebook_cells', {")
  })

  it('clears Move mode on a notebook change, a deleted cell, a screen change and auto-arrange', () => {
    expect(app).toContain(`setCellMove((current) =>
      current && current.notebookId === next.id && cellIds.has(current.cellId)
        ? current
        : null)`)
    expect(app).toContain('setScreen(next)\n    setCellMove(null)')
    expect(app).toContain('setScreen(next)\n      setCellMove(null)')
    expect(app).toContain('if (!bookId || !notebook || notebook.cells.length === 0) return\n    setCellMove(null)')
    expect(app).toContain('{movingNode && (\n                  <NotebookCellMoveBar\n                    address={notebookGridTag(movingNode.data.slot)}\n                    onCancel={cancelCellMove}')
  })

  it('shows what is moving and a named Cancel button', () => {
    const html = renderToStaticMarkup(createElement(NotebookCellMoveBar, { address: '@b2', onCancel: () => undefined }))
    expect(html).toContain('role="group" aria-label="Moving @b2"')
    expect(html).toContain('<p role="status"><strong>Moving @b2</strong><span aria-hidden="true"> · </span><span>Tap a destination slot</span></p>')
    expect(html).toContain('<button type="button" aria-label="Cancel moving @b2">Cancel</button>')
  })
})

describe('Move to slot persistence', () => {
  it('writes the resolved slots through the real move mutation', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'videobook-cell-move-'))
    const books = new BookManager({ libraryDir: join(rootDir, 'books'), objectPrefix: 'test-objects' })
    try {
      await books.ready()
      const byName = new Map(videobookDomainDefs(scopedBookEngine, books).map((def) => [def.name, def]))
      const created = resultJson(await byName.get('create_book')!.handler({ name: 'cell-move' })) as { bookId: string }
      const engine = value(books.get(created.bookId)).engine
      const initial = value(engine.notebooks.read(engine.notebooks.list()[0]!.id))
      const image = engine.notebooks.createCell({ type: 'image', label: 'image', slot: { row: 0, column: 0 } })
      const video = engine.notebooks.createCell({ type: 'video', label: 'video', slot: { row: 1, column: 1 } })
      const prompt = engine.notebooks.createCell({ type: 'prompt', label: 'prompt', prompt: 'p', slot: { row: 0, column: 4 } })
      value(await engine.notebooks.write({ ...initial, cells: [image, video, prompt] }))
      const call = (name: string, args: Record<string, unknown>) => withBookContext(
        { bookId: created.bookId, engine },
        () => byName.get(name)!.handler({ book_id: created.bookId, notebook_id: initial.id, ...args }),
      )
      const slots = (document: NotebookDocument) => Object.fromEntries(document.cells.map((item) => [item.label, notebookGridSlotKey(item.slot)]))

      const before = value(engine.notebooks.read(initial.id))
      const moved = resolveNotebookCellMove(notebookNodes(before), image.id, { slot: { row: 0, column: 7 } })
      if (moved.kind !== 'moved') throw new Error(moved.kind)
      resultJson(await call('move_notebook_cells', {
        slots: moved.moved.map((node) => ({ id: node.id, row: node.data.slot.row, column: node.data.slot.column })),
      }))
      const afterMove = value(engine.notebooks.read(initial.id))
      expect(slots(afterMove)).toEqual({ image: '0:7', video: '1:1', prompt: '0:4' })

      const swapped = resolveNotebookCellMove(notebookNodes(afterMove), video.id, { cellId: prompt.id })
      if (swapped.kind !== 'moved') throw new Error(swapped.kind)
      expect(swapped.message).toBe('Swapped @b2 with @a5')
      resultJson(await call('move_notebook_cells', {
        slots: swapped.moved.map((node) => ({ id: node.id, row: node.data.slot.row, column: node.data.slot.column })),
      }))
      const afterSwap = value(engine.notebooks.read(initial.id))
      expect(slots(afterSwap)).toEqual({ image: '0:7', video: '0:4', prompt: '1:1' })
      const withoutSlots = (document: NotebookDocument) => document.cells
        .map(({ slot: _slot, ...rest }) => rest)
        .sort((left, right) => left.id.localeCompare(right.id))
      expect(withoutSlots(afterSwap)).toEqual(withoutSlots(before))
    } finally {
      await books.close()
      await rm(rootDir, { recursive: true, force: true, maxRetries: 3 })
    }
  })
})
