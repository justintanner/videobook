import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Engine, Result } from 'videobook-engine'
import { BookManager } from '../../server/src/book-manager.js'
import { queue, setEngineRoot } from '../../server/src/queue.js'
import { indexArtifact } from '../../server/src/jobs/search-index.js'
import {
  registerRebuildSearchIndexJob,
  searchIndexBuilt,
} from '../../server/src/jobs/rebuild-search-index.js'
import { mediaLibraryDefs } from '../../server/src/tools/media-library.js'
import { searchMomentDefs } from '../../server/src/tools/search-moments.js'
import { videobookDomainDefs } from '../../server/src/tools/videobook-domain.js'
import { deleteAssetDef } from '../../server/src/tools/delete-asset.js'
import { searchWithPreparation } from '../../src/videobook/search-preparation.js'
import type { ToolDef } from '../../server/src/tools/tool-def.js'
import { testBudget } from '../../server/src/test-budget.js'

let root: string | undefined
let books: BookManager | undefined
afterEach(async () => {
  await queue.stop()
  await books?.close()
  books = undefined
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 })
})

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

async function call(tool: ToolDef, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await tool.handler(args)
  expect(result.isError, result.content[0]?.text).toBeUndefined()
  return JSON.parse(result.content[0]!.text) as Record<string, unknown>
}

async function seed(engine: Engine, summary: string): Promise<string> {
  const artifact = value(await engine.artifacts.create('video', 'preparation source'))
  value(await engine.files.write(artifact.artifactId, 'original.mp4', Buffer.from(`fixture-video-${summary}`)))
  value(await engine.files.write(artifact.artifactId, '.original.analysis.json', JSON.stringify({ summary })))
  value(await engine.metadata.artifacts.write(artifact.artifactId, 'original', { duration: 120 }))
  const objectHash = value(await engine.files.manifest(artifact.artifactId)).files[0]!.objectHash
  value(await engine.streams.register({
    artifactId: artifact.artifactId, sourcePath: 'original.mp4', objectHash, streamIndex: 0,
    kind: 'video', timeBase: { numerator: 1, denominator: 1_000 }, durationTicks: 120_000, codec: 'h264',
    video: { width: 320, height: 180, rotationDegrees: 0, pixelAspect: { numerator: 1, denominator: 1 } },
  }))
  const lease = engine.jobs.artifactWork.begin(artifact.artifactId, { kind: 'upload', ownerKind: 'job', durationMs: 60_000 })!
  expect(engine.jobs.artifactWork.complete(artifact.artifactId, lease.ownerId)).toBe(true)
  return artifact.artifactId
}

it.each([
  ['search_moments', 'book'],
  ['search_moments', 'library'],
  ['search_library_assets', 'library'],
] as const)(
  '%s (%s) returns deduplicated index rebuild work, then the client retries successfully', async (name, scope) => {
    root = await mkdtemp(join(tmpdir(), 'videobook-preparation-tools-'))
    books = new BookManager({ libraryDir: join(root, 'books') })
    await books.ready()
    const summary = value(await books.create('preparation'))
    const managed = value(books.get(summary.bookId))
    const engine = managed.engine
    const artifactId = await seed(engine, 'A lighthouse above the harbour')
    await setEngineRoot(managed.rootDir, engine)
    registerRebuildSearchIndexJob(engine)
    const searchTool = [...searchMomentDefs(engine, books), ...mediaLibraryDefs(books)].find((tool) => tool.name === name)!
    const listTool = videobookDomainDefs(engine, books).find((tool) => tool.name === 'list_jobs')!
    const args = {
      book_id: summary.bookId,
      ...(name === 'search_moments' && scope === 'library' ? { scope } : {}),
      query: name === 'search_moments' ? { text: 'lighthouse harbour', limit: 10 } : 'lighthouse harbour',
      kinds: ['video'],
    }
    expect(searchIndexBuilt(engine)).toBe(false)
    const started = performance.now()
    const [first, duplicate] = await Promise.all([call(searchTool, args), call(searchTool, args)])
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(first.preparationJobs).toEqual(duplicate.preparationJobs)
    expect(first.preparationJobs).toHaveLength(1)
    const jobs = first.preparationJobs as Array<{ bookId: string; jobId: number }>
    expect(jobs[0]?.bookId).toBe(summary.bookId)
    expect(engine.jobs.queue.list({ type: 'rebuild_search_index' })).toHaveLength(1)
    const states: boolean[] = []
    const result = await searchWithPreparation({
      search: () => call(searchTool, args),
      listJobs: async (bookId, jobIds) => call(listTool, { book_id: bookId, job_ids: jobIds }),
      onPreparing: (state) => { states.push(state) },
      isCancelled: () => false,
      intervalMs: 5,
      timeoutMs: testBudget(10_000),
    }) as {
      hits?: Array<{ artifactId: string }>
      assets?: Array<{ artifact_id: string; search_match?: { excerpt?: string } }>
      preparationJobs: unknown[]
    }
    expect(name === 'search_library_assets' ? result.assets?.[0]?.artifact_id : result.hits?.[0]?.artifactId).toBe(artifactId)
    if (name === 'search_library_assets') {
      expect(result.assets?.[0]?.search_match?.excerpt).toBe('A lighthouse above the harbour')
    }
    expect(result.preparationJobs).toEqual([])
    expect(states).toContain(true)
    expect(states.at(-1)).toBe(false)
    expect(engine.jobs.queue.get(jobs[0]!.jobId)).toMatchObject({
      state: 'done',
      result: { indexed: 1, current: 0, skipped: 0, failed: 0 },
    })
    expect(engine.jobs.queue.list({ type: 'rebuild_search_index' })).toHaveLength(1)
    const selected = await call(listTool, { job_ids: [jobs[0]!.jobId] })
    expect(selected).toHaveLength(1)
    expect((selected as unknown as Array<{ id: number }>)[0]?.id).toBe(jobs[0]!.jobId)
    await queue.stop()
    await books.close()
    books = new BookManager({ libraryDir: join(root, 'books') })
    await books.ready()
    const reopened = value(books.get(summary.bookId)).engine
    expect(searchIndexBuilt(reopened)).toBe(true)
    expect(value(reopened.search.query({ text: 'lighthouse' })).hits[0]?.artifactId).toBe(artifactId)
    await call(deleteAssetDef(reopened), { book_id: summary.bookId, asset_id: artifactId })
    const counts = reopened.catalogIntegrity().tableRowCounts
    for (const table of ['runtime_search_artifacts', 'runtime_search_text']) {
      expect(counts[table], table).toBe(0)
    }
    const empty = value(reopened.search.query({ text: 'lighthouse' }))
    expect(empty.hits).toEqual([])
    expect(empty.coverage).toMatchObject({ totalArtifactCount: 0, indexedArtifactCount: 0 })
    const replacementId = await seed(reopened, 'A lighthouse at night')
    await indexArtifact(reopened, replacementId)
    expect(value(reopened.search.query({ text: 'lighthouse' })).hits[0]?.artifactId).toBe(replacementId)
  }, testBudget(30_000),
)
