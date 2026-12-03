import { describe, expect, it } from 'vitest'
import type { NotebookCell, NotebookCellType, NotebookEdge, NotebookGridSlot } from 'videobook-engine'
import { arrangeNotebookRounds } from '../../server/src/notebook-rounds-arrange.js'
import {
  canonicalizeNotebookPrompt,
  generatorRoundsOf,
  notebookPromptKey,
  notebookRoundHeaderSlots,
  notebookRoundsModel,
} from '../../server/src/notebook-rounds.js'
import {
  notebookLooseCellPlacement,
  notebookNewGeneratorPlacement,
  placeDerivedCell,
  placeDerivedCells,
  placeGenerationTake,
  placeLooseCell,
  placeNewGeneratorCells,
  placePostCell,
} from '../../server/src/notebook-rounds-placement.js'
import {
  notebookPromptChange,
  notebookRoundHeaders,
  notebookRunDeltas,
} from '../../src/videobook/notebook-round-headers.js'

interface Notebook {
  cells: NotebookCell[]
  edges: NotebookEdge[]
}

const V1 = 'Subject image @image1. Motion video @video1. Animate subject. Match motion, timing.'
const V2 = 'exactly like @video1 but replace the pig with the man in the green shirt @image1 at 10s his boat sinks quickly into the water, realistic, no talking'
const V3 = 'exactly like @video1 the man in the green shirt @image1 gets in the boat with the pig at 10s his boat sinks quickly into the water, realistic, no talking'
const V4 = `${V3}, single camera shot`

function cell(id: string, type: NotebookCellType, extra: Partial<NotebookCell> = {}): NotebookCell {
  return { id, type, slot: { row: 0, column: 0 }, ...extra }
}

function take(id: string, prompt: string, extra: Partial<NotebookCell> = {}): NotebookCell {
  return cell(id, 'video', { prompt, inputs: { producerCellId: '05-gen', mediaRole: 'generate-video-output' }, ...extra })
}

function edge(source: string, target: string, targetInput: string): NotebookEdge {
  return { id: `${source}>${target}`, source, target, targetInput }
}

function loyk2(): Notebook {
  return {
    cells: [
      cell('01-source', 'video', { inputs: { sourceOperation: 'download_video' } }),
      cell('02-trim', 'video', { inputs: { mediaRole: 'cut-clip-output', sourceCellId: '01-source' } }),
      cell('03-character', 'image'),
      cell('04-pending', 'generate_video', { prompt: V1 }),
      cell('05-gen', 'generate_video', { prompt: V4 }),
      take('06-take1', V1),
      take('07-take2', V2),
      take('08-take3', V3),
      take('09-take4', V3),
      take('10-take5', V4, { outputArtifactId: 'art-take5' }),
      take('11-take6', V4),
      cell('12-graphics', 'video', { inputs: { sourceOperation: 'video_graphics', sourceArtifactId: 'art-take5' } }),
      cell('13-logo', 'image'),
      cell('14-post', 'post', { inputs: { post: { source: { cellId: '12-graphics' } } } }),
    ],
    edges: [
      edge('03-character', '04-pending', 'image'),
      edge('01-source', '04-pending', 'video'),
      edge('01-source', '02-trim', 'segment'),
      edge('02-trim', '05-gen', 'video'),
      edge('03-character', '05-gen', 'image'),
      ...['06-take1', '07-take2', '08-take3', '09-take4', '10-take5', '11-take6'].map((id) => edge('05-gen', id, 'media')),
      edge('12-graphics', '14-post', 'post'),
    ],
  }
}

function arranged(notebook: Notebook): Notebook {
  const result = arrangeNotebookRounds(notebook)
  if (!result.ok) throw new Error(`needs ${result.requiredRows} rows`)
  const slots = new Map(result.slots.map(({ id, row, column }) => [id, { row, column }]))
  return { ...notebook, cells: notebook.cells.map((item) => ({ ...item, slot: slots.get(item.id) ?? item.slot })) }
}

