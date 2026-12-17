export const LEVEL_SAMPLE_RATE = 16_000;
export const COMPARE_SAMPLE_RATE = 48_000;

const SILENCE_DB = -120;
const COARSE_RATE = 4_000;
const COARSE_SECONDS = 60;
const FINE_SECONDS = 30;
const MAX_LAG_SECONDS = 0.25;
const SPAN_HOP_SECONDS = 0.05;
const ADDED_BELOW_BED_DB = -12;
const ADDED_FLOOR_DB = -60;
const MAX_SPANS = 64;

export type Level = {
  rmsDb: number;
  peakDb: number;
};

export type LevelWindow = Level & {
  startSeconds: number;
};

export type AddedSpan = Level & {
  startSeconds: number;
  endSeconds: number;
  bedRmsDb: number;
  againstBedDb: number | null;
  againstBedRatio: number | null;
};

export type VersionComparison = {
  lagSeconds: number;
  comparedSeconds: number;
  addedSeconds: number;
  spans: AddedSpan[];
  moreSpans: number;
};

type Energy = {
  sumSquares: number;
  peak: number;
  count: number;
};

type HopLevels = {
  added: Energy;
  bed: Energy;
};

export function decibels(linear: number): number {
  if (!(linear > 0)) return SILENCE_DB;
  return Math.max(SILENCE_DB, Number((20 * Math.log10(linear)).toFixed(1)));
}

function energyOf(samples: Float32Array, from: number, to: number): Energy {
  let sumSquares = 0;
  let peak = 0;
  for (let index = from; index < to; index += 1) {
    const value = samples[index]!;
    sumSquares += value * value;
    const size = Math.abs(value);
    if (size > peak) peak = size;
  }
  return { sumSquares, peak, count: Math.max(0, to - from) };
}

function rmsOf(energy: Energy): number {
  return energy.count === 0 ? 0 : Math.sqrt(energy.sumSquares / energy.count);
}

function levelOf(energy: Energy): Level {
  return { rmsDb: decibels(rmsOf(energy)), peakDb: decibels(energy.peak) };
}

export function overallLevel(samples: Float32Array): Level {
  return levelOf(energyOf(samples, 0, samples.length));
}

export function windowLevels(samples: Float32Array, sampleRate: number, windowSeconds: number): LevelWindow[] {
  const size = Math.max(1, Math.round(windowSeconds * sampleRate));
  const windows: LevelWindow[] = [];
  for (let from = 0; from < samples.length; from += size) {
    const level = levelOf(energyOf(samples, from, Math.min(samples.length, from + size)));
    windows.push({ startSeconds: Number((from / sampleRate).toFixed(3)), ...level });
  }
  return windows;
}

function decimate(samples: Float32Array, step: number, limit: number): Float32Array {
  const length = Math.min(Math.floor(samples.length / step), limit);
  const out = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    let sum = 0;
    for (let offset = 0; offset < step; offset += 1) sum += samples[index * step + offset]!;
    out[index] = sum / step;
  }
  return out;
}

function correlation(before: Float32Array, after: Float32Array, lag: number, limit: number): number {
  const from = Math.max(0, lag);
  const to = Math.min(after.length, before.length + lag, from + limit);
  let sum = 0;
  for (let index = from; index < to; index += 1) sum += after[index]! * before[index - lag]!;
  return sum;
}

function bestLag(before: Float32Array, after: Float32Array, lags: readonly number[], limit: number): number {
  let best = 0;
  let bestScore = correlation(before, after, 0, limit);
  for (const lag of lags) {
    const score = correlation(before, after, lag, limit);
    if (score > bestScore) {
      best = lag;
      bestScore = score;
    }
  }
  return best;
}

function lagRange(centre: number, reach: number): number[] {
  return Array.from({ length: 2 * reach + 1 }, (_, index) => centre - reach + index);
}

export function estimateLag(before: Float32Array, after: Float32Array, sampleRate: number): number {
  if (before.length === 0 || after.length === 0) return 0;
  const step = Math.max(1, Math.round(sampleRate / COARSE_RATE));
  const coarseRate = sampleRate / step;
  const coarseLimit = Math.round(COARSE_SECONDS * coarseRate);
  const coarse = bestLag(
    decimate(before, step, coarseLimit),
    decimate(after, step, coarseLimit),
    lagRange(0, Math.round(MAX_LAG_SECONDS * coarseRate)),
    coarseLimit,
  );
  return bestLag(before, after, lagRange(coarse * step, step), Math.round(FINE_SECONDS * sampleRate));
}

