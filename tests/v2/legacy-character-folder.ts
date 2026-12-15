import { BookManager } from '../../server/src/book-manager.js'

export interface LegacyCharacterFolder {
  bookId: string
  bookName: string
  characterId: string
}

export async function seedLegacyCharacterFolder(libraryDir: string, bookName: string, label: string): Promise<LegacyCharacterFolder> {
  const books = new BookManager({ libraryDir })
  try {
    const book = await books.create(bookName)
    if (!book.ok) throw new Error(book.error.message)
    const managed = books.get(book.value.bookId)
    if (!managed.ok) throw new Error(managed.error.message)
    const character = await managed.value.engine.artifacts.create('char', label)
    if (!character.ok) throw new Error(character.error.message)
    return { bookId: book.value.bookId, bookName: book.value.name, characterId: character.value.artifactId }
  } finally {
    await books.close()
  }
}
