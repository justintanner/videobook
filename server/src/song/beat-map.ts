import { downsampleMono, lowpassBiquad, percentile } from "./dsp.js";
import {
  estimateTempo,
  melOnsetEnvelopePair,
  ONSET_HOP_LENGTH,
  ONSET_SAMPLE_RATE,
} from "./onset-envelope.js";

export const MIX_SAMPLE_RATE = ONSET_SAMPLE_RATE;
export const DRUM_SAMPLE_RATE = 11025;
export const DRUM_HOP = 64;

export interface BeatMapAudio {
  mix: Float32Array;
  drums?: Float32Array | null;
  mixSampleRate?: number;
  drumSampleRate?: number;
}

export interface BeatMapConfig {
  bpmHint?: number;
  tempoRange?: readonly [number, number];
  downbeatPhase?: number;
  beatgrid?: "variable" | "analysis";
  beatPad0?: boolean;
}

export interface CombSearchResult {
  score: number;
  period: number;
  offset: number;
}

export interface DrumFeaturesResult {
  flux: Float64Array;
  kick: Float64Array;
  frameRate: number;
}

export interface FitWindowResult {
  score: number;
  bpm: number;
  phase: number;
}

export interface TempoPoint {
  t: number;
  bpm: number;
}

export interface TempoFitPoint {
  t: number;
  bpm: number;
  score: number;
  used: boolean;
}

export interface VariableBeatsResult {
  beats: number[];
  snapped: boolean[];
  tempoAt: (t: number) => number;
  tempoCurve: Float64Array;
  duration: number;
  fits: TempoFitPoint[];
}

export interface DownbeatVoteResult {
  phase: number;
  blocks: number[];
  share: number;
}

export interface SongSection {
  name: string;
  t0: number;
  t1: number;
  energy: number;
  vocals: number;
  bar0: number;
  bar1: number;
  source: "lyrics-tag" | "set" | "heuristic";
  unconfirmed?: boolean;
  tag?: string;
  lines?: [number, number];
}

export interface TempoRescoreResult {
  bpm: number;
  baseBpm: number;
  multiplier: number;
  score: number;
  baseScore: number;
}

export interface BeatMapResult {
  duration: number;
  beats: number[];
  downbeats: number[];
  tempo: TempoPoint[];
  sections: SongSection[];
  source: "beatmap-v1";
  bpm: number;
  offset: number;
  tempo_start: number;
  tempo_end: number;
  downbeat_phase: number;
  downbeat_vote: number;
  downbeat_method: "kick" | "manual";
  downbeat_votes: {
    kick: DownbeatVoteResult;
  };
  phase_blocks: number[];
  tempo_range: [number, number];
  tempo_fits: TempoFitPoint[];
  global: {
    bpm: number;
    offset: number;
    hint: number;
    downbeat_phase: number;
  };
  rms24: number[];
  stems: "stems" | "mix";
  snapped_share: number;
  low_confidence: boolean;
  notes: string[];
}

interface GlobalGridInternal {
  bpm: number;
  offset: number;
  period: number;
  hint: number;
  score: number;
  beats: number[];
  downbeats: number[];
  downbeatPhase: number;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function isUniformGrid(times: ArrayLike<number>): boolean {
  const n = times.length;
  if (n < 2) return true;
  const dt = times[1]! - times[0]!;
  if (dt <= 0) return false;
  const tol = dt * 1e-6 + 1e-12;
  const checkStep = Math.max(1, Math.floor(n / 16));
  for (let i = 1; i < n; i += checkStep) {
    const expected = times[0]! + i * dt;
    if (Math.abs(times[i]! - expected) > tol) return false;
  }
  return Math.abs(times[n - 1]! - (times[0]! + (n - 1) * dt)) <= tol * n;
}

function interpNonUniform(t: number, xs: ArrayLike<number>, ys: ArrayLike<number>): number {
  const n = xs.length;
  if (n === 0) return 0;
  if (t <= xs[0]!) return ys[0]!;
  if (t >= xs[n - 1]!) return ys[n - 1]!;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (xs[mid]! <= t) lo = mid;
    else hi = mid;
  }
  const dx = xs[hi]! - xs[lo]!;
  if (dx <= 0) return ys[lo]!;
  const frac = (t - xs[lo]!) / dx;
  return ys[lo]! + frac * (ys[hi]! - ys[lo]!);
}

