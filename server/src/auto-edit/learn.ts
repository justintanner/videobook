import type { AutoEditSourceMedia } from "./drafts.js";
import { analysisGrid, decodeAnalysisClip, MAX_LEARN_SECONDS } from "./learn-frames.js";
import { matchReferenceFrames, type FrameLook } from "./learn-match.js";
import { segmentFrameMatches } from "./learn-segments.js";
import {
  learnStyleFromSegments,
  type LearnedSegmentKind,
  type LearnedStyleBody,
  type LearnedStylePreferences,
} from "./learn-style.js";
import type { SegmentZoom } from "./plan.js";
import type { AutoEditAnchors } from "./style.js";

const ASPECT_TOLERANCE = 0.02;

export type LearnMedia = Pick<
  AutoEditSourceMedia,
  "artifactId" | "sourceHash" | "path" | "fps" | "frames" | "width" | "height" | "durationSeconds"
>;

interface FrameRange {
  start_frame: number;
  end_frame: number;
  start: number;
  end: number;
}

export interface LearnedSegmentView {
  kind: LearnedSegmentKind;
  beat_id: string | null;
  output: FrameRange;
  source: FrameRange;
  speed: number;
  zoom: SegmentZoom | null;
  look: FrameLook;
  has_look: boolean;
  score: number;
}

interface LearnClipView {
  artifact_id: string;
  source_hash: string;
  fps: number;
  frames: number;
  duration: number;
}

export interface AutoEditLearnResult {
  reference: LearnClipView;
  source: LearnClipView;
  band: { top: number; bottom: number };
  segments: LearnedSegmentView[];
  unmatched: FrameRange[];
  style: LearnedStyleBody;
  anchors: AutoEditAnchors | null;
  preferences: LearnedStylePreferences;
  warnings: string[];
}

function rounded(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function range(start: number, end: number, fps: number): FrameRange {
  return { start_frame: start, end_frame: end, start: rounded(start / fps), end: rounded(end / fps) };
}

function clipView(media: LearnMedia, frames: number): LearnClipView {
  return {
    artifact_id: media.artifactId,
    source_hash: media.sourceHash,
    fps: media.fps,
    frames,
    duration: rounded(media.durationSeconds),
  };
}

function checkLearnable(reference: LearnMedia, source: LearnMedia): void {
  for (const [label, media] of [["reference edit", reference], ["raw source", source]] as const) {
    if (media.durationSeconds > MAX_LEARN_SECONDS) {
      throw new Error(`The ${label} is ${Math.round(media.durationSeconds)} s long; learning works on clips up to ${MAX_LEARN_SECONDS} s.`);
    }
  }
  const referenceAspect = reference.width / reference.height;
  const sourceAspect = source.width / source.height;
  if (Math.abs(referenceAspect - sourceAspect) > ASPECT_TOLERANCE * sourceAspect) {
    throw new Error("The reference edit and its raw source have different shapes; learning needs the same aspect ratio.");
  }
}

export async function learnAutoEditStyle(
  reference: LearnMedia,
  source: LearnMedia,
  signal?: AbortSignal,
): Promise<AutoEditLearnResult> {
  checkLearnable(reference, source);
  const grid = analysisGrid(source.width, source.height);
  const sourceClip = await decodeAnalysisClip(source.path, { fps: source.fps, frames: source.frames, grid, signal });
  const referenceClip = await decodeAnalysisClip(reference.path, { fps: reference.fps, frames: reference.frames, grid, signal });
  const matched = await matchReferenceFrames(referenceClip, sourceClip, signal);
  const timing = { referenceFps: reference.fps, sourceFps: source.fps, sourceFrames: sourceClip.count };
  const { segments, unmatched } = segmentFrameMatches(matched.frames, timing);
  const draft = learnStyleFromSegments(segments, timing);
  return {
    reference: clipView(reference, referenceClip.count),
    source: clipView(source, sourceClip.count),
    band: { top: rounded(matched.band.top), bottom: rounded(matched.band.bottom) },
    segments: segments.map((segment, index) => ({
      kind: draft.kinds[index]!,
      beat_id: draft.beatIds[index] ?? null,
      output: range(segment.outputStart, segment.outputEnd, reference.fps),
      source: range(segment.sourceStart, segment.sourceEnd, source.fps),
      speed: segment.speed,
      zoom: segment.zoom,
      look: segment.look,
      has_look: segment.look !== "none",
      score: rounded(segment.score, 4),
    })),
    unmatched: unmatched.map((gap) => range(gap.outputStart, gap.outputEnd, reference.fps)),
    style: draft.style,
    anchors: draft.anchors,
    preferences: draft.preferences,
    warnings: draft.warnings,
  };
}
