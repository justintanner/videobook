import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { graphicsFadeFilters, opaqueBox, unionBox } from "./burn.js";
import type { GraphicsFrame } from "./model.js";
import type { RenderedGraphicsStill } from "./render-stills.js";
import { graphicsTimingFrameRange } from "./timing.js";

export type GraphicsOverlay = { inputArgs: string[]; filters: string[] };

type GraphicsOverlayInput = {
  stills: readonly RenderedGraphicsStill[];
  frame: GraphicsFrame;
  frameRate: { numerator: number; denominator: number };
  firstInput: number;
  base: string;
  output: string;
  outputDir: string;
  signal: AbortSignal;
};

type OverlayWindow = { first: number; end: number; still: RenderedGraphicsStill };
type OverlayImage = { frame: number; path: string };

function overlayTracks(stills: readonly RenderedGraphicsStill[], fps: number): OverlayWindow[][] {
  const tracks: OverlayWindow[][] = [];
  for (const still of stills) {
    const { firstFrame: first, endFrame: end } = graphicsTimingFrameRange(still.timing, fps);
    if (end <= first) continue;
    let index = tracks.length;
    while (index > 0 && !tracks[index - 1].some((other) => first < other.end && end > other.first)) index--;
    tracks[index] ??= [];
    tracks[index].push({ first, end, still });
  }
  return tracks.map((track) => track.sort((a, b) => a.first - b.first));
}

function windowImages({ still, first }: OverlayWindow, fps: number): OverlayImage[] {
  if (!still.transitions?.length) return [{ frame: first, path: still.path }];
  const images = still.transitions.flatMap((transition) => transition.paths.map((path, i) => ({
    frame: Math.round(transition.start * fps) + i, path,
  })));
  const start = Math.ceil((still.timing.start + still.timing.fadeIn) * fps - 1e-7);
  const end = Math.ceil((still.timing.end - still.timing.fadeOut) * fps - 1e-7);
  if (end > start) images.push({ frame: start, path: still.path });
  return images.sort((a, b) => a.frame - b.frame);
}

function playlist(images: OverlayImage[], end: number, fps: number): string {
  const lines = ["ffconcat version 1.0"];
  for (const [i, image] of images.entries()) {
    const name = basename(image.path);
    if (!/^[\w-]+\.png$/u.test(name)) throw new Error("Invalid graphics still filename.");
    const frames = (images[i + 1]?.frame ?? end) - image.frame;
    lines.push(`file ${name}`, `option framerate ${fps}`, `duration ${(frames / fps).toFixed(6)}`);
  }
  lines.push(`file ${basename(images.at(-1)!.path)}`, `option framerate ${fps}`);
  return lines.join("\n") + "\n";
}

function trackFrames(track: OverlayWindow[], fps: number) {
  const images: OverlayImage[] = [];
  const fades: string[] = [];
  const timestamps = ["PTS-STARTPTS", String(track[0].first)];
  let length = 0;
  for (const [index, window] of track.entries()) {
    const gap = index > 0 ? window.first - track[index - 1].end : 0;
    if (gap > 0) timestamps.push(`${gap}*gte(PTS,${length})`);
    const offset = window.first - length;
    for (const { frame, path } of windowImages(window, fps)) images.push({ frame: frame - offset, path });
    const end = window.end - offset;
    if (!window.still.transitions?.length) {
      const timing = window.still.timing;
      const enable = `:enable='between(n,${length},${end - 1})'`;
      fades.push(...graphicsFadeFilters(timing, timing.start, timing.end).map((filter) => filter + enable));
    }
    length = end;
  }
  const filters = [
    ...(fades.length ? [`fps=${fps}`] : []),
    `setpts='${timestamps.join("+")}'`,
    ...fades,
  ];
  return { images, length, filters };
}

export async function graphicsOverlay(input: GraphicsOverlayInput): Promise<GraphicsOverlay | null> {
  const fps = input.frameRate.numerator / input.frameRate.denominator;
  const inputArgs: string[] = [];
  const filters: string[] = [];
  let previous = input.base;
  let source = input.firstInput;
  for (const [index, track] of overlayTracks(input.stills, fps).entries()) {
    const frames = trackFrames(track, fps);
    let box = null;
    for (const image of frames.images) {
      input.signal.throwIfAborted();
      box = unionBox(box, await opaqueBox(image.path, input.frame));
    }
    if (!box) continue;
    const path = join(input.outputDir, `track-${index}.ffconcat`);
    await writeFile(path, playlist(frames.images, frames.length, fps));
    const chain = [
      "format=rgba", `crop=${box.width}:${box.height}:${box.left}:${box.top}`,
      ...frames.filters,
    ];
    const enable = track.map(({ first, end }) => `between(n,${first},${end - 1})`).join("+");
    const next = `vg${index}`;
    inputArgs.push("-threads", "1", "-f", "concat", "-safe", "0", "-i", path);
    filters.push(`[${source}:v]${chain.join(",")}[g${index}]`);
    filters.push(`[${previous}][g${index}]overlay=${box.left}:${box.top}:format=auto:enable='${enable}'[${next}]`);
    previous = next;
    source++;
  }
  if (!filters.length) return null;
  filters.push(`[${previous}]null[${input.output}]`);
  return { inputArgs, filters };
}