export function combSearch(
  oenv: ArrayLike<number>,
  ot: ArrayLike<number>,
  dur: number,
  hint: number,
): CombSearchResult {
  let bestScore = -1.0;
  let bestPeriod = 60.0 / hint;
  let bestOffset = 0.0;
  const nEnv = oenv.length;
  if (nEnv === 0 || dur <= 0 || hint <= 0) {
    return { score: bestScore, period: bestPeriod, offset: bestOffset };
  }
  const uniform = isUniformGrid(ot);
  const t0 = ot[0]!;
  const invDt = nEnv >= 2 && uniform ? 1.0 / (ot[1]! - t0) : 0;
  const lastIdx = nEnv - 1;
  const bpmLo = hint * 0.92;
  const bpmHi = hint * 1.08;
  const bpmStep = 0.01;
  const bpmCount = Math.max(1, Math.ceil((bpmHi - bpmLo) / bpmStep));
  const offStep = 0.005;

  for (let bi = 0; bi < bpmCount; bi += 1) {
    const bpm = bpmLo + bi * bpmStep;
    if (bpm >= bpmHi) break;
    const per = 60.0 / bpm;
    const offCount = Math.max(1, Math.ceil(per / offStep));
    const fStep = per * invDt;
    for (let oi = 0; oi < offCount; oi += 1) {
      const off = oi * offStep;
      if (off >= per) break;
      let sum = 0;
      let count = 0;
      if (uniform && nEnv >= 2) {
        let f = (off - t0) * invDt;
        for (let t = off; t < dur; t += per) {
          let val: number;
          if (f <= 0) {
            val = oenv[0]!;
          } else {
            const idx = f | 0;
            if (idx >= lastIdx) {
              val = oenv[lastIdx]!;
            } else {
              val = oenv[idx]! + (f - idx) * (oenv[idx + 1]! - oenv[idx]!);
            }
          }
          sum += val;
          count += 1;
          f += fStep;
        }
      } else {
        for (let k = 0; ; k += 1) {
          const t = off + k * per;
          if (t >= dur) break;
          sum += interpNonUniform(t, ot, oenv);
          count += 1;
        }
      }
      const mean = count > 0 ? sum / count : 0;
      if (mean > bestScore) {
        bestScore = mean;
        bestPeriod = per;
        bestOffset = off;
      }
    }
  }
  return { score: bestScore, period: bestPeriod, offset: bestOffset };
}

export function windowMax(
  env: ArrayLike<number>,
  times: ArrayLike<number>,
  fr: number,
  pre = 0.01,
  post = 0.05,
): Float64Array {
  const n = env.length;
  const out = new Float64Array(times.length);
  for (let j = 0; j < times.length; j += 1) {
    const t = times[j]!;
    const a = Math.max(0, Math.round((t - pre) * fr));
    const b = Math.min(n, Math.round((t + post) * fr) + 1);
    if (b <= a) {
      out[j] = 0;
      continue;
    }
    let m = env[a]!;
    for (let i = a + 1; i < b; i += 1) {
      const v = env[i]!;
      if (v > m) m = v;
    }
    out[j] = m;
  }
  return out;
}

