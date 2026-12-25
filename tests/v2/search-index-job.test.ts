import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { createEngine, type ArtifactStream, type Engine } from 'videobook-engine'
import { FFMPEG } from '../../server/src/ffmpeg.js'
import { indexArtifact, runSearchIndex } from '../../server/src/jobs/search-index.js'
import {
  rebuildSearchIndex,
  searchIndexBuilt,
} from '../../server/src/jobs/rebuild-search-index.js'
import type { JobHandlerContext } from '../../server/src/queue.js'
import { testBudget } from '../../server/src/test-budget.js'

const execFileAsync = promisify(execFile)

interface IndexedSource {
  artifactId: string
  objectHash: string
  stream: ArtifactStream
}

async function openEngine(rootDir: string, name: string): Promise<Engine> {
  const engine = createEngine({ durableWrites: false, rootDir, initialBookName: name })
  await engine.ready
  return engine
}

async function writeFile(engine: Engine, artifactId: string, name: string, data: string): Promise<void> {
  const written = await engine.files.write(artifactId, name, Buffer.from(data))
  if (!written.ok) throw new Error(written.error.message)
}

async function createVideo(engine: Engine, label: string, durationTicks = 10_000): Promise<IndexedSource> {
  const created = await engine.artifacts.create('video', label)
  if (!created.ok) throw new Error(created.error.message)
  const artifactId = created.value.artifactId
  await writeFile(engine, artifactId, 'original.mp4', `video-source-${label}`)
  const manifest = await engine.files.manifest(artifactId)
  if (!manifest.ok) throw new Error(manifest.error.message)
  const source = manifest.value.files.find((file) => file.name === 'original.mp4')
  if (!source) throw new Error('The video source was not written')
  const stream = await engine.streams.register({
    artifactId,
    sourcePath: source.name,
    objectHash: source.objectHash,
    streamIndex: 0,
    kind: 'video',
    timeBase: { numerator: 1, denominator: 1_000 },
    durationTicks,
    codec: 'h264',
    video: {
      width: 1920,
      height: 1080,
      rotationDegrees: 0,
      pixelAspect: { numerator: 1, denominator: 1 },
    },
  })
  if (!stream.ok) throw new Error(stream.error.message)
  return { artifactId, objectHash: source.objectHash, stream: stream.value }
}

async function createAudio(engine: Engine, label: string): Promise<IndexedSource> {
  const created = await engine.artifacts.create('audio', label)
  if (!created.ok) throw new Error(created.error.message)
  const artifactId = created.value.artifactId
  await writeFile(engine, artifactId, 'original.wav', `audio-source-${label}`)
  const manifest = await engine.files.manifest(artifactId)
  if (!manifest.ok) throw new Error(manifest.error.message)
  const source = manifest.value.files.find((file) => file.name === 'original.wav')
  if (!source) throw new Error('The audio source was not written')
  const stream = await engine.streams.register({
    artifactId,
    sourcePath: source.name,
    objectHash: source.objectHash,
    streamIndex: 0,
    kind: 'audio',
    timeBase: { numerator: 1, denominator: 48_000 },
    durationTicks: 240_000,
    codec: 'pcm_s16le',
    audio: { sampleRateHz: 48_000, channels: 1, channelLayout: 'mono' },
  })
  if (!stream.ok) throw new Error(stream.error.message)
  return { artifactId, objectHash: source.objectHash, stream: stream.value }
}

function hits(engine: Engine, query: Parameters<Engine['search']['query']>[0]) {
  const result = engine.search.query(query)
  if (!result.ok) throw new Error(result.error.message)
  return result.value.hits
}

