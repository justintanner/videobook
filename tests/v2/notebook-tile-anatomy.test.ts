import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { describe, expect, it } from 'vitest'
import type { PostView } from '../../server/src/posts/post-contract'
import { CellNode } from '../../src/components/videobook/NotebookCanvasNodes'
import {
  CellActionsContext,
  GenerationCatalogContext,
  MediaSlotContext,
  type GenerationCatalogEntry,
  type MediaSlotState,
} from '../../src/components/videobook/notebook-canvas-context'
import type { CanvasCellData, CanvasNode } from '../../src/videobook/notebook-canvas'
import type { AssetRecord } from '../../src/videobook/workspace-responses'

function asset(overrides: Partial<AssetRecord> = {}): AssetRecord {
  return {
    id: 'asset-d3',
    artifactId: 'artifact-d3',
    label: 'pool',
    objectHash: null,
    type: 'video',
    createdAt: '2026-11-20T12:00:00.000Z',
    mediaUrl: '/media/d3.mp4',
    thumbnailUrl: '/media/d3.jpg',
    status: 'ready',
    origin: null,
    prompt: null,
    width: 720,
    height: 1280,
    duration: 15,
    fps: 24,
    waveform: null,
    audioInfo: null,
    analysisInfo: null,
    transcript: null,
    visionAnalysis: null,
    tags: null,
    ...overrides,
  }
}

function video(overrides: Partial<CanvasCellData> = {}): CanvasCellData {
  return {
    kind: 'video',
    subtitle: 'VIDEO · CELL',
    slot: { row: 3, column: 2 },
    status: 'completed',
    outputArtifactId: 'artifact-d3',
    asset: asset(),
    videoAspectRatio: '9:16',
    videoDurationSeconds: 15,
    ...overrides,
  }
}

function generation(overrides: Partial<CanvasCellData> = {}): CanvasCellData {
  return {
    kind: 'generate_video',
    subtitle: 'GEN VIDEO · CELL',
    slot: { row: 1, column: 1 },
    status: 'completed',
    provider: 'kie',
    model: 'kie:wan/3-0-video-prime',
    prompt: 'Slow dolly across the pool. Start on @image1.',
    inputs: {
      generationMode: 'i2v',
      generationSettings: { duration: '10', aspect_ratio: '9:16' },
    },
    ...overrides,
  }
}

function postView(runtime: Partial<PostView['runtime']> = {}, sourced = true): PostView {
  return {
    id: 'post-d6',
    notebookId: 'notebook-1',
    address: '@d6',
    label: 'Post · x',
    definition: {
      version: 1,
      platform: 'x',
      account: '',
      caption: 'Sunday at the pool, one take. Which frame wins?',
      credits: '',
      notes: '',
      createdAt: '2026-11-20T09:00:00.000Z',
      source: sourced
        ? { cellId: 'video-d3', artifactId: 'artifact-d3', revision: 'r1', objectHash: 'h1', filename: 'pool.mp4', snapshotArtifactId: 'artifact-d3' }
        : null,
      lineage: [],
    },
    runtime: { status: 'draft', metrics: [], ...runtime },
  }
}

function post(postRecord: PostView, overrides: Partial<CanvasCellData> = {}): CanvasCellData {
  return {
    kind: 'post',
    subtitle: 'POST · CELL',
    slot: { row: 3, column: 5 },
    status: postRecord.runtime.status,
    post: postRecord,
    postSource: postRecord.definition.source ? { address: '@d3', asset: asset() } : undefined,
    incomingRoutes: postRecord.definition.source ? [{ address: '@d3', tokens: [], type: 'video' }] : [],
    ...overrides,
  }
}

type TileContext = {
  ready?: boolean
  slotStates?: Record<string, MediaSlotState>
}

const idle = async () => undefined

