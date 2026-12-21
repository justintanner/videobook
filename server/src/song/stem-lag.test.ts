import { describe, expect, it } from "vitest";
import { downsampleMono } from "./dsp.js";
import { alignStem, measureStemLag, STEM_LAG_SAMPLE_RATE } from "./stem-lag.js";
import { makeTestSong } from "./test-song.js";

function delayed(samples: Float32Array, shift: number): Float32Array {
  const out = new Float32Array(samples.length + Math.max(0, shift));
  if (shift >= 0) out.set(samples, shift);
  else out.set(samples.subarray(-shift));
  return out;
}

describe("stem lag", () => {
  const song = makeTestSong({ duration: 30, phase: 1, dropAt: 10 });
  const mix = downsampleMono(song.mix, song.sampleRate, STEM_LAG_SAMPLE_RATE);

  it("measures the MP3 encoder delay of a late stem to a tenth of a millisecond", () => {
    const lateDrums = downsampleMono(delayed(song.stems.drums, 1105), song.sampleRate, STEM_LAG_SAMPLE_RATE);
    const lateSum = downsampleMono(delayed(song.mix, 1105), song.sampleRate, STEM_LAG_SAMPLE_RATE);

    const drumsOnly = measureStemLag(mix, lateDrums, STEM_LAG_SAMPLE_RATE);
    const allStems = measureStemLag(mix, lateSum, STEM_LAG_SAMPLE_RATE);

    expect(drumsOnly!.seconds).toBeCloseTo(1105 / 44100, 4);
    expect(allStems!.seconds).toBeCloseTo(1105 / 44100, 4);
    expect(allStems!.correlation).toBeGreaterThan(0.95);
  });

  it("measures an early stem and finds no lag in an aligned one", () => {
    const early = downsampleMono(delayed(song.mix, -441), song.sampleRate, STEM_LAG_SAMPLE_RATE);
    expect(measureStemLag(mix, early, STEM_LAG_SAMPLE_RATE)!.seconds).toBeCloseTo(-0.01, 4);
    expect(Math.abs(measureStemLag(mix, mix, STEM_LAG_SAMPLE_RATE)!.seconds)).toBeLessThan(1e-4);
  });

  it("gives no lag for silence or for a stem unrelated to the mix", () => {
    expect(measureStemLag(mix, new Float32Array(mix.length), STEM_LAG_SAMPLE_RATE)).toBeNull();
    const other = makeTestSong({ duration: 30, bpm0: 97, bpm1: 97, phase: 2, seed: 99, vocalPhrases: [] });
    const unrelated = downsampleMono(other.stems.vocals, other.sampleRate, STEM_LAG_SAMPLE_RATE);
    expect(measureStemLag(mix, unrelated, STEM_LAG_SAMPLE_RATE)).toBeNull();
  });

  it("drops a late stem's lead-in and pads an early one to the song's length", () => {
    const samples = Float32Array.from([1, 2, 3, 4, 5, 6]);
    expect(Array.from(alignStem(samples, 10, 0.2, 5))).toEqual([3, 4, 5, 6, 0]);
    expect(Array.from(alignStem(samples, 10, -0.1, 5))).toEqual([0, 1, 2, 3, 4]);
    expect(alignStem(samples, 10, 0, 6)).toBe(samples);
  });
});
