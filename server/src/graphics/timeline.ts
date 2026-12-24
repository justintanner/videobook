import { mkdir } from "node:fs/promises";
import type { Engine, Sequence } from "videobook-engine";
import { activeSequence, sequenceDurationFrames } from "../active-sequence.js";
import { withNotebookMutation } from "../notebook-mutations.js";
import type { GraphicsDraft } from "./drafts.js";
import { readGraphicsDraft, TIMELINE_DRAFT, writeGraphicsDraft } from "./drafts.js";
import type { GraphicsEdit } from "./edits.js";
import { GraphicsServiceError } from "./errors.js";
import { graphicsDocumentImages } from "./images.js";
import type { GraphicsDocument, GraphicsFrame, GraphicsLayer, GraphicsTiming } from "./model.js";
import { emptyGraphicsDocument, MAX_GRAPHICS_LAYERS } from "./model.js";
import { drawnImageLayers, graphicsImagePath, graphicsImageSize } from "./render.js";
import { renderGraphicsStills } from "./render-stills.js";
import type { GraphicsImage } from "./service.js";
import { bookGraphicsImages, defaultDocument, nextDocument, requireBookImages } from "./service.js";
import { graphicsStillGroups } from "./stills.js";
import { graphicsTemplateImageIds } from "./templates.js";
import type { GraphicsOverlay } from "./timeline-overlay.js";
import { graphicsOverlay } from "./timeline-overlay.js";
import { graphicsDocumentOnFrameGrid, requestedLayerWindow, resolveLayerTiming } from "./timing.js";

export type TimelineGraphics = { revision: string; document: GraphicsDocument };
export type TimelineSubtitle = { start: number; end: number; text: string };

type TimelineGraphicsRead = TimelineGraphics & { saved: boolean; updated_at: string | null };
type TimelineGraphicsReadWithImages = TimelineGraphicsRead & { images: Record<string, GraphicsImage> };
type TimelineGraphicsUpdate = { expectedRevision: string; edits?: readonly GraphicsEdit[]; document?: unknown };
type TimelineGraphicsIssue = { code: string; message: string; layerId: string };

type TimelineOverlayInput = {
  document: GraphicsDocument;
  frame: GraphicsFrame;
  durationSeconds: number;
  frameRate: Sequence["frameRate"];
  firstInput: number;
  base: string;
  output: string;
  outputDir: string;
  signal: AbortSignal;
};

function readTimelineGraphics(engine: Engine): TimelineGraphicsRead {
  const saved = readGraphicsDraft(engine, TIMELINE_DRAFT);
  const current = saved ?? defaultDocument(emptyGraphicsDocument());
  return { saved: saved !== null, revision: current.revision, updated_at: saved?.updatedAt ?? null, document: current.document };
}

export async function readTimelineGraphicsWithImages(engine: Engine): Promise<TimelineGraphicsReadWithImages> {
  const read = readTimelineGraphics(engine);
  const raw = await bookGraphicsImages(engine, graphicsTemplateImageIds(read.document));
  const entries = await Promise.all(Object.entries(raw).map(async ([id, info]) => {
    if (info.width !== null && info.height !== null) return [id, info] as const;
    const path = await graphicsImagePath(engine, id);
    const size = path ? await graphicsImageSize(path).catch(() => null) : null;
    return [id, { ...info, width: info.width ?? size?.width ?? null, height: info.height ?? size?.height ?? null }] as const;
  }));
  return { ...read, images: Object.fromEntries(entries) };
}

function endAfterLastCue(layers: GraphicsLayer[]): number {
  const last = Math.max(0, ...layers.map(({ timing }) => timing.end ?? timing.start ?? 0));
  const longestTail = Math.max(0, ...layers.map(({ timing }) => timing.tail ?? 0));
  return last + longestTail;
}

function boundarySeconds(value: number): number {
  return Number(Math.max(0, value).toFixed(9));
}

