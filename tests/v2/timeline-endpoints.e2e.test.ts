import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Client } from '@modelcontextprotocol/client'
import { v7 as uuidv7 } from 'uuid'
import { MVP_CONTRACT_VERSION, type EditIntent, type EditOperation, type Sequence, type SequenceClip } from 'videobook-engine'
import { describe, expect, it } from 'vitest'
import { useHttpBook } from './http-book-fixture.js'
import { testBudget } from '../../server/src/test-budget.js'
import { FFMPEG, probeVideo } from '../../server/src/ffmpeg.js'
import { parseExportSequenceCommand } from '../../src/videobook/export-sequence-command.js'
import { appendAudioClip, appendVideoClip, callTool, commitSequenceEdit } from './mcp-http-test-server.js'

const execFileAsync = promisify(execFile)

interface Job { type: string; state: string; result?: { artifactId: string } }

describe('timeline endpoints over HTTP MCP', () => {
  let rootDir: string
  let base: string
  let client: Client
  let bookId: string
  let fixtureId = 0

  useHttpBook('timeline-endpoints-e2e', (httpBook) => {
    ({ rootDir, baseUrl: base, client, bookId } = httpBook)
  })

  const call = <T>(name: string, args: Record<string, unknown> = {}) => callTool<T>(client, name, { book_id: bookId, ...args })
  const sequence = () => call<Sequence>('get_primary_sequence')
  const jobs = () => call<Job[]>('list_jobs')
  const idle = async () => {
    await expect.poll(async () => (await jobs()).every((job) => ['done', 'failed', 'aborted'].includes(job.state)), { timeout: testBudget(60_000) }).toBe(true)
    expect((await jobs()).filter((job) => job.state !== 'done')).toEqual([])
  }
  const upload = async (kind: 'video' | 'audio', duration = 4, frequency = 440) => {
    const filename = `${++fixtureId}.${kind === 'video' ? 'mp4' : 'wav'}`
    const path = join(rootDir, filename)
    await execFileAsync(FFMPEG, ['-y', '-f', 'lavfi', '-i',
      kind === 'video' ? `testsrc2=s=160x90:r=30:d=${duration}` : `sine=frequency=${frequency}:duration=${duration}`,
      ...(kind === 'video' ? ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'] : ['-c:a', 'pcm_s16le']), path])
    const result = await call<{ assetId: string; processingError?: string }>('upload_file', { filename, data: (await readFile(path)).toString('base64') })
    expect(result.processingError).toBeUndefined()
    await idle()
    return result.assetId
  }
  const edit = async (operations: EditOperation[]) => {
    const current = await sequence()
    const intent: EditIntent = {
      intentVersion: MVP_CONTRACT_VERSION, commandId: uuidv7(), sequenceId: current.sequenceId,
      baseRevision: current.revision, actor: 'timeline-e2e', sourceSurface: 'ui',
      confirmationPolicy: 'reversible-single-step', operations,
    }
    const preview = await call<{ valid: boolean; previewHash: string }>('preview_edit_intent', { intent })
    expect(preview.valid, JSON.stringify(preview)).toBe(true)
    await call('commit_edit_intent', { intent, preview_hash: preview.previewHash })
    return sequence()
  }
  const setup = async () => {
    await appendVideoClip(client, bookId, await upload('video'))
    return { audioId: (await appendAudioClip(client, bookId, await upload('audio', 2))).clipId }
  }
  const primaryClips = (current: Sequence) => current.clips.filter((clip) => clip.trackId === current.tracks.find((track) => track.kind === 'video')!.trackId)
  const trim = (clip: SequenceClip): Extract<EditOperation, { kind: 'trim-clip' }> => {
    if (clip.source.kind !== 'timed') throw new Error('Expected a timed fixture')
    return { kind: 'trim-clip', clipId: clip.clipId, timelineStartFrame: clip.timelineStartFrame, durationFrames: 60,
      sourceRange: { ...clip.source.range, startTick: clip.source.range.durationTicks / 4, durationTicks: clip.source.range.durationTicks / 2 } }
  }

  const commit = async (request: Record<string, unknown>) => commitSequenceEdit(client, bookId, await sequence(), request)
  const exportTimeline = async (orientation = 'landscape', captions = 'omit') => {
    const settings = { sequence_revision: 'current', orientation, captions }
    const validation = await call<{ revision: string }>('validate_sequence_export', settings)
    await call('enqueue_sequence_export', { ...settings, sequence_revision: validation.revision, confirm: true })
    await idle()
    const output = (await jobs()).find((job) => job.type === 'export_sequence')!.result!.artifactId
    const response = await fetch(`${base}/files/${bookId}/${output}/original.mp4`)
    expect(response.status).toBe(200)
    const exported = join(rootDir, 'timeline-export.mp4')
    await writeFile(exported, Buffer.from(await response.arrayBuffer()))
    return exported
  }
  const signal = async (exported: string, start: number, duration = 0.5) => (await execFileAsync(FFMPEG, ['-v', 'error', '-ss', String(start), '-i', exported,
    '-t', String(duration), '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'], { encoding: 'buffer', maxBuffer: 2_000_000 })).stdout
  const amplitude = (pcm: Buffer, frequency: number) => {
    let real = 0
    let imaginary = 0
    const samples = pcm.length / 4
    for (let index = 0; index < samples; index += 1) {
      const angle = 2 * Math.PI * frequency * index / 16000
      const sample = pcm.readFloatLE(index * 4)
      real += sample * Math.cos(angle)
      imaginary += sample * Math.sin(angle)
    }
    return 2 * Math.hypot(real, imaginary) / samples
  }

  it('exports full-length Timeline appends with original video sound and multiple audio tracks', async () => {
    const path = join(rootDir, 'video-with-sound.mp4')
    await execFileAsync(FFMPEG, ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path])
    const video = await call<{ assetId: string }>('upload_file', { filename: 'video-with-sound.mp4', data: (await readFile(path)).toString('base64') })
    await idle()
    const audio = await upload('audio', 2, 880)
    const longAudio = await upload('audio', 3, 1320)
    await call('add_sequence_track', { kind: 'audio' })
    const current = await sequence()
    const mainTrack = current.tracks.find((track) => track.kind === 'video')!
    const audioTracks = current.tracks.filter((track) => track.kind === 'audio')
    for (const [trackId, artifactId] of [
      [mainTrack.trackId, video.assetId], [mainTrack.trackId, video.assetId],
      [audioTracks[0]!.trackId, audio], [audioTracks[1]!.trackId, longAudio],
    ]) {
      await commit({ kind: 'append', track_id: trackId, artifact_id: artifactId })
    }
    expect(primaryClips(await sequence()).map((clip) => clip.timelineStartFrame).sort((a, b) => a - b)).toEqual([0, 30])
    const exported = await exportTimeline()
    const probe = await probeVideo(exported)
    expect(probe.videoDuration).toBeCloseTo(3, 1)
    expect(probe.audioDuration).toBeCloseTo(3, 1)
    const mixed = await signal(exported, 0.25)
    for (const frequency of [440, 880, 1320]) expect(amplitude(mixed, frequency)).toBeGreaterThan(0.004)
    const tail = await signal(exported, 2.25)
    expect(amplitude(tail, 1320)).toBeGreaterThan(0.004)
    expect(amplitude(tail, 440)).toBeLessThan(0.001)
    expect(amplitude(tail, 880)).toBeLessThan(0.001)
  })

  it('exports the inserted take from its in-point with gain, fades, mute and a separate audio track', async () => {
    const path = join(rootDir, 'take.mp4')
    await execFileAsync(FFMPEG, ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=2.5',
      '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=1.5',
      '-filter_complex', '[1:a][2:a]concat=n=2:v=0:a=1[a]', '-map', '0:v', '-map', '[a]',
      '-c:v', 'libx264', '-video_track_timescale', '30000', '-c:a', 'aac', path])
    const video = await call<{ assetId: string }>('upload_file', { filename: 'take.mp4', data: (await readFile(path)).toString('base64') })
    await idle()
    const take = { kind: 'insert', artifact_id: video.assetId, source_start_tick: 30_000 }
    const first = await commit({ ...take, timeline_start_frame: 0, source_duration_ticks: 30_000 })
    const reference = primaryClips(first)[0]!
    expect(reference).toMatchObject({ audioPolicy: 'mute' })
    await commit({ kind: 'volume', clip_id: reference.clipId, muted: false })
    const inserted = await commit({
      ...take, timeline_start_frame: 30, audio_policy: 'preserve-pitch', gain_db: -6,
      muted: false, fade_in_frames: 12, fade_out_frames: 12,
    })
    expect(primaryClips(inserted).find((clip) => clip.timelineStartFrame === 30)).toMatchObject({
      durationFrames: 45, source: { range: { startTick: 30_000 } }, audioPolicy: 'preserve-pitch',
      audio: { gainDb: -6, muted: false, fadeInFrames: 12, fadeOutFrames: 12 },
    })
    const third = await commit({ ...take, timeline_start_frame: 75, source_duration_ticks: 15_000, audio_policy: 'preserve-pitch' })
    const muted = primaryClips(third).find((clip) => clip.timelineStartFrame === 75)!
    await commit({ kind: 'volume', clip_id: muted.clipId, muted: true })
    const fourth = await commit({ ...take, timeline_start_frame: 90, source_duration_ticks: 30_000, duration_frames: 15 })
    const fast = primaryClips(fourth).find((clip) => clip.timelineStartFrame === 90)!
    await commit({ kind: 'speed', clip_id: fast.clipId, numerator: 2, denominator: 1, reverse: false, audio_policy: 'mute' })
    await commit({ kind: 'volume', clip_id: fast.clipId, audio_policy: 'resample' })
    const bed = await upload('audio', 1.5, 880)
    await commit({ kind: 'insert', artifact_id: bed, timeline_start_frame: 30 })
    await commit({ kind: 'insert', artifact_id: bed, timeline_start_frame: 75, duration_frames: 15, audio_policy: 'mute' })

    const exported = await exportTimeline()
    const unity = amplitude(await signal(exported, 0.25), 660)
    const mix = await signal(exported, 1.7, 0.1)
    const level = amplitude(mix, 660)
    const gainDb = 20 * Math.log10(level / unity)
    const fadeIn = amplitude(await signal(exported, 1.15, 0.1), 660)
    const fadeOut = amplitude(await signal(exported, 2.25, 0.1), 660)
    const silent = await signal(exported, 2.65, 0.2)
    const resampled = await signal(exported, 3.15, 0.2)
    expect(unity).toBeGreaterThan(0.05)
    expect(Math.abs(gainDb + 6)).toBeLessThan(0.5)
    expect(amplitude(mix, 330)).toBeLessThan(0.001)
    expect(amplitude(mix, 880)).toBeGreaterThan(0.05)
    expect(fadeIn / level).toBeCloseTo(0.5, 1)
    expect(fadeOut / level).toBeCloseTo(0.5, 1)
    expect(amplitude(silent, 660)).toBeLessThan(0.001)
    expect(amplitude(silent, 880)).toBeLessThan(0.001)
    expect(amplitude(resampled, 1320)).toBeGreaterThan(0.05)
    expect(amplitude(resampled, 660)).toBeLessThan(0.001)
  })

  it('exports a trimmed captionless timeline with audio fades using the default export settings', async () => {
    const { audioId } = await setup()
    await edit([trim(primaryClips(await sequence())[0]!)])
    const current = await edit([{ kind: 'set-clip-audio', clipId: audioId, audio: { gainDb: 20 * Math.log10(0.4), muted: false, fadeInFrames: 6, fadeOutFrames: 6 } }])
    expect(current.captions).toHaveLength(0)
    const defaults = parseExportSequenceCommand([], current.sequenceId)
    if (!defaults.ok) throw new Error(defaults.message)
    expect(defaults.captions).toBe('burn-in')
    const probe = await probeVideo(await exportTimeline(defaults.orientation, defaults.captions))
    expect(probe.videoDuration).toBeCloseTo(2, 1)
    expect(probe.audioDuration).toBeCloseTo(2, 1)
  })
})