describe('search index job', () => {
  let rootDir: string | undefined

  afterEach(async () => {
    if (rootDir) await rm(rootDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })

  it('indexes the description, on-screen text, prompt and each scene at its own range', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-index-job-'))
    const engine = await openEngine(rootDir, 'index-job')
    const video = await createVideo(engine, 'red-van')
    await writeFile(engine, video.artifactId, '.original.analysis.json', JSON.stringify({
      summary: 'A delivery van enters a sunny yard',
      scenes: [
        { timestamp: 0, description: 'Empty driveway' },
        { timestamp: 5, description: 'The red van crosses the gate', tags: ['arrival'] },
        { timestamp: 60, description: 'Past the end of the clip' },
      ],
      textOnScreen: ['FAST DELIVERY'],
    }))
    const written = await engine.metadata.artifacts.write(video.artifactId, 'original', {
      prompt: 'cinematic courier commercial',
    })
    expect(written.ok).toBe(true)

    const indexed = await indexArtifact(engine, video.artifactId)
    expect(indexed).toEqual({
      success: true,
      artifactId: video.artifactId,
      indexed: true,
      entryCount: 5,
    })

    const scene = hits(engine, { text: 'van crosses gate arrival' })
    expect(scene[0]).toMatchObject({
      artifactId: video.artifactId,
      location: {
        kind: 'timed',
        artifactId: video.artifactId,
        range: { startTick: 5_000, durationTicks: 5_000 },
      },
      representativeTick: 5_000,
      score: 1,
      signals: [expect.objectContaining({ kind: 'metadata' })],
    })
    expect(hits(engine, { text: 'van crosses gate arrival', distinctArtifacts: true })).toHaveLength(1)
    expect(hits(engine, { text: 'fast delivery', modalities: ['ocr'] })[0]).toMatchObject({
      location: { kind: 'timed', range: { startTick: 0, durationTicks: 10_000 } },
      signals: [expect.objectContaining({ kind: 'ocr' })],
    })
    expect(hits(engine, { text: 'courier commercial' })).toHaveLength(1)
    expect(hits(engine, { text: 'sunny yard' })).toHaveLength(1)
    expect(hits(engine, { text: 'red-van' })[0]?.excerpt).toBe('red-van')
    expect(hits(engine, { text: 'past the end' })).toEqual([])
    expect(engine.search.coverage(video.artifactId)).toMatchObject({
      ok: true,
      value: { state: 'ready', entryCount: 5, partialResults: false },
    })
    engine.close()
  })

  it('indexes transcript segments at their exact source ranges', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-index-transcript-'))
    const engine = await openEngine(rootDir, 'index-transcript')
    const audio = await createAudio(engine, 'interview')
    const range = {
      streamId: audio.stream.streamId,
      objectHash: audio.objectHash,
      startTick: 96_000,
      durationTicks: 48_000,
      timeBase: audio.stream.timeBase,
    }
    const imported = await engine.transcripts.import({
      artifactId: audio.artifactId,
      streamId: audio.stream.streamId,
      objectHash: audio.objectHash,
      language: 'en',
      provider: 'human',
      segments: [{ ordinal: 0, range, speaker: 'A', text: 'corrected launch phrase', kind: 'speech', words: [] }],
    })
    expect(imported.ok).toBe(true)
    await writeFile(engine, audio.artifactId, '.analysis.gpt4otrans.json', JSON.stringify({
      text: 'an older untimed transcript',
    }))

    expect((await indexArtifact(engine, audio.artifactId)).entryCount).toBe(1)
    expect(hits(engine, { text: '"corrected launch phrase"', modalities: ['speech'] })).toEqual([
      expect.objectContaining({
        artifactId: audio.artifactId,
        location: { kind: 'timed', artifactId: audio.artifactId, range },
        representativeTick: 120_000,
        excerpt: 'corrected launch phrase',
        signals: [expect.objectContaining({ kind: 'speech' })],
      }),
    ])
    expect(hits(engine, { text: 'untimed' })).toEqual([])
    expect(hits(engine, { text: 'launch', modalities: ['metadata'] })).toEqual([])
    engine.close()
  })

  it('falls back to the untimed transcript and replaces the entries on the next run', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-index-replace-'))
    const engine = await openEngine(rootDir, 'index-replace')
    const audio = await createAudio(engine, 'voice-note')
    await writeFile(engine, audio.artifactId, '.analysis.gpt4otrans.json', JSON.stringify({
      text: 'remember the harbour lights',
    }))
    await indexArtifact(engine, audio.artifactId)
    expect(hits(engine, { text: 'harbour lights' })[0]).toMatchObject({
      location: { kind: 'timed', range: { startTick: 0, durationTicks: 240_000 } },
      signals: [expect.objectContaining({ kind: 'speech' })],
    })

    await writeFile(engine, audio.artifactId, '.analysis.gpt4otrans.json', JSON.stringify({
      text: 'remember the mountain road',
    }))
    expect((await indexArtifact(engine, audio.artifactId)).entryCount).toBe(1)
    expect(hits(engine, { text: 'harbour' })).toEqual([])
    expect(hits(engine, { text: 'mountain road' })).toHaveLength(1)
    engine.close()
  })

  it('keeps indexing detached from finished media state', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-index-auxiliary-'))
    const engine = await openEngine(rootDir, 'index-auxiliary')
    const created = await engine.artifacts.create('image', 'finished-image')
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const targetArtifactId = created.value.artifactId
    await writeFile(engine, targetArtifactId, 'notes.txt', 'not an indexable source')

    let failureHandled = false
    const leases: unknown[] = []
    const context: JobHandlerContext = {
      jobId: 1,
      signal: new AbortController().signal,
      setLease: (lease) => {
        leases.push(lease)
      },
      getOwnerId: () => {
        throw new Error('No artifact owner expected')
      },
      markAssetFailureHandled: () => {
        failureHandled = true
      },
    }
    const indexed = await runSearchIndex(engine, {
      type: 'search_index',
      assetId: targetArtifactId,
      bookId: engine.book.get().bookId,
    }, context)

    expect(indexed).toEqual({
      success: true,
      artifactId: targetArtifactId,
      indexed: false,
      entryCount: 0,
    })
    expect(failureHandled).toBe(true)
    expect(leases).toEqual([])
    const work = engine.jobs.artifactWork.read(targetArtifactId)
    expect(work.ok && work.value).toMatchObject({
      status: 'ready',
      ownerId: null,
    })
    expect(engine.search.coverage(targetArtifactId)).toMatchObject({
      ok: true,
      value: { state: 'not-indexed' },
    })
    engine.close()
  })

  it('rebuilds a book once: indexes what is missing, reports what it could not index, and marks the book', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-index-rebuild-'))
    const engine = await openEngine(rootDir, 'index-rebuild')
    const first = await createAudio(engine, 'harbour-take')
    const second = await createAudio(engine, 'mountain-take')
    const broken = await engine.artifacts.create('image', 'no-source')
    const script = await engine.artifacts.create('script', 'not-media')
    expect(broken.ok && script.ok).toBe(true)
    if (!broken.ok) return
    await writeFile(engine, broken.value.artifactId, 'notes.txt', 'not an indexable source')
    await indexArtifact(engine, first.artifactId)
    expect(searchIndexBuilt(engine)).toBe(false)
    const head = engine.head

    const rebuilt = await rebuildSearchIndex(engine, { signal: new AbortController().signal })
    expect(rebuilt).toEqual({
      indexed: 1,
      current: 1,
      skipped: 0,
      failed: 1,
      failures: [{
        artifactId: broken.value.artifactId,
        message: `No indexable source found for ${broken.value.artifactId}`,
      }],
    })
    expect(searchIndexBuilt(engine)).toBe(true)
    expect(engine.head).toBe(head)
    expect(hits(engine, { text: 'take' }).map((hit) => hit.artifactId)).toEqual([
      second.artifactId,
      first.artifactId,
    ])
    engine.close()
  })

  it('probes generated audio that has no stream yet, so a rebuild can index it', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-index-probe-'))
    const engine = await openEngine(rootDir, 'index-probe')
    const audioPath = join(rootDir, 'tone.wav')
    await execFileAsync(FFMPEG, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2', audioPath])
    const created = await engine.artifacts.create('audio', 'generated-tone')
    if (!created.ok) throw new Error(created.error.message)
    const artifactId = created.value.artifactId
    const written = await engine.files.write(artifactId, 'original.wav', await readFile(audioPath))
    expect(written.ok).toBe(true)
    const prompt = await engine.metadata.artifacts.write(artifactId, 'original', { prompt: 'a calm narrator reads the forecast' })
    expect(prompt.ok).toBe(true)
    const listed = engine.streams.list(artifactId)
    expect(listed.ok && listed.value).toEqual([])
    await expect(indexArtifact(engine, artifactId)).rejects.toThrow('No indexable source found')

    const rebuilt = await rebuildSearchIndex(engine, { signal: new AbortController().signal })
    expect(rebuilt).toMatchObject({ indexed: 1, failed: 0, failures: [] })
    const streams = engine.streams.list(artifactId)
    expect(streams.ok && streams.value.map((stream) => stream.kind)).toEqual(['audio'])
    expect(hits(engine, { text: 'narrator forecast' })[0]).toMatchObject({
      artifactId,
      location: { kind: 'timed', range: { startTick: 0 } },
      signals: [expect.objectContaining({ kind: 'metadata' })],
    })
    engine.close()
  }, testBudget(30_000))
})
