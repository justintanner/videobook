import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createEngine,
  type EditIntent,
  type Engine,
  type Sequence,
} from 'videobook-engine'
import { afterEach, describe, expect, it } from 'vitest'
import { commandPlanDefs } from '../../server/src/tools/command-plan.js'

function resultJson(result: {
  isError?: true
  content: Array<{ type: 'text'; text: string }>
}): unknown {
  if (result.isError) throw new Error(result.content[0]?.text ?? 'Tool failed')
  return JSON.parse(result.content[0]!.text) as unknown
}

async function createTimedArtifact(
  engine: Engine,
  kind: 'audio' | 'video' | 'final',
  label: string,
  durationTicks: number,
  frameRate = 30,
  ticksPerSecond = frameRate,
) {
  const artifact = await engine.artifacts.create(kind, label)
  if (!artifact.ok) throw new Error(artifact.error.message)
  const sourcePath = kind === 'audio' ? 'original.wav' : 'original.mp4'
  const written = await engine.files.write(
    artifact.value.artifactId,
    sourcePath,
    Buffer.from(`${kind}-${label}`),
  )
  if (!written.ok) throw new Error(written.error.message)
  const manifest = await engine.files.manifest(artifact.value.artifactId)
  if (!manifest.ok) throw new Error(manifest.error.message)
  const objectHash = manifest.value.files.find((file) =>
    file.name === sourcePath)?.objectHash
  if (!objectHash) throw new Error('Missing source object hash')
  const stream = await engine.streams.register({
    artifactId: artifact.value.artifactId,
    sourcePath,
    objectHash,
    streamIndex: 0,
    kind: kind === 'audio' ? 'audio' : 'video',
    timeBase: kind === 'audio'
      ? { numerator: 1, denominator: 48_000 }
      : { numerator: 1, denominator: ticksPerSecond },
    durationTicks,
    codec: kind === 'audio' ? 'pcm_s16le' : 'h264',
    ...(kind === 'audio'
      ? {
          audio: {
            sampleRateHz: 48_000,
            channels: 2,
            channelLayout: 'stereo',
          },
        }
      : {
          video: {
            width: 1920,
            height: 1080,
            rotationDegrees: 0,
            pixelAspect: { numerator: 1, denominator: 1 },
            nominalFrameRate: { numerator: frameRate, denominator: 1 },
            averageFrameRate: { numerator: frameRate, denominator: 1 },
          },
        }),
  })
  if (!stream.ok) throw new Error(stream.error.message)
  return { artifactId: artifact.value.artifactId, stream: stream.value }
}

function toolsFor(engine: Engine) {
  return new Map(commandPlanDefs(engine).map((tool) => [tool.name, tool]))
}

async function plan(
  engine: Engine,
  request: Record<string, unknown> | Record<string, unknown>[],
  expectedRevision = engine.head,
) {
  const tools = toolsFor(engine)
  return resultJson(await tools.get('plan_sequence_edit')!.handler({
    book_id: engine.book.get().bookId,
    source_surface: 'ui',
    actor: 'timeline-test',
    expected_revision: expectedRevision,
    edits: Array.isArray(request) ? request : [request],
  })) as {
    summary: string
    stages: Array<{ intent: EditIntent }>
  }
}

async function commitPlan(
  engine: Engine,
  request: Record<string, unknown> | Record<string, unknown>[],
): Promise<Sequence> {
  const tools = toolsFor(engine)
  const planned = await plan(engine, request)
  const intent = planned.stages[0]!.intent
  const preview = resultJson(await tools.get('preview_edit_intent')!.handler({
    book_id: engine.book.get().bookId,
    intent,
  })) as { valid: boolean; previewHash: string }
  expect(preview.valid).toBe(true)
  return (resultJson(await tools.get('commit_edit_intent')!.handler({
    book_id: engine.book.get().bookId,
    intent,
    preview_hash: preview.previewHash,
  })) as { sequence: Sequence }).sequence
}

