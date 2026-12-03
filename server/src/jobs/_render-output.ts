import { join } from "node:path";
import type { Engine, NotebookCell, NotebookDocument, NotebookGridSlot } from "videobook-engine";
import { notebookGridTag } from "videobook-engine/notebook-grid";
import { sanitizeArtifactLabel } from "../artifact-label.js";
import { probeVideo } from "../ffmpeg.js";
import type { ProbeResult } from "../ffmpeg.js";
import { logger } from "../logger.js";
import { registerMediaProbe } from "../notebook-media-ops.js";
import { findNotebookSourceCell } from "../notebook-source-target.js";
import { renderNotebookTarget, type RenderNotebookTarget } from "../render-requests.js";
import { mutateNotebook } from "../notebook-mutations.js";
import { queue } from "../queue.js";
import { extractVideoPoster } from "../video-poster.js";
import type { RenderSource } from "./_render-transcripts.js";
import { adoptSourceTranscripts } from "./_render-transcripts.js";

export type RenderedCellPlacement = { cell_id: string | null; address: string | null; warning?: string };

type RenderedCellInput = RenderNotebookTarget & {
  operation: string;
  sourceArtifactId: string;
  outputArtifactId: string;
  fallbackLabel: string;
  destination: (notebook: NotebookDocument) => { existing: NotebookCell | null; slot: NotebookGridSlot; cells: NotebookCell[] };
  inputs: Record<string, unknown>;
};

const UNPLACED: RenderedCellPlacement = { cell_id: null, address: null };
const RENDERED_VIDEO = "original.mp4";

function versionedCell(cell: NotebookCell, artifactId: string): NotebookCell {
  const previous = Array.isArray(cell.inputs?.outputVersionArtifactIds)
    ? cell.inputs.outputVersionArtifactIds.filter((value): value is string => typeof value === "string")
    : [];
  const versions = [...new Set([...previous, ...(cell.outputArtifactId ? [cell.outputArtifactId] : []), artifactId])];
  return { ...cell, outputArtifactId: artifactId, inputs: { ...cell.inputs, outputVersionArtifactIds: versions, state: "completed" } };
}

function placeOutput(engine: Engine, notebook: NotebookDocument, input: RenderedCellInput, label: string): { notebook: NotebookDocument; cell: NotebookCell } {
  const placed = notebook.cells.find((cell) => cell.outputArtifactId === input.outputArtifactId);
  if (placed) return { notebook, cell: placed };
  const destination = input.destination(notebook);
  if (destination.existing) {
    const cell = versionedCell(destination.existing, input.outputArtifactId);
    return { notebook: { ...notebook, cells: notebook.cells.map((candidate) => (candidate.id === cell.id ? cell : candidate)) }, cell };
  }
  const cell = engine.notebooks.createCell({
    type: "video",
    label,
    slot: destination.slot,
    outputArtifactId: input.outputArtifactId,
    inputs: { ...input.inputs, state: "completed" },
  });
  return { notebook: { ...notebook, cells: [...destination.cells, cell] }, cell };
}

export async function placeRenderedCell(engine: Engine, input: RenderedCellInput): Promise<RenderedCellPlacement> {
  const target = input.placementWarning ? input : renderNotebookTarget(engine, input.sourceArtifactId, input.notebookId);
  if (!target.notebookId) return { ...UNPLACED, warning: target.placementWarning };
  const artifact = engine.artifacts.get(input.outputArtifactId);
  const label = artifact.ok
    ? (sanitizeArtifactLabel(artifact.value.label) || input.fallbackLabel)
    : input.fallbackLabel;
  const placement: RenderedCellPlacement = { ...UNPLACED };
  const written = await mutateNotebook(engine, target.notebookId, input.operation, (notebook) => {
    const result = placeOutput(engine, notebook, input, label);
    placement.cell_id = result.cell.id;
    placement.address = notebookGridTag(result.cell.slot);
    if (result.cell.inputs?.sourceArtifactId !== input.sourceArtifactId) return result.notebook;
    const source = findNotebookSourceCell(notebook, input.sourceArtifactId);
    if (!source || result.notebook.edges.some((edge) => edge.target === result.cell.id && edge.targetInput === "segment")) return result.notebook;
    const edge = engine.notebooks.createEdge({ source: source.id, target: result.cell.id, targetInput: "segment" });
    return { ...result.notebook, edges: [...result.notebook.edges, edge] };
  }, { sourceArtifactId: input.sourceArtifactId, outputArtifactId: input.outputArtifactId }, { artifactId: input.outputArtifactId });
  if (!written.ok) throw new Error(written.error.message);
  return placement;
}

export function sourceCellPlacement(engine: Engine, notebookId: string | null, sourceArtifactId: string): RenderedCellPlacement {
  const notebook = notebookId ? engine.notebooks.read(notebookId) : null;
  const cell = notebook?.ok ? notebook.value.cells.find((entry) => entry.outputArtifactId === sourceArtifactId) : undefined;
  return cell ? { cell_id: cell.id, address: notebookGridTag(cell.slot) } : UNPLACED;
}

export async function writeRenderedVideo(engine: Engine, artifactId: string, path: string, source: RenderSource, signal: AbortSignal): Promise<ProbeResult> {
  const probe = await probeVideo(path, { signal });
  const written = await engine.files.writeFromPath(artifactId, RENDERED_VIDEO, path);
  if (!written.ok) throw new Error(written.error.message);
  const transcripts = await adoptSourceTranscripts(engine, { source, artifactId, videoPath: path, probe, signal });
  await registerMediaProbe(engine, artifactId, RENDERED_VIDEO, probe, transcripts);
  const poster = await engine.files.write(artifactId, "original.jpg", await extractVideoPoster(path, probe.videoDuration, signal));
  if (!poster.ok) throw new Error(poster.error.message);
  return probe;
}

export async function processRenderedVideo(
  engine: Engine,
  bookId: string,
  artifactId: string,
  provenance: Record<string, unknown>,
  options: { skipAssetTagging?: boolean } = {},
): Promise<void> {
  try {
    const manifest = await engine.files.manifest(artifactId);
    if (!manifest.ok) throw new Error(manifest.error.message);
    await queue.enqueue(`process-video-${artifactId}-${Date.now()}`, {
      type: "process_video",
      videoPath: join(manifest.value.path, RENDERED_VIDEO),
      assetId: artifactId,
      assetDir: manifest.value.path,
      bookId,
      provenance,
      skipDownstreamJobs: true,
      ...(options.skipAssetTagging ? { skipAssetTagging: true } : {}),
      preserveAudioArtifacts: true,
    });
  } catch (error) {
    logger.warn("process-video-enqueue-failed", { jobType: "process_video", artifactId, error });
  }
}