function overlapIssue(document: GraphicsDocument, durationSeconds: number): TimelineGraphicsIssue | null {
  if (document.layers.length <= MAX_GRAPHICS_LAYERS) return null;
  const visible = document.layers.filter((layer) => layer.visible);
  const tailEnd = durationSeconds || endAfterLastCue(visible);
  const edges = visible.flatMap(({ id, timing }) => {
    const tail = timing.start === null && timing.end === null && timing.tail !== null;
    const window = requestedLayerWindow(timing, tail ? tailEnd : Infinity);
    const start = boundarySeconds(window.start);
    const end = boundarySeconds(window.end);
    if (end <= start) return [];
    return [{ time: start, delta: 1, id }, { time: end, delta: -1, id }];
  });
  edges.sort((a, b) => a.time - b.time || a.delta - b.delta);
  let count = 0;
  for (const edge of edges) {
    count += edge.delta;
    if (count > MAX_GRAPHICS_LAYERS) return {
      code: "GRAPHICS_OVERLAP_LIMIT",
      message: `At most ${MAX_GRAPHICS_LAYERS} visible timeline layers can overlap. Layer ${edge.id} exceeds that limit at ${edge.time} seconds.`,
      layerId: edge.id,
    };
  }
  return null;
}

export function updateTimelineGraphics(engine: Engine, input: TimelineGraphicsUpdate): Promise<GraphicsDraft> {
  return withNotebookMutation(`graphics:${TIMELINE_DRAFT}:${engine.book.get().bookId}`, async () => {
    const current = readTimelineGraphics(engine);
    if (current.revision !== input.expectedRevision) {
      throw new GraphicsServiceError("conflict", "The timeline's graphics changed somewhere else. Read them again before editing.", { revision: current.revision });
    }
    const next = nextDocument(current.document, input, "timeline");
    const sequence = activeSequence(engine);
    const seconds = sequenceDurationFrames(sequence) * sequence.frameRate.denominator / sequence.frameRate.numerator;
    const overlap = overlapIssue(next, seconds);
    if (overlap) throw new GraphicsServiceError("invalid", overlap.message, { layer_id: overlap.layerId });
    requireBookImages(engine, next, graphicsTemplateImageIds(current.document));
    return writeGraphicsDraft(engine, TIMELINE_DRAFT, next);
  });
}

export function timelineGraphicsForExport(engine: Engine): TimelineGraphics | null {
  const { revision, document } = readTimelineGraphics(engine);
  return document.layers.length > 0 ? { revision, document } : null;
}

export async function timelineGraphicsIssues(
  engine: Engine,
  document: GraphicsDocument,
  durationSeconds: number,
): Promise<{ errors: TimelineGraphicsIssue[]; warnings: TimelineGraphicsIssue[] }> {
  const images = drawnImageLayers(document, durationSeconds);
  const paths = await Promise.all(images.map((layer) => graphicsImagePath(engine, layer.artifactId)));
  const errors: TimelineGraphicsIssue[] = images.filter((_layer, index) => paths[index] === null).map((layer) => ({
    code: "MISSING_GRAPHICS_IMAGE",
    message: `Layer ${layer.id} shows ${layer.artifactId}, which is no longer an image in this book`,
    layerId: layer.id,
  }));
  const overlap = overlapIssue(document, durationSeconds);
  if (overlap) errors.push(overlap);
  const warnings = document.layers
    .filter((layer) => layer.visible && !resolveLayerTiming(layer.timing, durationSeconds))
    .map((layer) => ({
      code: "GRAPHICS_OUTSIDE_TIMELINE",
      message: `Layer ${layer.id} is timed outside the timeline, so the export does not draw it`,
      layerId: layer.id,
    }));
  return { errors, warnings };
}

export async function timelineGraphicsOverlay(engine: Engine, input: TimelineOverlayInput): Promise<GraphicsOverlay | null> {
  const { durationSeconds, frame, frameRate, outputDir, signal } = input;
  const fps = frameRate.numerator / frameRate.denominator;
  const document = graphicsDocumentOnFrameGrid(input.document, fps);
  if (graphicsStillGroups(document, durationSeconds).length === 0) return null;
  await mkdir(outputDir, { recursive: true });
  const images = await graphicsDocumentImages(engine, document, durationSeconds);
  const { groups } = await renderGraphicsStills({ document, frame, durationSeconds, fps, images, outputDir, signal });
  return graphicsOverlay({ ...input, stills: groups });
}

function hasWindow(timing: GraphicsTiming): boolean {
  return timing.start !== null || timing.end !== null || timing.tail !== null;
}

export function timelineGraphicsSubtitles(document: GraphicsDocument, durationSeconds: number): TimelineSubtitle[] {
  return document.layers.flatMap((layer) => {
    if (layer.kind !== "text" || !layer.visible || !hasWindow(layer.timing)) return [];
    const timing = resolveLayerTiming(layer.timing, durationSeconds);
    const text = layer.items.flatMap((item) => item.text.split("\n")).map((line) => line.trim()).filter(Boolean).join("\n");
    return timing && text ? [{ start: timing.start, end: timing.end, text }] : [];
  });
}
