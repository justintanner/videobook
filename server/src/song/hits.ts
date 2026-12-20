import {
  computeStft,
  envelope24,
  median,
  nearestIndex,
  percentile,
  rollingMedianMad,
  roundTo,
  searchSorted,
  symmetricHannWindow,
} from "./dsp.js";

export const HITS_SAMPLE_RATE = 22050;
const HOP = 256;
const FFT_SIZE = 2048;
const FPS = 24;
const KICK_CLICK_SECONDS = 0.045;

export interface HitsAudio {
  drums: Float32Array;
  other: Float32Array;
  vocals: Float32Array;
  bass: Float32Array;
  mix: Float32Array;
}

export type KickClickMode = "auto" | boolean;

export interface HitsEdits {
  add?: ReadonlyArray<readonly [number, number]>;
  drop?: readonly number[];
  kick_click?: KickClickMode;
}

export interface HitPoint {
  t: number;
  score: number;
}

export interface Riser {
  t0: number;
  t1: number;
  land: number;
}

export interface Fill {
  t0: number;
  t1: number;
}

export interface HitsEnvelopes {
  mix: number[];
  drums: number[];
  bass: number[];
  other: number[];
  vocals: number[];
}

export interface KickClickReport {
  mode: "auto" | "true" | "false";
  backbeat: 0 | 1 | null;
  ratio: number | null;
  kept_on_kicks: number;
}

export interface HitsResult {
  fps: 24;
  duration: number;
  kick: number[];
  kick_s: number[];
  snare: number[];
  snare_s: number[];
  hat: number[];
  hits: HitPoint[];
  hits_all: HitPoint[];
  risers: Riser[];
  fills: Fill[];
  vocal_entries: number[];
  env24: HitsEnvelopes;
  kick_click: KickClickReport;
}

type Band = readonly [number, number];

interface Backbeat {
  parity: 0 | 1 | null;
  ratio: number | null;
}

interface Envelopes {
  mix: Float64Array;
  drums: Float64Array;
  bass: Float64Array;
  other: Float64Array;
  vocals: Float64Array;
}

const DRUM_BANDS = {
  kick: [30, 150],
  sn1: [150, 5000],
  sn2: [1500, 5000],
  hat: [6000, 16000],
  mid: [150, 1500],
} as const satisfies Record<string, Band>;

function frameTime(index: number): number {
  return roundTo(index * HOP / HITS_SAMPLE_RATE + FFT_SIZE / (2 * HITS_SAMPLE_RATE), 3);
}

function stftBands<K extends string>(samples: Float32Array, bands: Record<K, Band>): Record<K, Float64Array> {
  const frames = samples.length >= FFT_SIZE ? 1 + Math.floor((samples.length - FFT_SIZE) / HOP) : 0;
  const keys = Object.keys(bands) as K[];
  const binHz = 1 / (FFT_SIZE * (1 / HITS_SAMPLE_RATE));
  const out = {} as Record<K, Float64Array>;
  const masks = keys.map((key) => {
    out[key] = new Float64Array(frames);
    const [lo, hi] = bands[key];
    const bins: number[] = [];
    for (let k = 0; k <= FFT_SIZE / 2; k += 1) {
      const f = k * binHz;
      if (f >= lo && f < hi) bins.push(k);
    }
    return { key, bins };
  });
  const magnitudes = new Float64Array(FFT_SIZE / 2 + 1);
  computeStft(samples, { fftSize: FFT_SIZE, hopSize: HOP, window: symmetricHannWindow(FFT_SIZE) }, (frame, real, imag, binCount) => {
    for (let k = 0; k < binCount; k += 1) {
      magnitudes[k] = Math.log1p(Math.sqrt(real[k]! * real[k]! + imag[k]! * imag[k]!) * 10);
    }
    for (const { key, bins } of masks) {
      let sum = 0;
      for (const k of bins) sum += magnitudes[k]!;
      out[key][frame] = sum;
    }
  });
  return out;
}

function flux(energy: ArrayLike<number>): Float64Array {
  const out = new Float64Array(energy.length);
  for (let i = 1; i < energy.length; i += 1) {
    const d = energy[i]! - energy[i - 1]!;
    out[i] = d > 0 ? d : 0;
  }
  return out;
}

