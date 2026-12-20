import { describe, expect, it } from "vitest";
import {
  estimateTempo,
  melOnsetEnvelope,
  melOnsetEnvelopePair,
  ONSET_FFT_SIZE,
  ONSET_HOP_LENGTH,
  ONSET_MEL_BANDS,
  ONSET_SAMPLE_RATE,
} from "./onset-envelope.js";

function pulseTrain(bpm: number, durationSeconds: number, freqHz = 120): Float32Array {
  const sr = ONSET_SAMPLE_RATE;
  const n = Math.trunc(durationSeconds * sr);
  const out = new Float32Array(n);
  const period = 60.0 / bpm;
  const hitLen = Math.trunc(0.06 * sr);
  for (let t = 0.25; t < durationSeconds - 0.1; t += period) {
    const start = Math.round(t * sr);
    for (let k = 0; k < hitLen && start + k < n; k += 1) {
      const tt = k / sr;
      const env = Math.exp(-tt * 40);
      const val = (
        Math.sin(2 * Math.PI * freqHz * tt)
        + 0.6 * Math.sin(2 * Math.PI * freqHz * 4 * tt)
        + 0.4 * Math.sin(2 * Math.PI * freqHz * 11 * tt)
      ) * env * 0.4;
      out[start + k] = out[start + k]! + val;
    }
  }
  return out;
}

describe("melOnsetEnvelope and estimateTempo", () => {
  it("produces centered frames with three leading zeros and exact dual-pass parity", () => {
    const samples = pulseTrain(120, 8);
    const full = melOnsetEnvelope(samples, {
      sampleRate: ONSET_SAMPLE_RATE,
      fftSize: ONSET_FFT_SIZE,
      hopLength: ONSET_HOP_LENGTH,
      nMels: ONSET_MEL_BANDS,
      aggregate: "median",
    });
    const low = melOnsetEnvelope(samples, {
      sampleRate: ONSET_SAMPLE_RATE,
      fmax: 200,
      aggregate: "mean",
    });
    const pair = melOnsetEnvelopePair(samples, ONSET_SAMPLE_RATE, 200);

    const expectedFrames = 1 + Math.floor(samples.length / ONSET_HOP_LENGTH);
    expect(full.envelope.length).toBe(expectedFrames);
    expect(full.times.length).toBe(expectedFrames);
    expect(full.times[1]).toBeCloseTo(ONSET_HOP_LENGTH / ONSET_SAMPLE_RATE, 12);
    expect(full.envelope[0]).toBe(0);
    expect(full.envelope[1]).toBe(0);
    expect(full.envelope[2]).toBe(0);

    expect(pair.full.envelope.length).toBe(full.envelope.length);
    expect(pair.low.envelope.length).toBe(low.envelope.length);
    for (let i = 0; i < expectedFrames; i += 1) {
      expect(full.envelope[i]).toBeGreaterThanOrEqual(0);
      expect(low.envelope[i]).toBeGreaterThanOrEqual(0);
      expect(pair.full.envelope[i]).toBeCloseTo(full.envelope[i]!, 12);
      expect(pair.low.envelope[i]).toBeCloseTo(low.envelope[i]!, 12);
    }
  });

  it("isolates sub-200 Hz energy in the fmax=200 mean variant", () => {
    const sr = ONSET_SAMPLE_RATE;
    const n = sr * 4;
    const signal = new Float32Array(n);
    const len = Math.trunc(0.15 * sr);
    for (let k = 0; k < len; k += 1) {
      const tt = k / sr;
      const env = 0.5 * (1 - Math.cos((2 * Math.PI * k) / len));
      signal[sr + k] = 0.8 * Math.sin(2 * Math.PI * 80 * tt) * env;
      signal[Math.trunc(2.5 * sr) + k] = 0.8 * Math.sin(2 * Math.PI * 4000 * tt) * env;
    }
    const lowRes = melOnsetEnvelope(signal, { sampleRate: sr, fmax: 200, aggregate: "mean" });
    const peakNear = (centerSeconds: number) => {
      let best = 0;
      for (let i = 0; i < lowRes.times.length; i += 1) {
        if (Math.abs(lowRes.times[i]! - centerSeconds) <= 0.15) {
          if (lowRes.envelope[i]! > best) best = lowRes.envelope[i]!;
        }
      }
      return best;
    };
    const lowPeak = peakNear(1.0);
    const highPeak = peakNear(2.5);
    expect(lowPeak).toBeGreaterThan(0.5);
    expect(highPeak).toBeLessThan(lowPeak * 0.05);
  });

  it("estimates tempo accurately and folds octave errors into 80 to 180 BPM", () => {
    for (const targetBpm of [96, 120, 144]) {
      const env = melOnsetEnvelope(pulseTrain(targetBpm, 16), { aggregate: "median" });
      const bpm = estimateTempo(env.envelope, { sampleRate: env.sampleRate, hopLength: env.hopLength });
      expect(Math.abs(bpm - targetBpm)).toBeLessThan(4);
    }

    const slowEnv = melOnsetEnvelope(pulseTrain(60, 20), { aggregate: "median" });
    const slowBpm = estimateTempo(slowEnv.envelope);
    expect(slowBpm).toBeGreaterThanOrEqual(80);
    expect(slowBpm).toBeLessThan(180);
    expect(Math.abs(slowBpm - 120)).toBeLessThan(4);

    const fastEnv = melOnsetEnvelope(pulseTrain(240, 16), { aggregate: "median" });
    const fastBpm = estimateTempo(fastEnv.envelope);
    expect(fastBpm).toBeGreaterThanOrEqual(80);
    expect(fastBpm).toBeLessThan(180);
    expect(Math.abs(fastBpm - 120)).toBeLessThan(4);

    expect(estimateTempo(new Float64Array(500))).toBe(120);
  });
});
