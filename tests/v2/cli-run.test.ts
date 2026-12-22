import { createHash } from 'node:crypto'
import { access, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it } from 'vitest'
import { runFfmpeg } from '../../server/src/ffmpeg.js'
import { availablePort } from './e2e-harness.js'
import { callTool } from './mcp-http-test-server.js'
import { cleanupCli, connectMcp, runCli, spawnCli, stopCli, tempDir, waitForHealth } from './cli-harness.js'
import { testBudget } from '../../server/src/test-budget.js'

const APP_TOOLS = ['book_archive', 'chat', 'record_prompt', 'remember_generation_provider', 'set_analysis_model', 'slash_commands']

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

  it('reads arguments from files and saves the picture a tool returns', async () => {
    const work = await tempDir()
    const home = join(work, 'home')
    const port = await availablePort()
    const base = `http://127.0.0.1:${port}`
    const owner = spawnCli(['serve', '--headless', '--port', String(port), '--home', home])
    await waitForHealth(base, owner)
    const created = await runCli(['run', 'create_book', 'name=file-args', '--home', home])
    const book = JSON.parse(created.stdout) as { bookId: string }

    const clip = join(work, 'clip.mp4')
    await runFfmpeg([
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=3,noise=alls=40:allf=t',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '8M', '-pix_fmt', 'yuv420p', clip,
    ])
    const clipBytes = await readFile(clip)
    expect(clipBytes.length).toBeGreaterThan(2_000_000)
    const uploaded = await runCli(
      ['run', 'upload_file', `book_id=${book.bookId}`, 'filename=clip.mp4', '--base64', `data=${clip}`, '--timeout', '200', '--home', home],
      undefined,
      testBudget(200_000),
    )
    expect(uploaded.code, uploaded.stdout + uploaded.stderr).toBe(0)
    const asset = JSON.parse(uploaded.stdout.split('\n')[0]!) as { assetId: string }
    const stored = Buffer.from(await (await fetch(`${base}/files/${book.bookId}/${asset.assetId}/original.mp4`)).arrayBuffer())
    expect(createHash('sha256').update(stored).digest('hex')).toBe(createHash('sha256').update(clipBytes).digest('hex'))

    const zooms = join(work, 'zooms.json')
    await writeFile(zooms, `${JSON.stringify([{ start_seconds: 0.5, end_seconds: 2, scale: 1.5 }], null, 2)}\n`)
    const sheetPath = join(work, 'preview.jpg')
    const preview = await runCli([
      'run', 'zoom_video', `book_id=${book.bookId}`, `asset_id=${asset.assetId}`, 'preview=true', '--file', `zooms=${zooms}`, '--out', sheetPath, '--home', home,
    ])
    expect(preview.code, preview.stdout + preview.stderr).toBe(0)
    const answer = JSON.parse(preview.stdout) as { status: string; zooms: Array<{ scale: number }>; sheet: { width: number; height: number } }
    expect(answer).toMatchObject({ status: 'preview', zooms: [{ scale: 1.5 }] })
    expect(preview.stderr).toContain(`Picture saved to ${sheetPath}`)
    const saved = await sharp(sheetPath).metadata()
    expect([saved.format, saved.width, saved.height]).toEqual(['jpeg', answer.sheet.width, answer.sheet.height])

    const sheet = await runCli(['run', 'contact_sheet', `book_id=${book.bookId}`, `asset_id=${asset.assetId}`, 'count=4', '--home', home])
    expect(sheet.code, sheet.stdout + sheet.stderr).toBe(0)
    expect(JSON.parse(sheet.stdout)).toMatchObject({ asset_id: asset.assetId, frames: [{ seconds: 0 }, {}, {}, {}] })
    const temporary = /Picture saved to (.+\.jpg)/u.exec(sheet.stderr)?.[1]
    expect(temporary).toBeDefined()
    expect((await stat(temporary!)).size).toBeGreaterThan(1_000)
    await rm(temporary!, { force: true })

    const plain = await runCli(['run', 'list_books', '--out', join(work, 'unused.jpg'), '--home', home])
    expect(plain.code).toBe(0)
    expect(plain.stderr).toContain('No picture came back, so --out was not used.')
    await expect(access(join(work, 'unused.jpg'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await stopCli(owner)).toBe(0)
  }, testBudget(300_000))

  it('says which file it could not read and calls nothing', async () => {
    const home = join(await tempDir(), 'home')
    const missing = join(home, 'missing.jpg')
    const result = await runCli(['run', 'upload_file', 'book_id=none', 'filename=missing.jpg', '--base64', `data=${missing}`, '--home', home])
    expect(result.code).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain(`Cannot read ${missing} for the argument "data": no such file`)
    await expect(access(join(home, 'books'))).rejects.toMatchObject({ code: 'ENOENT' })
  }, testBudget(60_000))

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