function slotsOf(notebook: Notebook): Record<string, NotebookGridSlot> {
  return Object.fromEntries(notebook.cells.map((item) => [item.id, item.slot]))
}

function at(row: number, column: number): NotebookGridSlot {
  return { row, column }
}

function withCell(notebook: Notebook, cells: NotebookCell[], added: NotebookCell, edges: NotebookEdge[] = []): Notebook {
  return { cells: [...cells, added], edges: [...notebook.edges, ...edges] }
}

function expectClean(notebook: Notebook): void {
  expect(slotsOf(arranged(notebook))).toEqual(slotsOf(notebook))
}

function legacyVerticalLoyk2(): Notebook {
  const base = loyk2()
  const slots: Record<string, NotebookGridSlot> = {
    '01-source': at(0, 0),
    '02-trim': at(0, 1),
    '05-gen': at(0, 5),
    '03-character': at(1, 1),
    '06-take1': at(1, 2),
    '07-take2': at(1, 3),
    '08-take3': at(1, 4),
    '10-take5': at(1, 5),
    '12-graphics': at(1, 6),
    '14-post': at(1, 7),
    '09-take4': at(2, 4),
    '11-take6': at(2, 5),
    '04-pending': at(3, 2),
    '13-logo': at(4, 0),
  }
  return {
    ...base,
    cells: base.cells.map((item) => ({ ...item, slot: slots[item.id] ?? item.slot })),
  }
}

describe('causal stage-per-row layout (Clean)', () => {
  it('lays sources on top, puts each generator under its primary input with takes to the right, and finishes under their take', () => {
    const clean = arranged(loyk2())
    expect(slotsOf(clean)).toEqual({
      '01-source': at(0, 0),
      '02-trim': at(0, 1),
      '03-character': at(0, 2),
      '05-gen': at(1, 1),
      '06-take1': at(1, 2),
      '07-take2': at(1, 3),
      '08-take3': at(1, 4),
      '09-take4': at(1, 5),
      '10-take5': at(1, 6),
      '11-take6': at(1, 7),
      '12-graphics': at(2, 6),
      '14-post': at(3, 6),
      '04-pending': at(4, 0),
      '13-logo': at(5, 0),
    })
    expect(notebookRoundHeaderSlots(notebookRoundsModel(clean))).toEqual([])
    expectClean(clean)
  })

  it('wraps more than 7 takes onto continuation rows from column 2 while the generator keeps its column', () => {
    const prompts = Array.from({ length: 9 }, (_, index) => `version ${index + 1}`)
    const notebook: Notebook = {
      cells: [
        cell('05-gen', 'generate_video', { prompt: prompts[8] }),
        ...prompts.map((prompt, index) => take(`take-${index + 1}`, prompt)),
      ],
      edges: [],
    }
    const clean = slotsOf(arranged(notebook))
    expect(clean['05-gen']).toEqual(at(0, 0))
    expect(clean['take-1']).toEqual(at(0, 1))
    expect(clean['take-7']).toEqual(at(0, 7))
    expect(clean['take-8']).toEqual(at(1, 1))
    expect(clean['take-9']).toEqual(at(1, 2))
  })

  it('lays linked cells without a generator out as chains, then loose cells, then Timeline rows', () => {
    const notebook: Notebook = {
      cells: [
        cell('timeline', 'timeline', { slot: at(0, 0) }),
        cell('image', 'image', { slot: at(5, 3) }),
        cell('source', 'video', { slot: at(2, 2) }),
        cell('clip', 'video', { slot: at(9, 9 % 8), inputs: { sourceCellId: 'source' } }),
        cell('post', 'post', { slot: at(4, 4), inputs: { post: { source: { cellId: 'clip' } } } }),
      ],
      edges: [],
    }
    expect(slotsOf(arranged(notebook))).toEqual({
      source: at(0, 0),
      clip: at(0, 1),
      post: at(0, 2),
      image: at(1, 0),
      timeline: at(2, 0),
    })
  })

  it('places linked cells that only form a cycle', () => {
    const notebook: Notebook = {
      cells: [cell('img', 'image', { slot: at(9, 1) }), cell('vid', 'video', { slot: at(1, 1) })],
      edges: [edge('img', 'vid', 'image'), edge('vid', 'img', 'video')],
    }
    expect(slotsOf(arranged(notebook))).toEqual({ img: at(0, 0), vid: at(0, 1) })
  })

  it('reports the rows a layout needs when it outgrows the board', () => {
    const images = Array.from({ length: 505 }, (_, index) =>
      cell(`img-${String(index).padStart(3, '0')}`, 'image', { slot: at(Math.floor(index / 8), index % 8) }))
    const result = arrangeNotebookRounds({
      cells: [...images, cell('gen', 'generate_image'), cell('out', 'image', { inputs: { producerCellId: 'gen' } })],
      edges: [],
    })
    expect(result).toEqual({ ok: false, requiredRows: 65 })
  })
})

