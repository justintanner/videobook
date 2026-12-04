import type { SequenceClip, TimedSequenceClip } from "videobook-engine";

function sourceTimeAtFrame(clip: TimedSequenceClip, frame: number, fps: number): number {
  const range = clip.source.range;
  const base = range.timeBase.numerator / range.timeBase.denominator;
  const elapsed = (frame - clip.timelineStartFrame) / fps * clip.speed.numerator / clip.speed.denominator;
  return clip.reverse ? (range.startTick + range.durationTicks) * base - elapsed : range.startTick * base + elapsed;
}

export function clipWaveform(clip: SequenceClip, waveform: readonly number[], sourceDuration: number, fps: number, samples = 256): number[] {
  if (clip.source.kind !== "timed" || !sourceDuration || !waveform.length) return [];
  const timed = clip as TimedSequenceClip;
  return Array.from({ length: samples }, (_, index) => {
    const start = sourceTimeAtFrame(timed, clip.timelineStartFrame + index / samples * clip.durationFrames, fps);
    const end = sourceTimeAtFrame(timed, clip.timelineStartFrame + (index + 1) / samples * clip.durationFrames, fps);
    const first = Math.max(0, Math.floor(Math.min(start, end) / sourceDuration * waveform.length));
    const last = Math.min(waveform.length, Math.max(first + 1, Math.ceil(Math.max(start, end) / sourceDuration * waveform.length)));
    let peak = 0;
    for (let bucket = first; bucket < last; bucket++) peak = Math.max(peak, waveform[bucket] ?? 0);
    return peak;
  });
}
