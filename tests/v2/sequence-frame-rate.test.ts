import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import {
  createEngine,
  type EditIntent,
  type Engine,
  type Sequence,
} from 'videobook-engine'
import { afterEach, describe, expect, it } from 'vitest'
import { syncActiveSequenceSetting } from '../../server/src/active-sequence.js'
import { clipWaveform } from '../../server/src/audio/clip-waveform.js'
import { parseCli } from '../../server/src/cli/args.js'
import { FFMPEG, probeVideo } from '../../server/src/ffmpeg.js'
import { registerExportSequenceJob } from '../../server/src/jobs/export-sequence.js'
import { queue, setEngineRoot } from '../../server/src/queue.js'
import { testBudget } from '../../server/src/test-budget.js'
import { getAllToolDefs } from '../../server/src/tools/index.js'
import type { ToolDef, ToolResult } from '../../server/src/tools/tool-def.js'
import { formatTimecode, parseTimecode } from '../../src/videobook/timecode.js'

const execFileAsync = promisify(execFile)

function resultJson<T>(result: ToolResult): T {
  expect(result.isError, result.content[0]?.text).not.toBe(true)
  return JSON.parse(result.content[0]!.text) as T
}

function makeInvoker(engine: Engine) {
  const tools = new Map<string, ToolDef>(
    getAllToolDefs(engine).map((tool) => [tool.name, tool]),
  )
  const bookId = engine.book.get().bookId
  return async (name: string, args: Record<string, unknown> = {}) => {
    const tool = tools.get(name)
    if (!tool) throw new Error(`Missing tool: ${name}`)
    return await tool.handler({ book_id: bookId, ...args })
  }
}

async function importVideoFixture(engine: Engine, label: string, path: string): Promise<string> {
  const probe = await probeVideo(path)
  if (!probe.videoStream) throw new Error(`Fixture has no video stream: ${path}`)
  const artifact = await engine.artifacts.create('video', label)
  if (!artifact.ok) throw new Error(artifact.error.message)
  const stored = await engine.files.writeFromPath(artifact.value.artifactId, 'original.mp4', path)
  if (!stored.ok) throw new Error(stored.error.message)
  const manifest = await engine.files.manifest(artifact.value.artifactId)
  if (!manifest.ok) throw new Error(manifest.error.message)
  const objectHash = manifest.value.files.find((file) => file.name === 'original.mp4')?.objectHash
  if (!objectHash) throw new Error('Missing stored original.mp4 hash')
  const registeredVideo = await engine.streams.register({
    artifactId: artifact.value.artifactId,
    sourcePath: 'original.mp4',
    objectHash,
    streamIndex: probe.videoStream.index,
    kind: 'video',
    timeBase: probe.videoStream.timeBase,
    durationTicks: probe.videoStream.durationTicks,
    codec: probe.videoStream.codec,
    video: probe.videoStream.video!,
  })
  if (!registeredVideo.ok) throw new Error(registeredVideo.error.message)
  if (probe.audioStream) {
    const registeredAudio = await engine.streams.register({
      artifactId: artifact.value.artifactId,
      sourcePath: 'original.mp4',
      objectHash,
      streamIndex: probe.audioStream.index,
      kind: 'audio',
      timeBase: probe.audioStream.timeBase,
      durationTicks: probe.audioStream.durationTicks,
      codec: probe.audioStream.codec,
      audio: probe.audioStream.audio!,
    })
    if (!registeredAudio.ok) throw new Error(registeredAudio.error.message)
  }
  return artifact.value.artifactId
}

async function importImageFixture(engine: Engine, label: string): Promise<string> {
  const artifact = await engine.artifacts.create('image', label)
  if (!artifact.ok) throw new Error(artifact.error.message)
  const png = await sharp({
    create: { width: 32, height: 32, channels: 3, background: { r: 64, g: 180, b: 120 } },
  }).png().toBuffer()
  const written = await engine.files.write(artifact.value.artifactId, 'original.png', png)
  if (!written.ok) throw new Error(written.error.message)
  return artifact.value.artifactId
}

async function commitEdit(
  invoke: (name: string, args?: Record<string, unknown>) => Promise<ToolResult>,
  edits: Array<Record<string, unknown>>,
): Promise<{ sequence: Sequence; revision: string; actionId: string; baseRevision: string }> {
  const plan = resultJson<{ stages: Array<{ intent: EditIntent }> }>(await invoke('plan_sequence_edit', {
    source_surface: 'ui',
    actor: 'frame-rate-test',
    edits,
  }))
  const intent = plan.stages[0]!.intent
  const preview = resultJson<{ valid: boolean; previewHash: string }>(await invoke('preview_edit_intent', { intent }))
  expect(preview.valid).toBe(true)
  const committed = resultJson<{ sequence: Sequence; revision: string; actionId: string }>(await invoke('commit_edit_intent', {
    intent,
    preview_hash: preview.previewHash,
  }))
  return { ...committed, baseRevision: intent.baseRevision }
}

