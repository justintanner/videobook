import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createEngine, type SearchHit } from 'videobook-engine'
import { rebuildSearchIndex } from '../../server/src/jobs/rebuild-search-index.js'
import { searchMomentDefs } from '../../server/src/tools/search-moments.js'
import type { ToolDef } from '../../server/src/tools/tool-def.js'

function resultJson(result: Awaited<ReturnType<ToolDef['handler']>>): unknown {
  expect(result.isError, result.content[0]?.text).toBeUndefined()
  return JSON.parse(result.content[0]!.text) as unknown
}

describe('moment search MCP tools', () => {
  let rootDir: string | undefined

  afterEach(async () => {
    if (rootDir) await rm(rootDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })

  it('returns dated moments, reasons and coverage, then pins and sequences a hit', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-search-tools-'))
    const engine = createEngine({ durableWrites: false, rootDir, initialBookName: 'search-tools' })
    await engine.ready
    const artifact = await engine.artifacts.create('video', 'golden-hour-van')
    expect(artifact.ok).toBe(true)
    if (!artifact.ok) return
    const written = await engine.files.write(
      artifact.value.artifactId,
      'original.mp4',
      Buffer.from('video'),
    )
    expect(written.ok).toBe(true)
    const fileManifest = await engine.files.manifest(artifact.value.artifactId)
    expect(fileManifest.ok).toBe(true)
    if (!fileManifest.ok) return
    const objectHash = fileManifest.value.files[0]?.objectHash
    expect(objectHash).toBeTruthy()
    if (!objectHash) return
    const stream = await engine.streams.register({
      artifactId: artifact.value.artifactId,
      sourcePath: 'original.mp4',
      objectHash,
      streamIndex: 0,
      kind: 'video',
      timeBase: { numerator: 1, denominator: 1_000 },
      durationTicks: 10_000,
      codec: 'h264',
      video: {
        width: 1920,
        height: 1080,
        rotationDegrees: 0,
        pixelAspect: { numerator: 1, denominator: 1 },
      },
    })
    expect(stream.ok).toBe(true)
    if (!stream.ok) return
    const moment = {
      streamId: stream.value.streamId,
      objectHash,
      startTick: 2_000,
      durationTicks: 3_000,
      timeBase: { numerator: 1, denominator: 1_000 },
    }
    expect(engine.search.index({
      artifactId: artifact.value.artifactId,
      objectHash,
      location: {
        kind: 'timed',
        artifactId: artifact.value.artifactId,
        range: { ...moment, startTick: 0, durationTicks: 10_000 },
      },
      entries: [{
        kind: 'description',
        text: 'A red delivery van crosses a sunlit yard',
        location: { kind: 'timed', artifactId: artifact.value.artifactId, range: moment },
        representativeTick: 3_500,
      }],
    }).ok).toBe(true)
    await rebuildSearchIndex(engine, { signal: new AbortController().signal })

    const tools = new Map(searchMomentDefs(engine).map((tool) => [tool.name, tool]))
    const search = resultJson(await tools.get('search_moments')!.handler({
      book_id: engine.book.get().bookId,
      query: { text: 'red van', limit: 5 },
    })) as {
      hits: SearchHit[]
      coverage: { state: string; partialResults: boolean }
      preparationJobs: unknown[]
    }
    expect(search.hits).toHaveLength(1)
    expect(search.hits[0]).toMatchObject({
      artifactId: artifact.value.artifactId,
      artifactCreatedAt: artifact.value.createdAt,
      excerpt: 'A red delivery van crosses a sunlit yard',
      location: { kind: 'timed', range: { startTick: 2_000, durationTicks: 3_000 } },
      score: 1,
      signals: [expect.objectContaining({ kind: 'metadata' })],
    })
    expect(search.coverage).toMatchObject({ state: 'ready', partialResults: false })
    expect(search.preparationJobs).toEqual([])
    const unmatched = resultJson(await tools.get('search_moments')!.handler({
      book_id: engine.book.get().bookId,
      query: { text: 'red van', modalities: ['speech'] },
    })) as { hits: SearchHit[] }
    expect(unmatched.hits).toEqual([])
    expect(tools.has('get_search_index_status')).toBe(false)
    const indexCoverage = resultJson(await tools.get('get_search_coverage')!.handler({
      book_id: engine.book.get().bookId,
      asset_id: artifact.value.artifactId,
    }))
    expect(indexCoverage).toMatchObject({ state: 'ready', indexedArtifactCount: 1, entryCount: 1 })
    const ingest = resultJson(await tools.get('list_ingest_status')!.handler({
      book_id: engine.book.get().bookId,
    })) as Array<{ state: string; missingOutputs: string[]; phases: Record<string, string> }>
    expect(ingest).toEqual([
      expect.objectContaining({
        state: 'partial',
        missingOutputs: ['proxy'],
        phases: expect.objectContaining({ search: 'ready' }),
      }),
    ])
    const notebook = await engine.notebooks.create('Search selects')
    expect(notebook.ok).toBe(true)
    if (!notebook.ok) return
    const coverage = resultJson(
      await tools.get('suggest_sequence_coverage')!.handler({
        book_id: engine.book.get().bookId,
        text: 'delivery van',
        timeline_start_frame: 180,
        duration_frames: 45,
      }),
    ) as {
      existingFirst: boolean
      hits: SearchHit[]
      generationFallback: { offered: boolean }
    }
    expect(coverage).toMatchObject({
      existingFirst: true,
      generationFallback: { offered: false },
    })
    expect(coverage.hits[0]?.artifactId).toBe(artifact.value.artifactId)
    const pinned = resultJson(await tools.get('pin_search_moment')!.handler({
      book_id: engine.book.get().bookId,
      notebook_id: notebook.value.id,
      cell_label: 'Red van selects',
      query: { text: 'red van' },
      hit: search.hits[0],
    })) as { cell: { type: string; pinnedResults: SearchHit[] } }
    expect(pinned.cell.type).toBe('video')
    expect(pinned.cell.pinnedResults).toHaveLength(1)
    const sent = resultJson(await tools.get('send_search_moment_to_sequence')!.handler({
      book_id: engine.book.get().bookId,
      hit: search.hits[0],
    })) as { commit: { sequence: { clips: Array<{ source: { artifactId: string } }> } } }
    expect(sent.commit.sequence.clips).toEqual([
      expect.objectContaining({
        source: expect.objectContaining({ artifactId: artifact.value.artifactId }),
      }),
    ])
    const targets = resultJson(
      await tools.get('list_sequence_replace_targets')!.handler({
        book_id: engine.book.get().bookId,
      }),
    ) as {
      targets: Array<{ clipId: string; timelineStartFrame: number }>
    }
    expect(targets.targets).toHaveLength(1)
    const replaceTarget = targets.targets.find((target) =>
      target.timelineStartFrame === 0)
    expect(replaceTarget).toBeTruthy()
    if (!replaceTarget) return
    const replacementHit: SearchHit = {
      ...search.hits[0]!,
      location: {
        kind: 'timed',
        artifactId: artifact.value.artifactId,
        range: {
          streamId: stream.value.streamId,
          objectHash,
          startTick: 5_000,
          durationTicks: 2_000,
          timeBase: stream.value.timeBase,
        },
      },
      representativeTick: 6_000,
    }
    const replacementPreview = resultJson(
      await tools.get('replace_sequence_clip_with_search_moment')!.handler({
        book_id: engine.book.get().bookId,
        hit: replacementHit,
        clip_id: replaceTarget.clipId,
      }),
    ) as {
      confirmationRequired: boolean
      commandId: string
      baseRevision: string
      preview: { valid: boolean; previewHash: string }
    }
    expect(replacementPreview).toMatchObject({
      confirmationRequired: true,
      preview: { valid: true },
    })
    expect(engine.sequences.getPrimary().clips[0]?.source).toMatchObject({
      kind: 'timed',
      range: { startTick: 2_000 },
    })
    const replacement = resultJson(
      await tools.get('replace_sequence_clip_with_search_moment')!.handler({
        book_id: engine.book.get().bookId,
        hit: replacementHit,
        clip_id: replaceTarget.clipId,
        command_id: replacementPreview.commandId,
        base_revision: replacementPreview.baseRevision,
        preview_hash: replacementPreview.preview.previewHash,
      }),
    ) as {
      commit: {
        sequence: {
          clips: Array<{ source: { kind: string; range: { startTick: number } } }>
        }
      }
    }
    expect(replacement.commit.sequence.clips).toEqual(expect.arrayContaining([
      expect.objectContaining({
        source: expect.objectContaining({
          kind: 'timed',
          range: expect.objectContaining({ startTick: 5_000 }),
        }),
      }),
    ]))
    engine.close()
  })
})
