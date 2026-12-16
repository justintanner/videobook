import type { ProbeResult } from "../ffmpeg.js";

const TARGET_PORTRAIT_ASPECT = 9 / 16;
const MAX_PORTRAIT_ASPECT_DEVIATION = 0.15;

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
