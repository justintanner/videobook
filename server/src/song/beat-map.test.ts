import { describe, expect, it } from "vitest";
import {
  buildBeatMap,
  combSearch,
  downbeatVote,
  DRUM_HOP,
  DRUM_SAMPLE_RATE,
  drumFeatures,
  fitWindow,
  MIX_SAMPLE_RATE,
  rescoreTempoCandidates,
  rms24,
  variableBeats,
  windowMax,
} from "./beat-map.js";
import { downsampleMono, percentile } from "./dsp.js";
import { estimateTempo, melOnsetEnvelope } from "./onset-envelope.js";
import { scoreBeats } from "./score.js";
import { beatTimes, makeTestSong, TEST_SONG_SAMPLE_RATE } from "./test-song.js";

function nearestErrors(truth: readonly number[], detected: readonly number[]): number[] {
  return truth.map((t) => {
    let best = Infinity;
    for (const d of detected) {
      const err = Math.abs(d - t);
      if (err < best) best = err;
    }
    return best;
  });
}

function makeWhiteNoise(durationSeconds: number, seed: number): Float32Array {
  const n = Math.trunc(durationSeconds * MIX_SAMPLE_RATE);
  const out = new Float32Array(n);
  let state = seed >>> 0;
  for (let i = 0; i < n; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out[i] = (state / 4294967296) * 2 - 1;
  }
  return out;
}

