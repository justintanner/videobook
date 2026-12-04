import type { TimedSequenceClip } from "videobook-engine";
import { expect, it } from "vitest";
import { clipWaveform } from "./clip-waveform.js";

it("maps trimmed source peaks through offset, speed and reverse playback at fractional fps", () => {
  const clip: TimedSequenceClip = {
    clipId: "clip", trackId: "audio", enabled: true, timelineStartFrame: 60, durationFrames: 120,
    source: {
      kind: "timed", artifactId: "source",
      range: { streamId: "audio", objectHash: "source-hash", startTick: 48_000, durationTicks: 288_000, timeBase: { numerator: 1, denominator: 48_000 } },
    },
    speed: { numerator: 3, denominator: 2 }, reverse: true, audioPolicy: "resample",
  };
  const peaks = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7];
  expect(clipWaveform(clip, peaks, 8, 30000 / 1001, 4)).toEqual([0.6, 0.5, 0.3, 0.2]);
});
