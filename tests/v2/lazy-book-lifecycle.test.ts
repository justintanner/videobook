import { execFile } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { DatabaseSync } from '@dolthub/doltlite'
import { v7 as uuidv7 } from 'uuid'
import type { Result } from 'videobook-engine'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { BookManager } from '../../server/src/book-manager.js'
import { createPost, patchPostRuntime } from '../../server/src/posts/post-store.js'
import { testBudget } from '../../server/src/test-budget.js'
import { ensureControlBook } from '../../server/src/trending/control-book.js'
import { schedule as baseSchedule } from './trending-fixtures.js'

const suiteRoot = mkdtempSync(join(tmpdir(), 'videobook-lazy-lifecycle-'))
const suiteLibraryDir = join(suiteRoot, 'books')
process.env.VIDEOBOOK_HOME = suiteRoot
process.env.VIDEOBOOK_LIBRARY_DIR = suiteLibraryDir
process.env.VIDEOBOOK_APP_STATE_PATH = join(suiteRoot, 'app-state.json')
process.env.VIDEOBOOK_DEV_FIXTURES = '0'

type EngineModule = typeof import('../../server/src/engine.js')
type HydrationModule = typeof import('../../server/src/hydration.js')
type QueueModule = typeof import('../../server/src/queue.js')
type ScheduledPostsModule = typeof import('../../server/src/scheduled-posts.js')
type PostMetricsModule = typeof import('../../server/src/posts/post-metrics.js')
type TrendingSchedulerModule = typeof import('../../server/src/trending/scheduler.js')

let engineMod: EngineModule
let hydrationMod: HydrationModule
let queueMod: QueueModule
let scheduledPostsMod: ScheduledPostsModule
let postMetricsMod: PostMetricsModule
let trendingSchedulerMod: TrendingSchedulerModule

