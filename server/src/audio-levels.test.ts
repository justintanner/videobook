import { describe, expect, it } from "vitest";
import { compareVersions, decibels, estimateLag, overallLevel, windowLevels } from "./audio-levels.js";

const RATE = 16_000;

function noise(seconds: number, amplitude: number, seed = 7): Float32Array {
  const samples = new Float32Array(Math.round(seconds * RATE));
  let state = seed;
  for (let index = 0; index < samples.length; index += 1) {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    samples[index] = (state / 2_147_483_648 - 1) * amplitude;
  }
  return samples;
}

function tone(seconds: number, amplitude: number, hertz = 440): Float32Array {
  const samples = new Float32Array(Math.round(seconds * RATE));
  for (let index = 0; index < samples.length; index += 1) samples[index] = amplitude * Math.sin((2 * Math.PI * hertz * index) / RATE);
  return samples;
}

function delayed(samples: Float32Array, lag: number): Float32Array {
  const out = new Float32Array(samples.length);
  for (let index = 0; index < out.length; index += 1) out[index] = samples[index - lag] ?? 0;
  return out;
}

function mixedIn(bed: Float32Array, sound: Float32Array, atSeconds: number): Float32Array {
  const out = Float32Array.from(bed);
  const offset = Math.round(atSeconds * RATE);
  for (let index = 0; index < sound.length && offset + index < out.length; index += 1) out[offset + index]! += sound[index]!;
  return out;
}

describe("decibels and levels", () => {
  it("measures against full scale, with silence at -120", () => {
    expect(decibels(1)).toBe(0);
    expect(decibels(0.5)).toBe(-6);
    expect(decibels(0)).toBe(-120);
    expect(decibels(1e-9)).toBe(-120);
  });

  it("reports the average and the peak of a tone", () => {
    expect(overallLevel(tone(1, 0.5))).toEqual({ rmsDb: -9, peakDb: -6 });
    expect(overallLevel(new Float32Array(0))).toEqual({ rmsDb: -120, peakDb: -120 });
  });

  it("levels each window on its own, the last one shorter", () => {
    const samples = new Float32Array(Math.round(2.25 * RATE));
    samples.set(tone(1, 0.25), RATE);
    const windows = windowLevels(samples, RATE, 0.5);
    expect(windows.map((window) => window.startSeconds)).toEqual([0, 0.5, 1, 1.5, 2]);
    expect(windows.map((window) => window.rmsDb)).toEqual([-120, -120, -15.1, -15.1, -120]);
    expect(windows[2]!.peakDb).toBe(-12);
  });
});

describe("estimateLag", () => {
  it("finds how far the newer audio sits behind or ahead of the earlier one", () => {
    const bed = noise(5, 0.3);
    expect(estimateLag(bed, bed, RATE)).toBe(0);
    expect(estimateLag(bed, delayed(bed, 37), RATE)).toBe(37);
    expect(estimateLag(bed, delayed(bed, -53), RATE)).toBe(-53);
    expect(estimateLag(bed, delayed(bed, 1_601), RATE)).toBe(1_601);
  });

  it("is 0 when either side has no samples", () => {
    expect(estimateLag(new Float32Array(0), noise(1, 0.3), RATE)).toBe(0);
    expect(estimateLag(noise(1, 0.3), new Float32Array(0), RATE)).toBe(0);
  });
});

describe("compareVersions", () => {
  it("lines the versions up and lists the one sound that was added, against the bed", () => {
    const bed = noise(4, 0.2);
    const after = mixedIn(delayed(bed, 80), tone(0.5, 0.1), 1);
    const comparison = compareVersions(bed, after, RATE);
    expect(comparison.lagSeconds).toBe(0.005);
    expect(comparison.spans).toHaveLength(1);
    const [span] = comparison.spans;
    expect(span).toMatchObject({ startSeconds: 1, endSeconds: 1.5, rmsDb: -23, peakDb: -20 });
    expect(span!.bedRmsDb).toBeCloseTo(-18.8, 0);
    expect(span!.againstBedRatio).toBeCloseTo(0.61, 1);
    expect(span!.againstBedDb).toBeCloseTo(-4.3, 0);
    expect(comparison.addedSeconds).toBe(0.5);
    expect(comparison.moreSpans).toBe(0);
  });

  it("lists nothing for the same audio, and nothing for a sound under a quarter of the bed", () => {
    const bed = noise(3, 0.2);
    expect(compareVersions(bed, delayed(bed, 12), RATE)).toMatchObject({ spans: [], addedSeconds: 0 });
    expect(compareVersions(bed, mixedIn(bed, tone(0.5, 0.03), 1), RATE).spans).toEqual([]);
  });

  it("counts every sound as added when the earlier version was silent, with nothing to compare it to", () => {
    const after = mixedIn(new Float32Array(3 * RATE), tone(0.25, 0.5), 2);
    for (const before of [new Float32Array(0), new Float32Array(3 * RATE)]) {
      const comparison = compareVersions(before, after, RATE);
      expect(comparison.spans).toEqual([{ startSeconds: 2, endSeconds: 2.25, rmsDb: -9, peakDb: -6, bedRmsDb: -120, againstBedDb: null, againstBedRatio: null }]);
    }
  });

  it("keeps two sounds apart and joins one sound with a short dip", () => {
    const bed = noise(5, 0.1);
    const dipped = Float32Array.from(tone(0.5, 0.2));
    dipped.fill(0, Math.round(0.2 * RATE), Math.round(0.25 * RATE));
    const after = mixedIn(mixedIn(bed, dipped, 1), tone(0.2, 0.2), 3);
    expect(compareVersions(bed, after, RATE).spans.map((span) => [span.startSeconds, span.endSeconds])).toEqual([[1, 1.5], [3, 3.2]]);
  });

  it("compares only the stretch both versions cover", () => {
    const bed = noise(2, 0.2);
    const longer = new Float32Array(3 * RATE);
    longer.set(bed);
    longer.set(tone(1, 0.3), 2 * RATE);
    const comparison = compareVersions(bed, longer, RATE);
    expect(comparison.comparedSeconds).toBe(2);
    expect(comparison.spans).toEqual([]);
  });
});
