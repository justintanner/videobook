import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createEngine } from "videobook-engine";
import { getApiKey } from "../api-key.js";
import { probeVideo } from "../ffmpeg.js";
import { songMedia } from "../lyric-video/media.js";
import { elevenLabsClient } from "../media/elevenlabs-client.js";
import { testBudget } from "../test-budget.js";
import { finishWords, mapAlignment } from "./align.js";
import { alignmentPlan, songAlignment } from "./alignment.js";

const SPEECH_MODEL = "eleven_multilingual_v2";
const SPEECH_VOICE = "JBFqnCBsd6RMkjVDRZzb";
const LINES = ["the quick brown fox jumps over the lazy dog", "she sells sea shells by the sea shore"];

const apiKey = getApiKey("ELEVENLABS_API_KEY");
if (!apiKey) throw new Error("Set ELEVENLABS_API_KEY to run the forced alignment live test");

describe("forced alignment live", () => {
  it("aligns a spoken clip made with the catalog speech model, word by word and line by line", async () => {
    const dir = await mkdtemp(join(tmpdir(), "videobook-align-live-"));
    const engine = createEngine({ rootDir: dir, initialBookName: "align-live" });
    try {
      const provider = elevenLabsClient({ apiKey, timeout: testBudget(120_000) });
      const speech = await provider.v1.textToSpeech(SPEECH_VOICE, { text: LINES.join(". "), model_id: SPEECH_MODEL });
      const clip = await engine.artifacts.create("audio", "Spoken clip");
      if (!clip.ok) throw new Error(clip.error.message);
      const written = await engine.files.write(clip.value.artifactId, "original.mp3", Buffer.from(speech));
      if (!written.ok) throw new Error(written.error.message);
      const song = await songMedia(engine, clip.value.artifactId);
      const probe = await probeVideo(song.path);
      const durationSeconds = probe.audioDuration ?? probe.duration;

      const plan = await alignmentPlan(engine, song, null, LINES);
      expect(plan).toMatchObject({ source: "mix", cached: false, text: LINES.join("\n") });
      const aligned = await songAlignment(engine, song.artifactId, plan, { lagSeconds: 0, durationSeconds }, new AbortController().signal);
      const mapped = mapAlignment(LINES, aligned.document.response);
      const words = finishWords(mapped.words, LINES);

      expect(aligned.aligned).toBe(true);
      expect(mapped.via).toBe("words");
      expect(words.words).toHaveLength(17);
      expect(words.words.every((word) => word.src === "fa" && word.t0 !== null && word.t1 !== null && word.t1 > word.t0)).toBe(true);
      expect(words.words.every((word, k) => k === 0 || word.t0! >= words.words[k - 1]!.t0!)).toBe(true);
      expect(words.words.at(-1)!.t1!).toBeLessThanOrEqual(durationSeconds + 0.05);
      expect(words.lines[1]!.t0!).toBeGreaterThan(words.lines[0]!.t1! - 0.05);
      expect(Number.isFinite(aligned.document.response.loss)).toBe(true);
      expect((await alignmentPlan(engine, song, null, LINES)).cached).toBe(true);
    } finally {
      engine.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, testBudget(300_000));
});
