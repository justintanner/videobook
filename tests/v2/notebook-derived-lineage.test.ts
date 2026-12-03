import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import type { Engine, NotebookDocument } from 'videobook-engine'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AUTO_EDIT_RENDER_JOB,
  AUTO_EDIT_SOURCE_OPERATION,
  autoEditDestination,
} from '../../server/src/auto-edit/drafts.js'
import type { SegmentPlan } from '../../server/src/auto-edit/plan.js'
import {
  CAPTION_RENDER_JOB,
  CAPTION_SOURCE_OPERATION,
  captionRenderDestination,
} from '../../server/src/captions/render.js'
import { closeEngineForTest, createEngineForTest } from '../../server/src/engine.js'
import { FFMPEG, probeVideo } from '../../server/src/ffmpeg.js'
import {
  GRAPHICS_RENDER_JOB,
  GRAPHICS_SOURCE_OPERATION,
  graphicsRenderDestination,
} from '../../server/src/graphics/render.js'
import { placeRenderedCell } from '../../server/src/jobs/_render-output.js'
import { registerAllJobHandlers } from '../../server/src/jobs/index.js'
import { registerMediaProbe } from '../../server/src/notebook-media-ops.js'
import { queue, setEngineRoot, waitForBookQueuesIdleForTests } from '../../server/src/queue.js'
import { renderDestination } from '../../server/src/render-requests.js'
import { testBudget } from '../../server/src/test-budget.js'
import { autoEditDef } from '../../server/src/tools/auto-edit.js'
import { duplicateAssetDef } from '../../server/src/tools/duplicate-asset.js'
import { removeVideoGraphicsDef } from '../../server/src/tools/remove-video-graphics.js'
import type { ToolResult } from '../../server/src/tools/tool-def.js'
import { CellNode } from '../../src/components/videobook/NotebookCanvasNodes'
import {
  CellActionsContext,
  GenerationCatalogContext,
  MediaSlotContext,
} from '../../src/components/videobook/notebook-canvas-context'
import { canvasNodes, type CanvasCellData, type CanvasNode } from '../../src/videobook/notebook-canvas'
import type { AssetRecord } from '../../src/videobook/workspace-responses'

const execFileAsync = promisify(execFile)

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

function parseToolResult<T>(result: ToolResult): T {
  const text = result.content[0]?.text ?? ''
  if (result.isError) throw new Error(text)
  return JSON.parse(text) as T
}

function assetRecord(artifactId: string, label: string): AssetRecord {
  return {
    id: artifactId,
    artifactId,
    label,
    objectHash: null,
    type: 'video',
    createdAt: '2026-12-01T10:00:00.000Z',
    mediaUrl: `/media/${artifactId}.mp4`,
    thumbnailUrl: `/media/${artifactId}.jpg`,
    status: 'ready',
    origin: null,
    prompt: null,
    width: 720,
    height: 1280,
    duration: 12,
    fps: 24,
    waveform: null,
    audioInfo: null,
    analysisInfo: null,
    transcript: null,
    visionAnalysis: null,
    tags: null,
  }
}

const noop = async () => undefined

function renderCanvasTile(id: string, data: CanvasCellData): string {
  const props: NodeProps<CanvasNode> = {
    id,
    data,
    type: 'cell',
    dragging: false,
    zIndex: 0,
    selectable: true,
    deletable: true,
    selected: false,
    draggable: true,
    isConnectable: true,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
  }
  return renderToStaticMarkup(createElement(
    ReactFlowProvider,
    null,
    createElement(CellActionsContext.Provider, {
      value: {
        ready: true,
        deleteCell: noop,
        repairCell: noop,
        retryCell: noop,
        retryDownload: noop,
        setPostSource: noop,
        retryPost: noop,
      },
    }, createElement(MediaSlotContext.Provider, {
      value: {
        ready: true,
        states: {},
        onFile: () => undefined,
        onFileError: () => undefined,
        onOpenLibrary: () => undefined,
      },
    }, createElement(GenerationCatalogContext.Provider, {
      value: new Map(),
    }, createElement(CellNode, props)))),
  ))
}