describe('live placement keeps a cleaned board in wired stages', () => {
  it('continues takes right of the last take and opens a row under a full stage row', () => {
    const clean = arranged(loyk2())
    const placed = placeGenerationTake(clean, '05-gen')
    expect(placed.slot).toEqual(at(2, 2))
    const next = withCell(clean, placed.cells, take('15-take7', V4, { slot: placed.slot }), [edge('05-gen', '15-take7', 'media')])
    expect(slotsOf(next)['12-graphics']).toEqual(at(3, 6))
    expect(slotsOf(next)['14-post']).toEqual(at(4, 6))
  })

  it('gives a generator its first take beside it', () => {
    const notebook: Notebook = {
      cells: [
        cell('source', 'video', { slot: at(0, 0) }),
        cell('05-gen', 'generate_video', { prompt: 'go', slot: at(1, 0) }),
      ],
      edges: [edge('source', '05-gen', 'video')],
    }
    expect(placeGenerationTake(notebook, '05-gen').slot).toEqual(at(1, 1))
  })

  it('drops a finish under its take, continues later steps right and drops a post below its render', () => {
    const clean = arranged(loyk2())
    expect(placeDerivedCell(clean, '11-take6').slot).toEqual(at(2, 7))
    expect(placeDerivedCell(clean, '12-graphics').slot).toEqual(at(2, 7))
    expect(placePostCell(clean, '12-graphics').slot).toEqual(at(3, 7))
  })

  it('keeps prep of a source in the source rows', () => {
    const clean = arranged(loyk2())
    expect(placeDerivedCell(clean, '01-source').slot).toEqual(at(0, 3))
    expect(placeDerivedCells(clean, '02-trim', 2).slots).toEqual([at(0, 3), at(0, 4)])
  })

  it('opens a row after the last stage, under the primary input, for a new generator', () => {
    const clean = arranged(loyk2())
    expect(notebookNewGeneratorPlacement(clean, ['02-trim'])).toEqual({ slot: at(5, 1), makeRoom: true })
    const opened = placeNewGeneratorCells(clean, ['02-trim'])
    expect(opened.slot).toEqual(at(5, 1))
    expect(slotsOf({ ...clean, cells: opened.cells })['13-logo']).toEqual(at(6, 0))
    expect(notebookNewGeneratorPlacement(clean, ['11-take6'])).toEqual({ slot: at(5, 6), makeRoom: true })
    expect(notebookNewGeneratorPlacement(clean)).toEqual({ slot: at(5, 0), makeRoom: true })
    expect(notebookNewGeneratorPlacement({ cells: [cell('source', 'video')], edges: [] }, ['source']))
      .toEqual({ slot: at(1, 0), makeRoom: false })
  })

  it('adds loose media to the loose rows after the stages, where Clean keeps them', () => {
    const clean = arranged(loyk2())
    expect(notebookLooseCellPlacement(clean)).toEqual({ slot: at(5, 1), makeRoom: false })
    expect(placeLooseCell(clean)).toEqual(at(5, 1))
  })
})

