import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import type { Engine } from 'videobook-engine'
import { BookManager } from '../../server/src/book-manager.js'
import { indexArtifact } from '../../server/src/jobs/search-index.js'
import { rebuildSearchIndex } from '../../server/src/jobs/rebuild-search-index.js'
import { searchMomentDefs } from '../../server/src/tools/search-moments.js'

interface LibraryHit {
  artifactId: string
  artifactCreatedAt: number
  owningBookId: string
  owningBookName: string
  excerpt: string
}

interface LibraryPage {
  hits: LibraryHit[]
  preparationJobs: unknown[]
  coverage: {
    state: string
    partialResults: boolean
    indexedArtifactCount: number
    totalArtifactCount: number
    books: Array<{ name: string; coverage: { state: string } }>
  }
}

describe('library moment search', () => {
  let rootDir: string | undefined
  let books: BookManager | undefined

  afterEach(async () => {
    await books?.close()
    if (rootDir) await rm(rootDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })

  it('orders hits from every book by artifact date and names the owning book', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-library-search-'))
    books = new BookManager({ libraryDir: join(rootDir, 'books') })
    await books.ready()
    const alpha = await books.create('alpha')
    const beta = await books.create('beta')
    expect(alpha.ok && beta.ok).toBe(true)
    if (!alpha.ok || !beta.ok) return
    const alphaBook = books.get(alpha.value.bookId)
    const betaBook = books.get(beta.value.bookId)
    expect(alphaBook.ok && betaBook.ok).toBe(true)
    if (!alphaBook.ok || !betaBook.ok) return
    const oldest = await indexStill(alphaBook.value.engine, 'depot', 'A red van parked at the depot')
    const middle = await indexStill(betaBook.value.engine, 'bridge', 'A red van crossing the bridge')
    const newest = await indexStill(alphaBook.value.engine, 'yard', 'A red van in the yard')
    await indexStill(betaBook.value.engine, 'boat', 'A blue boat in the harbour')
    await markBuilt(alphaBook.value.engine)
    await markBuilt(betaBook.value.engine)

    const tool = searchMomentDefs(alphaBook.value.engine, books)
      .find((entry) => entry.name === 'search_moments')
    expect(tool).toBeTruthy()
    if (!tool) return
    const search = async (query: Record<string, unknown>): Promise<LibraryPage> => {
      const result = await tool.handler({ scope: 'library', query })
      expect(result.isError, result.content[0]?.text).toBeUndefined()
      return JSON.parse(result.content[0]!.text) as LibraryPage
    }

    const page = await search({ text: 'red van', limit: 10 })
    expect(page.hits.map((hit) => hit.artifactId)).toEqual([newest, middle, oldest])
    expect(page.hits.map((hit) => hit.owningBookName)).toEqual(['alpha', 'beta', 'alpha'])
    expect(page.hits.map((hit) => hit.owningBookId)).toEqual([
      alpha.value.bookId,
      beta.value.bookId,
      alpha.value.bookId,
    ])
    expect(page.hits[0]?.excerpt).toBe('A red van in the yard')
    expect(page.hits[0]!.artifactCreatedAt).toBeGreaterThan(page.hits[1]!.artifactCreatedAt)
    expect(page.preparationJobs).toEqual([])
    expect(page.coverage).toMatchObject({
      state: 'ready',
      partialResults: false,
      indexedArtifactCount: 4,
      totalArtifactCount: 4,
    })
    expect(page.coverage.books).toHaveLength(2)
    expect(page.coverage.books).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'alpha', coverage: expect.objectContaining({ state: 'ready' }) }),
      expect.objectContaining({ name: 'beta', coverage: expect.objectContaining({ state: 'ready' }) }),
    ]))

    const oldestFirst = await search({ text: 'red van', order: 'oldest' })
    expect(oldestFirst.hits.map((hit) => hit.artifactId)).toEqual([oldest, middle, newest])
    const limited = await search({ text: 'red van', limit: 2 })
    expect(limited.hits.map((hit) => hit.artifactId)).toEqual([newest, middle])
    const none = await search({ text: 'green van' })
    expect(none.hits).toEqual([])
  })
})

async function markBuilt(engine: Engine): Promise<void> {
  const rebuilt = await rebuildSearchIndex(engine, { signal: new AbortController().signal })
  expect(rebuilt.failed).toBe(0)
}

async function indexStill(engine: Engine, label: string, summary: string): Promise<string> {
  await delay(3)
  const artifact = await engine.artifacts.create('image', label)
  if (!artifact.ok) throw new Error(artifact.error.message)
  const artifactId = artifact.value.artifactId
  const source = await engine.files.write(artifactId, 'original.jpg', Buffer.from(summary))
  if (!source.ok) throw new Error(source.error.message)
  const analysis = await engine.files.write(
    artifactId,
    '.original.analysis.json',
    JSON.stringify({ summary }),
  )
  if (!analysis.ok) throw new Error(analysis.error.message)
  const indexed = await indexArtifact(engine, artifactId)
  if (!indexed.indexed) throw new Error(`${label} was not indexed`)
  return artifactId
}