function peaks(novelty: Float64Array, minGapSeconds: number, k: number, windowSeconds: number, floor: number): number[] {
  if (novelty.length < 3) return [];
  const halfWindow = Math.max(3, Math.trunc(windowSeconds * HITS_SAMPLE_RATE / HOP));
  const { median: med, mad } = rollingMedianMad(novelty, halfWindow);
  const floorLevel = floor * percentile(novelty, 97);
  const gap = Math.trunc(minGapSeconds * HITS_SAMPLE_RATE / HOP);
  const out: number[] = [];
  let last = -1e9;
  for (let i = 1; i < novelty.length - 1; i += 1) {
    const v = novelty[i]!;
    const threshold = Math.max(med[i]! + k * mad[i]! * 1.4826, floorLevel);
    if (v > threshold && v >= novelty[i - 1]! && v >= novelty[i + 1]! && i - last >= gap) {
      out.push(i);
      last = i;
    }
  }
  return out;
}

function prefixSums(values: ArrayLike<number>): Float64Array {
  const out = new Float64Array(values.length + 1);
  for (let i = 0; i < values.length; i += 1) out[i + 1] = out[i]! + values[i]!;
  return out;
}

function realHits(env: Envelopes, beats: readonly number[], downbeats: readonly number[], edits: HitsEdits): HitPoint[] {
  const n = env.mix.length;
  const sums = { mix: prefixSums(env.mix), drums: prefixSums(env.drums), bass: prefixSums(env.bass) };
  const mean = (key: keyof typeof sums, from: number, to: number): number => {
    const i0 = Math.max(0, from);
    const i1 = Math.min(n, to);
    return i1 > i0 ? (sums[key][i1]! - sums[key][i0]!) / (i1 - i0) : 0;
  };
  const score = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const rise = (key: keyof typeof sums) => mean(key, i, i + 14) - mean(key, i - 36, i - 2);
    score[i] = Math.max(rise("mix"), 0.9 * rise("drums"), 0.7 * rise("bass"));
  }
  const found: Array<[number, number]> = [];
  for (let i = 0; i < n; i += 1) {
    const s = score[i]!;
    if (s < 0.22) continue;
    let localMax = -Infinity;
    for (let j = Math.max(0, i - 12); j < Math.min(n, i + 13); j += 1) localMax = Math.max(localMax, score[j]!);
    if (s < localMax) continue;
    found.push([snapHit(i / FPS, beats, downbeats), s]);
  }
  for (const [t, s] of edits.add ?? []) found.push([t, s * 0.45]);
  const drops = edits.drop ?? [];
  const kept = found
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .filter(([t]) => !drops.some((d) => Math.abs(t - d) < 0.3));
  const merged: Array<[number, number]> = [];
  for (const hit of kept) {
    const last = merged[merged.length - 1];
    if (last && hit[0] - last[0] < 2.0) {
      if (hit[1] > last[1]) merged[merged.length - 1] = hit;
    } else {
      merged.push(hit);
    }
  }
  return merged.map(([t, s]) => ({ t: roundTo(t, 3), score: roundTo(Math.min(1, s / 0.45), 3) }));
}

function snapHit(t: number, beats: readonly number[], downbeats: readonly number[]): number {
  if (downbeats.length === 0) return t;
  const j = nearestIndex(downbeats, t);
  if (Math.abs(downbeats[j]! - t) <= 0.65) return downbeats[j]!;
  return beats.length > 0 ? beats[nearestIndex(beats, t)]! : t;
}

function rides(risers: ReadonlyArray<readonly [number, number]>, hits: readonly HitPoint[], downbeats: readonly number[]): Riser[] {
  return risers.map(([r0, r1]) => {
    const candidates = hits.filter((x) => r0 + 0.5 <= x.t && x.t <= r1 + 1.2);
    let land = r1;
    if (candidates.length > 0) {
      land = candidates.reduce((best, x) => (x.score > best.score ? x : best)).t;
    } else if (downbeats.length > 0) {
      const j = nearestIndex(downbeats, r1);
      if (Math.abs(downbeats[j]! - r1) < 0.6) land = downbeats[j]!;
    }
    return { t0: r0, t1: r1, land: roundTo(land, 3) };
  });
}

