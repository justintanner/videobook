import { fftInPlace } from "../audio/fft.js";

export const STEM_LAG_SAMPLE_RATE = 11025;
export const STEM_LAG_WINDOW_SECONDS = 30;
const EARLIEST_LAG_SECONDS = -0.05;
const LATEST_LAG_SECONDS = 0.1;
const MIN_CORRELATION = 0.3;

export interface StemLag {
  seconds: number;
  correlation: number;
}

function nextPowerOfTwo(value: number): number {
  let size = 2;
  while (size < value) size *= 2;
  return size;
}

function spectrum(samples: Float32Array, length: number, size: number): { real: Float64Array; imag: Float64Array } {
  const real = new Float64Array(size);
  for (let i = 0; i < length; i += 1) real[i] = samples[i]!;
  const imag = new Float64Array(size);
  fftInPlace(real, imag);
  return { real, imag };
}

function energy(samples: Float32Array, length: number): number {
  let sum = 0;
  for (let i = 0; i < length; i += 1) sum += samples[i]! * samples[i]!;
  return sum;
}

function crossCorrelation(mix: Float32Array, stem: Float32Array, length: number, size: number): Float64Array {
  const x = spectrum(mix, length, size);
  const y = spectrum(stem, length, size);
  const real = new Float64Array(size);
  const imag = new Float64Array(size);
  for (let i = 0; i < size; i += 1) {
    const re = x.real[i]! * y.real[i]! + x.imag[i]! * y.imag[i]!;
    const im = x.real[i]! * y.imag[i]! - x.imag[i]! * y.real[i]!;
    real[i] = re;
    imag[i] = -im;
  }
  fftInPlace(real, imag);
  for (let i = 0; i < size; i += 1) real[i] = real[i]! / size;
  return real;
}

function refinedPeak(at: (lag: number) => number, lag: number): number {
  const left = at(lag - 1);
  const centre = at(lag);
  const right = at(lag + 1);
  const curve = left - 2 * centre + right;
  if (curve >= 0) return lag;
  return lag + Math.max(-0.5, Math.min(0.5, (0.5 * (left - right)) / curve));
}

export function measureStemLag(mix: Float32Array, stems: Float32Array, sampleRate: number): StemLag | null {
  const length = Math.min(mix.length, stems.length);
  const earliest = Math.round(EARLIEST_LAG_SECONDS * sampleRate);
  const latest = Math.round(LATEST_LAG_SECONDS * sampleRate);
  if (length <= latest * 4) return null;
  const norm = Math.sqrt(energy(mix, length) * energy(stems, length));
  if (norm <= 1e-12) return null;
  const size = nextPowerOfTwo(length + latest - earliest + 2);
  const correlation = crossCorrelation(mix, stems, length, size);
  const at = (lag: number): number => correlation[(lag + size) % size]!;
  let best = 0;
  for (let lag = earliest; lag <= latest; lag += 1) {
    if (at(lag) > at(best)) best = lag;
  }
  const score = at(best) / norm;
  if (score < MIN_CORRELATION) return null;
  return { seconds: refinedPeak(at, best) / sampleRate, correlation: Math.round(score * 1000) / 1000 };
}

export function alignStem(samples: Float32Array, sampleRate: number, lagSeconds: number, length: number): Float32Array {
  const shift = Math.round(lagSeconds * sampleRate);
  if (shift === 0 && samples.length === length) return samples;
  const aligned = new Float32Array(length);
  if (shift >= 0) aligned.set(samples.subarray(shift, Math.min(samples.length, shift + length)));
  else aligned.set(samples.subarray(0, Math.max(0, Math.min(samples.length, length + shift))), -shift);
  return aligned;
}