function renderTile(
  data: CanvasCellData,
  catalog: ReadonlyMap<string, GenerationCatalogEntry> = new Map(),
  context: TileContext = {},
): string {
  const props: NodeProps<CanvasNode> = {
    id: `cell-${data.kind}`,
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
  const actions = {
    ready: context.ready ?? false,
    deleteCell: idle,
    repairCell: idle,
    retryCell: idle,
    retryDownload: idle,
    setPostSource: idle,
    retryPost: idle,
    downloadPost: idle,
  }
  const slots = {
    ready: true,
    states: context.slotStates ?? {},
    onFile: () => undefined,
    onFileError: () => undefined,
    onOpenLibrary: () => undefined,
  }
  return renderToStaticMarkup(createElement(
    ReactFlowProvider,
    null,
    createElement(CellActionsContext.Provider, { value: actions },
      createElement(MediaSlotContext.Provider, { value: slots },
        createElement(GenerationCatalogContext.Provider, { value: catalog }, createElement(CellNode, props)))),
  ))
}

function headerOf(html: string): string {
  return html.slice(html.indexOf('<header class="cell-node-header"'), html.indexOf('</header>'))
}

function footOf(html: string): string {
  return html.slice(html.indexOf('<div class="cell-gen-foot"'), html.indexOf('</div>', html.indexOf('<div class="cell-gen-foot"')))
}

function infoOf(html: string): string {
  return html.slice(html.indexOf('<div class="cell-info'), html.indexOf('</div>', html.indexOf('<div class="cell-info')))
}

describe('the tile header', () => {
  it('names the cell by what it does and keeps the address as the reference handle', () => {
    const html = renderTile(video())
    const header = headerOf(html)

    expect(html).not.toContain('cell-ref-grip')
    expect(html).not.toContain('<footer')
    expect(header).toContain('<span class="cell-node-role-label">Source</span>')
    expect(header).toContain(
      '<strong class="cell-ref-address cell-ref-address-draggable nodrag nopan" data-hint="Drag into an input">@d3</strong>',
    )
    expect(header).toContain('aria-label="Open @d3 cell menu"')
  })

  it('keeps an address with nothing to hand over as plain text', () => {
    const html = renderTile(video({ outputArtifactId: undefined, asset: undefined, status: 'ready' }))

    expect(headerOf(html)).toContain('<strong class="cell-ref-address">@d3</strong>')
    expect(html).toContain('cell-media-slot')
  })

  it('sets the picture beside its length and shape on a ready video with no flag', () => {
    const html = renderTile(video())

    expect(html).toContain('<div class="cell-media-row"><div class="cell-media"')
    expect(infoOf(html)).toContain('<span class="cell-info-value">0:15</span>')
    expect(infoOf(html)).toContain('<span class="cell-info-meta">video · 9:16</span>')
    expect(headerOf(html)).not.toContain('cell-state-flag')
  })

  it('names where a derived cell came from', () => {
    const trim = renderTile(video({
      inputs: { mediaRole: 'cut-clip-output' },
      incomingRoutes: [{ address: '@d1', tokens: [], type: 'video' }],
    }))
    const finish = renderTile(video({
      derivedStep: 'Subtitles',
      incomingRoutes: [{ address: '@c6', tokens: [], type: 'video' }],
    }))

    expect(headerOf(trim)).toContain('<span class="cell-node-role-label">Trim</span>')
    expect(infoOf(trim)).toContain('<span class="cell-info-label">Trim of @d1</span>')
    expect(headerOf(finish)).toContain('<span class="cell-node-role-label">Subtitles</span>')
    expect(infoOf(finish)).toContain('<span class="cell-info-label">On @c6</span>')
  })

  it('keeps the header to role and address and puts the flag beside the picture while it is edited', () => {
    const html = renderTile(video({ status: 'trimming' }))

    expect(headerOf(html)).not.toContain('cell-state-flag')
    expect(infoOf(html)).toContain('<span class="cell-state-flag" data-tone="working" title="Trimming"><span>Trimming</span></span>')
    expect(html).toContain('cell-state-overlay-over-picture')
  })

  it('swaps the role icon for what the clock is doing', () => {
    expect(renderTile(video({ status: 'queued' }))).toContain('lucide-hourglass')
    expect(renderTile(video({ status: 'downloading' }))).toContain('lucide-download')
    expect(renderTile(video({ status: 'trimming' }))).toContain('lucide-scissors')
    expect(renderTile(video({ status: 'generating', outputArtifactId: undefined, asset: undefined, targetConnectionCount: 1 })))
      .toContain('lucide-video')
  })

  it('names the file while it uploads into an empty slot', () => {
    const html = renderTile(
      video({ outputArtifactId: undefined, asset: undefined, status: 'ready' }),
      new Map(),
      { slotStates: { 'cell-video': { operation: 'upload', error: null, fileName: 'IMG_4412.HEIC' } } },
    )

    expect(html).toContain('<span class="cell-media-slot-file">IMG_4412.HEIC</span>')
    expect(headerOf(html)).toContain('title="Uploading"')
  })

  it('counts versions in the header of a media tile', () => {
    const header = headerOf(renderTile(video({
      inputs: { outputVersionArtifactIds: ['artifact-d3-a', 'artifact-d3'] },
    })))

    expect(header).toContain('aria-label="Current output version 2 of 2"')
  })

  it('marks a cell on the way to the post with the route pip', () => {
    expect(headerOf(renderTile(video({ onRoute: true })))).toContain('class="cell-route-pip"')
    expect(headerOf(renderTile(video()))).not.toContain('cell-route-pip')
  })
})

describe('the take tile', () => {
  const take = (overrides: Partial<CanvasCellData> = {}) => video({
    inputs: { mediaRole: 'generate-video-output', producerCellId: 'gen-c2' },
    provider: 'fal',
    model: 'fal:blackforestlabs/flux-3/text-to-video',
    incomingRoutes: [{ address: '@c2', tokens: [], type: 'generate_video' }],
    take: {
      generatorId: 'gen-c2',
      number: 2,
      model: 'flux-3 · T2V',
      changes: [
        { label: 'prompt', value: '+ cliff hanger', tone: 'added' },
        { label: 'image1', value: '@a4 → @b4', tone: 'plain' },
        { label: 'model', value: 'never shown', tone: 'plain' },
      ],
    },
    ...overrides,
  })

  it('numbers the take and says what changed since the take before it', () => {
    const html = renderTile(take())
    const info = infoOf(html)

    expect(headerOf(html)).toContain('<span class="cell-node-role-label">Take #2</span>')
    expect(info).toContain('<span class="cell-info-label">prompt</span><span class="cell-info-delta" data-tone="added" title="+ cliff hanger">+ cliff hanger</span>')
    expect(info).toContain('<span class="cell-info-delta" data-tone="plain" title="@a4 → @b4">@a4 → @b4</span>')
    expect(info).not.toContain('never shown')
  })

  it('shows the first take the prompt it ran with, whole in the line\'s title', () => {
    const prompt = 'exactly like @video1 except instead of a fish she pulls out @image1'
    const info = infoOf(renderTile(take({
      take: { generatorId: 'gen-c2', number: 1, model: null, changes: [{ label: 'first run', value: prompt, tone: 'plain' }] },
    })))

    expect(info).toContain(`<span class="cell-info-label">first run</span><span class="cell-info-delta" data-tone="plain" title="${prompt}">${prompt}</span>`)
  })

  it('names both models of a model change by their catalog titles', () => {
    const html = renderTile(take({
      take: {
        generatorId: 'gen-c2',
        number: 3,
        model: 'minimax-h3 · R2V',
        changes: [{ label: 'model', value: 'wan/3-0-video → minimax-h3 · R2V', tone: 'plain', models: { from: { model: 'wan/3-0-video', provider: 'kie' }, to: { model: 'kie:minimax-h3/reference-to-video', provider: 'kie' } } }],
      },
    }), new Map([
      ['kie:wan/3-0-video', { title: 'Wan 3.0', promptRequired: true }],
      ['kie:minimax-h3/reference-to-video', { title: 'MiniMax H3', promptRequired: true }],
    ]))

    expect(infoOf(html)).toContain('<span class="cell-info-delta" data-tone="plain" title="Wan 3.0 → MiniMax H3">Wan 3.0 → MiniMax H3</span>')
    expect(infoOf(renderTile(take({
      take: { generatorId: 'gen-c2', number: 3, model: null, changes: [{ label: 'model', value: 'a → b', tone: 'plain', models: { from: { model: 'x', provider: null }, to: { model: 'y', provider: null } } }] },
    })))).toContain('>a → b</span>')
  })

  it('names the take\'s model by its catalog title and falls back to the compact id', () => {
    const titled = renderTile(take(), new Map([
      ['fal:blackforestlabs/flux-3/text-to-video', { title: 'FLUX.3', promptRequired: true }],
    ]))

    expect(infoOf(titled)).toContain('<span class="cell-info-meta">FLUX.3</span>')
    expect(infoOf(renderTile(take()))).toContain('<span class="cell-info-meta">flux-3 · T2V</span>')
  })

  it('says where a used take went instead of its shape', () => {
    const used = renderTile(take({ outgoingRoutes: [{ address: '@d6', tokens: [], type: 'video' }] }))

    expect(infoOf(used)).toContain('used → @d6')
    expect(infoOf(renderTile(take()))).toContain('<span class="cell-info-meta">video · 9:16</span>')
  })
})

describe('the tile frame', () => {
  it('lights the working frame while takes run, a post uploads or a file attaches', () => {
    const takes = renderTile(generation({ runningTakes: { count: 2, startedAt: '2026-11-24T10:00:00.000Z' } }))
    const posting = renderTile(post(postView({ status: 'posting' })))
    const attaching = renderTile(
      video({ outputArtifactId: undefined, asset: undefined, status: 'ready' }),
      new Map(),
      { slotStates: { 'cell-video': { operation: 'upload', error: null, fileName: 'IMG_4412.HEIC' } } },
    )

    expect(takes).toContain('cell-node-running')
    expect(posting).toContain('cell-node-running')
    expect(attaching).toContain('cell-node-running')
    expect(renderTile(video())).not.toContain('cell-node-running')
    expect(renderTile(generation())).not.toContain('cell-node-running')
  })

  it('asks for a generation action under the filled sparkle', () => {
    const html = renderTile(generation({ provider: undefined, model: undefined, prompt: '', inputs: {} }))
    const choose = html.slice(html.indexOf('cell-generation-choose'))

    expect(choose).toContain('class="lucide lucide-sparkle"')
    expect(choose).toContain('<strong>Choose a generation action</strong>')
  })

  it('points the post next step with the chain-link icon', () => {
    expect(renderTile(post(postView()))).toContain('class="lucide lucide-link"')
  })
})

describe('the gen tile', () => {
  it('names what it makes in the header and its settings beside the model', () => {
    const html = renderTile(generation())

    expect(headerOf(html)).toContain('<span class="cell-node-role-label">Gen video</span>')
    expect(html).toContain('cell-tone-video')
    expect(html).toContain('<span class="cell-gen-settings" title="Kie · I2V · 10s · 9:16">Kie · I2V · 10s · 9:16</span>')
  })

  it('reads mode and shape on an image gen tile and never more than two settings', () => {
    const image = renderTile(generation({
      kind: 'generate_image',
      provider: 'fal',
      model: 'fal:blackforestlabs/flux-3/edit-image',
      inputs: { generationSettings: { aspect_ratio: '1:1', resolution: '2K' } },
    }))
    const video = renderTile(generation({
      inputs: { generationMode: 'i2v', generationSettings: { duration: '10', aspect_ratio: '9:16', resolution: '720p' } },
    }))

    expect(headerOf(image)).toContain('<span class="cell-node-role-label">Gen image</span>')
    expect(image).toContain('<span class="cell-gen-settings" title="fal · EDIT · 1:1">fal · EDIT · 1:1</span>')
    expect(image).not.toContain('2K')
    expect(video).not.toContain('720p')
  })

  it('puts the model first and marks the input slots in the prompt', () => {
    const html = renderTile(generation())

    expect(html).toContain(
      '<span class="cell-generation-model"><span class="cell-model-line" title="kie:wan/3-0-video-prime">wan/3-0-video-prime</span>',
    )
    expect(html).toContain('<span class="cell-prompt-token" data-family="image">@image1</span>')
  })

  it('shows the catalog title on the tile and keeps the model id in the tooltip', () => {
    const html = renderTile(generation(), new Map([
      ['kie:wan/3-0-video-prime', { title: 'Wan 3.0 Prime', promptRequired: true }],
    ]))

    expect(html).toContain('<span class="cell-model-line" title="kie:wan/3-0-video-prime">Wan 3.0 Prime</span>')
  })

  it('names the sound-effect mode on an audio gen tile', () => {
    const html = renderTile(generation({
      kind: 'generate_audio',
      provider: 'kie',
      model: 'kie:elevenlabs/sound-effect-v2',
      operation: 'sfx',
      inputs: {},
    }))

    expect(headerOf(html)).toContain('<span class="cell-node-role-label">Gen audio</span>')
    expect(html).toContain('<span class="cell-gen-settings" title="Kie · SFX">Kie · SFX</span>')
  })

  it('writes fal in lower case on a tile, as the design does', () => {
    const html = renderTile(generation({
      provider: 'fal',
      model: 'fal:bytedance/seedance-2.0/fast/reference-to-video',
      inputs: {},
    }))

    expect(html).toContain('<span class="cell-gen-settings" title="fal · R2V">fal · R2V</span>')
  })

  it('takes the mode from the endpoint when the cell names none', () => {
    const html = renderTile(generation({
      provider: 'fal',
      model: 'fal:bytedance/seedance-2.0/fast/reference-to-video',
      inputs: { generationSettings: { duration: '10', aspect_ratio: '9:16' } },
    }))

    expect(html).toContain('<span class="cell-gen-settings" title="fal · R2V · 10s · 9:16">fal · R2V · 10s · 9:16</span>')
    expect(html).toContain('<span class="cell-model-line" title="fal:bytedance/seedance-2.0/fast/reference-to-video">seedance-2.0/fast</span>')
    expect(html).toContain('lucide-sparkles')
  })

  it('counts its takes and names the next one on Run', () => {
    const fresh = renderTile(generation(), new Map(), { ready: true })
    const fourth = renderTile(generation({ takeCount: 4 }), new Map(), { ready: true })

    expect(fresh).toContain('<span class="cell-gen-takes">No takes yet</span>')
    expect(fresh).toMatch(/<button type="button" class="cell-run-button cell-gen-run nodrag">.*Run<\/button>/)
    expect(fourth).toContain('<span class="cell-gen-takes">4 takes →</span>')
    expect(fourth).toContain('Run take #5</button>')
    expect(renderTile(generation({ takeCount: 4 }))).toContain('class="cell-run-button cell-gen-run nodrag" disabled=""')
  })

  it('keeps its prompt readable and docks a band while its takes run', () => {
    const html = renderTile(generation({
      runningTakes: { count: 2, startedAt: '2026-11-24T10:00:00.000Z' },
    }))

    expect(html).toContain('class="cell-state-dock cell-state-dock-clock"')
    expect(html).toContain('<span class="cell-state-dock-label">2 takes running</span>')
    expect(html).toContain('Slow dolly across the pool.')
    expect(headerOf(html)).not.toContain('cell-state-flag')
    expect(footOf(html)).toContain('title="Running"')
    expect(html).not.toContain('cell-state-overlay')
  })

  it('flags a missing prompt only when the model needs one and holds the run', () => {
    const needs = renderTile(generation({ prompt: undefined }), new Map([
      ['kie:wan/3-0-video-prime', { title: 'Wan 3.0 Prime', promptRequired: true }],
    ]), { ready: true })
    const optional = renderTile(generation({ prompt: undefined }), new Map([
      ['kie:wan/3-0-video-prime', { title: 'Wan 3.0 Prime', promptRequired: false }],
    ]), { ready: true })

    expect(footOf(needs)).toContain('<span class="cell-state-flag" data-tone="attention" title="No prompt"><span>No prompt</span></span>')
    expect(needs).toContain('cell-node-attention')
    expect(needs).toContain('class="cell-run-button cell-gen-run nodrag" disabled=""')
    expect(optional).not.toContain('cell-node-attention')
    expect(needs).toContain('Describe the shot. Name inputs like <span class="cell-prompt-token" data-family="image">@image1</span>.')
    expect(optional).not.toContain('cell-state-flag')
    expect(optional).toContain('Prompt optional')
  })

  it('asks for a generation action when no model is chosen', () => {
    const html = renderTile(generation({ provider: undefined, model: undefined, prompt: undefined, inputs: {} }))

    expect(html).toContain('<strong>Choose a generation action</strong>')
    expect(html).not.toContain('cell-gen-run')
    expect(headerOf(html)).not.toContain('cell-state-flag')
  })
})

describe('the post tile', () => {
  it('names the platform in the header and sets the clip beside the caption', () => {
    const html = renderTile(post(postView()))
    const header = headerOf(html)

    expect(header).toContain('<span class="cell-node-role" data-tone="post">')
    expect(header).toContain('<span class="cell-node-role-label">Post · X</span>')
    expect(header).not.toContain('cell-state-flag')
    expect(html).toContain('<div class="post-tile"><div class="post-tile-media">')
    expect(html).toContain('<img src="/media/d3.jpg" alt="" loading="lazy" decoding="async" draggable="false"/>')
    expect(html).toContain('Sunday at the pool, one take. Which frame wins?')
  })

  it('turns the next step amber once the clip is downloaded, with no delivery chips', () => {
    const html = renderTile(post(postView({ download: { completedAt: '2026-11-21T08:00:00.000Z' } })))

    expect(html).toContain('post-tile-hint post-tile-next post-tile-hint-attention')
    expect(html).not.toContain('cell-node-attention')
    expect(html).not.toContain('post-badge')
    expect(html).not.toContain('iPhone')
  })

  it('offers one-click Download in the post header when sourced', () => {
    const ready = renderTile(post(postView()), new Map(), { ready: true })
    const unready = renderTile(post(postView()))
    const unsourced = renderTile(post(postView({}, false)), new Map(), { ready: true })

    expect(headerOf(ready)).toContain('aria-label="Download @d6">Download</button>')
    expect(headerOf(unready)).toContain('aria-label="Download @d6" disabled="">Download</button>')
    expect(headerOf(unsourced)).not.toContain('Download</button>')
  })

  it('shows the latest numbers on a posted tile', () => {
    const html = renderTile(post(postView({
      status: 'posted',
      url: 'https://x.com/a/status/1',
      postedAt: '2026-11-22T10:00:00.000Z',
      metrics: [{ observedAt: '2026-11-23T10:00:00.000Z', source: 'manual', values: { views: 12400, likes: 318 } }],
    })))

    expect(html).toContain('class="post-tile-stats"')
    expect(html).toContain(' views</span>')
  })

  it('shows the platform error on a failed post', () => {
    const html = renderTile(post(postView({ status: 'failed', error: 'X turned it down: the video runs over 2:20.' })))

    expect(html).toContain('<span class="post-tile-error">X turned it down: the video runs over 2:20.</span>')
    expect(html).toContain('cell-node-error')
  })

  it('offers Retry on a failed X post once the canvas is ready', () => {
    const failed = postView({ status: 'failed', error: 'X turned it down.' })
    const tiktok: PostView = { ...failed, definition: { ...failed.definition, platform: 'tiktok' } }

    expect(renderTile(post(failed), new Map(), { ready: true })).toContain('class="post-tile-retry nodrag"')
    expect(renderTile(post(failed))).not.toContain('post-tile-retry')
    expect(renderTile(post(tiktok), new Map(), { ready: true })).not.toContain('post-tile-retry')
  })

  it('offers an empty clip slot to a post without a source', () => {
    const html = renderTile(post(postView({}, false)))

    expect(html).toContain('class="post-tile-media post-tile-slot"')
    expect(html).toContain('Choose a clip to post')
  })
})