function barPattern(bands: readonly Float64Array[], times: Float64Array, downbeats: readonly number[], bar: number): number[][] {
  const t0 = downbeats[bar]!;
  const t1 = bar + 1 < downbeats.length ? downbeats[bar + 1]! : t0 + (t0 - downbeats[bar - 1]!);
  const pattern: number[][] = [];
  for (let step = 0; step < 16; step += 1) {
    const t = t0 + (t1 - t0) * step / 16;
    const lo = searchSorted(times, t - 0.03, "right");
    const hi = searchSorted(times, t + 0.03, "left");
    pattern.push(bands.map((band) => {
      if (hi <= lo) return 0;
      let max = -Infinity;
      for (let i = lo; i < hi; i += 1) max = Math.max(max, band[i]!);
      return Math.min(1.2, max);
    }));
  }
  return pattern;
}

function barDrums(envDrums: Float64Array, downbeats: readonly number[], bar: number): number {
  const a = Math.trunc(downbeats[bar]! * FPS);
  const z = Math.trunc((bar + 1 < downbeats.length ? downbeats[bar + 1]! : downbeats[bar]! + 1.8) * FPS);
  const slice = envDrums.subarray(Math.max(0, a), Math.max(0, Math.min(envDrums.length, z)));
  if (slice.length === 0) return 0;
  let sum = 0;
  for (const v of slice) sum += v;
  return sum / slice.length;
}

function lateDifference(current: number[][], previous: number[][][]): number {
  let total = 0;
  for (let step = 8; step < 16; step += 1) {
    for (let band = 0; band < 4; band += 1) {
      const reference = median(previous.map((p) => p[step]![band]!));
      total += Math.abs(current[step]![band]! - reference);
    }
  }
  return total;
}

function fills(
  bands: readonly Float64Array[],
  times: Float64Array,
  beats: readonly number[],
  downbeats: readonly number[],
  envDrums: Float64Array,
  hits: readonly HitPoint[],
): Fill[] {
  const spans: Array<[number, number]> = [];
  for (const x of hits) {
    if (x.score < 0.5) continue;
    const j = searchSorted(beats, x.t - 1e-3, "left") - 1;
    if (j >= 0) spans.push([roundTo(beats[j]!, 3), x.t]);
  }
  if (downbeats.length > 5) {
    const patterns = downbeats.map((_, bar) => barPattern(bands, times, downbeats, bar));
    for (let bar = 4; bar < downbeats.length - 1; bar += 1) {
      const late = lateDifference(patterns[bar]!, patterns.slice(bar - 4, bar));
      if (late <= 9) continue;
      let quietest = Infinity;
      for (let k = bar - 4; k < bar + 2; k += 1) quietest = Math.min(quietest, barDrums(envDrums, downbeats, k));
      if (quietest <= 0.3) continue;
      const half = (downbeats[bar + 1]! - downbeats[bar]!) / 2;
      spans.push([roundTo(downbeats[bar]! + half, 3), roundTo(downbeats[bar + 1]!, 3)]);
    }
  }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [a, b] of spans) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1] + 0.05) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged.map(([t0, t1]) => ({ t0, t1 }));
}

function nearestDistance(sorted: readonly number[], value: number): number {
  let best = Infinity;
  for (const v of sorted) best = Math.min(best, Math.abs(v - value));
  return best;
}

function windowMax(values: Float64Array, lo: number, hi: number): number {
  let max = -Infinity;
  for (let i = lo; i < hi; i += 1) max = Math.max(max, values[i]!);
  return max;
}

