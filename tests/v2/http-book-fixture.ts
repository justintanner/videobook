import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { aroundAll, aroundEach } from 'vitest'
import { callTool, startServer, stopServer } from './mcp-http-test-server.js'
import type { StartedServer } from './mcp-http-test-server.js'

interface HttpBook {
  rootDir: string
  baseUrl: string
  client: Client
  bookId: string
}

export function useHttpBook(clientName: string, setup: (book: HttpBook) => void | Promise<void>): void {
  let serverRoot: string
  let server: StartedServer

  aroundAll(async (runSuite) => {
    serverRoot = await mkdtemp(join(tmpdir(), 'videobook-http-endpoints-'))
    try {
      server = await startServer(serverRoot)
      try {
        await runSuite()
      } finally {
        await stopServer(server)
      }
    } finally {
      await rm(serverRoot, { recursive: true, force: true, maxRetries: 3 })
    }
  })

  aroundEach(async (runTest) => {
    const rootDir = await mkdtemp(join(serverRoot, 'case-'))
    const client = new Client({ name: clientName, version: '1' }, {
      capabilities: {}, supportedProtocolVersions: ['2026-07-28'], versionNegotiation: { mode: { pin: '2026-07-28' } },
    })
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(server.url)))
      const book = await callTool<{ bookId: string; name: string }>(client, 'create_book', { name: basename(rootDir) })
      try {
        await setup({ rootDir, baseUrl: new URL(server.url).origin, client, bookId: book.bookId })
        await runTest()
      } finally {
        await callTool(client, 'delete_book', { book_id: book.bookId, confirm_name: book.name })
      }
    } finally {
      await Promise.all([client.close(), rm(rootDir, { recursive: true, force: true, maxRetries: 3 })])
    }
  })
}
