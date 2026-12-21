export const TEST_SONG_SAMPLE_RATE = 44100;

export interface TestSongOptions {
  duration?: number;
  bpm0?: number;
  bpm1?: number;
  phase?: number;
  dropAt?: number;
  drumStartSeconds?: number;
  backbeatClaps?: boolean;
  kitLevelBeforeDrop?: number;
  vocalPhrases?: ReadonlyArray<readonly [number, number]>;
  seed?: number;
}

export interface TestSongStems {
  drums: Float32Array;
  bass: Float32Array;
  other: Float32Array;
  vocals: Float32Array;
}

export interface TestSongResult {
  sampleRate: number;
  duration: number;
  stems: TestSongStems;
  mix: Float32Array;
  beats: number[];
  downbeats: number[];
  kicks: number[];
  snares: number[];
  hats: number[];
  phase: number;
  dropAt: number;
  syllables: Array<[number, number]>;
}

interface RandomGenerator {
  standardNormal: () => number;
}

function createRng(seed: number): RandomGenerator {
  let state = seed >>> 0;
  let spare: number | null = null;
  const nextUniform = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    standardNormal: (): number => {
      if (spare !== null) {
        const val = spare;
        spare = null;
        return val;
      }
      let u1 = nextUniform();
      while (u1 <= 1e-12) u1 = nextUniform();
      const u2 = nextUniform();
      const r = Math.sqrt(-2.0 * Math.log(u1));
      const theta = 2.0 * Math.PI * u2;
      spare = r * Math.sin(theta);
      return r * Math.cos(theta);
    },
  };
}

export function beatTimes(
  duration: number,
  bpm0: number,
  bpm1: number,
  tStart = 0.5,
): number[] {
  const times: number[] = [tStart];
  while (true) {
    const last = times[times.length - 1]!;
    const bpm = bpm0 + (bpm1 - bpm0) * Math.min(1.0, last / duration);
    const next = last + 60.0 / bpm;
    if (next > duration - 0.4) break;
    times.push(next);
  }
  return times;
}

function addSignal(target: Float32Array, timeSeconds: number, signal: Float32Array): void {
  const start = Math.round(timeSeconds * TEST_SONG_SAMPLE_RATE);
  if (start < 0 || start >= target.length) return;
  const count = Math.min(signal.length, target.length - start);
  for (let i = 0; i < count; i += 1) {
    target[start + i] = target[start + i]! + signal[i]!;
  }
}

function synthesizeKick(amp: number): Float32Array {
  const sr = TEST_SONG_SAMPLE_RATE;
  const n = Math.trunc(0.12 * sr);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i += 1) {
    const tt = i / sr;
    const freq = 50 + 90 * Math.exp(-tt * 35);
    phase += (2 * Math.PI * freq) / sr;
    out[i] = amp * Math.sin(phase) * Math.exp(-tt * 22);
  }
  return out;
}

function synthesizeNoiseBurst(
  amp: number,
  dur: number,
  rng: RandomGenerator,
  highpass = 1,
): Float32Array {
  const sr = TEST_SONG_SAMPLE_RATE;
  const n = Math.trunc(dur * sr);
  let buf = new Float64Array(n + highpass);
  for (let i = 0; i < buf.length; i += 1) {
    buf[i] = rng.standardNormal();
  }
  for (let pass = 0; pass < highpass; pass += 1) {
    const next = new Float64Array(buf.length - 1);
    for (let i = 0; i < next.length; i += 1) {
      next[i] = buf[i + 1]! - buf[i]!;
    }
    buf = next;
  }
  let peak = 0;
  for (let i = 0; i < n; i += 1) {
    const a = Math.abs(buf[i]!);
    if (a > peak) peak = a;
  }
  const norm = amp / (peak + 1e-9);
  const decay = 6.0 / dur;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const tt = i / sr;
    out[i] = buf[i]! * norm * Math.exp(-tt * decay);
  }
  return out;
}

