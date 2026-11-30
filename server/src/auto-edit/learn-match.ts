import type { SegmentLook } from "./looks.js";

export interface AnalysisClip {
  fps: number;
  width: number;
  height: number;
  count: number;
  luma: Uint8Array;
  chromaU: Uint8Array;
  chromaV: Uint8Array;
}

export type FrameLook = SegmentLook | "unknown";

export interface FrameWindow {
  scale: number;
  left: number;
  top: number;
}

export interface FrameMatch {
  frame: number;
  sourceFrame: number;
  score: number;
  window: FrameWindow;
  look: FrameLook;
}

export interface FrameMatchResult {
  band: { top: number; bottom: number };
  frames: FrameMatch[];
}

interface Gray {
  data: Float32Array;
  width: number;
  height: number;
}

interface Template {
  data: Float32Array;
  width: number;
  height: number;
  valid: Uint8Array;
  norm: number;
  count: number;
}

interface WindowFit {
  frame: number;
  scale: number;
  x: number;
  y: number;
  score: number;
}

interface UnzoomedPeak {
  frame: number;
  score: number;
  inverted: boolean;
}

const LEVELS = 3;
const PASS1_LEVEL = 2;
const PASS1_PEAKS = 6;
const PASS1_PEAK_RADIUS = 2;
const PASS1_REFINE_RADIUS = 2;
const ACCEPT_UNZOOMED = 0.985;
const MIN_TRACK_SCORE = 0.8;
const ACCEPT_TRACKED = 0.9;
const ZOOM_PREFERENCE = 0.004;
const CONTINUITY_TIE = 0.002;
const MIN_SCALE = 1;
const MAX_SCALE = 3.2;
const COARSE_SCALES = [1, 1.15, 1.3, 1.5, 1.7, 1.9, 2.15, 2.4, 2.7, 3];
const COARSE_KEEP = 16;
const MID_KEEP = 4;
const MIN_TEMPLATE_SIDE = 3;
const BAND_LEVEL = 1;
const BAND_STRIPS = 12;
const BAND_SAMPLE_FRAMES = 60;
const BAND_MIN_AGREEMENT = 3;
const BAND_MIN_FRAMES = 8;
const BAND_CLEAN_SHARE = 0.85;
const BAND_MIN_CONTRAST = 0.75;
const BAND_MIN_FRACTION = 0.25;
const MAX_GLOBAL_SEARCHES = 240;
const LOOK_CHROMA_DIFFERENCE = 8;
const LOOK_LUMA_LINEAR = 0.6;
const LOOK_LUMA_LINEAR_GAIN = 0.25;
const INVERT_SCORE = 0.8;
const HALF_CACHE_FRAMES = 2000;
const FULL_VECTOR_CACHE_FRAMES = 600;
const REFINE_ITERATIONS = 60;
const RECENT_SECONDS = 3;
const PAUSE_EVERY = 4;
const RECENT_MIN_SCORE = 0.95;

type Pause = (step: number) => Promise<void>;