function backbeat(kickTimes: readonly number[], snareNovelty: Float64Array, kickNovelty: Float64Array, beats: readonly number[], times: Float64Array): Backbeat {
  const ratios: [number[], number[]] = [[], []];
  beats.forEach((b, j) => {
    if (kickTimes.length === 0 || nearestDistance(kickTimes, b) > KICK_CLICK_SECONDS) return;
    const lo = searchSorted(times, b - KICK_CLICK_SECONDS, "left");
    const hi = searchSorted(times, b + KICK_CLICK_SECONDS, "right");
    if (hi <= lo) return;
    ratios[j % 2]!.push(windowMax(snareNovelty, lo, hi) / (windowMax(kickNovelty, lo, hi) + 1e-9));
  });
  if (Math.min(ratios[0].length, ratios[1].length) < 4) return { parity: null, ratio: null };
  const m0 = median(ratios[0]);
  const m1 = median(ratios[1]);
  const loud: 0 | 1 = m0 >= m1 ? 0 : 1;
  const ratio = Math.max(m0, m1) / (Math.min(m0, m1) + 1e-9);
  return { parity: ratio >= 1.25 ? loud : null, ratio: roundTo(ratio, 3) };
}

function risingRuns(other: Float64Array, bass: Float64Array): Array<[number, number]> {
  const n = other.length;
  const avg = new Float64Array(n);
  for (let i = 0; i < n; i += 1) avg[i] = Math.fround((Math.fround(other[i]!) + Math.fround(bass[i]!)) / 2);
  const smooth = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    let sum = 0;
    for (let j = i - 6; j <= i + 5; j += 1) if (j >= 0 && j < n) sum += avg[j]!;
    smooth[i] = sum / 12;
  }
  const length = 36;
  const xs = Array.from({ length }, (_, i) => i - (length - 1) / 2);
  const xx = xs.reduce((a, x) => a + x * x, 0);
  const rising = new Uint8Array(n);
  for (let i = 0; i < n - length; i += 1) {
    let segMean = 0;
    for (let k = 0; k < length; k += 1) segMean += smooth[i + k]!;
    segMean /= length;
    let xy = 0;
    let yy = 0;
    for (let k = 0; k < length; k += 1) {
      const d = smooth[i + k]! - segMean;
      xy += xs[k]! * d;
      yy += d * d;
    }
    const slope = xy / xx;
    const std = Math.sqrt(yy / length);
    const r = std > 1e-6 ? xy / Math.sqrt(xx * yy) : 0;
    if (slope * length > 0.15 && r > 0.9) rising.fill(1, i, i + length);
  }
  const runs: Array<[number, number]> = [];
  let start: number | null = null;
  for (let i = 0; i <= n; i += 1) {
    const on = i < n && rising[i] === 1;
    if (on && start === null) start = i;
    if (!on && start !== null) {
      if (i - start >= FPS) runs.push([roundTo(start / FPS, 3), roundTo(i / FPS, 3)]);
      start = null;
    }
  }
  return runs;
}

function vocalEntries(vocals: Float64Array): number[] {
  const entries: number[] = [];
  let quiet = 0;
  vocals.forEach((v, i) => {
    if (v < 0.06) {
      quiet += 1;
      return;
    }
    if (quiet >= 9) entries.push(roundTo(i / FPS, 3));
    quiet = 0;
  });
  return entries;
}

function bandNovelty(energy: Float64Array): Float64Array {
  const fx = flux(energy);
  if (fx.length === 0) return fx;
  const scale = percentile(fx, 97) + 1e-9;
  return fx.map((v) => v / scale);
}

function strengths(novelty: Float64Array, indices: readonly number[]): number[] {
  if (indices.length === 0) return [];
  const picked = indices.map((i) => novelty[i]!);
  const scale = percentile(picked, 95) + 1e-9;
  return picked.map((v) => roundTo(Math.min(1, Math.max(0, v / scale)), 3));
}

function kickClickMode(mode: KickClickMode | undefined): KickClickReport["mode"] {
  if (mode === true) return "true";
  if (mode === false) return "false";
  return "auto";
}