describe('round history tiles', () => {
  it('describes what changed between prompt versions', () => {
    expect(notebookPromptChange(V1, V2)).toEqual({ kind: 'rewritten' })
    expect(notebookPromptChange(V2, V3)).toEqual({
      kind: 'edited',
      removed: ['but replace the pig with'],
      added: ['gets in the boat with the pig'],
    })
    expect(notebookPromptChange(V3, V4)).toEqual({ kind: 'edited', removed: [], added: ['single camera shot'] })
  })

  it('emits no ghost headers on a cleaned stage-row board while still heading legacy vertical rounds', () => {
    expect(notebookRoundHeaders(arranged(loyk2()))).toEqual([])
    const legacyHeaders = notebookRoundHeaders(legacyVerticalLoyk2())
    expect(legacyHeaders.map(({ version, takeCount, slot, change }) => ({ version, takeCount, slot, change: change.kind }))).toEqual([
      { version: 1, takeCount: 1, slot: at(0, 2), change: 'first' },
      { version: 2, takeCount: 1, slot: at(0, 3), change: 'rewritten' },
      { version: 3, takeCount: 2, slot: at(0, 4), change: 'edited' },
    ])
  })

  it('draws no history tile for a generator with a single prompt version', () => {
    const notebook = arranged({ cells: [cell('05-gen', 'generate_video', { prompt: 'go' }), take('06-take1', 'go'), take('07-take2', 'go')], edges: [] })
    expect(notebookRoundHeaders(notebook)).toEqual([])
  })
})