function cooperativePause(signal: AbortSignal | undefined): Pause {
  return async (step) => {
    if (step % PAUSE_EVERY !== 0) return;
    signal?.throwIfAborted();
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
}

function halve(image: Gray): Gray {
  const width = Math.floor(image.width / 2);
  const height = Math.floor(image.height / 2);
  const data = new Float32Array(width * height);
  const src = image.data;
  const stride = image.width;
  for (let y = 0; y < height; y += 1) {
    const row0 = 2 * y * stride;
    const row1 = row0 + stride;
    for (let x = 0; x < width; x += 1) {
      const x0 = 2 * x;
      data[y * width + x] = (src[row0 + x0]! + src[row0 + x0 + 1]! + src[row1 + x0]! + src[row1 + x0 + 1]!) / 4;
    }
  }
  return { data, width, height };
}

function planeGray(bytes: Uint8Array, offset: number, width: number, height: number): Gray {
  const data = new Float32Array(width * height);
  for (let i = 0; i < data.length; i += 1) data[i] = bytes[offset + i]!;
  return { data, width, height };
}

function levelMask(mask: Uint8Array, level: number, height: number): Uint8Array {
  const factor = 2 ** level;
  const out = new Uint8Array(height);
  for (let row = 0; row < height; row += 1) {
    let valid = 1;
    for (let sub = row * factor; sub < (row + 1) * factor; sub += 1) {
      if (!mask[sub]) valid = 0;
    }
    out[row] = valid;
  }
  return out;
}

class LumaPyramid {
  readonly clip: AnalysisClip;
  private readonly coarse: Gray[] = [];
  private readonly half = new Map<number, Gray>();

  constructor(clip: AnalysisClip) {
    this.clip = clip;
    for (let frame = 0; frame < clip.count; frame += 1) {
      this.coarse.push(halve(halve(this.full(frame))));
    }
  }

  full(frame: number): Gray {
    const size = this.clip.width * this.clip.height;
    return planeGray(this.clip.luma, frame * size, this.clip.width, this.clip.height);
  }

  level(frame: number, level: number): Gray {
    if (level === 0) return this.full(frame);
    if (level === PASS1_LEVEL) return this.coarse[frame]!;
    const cached = this.half.get(frame);
    if (cached) return cached;
    const image = halve(this.full(frame));
    if (this.half.size >= HALF_CACHE_FRAMES) {
      const oldest = this.half.keys().next().value;
      if (oldest !== undefined) this.half.delete(oldest);
    }
    this.half.set(frame, image);
    return image;
  }
}

function normalizeInto(image: Gray, mask: Uint8Array, out: Float32Array, offset: number): void {
  let count = 0;
  let sum = 0;
  for (let y = 0; y < image.height; y += 1) {
    if (!mask[y]) continue;
    const base = y * image.width;
    for (let x = 0; x < image.width; x += 1) {
      out[offset + count] = image.data[base + x]!;
      sum += image.data[base + x]!;
      count += 1;
    }
  }
  if (count === 0) return;
  const mean = sum / count;
  let energy = 0;
  for (let i = 0; i < count; i += 1) {
    const value = out[offset + i]! - mean;
    out[offset + i] = value;
    energy += value * value;
  }
  const norm = Math.sqrt(energy);
  if (norm < 1e-6) {
    out.fill(0, offset, offset + count);
    return;
  }
  for (let i = 0; i < count; i += 1) out[offset + i] = out[offset + i]! / norm;
}

function maskedCount(mask: Uint8Array, width: number): number {
  let rows = 0;
  for (const value of mask) rows += value;
  return rows * width;
}

class VectorSet {
  readonly dimension: number;
  private readonly data: Float32Array | null;
  private readonly cache = new Map<number, Float32Array>();
  private readonly pyramid: LumaPyramid;
  private readonly level: number;
  private readonly mask: Uint8Array;

  constructor(pyramid: LumaPyramid, level: number, mask: Uint8Array, precompute: boolean) {
    this.pyramid = pyramid;
    this.level = level;
    const sample = pyramid.level(0, level);
    this.mask = levelMask(mask, level, sample.height);
    this.dimension = maskedCount(this.mask, sample.width);
    if (precompute) {
      this.data = new Float32Array(pyramid.clip.count * this.dimension);
      for (let frame = 0; frame < pyramid.clip.count; frame += 1) {
        normalizeInto(pyramid.level(frame, level), this.mask, this.data, frame * this.dimension);
      }
    } else {
      this.data = null;
    }
  }

  vector(frame: number): Float32Array {
    if (this.data) return this.data.subarray(frame * this.dimension, (frame + 1) * this.dimension);
    const cached = this.cache.get(frame);
    if (cached) return cached;
    const out = new Float32Array(this.dimension);
    normalizeInto(this.pyramid.level(frame, this.level), this.mask, out, 0);
    if (this.cache.size >= FULL_VECTOR_CACHE_FRAMES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(frame, out);
    return out;
  }
}

function dot(left: Float32Array, right: Float32Array): number {
  let total = 0;
  for (let i = 0; i < left.length; i += 1) total += left[i]! * right[i]!;
  return total;
}

function pickPeaks(scores: Float32Array, count: number, radius: number): number[] {
  const order = Array.from(scores.keys()).sort((left, right) => scores[right]! - scores[left]!);
  const peaks: number[] = [];
  for (const index of order) {
    if (peaks.length >= count) break;
    if (peaks.some((peak) => Math.abs(peak - index) <= radius)) continue;
    peaks.push(index);
  }
  return peaks;
}

interface Pass1Frame {
  best: UnzoomedPeak;
  peaks: number[];
}

async function runPass1(
  ref: LumaPyramid,
  src: LumaPyramid,
  mask: Uint8Array,
  pause: Pause,
): Promise<Pass1Frame[]> {
  const refCoarse = new VectorSet(ref, PASS1_LEVEL, mask, true);
  const srcCoarse = new VectorSet(src, PASS1_LEVEL, mask, true);
  const refFull = new VectorSet(ref, 0, mask, false);
  const srcFull = new VectorSet(src, 0, mask, false);
  const scores = new Float32Array(src.clip.count);
  const results: Pass1Frame[] = [];
  const defaultStep = src.clip.fps / ref.clip.fps;
  const maxStep = 4 * defaultStep + 1;
  let previous: UnzoomedPeak | null = null;
  let previousStep = defaultStep;
  for (let frame = 0; frame < ref.clip.count; frame += 1) {
    await pause(frame);
    const refVector = refCoarse.vector(frame);
    let lowest = 0;
    let lowestFrame = 0;
    for (let candidate = 0; candidate < src.clip.count; candidate += 1) {
      const score = dot(refVector, srcCoarse.vector(candidate));
      scores[candidate] = score;
      if (score < lowest) {
        lowest = score;
        lowestFrame = candidate;
      }
    }
    const peaks = pickPeaks(scores, PASS1_PEAKS, PASS1_PEAK_RADIUS);
    const refFullVector = refFull.vector(frame);
    const refined: UnzoomedPeak[] = [];
    for (const peak of peaks) {
      let best: UnzoomedPeak = { frame: peak, score: -1, inverted: false };
      for (let offset = -PASS1_REFINE_RADIUS; offset <= PASS1_REFINE_RADIUS; offset += 1) {
        const candidate = peak + offset;
        if (candidate < 0 || candidate >= src.clip.count) continue;
        const score = dot(refFullVector, srcFull.vector(candidate));
        if (score > best.score) best = { frame: candidate, score, inverted: false };
      }
      refined.push(best);
    }
    if (lowest < -INVERT_SCORE) {
      const score = -dot(refFullVector, srcFull.vector(lowestFrame));
      refined.push({ frame: lowestFrame, score, inverted: true });
    }
    refined.sort((left, right) => right.score - left.score);
    let best = refined[0] ?? { frame: 0, score: 0, inverted: false };
    if (previous) {
      const expected = previous.frame + previousStep;
      const top = best;
      const rivals = refined.filter((entry) => entry.inverted === top.inverted
        && entry.score >= top.score - CONTINUITY_TIE
        && Math.abs(entry.frame - top.frame) > PASS1_PEAK_RADIUS);
      const closer = rivals.find((entry) => Math.abs(entry.frame - expected) + PASS1_PEAK_RADIUS < Math.abs(top.frame - expected));
      if (closer) best = closer;
      const step = best.frame - previous.frame;
      previousStep = step >= 0 && step <= maxStep ? step : defaultStep;
    }
    previous = best;
    results.push({ best, peaks });
  }
  return results;
}

function longestRun(rows: Uint8Array): { start: number; end: number } {
  let best = { start: 0, end: 0 };
  let start = -1;
  for (let row = 0; row <= rows.length; row += 1) {
    if (row < rows.length && rows[row]) {
      if (start < 0) start = row;
      continue;
    }
    if (start >= 0 && row - start > best.end - best.start) best = { start, end: row };
    start = -1;
  }
  return best;
}

function stripVectors(pyramid: LumaPyramid, frames: readonly number[], rows: { start: number; end: number }): { dimension: number; data: Float32Array } {
  const sample = pyramid.level(0, BAND_LEVEL);
  const mask = new Uint8Array(sample.height);
  mask.fill(1, rows.start, rows.end);
  const dimension = (rows.end - rows.start) * sample.width;
  const data = new Float32Array(frames.length * dimension);
  frames.forEach((frame, index) => normalizeInto(pyramid.level(frame, BAND_LEVEL), mask, data, index * dimension));
  return { dimension, data };
}

async function detectBand(ref: LumaPyramid, src: LumaPyramid, pause: Pause): Promise<Uint8Array> {
  const fullHeight = ref.clip.height;
  const full = new Uint8Array(fullHeight).fill(1);
  const height = ref.level(0, BAND_LEVEL).height;
  const factor = 2 ** BAND_LEVEL;
  const strips = Array.from({ length: BAND_STRIPS }, (_, index) => ({
    start: Math.floor(index * height / BAND_STRIPS),
    end: Math.floor((index + 1) * height / BAND_STRIPS),
  })).filter((strip) => strip.end > strip.start);
  const sampleStep = Math.max(1, Math.floor(ref.clip.count / BAND_SAMPLE_FRAMES));
  const refFrames: number[] = [];
  for (let frame = 0; frame < ref.clip.count; frame += sampleStep) refFrames.push(frame);
  const srcFrames = Array.from({ length: src.clip.count }, (_, index) => index);
  const best: number[][] = refFrames.map(() => []);
  for (const strip of strips) {
    await pause(0);
    const refSet = stripVectors(ref, refFrames, strip);
    const srcSet = stripVectors(src, srcFrames, strip);
    refFrames.forEach((_, refIndex) => {
      const vector = refSet.data.subarray(refIndex * refSet.dimension, (refIndex + 1) * refSet.dimension);
      let bestFrame = 0;
      let bestScore = -2;
      for (let frame = 0; frame < srcFrames.length; frame += 1) {
        let total = 0;
        const offset = frame * srcSet.dimension;
        for (let i = 0; i < vector.length; i += 1) total += vector[i]! * srcSet.data[offset + i]!;
        if (total > bestScore) {
          bestScore = total;
          bestFrame = frame;
        }
      }
      best[refIndex]!.push(bestFrame);
    });
  }
  const tolerance = 1 + src.clip.fps / ref.clip.fps;
  const agree = new Float64Array(strips.length);
  const contrast: number[][] = strips.map(() => []);
  let counted = 0;
  best.forEach((picks, refIndex) => {
    let consensus = picks[0]!;
    let support = 0;
    for (const pick of picks) {
      const count = picks.filter((other) => Math.abs(other - pick) <= tolerance).length;
      if (count > support) {
        support = count;
        consensus = pick;
      }
    }
    if (support < BAND_MIN_AGREEMENT) return;
    const refImage = ref.level(refFrames[refIndex]!, BAND_LEVEL);
    const srcImage = src.level(consensus, BAND_LEVEL);
    picks.forEach((pick, index) => {
      if (Math.abs(pick - consensus) <= tolerance) agree[index] += 1;
      const srcSpread = rowsDeviation(srcImage, strips[index]!);
      if (srcSpread > 1) contrast[index]!.push(rowsDeviation(refImage, strips[index]!) / srcSpread);
    });
    counted += 1;
  });
  if (counted < BAND_MIN_FRAMES) return full;
  const top = Math.max(...agree);
  const clean = new Uint8Array(strips.length);
  agree.forEach((value, index) => {
    const ratios = contrast[index]!.sort((left, right) => left - right);
    const ratio = ratios.length > 0 ? ratios[Math.floor(ratios.length / 2)]! : 0;
    const sameContrast = ratio >= BAND_MIN_CONTRAST && ratio <= 1 / BAND_MIN_CONTRAST;
    clean[index] = value >= top * BAND_CLEAN_SHARE && sameContrast ? 1 : 0;
  });
  if (clean.every((value) => value === 1)) return full;
  const run = longestRun(clean);
  if (run.end <= run.start) return full;
  const mask = new Uint8Array(fullHeight);
  mask.fill(1, strips[run.start]!.start * factor, Math.min(fullHeight, strips[run.end - 1]!.end * factor));
  if (mask.reduce((total, value) => total + value, 0) < fullHeight * BAND_MIN_FRACTION) return full;
  return mask;
}

function rowsDeviation(image: Gray, rows: { start: number; end: number }): number {
  let sum = 0;
  let energy = 0;
  let count = 0;
  for (let index = rows.start * image.width; index < rows.end * image.width; index += 1) {
    const value = image.data[index]!;
    sum += value;
    energy += value * value;
    count += 1;
  }
  if (count === 0) return 0;
  const mean = sum / count;
  return Math.sqrt(Math.max(0, energy / count - mean * mean));
}

function shrinkPlane(image: Gray, scale: number): Gray | null {
  const width = Math.floor(image.width / scale);
  const height = Math.floor(image.height / scale);
  if (width < MIN_TEMPLATE_SIDE || height < MIN_TEMPLATE_SIDE) return null;
  const across = new Float32Array(width * image.height);
  for (let i = 0; i < width; i += 1) {
    const from = i * scale;
    const to = (i + 1) * scale;
    const first = Math.floor(from);
    const last = Math.min(image.width - 1, Math.ceil(to) - 1);
    for (let x = first; x <= last; x += 1) {
      const weight = (Math.min(to, x + 1) - Math.max(from, x)) / scale;
      if (weight <= 0) continue;
      for (let y = 0; y < image.height; y += 1) {
        across[y * width + i] += image.data[y * image.width + x]! * weight;
      }
    }
  }
  const data = new Float32Array(width * height);
  for (let j = 0; j < height; j += 1) {
    const from = j * scale;
    const to = (j + 1) * scale;
    const first = Math.floor(from);
    const last = Math.min(image.height - 1, Math.ceil(to) - 1);
    for (let y = first; y <= last; y += 1) {
      const weight = (Math.min(to, y + 1) - Math.max(from, y)) / scale;
      if (weight <= 0) continue;
      for (let i = 0; i < width; i += 1) data[j * width + i] += across[y * width + i]! * weight;
    }
  }
  return { data, width, height };
}

function shrinkMask(mask: Uint8Array, scale: number, height: number): Uint8Array {
  const out = new Uint8Array(height);
  for (let j = 0; j < height; j += 1) {
    const first = Math.floor(j * scale);
    const last = Math.min(mask.length - 1, Math.ceil((j + 1) * scale) - 1);
    let valid = 1;
    for (let row = first; row <= last; row += 1) {
      if (!mask[row]) valid = 0;
    }
    out[j] = valid;
  }
  return out;
}

function makeTemplate(image: Gray, mask: Uint8Array, scale: number): Template | null {
  const shrunk = shrinkPlane(image, scale);
  if (!shrunk) return null;
  const valid = shrinkMask(mask, scale, shrunk.height);
  let count = 0;
  let sum = 0;
  for (let j = 0; j < shrunk.height; j += 1) {
    if (!valid[j]) continue;
    for (let i = 0; i < shrunk.width; i += 1) {
      sum += shrunk.data[j * shrunk.width + i]!;
      count += 1;
    }
  }
  if (count < MIN_TEMPLATE_SIDE * MIN_TEMPLATE_SIDE) return null;
  const mean = sum / count;
  let energy = 0;
  for (let j = 0; j < shrunk.height; j += 1) {
    for (let i = 0; i < shrunk.width; i += 1) {
      const index = j * shrunk.width + i;
      const value = valid[j] ? shrunk.data[index]! - mean : 0;
      shrunk.data[index] = value;
      energy += value * value;
    }
  }
  const norm = Math.sqrt(energy);
  if (norm < 1e-6) return null;
  return { data: shrunk.data, width: shrunk.width, height: shrunk.height, valid, norm, count };
}

function nccAt(template: Template, image: Gray, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const needX = fx > 0 ? 1 : 0;
  const needY = fy > 0 ? 1 : 0;
  if (x0 < 0 || y0 < 0) return -1;
  if (x0 + template.width - 1 + needX > image.width - 1) return -1;
  if (y0 + template.height - 1 + needY > image.height - 1) return -1;
  const stride = image.width;
  const src = image.data;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  let sum = 0;
  let energy = 0;
  let cross = 0;
  for (let j = 0; j < template.height; j += 1) {
    if (!template.valid[j]) continue;
    const row = (y0 + j) * stride + x0;
    const tRow = j * template.width;
    for (let i = 0; i < template.width; i += 1) {
      const index = row + i;
      const value = needX || needY
        ? w00 * src[index]! + w10 * src[index + needX]! + w01 * src[index + needY * stride]! + w11 * src[index + needX + needY * stride]!
        : src[index]!;
      sum += value;
      energy += value * value;
      cross += template.data[tRow + i]! * value;
    }
  }
  const variance = energy - (sum * sum) / template.count;
  if (variance <= 1e-6) return 0;
  return cross / (template.norm * Math.sqrt(variance));
}

class ZoomSearch {
  private readonly ref: LumaPyramid;
  private readonly src: LumaPyramid;
  private readonly masks: Uint8Array[];

  constructor(ref: LumaPyramid, src: LumaPyramid, mask: Uint8Array) {
    this.ref = ref;
    this.src = src;
    this.masks = [];
    for (let level = 0; level < LEVELS; level += 1) {
      const height = ref.level(0, level).height;
      this.masks.push(levelMask(mask, level, height));
    }
  }

  private exhaustive(template: Template, image: Gray, step: number): { x: number; y: number; score: number } {
    let best = { x: 0, y: 0, score: -1 };
    for (let y = 0; y + template.height <= image.height; y += step) {
      for (let x = 0; x + template.width <= image.width; x += step) {
        const score = nccAt(template, image, x, y);
        if (score > best.score) best = { x, y, score };
      }
    }
    return best;
  }

  private scan(refFrame: number, frames: readonly number[], level: number, step: number): WindowFit[] {
    const refImage = this.ref.level(refFrame, level);
    const factor = 2 ** level;
    const templates = COARSE_SCALES.map((scale) => ({ scale, template: makeTemplate(refImage, this.masks[level]!, scale) }));
    const fits: WindowFit[] = [];
    for (const frame of frames) {
      const image = this.src.level(frame, level);
      for (const { scale, template } of templates) {
        if (!template) continue;
        const best = this.exhaustive(template, image, step);
        fits.push({ frame, scale, x: best.x * factor, y: best.y * factor, score: best.score });
      }
    }
    fits.sort((left, right) => right.score - left.score);
    return fits.slice(0, COARSE_KEEP);
  }

  global(refFrame: number, frames: readonly number[], recent: readonly number[]): WindowFit[] {
    const coarse = [
      ...this.scan(refFrame, frames, PASS1_LEVEL, 1),
      ...(recent.length > 0 ? this.scan(refFrame, recent, 1, 2) : []),
    ];
    const mid = coarse.map((fit) => this.refine(refFrame, fit, 1, 0.05, 1));
    mid.sort((left, right) => right.score - left.score);
    return mid.slice(0, MID_KEEP).map((fit) => this.refineTime(refFrame, fit));
  }

  track(refFrame: number, previous: WindowFit, frames: number[]): WindowFit {
    let best: WindowFit = { ...previous, score: -1 };
    for (const frame of frames) {
      const fit = this.refine(refFrame, { ...previous, frame }, 0, 0.06, 1);
      if (fit.score > best.score) best = fit;
    }
    return best;
  }

  refineTime(refFrame: number, fit: WindowFit): WindowFit {
    let best = this.refine(refFrame, fit, 0, 0.03, 1);
    for (const offset of [-1, 1]) {
      const frame = fit.frame + offset;
      if (frame < 0 || frame >= this.src.clip.count) continue;
      const candidate = this.refine(refFrame, { ...best, frame }, 0, 0.02, 0.5);
      if (candidate.score > best.score) best = candidate;
    }
    return best;
  }

  scoreAt(refFrame: number, fit: Omit<WindowFit, "score">, level = 0): number {
    const template = makeTemplate(this.ref.level(refFrame, level), this.masks[level]!, fit.scale);
    if (!template) return -1;
    const factor = 2 ** level;
    return nccAt(template, this.src.level(fit.frame, level), fit.x / factor, fit.y / factor);
  }

  refine(refFrame: number, start: WindowFit, level: number, scaleStep: number, offsetStep: number): WindowFit {
    const factor = 2 ** level;
    const refImage = this.ref.level(refFrame, level);
    const srcImage = this.src.level(start.frame, level);
    const mask = this.masks[level]!;
    const templates = new Map<number, Template | null>();
    const templateFor = (scale: number): Template | null => {
      const key = Math.round(scale * 10_000);
      if (!templates.has(key)) templates.set(key, makeTemplate(refImage, mask, scale));
      return templates.get(key)!;
    };
    const evaluate = (scale: number, x: number, y: number): number => {
      if (scale < MIN_SCALE || scale > MAX_SCALE) return -1;
      const template = templateFor(scale);
      if (!template) return -1;
      const maxX = srcImage.width - template.width;
      const maxY = srcImage.height - template.height;
      if (x < 0 || y < 0 || x > maxX || y > maxY) return -1;
      return nccAt(template, srcImage, x, y);
    };
    const halfWidth = refImage.width / 2;
    const halfHeight = refImage.height / 2;
    const scoreCentre = (scale: number, cx: number, cy: number): number =>
      evaluate(scale, cx - halfWidth / scale, cy - halfHeight / scale);
    let scale = start.scale;
    let x = start.x / factor;
    let y = start.y / factor;
    const clampStart = templateFor(scale);
    if (clampStart) {
      x = Math.min(Math.max(0, x), srcImage.width - clampStart.width);
      y = Math.min(Math.max(0, y), srcImage.height - clampStart.height);
    }
    let cx = x + halfWidth / scale;
    let cy = y + halfHeight / scale;
    let score = scoreCentre(scale, cx, cy);
    let dScale = scaleStep;
    let dOffset = offsetStep;
    for (let iteration = 0; iteration < REFINE_ITERATIONS && (dScale >= 0.004 || dOffset >= 0.2); iteration += 1) {
      const moves: Array<[number, number, number]> = [
        [scale + dScale, cx, cy], [scale - dScale, cx, cy],
        [scale, cx + dOffset, cy], [scale, cx - dOffset, cy],
        [scale, cx, cy + dOffset], [scale, cx, cy - dOffset],
      ];
      let improved = false;
      for (const [nextScale, nextX, nextY] of moves) {
        const next = scoreCentre(nextScale, nextX, nextY);
        if (next > score + 1e-6) {
          score = next;
          scale = nextScale;
          cx = nextX;
          cy = nextY;
          improved = true;
        }
      }
      if (!improved) {
        dScale /= 2;
        dOffset /= 2;
      }
    }
    x = cx - halfWidth / scale;
    y = cy - halfHeight / scale;
    return { frame: start.frame, scale, x: x * factor, y: y * factor, score };
  }
}

function subFrameOffset(before: number, at: number, after: number): number {
  const curvature = before - 2 * at + after;
  if (!(curvature < 0)) return 0;
  return Math.max(-0.5, Math.min(0.5, (before - after) / (2 * curvature)));
}

function chromaGray(bytes: Uint8Array, frame: number, width: number, height: number): Gray {
  const size = width * height;
  return planeGray(bytes, frame * size, width, height);
}

function sampleWindow(image: Gray, x: number, y: number, width: number, height: number): Float32Array | null {
  const out = new Float32Array(width * height);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const right = fx > 0 ? 1 : 0;
  const down = fy > 0 ? 1 : 0;
  if (x0 < 0 || y0 < 0 || x0 + width - 1 + right > image.width - 1 || y0 + height - 1 + down > image.height - 1) {
    return null;
  }
  const stride = down * image.width;
  for (let j = 0; j < height; j += 1) {
    for (let i = 0; i < width; i += 1) {
      const index = (y0 + j) * image.width + x0 + i;
      out[j * width + i] = (1 - fx) * (1 - fy) * image.data[index]!
        + fx * (1 - fy) * image.data[index + right]!
        + (1 - fx) * fy * image.data[index + stride]!
        + fx * fy * image.data[index + right + stride]!;
    }
  }
  return out;
}

function lumaLinearity(luma: Float32Array, u: Float32Array, v: Float32Array, valid: Uint8Array, width: number): number {
  let yy = 0;
  let yu = 0;
  let yv = 0;
  let total = 0;
  let count = 0;
  for (let index = 0; index < luma.length; index += 1) {
    if (!valid[Math.floor(index / width)]) continue;
    const y = luma[index]! - 128;
    const cu = u[index]! - 128;
    const cv = v[index]! - 128;
    yy += y * y;
    yu += y * cu;
    yv += y * cv;
    total += cu * cu + cv * cv;
    count += 1;
  }
  if (count === 0 || total / count < 4 || yy < 1e-6) return 0;
  const explained = (yu * yu + yv * yv) / yy;
  return explained / total;
}

function frameLook(
  ref: AnalysisClip,
  src: AnalysisClip,
  refFrame: number,
  fit: WindowFit,
  inverted: boolean,
  mask: Uint8Array,
): FrameLook {
  if (inverted) return "invert";
  const width = ref.width / 2;
  const height = ref.height / 2;
  const sourceFrame = Math.max(0, Math.min(src.count - 1, Math.round(fit.frame)));
  const refU = shrinkPlane(chromaGray(ref.chromaU, refFrame, width, height), fit.scale);
  const refV = shrinkPlane(chromaGray(ref.chromaV, refFrame, width, height), fit.scale);
  const refY = shrinkPlane(halve(planeGray(ref.luma, refFrame * ref.width * ref.height, ref.width, ref.height)), fit.scale);
  if (!refU || !refV || !refY) return "none";
  const valid = shrinkMask(levelMask(mask, 1, height), fit.scale, refU.height);
  const x = fit.x / 2;
  const y = fit.y / 2;
  const srcU = sampleWindow(chromaGray(src.chromaU, sourceFrame, width, height), x, y, refU.width, refU.height);
  const srcV = sampleWindow(chromaGray(src.chromaV, sourceFrame, width, height), x, y, refU.width, refU.height);
  const srcY = sampleWindow(halve(planeGray(src.luma, sourceFrame * src.width * src.height, src.width, src.height)), x, y, refU.width, refU.height);
  if (!srcU || !srcV || !srcY) return "none";
  let difference = 0;
  let count = 0;
  for (let index = 0; index < refU.data.length; index += 1) {
    if (!valid[Math.floor(index / refU.width)]) continue;
    difference += Math.abs(refU.data[index]! - srcU[index]!) + Math.abs(refV.data[index]! - srcV[index]!);
    count += 1;
  }
  if (count === 0 || difference / count < LOOK_CHROMA_DIFFERENCE) return "none";
  const refLinear = lumaLinearity(refY.data, refU.data, refV.data, valid, refU.width);
  const srcLinear = lumaLinearity(srcY, srcU, srcV, valid, refU.width);
  if (refLinear >= LOOK_LUMA_LINEAR && refLinear - srcLinear >= LOOK_LUMA_LINEAR_GAIN) return "crash";
  return "unknown";
}

function strideFrames(count: number, stride: number, extra: number[]): number[] {
  const frames = new Set<number>();
  for (let frame = 0; frame < count; frame += stride) frames.add(frame);
  for (const frame of extra) {
    if (frame >= 0 && frame < count) frames.add(frame);
  }
  return [...frames].sort((left, right) => left - right);
}

function recentFrames(frames: readonly FrameMatch[], window: number, count: number): number[] {
  const recent = new Set<number>();
  for (const entry of frames.slice(-window)) {
    if (entry.score < RECENT_MIN_SCORE) continue;
    const frame = Math.round(entry.sourceFrame);
    for (const near of [frame - 1, frame, frame + 1]) {
      if (near >= 0 && near < count) recent.add(near);
    }
  }
  return [...recent].sort((left, right) => left - right);
}

function windowOf(fit: WindowFit, clip: AnalysisClip): FrameWindow {
  return { scale: fit.scale, left: fit.x / clip.width, top: fit.y / clip.height };
}

export async function matchReferenceFrames(
  reference: AnalysisClip,
  source: AnalysisClip,
  signal?: AbortSignal,
): Promise<FrameMatchResult> {
  const pause = cooperativePause(signal);
  if (reference.width !== source.width || reference.height !== source.height) {
    throw new Error("The reference and its source must be decoded on the same grid.");
  }
  const ref = new LumaPyramid(reference);
  const src = new LumaPyramid(source);
  const mask = await detectBand(ref, src, pause);
  const pass1 = await runPass1(ref, src, mask, pause);
  const band = longestRun(mask);
  const zoom = new ZoomSearch(ref, src, mask);
  const stride = Math.max(1, Math.round(source.fps / 10));
  const maxStep = Math.ceil(4 * source.fps / reference.fps) + 1;
  const recentWindow = Math.round(RECENT_SECONDS * reference.fps);
  const frames: FrameMatch[] = [];
  let previous: WindowFit | null = null;
  let globalSearches = 0;
  for (let frame = 0; frame < reference.count; frame += 1) {
    await pause(frame);
    const unzoomed = pass1[frame]!.best;
    let fit: WindowFit = { frame: unzoomed.frame, scale: 1, x: 0, y: 0, score: unzoomed.score };
    if (!unzoomed.inverted && unzoomed.score < ACCEPT_UNZOOMED) {
      let tracked: WindowFit | null = null;
      if (previous && previous.score >= MIN_TRACK_SCORE) {
        const base = Math.round(previous.frame);
        const nearby: number[] = [];
        for (let step = -1; step <= maxStep; step += 1) {
          const candidate = base + step;
          if (candidate >= 0 && candidate < source.count) nearby.push(candidate);
        }
        tracked = zoom.track(frame, previous, nearby);
      }
      let zoomed = tracked;
      if ((!tracked || tracked.score < ACCEPT_TRACKED) && globalSearches < MAX_GLOBAL_SEARCHES) {
        globalSearches += 1;
        const extra = [...pass1[frame]!.peaks, ...(previous ? [Math.round(previous.frame)] : [])];
        const global = zoom.global(frame, strideFrames(source.count, stride, extra), recentFrames(frames, recentWindow, source.count))[0] ?? null;
        if (global && (!zoomed || global.score > zoomed.score)) zoomed = global;
      }
      if (zoomed && zoomed.score > unzoomed.score + ZOOM_PREFERENCE) fit = zoomed;
    }
    const sourceFrame = Math.round(fit.frame);
    const before = sourceFrame > 0 ? zoom.scoreAt(frame, { ...fit, frame: sourceFrame - 1 }) : -1;
    const at = zoom.scoreAt(frame, { ...fit, frame: sourceFrame });
    const after = sourceFrame + 1 < source.count ? zoom.scoreAt(frame, { ...fit, frame: sourceFrame + 1 }) : -1;
    const offset = unzoomed.inverted ? 0 : subFrameOffset(before, at, after);
    const look = frameLook(reference, source, frame, fit, unzoomed.inverted, mask);
    frames.push({
      frame,
      sourceFrame: sourceFrame + offset,
      score: Math.max(fit.score, at),
      window: windowOf(fit, reference),
      look,
    });
    previous = unzoomed.inverted ? null : fit;
  }
  return {
    band: { top: band.start / reference.height, bottom: band.end / reference.height },
    frames,
  };
}