function buildGlobalGrid(
  oenv: Float64Array,
  ot: Float64Array,
  oenvLow: Float64Array,
  sampleRate: number,
  dur: number,
  hintInput?: number,
): GlobalGridInternal {
  const hint = hintInput !== undefined && hintInput > 0
    ? hintInput
    : estimateTempo(oenv, { sampleRate, hopLength: ONSET_HOP_LENGTH });
  const comb = combSearch(oenv, ot, dur, hint);
  const beats: number[] = [];
  for (let k = 0; ; k += 1) {
    const t = comb.offset + k * comb.period;
    if (t >= dur) break;
    beats.push(t);
  }
  const hopFr = sampleRate / ONSET_HOP_LENGTH;
  let bestPhase = 0;
  let bestEnergy = -Infinity;
  for (let phase = 0; phase < 4; phase += 1) {
    const phaseTimes: number[] = [];
    for (let i = phase; i < beats.length; i += 4) {
      phaseTimes.push(beats[i]!);
    }
    const vals = windowMax(oenvLow, phaseTimes, hopFr);
    let energy = 0;
    for (let i = 0; i < vals.length; i += 1) {
      energy += vals[i]!;
    }
    if (energy > bestEnergy) {
      bestEnergy = energy;
      bestPhase = phase;
    }
  }
  const downbeats: number[] = [];
  for (let i = bestPhase; i < beats.length; i += 4) {
    downbeats.push(beats[i]!);
  }
  return {
    bpm: roundTo(60.0 / comb.period, 4),
    offset: roundTo(comb.offset, 4),
    period: comb.period,
    hint: roundTo(hint, 2),
    score: comb.score,
    beats,
    downbeats,
    downbeatPhase: bestPhase,
  };
}

export function drumFeatures(
  drumSamples: ArrayLike<number>,
  sampleRate = DRUM_SAMPLE_RATE,
): DrumFeaturesResult {
  const hop = DRUM_HOP;
  const frameRate = sampleRate / hop;
  const n = Math.floor(drumSamples.length / hop);
  if (n < 4) {
    throw new Error("The drum signal is empty or too short to analyse");
  }
  const energy = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    let sumSq = 0;
    const base = i * hop;
    for (let j = 0; j < hop; j += 1) {
      const s = drumSamples[base + j]!;
      sumSq += s * s;
    }
    energy[i] = Math.log1p(sumSq * 1e3);
  }
  const flux = new Float64Array(n - 1);
  let fluxSum = 0;
  for (let i = 0; i < n - 1; i += 1) {
    const d = energy[i + 1]! - energy[i]!;
    const v = d > 0 ? d : 0;
    flux[i] = v;
    fluxSum += v;
  }
  const fluxMean = fluxSum / flux.length;
  for (let i = 0; i < flux.length; i += 1) {
    flux[i] = flux[i]! - fluxMean;
  }
  const lowpassed = lowpassBiquad(drumSamples, sampleRate, 150);
  const kick = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    let sumSq = 0;
    const base = i * hop;
    for (let j = 0; j < hop; j += 1) {
      const s = lowpassed[base + j]!;
      sumSq += s * s;
    }
    kick[i] = sumSq;
  }
  return { flux, kick, frameRate };
}

function fitWindowWithSteps(
  flux: ArrayLike<number>,
  fr: number,
  a: number,
  lo: number,
  hi: number,
  windowSeconds: number,
  bpmStep: number,
  offStep: number,
): FitWindowResult {
  const startIdx = Math.max(0, Math.trunc(a * fr));
  const endIdx = Math.min(flux.length, Math.trunc((a + windowSeconds) * fr));
  const segLen = endIdx - startIdx;
  let bestScore = 0.0;
  let bestBpm = (lo + hi) * 0.5;
  let bestPhase = a;
  if (segLen <= 0 || lo >= hi) {
    return { score: bestScore, bpm: bestBpm, phase: bestPhase };
  }
  const bpmCount = Math.max(1, Math.ceil((hi - lo) / bpmStep));
  for (let bi = 0; bi < bpmCount; bi += 1) {
    const bpm = lo + bi * bpmStep;
    if (bpm >= hi) break;
    const per = 60.0 / bpm;
    const offCount = Math.max(1, Math.ceil(per / offStep));
    for (let oi = 0; oi < offCount; oi += 1) {
      const off = oi * offStep;
      if (off >= per) break;
      let sum = 0;
      let cnt = 0;
      for (let k = 0; ; k += 1) {
        const tt = off + k * per;
        if (tt >= windowSeconds) break;
        const idx = Math.trunc(tt * fr);
        if (idx >= segLen) break;
        sum += flux[startIdx + idx]!;
        cnt += 1;
      }
      if (cnt > 0) {
        const val = sum / cnt;
        if (val > bestScore) {
          bestScore = val;
          bestBpm = bpm;
          bestPhase = a + off;
        }
      }
    }
  }
  return { score: bestScore, bpm: bestBpm, phase: bestPhase };
}