async function frameHashes(videoPath: string): Promise<string[]> {
  const { stdout } = await execFileAsync(FFMPEG, [
    '-v', 'error',
    '-i', videoPath,
    '-map', '0:v:0',
    '-f', 'framemd5',
    '-',
  ], { maxBuffer: 8 * 1024 * 1024 })
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => line.split(',').at(-1)!.trim())
}

async function sampleCenterRgbPerFrame(videoPath: string, width: number, height: number): Promise<Array<[number, number, number]>> {
  const { stdout } = await execFileAsync(FFMPEG, [
    '-v', 'error',
    '-i', videoPath,
    '-map', '0:v:0',
    '-vf', `format=rgb24,crop=1:1:${Math.floor(width / 2)}:${Math.floor(height / 2)}`,
    '-f', 'rawvideo',
    '-pix_fmt', 'rgb24',
    '-',
  ], { encoding: 'buffer', maxBuffer: 1024 * 1024 })
  const frameCount = Math.floor(stdout.length / 3)
  const samples: Array<[number, number, number]> = []
  for (let index = 0; index < frameCount; index += 1) {
    const offset = index * 3
    samples.push([stdout[offset]!, stdout[offset + 1]!, stdout[offset + 2]!])
  }
  return samples
}

describe('sequence frame rate (24 / 25 / 30 fps)', () => {
  let rootDir: string | undefined
  let engine: Engine | undefined

  afterEach(async () => {
    await queue.stop()
    engine?.close()
    engine = undefined
    if (rootDir) {
      await rm(rootDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      rootDir = undefined
    }
  })

  it('sets 24, 25 and 30 fps on an empty timeline, persists across reopen, and refuses when clips exist', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-fps-lifecycle-'))
    const bookDir = join(rootDir, 'book')
    engine = createEngine({ durableWrites: false, rootDir: bookDir, initialBookName: 'fps-lifecycle' })
    await engine.ready
    let invoke = makeInvoker(engine)

    const initial = resultJson<Sequence>(await invoke('get_primary_sequence'))
    expect(initial.frameRate).toEqual({ numerator: 30, denominator: 1 })

    const parsedCli = parseCli([
      'run',
      'set_sequence_frame_rate',
      `book_id=${engine.book.get().bookId}`,
      'frame_rate=24',
    ])
    expect(parsedCli).toMatchObject({
      command: 'run',
      tool: 'set_sequence_frame_rate',
      toolArgs: { book_id: engine.book.get().bookId, frame_rate: 24 },
    })

    const at24 = resultJson<Sequence>(await invoke('set_sequence_frame_rate', { frame_rate: 24 }))
    expect(at24.frameRate).toEqual({ numerator: 24, denominator: 1 })
    expect(at24.revision).toBe(engine.head)
    expect(resultJson<Sequence>(await invoke('get_primary_sequence')).sequenceId).toBe(at24.sequenceId)

    const at25 = resultJson<Sequence>(await invoke('set_sequence_frame_rate', { frame_rate: 25 }))
    expect(at25.frameRate).toEqual({ numerator: 25, denominator: 1 })
    expect(engine.sequences.list()).toHaveLength(2)

    const backTo30 = resultJson<Sequence>(await invoke('set_sequence_frame_rate', { frame_rate: 30 }))
    expect(backTo30.frameRate).toEqual({ numerator: 30, denominator: 1 })
    expect(backTo30.sequenceId).toBe(initial.sequenceId)
    expect(engine.sequences.list()).toHaveLength(1)

    const film24 = resultJson<Sequence>(await invoke('set_sequence_frame_rate', { frame_rate: 24 }))
    expect(film24.frameRate).toEqual({ numerator: 24, denominator: 1 })

    engine.settings.delete('application.active_sequence_id.v1')
    engine.close()
    engine = createEngine({ durableWrites: false, rootDir: bookDir })
    await engine.ready
    await syncActiveSequenceSetting(engine)
    invoke = makeInvoker(engine)

    const reopened = resultJson<Sequence>(await invoke('get_primary_sequence'))
    expect(reopened.sequenceId).toBe(film24.sequenceId)
    expect(reopened.frameRate).toEqual({ numerator: 24, denominator: 1 })

    const stillId = await importImageFixture(engine, 'still-a')
    const stillBId = await importImageFixture(engine, 'still-b')

    const firstInsert = await commitEdit(invoke, [{
      kind: 'insert',
      artifact_id: stillId,
      timeline_start_frame: 0,
    }])
    expect(firstInsert.sequence.clips[0]?.durationFrames).toBe(72)

    const secondInsert = await commitEdit(invoke, [{
      kind: 'insert',
      artifact_id: stillBId,
      timeline_start_frame: 72,
    }])
    const clips = [...secondInsert.sequence.clips].sort((a, b) => a.timelineStartFrame - b.timelineStartFrame)
    const dissolve = await commitEdit(invoke, [{
      kind: 'transition',
      outgoing_clip_id: clips[0]!.clipId,
      incoming_clip_id: clips[1]!.clipId,
      transition_kind: 'dissolve',
    }])
    expect(dissolve.sequence.transitions[0]?.durationFrames).toBe(10)

    const refused = await invoke('set_sequence_frame_rate', { frame_rate: 30 })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]?.text).toMatch(/2 clips/i)
    expect(refused.content[0]?.text).toMatch(/Remove all clips and captions/i)

    const restored = resultJson<{ sequence: Sequence }>(await invoke('restore_edit_action', {
      target_revision: firstInsert.baseRevision,
      base_revision: engine.head,
      actor: 'frame-rate-test',
      source_surface: 'ui',
    }))
    expect(restored.sequence.sequenceId).toBe(film24.sequenceId)
    expect(restored.sequence.frameRate).toEqual({ numerator: 24, denominator: 1 })
    expect(restored.sequence.clips).toHaveLength(0)

    const afterClear = resultJson<Sequence>(await invoke('set_sequence_frame_rate', { frame_rate: 25 }))
    expect(afterClear.frameRate).toEqual({ numerator: 25, denominator: 1 })
    const stillAt25 = await commitEdit(invoke, [{
      kind: 'insert',
      artifact_id: stillId,
      timeline_start_frame: 0,
    }])
    expect(stillAt25.sequence.clips[0]?.durationFrames).toBe(75)

    const deleted = resultJson<{ status: string; timeline: { updated: boolean } }>(
      await invoke('delete_asset', { asset_id: stillId }),
    )
    expect(deleted.status).toBe('deleted')
    expect(deleted.timeline.updated).toBe(true)
    expect(resultJson<Sequence>(await invoke('get_primary_sequence')).clips).toHaveLength(0)

    expect(formatTimecode(24, 24)).toBe('0:01.00')
    expect(formatTimecode(12, 24)).toBe('0:00.50')
    expect(parseTimecode('0:01.50', 24)).toBe(36)
    expect(parseTimecode('0:01.00', 25)).toBe(25)
    expect(clipWaveform({
      clipId: clips[0]!.clipId,
      trackId: clips[0]!.trackId,
      timelineStartFrame: 0,
      durationFrames: 48,
      enabled: true,
      source: {
        kind: 'timed',
        artifactId: stillId,
        range: {
          streamId: clips[0]!.clipId,
          objectHash: 'a'.repeat(64),
          startTick: 0,
          durationTicks: 48_000,
          timeBase: { numerator: 1, denominator: 24_000 },
        },
      },
      speed: { numerator: 1, denominator: 1 },
      reverse: false,
      audioPolicy: 'preserve-pitch',
    }, [0.1, 0.2, 0.8, 0.9], 2, 24, 4)).toEqual([0.1, 0.2, 0.8, 0.9])
  }, testBudget(60_000))

  it('exports a 96-frame 24 fps take whole on a 24 fps timeline with 96 distinct frames and accurate 24 fps captions', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-fps-24-whole-'))
    const sourcePath = join(rootDir, 'take-96f-24fps.mp4')
    await execFileAsync(FFMPEG, [
      '-y',
      '-f', 'lavfi',
      '-i', 'testsrc2=s=160x90:r=24:d=4',
      '-f', 'lavfi',
      '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', 'ultrafast',
      '-c:a', 'aac',
      '-shortest',
      sourcePath,
    ])
    const sourceHashes = await frameHashes(sourcePath)
    expect(sourceHashes).toHaveLength(96)
    expect(new Set(sourceHashes).size).toBe(96)

    engine = createEngine({ durableWrites: false, rootDir: join(rootDir, 'book'), initialBookName: 'fps-24-whole' })
    await engine.ready
    const invoke = makeInvoker(engine)

    const seq24 = resultJson<Sequence>(await invoke('set_sequence_frame_rate', { frame_rate: 24 }))
    expect(seq24.frameRate).toEqual({ numerator: 24, denominator: 1 })

    const videoId = await importVideoFixture(engine, 'take-96', sourcePath)
    const committed = await commitEdit(invoke, [
      { kind: 'insert', artifact_id: videoId, timeline_start_frame: 0 },
      { kind: 'caption', timeline_start_frame: 24, duration_frames: 48, text: 'Second one to three', style_id: 'clean' },
    ])
    expect(committed.sequence.clips[0]?.durationFrames).toBe(96)

    const validation = resultJson<{ valid: boolean; sequenceId: string; revision: string; durationFrames: number }>(
      await invoke('validate_sequence_export', {
        sequence_revision: committed.revision,
        orientation: 'landscape',
        captions: 'sidecar',
      }),
    )
    expect(validation).toMatchObject({
      valid: true,
      sequenceId: seq24.sequenceId,
      durationFrames: 96,
    })

    registerExportSequenceJob(engine)
    await setEngineRoot(join(rootDir, 'book'), engine)
    const exportResult = await queue.enqueueAndWait<{
      success: boolean
      artifactId: string
      provenance: { settings: { frameRate: { numerator: number; denominator: number } } }
    }>('export-24fps-whole', {
      type: 'export_sequence',
      bookId: engine.book.get().bookId,
      sequenceId: validation.sequenceId,
      sequenceRevision: validation.revision,
      orientation: 'landscape',
      captions: 'sidecar',
    }, testBudget(60_000))

    expect(exportResult.success).toBe(true)
    expect(exportResult.provenance.settings.frameRate).toEqual({ numerator: 24, denominator: 1 })

    const manifest = await engine.files.manifest(exportResult.artifactId)
    expect(manifest.ok).toBe(true)
    if (!manifest.ok) return
    const exportedPath = join(manifest.value.path, 'original.mp4')
    const exportedProbe = await probeVideo(exportedPath)
    expect(exportedProbe.fps).toBeCloseTo(24, 2)
    expect(exportedProbe.videoStream?.video?.nominalFrameRate).toEqual({ numerator: 24, denominator: 1 })

    const exportedHashes = await frameHashes(exportedPath)
    expect(exportedHashes).toHaveLength(96)
    const repeatedAdjacent = exportedHashes.filter((hash, index) => index > 0 && hash === exportedHashes[index - 1])
    expect(repeatedAdjacent).toHaveLength(0)
    expect(new Set(exportedHashes).size).toBe(96)

    const vtt = await readFile(join(manifest.value.path, 'captions.vtt'), 'utf8')
    expect(vtt).toContain('00:00:01.000 --> 00:00:03.000')
  }, testBudget(90_000))

  it('cuts two 24 fps takes together on the exact expected frame boundary', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-fps-24-cut-'))
    const redPath = join(rootDir, 'red-24fps.mp4')
    const bluePath = join(rootDir, 'blue-24fps.mp4')
    for (const [color, path] of [['red', redPath], ['blue', bluePath]] as const) {
      await execFileAsync(FFMPEG, [
        '-y',
        '-f', 'lavfi',
        '-i', `color=c=${color}:s=160x90:r=24:d=4`,
        '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p',
        '-preset', 'ultrafast',
        path,
      ])
    }

    engine = createEngine({ durableWrites: false, rootDir: join(rootDir, 'book'), initialBookName: 'fps-24-cut' })
    await engine.ready
    const invoke = makeInvoker(engine)

    const seq24 = resultJson<Sequence>(await invoke('set_sequence_frame_rate', { frame_rate: 24 }))
    const redId = await importVideoFixture(engine, 'take-red', redPath)
    const blueId = await importVideoFixture(engine, 'take-blue', bluePath)

    const cutFrame = 47
    const secondDuration = 49
    const committed = await commitEdit(invoke, [
      { kind: 'insert', artifact_id: redId, timeline_start_frame: 0, duration_frames: cutFrame },
      { kind: 'insert', artifact_id: blueId, timeline_start_frame: cutFrame, duration_frames: secondDuration },
    ])

    const validation = resultJson<{ valid: boolean; sequenceId: string; revision: string; durationFrames: number }>(
      await invoke('validate_sequence_export', {
        sequence_revision: committed.revision,
        orientation: 'landscape',
        captions: 'omit',
      }),
    )
    expect(validation).toMatchObject({ valid: true, sequenceId: seq24.sequenceId, durationFrames: 96 })

    registerExportSequenceJob(engine)
    await setEngineRoot(join(rootDir, 'book'), engine)
    const exportResult = await queue.enqueueAndWait<{ success: boolean; artifactId: string }>('export-24fps-cut', {
      type: 'export_sequence',
      bookId: engine.book.get().bookId,
      sequenceId: validation.sequenceId,
      sequenceRevision: validation.revision,
      orientation: 'landscape',
      captions: 'omit',
    }, testBudget(60_000))
    expect(exportResult.success).toBe(true)

    const manifest = await engine.files.manifest(exportResult.artifactId)
    expect(manifest.ok).toBe(true)
    if (!manifest.ok) return
    const exportedPath = join(manifest.value.path, 'original.mp4')
    const exportedProbe = await probeVideo(exportedPath)
    expect(exportedProbe.fps).toBeCloseTo(24, 2)

    const samples = await sampleCenterRgbPerFrame(exportedPath, 1920, 1080)
    expect(samples).toHaveLength(96)
    for (let frame = 0; frame < cutFrame; frame += 1) {
      const [r, , b] = samples[frame]!
      expect(r, `frame ${frame} should be red`).toBeGreaterThan(180)
      expect(b, `frame ${frame} should not be blue`).toBeLessThan(60)
    }
    for (let frame = cutFrame; frame < 96; frame += 1) {
      const [r, , b] = samples[frame]!
      expect(b, `frame ${frame} should be blue`).toBeGreaterThan(180)
      expect(r, `frame ${frame} should not be red`).toBeLessThan(60)
    }
  }, testBudget(90_000))

  it('keeps an untouched 30 fps book exporting at 30 fps exactly as before', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-fps-30-default-'))
    const sourcePath = join(rootDir, 'take-60f-30fps.mp4')
    await execFileAsync(FFMPEG, [
      '-y',
      '-f', 'lavfi',
      '-i', 'testsrc2=s=160x90:r=30:d=2',
      '-f', 'lavfi',
      '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', 'ultrafast',
      '-c:a', 'aac',
      '-shortest',
      sourcePath,
    ])

    engine = createEngine({ durableWrites: false, rootDir: join(rootDir, 'book'), initialBookName: 'fps-30-default' })
    await engine.ready
    const invoke = makeInvoker(engine)

    const primary = resultJson<Sequence>(await invoke('get_primary_sequence'))
    expect(primary.frameRate).toEqual({ numerator: 30, denominator: 1 })

    const videoId = await importVideoFixture(engine, 'take-30', sourcePath)
    const committed = await commitEdit(invoke, [
      { kind: 'insert', artifact_id: videoId, timeline_start_frame: 0 },
    ])
    expect(committed.sequence.clips[0]?.durationFrames).toBe(60)

    const validation = resultJson<{ valid: boolean; sequenceId: string; revision: string; durationFrames: number }>(
      await invoke('validate_sequence_export', {
        sequence_revision: committed.revision,
        orientation: 'landscape',
        captions: 'omit',
      }),
    )
    expect(validation).toMatchObject({ valid: true, sequenceId: primary.sequenceId, durationFrames: 60 })

    registerExportSequenceJob(engine)
    await setEngineRoot(join(rootDir, 'book'), engine)
    const exportResult = await queue.enqueueAndWait<{
      success: boolean
      artifactId: string
      provenance: { settings: { frameRate: { numerator: number; denominator: number } } }
    }>('export-30fps-default', {
      type: 'export_sequence',
      bookId: engine.book.get().bookId,
      sequenceRevision: validation.revision,
      orientation: 'landscape',
      captions: 'omit',
    }, testBudget(60_000))

    expect(exportResult.success).toBe(true)
    expect(exportResult.provenance.settings.frameRate).toEqual({ numerator: 30, denominator: 1 })

    const manifest = await engine.files.manifest(exportResult.artifactId)
    expect(manifest.ok).toBe(true)
    if (!manifest.ok) return
    const exportedPath = join(manifest.value.path, 'original.mp4')
    const exportedProbe = await probeVideo(exportedPath)
    expect(exportedProbe.fps).toBeCloseTo(30, 2)
    expect(exportedProbe.videoStream?.video?.nominalFrameRate).toEqual({ numerator: 30, denominator: 1 })

    const exportedHashes = await frameHashes(exportedPath)
    expect(exportedHashes).toHaveLength(60)
    expect(new Set(exportedHashes).size).toBe(60)
  }, testBudget(90_000))
})