function filterSnaresAndHats(
  mode: KickClickReport["mode"],
  bb: Backbeat,
  snares: number[],
  hats: number[],
  kickTimes: readonly number[],
  beats: readonly number[],
): { snares: number[]; hats: number[]; kept: number } {
  const nearKick = (i: number) => kickTimes.length > 0 && nearestDistance(kickTimes, frameTime(i)) <= KICK_CLICK_SECONDS;
  if (mode === "false") return { snares, hats, kept: 0 };
  const hatsKept = hats.filter((i) => !nearKick(i));
  if (mode === "true" || bb.parity === null) return { snares: snares.filter((i) => !nearKick(i)), hats: hatsKept, kept: 0 };
  const onBackbeat = (i: number) => {
    if (beats.length === 0) return false;
    const t = frameTime(i);
    const j = nearestIndex(beats, t);
    return j % 2 === bb.parity && Math.abs(beats[j]! - t) <= 0.06;
  };
  const kept = snares.filter((i) => nearKick(i) && onBackbeat(i)).length;
  return { snares: snares.filter((i) => !nearKick(i) || onBackbeat(i)), hats: hatsKept, kept };
}

const round3List = (values: Float64Array): number[] => Array.from(values, (v) => roundTo(v, 3));

export function analyseHits(audio: HitsAudio, beats: readonly number[], downbeats: readonly number[], edits: HitsEdits = {}): HitsResult {
  const duration = audio.mix.length / HITS_SAMPLE_RATE;
  const drumBands = stftBands(audio.drums, DRUM_BANDS);
  const frames = drumBands.kick.length;
  const times = new Float64Array(frames);
  for (let i = 0; i < frames; i += 1) times[i] = i * HOP / HITS_SAMPLE_RATE + FFT_SIZE / (2 * HITS_SAMPLE_RATE);
  const kickNovelty = flux(drumBands.kick);
  const sn1 = flux(drumBands.sn1);
  const sn2 = flux(drumBands.sn2);
  const snareNovelty = sn1.map((v, i) => v * 0.6 + sn2[i]! * 0.4);
  const hatNovelty = flux(drumBands.hat);
  const kicks = peaks(kickNovelty, 0.16, 3, 0.5, 0.35);
  const kickTimes = kicks.map(frameTime);
  const mode = kickClickMode(edits.kick_click);
  const bb = backbeat(kickTimes, snareNovelty, kickNovelty, beats, times);
  const { snares, hats, kept } = filterSnaresAndHats(
    mode,
    bb,
    peaks(snareNovelty, 0.16, 3, 0.5, 0.4),
    peaks(hatNovelty, 0.08, 3, 0.5, 0.3),
    kickTimes,
    beats,
  );
  const broad = flux(stftBands(audio.mix, { all: [0, HITS_SAMPLE_RATE] }).all);
  const broadPeaks = peaks(broad, 1.0, 6, 3.0, 0.55);
  const ref90 = broadPeaks.length > 0 ? percentile(broadPeaks.map((i) => broad[i]!), 90) : 1.0;
  const env: Envelopes = {
    mix: envelope24(audio.mix, HITS_SAMPLE_RATE, duration),
    drums: envelope24(audio.drums, HITS_SAMPLE_RATE, duration),
    bass: envelope24(audio.bass, HITS_SAMPLE_RATE, duration),
    other: envelope24(audio.other, HITS_SAMPLE_RATE, duration),
    vocals: envelope24(audio.vocals, HITS_SAMPLE_RATE, duration),
  };
  const hits = realHits(env, beats, downbeats, edits);
  const bands = [drumBands.kick, drumBands.mid, drumBands.sn2, drumBands.hat].map(bandNovelty);
  return {
    fps: 24,
    duration: roundTo(duration, 3),
    kick: kickTimes,
    kick_s: strengths(kickNovelty, kicks),
    snare: snares.map(frameTime),
    snare_s: strengths(snareNovelty, snares),
    hat: hats.map(frameTime),
    hits,
    hits_all: broadPeaks.map((i) => ({ t: frameTime(i), score: roundTo(Math.min(1, broad[i]! / (ref90 + 1e-9)), 3) })),
    risers: rides(risingRuns(env.other, env.bass), hits, downbeats),
    fills: fills(bands, times, beats, downbeats, env.drums, hits),
    vocal_entries: vocalEntries(env.vocals),
    env24: {
      mix: round3List(env.mix),
      drums: round3List(env.drums),
      bass: round3List(env.bass),
      other: round3List(env.other),
      vocals: round3List(env.vocals),
    },
    kick_click: { mode, backbeat: bb.parity, ratio: bb.ratio, kept_on_kicks: kept },
  };
}
