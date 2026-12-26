import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Client } from '@modelcontextprotocol/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { connectMcpClient } from '../../src/videobook/mcp-client'
import { fetchXConnectionStatus, startXConnection } from '../../src/videobook/x-connection'
import { callTool, startServer, stopServer, type StartedServer } from './mcp-http-test-server'

const hosted = 'https://vb.superlzy.com'
const local = 'http://127.0.0.1:8765/callback'

describe('Connect X callbacks', () => {
  let root: string
  let server: StartedServer
  let client: Client
  let callback: string
  const call = (tool: string, args: Record<string, unknown>) => callTool<unknown>(client, tool, args)

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'videobook-x-oauth-'))
    const originalOrigin = process.env.VIDEOBOOK_X_CALLBACK_ORIGIN
    process.env.X_CLIENT_ID = 'test-client'
    process.env.X_CLIENT_SECRET = 'test-secret'
    delete process.env.VIDEOBOOK_X_CALLBACK_ORIGIN
    try {
      server = await startServer(root)
    } finally {
      delete process.env.X_CLIENT_ID
      delete process.env.X_CLIENT_SECRET
      if (originalOrigin !== undefined) process.env.VIDEOBOOK_X_CALLBACK_ORIGIN = originalOrigin
    }
    client = await connectMcpClient(server.url, 'x-connection-test')
    callback = new URL('/api/x/callback', server.url).href
  })

  afterAll(async () => {
    await client?.close()
    await stopServer(server)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })

  it('returns to vb.superlzy.com and only completes the current connection', async () => {
    const old = new URL(await startXConnection(call, hosted))
    const auth = new URL(await startXConnection(call, hosted))
    expect(auth.origin).toBe('https://x.com')
    expect(auth.searchParams.get('redirect_uri')).toBe('https://vb.superlzy.com/api/x/callback')
    const denial = `${callback}?error=access_denied&state=${auth.searchParams.get('state')}`
    expect((await fetch(denial, { headers: { Origin: 'https://other.example' } })).status).toBe(403)
    expect((await fetch(`${callback}?state=${old.searchParams.get('state')}`)).status).toBe(400)
    expect((await fetch(callback)).status).toBe(400)
    expect(await fetchXConnectionStatus(call)).toMatchObject({ pending: true, error: null })
    expect((await fetch(denial)).status).toBe(400)
    expect(await fetchXConnectionStatus(call)).toMatchObject({ pending: false, error: 'X authorization was declined.' })
  })

  it('rejects arbitrary callback origins and paths', async () => {
    for (const origin of ['http://vb.superlzy.com', hosted + '.example', hosted + '/other', hosted + '@example.com']) {
      await expect(startXConnection(call, origin)).rejects.toThrow('VIDEOBOOK_X_CALLBACK_ORIGIN')
    }
  })

  it.each([undefined, 'http://localhost:5173', 'http://127.0.0.1:3001', 'http://[::1]:3001'])(
    'keeps the loopback listener for %s and rejects its state at the hosted route',
    async (origin) => {
      const auth = new URL(await startXConnection(call, origin))
      expect(auth.searchParams.get('redirect_uri')).toBe(local)
      const query = `?state=${auth.searchParams.get('state')}&error=access_denied`
      expect((await fetch(callback + query)).status).toBe(400)
      expect((await fetch(local + query)).status).toBe(400)
      expect(await fetchXConnectionStatus(call)).toMatchObject({ pending: false, error: 'X authorization was declined.' })
    },
  )
})