describe('derived cell lineage persistence and presentation', () => {
  let root = ''
  let engine: Engine
  let bookId = ''

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'videobook-derived-lineage-'))
    engine = createEngineForTest(root)
    registerAllJobHandlers(engine)
    await setEngineRoot(root, engine)
    bookId = engine.book.get().bookId
  })

  afterEach(async () => {
    await queue.stop()
    closeEngineForTest(root, engine)
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })

  async function createVideoArtifact(label: string): Promise<string> {
    const created = unwrap(await engine.artifacts.create({ kind: 'video', label }))
    unwrap(await engine.files.write(created.artifactId, 'original.mp4', Buffer.from(`video-${label}`)))
    return created.artifactId
  }

  async function createRealClipArtifact(label: string): Promise<{ artifactId: string; sourceHash: string }> {
    const clipPath = join(root, `${label.replace(/[^a-z0-9]+/giu, '-')}.mp4`)
    await execFileAsync(FFMPEG, [
      '-hide_banner', '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=12:duration=2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-pix_fmt', 'yuv420p',
      '-an', clipPath,
    ], { timeout: testBudget(60_000) })
    const created = unwrap(await engine.artifacts.create({ kind: 'video', label }))
    unwrap(await engine.files.writeFromPath(created.artifactId, 'original.mp4', clipPath))
    const manifest = unwrap(await engine.files.manifest(created.artifactId))
    const sourceHash = manifest.files.find((file) => file.name === 'original.mp4')!.objectHash
    await registerMediaProbe(engine, created.artifactId, 'original.mp4', await probeVideo(clipPath))
    return { artifactId: created.artifactId, sourceHash }
  }

  it('records sourceCellId and typed edges idempotently for subtitles, graphics, edit, cleanup, and copy', async () => {
    const sourceA1Art = await createVideoArtifact('Source clip')
    const takeB4Art = await createVideoArtifact('Take b4')
    const takeB6Art = await createVideoArtifact('Take b6')
    const takeC5Art = await createVideoArtifact('Take c5')
    const subtitlesArtV1 = await createVideoArtifact('Take b6 — Subtitles')
    const subtitlesArtV2 = await createVideoArtifact('Take b6 — Subtitles v2')
    const graphicsArt = await createVideoArtifact('Take b6 — Graphics')
    const editArt = await createVideoArtifact('Take b4 — Edit')
    const cleanupArt = await createVideoArtifact('Source clip — Cleaned')

    const createdNotebook = unwrap(await engine.notebooks.create('Lineage'))
    const publishedB6 = engine.notebooks.createCell({
      type: 'video',
      slot: { row: 4, column: 5 },
      outputArtifactId: takeB6Art,
      inputs: {
        sourceOperation: 'post_to_x',
        tweetId: 'TWEET-1',
        tweetUrl: 'https://x.com/test/status/1',
        postedAt: '2026-12-01T00:00:00.000Z',
        status: 'posted',
      },
    })
    const sourceA1 = engine.notebooks.createCell({
      type: 'video',
      slot: { row: 0, column: 0 },
      outputArtifactId: sourceA1Art,
      inputs: { sourceOperation: 'download_video' },
    })
    const takeB4 = engine.notebooks.createCell({
      type: 'video',
      slot: { row: 1, column: 3 },
      outputArtifactId: takeB4Art,
      inputs: { mediaRole: 'generate-video-output' },
    })
    const takeB6 = engine.notebooks.createCell({
      type: 'video',
      slot: { row: 1, column: 5 },
      outputArtifactId: takeB6Art,
      inputs: { mediaRole: 'generate-video-output' },
    })
    const takeC5 = engine.notebooks.createCell({
      type: 'video',
      slot: { row: 2, column: 4 },
      outputArtifactId: takeC5Art,
      inputs: { mediaRole: 'generate-video-output' },
    })
    unwrap(await engine.notebooks.write({
      ...createdNotebook,
      cells: [publishedB6, sourceA1, takeB4, takeB6, takeC5],
      edges: [],
    }))

    const subtitlesPlacement = await placeRenderedCell(engine, {
      notebookId: createdNotebook.id,
      operation: CAPTION_RENDER_JOB,
      sourceArtifactId: takeB6Art,
      outputArtifactId: subtitlesArtV1,
      fallbackLabel: 'Subtitles',
      destination: (notebook) => captionRenderDestination(notebook, takeB6Art, 'original'),
      inputs: { sourceOperation: CAPTION_SOURCE_OPERATION, sourceArtifactId: takeB6Art, language: 'original' },
    })
    expect(subtitlesPlacement.cell_id).toBeTruthy()
    expect(subtitlesPlacement.address).toBe('@b7')

    const repeatSubtitles = await placeRenderedCell(engine, {
      notebookId: createdNotebook.id,
      operation: CAPTION_RENDER_JOB,
      sourceArtifactId: takeB6Art,
      outputArtifactId: subtitlesArtV1,
      fallbackLabel: 'Subtitles',
      destination: (notebook) => captionRenderDestination(notebook, takeB6Art, 'original'),
      inputs: { sourceOperation: CAPTION_SOURCE_OPERATION, sourceArtifactId: takeB6Art, language: 'original' },
    })
    expect(repeatSubtitles.cell_id).toBe(subtitlesPlacement.cell_id)

    const reRenderedSubtitles = await placeRenderedCell(engine, {
      notebookId: createdNotebook.id,
      operation: CAPTION_RENDER_JOB,
      sourceArtifactId: takeB6Art,
      outputArtifactId: subtitlesArtV2,
      fallbackLabel: 'Subtitles',
      destination: (notebook) => captionRenderDestination(notebook, takeB6Art, 'original'),
      inputs: { sourceOperation: CAPTION_SOURCE_OPERATION, sourceArtifactId: takeB6Art, language: 'original' },
    })
    expect(reRenderedSubtitles.cell_id).toBe(subtitlesPlacement.cell_id)

    const graphicsPlacement = await placeRenderedCell(engine, {
      notebookId: createdNotebook.id,
      operation: GRAPHICS_RENDER_JOB,
      sourceArtifactId: subtitlesArtV2,
      outputArtifactId: graphicsArt,
      fallbackLabel: 'Graphics',
      destination: (notebook) => graphicsRenderDestination(notebook, subtitlesArtV2),
      inputs: { sourceOperation: GRAPHICS_SOURCE_OPERATION, sourceArtifactId: subtitlesArtV2 },
    })
    expect(graphicsPlacement.cell_id).toBeTruthy()
    expect(graphicsPlacement.address).toBe('@b8')

    const editPlacement = await placeRenderedCell(engine, {
      notebookId: createdNotebook.id,
      operation: AUTO_EDIT_RENDER_JOB,
      sourceArtifactId: takeB4Art,
      outputArtifactId: editArt,
      fallbackLabel: 'Edit',
      destination: (notebook) => autoEditDestination(notebook, takeB4Art),
      inputs: { sourceOperation: AUTO_EDIT_SOURCE_OPERATION, sourceArtifactId: takeB4Art },
    })
    expect(editPlacement.cell_id).toBeTruthy()

    const cleanupPlacement = await placeRenderedCell(engine, {
      notebookId: createdNotebook.id,
      operation: 'remove_video_graphics',
      sourceArtifactId: sourceA1Art,
      outputArtifactId: cleanupArt,
      fallbackLabel: 'Cleaned video',
      destination: (notebook) => renderDestination(
        notebook,
        sourceA1Art,
        (cell) => cell.type === 'video'
          && cell.inputs?.sourceOperation === 'remove_video_graphics'
          && cell.inputs.sourceArtifactId === sourceA1Art,
        'No free cell for cleanup',
      ),
      inputs: { sourceOperation: 'remove_video_graphics', sourceArtifactId: sourceA1Art },
    })
    expect(cleanupPlacement.cell_id).toBeTruthy()

    const copyResult = parseToolResult<{ cell_id: string; address: string; new_asset_id: string }>(
      await duplicateAssetDef(engine).handler({
        book_id: bookId,
        asset_id: takeC5Art,
        notebook_id: createdNotebook.id,
      }),
    )
    expect(copyResult.address).toBe('@d5')

    const doc = unwrap(engine.notebooks.read(createdNotebook.id))
    const cellById = new Map(doc.cells.map((cell) => [cell.id, cell]))

    expect(cellById.get(subtitlesPlacement.cell_id!)?.inputs?.sourceCellId).toBe(takeB6.id)
    expect(cellById.get(graphicsPlacement.cell_id!)?.inputs?.sourceCellId).toBe(subtitlesPlacement.cell_id)
    expect(cellById.get(editPlacement.cell_id!)?.inputs?.sourceCellId).toBe(takeB4.id)
    expect(cellById.get(cleanupPlacement.cell_id!)?.inputs?.sourceCellId).toBe(sourceA1.id)
    expect(cellById.get(copyResult.cell_id)?.inputs?.sourceCellId).toBe(takeC5.id)

    expect(doc.edges.map((edge) => ({
      source: edge.source,
      target: edge.target,
      targetInput: edge.targetInput,
    }))).toEqual([
      { source: takeB6.id, target: subtitlesPlacement.cell_id!, targetInput: 'subtitles' },
      { source: subtitlesPlacement.cell_id!, target: graphicsPlacement.cell_id!, targetInput: 'graphics' },
      { source: takeB4.id, target: editPlacement.cell_id!, targetInput: 'edit' },
      { source: sourceA1.id, target: cleanupPlacement.cell_id!, targetInput: 'cleanup' },
      { source: takeC5.id, target: copyResult.cell_id, targetInput: 'copy' },
    ])

    const assets = doc.cells.flatMap((cell) =>
      cell.outputArtifactId ? [assetRecord(cell.outputArtifactId, cell.label ?? cell.id)] : [])

    const newNodes = new Map(canvasNodes(doc, assets, []).map((node) => [node.id, node.data]))
    const verifyTileHtml = (
      nodesById: ReadonlyMap<string, CanvasCellData>,
      id: string,
      parentAddress: string,
      step: string,
    ) => {
      const html = renderCanvasTile(id, nodesById.get(id)!)
      expect(html).toContain('lucide-play')
      expect(html).toContain(`<span class="cell-route-address">${parentAddress}</span>`)
      expect(html).toContain(`<span class="cell-route-detail"><span class="cell-route-step">${step}</span></span>`)
      expect(html).toContain(`<span class="sr-only">Fed by @${parentAddress} · ${step}</span>`)
    }

    verifyTileHtml(newNodes, subtitlesPlacement.cell_id!, 'b6', 'Subtitles')
    verifyTileHtml(newNodes, graphicsPlacement.cell_id!, 'b7', 'Graphics')
    verifyTileHtml(newNodes, copyResult.cell_id, 'c5', 'Copy')
    verifyTileHtml(newNodes, editPlacement.cell_id!, 'b4', 'Edit')
    verifyTileHtml(newNodes, cleanupPlacement.cell_id!, 'a1', 'Clean OSG')

    const takeB6Html = renderCanvasTile(takeB6.id, newNodes.get(takeB6.id)!)
    expect(takeB6Html).toContain('cell-route-badge-outgoing')
    expect(takeB6Html).toContain('<span class="cell-route-address">b7</span>')

    const legacyDoc: NotebookDocument = {
      ...doc,
      cells: doc.cells.map((cell) => {
        if (!cell.inputs?.sourceCellId) return cell
        const { sourceCellId: _dropped, ...rest } = cell.inputs
        return { ...cell, inputs: rest }
      }),
      edges: [],
    }
    const legacyNodes = new Map(canvasNodes(legacyDoc, assets, []).map((node) => [node.id, node.data]))
    verifyTileHtml(legacyNodes, subtitlesPlacement.cell_id!, 'b6', 'Subtitles')
    verifyTileHtml(legacyNodes, graphicsPlacement.cell_id!, 'b7', 'Graphics')
    verifyTileHtml(legacyNodes, copyResult.cell_id, 'c5', 'Copy')
    verifyTileHtml(legacyNodes, editPlacement.cell_id!, 'b4', 'Edit')
    verifyTileHtml(legacyNodes, cleanupPlacement.cell_id!, 'a1', 'Clean OSG')

    const legacyTakeB6Html = renderCanvasTile(takeB6.id, legacyNodes.get(takeB6.id)!)
    expect(legacyTakeB6Html).toContain('cell-route-badge-outgoing')
    expect(legacyTakeB6Html).toContain('<span class="cell-route-address">b7</span>')
    const legacyTakeC5Html = renderCanvasTile(takeC5.id, legacyNodes.get(takeC5.id)!)
    expect(legacyTakeC5Html).toContain('cell-route-badge-outgoing')
    expect(legacyTakeC5Html).toContain('<span class="cell-route-address">d5</span>')

    const orphanDoc: NotebookDocument = {
      ...legacyDoc,
      cells: legacyDoc.cells.filter((cell) => cell.id === subtitlesPlacement.cell_id),
    }
    const orphanNode = canvasNodes(orphanDoc, assets, [])[0]!
    const orphanHtml = renderCanvasTile(orphanNode.id, orphanNode.data)
    expect(orphanHtml).toContain('<span class="cell-route-step">Subtitles</span>')
    expect(orphanHtml).toContain('<span class="sr-only">Subtitles</span>')
  }, testBudget(30_000))

  it('upgrades a legacy segment edge and backfills sourceCellId when re-rendering a derived cell', async () => {
    const sourceArt = await createVideoArtifact('Legacy source')
    const graphicsV1 = await createVideoArtifact('Legacy graphics v1')
    const graphicsV2 = await createVideoArtifact('Legacy graphics v2')
    const createdNotebook = unwrap(await engine.notebooks.create('Legacy upgrade'))
    const sourceCell = engine.notebooks.createCell({
      type: 'video',
      slot: { row: 0, column: 0 },
      outputArtifactId: sourceArt,
    })
    const legacyGraphics = engine.notebooks.createCell({
      type: 'video',
      slot: { row: 0, column: 1 },
      outputArtifactId: graphicsV1,
      inputs: { sourceOperation: GRAPHICS_SOURCE_OPERATION, sourceArtifactId: sourceArt, state: 'completed' },
    })
    const legacyEdge = engine.notebooks.createEdge({
      source: sourceCell.id,
      target: legacyGraphics.id,
      targetInput: 'segment',
    })
    unwrap(await engine.notebooks.write({
      ...createdNotebook,
      cells: [sourceCell, legacyGraphics],
      edges: [legacyEdge],
    }))

    const placement = await placeRenderedCell(engine, {
      notebookId: createdNotebook.id,
      operation: GRAPHICS_RENDER_JOB,
      sourceArtifactId: sourceArt,
      outputArtifactId: graphicsV2,
      fallbackLabel: 'Graphics',
      destination: (notebook) => graphicsRenderDestination(notebook, sourceArt),
      inputs: { sourceOperation: GRAPHICS_SOURCE_OPERATION, sourceArtifactId: sourceArt },
    })
    expect(placement.cell_id).toBe(legacyGraphics.id)

    const updated = unwrap(engine.notebooks.read(createdNotebook.id))
    expect(updated.cells.find((cell) => cell.id === legacyGraphics.id)?.inputs?.sourceCellId).toBe(sourceCell.id)
    expect(updated.edges).toHaveLength(1)
    expect(updated.edges[0]).toMatchObject({
      id: legacyEdge.id,
      source: sourceCell.id,
      target: legacyGraphics.id,
      targetInput: 'graphics',
    })
  })

  it('persists edit and cleanup edges through real edit_video and remove_video_graphics renders', async () => {
    const { artifactId, sourceHash } = await createRealClipArtifact('Real clip')
    const createdNotebook = unwrap(await engine.notebooks.create('Real renders'))
    const sourceCell = engine.notebooks.createCell({
      type: 'video',
      slot: { row: 0, column: 0 },
      outputArtifactId: artifactId,
    })
    unwrap(await engine.notebooks.write({
      ...createdNotebook,
      cells: [sourceCell],
      edges: [],
    }))

    const plan: SegmentPlan = {
      version: 1,
      source: { artifactId, sourceHash, fps: 12, frames: 24, width: 320, height: 180, hasAudio: false },
      segments: [
        { id: 'seg-1', role: 'cold_open', startFrame: 0, endFrame: 12, speed: 1, motion: 'repeat', audio: 'mute', look: 'none' },
      ],
    }
    const editQueued = parseToolResult<{ job_id: number; output_asset_id: string }>(
      await autoEditDef(engine).handler({
        book_id: bookId,
        asset_id: artifactId,
        notebook_id: createdNotebook.id,
        op: 'render',
        source_hash: sourceHash,
        request_id: randomUUID(),
        plan,
      }),
    )
    await expect.poll(() => engine.jobs.queue.get(editQueued.job_id)?.state, { timeout: testBudget(60_000) })
      .toBe('done')

    const cleanupReqId = randomUUID()
    const cleanupQueued = parseToolResult<{ job_id: number; output_asset_id: string }>(
      await removeVideoGraphicsDef(engine).handler({
        book_id: bookId,
        asset_id: artifactId,
        notebook_id: createdNotebook.id,
        op: 'render',
        method: 'fill',
        source_hash: sourceHash,
        request_id: cleanupReqId,
        regions: [{ id: 'box-1', x: 0.1, y: 0.1, width: 0.3, height: 0.2, start: 0.2, end: 1.0 }],
      }),
    )
    await expect.poll(() => engine.jobs.queue.get(cleanupQueued.job_id)?.state, { timeout: testBudget(60_000) })
      .toBe('done')
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(60_000) })

    const updated = unwrap(engine.notebooks.read(createdNotebook.id))
    const editCell = updated.cells.find((cell) => cell.outputArtifactId === editQueued.output_asset_id)
    const cleanupCell = updated.cells.find((cell) => cell.outputArtifactId === cleanupQueued.output_asset_id)
    expect(editCell?.inputs?.sourceCellId).toBe(sourceCell.id)
    expect(cleanupCell?.inputs?.sourceCellId).toBe(sourceCell.id)
    expect(updated.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: sourceCell.id, target: editCell!.id, targetInput: 'edit' }),
      expect.objectContaining({ source: sourceCell.id, target: cleanupCell!.id, targetInput: 'cleanup' }),
    ]))
  }, testBudget(90_000))
})
