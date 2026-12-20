import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { cpus, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { decodeMonoSamples } from '../server/src/audio-samples.js'
import type { SongSection } from '../server/src/song/beat-map.js'
import { downsampleMono, envelope24 } from '../server/src/song/dsp.js'
import type { HitsAudio } from '../server/src/song/hits.js'
import { analyseHits, HITS_SAMPLE_RATE } from '../server/src/song/hits.js'
import type { SongWord } from '../server/src/song/lyric-sheet.js'
import { parseBlocks } from '../server/src/song/lyric-sheet.js'
import { runBeatMapWorker } from '../server/src/song/run-worker.js'
import { scoreBeats } from '../server/src/song/score.js'
import { buildSections } from '../server/src/song/sections.js'
import { makeTestSong } from '../server/src/song/test-song.js'

interface ReferenceBeats {
  beats?: number[]
  downbeats?: number[]
  downbeat_phase?: number
  bpm?: number
  tempo_start?: number
  tempo_end?: number
  sections?: SongSection[]
}

interface ReferenceHits {
  kick?: number[]
  snare?: number[]
  hat?: number[]
}

interface SongStems {
  mix44: Float32Array
  vocals44: Float32Array
  hits: HitsAudio
}

interface LyricsInput {
  sheet: string
  words: SongWord[]
}

const SECTION_SAMPLE_RATE = 44100
const MAX_SECONDS = 1200
const STEM_NAMES = ['drums', 'other', 'vocals', 'bass'] as const
const SYNTHETIC_PHRASES: Array<[number, number]> = [[4, 7], [12, 15.5], [24, 27], [32, 35]]
const SYNTHETIC_SHEET = '[Verse 1]\nwe were young and free\n[Chorus]\nhold on to the night\n[Verse 2]\nnow the streets are cold\n[Chorus]\nhold on to the night'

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

async function findStem(stemsDir: string, stem: string): Promise<string | null> {
  const candidates = ['wav', 'flac', 'mp3', 'm4a', 'ogg'].map((extension) => `${stem}.${extension}`)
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

async function referenceDirectory(refArg: string): Promise<string> {
  const info = await stat(refArg)
  return info.isDirectory() ? refArg : dirname(refArg)
}

async function readReferenceBeats(refArg: string): Promise<ReferenceBeats> {
  const info = await stat(refArg)
  const path = info.isDirectory() ? join(refArg, 'beats.json') : refArg
  return JSON.parse(await readFile(path, 'utf8')) as ReferenceBeats
}

async function readOptionalJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return null
  }
}

async function decodeAt(path: string | null, sampleRate: number, length: number): Promise<Float32Array> {
  if (!path) return new Float32Array(length)
  return decodeMonoSamples(path, { sampleRate, maxSeconds: MAX_SECONDS })
}

async function decodeStems(mixPath: string, stemsDir: string | null): Promise<SongStems> {
  const mix = await decodeMonoSamples(mixPath, { sampleRate: HITS_SAMPLE_RATE, maxSeconds: MAX_SECONDS })
  const mix44 = await decodeMonoSamples(mixPath, { sampleRate: SECTION_SAMPLE_RATE, maxSeconds: MAX_SECONDS })
  const paths = Object.fromEntries(await Promise.all(STEM_NAMES.map(async (name) => [name, stemsDir ? await findStem(stemsDir, name) : null] as const)))
  const [drums, other, vocals, bass] = await Promise.all(STEM_NAMES.map((name) => decodeAt(paths[name] ?? null, HITS_SAMPLE_RATE, mix.length)))
  const vocals44 = await decodeAt(paths.vocals ?? null, SECTION_SAMPLE_RATE, mix44.length)
  return { mix44, vocals44, hits: { drums: drums!, other: other!, vocals: vocals!, bass: bass!, mix } }
}

function syntheticWords(): SongWord[] {
  return SYNTHETIC_PHRASES.flatMap(([p0, p1], line) => Array.from({ length: 5 }, (_, j) => {
    const step = (p1 - p0) / 5
    return { i: line * 5 + j, w: `w${j}`, line, t0: p0 + j * step, t1: p0 + (j + 1) * step - 0.05, conf: 0.9, src: 'fa' as const }
  }))
}

