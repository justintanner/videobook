import type { Engine } from "videobook-engine";
import { concatSourceRanges } from "../notebook-media-ops.js";
import { registerJobHandler } from "../queue.js";
import type { VideoRange } from "../video-cut-ranges.js";

export type CutVideoRangesPayload = {
  type: "cut_video_ranges";
  sourceAssetId: string;
  outputs: Array<{ title: string; keepRanges: VideoRange[]; removeAudio?: boolean }>;
  bookId: string;
};

export type CutVideoRangesResult = Array<{ artifactId: string; durationSeconds: number }>;

export function registerCutVideoRangesJob(engine: Engine): void {
  registerJobHandler("cut_video_ranges", async (payload): Promise<CutVideoRangesResult> => {
    const { sourceAssetId, outputs } = payload as CutVideoRangesPayload;
    const results: CutVideoRangesResult = [];
    for (const { title, keepRanges, removeAudio } of outputs) {
      results.push(await concatSourceRanges(engine, sourceAssetId, keepRanges, title, removeAudio));
    }
    return results;
  });
}