function hopLevels(before: Float32Array, after: Float32Array, lag: number, from: number, to: number): HopLevels {
  const added: Energy = { sumSquares: 0, peak: 0, count: to - from };
  const bed: Energy = { sumSquares: 0, peak: 0, count: to - from };
  for (let index = from; index < to; index += 1) {
    const earlier = before[index - lag] ?? 0;
    const difference = after[index]! - earlier;
    added.sumSquares += difference * difference;
    added.peak = Math.max(added.peak, Math.abs(difference));
    bed.sumSquares += earlier * earlier;
    bed.peak = Math.max(bed.peak, Math.abs(earlier));
  }
  return { added, bed };
}

function isAdded(hop: HopLevels): boolean {
  const addedDb = decibels(rmsOf(hop.added));
  return addedDb > Math.max(decibels(rmsOf(hop.bed)) + ADDED_BELOW_BED_DB, ADDED_FLOOR_DB);
}

function mergeEnergy(first: Energy, second: Energy): Energy {
  return { sumSquares: first.sumSquares + second.sumSquares, peak: Math.max(first.peak, second.peak), count: first.count + second.count };
}

function spanOf(hops: readonly HopLevels[], firstHop: number, lastHop: number, hopSeconds: number): AddedSpan {
  const slice = hops.slice(firstHop, lastHop + 1);
  const added = slice.map((hop) => hop.added).reduce(mergeEnergy);
  const bed = slice.map((hop) => hop.bed).reduce(mergeEnergy);
  const bedRms = rmsOf(bed);
  const bedDb = decibels(bedRms);
  const heard = bedDb > ADDED_FLOOR_DB;
  return {
    startSeconds: Number((firstHop * hopSeconds).toFixed(3)),
    endSeconds: Number(((lastHop + 1) * hopSeconds).toFixed(3)),
    ...levelOf(added),
    bedRmsDb: bedDb,
    againstBedDb: heard ? Number((decibels(rmsOf(added)) - bedDb).toFixed(1)) : null,
    againstBedRatio: heard ? Number((rmsOf(added) / bedRms).toFixed(2)) : null,
  };
}

function addedRuns(flags: readonly boolean[]): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  flags.forEach((flag, index) => {
    if (!flag) return;
    const last = runs.at(-1);
    if (last && index - last[1] <= 2) last[1] = index;
    else runs.push([index, index]);
  });
  return runs;
}

function comparedRange(before: Float32Array, after: Float32Array, lag: number): { from: number; to: number } {
  if (before.length === 0) return { from: 0, to: after.length };
  return { from: Math.max(0, lag), to: Math.min(after.length, before.length + lag) };
}

export function compareVersions(before: Float32Array, after: Float32Array, sampleRate: number): VersionComparison {
  const lag = estimateLag(before, after, sampleRate);
  const hopSize = Math.round(SPAN_HOP_SECONDS * sampleRate);
  const range = comparedRange(before, after, lag);
  const firstHop = Math.ceil(range.from / hopSize);
  const hops: HopLevels[] = [];
  for (let from = firstHop * hopSize; from + hopSize <= range.to; from += hopSize) {
    hops.push(hopLevels(before, after, lag, from, from + hopSize));
  }
  const offsetSeconds = firstHop * SPAN_HOP_SECONDS;
  const spans = addedRuns(hops.map(isAdded))
    .map(([first, last]) => spanOf(hops, first, last, SPAN_HOP_SECONDS))
    .map((span) => ({ ...span, startSeconds: Number((span.startSeconds + offsetSeconds).toFixed(3)), endSeconds: Number((span.endSeconds + offsetSeconds).toFixed(3)) }));
  return {
    lagSeconds: Number((lag / sampleRate).toFixed(4)),
    comparedSeconds: Number((hops.length * SPAN_HOP_SECONDS).toFixed(3)),
    addedSeconds: Number(spans.reduce((total, span) => total + span.endSeconds - span.startSeconds, 0).toFixed(3)),
    spans: spans.slice(0, MAX_SPANS),
    moreSpans: Math.max(0, spans.length - MAX_SPANS),
  };
}
