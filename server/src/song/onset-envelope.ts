import { fftInPlace } from "../audio/fft.js";
import { computeStft, medianOfBuffer, periodicHannWindow, stftFrameCount } from "./dsp.js";

export const ONSET_SAMPLE_RATE = 44100;
export const ONSET_FFT_SIZE = 2048;
export const ONSET_HOP_LENGTH = 512;
export const ONSET_MEL_BANDS = 128;

const SLANEY_F_SP = 200.0 / 3.0;
const SLANEY_MIN_LOG_HZ = 1000.0;
const SLANEY_MIN_LOG_MEL = SLANEY_MIN_LOG_HZ / SLANEY_F_SP;
const SLANEY_LOG_STEP = Math.log(6.4) / 27.0;
const DB_MIN_POWER = 1e-10;
const DB_TOP_RANGE = 80.0;
const LOG10_SCALE = 10.0 / Math.LN10;

export type OnsetAggregate = "median" | "mean";

export interface MelOnsetEnvelopeOptions {
  sampleRate?: number;
  fftSize?: number;
  hopLength?: number;
  nMels?: number;
  fmin?: number;
  fmax?: number;
  aggregate?: OnsetAggregate;
}

export interface OnsetEnvelopeResult {
  envelope: Float64Array;
  times: Float64Array;
  sampleRate: number;
  hopLength: number;
}

export interface EstimateTempoOptions {
  sampleRate?: number;
  hopLength?: number;
  startBpm?: number;
  stdBpm?: number;
  acSizeSeconds?: number;
  maxTempo?: number;
}

interface SparseMelBand {
  startBin: number;
  weights: Float64Array;
}

function hzToMelSlaney(hz: number): number {
  if (hz >= SLANEY_MIN_LOG_HZ) {
    return SLANEY_MIN_LOG_MEL + Math.log(hz / SLANEY_MIN_LOG_HZ) / SLANEY_LOG_STEP;
  }
  return hz / SLANEY_F_SP;
}

function melToHzSlaney(mel: number): number {
  if (mel >= SLANEY_MIN_LOG_MEL) {
    return SLANEY_MIN_LOG_HZ * Math.exp(SLANEY_LOG_STEP * (mel - SLANEY_MIN_LOG_MEL));
  }
  return mel * SLANEY_F_SP;
}

function buildSlaneyMelFilterbank(
  sampleRate: number,
  fftSize: number,
  nMels: number,
  fmin: number,
  fmax: number,
): SparseMelBand[] {
  const binCount = (fftSize >>> 1) + 1;
  const fftFreqs = new Float64Array(binCount);
  const binHz = sampleRate / fftSize;
  for (let k = 0; k < binCount; k += 1) {
    fftFreqs[k] = k * binHz;
  }
  const minMel = hzToMelSlaney(fmin);
  const maxMel = hzToMelSlaney(fmax);
  const melPoints = new Float64Array(nMels + 2);
  const melStep = (maxMel - minMel) / (nMels + 1);
  for (let i = 0; i < nMels + 2; i += 1) {
    melPoints[i] = melToHzSlaney(minMel + i * melStep);
  }
  const bands: SparseMelBand[] = new Array(nMels);
  for (let m = 0; m < nMels; m += 1) {
    const fLeft = melPoints[m]!;
    const fCenter = melPoints[m + 1]!;
    const fRight = melPoints[m + 2]!;
    const lowerDenom = fCenter - fLeft;
    const upperDenom = fRight - fCenter;
    const enorm = fRight > fLeft ? 2.0 / (fRight - fLeft) : 0;
    let firstBin = -1;
    let lastBin = -1;
    const tempWeights: number[] = [];
    for (let k = 0; k < binCount; k += 1) {
      const f = fftFreqs[k]!;
      if (f <= fLeft) continue;
      if (f >= fRight) break;
      const lower = lowerDenom > 0 ? (f - fLeft) / lowerDenom : 0;
      const upper = upperDenom > 0 ? (fRight - f) / upperDenom : 0;
      const w = Math.max(0, Math.min(lower, upper)) * enorm;
      if (w > 0) {
        if (firstBin === -1) firstBin = k;
        while (firstBin + tempWeights.length < k) tempWeights.push(0);
        tempWeights.push(w);
        lastBin = k;
      }
    }
    if (firstBin === -1 || lastBin === -1) {
      bands[m] = { startBin: 0, weights: new Float64Array(0) };
    } else {
      bands[m] = { startBin: firstBin, weights: Float64Array.from(tempWeights) };
    }
  }
  return bands;
}

