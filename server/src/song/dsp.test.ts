import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FFMPEG } from "../ffmpeg.js";
import {
  computeStft,
  downsampleMono,
  envelope24,
  nearestIndex,
  searchSorted,
  lowpassBiquad,
  medianOfBuffer,
  percentile,
  periodicHannWindow,
  rollingMedianMad,
  stftFrameCount,
  symmetricHannWindow,
} from "./dsp.js";
import { makeTestSong } from "./test-song.js";

describe("song dsp helpers", () => {
  it("computes percentiles using NumPy linear interpolation", () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([42], 20)).toBe(42);
    const values = [40, 10, 50, 20, 30];
    expect(percentile(values, 0)).toBe(10);
    expect(percentile(values, 20)).toBeCloseTo(18, 12);
    expect(percentile(values, 25)).toBeCloseTo(20, 12);
    expect(percentile(values, 50)).toBeCloseTo(30, 12);
    expect(percentile(values, 75)).toBeCloseTo(40, 12);
    expect(percentile(values, 97)).toBeCloseTo(48.8, 12);
    expect(percentile(values, 100)).toBe(50);

    const even = [4, 1, 3, 2];
    expect(percentile(even, 50)).toBeCloseTo(2.5, 12);
    expect(percentile(even, 20)).toBeCloseTo(1.6, 12);
  });

  it("computes exact rolling median and MAD with edge padding", () => {
    const empty = rollingMedianMad([], 3);
    expect(empty.median.length).toBe(0);
    expect(empty.mad.length).toBe(0);

    const input = [1, 2, 100, 3, 4, 5, 200, 6];
    const halfWindow = 2;
    const result = rollingMedianMad(input, halfWindow);
    expect(result.median.length).toBe(input.length);
    expect(result.mad.length).toBe(input.length);

    for (let i = 0; i < input.length; i += 1) {
      const win: number[] = [];
      for (let k = -halfWindow; k <= halfWindow; k += 1) {
        const idx = Math.max(0, Math.min(input.length - 1, i + k));
        win.push(input[idx]!);
      }
      const expectedMed = percentile(win, 50);
      const expectedMad = percentile(win.map((v) => Math.abs(v - expectedMed)), 50) + 1e-6;
      expect(result.median[i]).toBeCloseTo(expectedMed, 12);
      expect(result.mad[i]).toBeCloseTo(expectedMad, 12);
    }

    expect(medianOfBuffer(Float64Array.from([9, 1, 5, 3]))).toBeCloseTo(4, 12);
    expect(medianOfBuffer(Float64Array.from([9, 1, 5]))).toBeCloseTo(5, 12);
  });

  it("filters low frequencies and matches ffmpeg lowpass=f=150 closely", () => {
    const sr = 11025;
    const n = sr;
    const lowSine = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 60 * i) / sr));
    const highSine = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 1000 * i) / sr));
    const lowOut = lowpassBiquad(lowSine, sr, 150);
    const highOut = lowpassBiquad(highSine, sr, 150);
    const rms = (arr: ArrayLike<number>, start: number) => {
      let sum = 0;
      for (let i = start; i < arr.length; i += 1) sum += arr[i]! * arr[i]!;
      return Math.sqrt(sum / (arr.length - start));
    };
    expect(rms(lowOut, 1000) / rms(lowSine, 1000)).toBeGreaterThan(0.95);
    expect(rms(highOut, 1000) / rms(highSine, 1000)).toBeLessThan(0.03);

    const song = makeTestSong({ duration: 4, bpm0: 120, bpm1: 120, phase: 0 });
    const drums11k = downsampleMono(song.stems.drums, song.sampleRate, sr);
    const biquadOut = lowpassBiquad(drums11k, sr, 150);
    const dir = mkdtempSync(join(tmpdir(), "videobook-song-biquad-"));
    try {
      const rawPath = join(dir, "drums.f32");
      writeFileSync(rawPath, Buffer.from(drums11k.buffer, drums11k.byteOffset, drums11k.byteLength));
      const ffBytes = execFileSync(FFMPEG, [
        "-v", "error", "-f", "f32le", "-ar", String(sr), "-ac", "1", "-i", rawPath,
        "-af", "lowpass=f=150", "-f", "f32le", "pipe:1",
      ]);
      const ffOut = new Float32Array(ffBytes.buffer, ffBytes.byteOffset, Math.floor(ffBytes.byteLength / 4));
      const len = Math.min(biquadOut.length, ffOut.length);
      let diffSq = 0;
      let refSq = 0;
      for (let i = 0; i < len; i += 1) {
        const d = biquadOut[i]! - ffOut[i]!;
        diffSq += d * d;
        refSq += ffOut[i]! * ffOut[i]!;
      }
      expect(Math.sqrt(diffSq / refSq)).toBeLessThan(1e-3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("builds periodic and symmetric Hann windows and streams STFT frames", () => {
    const periodic = periodicHannWindow(8);
    expect(periodic[0]).toBeCloseTo(0, 12);
    expect(periodic[4]).toBeCloseTo(1, 12);
    expect(periodic[7]).toBeGreaterThan(0);

    const symmetric = symmetricHannWindow(8);
    expect(symmetric[0]).toBeCloseTo(0, 12);
    expect(symmetric[7]).toBeCloseTo(0, 12);
    expect(symmetric[1]).toBeCloseTo(symmetric[6]!, 12);

    expect(stftFrameCount(44100, 2048, 512, true)).toBe(1 + Math.floor(44100 / 512));
    expect(stftFrameCount(44100, 2048, 256, false)).toBe(1 + Math.floor((44100 - 2048) / 256));

    const fftSize = 512;
    const hopSize = 128;
    const targetBin = 12;
    const samples = Float32Array.from(
      { length: 2048 },
      (_, i) => Math.sin((2 * Math.PI * targetBin * i) / fftSize),
    );
    const peakBins: number[] = [];
    const frames = computeStft(
      samples,
      { fftSize, hopSize, window: periodicHannWindow(fftSize), center: false },
      (_frame, real, imag, binCount) => {
        let bestBin = 0;
        let bestMag = -1;
        for (let k = 0; k < binCount; k += 1) {
          const mag = Math.hypot(real[k]!, imag[k]!);
          if (mag > bestMag) {
            bestMag = mag;
            bestBin = k;
          }
        }
        peakBins.push(bestBin);
      },
    );
    expect(frames).toBe(stftFrameCount(samples.length, fftSize, hopSize, false));
    expect(peakBins.every((bin) => bin === targetBin)).toBe(true);
  });

  it("searches sorted values the way numpy does and picks the first nearest value", () => {
    const sorted = [1, 2, 2, 3];
    expect(searchSorted(sorted, 2, "left")).toBe(1);
    expect(searchSorted(sorted, 2, "right")).toBe(3);
    expect(searchSorted(sorted, 0)).toBe(0);
    expect(searchSorted(sorted, 9)).toBe(4);
    expect(nearestIndex([1, 3, 5], 2)).toBe(0);
    expect(nearestIndex([], 2)).toBe(-1);
  });

  it("builds a 24 fps RMS envelope scaled to its 99.5th percentile", () => {
    const sampleRate = 2400;
    const samples = new Float32Array(sampleRate * 2);
    samples.fill(0.5, sampleRate);
    const envelope = envelope24(samples, sampleRate, 2);
    expect(envelope).toHaveLength(48);
    expect(envelope[0]).toBe(0);
    expect(envelope[30]).toBeCloseTo(1, 6);
  });
});
