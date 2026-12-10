import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine } from "videobook-engine";
import { captionMediaSource } from "../captions/source.js";
import { probeVideo } from "../ffmpeg.js";
import { burnGraphics } from "../graphics/burn.js";
import { writeGraphicsDraft } from "../graphics/drafts.js";
import { graphicsCanvas, ORIGINAL_GRAPHICS_FRAME } from "../graphics/frame.js";
import { graphicsDocumentImages } from "../graphics/images.js";
import { parseGraphicsDocument, type GraphicsDocument, type GraphicsLayer } from "../graphics/model.js";
import {
  burnedLayers,
  GRAPHICS_RENDER_JOB,
  GRAPHICS_SOURCE_OPERATION,
  graphicsRenderDestination,
  type GraphicsProvenance,
} from "../graphics/render.js";
import { renderGraphicsStills } from "../graphics/render-stills.js";
import { placeRenderedCell, writeRenderedVideo } from "../jobs/_render-output.js";
import { processVideoFiles } from "../jobs/process-video.js";
import { audioProvenanceFields, clearStaleAudioArtifacts } from "./remake-audio.js";
import type { TrendingRemakeAudioRecord, TrendingRemakePlan } from "./types.js";

const SCRATCH_PREFIX = "videobook-remake-graphics-";
const OUTPUT_NAME = "graphics.mp4";
const timing = { enter: "fade", exit: "fade", start: null, end: null, tail: null, fade: 0 } as const;

function headlineLayers(plan: TrendingRemakePlan): GraphicsLayer[] {
  const edge = plan.sourceTextPosition;
  if (edge !== "top" && edge !== "bottom") return [];
  return [
    {
      id: "l1",
      name: "Shade",
      visible: true,
      opacity: 1,
      timing,
      kind: "scrim",
      edge,
      height: 0.35,
      color: "#000000",
      strength: 0.6,
    },
    {
      id: "l2",
      name: "Headline",
      visible: true,
      opacity: 1,
      timing,
      kind: "text",
      position: { anchor: edge, x: 0.5, y: edge === "top" ? 0 : 0.88, space: "safe" },
      width: 0.9,
      align: "center",
      gap: 0.012,
      plate: { color: "#FFFFFF", opacity: 1, paddingX: 0.02, paddingY: 0.012, radius: 0.5, border: false },
      items: [
        {
          id: "t1",
          text: plan.headlineTh.trim(),
          slot: "headline",
          font: "display",
          size: 0.08,
          color: "#000000",
          case: "upper",
          maxLines: 3,
          icon: null,
          accent: "none",
          outline: false,
          shadow: true,
        },
      ],
    },
  ];
}

export function buildRemakeGraphicsDocument(input: {
  plan: TrendingRemakePlan;
  creditLine: string | null;
  ownHandle: string | null;
}): GraphicsDocument {
  const layers = headlineLayers(input.plan);
  if (input.creditLine && input.creditLine.trim().length > 0) {
    layers.push({
      id: "l3",
      name: input.ownHandle?.trim() || "Credit",
      visible: true,
      opacity: 0.53,
      timing,
      kind: "text",
      position: { anchor: "center", x: 0.29574, y: 0.97564, space: "safe" },
      width: 0.9,
      align: "center",
      gap: 0.012,
      plate: null,
      items: [
        {
          id: "t2",
          text: input.creditLine.trim(),
          slot: null,
          font: "heavy",
          size: 0.049,
          color: "#FFFFFF",
          case: "none",
          maxLines: 2,
          icon: "tiktok",
          accent: "none",
          outline: false,
          shadow: true,
        },
      ],
    });
  }
  const parsed = parseGraphicsDocument({ version: 1, layers, nextId: 4 });
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.document;
}

export async function renderRemakeGraphics(input: {
  engine: Engine;
  bookId: string;
  notebookId: string;
  scheduleId: string;
  sourceArtifactId: string;
  label: string;
  document: GraphicsDocument;
  requestId: string;
  outputArtifactId: string;
  audio?: TrendingRemakeAudioRecord;
  signal: AbortSignal;
}): Promise<{
  requestId: string;
  outputArtifactId: string;
  cellId: string;
  address: string | null;
}> {
  const { engine, bookId, notebookId, scheduleId, sourceArtifactId, document, signal } = input;
  const { requestId, outputArtifactId } = input;
  const source = await captionMediaSource(engine, sourceArtifactId);
  writeGraphicsDraft(engine, sourceArtifactId, document, ORIGINAL_GRAPHICS_FRAME);

  const renderedAt = new Date().toISOString();

  const scratch = await mkdtemp(join(tmpdir(), SCRATCH_PREFIX));
  try {
    const probe = await probeVideo(source.path, { signal });
    const durationSeconds = probe.videoDuration;
    const images = await graphicsDocumentImages(engine, document, durationSeconds);
    const { groups } = await renderGraphicsStills({
      fps: probe.fps,
      document,
      frame: graphicsCanvas(source, ORIGINAL_GRAPHICS_FRAME),
      durationSeconds,
      images,
      outputDir: scratch,
      signal,
    });
    const outputPath = join(scratch, OUTPUT_NAME);
    await burnGraphics({
      videoPath: source.path, outputPath, stills: groups, probe, signal,
      framing: ORIGINAL_GRAPHICS_FRAME, quality: "visually-lossless",
    });
    signal.throwIfAborted();
    await clearStaleAudioArtifacts(engine, outputArtifactId);
    await writeRenderedVideo(engine, outputArtifactId, outputPath, source, signal);
    const provenance: GraphicsProvenance = {
      requestId,
      sourceArtifactId,
      sourceHash: source.mediaHash,
      output: "new",
      renderedAt,
      layers: burnedLayers(document, durationSeconds),
      frame: ORIGINAL_GRAPHICS_FRAME,
    };
    const writtenProv = await engine.metadata.artifacts.write(outputArtifactId, "graphics", provenance);
    if (!writtenProv.ok) throw new Error(writtenProv.error.message);
    const snapshot = await engine.files.write(outputArtifactId, "graphics.json", JSON.stringify(document, null, 2));
    if (!snapshot.ok) throw new Error(snapshot.error.message);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }

  const manifest = await engine.files.manifest(outputArtifactId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  await processVideoFiles(engine, {
    type: "process_video",
    videoPath: join(manifest.value.path, "original.mp4"),
    assetId: outputArtifactId,
    assetDir: manifest.value.path,
    bookId,
    provenance: {
      origin: "graphics",
      request_id: requestId,
      rendered_at: renderedAt,
      ...(input.audio ? audioProvenanceFields(input.audio) : {}),
      transcribe: false,
    },
    skipDownstreamJobs: true,
    skipAssetTagging: true,
    preserveAudioArtifacts: true,
  }, signal);

  const placement = await placeRenderedCell(engine, {
    notebookId,
    operation: GRAPHICS_RENDER_JOB,
    sourceArtifactId,
    outputArtifactId,
    fallbackLabel: input.label,
    destination: (notebook) => graphicsRenderDestination(notebook, sourceArtifactId),
    inputs: {
      sourceOperation: GRAPHICS_SOURCE_OPERATION,
      sourceArtifactId,
      trendingRemakeScheduleId: scheduleId,
      workflowRole: "trending-remake-finished",
    },
  });
  if (!placement.cell_id) {
    throw new Error(placement.warning ?? "Failed to place finished remake graphics cell");
  }
  return {
    requestId,
    outputArtifactId,
    cellId: placement.cell_id,
    address: placement.address,
  };
}