function projectFrameToDb(
  power: Float64Array,
  bands: readonly SparseMelBand[],
  logSpec: Float64Array,
  frameOffset: number,
): number {
  let frameMax = -Infinity;
  const nMels = bands.length;
  for (let m = 0; m < nMels; m += 1) {
    const band = bands[m]!;
    const weights = band.weights;
    let energy = 0;
    if (weights.length > 0) {
      const start = band.startBin;
      for (let j = 0; j < weights.length; j += 1) {
        energy += power[start + j]! * weights[j]!;
      }
    }
    const db = Math.log(energy > DB_MIN_POWER ? energy : DB_MIN_POWER) * LOG10_SCALE;
    logSpec[frameOffset + m] = db;
    if (db > frameMax) frameMax = db;
  }
  return frameMax;
}

function envelopeFromLogSpec(
  logSpec: Float64Array,
  nFrames: number,
  nMels: number,
  maxDb: number,
  padWidth: number,
  aggregate: OnsetAggregate,
): Float64Array {
  const envelope = new Float64Array(nFrames);
  if (nFrames <= padWidth) return envelope;
  const floorDb = maxDb - DB_TOP_RANGE;
  const diffBuf = aggregate === "median" ? new Float64Array(nMels) : null;
  for (let t = padWidth; t < nFrames; t += 1) {
    const prevOff = (t - padWidth) * nMels;
    const currOff = prevOff + nMels;
    if (diffBuf) {
      for (let m = 0; m < nMels; m += 1) {
        const prev = logSpec[prevOff + m]!;
        const curr = logSpec[currOff + m]!;
        const prevClamped = prev > floorDb ? prev : floorDb;
        const currClamped = curr > floorDb ? curr : floorDb;
        const delta = currClamped - prevClamped;
        diffBuf[m] = delta > 0 ? delta : 0;
      }
      envelope[t] = medianOfBuffer(diffBuf);
    } else {
      let sum = 0;
      for (let m = 0; m < nMels; m += 1) {
        const prev = logSpec[prevOff + m]!;
        const curr = logSpec[currOff + m]!;
        const prevClamped = prev > floorDb ? prev : floorDb;
        const currClamped = curr > floorDb ? curr : floorDb;
        const delta = currClamped - prevClamped;
        if (delta > 0) sum += delta;
      }
      envelope[t] = sum / nMels;
    }
  }
  return envelope;
}

function buildFrameTimes(nFrames: number, hopLength: number, sampleRate: number): Float64Array {
  const times = new Float64Array(nFrames);
  const scale = hopLength / sampleRate;
  for (let i = 0; i < nFrames; i += 1) {
    times[i] = i * scale;
  }
  return times;
}