describe('timeline sequence edits', () => {
  let rootDir: string | undefined
  let activeEngine: Engine | undefined

  afterEach(async () => {
    activeEngine?.close()
    activeEngine = undefined
    if (rootDir) {
      await rm(rootDir, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100,
      })
    }
    rootDir = undefined
  })

  it('assembles unlimited sequential clips and ripples removal on only the selected track', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-row-timeline-'))
    const engine = createEngine({ durableWrites: false, rootDir, initialBookName: 'row-timeline' })
    activeEngine = engine
    const video = await createTimedArtifact(engine, 'video', 'short video', 15)
    const audio = await createTimedArtifact(engine, 'audio', 'long audio', 480_000)
    let sequence = engine.sequences.getPrimary()
    const videoTrack = sequence.tracks.find((track) => track.kind === 'video')!
    const audioTracks = sequence.tracks.filter((track) => track.kind === 'audio')
    for (let index = 0; index < 12; index += 1) {
      sequence = await commitPlan(engine, { kind: 'append', track_id: videoTrack.trackId, artifact_id: video.artifactId })
    }
    const videos = sequence.clips.filter((clip) => clip.trackId === videoTrack.trackId)
    expect(videos.map((clip) => clip.timelineStartFrame).sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, index) => index * 15))
    expect(new Set(videos.map((clip) => clip.clipId)).size).toBe(12)
    expect(videos.every((clip) => clip.durationFrames === 15 && 'audioPolicy' in clip && clip.audioPolicy === 'preserve-pitch' && !clip.audio?.muted)).toBe(true)
    for (const track of audioTracks.slice(0, 2)) {
      sequence = await commitPlan(engine, { kind: 'append', track_id: track.trackId, artifact_id: audio.artifactId })
      sequence = await commitPlan(engine, { kind: 'append', track_id: track.trackId, artifact_id: audio.artifactId })
    }
    const otherTracks = sequence.clips.filter((clip) => clip.trackId !== videoTrack.trackId)
    expect(otherTracks.map((clip) => clip.timelineStartFrame).sort((a, b) => a - b)).toEqual([0, 0, 300, 300])
    const removed = videos.find((clip) => clip.timelineStartFrame === 15)!
    sequence = await commitPlan(engine, { kind: 'remove_clip', clip_id: removed.clipId, ripple: true })
    expect(sequence.clips.some((clip) => clip.clipId === removed.clipId)).toBe(false)
    expect(sequence.clips.filter((clip) => clip.trackId !== videoTrack.trackId)).toEqual(otherTracks)
    expect(sequence.clips.filter((clip) => clip.trackId === videoTrack.trackId).map((clip) => clip.timelineStartFrame).sort((a, b) => a - b))
      .toEqual(Array.from({ length: 11 }, (_, index) => index * 15))
    const stale = sequence.revision
    const tracksBefore = sequence.tracks.length
    for (let index = 0; index < 6; index += 1) {
      expect((await engine.sequences.addTrack(sequence.sequenceId, { kind: 'audio' })).ok).toBe(true)
    }
    expect(engine.sequences.getPrimary().tracks).toHaveLength(tracksBefore + 6)
    await expect(plan(engine, { kind: 'append', track_id: videoTrack.trackId, artifact_id: video.artifactId }, stale)).rejects.toThrow('Sequence revision changed')
    await expect(plan(engine, { kind: 'append', track_id: audioTracks[0]!.trackId, artifact_id: video.artifactId })).rejects.toThrow('Choose an audio source')
    expect((await engine.sequences.updateTrack(videoTrack.trackId, { locked: true })).ok).toBe(true)
    await expect(plan(engine, { kind: 'append', track_id: videoTrack.trackId, artifact_id: video.artifactId })).rejects.toThrow('locked')
    expect((await engine.sequences.updateTrack(videoTrack.trackId, { locked: false })).ok).toBe(true)
    expect((await engine.files.write(video.artifactId, 'original.mp4', Buffer.from('replaced source bytes'))).ok).toBe(true)
    await expect(plan(engine, { kind: 'append', track_id: videoTrack.trackId, artifact_id: video.artifactId })).rejects.toThrow('current source media')
    engine.close()
    activeEngine = createEngine({ durableWrites: false, rootDir })
    expect(activeEngine.sequences.getPrimary().clips).toEqual(sequence.clips)
  })

  it('edits only sound from the placed source and preserves other settings and playback', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-take-audio-'))
    const engine = createEngine({ durableWrites: false, rootDir, initialBookName: 'take-audio' })
    activeEngine = engine
    const { artifactId, stream } = await createTimedArtifact(engine, 'video', 'take', 90)
    const insert = { kind: 'insert', artifact_id: artifactId, timeline_start_frame: 0 }
    const silent = (await commitPlan(engine, insert)).clips[0]!
    expect(silent).toMatchObject({ audioPolicy: 'mute' })
    const audio = {
      artifactId, kind: 'audio' as const, streamIndex: 1, codec: 'aac',
      timeBase: { numerator: 1, denominator: 48_000 }, durationTicks: 144_000,
      audio: { sampleRateHz: 48_000, channels: 2, channelLayout: 'stereo' },
    }
    const sidecar = await engine.files.write(artifactId, 'other.aac', Buffer.from('different source'))
    if (!sidecar.ok) throw new Error(sidecar.error.message)
    const manifest = await engine.files.manifest(artifactId)
    if (!manifest.ok) throw new Error(manifest.error.message)
    const objectHash = manifest.value.files.find((file) => file.name === 'other.aac')!.objectHash
    expect((await engine.streams.register({ ...audio, sourcePath: 'other.aac', objectHash })).ok).toBe(true)
    await expect(plan(engine, { ...insert, audio_policy: 'preserve-pitch' })).rejects.toThrow('no audio stream')
    await expect(plan(engine, { kind: 'volume', clip_id: silent.clipId, gain_db: -6 })).rejects.toThrow('no audio stream')

    expect((await engine.streams.register({ ...audio, sourcePath: stream.sourcePath, objectHash: stream.objectHash })).ok).toBe(true)
    const withSound = { ...insert, timeline_start_frame: 90, audio_policy: 'resample', gain_db: -9, fade_in_frames: 3, fade_out_frames: 6 }
    await expect(plan(engine, { ...withSound, duration_frames: 8 })).rejects.toThrow('fades exceed clip duration')
    const clip = (await commitPlan(engine, withSound)).clips.find((entry) => entry.timelineStartFrame === 90)!
    expect(clip).toMatchObject({
      audioPolicy: 'resample', audio: { gainDb: -9, muted: false, fadeInFrames: 3, fadeOutFrames: 6 },
    })
    const volume = { kind: 'volume', clip_id: clip.clipId }
    await expect(plan(engine, volume)).rejects.toThrow('Choose an audio policy')
    const changed = await commitPlan(engine, [
      { kind: 'speed', clip_id: clip.clipId, numerator: 3, denominator: 2, reverse: true, audio_policy: 'mute' },
      { ...volume, gain_db: -3 },
      { ...volume, muted: false, fade_in_frames: 0 },
    ])
    expect(changed.clips.find((entry) => entry.clipId === clip.clipId)).toMatchObject({
      source: clip.source, speed: { numerator: 3, denominator: 2 }, reverse: true, audioPolicy: 'preserve-pitch',
      audio: { gainDb: -3, muted: false, fadeInFrames: 0, fadeOutFrames: 6 },
    })
    const trimmed = await commitPlan(engine, [
      { ...volume, audio_policy: 'mute' },
      { kind: 'trim', clip_id: clip.clipId, timeline_start_frame: 90, duration_frames: 30 },
    ])
    expect(trimmed.clips.find((entry) => entry.clipId === clip.clipId)).toMatchObject({
      audioPolicy: 'mute', durationFrames: 30, source: { range: { startTick: 45, durationTicks: 45 } },
    })
  })

  it('keeps batched appends in request order independently on each track', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-append-batch-'))
    const engine = createEngine({ durableWrites: false, rootDir, initialBookName: 'append-batch' })
    activeEngine = engine
    const first = await createTimedArtifact(engine, 'video', 'first', 60)
    const second = await createTimedArtifact(engine, 'video', 'second', 30)
    const audio = await createTimedArtifact(engine, 'audio', 'audio', 96_000)
    const before = engine.sequences.getPrimary()
    const videoTrack = before.tracks.find((track) => track.kind === 'video')!.trackId
    const audioTrack = before.tracks.find((track) => track.kind === 'audio')!.trackId
    await commitPlan(engine, { kind: 'append', track_id: videoTrack, artifact_id: second.artifactId })
    const after = await commitPlan(engine, [
      { kind: 'append', track_id: videoTrack, artifact_id: first.artifactId },
      { kind: 'append', track_id: audioTrack, artifact_id: audio.artifactId },
      { kind: 'append', track_id: videoTrack, artifact_id: second.artifactId },
      { kind: 'append', track_id: audioTrack, artifact_id: audio.artifactId },
    ])
    expect(after.clips.filter((clip) => clip.trackId === videoTrack).sort((left, right) => left.timelineStartFrame - right.timelineStartFrame)
      .map((clip) => [clip.source.artifactId, clip.timelineStartFrame, clip.durationFrames]))
      .toEqual([[second.artifactId, 0, 30], [first.artifactId, 30, 60], [second.artifactId, 90, 30]])
    expect(after.clips.filter((clip) => clip.trackId === audioTrack).map((clip) => clip.timelineStartFrame).sort((a, b) => a - b)).toEqual([0, 60])
    await expect(plan(engine, [
      { kind: 'append', track_id: videoTrack, artifact_id: first.artifactId },
      { kind: 'remove_clip', clip_id: after.clips[0]!.clipId, ripple: true },
    ])).rejects.toThrow('plan other edits separately')
    expect(engine.sequences.getPrimary()).toEqual(after)
  })

  it('preserves gaps, source ranges, and downstream timing across reorder, trim, and speed', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-timeline-ripple-'))
    const engine = createEngine({ durableWrites: false, rootDir, initialBookName: 'timeline-ripple' })
    activeEngine = engine
    const first = await createTimedArtifact(engine, 'video', 'first', 90)
    const second = await createTimedArtifact(engine, 'video', 'second', 60)
    const third = await createTimedArtifact(engine, 'video', 'third', 120)
    let sequence = engine.sequences.getPrimary()
    const track = sequence.tracks.find((candidate) => candidate.kind === 'video')!
    sequence = await commitPlan(engine, {
      kind: 'append_clips',
      track_id: track.trackId,
      artifact_ids: [first.artifactId, second.artifactId, third.artifactId],
      timeline_limit_frame: 600,
      fit: 'source',
    })
    sequence = await commitPlan(engine, {
      kind: 'gap',
      timeline_start_frame: 90,
      duration_frames: 10,
      track_ids: [track.trackId],
    })
    sequence = await commitPlan(engine, {
      kind: 'gap',
      timeline_start_frame: 160,
      duration_frames: 20,
      track_ids: [track.trackId],
    })
    const before = sequence.clips
      .filter((clip) => clip.trackId === track.trackId)
      .sort((left, right) => left.timelineStartFrame - right.timelineStartFrame)
    expect(before.map((clip) => clip.timelineStartFrame)).toEqual([0, 100, 180])
    sequence = await commitPlan(engine, {
      kind: 'reorder_clips',
      track_id: track.trackId,
      clip_ids: [before[2]!.clipId, before[0]!.clipId, before[1]!.clipId],
      timeline_limit_frame: 600,
    })
    let lane = sequence.clips
      .filter((clip) => clip.trackId === track.trackId)
      .sort((left, right) => left.timelineStartFrame - right.timelineStartFrame)
    expect(lane.map((clip) => [clip.source.artifactId, clip.timelineStartFrame])).toEqual([
      [third.artifactId, 0],
      [first.artifactId, 130],
      [second.artifactId, 240],
    ])
    const lead = lane[0]!
    sequence = await commitPlan(engine, {
      kind: 'trim',
      clip_id: lead.clipId,
      timeline_start_frame: 0,
      duration_frames: 90,
      edge: 'end',
      ripple: true,
      timeline_limit_frame: 600,
    })
    lane = sequence.clips
      .filter((clip) => clip.trackId === track.trackId)
      .sort((left, right) => left.timelineStartFrame - right.timelineStartFrame)
    expect(lane.map((clip) => clip.timelineStartFrame)).toEqual([0, 100, 210])
    expect(lane[0]).toMatchObject({
      durationFrames: 90,
      source: { range: { startTick: 0, durationTicks: 90 } },
    })
    sequence = await commitPlan(engine, {
      kind: 'trim',
      clip_id: lane[0]!.clipId,
      timeline_start_frame: 0,
      duration_frames: 120,
      edge: 'end',
      ripple: true,
      timeline_limit_frame: 600,
    })
    lane = sequence.clips
      .filter((clip) => clip.trackId === track.trackId)
      .sort((left, right) => left.timelineStartFrame - right.timelineStartFrame)
    expect(lane.map((clip) => clip.timelineStartFrame)).toEqual([0, 130, 240])
    const sourceRange = lane[0]!.source.kind === 'timed'
      ? lane[0]!.source.range
      : null
    sequence = await commitPlan(engine, {
      kind: 'speed',
      clip_id: lane[0]!.clipId,
      numerator: 2,
      denominator: 1,
      reverse: false,
      audio_policy: 'mute',
      ripple: true,
      timeline_limit_frame: 600,
    })
    lane = sequence.clips
      .filter((clip) => clip.trackId === track.trackId)
      .sort((left, right) => left.timelineStartFrame - right.timelineStartFrame)
    expect(lane.map((clip) => clip.timelineStartFrame)).toEqual([0, 70, 180])
    expect(lane[0]).toMatchObject({ durationFrames: 60, source: { range: sourceRange } })
    sequence = await commitPlan(engine, {
      kind: 'speed',
      clip_id: lane[0]!.clipId,
      numerator: 1,
      denominator: 2,
      reverse: false,
      audio_policy: 'mute',
      ripple: true,
      timeline_limit_frame: 600,
    })
    lane = sequence.clips
      .filter((clip) => clip.trackId === track.trackId)
      .sort((left, right) => left.timelineStartFrame - right.timelineStartFrame)
    expect(lane.map((clip) => clip.timelineStartFrame)).toEqual([0, 250, 360])
    expect(lane[0]).toMatchObject({ durationFrames: 240, source: { range: sourceRange } })
  })

  describe('plain trims of a 24 fps take with 12288 ticks a second', () => {
    const second = 12_288

    async function placeTake(durationTicks = 4 * second) {
      rootDir = await mkdtemp(join(tmpdir(), 'videobook-timeline-trim-'))
      const engine = createEngine({ durableWrites: false, rootDir, initialBookName: 'timeline-trim' })
      activeEngine = engine
      const take = await createTimedArtifact(engine, 'video', 'take', durationTicks, 24, second)
      const trackId = engine.sequences.getPrimary().tracks.find((track) => track.kind === 'video')!.trackId
      const inserted = await commitPlan(engine, {
        kind: 'insert', artifact_id: take.artifactId, track_id: trackId, timeline_start_frame: 0,
      })
      const clipId = inserted.clips[0]!.clipId
      const read = (sequence: Sequence) => {
        const clip = sequence.clips.find((candidate) => candidate.clipId === clipId)!
        if (clip.source.kind !== 'timed') throw new Error('Expected a timed clip')
        return {
          frames: [clip.timelineStartFrame, clip.durationFrames],
          ticks: [clip.source.range.startTick, clip.source.range.durationTicks],
        }
      }
      const request = (start: number, end: number, edge?: 'start' | 'end') => ({
        kind: 'trim', clip_id: clipId, timeline_start_frame: start, duration_frames: end - start,
        ...(edge ? { edge, ripple: false } : {}),
      })
      return {
        engine,
        clipId,
        trackId,
        request,
        current: () => read(engine.sequences.getPrimary()),
        trim: async (start: number, end: number, edge?: 'start' | 'end') =>
          read(await commitPlan(engine, request(start, end, edge))),
        speed: async (numerator: number, denominator: number, reverse = false, ripple = true) =>
          read(await commitPlan(engine, {
            kind: 'speed', clip_id: clipId, numerator, denominator, reverse, audio_policy: 'mute', ripple,
          })),
      }
    }

    it('keeps the in-point on an end trim and moves it on a start trim', async () => {
      const take = await placeTake()
      expect(take.current()).toEqual({ frames: [0, 120], ticks: [0, 4 * second] })
      expect(await take.trim(0, 60)).toEqual({ frames: [0, 60], ticks: [0, 2 * second] })
      expect(await take.trim(15, 60, 'start')).toEqual({ frames: [15, 45], ticks: [second / 2, 1.5 * second] })
      expect(await take.trim(15, 45, 'end')).toEqual({ frames: [15, 30], ticks: [second / 2, second] })
    })

    it('takes more source when a clip is made longer and refuses past either end', async () => {
      const take = await placeTake()
      await take.trim(30, 60)
      expect(await take.trim(30, 90, 'end')).toEqual({ frames: [30, 60], ticks: [second, 2 * second] })
      expect(await take.trim(15, 90, 'start')).toEqual({ frames: [15, 75], ticks: [second / 2, 2.5 * second] })
      await expect(plan(take.engine, take.request(15, 121, 'end'))).rejects.toThrow('the source has only 105 frames from this start')
      expect(await take.trim(0, 120)).toEqual({ frames: [0, 120], ticks: [0, 4 * second] })
      await commitPlan(take.engine, { kind: 'move', clip_id: take.clipId, track_id: take.trackId, timeline_start_frame: 60 })
      await expect(plan(take.engine, take.request(59, 180, 'start'))).rejects.toThrow('the source has only 0 frames before this clip')
      await expect(plan(take.engine, take.request(180, 190))).rejects.toThrow('after the end of the source')
      expect(take.current()).toEqual({ frames: [60, 120], ticks: [0, 4 * second] })
    })

    it('restores a take that ends partway through a timeline frame', async () => {
      const ticks = 97 * 512
      const take = await placeTake(ticks)
      expect(take.current()).toEqual({ frames: [0, 122], ticks: [0, ticks] })
      await take.trim(2, 122, 'start')
      await take.trim(1, 122, 'start')
      expect(await take.trim(0, 122, 'start')).toEqual({ frames: [0, 122], ticks: [0, ticks] })
      expect(await take.trim(0, 60, 'end')).toEqual({ frames: [0, 60], ticks: [0, 2 * second] })
      expect(await take.trim(0, 122, 'end')).toEqual({ frames: [0, 122], ticks: [0, ticks] })
      await expect(plan(take.engine, take.request(0, 123, 'end'))).rejects.toThrow('the source has only 122 frames')
    })

    it('measures the source at the speed of the clip', async () => {
      const take = await placeTake()
      expect(await take.speed(2, 1)).toEqual({ frames: [0, 60], ticks: [0, 4 * second] })
      expect(await take.trim(0, 45, 'end')).toEqual({ frames: [0, 45], ticks: [0, 3 * second] })
      expect(await take.trim(15, 45, 'start')).toEqual({ frames: [15, 30], ticks: [second, 2 * second] })
      expect(await take.trim(15, 60, 'end')).toEqual({ frames: [15, 45], ticks: [second, 3 * second] })
      await expect(plan(take.engine, take.request(15, 61, 'end'))).rejects.toThrow('the source has only 45 frames')
      expect(await take.speed(1, 2)).toEqual({ frames: [15, 180], ticks: [second, 3 * second] })
      expect(await take.trim(75, 135)).toEqual({ frames: [75, 60], ticks: [2 * second, second] })
    })

    it('trims a reversed clip from the end of its source', async () => {
      const take = await placeTake()
      await take.speed(1, 1, true)
      expect(await take.trim(0, 90, 'end')).toEqual({ frames: [0, 90], ticks: [second, 3 * second] })
      expect(await take.trim(30, 90, 'start')).toEqual({ frames: [30, 60], ticks: [second, 2 * second] })
      expect(await take.trim(30, 120, 'end')).toEqual({ frames: [30, 90], ticks: [0, 3 * second] })
      expect(await take.trim(0, 120, 'start')).toEqual({ frames: [0, 120], ticks: [0, 4 * second] })
      await expect(plan(take.engine, take.request(0, 121, 'end'))).rejects.toThrow('the source has only 120 frames')
    })

    it('adds no source to a clip that holds its last frame until the clip is made longer', async () => {
      const take = await placeTake()
      await take.trim(0, 60)
      expect(await take.speed(2, 1, false, false)).toEqual({ frames: [0, 60], ticks: [0, 2 * second] })
      expect(await take.trim(0, 45, 'end')).toEqual({ frames: [0, 45], ticks: [0, 2 * second] })
      expect(await take.trim(15, 45, 'start')).toEqual({ frames: [15, 30], ticks: [second, second] })
      expect(await take.trim(15, 60, 'end')).toEqual({ frames: [15, 45], ticks: [second, 3 * second] })
    })

    it('refuses to batch a trim after an edit that moves or retimes the same clip', async () => {
      const take = await placeTake()
      const trim = take.request(100, 160)
      const move = { kind: 'move', clip_id: take.clipId, track_id: take.trackId, timeline_start_frame: 100 }
      await expect(plan(take.engine, [move, trim])).rejects.toThrow('Plan this trim on its own')
      await expect(plan(take.engine, [{ kind: 'gap', timeline_start_frame: 0, duration_frames: 100 }, trim])).rejects.toThrow('Plan this trim on its own')
      const batched = await commitPlan(take.engine, [
        { kind: 'transform', clip_id: take.clipId, fit: 'fill' }, take.request(0, 60),
      ])
      expect(batched.clips[0]).toMatchObject({ durationFrames: 60, source: { range: { startTick: 0, durationTicks: 2 * second } } })
    })
  })

  it('rejects appends to a locked video track', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-timeline-locked-'))
    const engine = createEngine({ durableWrites: false, rootDir, initialBookName: 'timeline-locked' })
    activeEngine = engine
    const video = await createTimedArtifact(engine, 'video', 'clip', 90)
    const sequence = engine.sequences.getPrimary()
    const videoTrack = sequence.tracks.find((track) => track.kind === 'video')!
    const lockedVideo = await engine.sequences.updateTrack(videoTrack.trackId, {
      locked: true,
    })
    if (!lockedVideo.ok) throw new Error(lockedVideo.error.message)
    await expect(plan(engine, {
      kind: 'append_clips',
      track_id: videoTrack.trackId,
      artifact_ids: [video.artifactId],
      timeline_limit_frame: 600,
    })).rejects.toThrow('No editable video track is available')
  })

  it('fills the requested timeline duration when appending clips', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-timeline-fill-'))
    const engine = createEngine({ durableWrites: false, rootDir, initialBookName: 'timeline-fill' })
    activeEngine = engine
    const first = await createTimedArtifact(engine, 'video', 'first', 90)
    const second = await createTimedArtifact(engine, 'video', 'second', 60)
    let sequence = engine.sequences.getPrimary()
    const track = sequence.tracks.find((candidate) => candidate.kind === 'video')!
    sequence = await commitPlan(engine, {
      kind: 'append_clips',
      track_id: track.trackId,
      artifact_ids: [first.artifactId, second.artifactId],
      timeline_limit_frame: 300,
    })
    const lane = sequence.clips
      .filter((clip) => clip.trackId === track.trackId)
      .sort((left, right) => left.timelineStartFrame - right.timelineStartFrame)
    expect(lane).toHaveLength(2)
    expect(lane[0]).toMatchObject({
      timelineStartFrame: 0,
      durationFrames: 150,
      source: { artifactId: first.artifactId },
      speed: { numerator: 3, denominator: 5 },
    })
    expect(lane[1]).toMatchObject({
      timelineStartFrame: 150,
      durationFrames: 150,
      source: { artifactId: second.artifactId },
      speed: { numerator: 2, denominator: 5 },
    })
  })

  it('rebalances a full video track when more clips are added', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-timeline-rebalance-'))
    const engine = createEngine({ durableWrites: false, rootDir, initialBookName: 'timeline-rebalance' })
    activeEngine = engine
    const first = await createTimedArtifact(engine, 'video', 'first', 90)
    const second = await createTimedArtifact(engine, 'video', 'second', 60)
    let sequence = engine.sequences.getPrimary()
    const track = sequence.tracks.find((candidate) => candidate.kind === 'video')!
    sequence = await commitPlan(engine, {
      kind: 'append_clips',
      track_id: track.trackId,
      artifact_ids: [first.artifactId],
      timeline_limit_frame: 300,
    })
    expect(sequence.clips.find((clip) => clip.trackId === track.trackId)).toMatchObject({
      timelineStartFrame: 0,
      durationFrames: 300,
      speed: { numerator: 3, denominator: 10 },
    })
    sequence = await commitPlan(engine, {
      kind: 'append_clips',
      track_id: track.trackId,
      artifact_ids: [second.artifactId],
      timeline_limit_frame: 300,
    })
    const lane = sequence.clips
      .filter((clip) => clip.trackId === track.trackId)
      .sort((left, right) => left.timelineStartFrame - right.timelineStartFrame)
    expect(lane).toHaveLength(2)
    expect(lane[0]).toMatchObject({
      timelineStartFrame: 0,
      durationFrames: 150,
      source: { artifactId: first.artifactId },
      speed: { numerator: 3, denominator: 5 },
    })
    expect(lane[1]).toMatchObject({
      timelineStartFrame: 150,
      durationFrames: 150,
      source: { artifactId: second.artifactId },
      speed: { numerator: 2, denominator: 5 },
    })
  })

  it('rebalances an existing short clip when more sources are added', async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'videobook-timeline-short-'))
    const engine = createEngine({ durableWrites: false, rootDir, initialBookName: 'timeline-short' })
    activeEngine = engine
    const first = await createTimedArtifact(engine, 'video', 'first', 90)
    const second = await createTimedArtifact(engine, 'video', 'second', 60)
    let sequence = engine.sequences.getPrimary()
    const track = sequence.tracks.find((candidate) => candidate.kind === 'video')!
    sequence = await commitPlan(engine, {
      kind: 'append_clips',
      track_id: track.trackId,
      artifact_ids: [first.artifactId],
      timeline_limit_frame: 300,
      fit: 'source',
    })
    expect(sequence.clips.find((clip) => clip.trackId === track.trackId)?.durationFrames)
      .toBe(90)
    sequence = await commitPlan(engine, {
      kind: 'append_clips',
      track_id: track.trackId,
      artifact_ids: [second.artifactId],
      timeline_limit_frame: 300,
    })
    const lane = sequence.clips
      .filter((clip) => clip.trackId === track.trackId)
      .sort((left, right) => left.timelineStartFrame - right.timelineStartFrame)
    expect(lane).toHaveLength(2)
    expect(lane[0]).toMatchObject({
      timelineStartFrame: 0,
      durationFrames: 150,
      source: { artifactId: first.artifactId },
      speed: { numerator: 3, denominator: 5 },
    })
    expect(lane[1]).toMatchObject({
      timelineStartFrame: 150,
      durationFrames: 150,
      source: { artifactId: second.artifactId },
      speed: { numerator: 2, denominator: 5 },
    })
  })
})