function synthesizeTone(dur: number, f0: number, amp: number, vib = 0): Float32Array {
  const sr = TEST_SONG_SAMPLE_RATE;
  const n = Math.trunc(dur * sr);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i += 1) {
    const tt = i / sr;
    const freq = f0 * (1 + vib * Math.sin(2 * Math.PI * 5 * tt));
    phase += (2 * Math.PI * freq) / sr;
    const harmonic = Math.sin(phase)
      + Math.sin(2 * phase) / 2
      + Math.sin(3 * phase) / 3
      + Math.sin(4 * phase) / 4;
    const attack = Math.min(1, tt / 0.02);
    const release = Math.min(1, (dur - tt) / 0.03);
    out[i] = amp * harmonic * attack * release;
  }
  return out;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function makeTestSong(options: TestSongOptions = {}): TestSongResult {
  const sr = TEST_SONG_SAMPLE_RATE;
  const duration = options.duration ?? 40.0;
  const bpm0 = options.bpm0 ?? 120.0;
  const bpm1 = options.bpm1 ?? 124.0;
  const phase = ((Math.trunc(options.phase ?? 1) % 4) + 4) % 4;
  const drumStartSeconds = options.drumStartSeconds ?? 0;
  const backbeatClaps = options.backbeatClaps ?? false;
  const kitLevelBeforeDrop = options.kitLevelBeforeDrop ?? 0.4;
  const seed = options.seed ?? 7;

  const rng = createRng(seed);
  const n = Math.trunc(duration * sr);
  const drums = new Float32Array(n);
  const bass = new Float32Array(n);
  const other = new Float32Array(n);
  const vocals = new Float32Array(n);

  const beats = beatTimes(duration, bpm0, bpm1);
  const downbeats = beats.filter((_, i) => (((i - phase) % 4) + 4) % 4 === 0);
  const requestedDrop = options.dropAt ?? Math.min(20.0, duration * 0.5);
  let dropAt = requestedDrop;
  if (downbeats.length > 0) {
    let bestDist = Infinity;
    for (const d of downbeats) {
      const dist = Math.abs(d - requestedDrop);
      if (dist < bestDist) {
        bestDist = dist;
        dropAt = d;
      }
    }
  }

  const kicks: number[] = [];
  const snares: number[] = [];
  const hats: number[] = [];

  for (let i = 0; i < beats.length; i += 1) {
    const b = beats[i]!;
    const lvl = b < dropAt ? kitLevelBeforeDrop : 1.0;
    const beatInBar = (((i - phase) % 4) + 4) % 4;
    const isDownbeat = beatInBar === 0;
    if (b >= drumStartSeconds) {
      addSignal(drums, b, synthesizeKick(lvl * (isDownbeat ? 1.0 : 0.6)));
      kicks.push(b);
      if (beatInBar === 1 || beatInBar === 3) {
        const snareAmp = backbeatClaps ? lvl * 0.95 : lvl * 0.35;
        const snareHp = backbeatClaps ? 3 : 1;
        addSignal(drums, b + 0.002, synthesizeNoiseBurst(snareAmp, 0.12, rng, snareHp));
        snares.push(b + 0.002);
      }
      if (i + 1 < beats.length) {
        const hatTime = (b + beats[i + 1]!) * 0.5;
        if (hatTime >= drumStartSeconds) {
          addSignal(drums, hatTime, synthesizeNoiseBurst(lvl * 0.12, 0.03, rng, 3));
          hats.push(hatTime);
        }
      }
    }
    if (b >= dropAt) {
      addSignal(bass, b, synthesizeTone(0.25, 55.0, 0.5));
    }
  }

  const twoPi = 2 * Math.PI;
  const f1 = twoPi * 220.0;
  const f2 = twoPi * 277.2;
  const f3 = twoPi * 329.6;
  const riserStart = dropAt - 3.0;
  for (let i = 0; i < n; i += 1) {
    const tt = i / sr;
    const pad = (Math.sin(f1 * tt) + Math.sin(f2 * tt) + Math.sin(f3 * tt)) / 3.0;
    const gain = tt < riserStart
      ? 0.06
      : tt < dropAt
        ? 0.06 + (0.3 * (tt - riserStart)) / 3.0
        : 0.25;
    other[i] = other[i]! + pad * gain;
  }

  const defaultPhrases: ReadonlyArray<readonly [number, number]> = [
    [4.0, 7.0],
    [12.0, 15.5],
    [24.0, 27.0],
    [32.0, 35.0],
  ];
  const phrases = options.vocalPhrases ?? defaultPhrases;
  const syllables: Array<[number, number]> = [];
  for (const [p0, p1] of phrases) {
    if (p0 >= duration) continue;
    const clampedEnd = Math.min(p1, duration);
    let t = p0;
    let k = 0;
    while (t + 0.25 <= clampedEnd) {
      const d = 0.22 + 0.08 * (k % 3);
      const seg = synthesizeTone(d, 196.0 * (1 + 0.12 * (k % 4)), 0.3, 0.01);
      addSignal(vocals, t, seg);
      syllables.push([round3(t), round3(t + d)]);
      t += d + 0.08;
      k += 1;
    }
  }

  const mix = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i += 1) {
    const v = drums[i]! + bass[i]! + other[i]! + vocals[i]!;
    mix[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  if (peak > 0.95) {
    const scale = 0.95 / peak;
    for (let i = 0; i < n; i += 1) {
      drums[i] = drums[i]! * scale;
      bass[i] = bass[i]! * scale;
      other[i] = other[i]! * scale;
      vocals[i] = vocals[i]! * scale;
      mix[i] = mix[i]! * scale;
    }
  }

  return {
    sampleRate: sr,
    duration,
    stems: { drums, bass, other, vocals },
    mix,
    beats,
    downbeats,
    kicks,
    snares,
    hats,
    phase,
    dropAt,
    syllables,
  };
}

export function encodeTestWav(samples: Float32Array, sampleRate: number = TEST_SONG_SAMPLE_RATE): Buffer {
  const dataBytes = samples.length * 4;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(3, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 4, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(32, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i += 1) buffer.writeFloatLE(samples[i]!, 44 + i * 4);
  return buffer;
}
