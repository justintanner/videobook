import type { ProbeResult } from "../ffmpeg.js";
import { DEFAULT_SCENE_MIN_SCORE, selectSceneCuts } from "../scene-cuts.js";
import { contrastCuts, detectSceneSamples } from "../scene-detect.js";

const TARGET_PORTRAIT_ASPECT = 9 / 16;
const MAX_PORTRAIT_ASPECT_DEVIATION = 0.15;
const SCENE_CUT_EDGE_MARGIN_SECONDS = 0.5;
const SCENE_CUT_STRONG_RAW_SCORE = 12;

const COMMON_ASPECT_LABELS: ReadonlyArray<{ ratio: number; label: string }> = [
  { ratio: 1, label: "1:1" },
  { ratio: 9 / 16, label: "9:16" },
  { ratio: 16 / 9, label: "16:9" },
  { ratio: 3 / 4, label: "3:4" },
  { ratio: 4 / 3, label: "4:3" },
  { ratio: 4 / 5, label: "4:5" },
  { ratio: 5 / 4, label: "5:4" },
  { ratio: 2 / 3, label: "2:3" },
  { ratio: 3 / 2, label: "3:2" },
  { ratio: 9 / 21, label: "9:21" },
  { ratio: 21 / 9, label: "21:9" },
];

export interface AspectRatioCheckPass {
  ok: true;
  displayWidth: number;
  displayHeight: number;
  aspect: number;
}

export interface AspectRatioCheckFail {
  ok: false;
  displayWidth: number;
  displayHeight: number;
  aspect: number;
  reason: string;
}

export type AspectRatioCheckResult = AspectRatioCheckPass | AspectRatioCheckFail;

export interface CutFreeWindow {
  startSeconds: number;
  endSeconds: number;
}

function formatAspectLabel(width: number, height: number): string {
  const ratio = width / height;
  for (const candidate of COMMON_ASPECT_LABELS) {
    if (Math.abs(ratio - candidate.ratio) / candidate.ratio <= 0.025) {
      return candidate.label;
    }
  }
  return `${ratio.toFixed(2)}:1`;
}

export function checkRemakeAspectRatio(
  probe: Pick<ProbeResult, "width" | "height" | "videoStream">,
): AspectRatioCheckResult {
  const video = probe.videoStream?.video;
  const rawWidth = video?.width ?? probe.width;
  const rawHeight = video?.height ?? probe.height;
  const sar = video?.pixelAspect ?? { numerator: 1, denominator: 1 };
  const rotation = video?.rotationDegrees ?? 0;
  const scaledWidth = rawWidth * (sar.numerator / sar.denominator);
  const scaledHeight = rawHeight;
  const rotated = Math.abs(rotation) % 180 === 90;
  const displayWidth = Math.round(rotated ? scaledHeight : scaledWidth);
  const displayHeight = Math.round(rotated ? scaledWidth : scaledHeight);
  if (displayWidth <= 0 || displayHeight <= 0) {
    return {
      ok: false,
      displayWidth: 0,
      displayHeight: 0,
      aspect: 0,
      reason: "Source video dimensions are missing",
    };
  }
  const aspect = displayWidth / displayHeight;
  const deviation = Math.abs(aspect - TARGET_PORTRAIT_ASPECT) / TARGET_PORTRAIT_ASPECT;
  if (deviation > MAX_PORTRAIT_ASPECT_DEVIATION) {
    const label = formatAspectLabel(displayWidth, displayHeight);
    return {
      ok: false,
      displayWidth,
      displayHeight,
      aspect,
      reason: `Source aspect ratio ${displayWidth}x${displayHeight} (${label}) is not near 9:16`,
    };
  }
  return { ok: true, displayWidth, displayHeight, aspect };
}

export function extractRemakeSceneCuts(
  samples: readonly { t: number; score: number }[],
  durationSeconds: number,
): number[] {
  if (samples.length < 3 || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return [];
  const rawCuts = contrastCuts([...samples]);
  const qualified = rawCuts.filter((cut) => {
    if (cut.score >= DEFAULT_SCENE_MIN_SCORE) return true;
    const peakRaw = samples.reduce((max, sample) => (
      Math.abs(sample.t - cut.t) <= 0.2 ? Math.max(max, sample.score) : max
    ), 0);
    return peakRaw >= SCENE_CUT_STRONG_RAW_SCORE;
  });
  if (qualified.length === 0) return [];
  const selected = selectSceneCuts(
    {
      assetId: "",
      durationSeconds,
      fps: 30,
      cuts: qualified,
      settles: [],
      filmstrip: null,
    },
    { minScore: 0, minSceneSeconds: SCENE_CUT_EDGE_MARGIN_SECONDS },
  );
  return selected.map((t) => Number(t.toFixed(2)));
}

export async function detectRemakeSceneCuts(
  videoPath: string,
  durationSeconds: number,
  signal?: AbortSignal,
): Promise<number[]> {
  const samples = await detectSceneSamples(videoPath, { signal });
  return extractRemakeSceneCuts(samples, durationSeconds);
}

export function cutFreeWindows(
  cuts: readonly number[],
  durationSeconds: number,
): CutFreeWindow[] {
  const validCuts = cuts
    .filter((t) => Number.isFinite(t) && t > 0 && t < durationSeconds)
    .sort((left, right) => left - right);
  const boundaries = [0, ...validCuts, durationSeconds];
  const spans: CutFreeWindow[] = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const startSeconds = Number(boundaries[index]!.toFixed(2));
    const endSeconds = Number(boundaries[index + 1]!.toFixed(2));
    if (endSeconds > startSeconds) {
      spans.push({ startSeconds, endSeconds });
    }
  }
  return spans;
}