export function fitWindow(
  flux: ArrayLike<number>,
  fr: number,
  a: number,
  lo: number,
  hi: number,
  windowSeconds = 20.0,
): FitWindowResult {
  return fitWindowWithSteps(flux, fr, a, lo, hi, windowSeconds, 0.05, 0.004);
}

export function variableBeats(
  flux: ArrayLike<number>,
  fr: number,
  lo: number,
  hi: number,
): VariableBeatsResult | null {
  const duration = flux.length / fr;
  const rawPts: Array<{ t: number; score: number; bpm: number; phase: number }> = [];
  for (let wi = 0; ; wi += 1) {
    const a = wi * 5.0;
    if (a >= duration - 20.0) break;
    const fit = fitWindow(flux, fr, a, lo, hi, 20.0);
    rawPts.push({ t: a + 10.0, score: fit.score, bpm: fit.bpm, phase: fit.phase });
  }
  if (rawPts.length < 2) return null;

  const scores = rawPts.map((p) => p.score);
  const scoreCutoff = percentile(scores, 20);
  let good = rawPts.map((p) => p.score > scoreCutoff);
  if (!good.some(Boolean)) {
    good = rawPts.map(() => true);
  }
  const tcGood: number[] = [];
  const bcGood: number[] = [];
  for (let i = 0; i < rawPts.length; i += 1) {
    if (good[i]) {
      tcGood.push(rawPts[i]!.t);
      bcGood.push(rawPts[i]!.bpm);
    }
  }

  const gridCount = Math.max(1, Math.ceil(duration / 0.5));
  const g05 = new Float64Array(gridCount);
  const rawCurve = new Float64Array(gridCount);
  for (let i = 0; i < gridCount; i += 1) {
    const t = i * 0.5;
    g05[i] = t;
    rawCurve[i] = interpNonUniform(t, tcGood, bcGood);
  }

  const tempoCurve = new Float64Array(gridCount);
  const lastGrid = gridCount - 1;
  for (let i = 0; i < gridCount; i += 1) {
    let sum = 0;
    for (let k = -10; k <= 10; k += 1) {
      const idx = i + k;
      const clamped = idx < 0 ? 0 : idx > lastGrid ? lastGrid : idx;
      sum += rawCurve[clamped]!;
    }
    tempoCurve[i] = sum / 21.0;
  }

  const tempoAt = (t: number): number => {
    if (gridCount === 1 || t <= 0) return tempoCurve[0]!;
    const pos = t * 2.0;
    const idx = Math.floor(pos);
    if (idx >= lastGrid) return tempoCurve[lastGrid]!;
    const frac = pos - idx;
    return tempoCurve[idx]! + frac * (tempoCurve[idx + 1]! - tempoCurve[idx]!);
  };

  let fmax = -Infinity;
  for (let i = 0; i < flux.length; i += 1) {
    const v = flux[i]!;
    if (v > fmax) fmax = v;
  }

  const snap = (t: number): { t: number; snapped: boolean } => {
    const i0 = Math.max(0, Math.trunc((t - 0.03) * fr));
    const i1 = Math.min(flux.length, Math.trunc((t + 0.03) * fr) + 1);
    if (i1 > i0 && fmax > 0) {
      let bestIdx = i0;
      let bestVal = flux[i0]!;
      for (let i = i0 + 1; i < i1; i += 1) {
        const v = flux[i]!;
        if (v > bestVal) {
          bestVal = v;
          bestIdx = i;
        }
      }
      if (bestVal > 0.15 * fmax) {
        return { t: bestIdx / fr, snapped: true };
      }
    }
    return { t, snapped: false };
  };

  const p1 = rawPts[1]!.phase;
  const per0 = 60.0 / tempoAt(0);
  const start = p1 - Math.floor(p1 / per0) * per0;
  let beats: number[] = [start];
  let snapped: boolean[] = [false];
  while (beats[beats.length - 1]! < duration - 0.2) {
    const prev = beats[beats.length - 1]!;
    const next = snap(prev + 60.0 / tempoAt(prev));
    beats.push(next.t);
    snapped.push(next.snapped);
  }

  let lock = -1;
  for (let i = 0; i <= beats.length - 4; i += 1) {
    if (snapped[i] && snapped[i + 1] && snapped[i + 2] && snapped[i + 3]) {
      lock = i;
      break;
    }
  }
  if (lock > 0 && !snapped.slice(0, lock).every(Boolean)) {
    const head: number[] = [];
    const headSnapped: boolean[] = [];
    let hits = 0;
    let t = beats[lock]!;
    while (t - 60.0 / tempoAt(t) >= 0) {
      const res = snap(t - 60.0 / tempoAt(t));
      t = res.t;
      head.push(t);
      headSnapped.push(res.snapped);
      if (res.snapped) hits += 1;
    }
    if (head.length > 0 && hits >= 0.5 * head.length) {
      head.reverse();
      headSnapped.reverse();
      beats = [...head, ...beats.slice(lock)];
      snapped = [...headSnapped, ...snapped.slice(lock)];
    }
  }

  const fits: TempoFitPoint[] = rawPts.map((p, index) => ({
    t: roundTo(p.t, 2),
    bpm: roundTo(p.bpm, 2),
    score: roundTo(p.score, 4),
    used: good[index]!,
  }));

  return { beats, snapped, tempoAt, tempoCurve, duration, fits };
}

