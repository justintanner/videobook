import type { Engine } from 'videobook-engine'
import { BookManager } from '../../server/src/book-manager.js'

export interface HistoricalFileSeed {
  bookId: string
  assetId: string
  baseRevision: string
  fileRevision: string
}

async function writeRevision(engine: Engine, assetId: string, filename: string, contents: string): Promise<string> {
  const written = await engine.files.write(assetId, filename, contents)
  if (!written.ok) throw new Error(written.error.message)
  const revision = engine.history.artifact(assetId, 1)[0]
  if (!revision) throw new Error(`No revision recorded for ${filename}`)
  return revision.hash
}

export async function seedHistoricalFile(libraryDir: string, bookName: string, label: string, file: { name: string; contents: string }): Promise<HistoricalFileSeed> {
  const books = new BookManager({ libraryDir })
  try {
    const book = await books.create(bookName)
    if (!book.ok) throw new Error(book.error.message)
    const managed = books.get(book.value.bookId)
    if (!managed.ok) throw new Error(managed.error.message)
    const engine = managed.value.engine
    const script = await engine.artifacts.create('script', label)
    if (!script.ok) throw new Error(script.error.message)
    const assetId = script.value.artifactId
    const baseRevision = await writeRevision(engine, assetId, 'original.md', `# ${label}\n`)
    const fileRevision = await writeRevision(engine, assetId, file.name, file.contents)
    return { bookId: book.value.bookId, assetId, baseRevision, fileRevision }
  } finally {
    await books.close()
  }
}
