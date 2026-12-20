import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { runBeatMapWorker } from '../server/src/song/run-worker.js'
import { scoreBeats } from '../server/src/song/score.js'
import { makeTestSong } from '../server/src/song/test-song.js'

interface ReferenceBeats {
  beats?: number[]
  downbeats?: number[]
  downbeat_phase?: number
  bpm?: number
  tempo_start?: number
  tempo_end?: number
}

function encodeFloat32Wav(samples: Float32Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 4
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(3, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 4, 28)
  buf.writeUInt16LE(4, 32)
  buf.writeUInt16LE(32, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < samples.length; i += 1) {
    buf.writeFloatLE(samples[i]!, 44 + i * 4)
  }
  return buf
}

async function findDrumsStem(stemsDir: string): Promise<string | null> {
  const candidates = ['drums.wav', 'drums.flac', 'drums.mp3', 'drums.m4a', 'drums.ogg']
  for (const name of candidates) {
    const full = join(stemsDir, name)
    try {
      await access(full)
      return full
    } catch {
      continue
    }
  }
  return null
}

async function readReferenceBeats(refArg: string): Promise<ReferenceBeats> {
  const info = await stat(refArg)
  const path = info.isDirectory() ? join(refArg, 'beats.json') : refArg
  return JSON.parse(await readFile(path, 'utf8')) as ReferenceBeats
}

function formatScore(reference: readonly number[], detected: readonly number[], toleranceSeconds: number) {
  const score = scoreBeats(reference, detected, toleranceSeconds)
  return {
    hits: score.hits,
    referenceCount: score.referenceCount,
    detectedCount: score.detectedCount,
    recall: Math.round(score.recall * 10000) / 10000,
    precision: Math.round(score.precision * 10000) / 10000,
    f1: Math.round(score.f1 * 10000) / 10000,
    medianAbsErrorMs: score.medianAbsErrorSeconds === null
      ? null
      : Math.round(score.medianAbsErrorSeconds * 10000) / 10,
  }
}

const directory = await mkdtemp(join(tmpdir(), 'videobook-song-benchmark-'))
try {
  const songArg = process.argv[2]
  const stemsArg = process.argv[3]
  const refArg = process.argv[4]

  let mixPath: string
  let drumsPath: string | null = null
  let reference: ReferenceBeats | null = null
  let inputLabel: string

  if (songArg) {
    mixPath = songArg
    inputLabel = songArg
    if (stemsArg && stemsArg !== '-') {
      drumsPath = await findDrumsStem(stemsArg)
    }
    if (refArg) {
      reference = await readReferenceBeats(refArg)
    }
  } else {
    const song = makeTestSong({ duration: 40.0, bpm0: 120.0, bpm1: 124.0, phase: 1, dropAt: 20.0 })
    mixPath = join(directory, 'song.wav')
    drumsPath = join(directory, 'drums.wav')
    await writeFile(mixPath, encodeFloat32Wav(song.mix, song.sampleRate))
    await writeFile(drumsPath, encodeFloat32Wav(song.stems.drums, song.sampleRate))
    reference = {
      beats: song.beats,
      downbeats: song.downbeats,
      downbeat_phase: song.phase,
      bpm: 122,
      tempo_start: 120,
      tempo_end: 124,
    }
    inputLabel = '40s synthetic ramp (120->124 BPM)'
  }

  let lag = 0
  let last = performance.now()
  const timer = setInterval(() => {
    const now = performance.now()
    lag = Math.max(lag, now - last - 20)
    last = now
  }, 20)
  const start = performance.now()
  try {
    const result = await runBeatMapWorker(
      { kind: 'files', mixPath, drumsPath },
      new AbortController().signal,
    )
    const elapsedSeconds = Math.round(((performance.now() - start) / 1000) * 1000) / 1000
    const comparison = reference && reference.beats
      ? {
          within10ms: formatScore(reference.beats, result.beats, 0.01),
          within30ms: formatScore(reference.beats, result.beats, 0.03),
          barPhase: {
            actual: result.downbeat_phase,
            reference: reference.downbeat_phase ?? null,
            match: reference.downbeat_phase !== undefined
              ? result.downbeat_phase === reference.downbeat_phase
              : null,
          },
          tempo: {
            actual: result.bpm,
            actualStart: result.tempo_start,
            actualEnd: result.tempo_end,
            reference: reference.bpm ?? null,
            referenceStart: reference.tempo_start ?? null,
            referenceEnd: reference.tempo_end ?? null,
          },
        }
      : null

    process.stdout.write(`${JSON.stringify({
      platform: process.platform,
      architecture: process.arch,
      cpu: cpus()[0]?.model,
      node: process.version,
      input: inputLabel,
      drumsStem: drumsPath,
      seconds: elapsedSeconds,
      parentMaxLagMs: Math.round(lag * 10) / 10,
      summary: {
        duration: result.duration,
        beats: result.beats.length,
        downbeats: result.downbeats.length,
        bpm: result.bpm,
        tempoStart: result.tempo_start,
        tempoEnd: result.tempo_end,
        downbeatPhase: result.downbeat_phase,
        downbeatVoteShare: result.downbeat_votes.kick.share,
        snappedShare: result.snapped_share,
        lowConfidence: result.low_confidence,
        stems: result.stems,
      },
      comparison,
    }, null, 2)}\n`)
  } finally {
    clearInterval(timer)
  }
} finally {
  await rm(directory, { recursive: true, force: true })
}
