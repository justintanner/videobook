import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Client } from '@modelcontextprotocol/client'
import type { Engine, Sequence } from 'videobook-engine'
import { createEngineForTest } from '../../server/src/engine.js'
import { FFMPEG, probeVideo } from '../../server/src/ffmpeg.js'
import type { GraphicsDocument } from '../../server/src/graphics/model.js'
import { registerMediaProbe } from '../../server/src/notebook-media-ops.js'
import { queue, waitForBookQueuesIdleForTests } from '../../server/src/queue.js'
import { testBudget } from '../../server/src/test-budget.js'
import { createTestClient } from '../../server/src/test-client.js'

const execFileAsync = promisify(execFile)
const EXPORT_BUDGET_MS = 240_000

export interface SavedGraphics {
  revision: string
  saved: boolean
  document: GraphicsDocument
}

interface ExportProvenance {
  settings: { captions: string }
  graphics?: { revision: string; document: GraphicsDocument }
}

export interface TimelineExport {
  path: string
  directory: string
  provenance: ExportProvenance
}

interface CommittedEdit {
  actionId: string
  revision: string
  sequence: Sequence
}

export class TimelineBook {
  readonly engine: Engine
  private readonly rootDir: string
  private readonly client: Client

  private constructor(rootDir: string, client: Client) {
    this.rootDir = rootDir
    this.client = client
    this.engine = createEngineForTest(rootDir)
  }

  static async open(): Promise<TimelineBook> {
    const rootDir = await mkdtemp(join(tmpdir(), 'videobook-timeline-graphics-'))
    await queue.start()
    const client = await createTestClient(rootDir)
    return new TimelineBook(rootDir, client)
  }

  async close(): Promise<void> {
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(30_000) }).catch(() => undefined)
    await this.client.close()
    await queue.stop()
    await rm(this.rootDir, { recursive: true, force: true, maxRetries: 3 })
  }

  private async send(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
    const result = await this.client.callTool({ name, arguments: { book_id: this.engine.book.get().bookId, ...args } })
    const [content] = result.content as Array<{ type: string; text: string }>
    return { isError: result.isError === true, text: content?.text ?? '' }
  }

  async call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const { isError, text } = await this.send(name, args)
    if (isError) throw new Error(`${name}: ${text}`)
    return JSON.parse(text) as T
  }

  async refusal(name: string, args: Record<string, unknown>): Promise<{ status: string; message: string; revision?: string }> {
    const { isError, text } = await this.send(name, args)
    if (!isError) throw new Error(`${name} was expected to fail: ${text}`)
    return JSON.parse(text) as { status: string; message: string; revision?: string }
  }

  async clip(label: string, color: string, seconds: number): Promise<string> {
    const path = join(this.rootDir, `${label}.mp4`)
    await execFileAsync(FFMPEG, [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=270x480:r=30:d=${seconds}`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an', path,
    ])
    const created = await this.engine.artifacts.create('video', label)
    if (!created.ok) throw new Error(created.error.message)
    const { artifactId } = created.value
    const written = await this.engine.files.writeFromPath(artifactId, 'original.mp4', path)
    if (!written.ok) throw new Error(written.error.message)
    await registerMediaProbe(this.engine, artifactId, 'original.mp4', await probeVideo(path))
    return artifactId
  }

  async edit(...edits: Array<Record<string, unknown>>): Promise<CommittedEdit> {
    const plan = await this.call<{ stages: Array<{ intent: Record<string, unknown> }> }>('plan_sequence_edit', {
      source_surface: 'ui', actor: 'timeline-graphics-test', edits,
    })
    const intent = plan.stages[0]!.intent
    const preview = await this.call<{ previewHash: string }>('preview_edit_intent', { intent })
    return await this.call<CommittedEdit>('commit_edit_intent', { intent, preview_hash: preview.previewHash })
  }

  readGraphics(): Promise<SavedGraphics> {
    return this.call<SavedGraphics>('video_graphics', { op: 'get', timeline: true })
  }

  async saveGraphics(change: { edits: unknown[] } | { document: unknown }): Promise<SavedGraphics> {
    const { revision } = await this.readGraphics()
    return await this.call<SavedGraphics>('video_graphics', { op: 'update', timeline: true, expected_revision: revision, ...change })
  }

  exportSettings(captions: string): Record<string, unknown> {
    return { sequence_revision: this.engine.head, orientation: 'portrait', captions }
  }

  async queueExport(captions: string): Promise<{ jobId: string; status: string; graphics: { revision: string; layers: number } | null }> {
    return await this.call('enqueue_sequence_export', { ...this.exportSettings(captions), confirm: true })
  }

  async finishedExport(captions: string, sequenceRevision: string): Promise<TimelineExport> {
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(EXPORT_BUDGET_MS) })
    const label = `final-portrait-${captions}-${sequenceRevision.slice(0, 8)}`
    const final = this.engine.artifacts.list().find((artifact) => artifact.kind === 'final' && artifact.label === label)
    if (!final) throw new Error(`No ${label}: ${JSON.stringify(this.engine.jobs.queue.list({ type: 'export_sequence', limit: 3 }))}`)
    const manifest = await this.engine.files.manifest(final.artifactId)
    if (!manifest.ok) throw new Error(manifest.error.message)
    const provenance = await this.engine.metadata.artifacts.read<ExportProvenance>(final.artifactId, 'export')
    if (!provenance.ok) throw new Error(provenance.error.message)
    return { path: join(manifest.value.path, 'original.mp4'), directory: manifest.value.path, provenance: provenance.value }
  }

  async export(captions: string): Promise<TimelineExport> {
    const revision = this.engine.head
    await this.queueExport(captions)
    return await this.finishedExport(captions, revision)
  }
}