export function downbeatVote(
  beats: ArrayLike<number>,
  kick: ArrayLike<number>,
  fr: number,
): DownbeatVoteResult {
  const kb = windowMax(kick, beats, fr);
  const blocks: number[] = [];
  for (let b = 0; b < beats.length; b += 32) {
    const end = Math.min(beats.length, b + 32);
    let bestP = 0;
    let bestSum = -Infinity;
    for (let p = 0; p < 4; p += 1) {
      let sum = 0;
      for (let i = b + p; i < end; i += 4) {
        sum += kb[i]!;
      }
      if (sum > bestSum) {
        bestSum = sum;
        bestP = p;
      }
    }
    blocks.push(bestP);
  }
  if (blocks.length === 0) {
    return { phase: 0, blocks: [], share: 0 };
  }
  const counts = [0, 0, 0, 0];
  for (const p of blocks) {
    counts[p] = counts[p]! + 1;
  }
  let bestPhase = 0;
  for (let p = 1; p < 4; p += 1) {
    if (counts[p]! > counts[bestPhase]!) bestPhase = p;
  }
  return {
    phase: bestPhase,
    blocks,
    share: roundTo(counts[bestPhase]! / blocks.length, 3),
  };
}

export function rms24(
  samples: ArrayLike<number>,
  sampleRate: number,
  dur: number,
): number[] {
  const n = Math.ceil(dur * 24);
  const e = new Float64Array(n);
  const hop = sampleRate / 24;
  let maxVal = 0;
  for (let i = 0; i < n; i += 1) {
    const a = Math.trunc(i * hop);
    const b = Math.trunc(Math.min(samples.length, (i + 1) * hop));
    if (b > a) {
      let sumSq = 0;
      for (let j = a; j < b; j += 1) {
        const s = samples[j]!;
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / (b - a));
      e[i] = rms;
      if (rms > maxVal) maxVal = rms;
    }
  }
  const denom = maxVal + 1e-12;
  const out: number[] = new Array(n);
  for (let i = 0; i < n; i += 1) {
    out[i] = roundTo(e[i]! / denom, 4);
  }
  return out;
}

