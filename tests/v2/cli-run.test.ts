import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { availablePort } from './e2e-harness.js'
import { callTool } from './mcp-http-test-server.js'
import { cleanupCli, connectMcp, runCli, spawnCli, stopCli, tempDir, waitForHealth } from './cli-harness.js'
import { testBudget } from '../../server/src/test-budget.js'

const APP_TOOLS = ['book_archive', 'chat', 'record_prompt', 'remember_generation_provider', 'slash_commands']

function listedNames(stdout: string): string[] {
  return stdout.split('\n').filter(Boolean).map((line) => line.split(' ')[0]!)
}

describe('videobook run, tools and gc-books', () => {
  afterEach(cleanupCli)

  it('runs a tool on a temporary owner, prints only the result, and leaves nothing running', async () => {
    const home = join(await tempDir(), 'home')
    const result = await runCli(['run', 'create_book', 'name=cli-run', '--home', home])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ name: 'cli-run', bookId: expect.any(String) })
    expect(result.stderr).toContain('[shutdown-complete]')
    await expect(access(join(home, 'books', '.videobook-server.json'))).rejects.toMatchObject({ code: 'ENOENT' })

    const listed = await runCli(['run', 'list_books', '--home', home])
    expect(listed.code).toBe(0)
    expect(JSON.parse(listed.stdout)).toEqual([expect.objectContaining({ name: 'cli-run' })])
  }, testBudget(120_000))

  it('calls tools through a running owner and refuses gc-books while it runs', async () => {
    const home = join(await tempDir(), 'home')
    const port = await availablePort()
    const base = `http://127.0.0.1:${port}`
    const owner = spawnCli(['serve', '--headless', '--port', String(port), '--home', home])
    await waitForHealth(base, owner)

    const created = await runCli(['run', 'create_book', 'name=via-owner', '--home', home])
    expect(created.code).toBe(0)
    const book = JSON.parse(created.stdout) as { bookId: string }
    const http = await connectMcp(`${base}/mcp`)
    try {
      expect(await callTool<Array<{ bookId: string }>>(http, 'list_books', {}))
        .toEqual([expect.objectContaining({ bookId: book.bookId })])
    } finally {
      await http.close()
    }
    expect(JSON.parse(await readFile(join(home, 'books', '.videobook-server.json'), 'utf8'))).toMatchObject({ pid: owner.child.pid })

    const ownerTools = await runCli(['tools', '--home', home])
    expect(ownerTools.code).toBe(0)
    expect(listedNames(ownerTools.stdout)).toContain('create_book')
    expect(listedNames(ownerTools.stdout).filter((name) => APP_TOOLS.includes(name))).toEqual([])
    const slash = await runCli(['run', 'slash_commands', '--home', home])
    expect(slash.code).toBe(1)
    expect(slash.stdout).toBe('')

    const gc = await runCli(['gc-books', '--home', home])
    expect(gc.code).toBe(1)
    expect(gc.stderr).toContain(`videobook is running at ${base} (pid ${owner.child.pid}); stop it before collecting catalog garbage.`)
    expect(await stopCli(owner)).toBe(0)

    const collected = await runCli(['gc-books', '--home', home])
    expect(collected.code).toBe(0)
    expect(JSON.parse(collected.stdout)).toEqual({ catalogs: [expect.objectContaining({ bookId: book.bookId })] })
  }, testBudget(120_000))

  it('reports unknown tools and invalid arguments with exit code 1', async () => {
    const home = join(await tempDir(), 'home')
    const unknown = await runCli(['run', 'nope_tool', '--home', home])
    expect(unknown.code).toBe(1)
    expect(unknown.stderr).toContain('Tool nope_tool not found')
    const invalid = await runCli(['run', 'create_book', 'name=42', '--home', home])
    expect(invalid.code).toBe(1)
    expect(invalid.stdout).toBe('')
  }, testBudget(120_000))

  it('waits for a job queued on a running owner and reports how it ended', async () => {
    const home = join(await tempDir(), 'home')
    const port = await availablePort()
    const owner = spawnCli(['serve', '--headless', '--port', String(port), '--home', home])
    await waitForHealth(`http://127.0.0.1:${port}`, owner)
    const created = await runCli(['run', 'create_book', 'name=jobs', '--home', home])
    const book = JSON.parse(created.stdout) as { bookId: string }
    const closedPort = await availablePort()
    const download = await runCli([
      'run', 'download_video', `book_id=${book.bookId}`, `url=http://127.0.0.1:${closedPort}/missing.mp4`, '--timeout', '100', '--home', home,
    ])
    expect(download.code, download.stdout + download.stderr).toBe(1)
    const queued = JSON.parse(download.stdout) as { job_id: string; status: string }
    expect(queued.status).toBe('enqueued')
    expect(download.stderr).toContain(`Waiting for job ${queued.job_id}...`)
    expect(download.stderr).toContain(`Job ${queued.job_id} failed`)
    const http = await connectMcp(`http://127.0.0.1:${port}/mcp`)
    try {
      const jobs = await callTool<Array<{ jobKey: string; state: string }>>(http, 'list_jobs', { book_id: book.bookId, job_keys: [queued.job_id, 'unknown-job'] })
      expect(jobs).toEqual([expect.objectContaining({ jobKey: queued.job_id, state: 'failed' })])
    } finally {
      await http.close()
    }
    expect(await stopCli(owner)).toBe(0)
  }, testBudget(180_000))

  it('lists tools without opening the library', async () => {
    const home = join(await tempDir(), 'home')
    const result = await runCli(['tools', '--home', home])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('create_book <name>')
    expect(result.stdout).toContain('list_books')
    expect(result.stdout).toContain('doctor <book_id> [asset_id] [fix] [gc] [clean]')
    expect(listedNames(result.stdout).filter((name) => APP_TOOLS.includes(name))).toEqual([])
    await expect(access(join(home, 'books'))).rejects.toMatchObject({ code: 'ENOENT' })
  }, testBudget(60_000))
})
