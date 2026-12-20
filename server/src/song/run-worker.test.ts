import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { testBudget } from "../test-budget.js";
import { DRUM_SAMPLE_RATE } from "./beat-map.js";
import { downsampleMono, percentile } from "./dsp.js";
import { runBeatMapWorker } from "./run-worker.js";
import { scoreBeats } from "./score.js";
import { makeTestSong } from "./test-song.js";

const execFileAsync = promisify(execFile);

function encodeFloat32Wav(samples: Float32Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(3, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(32, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i += 1) {
    buf.writeFloatLE(samples[i]!, 44 + i * 4);
  }
  return buf;
}

describe("song analysis forked worker", () => {
  it("aborts immediately on an already-aborted signal and cancels an in-flight worker", async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      runBeatMapWorker({ kind: "samples", mix: new Float32Array(44100) }, preAborted.signal),
    ).rejects.toThrow();

    const song = makeTestSong({ duration: 120, bpm0: 120, bpm1: 124, phase: 1, dropAt: 40 });
    const drums = downsampleMono(song.stems.drums, song.sampleRate, DRUM_SAMPLE_RATE);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 50);
    try {
      await expect(
        runBeatMapWorker({ kind: "samples", mix: song.mix, drums }, controller.signal),
      ).rejects.toThrow(/cancelled/i);
    } finally {
      clearTimeout(timer);
    }
  }, testBudget(15_000));

  it("analyses a 5-minute synthetic song within a 30 s testBudget", async () => {
    const song = makeTestSong({ duration: 300, bpm0: 120, bpm1: 124, phase: 1, dropAt: 60 });
    const drums = downsampleMono(song.stems.drums, song.sampleRate, DRUM_SAMPLE_RATE);

    const start = performance.now();
    const result = await runBeatMapWorker(
      { kind: "samples", mix: song.mix, drums },
      new AbortController().signal,
    );
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(testBudget(30_000));
    expect(result.low_confidence).toBe(false);
    expect(result.tempo_start).toBeLessThan(result.tempo_end);

    const inner = song.beats.filter((t) => t > 2 && t < 298);
    const scored = scoreBeats(inner, result.beats, 0.03);
    expect(scored.recall).toBeGreaterThan(0.95);
    expect(scored.medianAbsErrorSeconds).not.toBeNull();
    expect(scored.medianAbsErrorSeconds!).toBeLessThan(0.012);

    const innerDown = song.downbeats.filter((t) => t > 2 && t < 298);
    const downErrors = innerDown.map((t) => Math.min(...result.downbeats.map((d) => Math.abs(d - t))));
    expect(percentile(downErrors, 50)).toBeLessThan(0.015);
    expect(downErrors.filter((e) => e < 0.03).length / downErrors.length).toBeGreaterThan(0.95);
  }, testBudget(60_000));

  it("decodes audio files in the worker and runs the benchmark script against reference beats.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "videobook-song-worker-"));
    try {
      const song = makeTestSong({ duration: 30, bpm0: 120, bpm1: 124, phase: 1, dropAt: 15 });
      const mixPath = join(dir, "song.wav");
      const stemsDir = join(dir, "stems");
      const refDir = join(dir, "ref");
      await writeFile(mixPath, encodeFloat32Wav(song.mix, song.sampleRate));
      const { mkdir } = await import("node:fs/promises");
      await mkdir(stemsDir, { recursive: true });
      await mkdir(refDir, { recursive: true });
      const drumsPath = join(stemsDir, "drums.wav");
      await writeFile(drumsPath, encodeFloat32Wav(song.stems.drums, song.sampleRate));

      const workerResult = await runBeatMapWorker(
        { kind: "files", mixPath, drumsPath },
        new AbortController().signal,
      );
      expect(workerResult.low_confidence).toBe(false);
      expect(workerResult.stems).toBe("stems");

      await writeFile(
        join(refDir, "beats.json"),
        JSON.stringify({
          beats: workerResult.beats,
          downbeats: workerResult.downbeats,
          downbeat_phase: workerResult.downbeat_phase,
          bpm: workerResult.bpm,
          tempo_start: workerResult.tempo_start,
          tempo_end: workerResult.tempo_end,
        }),
      );

      const { stdout } = await execFileAsync(
        process.execPath,
        ["--import", "tsx", "scripts/benchmark-song-analysis.ts", mixPath, stemsDir, refDir],
        { timeout: testBudget(30_000) },
      );
      const parsed = JSON.parse(stdout) as {
        comparison: {
          within10ms: { recall: number };
          within30ms: { recall: number };
          barPhase: { match: boolean };
          tempo: { actual: number; reference: number };
        };
      };
      expect(parsed.comparison.within10ms.recall).toBe(1);
      expect(parsed.comparison.within30ms.recall).toBe(1);
      expect(parsed.comparison.barPhase.match).toBe(true);
      expect(parsed.comparison.tempo.actual).toBe(parsed.comparison.tempo.reference);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, testBudget(45_000));
});
