import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { downsampleMono } from "./dsp.js";
import type { HitsAudio, HitsResult } from "./hits.js";
import { analyseHits, HITS_SAMPLE_RATE } from "./hits.js";
import { scoreBeats } from "./score.js";
import type { TestSongOptions, TestSongResult } from "./test-song.js";
import { makeTestSong } from "./test-song.js";

interface ClaudiaHits {
  kick: number[];
  snare: number[];
  hat: number[];
  hits: HitsResult["hits"];
  hits_all: HitsResult["hits_all"];
  risers: HitsResult["risers"];
  fills: HitsResult["fills"];
  vocal_entries: number[];
  kick_click: { backbeat: number | null; kept_on_kicks: number };
}

const SONG: TestSongOptions = { duration: 40, bpm0: 120, bpm1: 124, phase: 1, dropAt: 20 };

function hitsAudio(song: TestSongResult): HitsAudio {
  const down = (samples: Float32Array) => downsampleMono(samples, song.sampleRate, HITS_SAMPLE_RATE);
  return {
    drums: down(song.stems.drums),
    other: down(song.stems.other),
    vocals: down(song.stems.vocals),
    bass: down(song.stems.bass),
    mix: down(song.mix),
  };
}

function kickKit(claps: boolean): { audio: HitsAudio; beats: number[] } {
  const sr = HITS_SAMPLE_RATE;
  const beats = Array.from({ length: 48 }, (_, i) => 0.5 + 0.5 * i);
  const y = new Float32Array(Math.trunc((beats[beats.length - 1]! + 1) * sr));
  let state = 5;
  const noise = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 4294967296) * 2 - 1;
  };
  const kickLength = Math.trunc(0.12 * sr);
  let phase = 0;
  const kick = Array.from({ length: kickLength }, (_, i) => {
    const t = i / sr;
    phase += (2 * Math.PI * (50 + 60 * Math.exp(-t * 35))) / sr;
    return 0.8 * Math.sin(phase) * Math.exp(-t * 20);
  });
  beats.forEach((b, j) => {
    const i = Math.trunc(b * sr);
    kick.forEach((v, k) => { y[i + k]! += v; });
    for (let k = 0; k < 60; k += 1) y[i + k]! += 0.35 * noise();
    if (!claps || j % 2 === 0) return;
    let previous = noise();
    for (let k = 0; k < Math.trunc(0.1 * sr); k += 1) {
      const next = noise();
      y[i + k]! += 1.6 * (next - previous) * Math.exp((-k / sr) * 40);
      previous = next;
    }
  });
  const silent = new Float32Array(y.length);
  return { audio: { drums: y, other: silent, vocals: silent, bass: silent, mix: y }, beats };
}

function nearestError(values: readonly number[], target: number): number {
  return Math.min(...values.map((v) => Math.abs(v - target)));
}