describe("song beat-map core", () => {
  it("tracks a 120 to 124 BPM tempo ramp with the drum stem", () => {
    const song = makeTestSong({ duration: 40, bpm0: 120, bpm1: 124, phase: 1, dropAt: 20 });
    expect(song.sampleRate).toBe(TEST_SONG_SAMPLE_RATE);
    expect(song.kicks.length).toBe(song.beats.length);
    expect(song.snares.length).toBeGreaterThan(20);
    expect(song.hats.length).toBe(song.beats.length - 1);

    const drums = downsampleMono(song.stems.drums, song.sampleRate, DRUM_SAMPLE_RATE);
    const result = buildBeatMap({ mix: song.mix, drums });

    expect(result.source).toBe("beatmap-v1");
    expect(result.stems).toBe("stems");
    expect(result.low_confidence).toBe(false);
    expect(result.snapped_share).toBeGreaterThan(0.9);
    expect(result.duration).toBeCloseTo(40, 1);
    expect(result.sections).toEqual([]);
    expect(result.beats[result.beats.length - 1]!).toBeLessThanOrEqual(result.duration);
    expect(result.rms24.length).toBe(Math.ceil(40 * 24));
    expect(result.tempo_start).toBeLessThan(result.tempo_end);
    expect(result.tempo_start).toBeGreaterThan(119);
    expect(result.tempo_end).toBeLessThan(125);
    expect(result.tempo.length).toBeGreaterThanOrEqual(5);

    const inner = song.beats.filter((t) => t > 2 && t < 38);
    const errors = nearestErrors(inner, result.beats);
    expect(percentile(errors, 50)).toBeLessThan(0.012);
    const within30 = errors.filter((e) => e < 0.03).length / errors.length;
    expect(within30).toBeGreaterThan(0.95);

    const scored = scoreBeats(inner, result.beats, 0.03);
    expect(scored.recall).toBeGreaterThan(0.95);
    expect(scored.medianAbsErrorSeconds).not.toBeNull();
    expect(scored.medianAbsErrorSeconds!).toBeLessThan(0.012);
  });

  it("finds accented downbeats at each of the four phases with 1.0 vote share", () => {
    for (const phase of [0, 1, 2, 3]) {
      const song = makeTestSong({ duration: 40, bpm0: 120, bpm1: 124, phase, dropAt: 20 });
      const drums = downsampleMono(song.stems.drums, song.sampleRate, DRUM_SAMPLE_RATE);
      const result = buildBeatMap({ mix: song.mix, drums });
      const innerDown = song.downbeats.filter((t) => t > 2 && t < 38);
      const errors = nearestErrors(innerDown, result.downbeats);
      const shareRight = errors.filter((e) => e < 0.03).length / errors.length;
      expect(shareRight).toBeGreaterThanOrEqual(0.99);
      expect(result.downbeat_votes.kick.share).toBe(1.0);
      expect(result.downbeat_method).toBe("kick");
    }
  });

  it("keeps the bar phase unchanged under loud backbeat claps on 2 and 4", () => {
    const song = makeTestSong({
      duration: 40,
      bpm0: 120,
      bpm1: 124,
      phase: 2,
      dropAt: 20,
      backbeatClaps: true,
    });
    const drums = downsampleMono(song.stems.drums, song.sampleRate, DRUM_SAMPLE_RATE);
    const result = buildBeatMap({ mix: song.mix, drums });
    const innerDown = song.downbeats.filter((t) => t > 2 && t < 38);
    const errors = nearestErrors(innerDown, result.downbeats);
    expect(errors.filter((e) => e < 0.03).length / errors.length).toBeGreaterThanOrEqual(0.99);
    expect(result.downbeat_votes.kick.share).toBe(1.0);
  });

  it("votes correctly when the low-passed kick peaks 30 ms after the beat", () => {
    const fr = 100.0;
    const beats = Array.from({ length: 64 }, (_, i) => 0.5 + 0.5 * i);
    const kick = new Float64Array(4000);
    for (let j = 0; j < beats.length; j += 1) {
      const b = beats[j]!;
      const amp = j % 4 === 2 ? 1.0 : 0.6;
      kick[Math.round((b + 0.03) * fr)] = amp;
      kick[Math.round(b * fr)] = j % 4 === 1 ? 0.7 : 0.05;
    }
    const vote = downbeatVote(beats, kick, fr);
    expect(vote.phase).toBe(2);
    expect(vote.blocks).toEqual([2, 2]);
    expect(vote.share).toBe(1.0);

    const wmax = windowMax(kick, [beats[2]!], fr);
    expect(wmax[0]).toBeCloseTo(1.0, 12);
  });

  it("handles a drumless 10 s intro with at least 80 % of beats within 30 ms", () => {
    const song = makeTestSong({
      duration: 40,
      bpm0: 120,
      bpm1: 124,
      phase: 1,
      dropAt: 20,
      drumStartSeconds: 10,
    });
    const drums = downsampleMono(song.stems.drums, song.sampleRate, DRUM_SAMPLE_RATE);
    const result = buildBeatMap({ mix: song.mix, drums });
    const inner = song.beats.filter((t) => t > 2 && t < 38);
    const errors = nearestErrors(inner, result.beats);
    const within30 = errors.filter((e) => e < 0.03).length / errors.length;
    expect(within30).toBeGreaterThanOrEqual(0.8);
    expect(result.low_confidence).toBe(false);
  });

  it("rescores a busy mix whose tempo seed lands on two thirds of the real tempo", () => {
    const song = makeTestSong({ duration: 40, bpm0: 120, bpm1: 124, phase: 1, dropAt: 20 });
    const busyMix = Float32Array.from(song.mix);
    const sr = song.sampleRate;
    const perTwoThirds = 60.0 / 80.8;
    const burstLen = Math.trunc(0.08 * sr);
    for (let t = 0.25; t < song.duration - 0.5; t += perTwoThirds) {
      const i0 = Math.round(t * sr);
      for (let k = 0; k < burstLen && i0 + k < busyMix.length; k += 1) {
        const tt = k / sr;
        const burst = 0.55 * (
          Math.sin(2 * Math.PI * 440 * tt)
          + Math.sin(2 * Math.PI * 880 * tt)
          + Math.sin(2 * Math.PI * 1760 * tt)
          + Math.sin(2 * Math.PI * 3520 * tt)
        ) * Math.exp(-tt * 35);
        busyMix[i0 + k] = busyMix[i0 + k]! + burst;
      }
    }

    const rawEnv = melOnsetEnvelope(busyMix, { sampleRate: sr, aggregate: "median" });
    const rawSeed = estimateTempo(rawEnv.envelope, { sampleRate: sr });
    expect(rawSeed).toBeLessThan(90);

    const drums = downsampleMono(song.stems.drums, sr, DRUM_SAMPLE_RATE);
    const feats = drumFeatures(drums, DRUM_SAMPLE_RATE);
    const rescored = rescoreTempoCandidates(feats.flux, feats.frameRate, rawSeed);
    expect(rescored.multiplier).toBeCloseTo(1.5, 6);
    expect(rescored.bpm).toBeGreaterThan(119);
    expect(rescored.bpm).toBeLessThan(125);

    const result = buildBeatMap({ mix: busyMix, drums });
    const inner = song.beats.filter((t) => t > 2 && t < 38);
    const errors = nearestErrors(inner, result.beats);
    expect(errors.filter((e) => e < 0.03).length / errors.length).toBeGreaterThanOrEqual(0.95);
    expect(percentile(errors, 50)).toBeLessThan(0.012);
    expect(result.low_confidence).toBe(false);
  });

  it("rejects silence and marks noise and mix-only inputs as low_confidence", () => {
    const silence = new Float32Array(MIX_SAMPLE_RATE * 5);
    expect(() => buildBeatMap({ mix: silence })).toThrow(/silent/i);
    expect(() => buildBeatMap({ mix: new Float32Array(0) })).toThrow(/empty/i);

    const white = makeWhiteNoise(40, 42);
    const whiteResult = buildBeatMap({
      mix: white,
      drums: downsampleMono(white, MIX_SAMPLE_RATE, DRUM_SAMPLE_RATE),
    });
    expect(whiteResult.low_confidence).toBe(true);

    const song = makeTestSong({ duration: 40, bpm0: 120, bpm1: 124, phase: 1 });
    const mixOnly = buildBeatMap({ mix: song.mix });
    expect(mixOnly.stems).toBe("mix");
    expect(mixOnly.low_confidence).toBe(true);
    expect(mixOnly.notes.some((n) => n.includes("no drum stem"))).toBe(true);
    expect(mixOnly.beats.length).toBeGreaterThan(40);
  });

  it("supports short global-grid songs, manual overrides, and low-level primitives", () => {
    const shortSong = makeTestSong({ duration: 12, bpm0: 120, bpm1: 120, phase: 1, dropAt: 6 });
    const shortDrums = downsampleMono(shortSong.stems.drums, shortSong.sampleRate, DRUM_SAMPLE_RATE);
    const shortRes = buildBeatMap({ mix: shortSong.mix, drums: shortDrums }, { downbeatPhase: 3, beatPad0: true });
    expect(shortRes.downbeat_phase).toBe(3);
    expect(shortRes.downbeat_method).toBe("manual");
    expect(shortRes.beats[0]).toBe(0);
    expect(shortRes.tempo.length).toBe(1);

    const analysisGrid = buildBeatMap(
      { mix: shortSong.mix, drums: shortDrums },
      { beatgrid: "analysis", bpmHint: 120 },
    );
    expect(analysisGrid.tempo_fits).toEqual([]);
    expect(Math.abs(analysisGrid.bpm - 120)).toBeLessThan(1);

    const feats = drumFeatures(shortDrums, DRUM_SAMPLE_RATE);
    expect(feats.frameRate).toBeCloseTo(DRUM_SAMPLE_RATE / DRUM_HOP, 10);
    expect(variableBeats(feats.flux, feats.frameRate, 115, 125)).toBeNull();
    const fit = fitWindow(feats.flux, feats.frameRate, 0, 115, 125, 10);
    expect(Math.abs(fit.bpm - 120)).toBeLessThan(1.5);

    const env = melOnsetEnvelope(shortSong.mix, { aggregate: "median" });
    const comb = combSearch(env.envelope, env.times, shortSong.duration, 120);
    expect(Math.abs(60 / comb.period - 120)).toBeLessThan(1);

    const r24 = rms24(shortSong.mix, shortSong.sampleRate, shortSong.duration);
    expect(r24.length).toBe(Math.ceil(shortSong.duration * 24));
    expect(Math.max(...r24)).toBeCloseTo(1, 3);

    const rampTimes = beatTimes(10, 120, 124);
    expect(rampTimes[0]).toBe(0.5);
    expect(rampTimes[rampTimes.length - 1]!).toBeLessThanOrEqual(9.6);
  });
});
