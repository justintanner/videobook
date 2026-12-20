import { fftInPlace } from "../audio/fft.js";

export interface RollingMedianMadResult {
  median: Float64Array;
  mad: Float64Array;
}

export interface StftOptions {
  fftSize: number;
  hopSize: number;
  window: Float64Array;
  center?: boolean;
}

export function percentile(values: ArrayLike<number>, q: number): number {
  const n = values.length;
  if (n === 0) return 0;
  const clamped = Math.max(0, Math.min(100, q));
  const sorted = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    sorted[i] = values[i]!;
  }
  sorted.sort();
  if (n === 1) return sorted[0]!;
  const pos = (clamped / 100) * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  const frac = pos - lo;
  return sorted[lo]! + frac * (sorted[hi]! - sorted[lo]!);
}

function quickselect(arr: Float64Array, k: number, leftInit = 0, rightInit = arr.length - 1): number {
  let left = leftInit;
  let right = rightInit;
  while (left < right) {
    const mid = (left + right) >>> 1;
    const pivot = arr[mid]!;
    arr[mid] = arr[right]!;
    arr[right] = pivot;
    let store = left;
    for (let i = left; i < right; i += 1) {
      if (arr[i]! < pivot) {
        const tmp = arr[store]!;
        arr[store] = arr[i]!;
        arr[i] = tmp;
        store += 1;
      }
    }
    arr[right] = arr[store]!;
    arr[store] = pivot;
    if (store === k) return arr[k]!;
    if (k < store) right = store - 1;
    else left = store + 1;
  }
  return arr[k]!;
}

export function medianOfBuffer(buf: Float64Array): number {
  const n = buf.length;
  if (n === 0) return 0;
  const mid = n >>> 1;
  if ((n & 1) === 1) {
    return quickselect(buf, mid);
  }
  const hi = quickselect(buf, mid);
  let lo = buf[0]!;
  for (let i = 1; i < mid; i += 1) {
    const v = buf[i]!;
    if (v > lo) lo = v;
  }
  return 0.5 * (lo + hi);
}

export function rollingMedianMad(values: ArrayLike<number>, halfWindow: number): RollingMedianMadResult {
  const n = values.length;
  const median = new Float64Array(n);
  const mad = new Float64Array(n);
  if (n === 0) return { median, mad };
  const w = Math.max(0, Math.trunc(halfWindow));
  const winLen = 2 * w + 1;
  const windowBuf = new Float64Array(winLen);
  const devBuf = new Float64Array(winLen);
  const last = n - 1;
  for (let i = 0; i < n; i += 1) {
    for (let k = -w; k <= w; k += 1) {
      const idx = i + k;
      const clamped = idx < 0 ? 0 : idx > last ? last : idx;
      windowBuf[k + w] = values[clamped]!;
    }
    const m = quickselect(windowBuf, w);
    median[i] = m;
    for (let j = 0; j < winLen; j += 1) {
      devBuf[j] = Math.abs(windowBuf[j]! - m);
    }
    mad[i] = quickselect(devBuf, w) + 1e-6;
  }
  return { median, mad };
}

export function lowpassBiquad(
  samples: ArrayLike<number>,
  sampleRate: number,
  cutoffHz: number,
  q = Math.SQRT1_2,
): Float64Array {
  const n = samples.length;
  const out = new Float64Array(n);
  if (n === 0) return out;
  if (cutoffHz <= 0 || cutoffHz >= sampleRate * 0.5 || q <= 0) {
    for (let i = 0; i < n; i += 1) out[i] = samples[i]!;
    return out;
  }
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);
  const a0 = 1 + alpha;
  const b0 = ((1 - cosW0) * 0.5) / a0;
  const b1 = (1 - cosW0) / a0;
  const b2 = b0;
  const a1 = (-2 * cosW0) / a0;
  const a2 = (1 - alpha) / a0;
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < n; i += 1) {
    const x = samples[i]!;
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    out[i] = y;
  }
  return out;
}

export function downsampleMono(
  samples: ArrayLike<number>,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (samples.length === 0) return new Float32Array(0);
  if (fromRate === toRate) {
    return Float32Array.from(samples);
  }
  const filtered = toRate < fromRate
    ? lowpassBiquad(samples, fromRate, toRate * 0.45)
    : samples;
  const ratio = fromRate / toRate;
  const outLength = Math.floor(samples.length / ratio);
  const out = new Float32Array(outLength);
  const last = filtered.length - 1;
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const lo = Math.floor(pos);
    const hi = lo < last ? lo + 1 : last;
    const frac = pos - lo;
    out[i] = filtered[lo]! + frac * (filtered[hi]! - filtered[lo]!);
  }
  return out;
}