export function melOnsetEnvelope(
  samples: ArrayLike<number>,
  options: MelOnsetEnvelopeOptions = {},
): OnsetEnvelopeResult {
  const sampleRate = options.sampleRate ?? ONSET_SAMPLE_RATE;
  const fftSize = options.fftSize ?? ONSET_FFT_SIZE;
  const hopLength = options.hopLength ?? ONSET_HOP_LENGTH;
  const nMels = options.nMels ?? ONSET_MEL_BANDS;
  const fmin = options.fmin ?? 0;
  const fmax = options.fmax ?? sampleRate * 0.5;
  const aggregate = options.aggregate ?? "median";

  if (samples.length === 0) {
    return {
      envelope: new Float64Array(0),
      times: new Float64Array(0),
      sampleRate,
      hopLength,
    };
  }

  const nFrames = stftFrameCount(samples.length, fftSize, hopLength, true);
  const bands = buildSlaneyMelFilterbank(sampleRate, fftSize, nMels, fmin, fmax);
  const window = periodicHannWindow(fftSize);
  const power = new Float64Array((fftSize >>> 1) + 1);
  const logSpec = new Float64Array(nFrames * nMels);
  let maxDb = -Infinity;

  computeStft(samples, { fftSize, hopSize: hopLength, window, center: true }, (frame, real, imag, binCount) => {
    for (let k = 0; k < binCount; k += 1) {
      const re = real[k]!;
      const im = imag[k]!;
      power[k] = re * re + im * im;
    }
    const frameMax = projectFrameToDb(power, bands, logSpec, frame * nMels);
    if (frameMax > maxDb) maxDb = frameMax;
  });

  const padWidth = 1 + Math.floor(fftSize / (2 * hopLength));
  const envelope = envelopeFromLogSpec(logSpec, nFrames, nMels, maxDb, padWidth, aggregate);
  const times = buildFrameTimes(nFrames, hopLength, sampleRate);
  return { envelope, times, sampleRate, hopLength };
}

export interface DualOnsetEnvelopes {
  full: OnsetEnvelopeResult;
  low: OnsetEnvelopeResult;
}

export function melOnsetEnvelopePair(
  samples: ArrayLike<number>,
  sampleRate = ONSET_SAMPLE_RATE,
  lowFmax = 200,
): DualOnsetEnvelopes {
  const fftSize = ONSET_FFT_SIZE;
  const hopLength = ONSET_HOP_LENGTH;
  const nMels = ONSET_MEL_BANDS;
  if (samples.length === 0) {
    const empty: OnsetEnvelopeResult = {
      envelope: new Float64Array(0),
      times: new Float64Array(0),
      sampleRate,
      hopLength,
    };
    return { full: empty, low: empty };
  }
  const nFrames = stftFrameCount(samples.length, fftSize, hopLength, true);
  const fullBands = buildSlaneyMelFilterbank(sampleRate, fftSize, nMels, 0, sampleRate * 0.5);
  const lowBands = buildSlaneyMelFilterbank(sampleRate, fftSize, nMels, 0, lowFmax);
  const window = periodicHannWindow(fftSize);
  const power = new Float64Array((fftSize >>> 1) + 1);
  const fullLog = new Float64Array(nFrames * nMels);
  const lowLog = new Float64Array(nFrames * nMels);
  let fullMax = -Infinity;
  let lowMax = -Infinity;

  computeStft(samples, { fftSize, hopSize: hopLength, window, center: true }, (frame, real, imag, binCount) => {
    for (let k = 0; k < binCount; k += 1) {
      const re = real[k]!;
      const im = imag[k]!;
      power[k] = re * re + im * im;
    }
    const offset = frame * nMels;
    const fMax = projectFrameToDb(power, fullBands, fullLog, offset);
    if (fMax > fullMax) fullMax = fMax;
    const lMax = projectFrameToDb(power, lowBands, lowLog, offset);
    if (lMax > lowMax) lowMax = lMax;
  });

  const padWidth = 1 + Math.floor(fftSize / (2 * hopLength));
  const times = buildFrameTimes(nFrames, hopLength, sampleRate);
  return {
    full: {
      envelope: envelopeFromLogSpec(fullLog, nFrames, nMels, fullMax, padWidth, "median"),
      times,
      sampleRate,
      hopLength,
    },
    low: {
      envelope: envelopeFromLogSpec(lowLog, nFrames, nMels, lowMax, padWidth, "mean"),
      times,
      sampleRate,
      hopLength,
    },
  };
}