describe('canonical prompt normalization and structured run deltas', () => {
  it('canonicalizes provider dialect phrases and markers back to authored slot tokens', () => {
    const authored = 'exactly like @video1 with @image1, add a cliff hanger ending'
    const wanDialect = 'exactly like @Video1 with @Image1, add a cliff hanger ending'
    const minimaxDialect = 'exactly like the source video with reference image 1, add a cliff hanger ending'
    const klingOmniDialect = 'exactly like <<<video_1>>> with <<<image_1>>>, add a cliff hanger ending'
    const geminiOmniDialect = 'exactly like <VIDEO_REF_0> with <IMAGE_REF_0>, add a cliff hanger ending'
    const kling4Dialect = 'exactly like @video_1 with @image_1, add a cliff hanger ending'
    const spacedDialect = 'exactly like @Video 1 with @Image 1, add a cliff hanger ending'

    for (const variant of [wanDialect, minimaxDialect, klingOmniDialect, geminiOmniDialect, kling4Dialect, spacedDialect]) {
      expect(canonicalizeNotebookPrompt(variant)).toBe(authored)
      expect(notebookPromptKey(variant)).toBe(notebookPromptKey(authored))
      expect(notebookPromptChange(authored, variant)).toEqual({ kind: 'unchanged' })
      expect(notebookPromptChange(wanDialect, variant)).toEqual({ kind: 'unchanged' })
    }

    expect(canonicalizeNotebookPrompt('start on the first frame, pass keyframe 2, end on the last frame with reference audio 1 and the loop frame'))
      .toBe('start on @firstframe, pass @keyframe2, end on @lastframe with @audio1 and @loop')
    expect(canonicalizeNotebookPrompt('use [Image 2] and [@reference_image_3] and [reference_audio_1] and <Picture 4> and <IMAGE_0>'))
      .toBe('use @image2 and @image3 and @audio1 and @image4 and @image1')
  })

  it('replays legacy tiktok-th-2026-12-01 @a6 takes with zero phantom prompt versions and accurate deltas', () => {
    const P1_WAN = 'exactly like @Video1 but replace the cat with @Image1'
    const P2_WAN = 'exactly like @Video1 with @Image1, add a cliff hanger ending'
    const P2_MINIMAX = 'exactly like the source video with reference image 1, add a cliff hanger ending'
    const P3_MINIMAX = 'exactly like the source video with reference image 1, add a cliff hanger ending, rapping'
    const P3_AUTHORED = 'exactly like @video1 with @image1, add a cliff hanger ending, rapping'

    const trimRef = { cellId: 'a2-trim', artifactId: 'art-trim' }
    const charRef = { cellId: 'b2-charsheet', artifactId: 'art-charsheet' }
    const twistRef = { cellId: 'e3-twist', artifactId: 'art-twist' }

    const doc: Notebook = {
      cells: [
        cell('a2-trim', 'video', { outputArtifactId: 'art-trim' }),
        cell('b2-charsheet', 'image', { outputArtifactId: 'art-charsheet' }),
        cell('d4-gen-img', 'generate_image', { prompt: 'twist still from @image1' }),
        cell('e3-twist', 'image', {
          outputArtifactId: 'art-twist',
          inputs: { producerCellId: 'd4-gen-img', mediaRole: 'generate-image-output' },
        }),
        cell('a6-gen-vid', 'generate_video', {
          prompt: P3_AUTHORED,
          provider: 'kie',
          model: 'kie:minimax-h3/reference-to-video',
        }),
        cell('b3-take1', 'video', {
          prompt: P1_WAN,
          provider: 'kie',
          model: 'kie:wan/3-0-video',
          inputs: {
            producerCellId: 'a6-gen-vid',
            mediaRole: 'generate-video-output',
            resolvedPrompt: P1_WAN,
            runOrdinal: 1,
            runInputs: { video1: trimRef, image1: charRef },
          },
        }),
        cell('b4-take2', 'video', {
          prompt: P2_WAN,
          provider: 'kie',
          model: 'kie:wan/3-0-video',
          inputs: {
            producerCellId: 'a6-gen-vid',
            mediaRole: 'generate-video-output',
            resolvedPrompt: P2_WAN,
            runOrdinal: 2,
            runInputs: { video1: trimRef, image1: twistRef },
          },
        }),
        cell('c5-take3', 'video', {
          prompt: P2_MINIMAX,
          provider: 'kie',
          model: 'kie:minimax-h3/reference-to-video',
          inputs: {
            producerCellId: 'a6-gen-vid',
            mediaRole: 'generate-video-output',
            resolvedPrompt: P2_MINIMAX,
            runOrdinal: 3,
            runInputs: { video1: trimRef, image1: twistRef },
          },
        }),
        cell('b6-take4', 'video', {
          prompt: P3_MINIMAX,
          provider: 'kie',
          model: 'kie:minimax-h3/reference-to-video',
          inputs: {
            producerCellId: 'a6-gen-vid',
            mediaRole: 'generate-video-output',
            resolvedPrompt: P3_MINIMAX,
            runOrdinal: 4,
            runInputs: { video1: trimRef, image1: twistRef },
          },
        }),
      ],
      edges: [
        edge('a2-trim', 'a6-gen-vid', 'video'),
        edge('e3-twist', 'a6-gen-vid', 'image'),
        edge('d4-gen-img', 'e3-twist', 'media'),
        edge('a6-gen-vid', 'b3-take1', 'media'),
        edge('a6-gen-vid', 'b4-take2', 'media'),
        edge('a6-gen-vid', 'c5-take3', 'media'),
        edge('a6-gen-vid', 'b6-take4', 'media'),
      ],
    }

    const model = notebookRoundsModel(doc)
    const gen = generatorRoundsOf(model, 'a6-gen-vid')!
    expect(gen.rounds.map((round) => round.takeIds)).toEqual([
      ['b3-take1'],
      ['b4-take2', 'c5-take3'],
      ['b6-take4'],
    ])
    expect(gen.currentRound).toBe(2)

    const deltas = notebookRunDeltas(doc)
    expect(deltas.get('b3-take1')).toEqual({
      takeId: 'b3-take1',
      previousTakeId: null,
      runOrdinal: 1,
      promptChange: { kind: 'first' },
      modelChange: null,
      inputChanges: [],
    })
    expect(deltas.get('b4-take2')).toEqual({
      takeId: 'b4-take2',
      previousTakeId: 'b3-take1',
      runOrdinal: 2,
      promptChange: {
        kind: 'edited',
        removed: ['but replace the cat'],
        added: ['add a cliff hanger ending'],
      },
      modelChange: null,
      inputChanges: [{
        slot: 'image1',
        kind: 'swapped',
        from: charRef,
        to: twistRef,
      }],
    })
    expect(deltas.get('c5-take3')).toEqual({
      takeId: 'c5-take3',
      previousTakeId: 'b4-take2',
      runOrdinal: 3,
      promptChange: { kind: 'unchanged' },
      modelChange: {
        fromModel: 'kie:wan/3-0-video',
        toModel: 'kie:minimax-h3/reference-to-video',
        fromProvider: 'kie',
        toProvider: 'kie',
      },
      inputChanges: [],
    })
    expect(deltas.get('b6-take4')).toEqual({
      takeId: 'b6-take4',
      previousTakeId: 'c5-take3',
      runOrdinal: 4,
      promptChange: {
        kind: 'edited',
        removed: [],
        added: ['rapping'],
      },
      modelChange: null,
      inputChanges: [],
    })

    const clean = arranged(doc)
    expect(slotsOf(clean)).toEqual({
      'a2-trim': at(0, 0),
      'b2-charsheet': at(0, 1),
      'd4-gen-img': at(1, 0),
      'e3-twist': at(1, 1),
      'a6-gen-vid': at(2, 0),
      'b3-take1': at(2, 1),
      'b4-take2': at(2, 2),
      'c5-take3': at(2, 3),
      'b6-take4': at(2, 4),
    })
    expect(notebookRoundHeaders(clean)).toEqual([])
    expectClean(clean)

    const legacySlots: Record<string, NotebookGridSlot> = {
      'a6-gen-vid': at(0, 4),
      'b3-take1': at(1, 2),
      'b4-take2': at(1, 3),
      'c5-take3': at(2, 3),
      'b6-take4': at(1, 4),
    }
    const legacyDoc: Notebook = {
      ...doc,
      cells: doc.cells.map((item) => ({ ...item, slot: legacySlots[item.id] ?? item.slot })),
    }
    const headers = notebookRoundHeaders(legacyDoc)
    expect(headers).toHaveLength(2)
    expect(headers.map((header) => ({
      version: header.version,
      takeCount: header.takeCount,
      promptChange: header.promptChange,
      modelChange: header.modelChange,
      inputChanges: header.inputChanges,
    }))).toEqual([
      {
        version: 1,
        takeCount: 1,
        promptChange: { kind: 'first' },
        modelChange: null,
        inputChanges: [],
      },
      {
        version: 2,
        takeCount: 2,
        promptChange: {
          kind: 'edited',
          removed: ['but replace the cat'],
          added: ['add a cliff hanger ending'],
        },
        modelChange: null,
        inputChanges: [{
          slot: 'image1',
          kind: 'swapped',
          from: charRef,
          to: twistRef,
        }],
      },
    ])
  })
})