export function rescoreTempoCandidates(
  flux: ArrayLike<number>,
  fr: number,
  baseBpm: number,
): TempoRescoreResult {
  const duration = flux.length / fr;
  const multipliers = [1, 2 / 3, 3 / 4, 4 / 3, 3 / 2];
  const candidates: Array<{ multiplier: number; center: number }> = [];
  for (const multiplier of multipliers) {
    const center = baseBpm * multiplier;
    if (multiplier !== 1 && (center < 80 || center > 180)) continue;
    if (candidates.some((item) => Math.abs(item.center - center) < 0.5)) continue;
    candidates.push({ multiplier, center });
  }

  const windowStarts: number[] = [];
  const winLen = duration >= 25 ? 20.0 : duration;
  if (duration >= 25) {
    const allStarts: number[] = [];
    for (let wi = 0; ; wi += 1) {
      const a = wi * 5.0;
      if (a >= duration - 20.0) break;
      allStarts.push(a);
    }
    if (allStarts.length <= 5) {
      windowStarts.push(...allStarts);
    } else {
      for (let i = 0; i < 5; i += 1) {
        const idx = Math.round((i * (allStarts.length - 1)) / 4);
        windowStarts.push(allStarts[idx]!);
      }
    }
  } else {
    windowStarts.push(0);
  }

  let bestScore = -Infinity;
  let bestBpm = baseBpm;
  let bestMultiplier = 1;
  let baseScore = 0;

  for (const candidate of candidates) {
    const lo = candidate.center * 0.96;
    const hi = candidate.center * 1.04;
    const fits = windowStarts.map((a) => fitWindowWithSteps(flux, fr, a, lo, hi, winLen, 0.1, 0.005));
    const scores = fits.map((f) => f.score);
    const cutoff = percentile(scores, 20);
    const kept = fits.filter((f) => f.score > cutoff);
    const used = kept.length > 0 ? kept : fits;
    const meanScore = used.reduce((acc, item) => acc + item.score, 0) / used.length;
    const medianBpm = percentile(used.map((item) => item.bpm), 50);
    if (candidate.multiplier === 1) {
      baseScore = meanScore;
    }
    if (meanScore > bestScore) {
      bestScore = meanScore;
      bestBpm = medianBpm > 0 ? medianBpm : candidate.center;
      bestMultiplier = candidate.multiplier;
    }
  }

  return {
    bpm: roundTo(bestBpm, 4),
    baseBpm: roundTo(baseBpm, 4),
    multiplier: bestMultiplier,
    score: roundTo(bestScore, 4),
    baseScore: roundTo(baseScore, 4),
  };
}

function arrayStd(values: ArrayLike<number>): number {
  const n = values.length;
  if (n === 0) return 0;
  let mean = 0;
  for (let i = 0; i < n; i += 1) mean += values[i]!;
  mean /= n;
  let varSum = 0;
  for (let i = 0; i < n; i += 1) {
    const d = values[i]! - mean;
    varSum += d * d;
  }
  return Math.sqrt(varSum / n);
}

function measureSnapShare(beats: readonly number[], flux: ArrayLike<number>, fr: number): number {
  if (beats.length === 0 || flux.length === 0) return 0;
  let fmax = -Infinity;
  for (let i = 0; i < flux.length; i += 1) {
    const v = flux[i]!;
    if (v > fmax) fmax = v;
  }
  if (fmax <= 0) return 0;
  const threshold = 0.15 * fmax;
  let hits = 0;
  for (const t of beats) {
    const i0 = Math.max(0, Math.trunc((t - 0.03) * fr));
    const i1 = Math.min(flux.length, Math.trunc((t + 0.03) * fr) + 1);
    let maxVal = -Infinity;
    for (let i = i0; i < i1; i += 1) {
      const v = flux[i]!;
      if (v > maxVal) maxVal = v;
    }
    if (maxVal > threshold) hits += 1;
  }
  return hits / beats.length;
}

function checkAudioNotSilent(mix: Float32Array, sampleRate: number): number {
  if (mix.length === 0) {
    throw new Error("Audio is empty; cannot build a beat map");
  }
  const duration = mix.length / sampleRate;
  if (duration < 0.25) {
    throw new Error("Audio is too short to build a beat map");
  }
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < mix.length; i += 1) {
    const s = mix[i]!;
    const a = Math.abs(s);
    if (a > peak) peak = a;
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / mix.length);
  if (peak < 1e-5 || rms < 1e-6) {
    throw new Error("Audio is silent; cannot build a beat map");
  }
  return duration;
}