describe("song hits", () => {
  it("finds every kick, snare and hat of a full-level kit, the drop, its riser and the vocal entries", () => {
    const song = makeTestSong({ ...SONG, kitLevelBeforeDrop: 1 });
    const result = analyseHits(hitsAudio(song), song.beats, song.downbeats);

    for (const [detected, truth] of [[result.kick, song.kicks], [result.snare, song.snares], [result.hat, song.hats]] as const) {
      const score = scoreBeats(truth, detected, 0.05);
      expect(score.precision).toBeGreaterThanOrEqual(0.95);
      expect(score.recall).toBeGreaterThanOrEqual(0.95);
    }
    expect(nearestError(result.hits.map((h) => h.t), song.dropAt)).toBeLessThan(0.1);
    expect(result.hits.every((h) => h.score >= 0 && h.score <= 1)).toBe(true);
    expect(result.risers.some((r) => r.t1 > song.dropAt - 2 && Math.abs(r.land - song.dropAt) < 0.1)).toBe(true);
    for (const start of [4, 12, 24, 32]) expect(nearestError(result.vocal_entries, start)).toBeLessThan(0.1);
    expect(result.fps).toBe(24);
    expect(result.env24.drums).toHaveLength(Math.ceil(40 * 24));
    expect(result.kick_s).toHaveLength(result.kick.length);
    expect(result.snare_s).toHaveLength(result.snare.length);
  });

  it("matches Claudia's hits.py on the song with backbeat claps", () => {
    const song = makeTestSong({ ...SONG, backbeatClaps: true });
    const result = analyseHits(hitsAudio(song), song.beats, song.downbeats);
    const reference = JSON.parse(readFileSync(new URL("./fixtures/claudia-hits-claps.json", import.meta.url), "utf8")) as ClaudiaHits;

    for (const key of ["kick", "snare", "hat", "vocal_entries"] as const) {
      const score = scoreBeats(reference[key], result[key], 0.012);
      expect(score.hits).toBe(reference[key].length);
      expect(result[key]).toHaveLength(reference[key].length);
    }
    expect(result.hits.map((h) => h.t)).toEqual(reference.hits.map((h) => h.t));
    result.hits.forEach((h, i) => expect(h.score).toBeCloseTo(reference.hits[i]!.score, 2));
    expect(result.hits_all.map((h) => h.t)).toEqual(reference.hits_all.map((h) => h.t));
    expect(result.risers).toEqual(reference.risers);
    expect(result.fills).toEqual(reference.fills);
    expect(result.kick_click.backbeat).toBe(reference.kick_click.backbeat);
    expect(result.kick_click.kept_on_kicks).toBe(reference.kick_click.kept_on_kicks);
  });

  it("keeps the claps of a four-on-the-floor song on 2 and 4", () => {
    const song = makeTestSong({ ...SONG, backbeatClaps: true, kitLevelBeforeDrop: 1 });
    const result = analyseHits(hitsAudio(song), song.beats, song.downbeats);
    const claps = song.beats.filter((_, i) => (((i - song.phase) % 4) + 4) % 4 === 1 || (((i - song.phase) % 4) + 4) % 4 === 3);

    expect(result.kick_click.backbeat).not.toBeNull();
    expect(result.kick_click.kept_on_kicks).toBeGreaterThan(0);
    expect(scoreBeats(claps, result.snare, 0.05).recall).toBeGreaterThanOrEqual(0.95);
  });

  it("drops a kick's click unless claps make a backbeat, and obeys a forced rule", () => {
    const clicks = kickKit(false);
    const auto = analyseHits(clicks.audio, clicks.beats, clicks.beats.filter((_, i) => i % 4 === 0));
    expect(auto.kick_click.backbeat).toBeNull();
    expect(auto.snare.length).toBeLessThanOrEqual(2);

    const claps = kickKit(true);
    const downbeats = claps.beats.filter((_, i) => i % 4 === 0);
    const kept = analyseHits(claps.audio, claps.beats, downbeats);
    expect(kept.kick_click.backbeat).not.toBeNull();
    expect(kept.snare.length).toBeGreaterThanOrEqual(0.8 * claps.beats.length / 2);
    expect(analyseHits(claps.audio, claps.beats, downbeats, { kick_click: true }).snare.length).toBeLessThanOrEqual(2);
    expect(analyseHits(claps.audio, claps.beats, downbeats, { kick_click: false }).snare.length).toBeGreaterThanOrEqual(kept.snare.length);
  });

  it("adds and drops hits by hand", () => {
    const song = makeTestSong(SONG);
    const audio = hitsAudio(song);
    const plain = analyseHits(audio, song.beats, song.downbeats);
    const first = plain.hits[0]!.t;
    const edited = analyseHits(audio, song.beats, song.downbeats, { add: [[16.5, 0.8]], drop: [first] });
    expect(edited.hits).toContainEqual({ t: 16.5, score: 0.8 });
    expect(edited.hits.some((h) => Math.abs(h.t - first) < 0.3)).toBe(false);
  });
});