function nextPowerOfTwo(value: number): number {
  let n = 2;
  while (n < value) n <<= 1;
  return n;
}

function foldTempo(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm < 20 || bpm > 400) {
    return 120.0;
  }
  let folded = bpm;
  while (folded < 80) folded *= 2;
  while (folded >= 180) folded /= 2;
  return folded;
}

export function estimateTempo(
  envelope: ArrayLike<number>,
  options: EstimateTempoOptions = {},
): number {
  const sampleRate = options.sampleRate ?? ONSET_SAMPLE_RATE;
  const hopLength = options.hopLength ?? ONSET_HOP_LENGTH;
  const startBpm = options.startBpm ?? 120.0;
  const stdBpm = options.stdBpm ?? 1.0;
  const acSizeSeconds = options.acSizeSeconds ?? 8.0;
  const maxTempo = options.maxTempo ?? 320.0;

  const n = envelope.length;
  if (n < 4) return 120.0;

  let envPeak = 0;
  for (let i = 0; i < n; i += 1) {
    const v = Math.abs(envelope[i]!);
    if (v > envPeak) envPeak = v;
  }
  if (envPeak <= 1e-12) return 120.0;

  const winLength = Math.max(8, Math.floor((acSizeSeconds * sampleRate) / hopLength));
  const halfWin = Math.floor(winLength / 2);
  const window = periodicHannWindow(winLength);
  const fftSize = nextPowerOfTwo(winLength * 2);
  const real = new Float64Array(fftSize);
  const imag = new Float64Array(fftSize);
  const meanAc = new Float64Array(winLength);
  const stride = Math.max(1, Math.min(8, Math.floor(winLength / 64)));
  let windowCount = 0;

  for (let center = 0; center < n; center += stride) {
    real.fill(0);
    imag.fill(0);
    const start = center - halfWin;
    let energy = 0;
    for (let k = 0; k < winLength; k += 1) {
      const idx = start + k;
      if (idx >= 0 && idx < n) {
        const val = envelope[idx]! * window[k]!;
        real[k] = val;
        energy += val * val;
      }
    }
    if (energy <= 1e-24) {
      windowCount += 1;
      continue;
    }
    fftInPlace(real, imag);
    for (let k = 0; k < fftSize; k += 1) {
      const re = real[k]!;
      const im = imag[k]!;
      real[k] = re * re + im * im;
      imag[k] = 0;
    }
    fftInPlace(real, imag);
    let acMax = 0;
    for (let lag = 0; lag < winLength; lag += 1) {
      const val = real[lag]! / fftSize;
      if (val > acMax) acMax = val;
    }
    if (acMax > 1e-12) {
      const invMax = 1.0 / acMax;
      for (let lag = 0; lag < winLength; lag += 1) {
        const val = real[lag]! / fftSize;
        if (val > 0) meanAc[lag] = meanAc[lag]! + val * invMax;
      }
    }
    windowCount += 1;
  }

  if (windowCount === 0) return 120.0;
  const invCount = 1.0 / windowCount;
  const log2Start = Math.log2(startBpm);
  const invStd = 1.0 / stdBpm;
  let bestLag = -1;
  let bestScore = -Infinity;

  for (let lag = 1; lag < winLength; lag += 1) {
    const bpm = (60.0 * sampleRate) / (hopLength * lag);
    if (bpm > maxTempo || bpm <= 0) continue;
    const tg = Math.max(0, meanAc[lag]! * invCount);
    const z = (Math.log2(bpm) - log2Start) * invStd;
    const logPrior = -0.5 * z * z;
    const score = Math.log1p(1e6 * tg) + logPrior;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  if (bestLag < 1) return 120.0;
  const rawBpm = (60.0 * sampleRate) / (hopLength * bestLag);
  return foldTempo(rawBpm);
}