describe('a creation session laid out by live placement alone', () => {
  const placed = (notebook: Notebook, added: NotebookCell, slot: NotebookGridSlot, edges: NotebookEdge[], cells = notebook.cells): Notebook =>
    withCell(notebook, cells, { ...added, slot }, edges)

  function addDerived(notebook: Notebook, sourceId: string, added: NotebookCell, targetInput: string): Notebook {
    const { cells, slot } = placeDerivedCell(notebook, sourceId)
    return placed(notebook, added, slot, [edge(sourceId, added.id, targetInput)], cells)
  }

  function addGenerator(notebook: Notebook, inputs: Array<[string, string]>, added: NotebookCell): Notebook {
    const { cells, slot } = placeNewGeneratorCells(notebook, inputs.map(([id]) => id))
    return placed(notebook, added, slot, inputs.map(([id, input]) => edge(id, added.id, input)), cells)
  }

  function addTake(notebook: Notebook, generatorId: string, added: NotebookCell): Notebook {
    const { cells, slot } = placeGenerationTake(notebook, generatorId)
    return placed(notebook, added, slot, [edge(generatorId, added.id, 'media')], cells)
  }

  it('builds clip, trim, frame, both generators, four takes, subtitles, graphics and the post where Clean would put them', () => {
    const steps: Array<(notebook: Notebook) => Notebook> = [
      (notebook) => placed(notebook, cell('01-clip', 'video', { inputs: { sourceOperation: 'download_video' } }), placeLooseCell(notebook), []),
      (notebook) => addDerived(notebook, '01-clip', cell('02-trim', 'video', { inputs: { mediaRole: 'cut-clip-output', sourceCellId: '01-clip' } }), 'segment'),
      (notebook) => addDerived(notebook, '02-trim', cell('03-frame', 'image', { inputs: { mediaRole: 'extract-frame-output', sourceCellId: '02-trim' } }), 'segment'),
      (notebook) => addGenerator(notebook, [['03-frame', 'image']], cell('04-gen-image', 'generate_image', { prompt: 'the man from @image1 on a fishing line' })),
      (notebook) => addTake(notebook, '04-gen-image', cell('05-still', 'image', {
        prompt: 'the man from @image1 on a fishing line',
        inputs: { producerCellId: '04-gen-image', mediaRole: 'generate-image-output', runOrdinal: 1 },
      })),
      (notebook) => addGenerator(notebook, [['02-trim', 'video'], ['05-still', 'image']], cell('06-gen-video', 'generate_video', { prompt: V2 })),
      ...[1, 2, 3, 4].map((run) => (notebook: Notebook) => addTake(notebook, '06-gen-video', take(`07-take${run}`, V2, {
        inputs: { producerCellId: '06-gen-video', mediaRole: 'generate-video-output', runOrdinal: run },
      }))),
      (notebook) => addDerived(notebook, '07-take4', cell('08-subtitles', 'video', { inputs: { sourceOperation: 'caption_video', sourceCellId: '07-take4' } }), 'subtitles'),
      (notebook) => addDerived(notebook, '08-subtitles', cell('09-graphics', 'video', { inputs: { sourceOperation: 'video_graphics', sourceCellId: '08-subtitles' } }), 'graphics'),
      (notebook) => {
        const { cells, slot } = placePostCell(notebook, '09-graphics')
        return placed(notebook, cell('10-post', 'post', { inputs: { post: { source: { cellId: '09-graphics' } } } }), slot, [edge('09-graphics', '10-post', 'post')], cells)
      },
    ]
    let notebook: Notebook = { cells: [], edges: [] }
    for (const step of steps) {
      notebook = step(notebook)
      expectClean(notebook)
    }
    expect(slotsOf(notebook)).toEqual({
      '01-clip': at(0, 0),
      '02-trim': at(0, 1),
      '03-frame': at(0, 2),
      '04-gen-image': at(1, 2),
      '05-still': at(1, 3),
      '06-gen-video': at(2, 1),
      '07-take1': at(2, 2),
      '07-take2': at(2, 3),
      '07-take3': at(2, 4),
      '07-take4': at(2, 5),
      '08-subtitles': at(3, 5),
      '09-graphics': at(3, 6),
      '10-post': at(4, 6),
    })
  })
})