export function buildBeatMap(
  audio: BeatMapAudio,
  config: BeatMapConfig = {},
): BeatMapResult {
  const mixSampleRate = audio.mixSampleRate ?? MIX_SAMPLE_RATE;
  const drumSampleRate = audio.drumSampleRate ?? DRUM_SAMPLE_RATE;
  const duration = checkAudioNotSilent(audio.mix, mixSampleRate);

  const hasDrums = audio.drums !== undefined && audio.drums !== null;
  const stemsMode: "stems" | "mix" = hasDrums ? "stems" : "mix";
  const drumSignal = hasDrums
    ? audio.drums!
    : downsampleMono(audio.mix, mixSampleRate, drumSampleRate);

  const notes: string[] = [];
  if (!hasDrums) {
    notes.push("no drum stem provided: analysed from mix");
  }

  const pair = melOnsetEnvelopePair(audio.mix, mixSampleRate, 200);
  const explicitHint = config.bpmHint
    ?? (config.tempoRange ? (config.tempoRange[0] + config.tempoRange[1]) * 0.5 : undefined);
  let global = buildGlobalGrid(
    pair.full.envelope,
    pair.full.times,
    pair.low.envelope,
    mixSampleRate,
    duration,
    explicitHint,
  );

  const { flux, kick, frameRate } = drumFeatures(drumSignal, drumSampleRate);

  let tempoSeed = global.bpm;
  if (explicitHint === undefined) {
    const rescored = rescoreTempoCandidates(flux, frameRate, global.bpm);
    if (rescored.multiplier !== 1) {
      tempoSeed = rescored.bpm;
      notes.push(`tempo seed rescored from ${global.bpm} to ${rescored.bpm} BPM (x${roundTo(rescored.multiplier, 3)})`);
      global = buildGlobalGrid(
        pair.full.envelope,
        pair.full.times,
        pair.low.envelope,
        mixSampleRate,
        duration,
        rescored.bpm,
      );
    }
  }

  const lo = config.tempoRange ? config.tempoRange[0] : tempoSeed * 0.96;
  const hi = config.tempoRange ? config.tempoRange[1] : tempoSeed * 1.04;

  const variable = config.beatgrid === "analysis" ? null : variableBeats(flux, frameRate, lo, hi);

  let rawBeats: number[];
  let snappedFlags: boolean[] | null = null;
  let fits: TempoFitPoint[];
  let tempo: TempoPoint[];
  let tempoStart: number;
  let tempoEnd: number;

  if (variable === null) {
    rawBeats = config.beatPad0 ? [0.0, ...global.beats] : [...global.beats];
    if (config.beatgrid !== "analysis") {
      notes.push("song shorter than 25 s: used the global grid");
    }
    fits = [];
    tempo = [{ t: 0.0, bpm: global.bpm }];
    tempoStart = global.bpm;
    tempoEnd = global.bpm;
  } else {
    rawBeats = variable.beats;
    snappedFlags = variable.snapped;
    fits = variable.fits;
    tempo = [];
    for (let i = 0; ; i += 1) {
      const t = i * 5.0;
      if (t >= variable.duration) break;
      tempo.push({ t: roundTo(t, 2), bpm: roundTo(variable.tempoAt(t), 2) });
    }
    const curve = variable.tempoCurve;
    const startIdx = Math.min(2, curve.length - 1);
    const endIdx = Math.max(0, curve.length - 3);
    tempoStart = roundTo(curve[startIdx]!, 2);
    tempoEnd = roundTo(curve[endIdx]!, 2);
  }

  const beats: number[] = [];
  let snappedCount = 0;
  for (let i = 0; i < rawBeats.length; i += 1) {
    const b = rawBeats[i]!;
    if (b <= duration) {
      beats.push(b);
      if (snappedFlags && snappedFlags[i]) snappedCount += 1;
    }
  }

  const snappedShare = snappedFlags
    ? (beats.length > 0 ? snappedCount / beats.length : 0)
    : measureSnapShare(beats, flux, frameRate);

  const kickVote = downbeatVote(beats, kick, frameRate);
  let chosenPhase: number;
  let downbeatMethod: "kick" | "manual";
  if (config.downbeatPhase !== undefined) {
    chosenPhase = ((Math.trunc(config.downbeatPhase) % 4) + 4) % 4;
    downbeatMethod = "manual";
    if (chosenPhase !== kickVote.phase) {
      notes.push(`downbeat phase ${chosenPhase} from config (kick vote said ${kickVote.phase})`);
    }
  } else {
    chosenPhase = kickVote.phase;
    downbeatMethod = "kick";
    if (kickVote.share < 0.5) {
      notes.push(`kick vote is split (phase ${kickVote.phase} won ${Math.round(kickVote.share * 100)}% of 32-beat blocks)`);
    }
  }

  let downbeats: number[] = [];
  if (config.beatgrid === "analysis" && config.downbeatPhase === undefined) {
    downbeats = global.downbeats.filter((b) => b <= duration);
    if (beats.length > 0 && downbeats.length > 0) {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < beats.length; i += 1) {
        const d = Math.abs(beats[i]! - downbeats[0]!);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      chosenPhase = bestIdx % 4;
    }
  } else {
    for (let i = chosenPhase; i < beats.length; i += 4) {
      downbeats.push(beats[i]!);
    }
  }

  const fluxStd = arrayStd(flux);
  const oenvStd = arrayStd(pair.full.envelope);
  let fluxCombScore: number;
  if (fits.length > 0) {
    const usedScores = fits.filter((f) => f.used).map((f) => f.score);
    const pool = usedScores.length > 0 ? usedScores : fits.map((f) => f.score);
    fluxCombScore = percentile(pool, 50);
  } else {
    const whole = fitWindowWithSteps(flux, frameRate, 0, lo, hi, flux.length / frameRate, 0.1, 0.005);
    fluxCombScore = whole.score;
  }
  const fluxCombZ = fluxStd > 1e-12 ? fluxCombScore / fluxStd : 0;

  let lowConfidence = false;
  if (!hasDrums) {
    lowConfidence = true;
  } else if (fluxStd <= 1e-9 || oenvStd < 0.25 || fluxCombZ < 1.35 || snappedShare < 0.5) {
    lowConfidence = true;
    notes.push("low confidence beat map: weak periodic drum structure");
  }

  const interBeat: number[] = [];
  for (let i = 1; i < beats.length; i += 1) {
    interBeat.push(beats[i]! - beats[i - 1]!);
  }
  const medianBpm = interBeat.length > 0
    ? roundTo(60.0 / percentile(interBeat, 50), 3)
    : global.bpm;

  return {
    duration: roundTo(duration, 3),
    beats: beats.map((b) => roundTo(b, 4)),
    downbeats: downbeats.map((b) => roundTo(b, 4)),
    tempo,
    sections: [],
    source: "beatmap-v1",
    bpm: medianBpm,
    offset: beats.length > 0 ? roundTo(beats[0]!, 4) : 0.0,
    tempo_start: tempoStart,
    tempo_end: tempoEnd,
    downbeat_phase: chosenPhase,
    downbeat_vote: kickVote.phase,
    downbeat_method: downbeatMethod,
    downbeat_votes: {
      kick: kickVote,
    },
    phase_blocks: kickVote.blocks,
    tempo_range: [roundTo(lo, 2), roundTo(hi, 2)],
    tempo_fits: fits,
    global: {
      bpm: global.bpm,
      offset: global.offset,
      hint: global.hint,
      downbeat_phase: global.downbeatPhase,
    },
    rms24: rms24(audio.mix, mixSampleRate, duration),
    stems: stemsMode,
    snapped_share: roundTo(snappedShare, 4),
    low_confidence: lowConfidence,
    notes,
  };
}