function value<T>(result: Result<T, { message: string }>): T {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

async function resetSuiteLibrary(): Promise<void> {
  scheduledPostsMod.stopScheduler()
  postMetricsMod.stopPostMetricsScheduler()
  await trendingSchedulerMod.trendingScheduler.stop()
  await queueMod.queue.stop()
  queueMod.resetRunnerIdleStopForTests()
  queueMod.resetProviderPollDriverForTests()
  await engineMod.bookManager.close()
  await rm(suiteLibraryDir, { recursive: true, force: true, maxRetries: 3 })
  await mkdir(suiteLibraryDir, { recursive: true })
}

async function seedFourHundredBooks(libraryDir: string): Promise<string[]> {
  await mkdir(libraryDir, { recursive: true })
  const seeder = new BookManager({ libraryDir })
  const seed = value(await seeder.create('day-book-000'))
  await seeder.close()
  const seedRoot = join(libraryDir, seed.bookId)
  const bookIds = [seed.bookId]
  const batchSize = 16
  for (let start = 1; start < 400; start += batchSize) {
    const end = Math.min(400, start + batchSize)
    const tasks: Promise<string>[] = []
    for (let index = start; index < end; index += 1) {
      tasks.push((async () => {
        const bookId = uuidv7()
        const name = `day-book-${String(index).padStart(3, '0')}`
        const targetRoot = join(libraryDir, bookId)
        await cp(seedRoot, targetRoot, { recursive: true })
        const dbPath = join(targetRoot, 'data', 'videobook.db')
        const db = new DatabaseSync(dbPath)
        try {
          db.exec('PRAGMA foreign_keys=OFF')
          db.prepare('UPDATE book SET book_id = ?, name = ?, created_at = ?').run(bookId, name, 1_700_000_000_000 + index)
          db.prepare('UPDATE sequences SET book_id = ?').run(bookId)
          db.exec('PRAGMA foreign_keys=ON')
          db.prepare('SELECT dolt_add(?) AS result').get('book')
          db.prepare('SELECT dolt_add(?) AS result').get('sequences')
          db.prepare("SELECT dolt_commit('-m', 'seed clone') AS hash").get()
          const peer = new DatabaseSync(dbPath)
          peer.close()
          db.exec('SELECT 1 FROM sqlite_schema LIMIT 1')
        } finally {
          db.close()
        }
        return bookId
      })())
    }
    bookIds.push(...await Promise.all(tasks))
  }
  return bookIds
}

describe('lazy book open and idle runner lifecycle', () => {
  beforeAll(async () => {
    await mkdir(suiteLibraryDir, { recursive: true })
    engineMod = await import('../../server/src/engine.js')
    hydrationMod = await import('../../server/src/hydration.js')
    queueMod = await import('../../server/src/queue.js')
    scheduledPostsMod = await import('../../server/src/scheduled-posts.js')
    postMetricsMod = await import('../../server/src/posts/post-metrics.js')
    trendingSchedulerMod = await import('../../server/src/trending/scheduler.js')
  })

  afterEach(async () => {
    await resetSuiteLibrary()
  })

  afterAll(async () => {
    await resetSuiteLibrary()
    await rm(suiteRoot, { recursive: true, force: true, maxRetries: 3 })
  })

  it('opens idle books lazily on first access without starting runners', async () => {
    const seeder = new BookManager({ libraryDir: suiteLibraryDir })
    const alpha = value(await seeder.create('alpha-book'))
    const beta = value(await seeder.create('beta-book'))
    const gamma = value(await seeder.create('gamma-book'))
    await seeder.close()

    await hydrationMod.hydrateLibrary(engineMod.bookManager, {
      devFixtures: false,
      startPostMetrics: false,
    })

    expect(engineMod.bookManager.openCount()).toBe(0)
    expect(queueMod.activeBookRunnerIds()).toEqual([])

    const summaries = await engineMod.bookManager.listSummaries()
    expect(summaries.map((item) => item.name).sort()).toEqual(['alpha-book', 'beta-book', 'gamma-book'])
    expect(summaries.every((item) => item.notebookCount === 1 && item.artifactCount === 0)).toBe(true)
    expect(engineMod.bookManager.openCount()).toBe(0)
    expect(queueMod.activeBookRunnerIds()).toEqual([])

    const openedAlpha = value(await engineMod.bookManager.ensure(alpha.bookId))
    expect(openedAlpha.name).toBe('alpha-book')
    expect(engineMod.bookManager.openCount()).toBe(1)
    expect(engineMod.bookManager.isOpen(alpha.bookId)).toBe(true)
    expect(engineMod.bookManager.isOpen(beta.bookId)).toBe(false)
    expect(engineMod.bookManager.isOpen(gamma.bookId)).toBe(false)
    expect(queueMod.activeBookRunnerIds()).toEqual([])

    const openedBeta = value(await engineMod.bookManager.ensureByName('beta-book'))
    expect(openedBeta.bookId).toBe(beta.bookId)
    expect(engineMod.bookManager.openCount()).toBe(2)
    expect(engineMod.bookManager.isOpen(gamma.bookId)).toBe(false)
    expect(queueMod.activeBookRunnerIds()).toEqual([])
  })

  it('starts a runner on enqueue, stops it after a quiet period, and restarts cleanly across concurrent enqueues', async () => {
    const seeder = new BookManager({ libraryDir: suiteLibraryDir })
    const one = value(await seeder.create('idle-one'))
    const two = value(await seeder.create('idle-two'))
    await seeder.close()

    queueMod.registerJobHandler('lazy_test_echo', async (payload) => ({
      ok: true,
      value: payload.value,
    }))
    queueMod.configureRunnerIdleStopForTests({ idleMs: 120 })

    await hydrationMod.hydrateLibrary(engineMod.bookManager, {
      devFixtures: false,
      startPostMetrics: false,
    })

    expect(engineMod.bookManager.openCount()).toBe(0)
    expect(queueMod.activeBookRunnerIds()).toEqual([])

    const first = await queueMod.queue.enqueueAndWait<{ ok: boolean; value: string }>(
      'lazy-echo-1',
      { type: 'lazy_test_echo', bookId: one.bookId, value: 'first' },
      testBudget(10_000),
    )
    expect(first).toEqual({ ok: true, value: 'first' })
    expect(engineMod.bookManager.openCount()).toBe(1)
    expect(engineMod.bookManager.isOpen(one.bookId)).toBe(true)
    expect(engineMod.bookManager.isOpen(two.bookId)).toBe(false)
    expect(queueMod.isBookRunnerActive(one.bookId)).toBe(true)
    expect(queueMod.isProviderPollDriverActive(one.bookId)).toBe(true)

    await expect.poll(
      () => queueMod.isBookRunnerActive(one.bookId),
      { timeout: testBudget(5_000) },
    ).toBe(false)
    expect(queueMod.isProviderPollDriverActive(one.bookId)).toBe(false)
    expect(queueMod.activeBookRunnerIds()).toEqual([])

    const second = await queueMod.queue.enqueueAndWait<{ ok: boolean; value: string }>(
      'lazy-echo-2',
      { type: 'lazy_test_echo', bookId: one.bookId, value: 'second' },
      testBudget(10_000),
    )
    expect(second).toEqual({ ok: true, value: 'second' })
    expect(queueMod.isBookRunnerActive(one.bookId)).toBe(true)

    await delay(100)
    const burst = await Promise.all(
      Array.from({ length: 6 }, async (_, index) => {
        await delay(index * 15)
        return queueMod.queue.enqueueAndWait<{ ok: boolean; value: string }>(
          `lazy-echo-burst-${index}`,
          { type: 'lazy_test_echo', bookId: one.bookId, value: `burst-${index}` },
          testBudget(10_000),
        )
      }),
    )
    expect(burst.map((item) => item.value)).toEqual([
      'burst-0',
      'burst-1',
      'burst-2',
      'burst-3',
      'burst-4',
      'burst-5',
    ])

    await expect.poll(
      () => queueMod.isBookRunnerActive(one.bookId),
      { timeout: testBudget(5_000) },
    ).toBe(false)
    expect(engineMod.bookManager.isOpen(two.bookId)).toBe(false)
  })

  it('keeps a book runner active while a pending provider task exists, then stops once settled', async () => {
    const seeder = new BookManager({ libraryDir: suiteLibraryDir })
    const busy = value(await seeder.create('pending-task-book'))
    const idle = value(await seeder.create('quiet-book'))
    const busyEngine = value(seeder.get(busy.bookId)).engine
    const artifact = value(await busyEngine.artifacts.create('image', 'pending-output'))
    const lease = await busyEngine.jobs.artifactWork.begin(artifact.artifactId, {
      kind: 'generate',
      ownerKind: 'job',
      durationMs: 60_000,
    })
    if (!lease) throw new Error('Expected artifact work lease')
    value(await busyEngine.jobs.pending.write(
      {
        artifactId: artifact.artifactId,
        taskId: 'offline-task-1',
        taskType: 'gpt_image',
        meta: { prompt: 'offline test' },
      },
      lease.ownerId,
    ))
    await seeder.close()

    queueMod.configureRunnerIdleStopForTests({ idleMs: 100 })
    queueMod.configureProviderPollDriverForTests({ intervalMs: 60_000 })

    await hydrationMod.hydrateLibrary(engineMod.bookManager, {
      devFixtures: false,
      startPostMetrics: false,
    })

    expect(engineMod.bookManager.isOpen(busy.bookId)).toBe(true)
    expect(engineMod.bookManager.isOpen(idle.bookId)).toBe(false)
    expect(queueMod.isBookRunnerActive(busy.bookId)).toBe(true)
    expect(queueMod.isBookRunnerActive(idle.bookId)).toBe(false)

    await delay(260)
    expect(queueMod.isBookRunnerActive(busy.bookId)).toBe(true)

    const openBusy = value(await engineMod.bookManager.ensure(busy.bookId)).engine
    value(await openBusy.jobs.pending.forceFail(artifact.artifactId, { message: 'settled in test' }))

    await expect.poll(
      () => queueMod.isBookRunnerActive(busy.bookId),
      { timeout: testBudget(5_000) },
    ).toBe(false)
  })

  it('restarts and drains books with durable pending jobs while leaving idle books unopened', async () => {
    const seeder = new BookManager({ libraryDir: suiteLibraryDir })
    const worker = value(await seeder.create('worker-book'))
    const idleA = value(await seeder.create('idle-a'))
    const idleB = value(await seeder.create('idle-b'))
    const workerEngine = value(seeder.get(worker.bookId)).engine
    const queued = workerEngine.jobs.queue.enqueue({
      type: 'lazy_restart_work',
      payload: { type: 'lazy_restart_work', bookId: worker.bookId, tag: 'survived-restart' },
      dedupeKey: 'restart-work-1',
    }).job
    await seeder.close()

    const ranTags: string[] = []
    queueMod.registerJobHandler('lazy_restart_work', async (payload) => {
      ranTags.push(String(payload.tag))
      return { handled: true }
    })
    queueMod.configureRunnerIdleStopForTests({ idleMs: 120 })

    await hydrationMod.hydrateLibrary(engineMod.bookManager, {
      devFixtures: false,
      startPostMetrics: false,
    })

    await expect.poll(() => ranTags, { timeout: testBudget(10_000) }).toEqual(['survived-restart'])
    const openWorker = value(engineMod.bookManager.get(worker.bookId)).engine
    await expect.poll(
      () => openWorker.jobs.queue.get(queued.id)?.state,
      { timeout: testBudget(5_000) },
    ).toBe('done')

    expect(engineMod.bookManager.openCount()).toBe(1)
    expect(engineMod.bookManager.isOpen(worker.bookId)).toBe(true)
    expect(engineMod.bookManager.isOpen(idleA.bookId)).toBe(false)
    expect(engineMod.bookManager.isOpen(idleB.bookId)).toBe(false)

    await expect.poll(
      () => queueMod.isBookRunnerActive(worker.bookId),
      { timeout: testBudget(5_000) },
    ).toBe(false)
  })

  it('keeps scheduled posts, post metrics, and trending research schedulers seeing every book without opening unrelated idle books', async () => {
    const seeder = new BookManager({ libraryDir: suiteLibraryDir })
    const idle = value(await seeder.create('unrelated-idle'))
    const scheduledBook = value(await seeder.create('scheduled-post-book'))
    const metricsBook = value(await seeder.create('post-metrics-book'))

    const scheduledEngine = value(seeder.get(scheduledBook.bookId)).engine
    const pastIso = new Date(Date.now() - 120_000).toISOString()
    value(scheduledEngine.settings.set(scheduledPostsMod.SCHEDULED_POST_SETTINGS_KEY, [{
      schedule_id: 'sched-overdue-1',
      payload: {
        asset_id: 'asset-offline-1',
        book_id: scheduledBook.bookId,
        platform: 'x',
        text: 'hello offline',
      },
      scheduled_for: pastIso,
      created_at: pastIso,
      status: 'pending',
    }]))

    const metricsEngine = value(seeder.get(metricsBook.bookId)).engine
    const metricsNotebook = metricsEngine.notebooks.list()[0]!
    const post = await createPost(metricsEngine, {
      notebookId: metricsNotebook.id,
      platform: 'x',
      caption: 'metrics check',
    })
    patchPostRuntime(metricsEngine, post.id, {
      status: 'posted',
      url: 'https://x.com/tester/status/1234567890',
      postedAt: pastIso,
      nextMetricAt: pastIso,
      metrics: [],
    })

    const twoHoursAgo = new Date(Math.floor((Date.now() - 2 * 3_600_000) / 60_000) * 60_000).toISOString()
    const control = await ensureControlBook(seeder, {
      ...baseSchedule,
      scheduleId: 'lazy-sched-test',
      timezone: 'UTC',
      createdAt: twoHoursAgo,
      samplesPerDay: 24,
      cutoffLocalTime: '23:59',
      sources: [],
      enabled: true,
    })
    await seeder.close()

    const firedScheduled: string[] = []
    const firedMetrics: string[] = []
    const firedTrending: string[] = []

    queueMod.registerJobHandler('post_to_x', async (payload) => {
      firedScheduled.push(String(payload.bookId))
      return {
        status: 'posted',
        tweet_id: '1234567890',
        tweet_url: 'https://x.com/tester/status/1234567890',
        replies: [],
        followup_error: null,
      }
    })
    queueMod.registerJobHandler('post_metrics', async (payload) => {
      firedMetrics.push(String(payload.bookId))
      return { ok: true }
    })
    queueMod.registerJobHandler('trending_sample', async (payload) => {
      firedTrending.push(String(payload.bookId))
      return { ok: true }
    })
    queueMod.registerJobHandler('trending_cut', async () => ({ ok: true }))
    queueMod.registerJobHandler('trending_retention', async () => ({ ok: true }))
    queueMod.registerJobHandler('trending_post_scan', async () => ({ ok: true }))

    await hydrationMod.hydrateLibrary(engineMod.bookManager, {
      devFixtures: false,
      startQueue: true,
      startPostMetrics: true,
    })
    // Research has no timer of its own: one pass is asked for, as op=advance does.
    const advanced = await trendingSchedulerMod.trendingScheduler.tick()
    expect(advanced.map((entry) => entry.bookId)).toEqual([control.bookId])

    await expect.poll(() => firedScheduled, { timeout: testBudget(15_000) }).toContain(scheduledBook.bookId)
    await expect.poll(() => firedMetrics, { timeout: testBudget(15_000) }).toContain(metricsBook.bookId)
    await expect.poll(() => firedTrending, { timeout: testBudget(15_000) }).toContain(control.bookId)

    expect(engineMod.bookManager.isOpen(idle.bookId)).toBe(false)

    const scheduledEntries = await scheduledPostsMod.listScheduledPosts()
    expect(scheduledEntries.some((entry) => entry.schedule_id === 'sched-overdue-1')).toBe(true)

    const allEngines = await queueMod.listBookEngines()
    expect(allEngines.map((engine) => engine.book.get().bookId).sort()).toEqual([
      idle.bookId,
      scheduledBook.bookId,
      metricsBook.bookId,
      control.bookId,
    ].sort())
  }, testBudget(30_000))

  it('starts a 400-book library in under 5 s with zero idle per-book timers and activates a runner on enqueue', async () => {
    const tempHome = await mkdtemp(join(tmpdir(), 'videobook-lazy-400-'))
    const libraryDir = join(tempHome, 'books')
    try {
      const bookIds = await seedFourHundredBooks(libraryDir)
      expect(bookIds).toHaveLength(400)

      const script = [
        "import { performance } from 'node:perf_hooks'",
        "import { startServer } from './server/src/serve.ts'",
        "import { bookManager } from './server/src/engine.ts'",
        "import { activeBookRunnerIds, configureRunnerIdleStopForTests, isProviderPollDriverActive, queue, registerJobHandler } from './server/src/queue.ts'",
        "import { testBudget } from './server/src/test-budget.ts'",
        'const startedAt = performance.now()',
        'const server = await startServer({ port: 0, ui: false })',
        'try {',
        '  await server.ready',
        '  const startupMs = performance.now() - startedAt',
        '  const openAtStartup = bookManager.openCount()',
        '  const runnersAtStartup = activeBookRunnerIds()',
        "  const activeTimeoutsAtStartup = process.getActiveResourcesInfo().filter((resource) => resource === 'Timeout').length",
        '  const summaries = await bookManager.listSummaries()',
        '  const openAfterList = bookManager.openCount()',
        '  configureRunnerIdleStopForTests({ idleMs: 120 })',
        "  registerJobHandler('lazy_400_ping', async (payload) => ({ ok: true, bookId: payload.bookId }))",
        '  const targetBookId = summaries[200].bookId',
        "  const jobResult = await queue.enqueueAndWait('lazy-400-ping-1', { type: 'lazy_400_ping', bookId: targetBookId }, testBudget(15_000))",
        '  const openAfterEnqueue = bookManager.openCount()',
        '  const runnersAfterEnqueue = activeBookRunnerIds()',
        '  const providerPollAfterEnqueue = isProviderPollDriverActive(targetBookId)',
        '  const idleDeadline = Date.now() + testBudget(5_000)',
        '  while (activeBookRunnerIds().length > 0 && Date.now() < idleDeadline) {',
        '    await new Promise((resolve) => setTimeout(resolve, 25))',
        '  }',
        '  const runnersAfterIdle = activeBookRunnerIds()',
        '  console.log(`LAZY_400_RESULT ${JSON.stringify({ startupMs, openAtStartup, runnersAtStartup, activeTimeoutsAtStartup, summaryCount: summaries.length, openAfterList, targetBookId, jobResult, openAfterEnqueue, runnersAfterEnqueue, providerPollAfterEnqueue, runnersAfterIdle })}`)',
        '} finally {',
        '  await server.close()',
        '}',
      ].join('\n')

      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['--import', 'tsx', '--input-type=module', '-e', script],
        {
          cwd: process.cwd(),
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            VIDEOBOOK_HOME: tempHome,
            VIDEOBOOK_LIBRARY_DIR: libraryDir,
            VIDEOBOOK_APP_STATE_PATH: join(tempHome, 'app-state.json'),
            VIDEOBOOK_DEV_FIXTURES: '0',
            VIDEOBOOK_LOG_LEVEL: 'error',
            VIDEOBOOK_TEST_TIME_SCALE: process.env.VIDEOBOOK_TEST_TIME_SCALE,
            B2_ACCESS_KEY_ID: '',
            B2_BUCKET: '',
            B2_ENDPOINT: '',
            B2_REGION: '',
            B2_SECRET_ACCESS_KEY: '',
            VIDEOBOOK_CATALOG_BACKUP_URL: '',
            VIDEOBOOK_CATALOG_BACKUP_URL_TEMPLATE: '',
          },
          timeout: testBudget(60_000),
        },
      )

      const line = stdout.split('\n').find((entry) => entry.startsWith('LAZY_400_RESULT '))
      expect(line, stdout).toBeDefined()
      const result = JSON.parse(line!.slice('LAZY_400_RESULT '.length)) as {
        startupMs: number
        openAtStartup: number
        runnersAtStartup: string[]
        activeTimeoutsAtStartup: number
        summaryCount: number
        openAfterList: number
        targetBookId: string
        jobResult: { ok: boolean; bookId: string }
        openAfterEnqueue: number
        runnersAfterEnqueue: string[]
        providerPollAfterEnqueue: boolean
        runnersAfterIdle: string[]
      }

      expect(result.startupMs).toBeLessThan(5_000)
      expect(result.openAtStartup).toBe(0)
      expect(result.runnersAtStartup).toEqual([])
      expect(result.activeTimeoutsAtStartup).toBe(0)
      expect(result.summaryCount).toBe(400)
      expect(result.openAfterList).toBe(0)
      expect(result.jobResult).toEqual({ ok: true, bookId: result.targetBookId })
      expect(result.openAfterEnqueue).toBe(1)
      expect(result.runnersAfterEnqueue).toEqual([result.targetBookId])
      expect(result.providerPollAfterEnqueue).toBe(true)
      expect(result.runnersAfterIdle).toEqual([])
    } finally {
      await rm(tempHome, { recursive: true, force: true, maxRetries: 3 })
    }
  }, testBudget(120_000))
})