async function readLyrics(lyricsArg: string | undefined, refDir: string | null): Promise<LyricsInput | null> {
  if (!lyricsArg || !refDir) return null
  const words = await readOptionalJson<{ words?: SongWord[] }>(join(refDir, 'words.json'))
  return { sheet: await readFile(lyricsArg, 'utf8'), words: words?.words ?? [] }
}

function hitCounts(hits: ReferenceHits) {
  return { kick: hits.kick?.length ?? null, snare: hits.snare?.length ?? null, hat: hits.hat?.length ?? null }
}

function sectionRows(sections: readonly SongSection[] | undefined) {
  return sections?.map((s) => ({ name: s.name, t0: s.t0, t1: s.t1, bar0: s.bar0, source: s.source, unconfirmed: s.unconfirmed ?? false })) ?? null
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
  let referenceHits: ReferenceHits | null = null
  let stems: SongStems
  let lyrics: LyricsInput | null
  let inputLabel: string

  if (songArg) {
    mixPath = songArg
    inputLabel = songArg
    const stemsDir = stemsArg && stemsArg !== '-' ? stemsArg : null
    if (stemsDir) {
      drumsPath = await findStem(stemsDir, 'drums')
    }
    const refDir = refArg ? await referenceDirectory(refArg) : null
    if (refArg && refDir) {
      reference = await readReferenceBeats(refArg)
      referenceHits = await readOptionalJson<ReferenceHits>(join(refDir, 'hits.json'))
    }
    stems = await decodeStems(mixPath, stemsDir)
    lyrics = await readLyrics(process.argv[5], refDir)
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
    referenceHits = { kick: song.kicks, snare: song.snares, hat: song.hats }
    const down = (samples: Float32Array) => downsampleMono(samples, song.sampleRate, HITS_SAMPLE_RATE)
    stems = {
      mix44: song.mix,
      vocals44: song.stems.vocals,
      hits: { drums: down(song.stems.drums), other: down(song.stems.other), vocals: down(song.stems.vocals), bass: down(song.stems.bass), mix: down(song.mix) },
    }
    lyrics = { sheet: SYNTHETIC_SHEET, words: syntheticWords() }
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
    const hitsStart = performance.now()
    const hits = analyseHits(stems.hits, result.beats, result.downbeats)
    const hitsSeconds = Math.round(((performance.now() - hitsStart) / 1000) * 1000) / 1000
    const sections = buildSections({
      blocks: lyrics ? parseBlocks(lyrics.sheet) : [],
      words: lyrics?.words ?? [],
      beats: result.beats,
      downbeats: result.downbeats,
      duration: result.duration,
      mixEnvelope: envelope24(stems.mix44, SECTION_SAMPLE_RATE, result.duration),
      vocalsEnvelope: envelope24(stems.vocals44, SECTION_SAMPLE_RATE, result.duration),
    })
    const hitsComparison = referenceHits
      ? Object.fromEntries((['kick', 'snare', 'hat'] as const).map((key) => [
          key,
          referenceHits?.[key] ? formatScore(referenceHits[key], hits[key], 0.05) : null,
        ]))
      : null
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
      hits: {
        seconds: hitsSeconds,
        counts: hitCounts(hits),
        referenceCounts: referenceHits ? hitCounts(referenceHits) : null,
        within50ms: hitsComparison,
        hits: hits.hits,
        risers: hits.risers,
        fills: hits.fills.length,
        vocalEntries: hits.vocal_entries.length,
        kickClick: hits.kick_click,
      },
      sections: {
        from: sections.from,
        actual: sectionRows(sections.sections),
        reference: sectionRows(reference?.sections),
        notes: sections.notes,
      },
    }, null, 2)}\n`)
  } finally {
    clearInterval(timer)
  }
} finally {
  await rm(directory, { recursive: true, force: true })
}