export function periodicHannWindow(size: number): Float64Array {
  const window = new Float64Array(size);
  if (size <= 0) return window;
  if (size === 1) {
    window[0] = 1;
    return window;
  }
  const scale = (2 * Math.PI) / size;
  for (let i = 0; i < size; i += 1) {
    window[i] = 0.5 - 0.5 * Math.cos(scale * i);
  }
  return window;
}

export function symmetricHannWindow(size: number): Float64Array {
  const window = new Float64Array(size);
  if (size <= 0) return window;
  if (size === 1) {
    window[0] = 1;
    return window;
  }
  const scale = (2 * Math.PI) / (size - 1);
  for (let i = 0; i < size; i += 1) {
    window[i] = 0.5 - 0.5 * Math.cos(scale * i);
  }
  return window;
}

export function stftFrameCount(
  sampleCount: number,
  fftSize: number,
  hopSize: number,
  center = false,
): number {
  if (sampleCount === 0 && !center) return 0;
  const total = center ? sampleCount + fftSize : sampleCount;
  if (total < fftSize) return 0;
  return 1 + Math.floor((total - fftSize) / hopSize);
}

export function computeStft(
  samples: ArrayLike<number>,
  options: StftOptions,
  onFrame: (frameIndex: number, real: Float64Array, imag: Float64Array, binCount: number) => void,
): number {
  const { fftSize, hopSize, window, center = false } = options;
  if (fftSize < 2 || (fftSize & (fftSize - 1)) !== 0) {
    throw new Error("STFT fftSize must be a power of two");
  }
  if (hopSize < 1) {
    throw new Error("STFT hopSize must be positive");
  }
  if (window.length !== fftSize) {
    throw new Error("STFT window length must equal fftSize");
  }
  const nFrames = stftFrameCount(samples.length, fftSize, hopSize, center);
  if (nFrames === 0) return 0;
  const pad = center ? fftSize >>> 1 : 0;
  const binCount = (fftSize >>> 1) + 1;
  const real = new Float64Array(fftSize);
  const imag = new Float64Array(fftSize);
  const sampleCount = samples.length;
  for (let frame = 0; frame < nFrames; frame += 1) {
    const base = frame * hopSize - pad;
    if (base >= 0 && base + fftSize <= sampleCount) {
      for (let k = 0; k < fftSize; k += 1) {
        real[k] = samples[base + k]! * window[k]!;
      }
    } else {
      for (let k = 0; k < fftSize; k += 1) {
        const src = base + k;
        real[k] = src >= 0 && src < sampleCount ? samples[src]! * window[k]! : 0;
      }
    }
    imag.fill(0);
    fftInPlace(real, imag);
    onFrame(frame, real, imag, binCount);
  }
  return nFrames;
}

export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function searchSorted(sorted: ArrayLike<number>, value: number, side: "left" | "right" = "left"): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const v = sorted[mid]!;
    if (side === "left" ? v < value : v <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function nearestIndex(sorted: ArrayLike<number>, value: number): number {
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < sorted.length; i += 1) {
    const d = Math.abs(sorted[i]! - value);
    if (d < bestDistance) {
      bestDistance = d;
      best = i;
    }
  }
  return best;
}

export function median(values: ArrayLike<number>): number {
  return percentile(values, 50);
}

export function envelope24(samples: ArrayLike<number>, sampleRate: number, duration: number): Float64Array {
  const n = Math.ceil(duration * 24);
  const e = new Float64Array(n);
  const hop = sampleRate / 24;
  for (let i = 0; i < n; i += 1) {
    const a = Math.trunc(i * hop);
    const b = Math.trunc(Math.min(samples.length, a + hop));
    if (b <= a) continue;
    let sumSq = 0;
    for (let j = a; j < b; j += 1) sumSq += samples[j]! * samples[j]!;
    e[i] = Math.fround(Math.sqrt(sumSq / (b - a)));
  }
  if (n === 0) return e;
  const scale = percentile(e, 99.5) + 1e-9;
  for (let i = 0; i < n; i += 1) e[i] = e[i]! / scale;
  return e;
}
