import { join } from "node:path";
import type { Engine, NotebookCell, NotebookDocument, NotebookGridSlot } from "videobook-engine";
import { notebookGridTag } from "videobook-engine/notebook-grid";
import { sanitizeArtifactLabel } from "../artifact-label.js";
import { probeVideo } from "../ffmpeg.js";
import type { ProbeResult } from "../ffmpeg.js";
import { logger } from "../logger.js";
import { registerMediaProbe } from "../notebook-media-ops.js";
import { sourceCellForPostedArtifact } from "../notebook-published-post.js";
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
  edgeTargetInput?: string;
};

const UNPLACED: RenderedCellPlacement = { cell_id: null, address: null };
const RENDERED_VIDEO = "original.mp4";

const DERIVED_TARGET_INPUT_BY_OPERATION: Readonly<Record<string, string>> = {
  caption_video: "subtitles",
  render_captions: "subtitles",
  video_graphics: "graphics",
  render_graphics: "graphics",
  auto_edit: "edit",
  edit_video: "edit",
  render_auto_edit: "edit",
  remove_video_graphics: "cleanup",
  goal_prepare: "cleanup",
};

function derivedEdgeTargetInput(input: RenderedCellInput): string {
  if (typeof input.edgeTargetInput === "string" && input.edgeTargetInput.length > 0) {
    return input.edgeTargetInput;
  }
  const sourceOperation = typeof input.inputs.sourceOperation === "string"
    ? input.inputs.sourceOperation
    : undefined;
  return (sourceOperation ? DERIVED_TARGET_INPUT_BY_OPERATION[sourceOperation] : undefined)
    ?? DERIVED_TARGET_INPUT_BY_OPERATION[input.operation]
    ?? "segment";
}

function renderedSourceCell(notebook: NotebookDocument, input: RenderedCellInput): NotebookCell | null {
  const preferredCellId = typeof input.inputs.sourceCellId === "string" && input.inputs.sourceCellId.length > 0
    ? input.inputs.sourceCellId
    : undefined;
  if (preferredCellId) {
    return findNotebookSourceCell(notebook, input.sourceArtifactId, preferredCellId);
  }
  return sourceCellForPostedArtifact(notebook, input.sourceArtifactId)
    ?? findNotebookSourceCell(notebook, input.sourceArtifactId);
}

function withSourceCellId(cell: NotebookCell, sourceArtifactId: string, sourceCellId: string | null): NotebookCell {
  if (!sourceCellId || sourceCellId === cell.id) return cell;
  if (cell.inputs?.sourceArtifactId !== sourceArtifactId) return cell;
  if (cell.inputs?.sourceCellId === sourceCellId) return cell;
  return { ...cell, inputs: { ...cell.inputs, sourceCellId } };
}

function versionedCell(cell: NotebookCell, artifactId: string, sourceArtifactId: string, sourceCellId: string | null): NotebookCell {
  const previous = Array.isArray(cell.inputs?.outputVersionArtifactIds)
    ? cell.inputs.outputVersionArtifactIds.filter((value): value is string => typeof value === "string")
    : [];
  const versions = [...new Set([...previous, ...(cell.outputArtifactId ? [cell.outputArtifactId] : []), artifactId])];
  const updated: NotebookCell = {
    ...cell,
    outputArtifactId: artifactId,
    inputs: { ...cell.inputs, outputVersionArtifactIds: versions, state: "completed" },
  };
  return withSourceCellId(updated, sourceArtifactId, sourceCellId);
}

function placeOutput(
  engine: Engine,
  notebook: NotebookDocument,
  input: RenderedCellInput,
  label: string,
  sourceCellId: string | null,
): { notebook: NotebookDocument; cell: NotebookCell } {
  const placed = notebook.cells.find((cell) => cell.outputArtifactId === input.outputArtifactId);
  if (placed) {
    const updated = withSourceCellId(placed, input.sourceArtifactId, sourceCellId);
    if (updated === placed) return { notebook, cell: placed };
    return {
      notebook: { ...notebook, cells: notebook.cells.map((candidate) => (candidate.id === updated.id ? updated : candidate)) },
      cell: updated,
    };
  }
  const destination = input.destination(notebook);
  if (destination.existing) {
    const cell = versionedCell(destination.existing, input.outputArtifactId, input.sourceArtifactId, sourceCellId);
    return { notebook: { ...notebook, cells: notebook.cells.map((candidate) => (candidate.id === cell.id ? cell : candidate)) }, cell };
  }
  const cell = engine.notebooks.createCell({
    type: "video",
    label,
    slot: destination.slot,
    outputArtifactId: input.outputArtifactId,
    inputs: {
      ...input.inputs,
      ...(sourceCellId ? { sourceCellId } : {}),
      state: "completed",
    },
  });
  return { notebook: { ...notebook, cells: [...destination.cells, cell] }, cell };
}

function withDerivedEdge(
  engine: Engine,
  notebook: NotebookDocument,
  sourceId: string,
  targetId: string,
  targetInput: string,
): NotebookDocument {
  if (notebook.edges.some((edge) => edge.target === targetId && edge.targetInput === targetInput)) {
    return notebook;
  }
  const legacySegment = targetInput !== "segment"
    ? notebook.edges.find((edge) => edge.source === sourceId && edge.target === targetId && edge.targetInput === "segment")
    : undefined;
  if (legacySegment) {
    return {
      ...notebook,
      edges: notebook.edges.map((edge) => (edge.id === legacySegment.id ? { ...edge, targetInput } : edge)),
    };
  }
  const edge = engine.notebooks.createEdge({ source: sourceId, target: targetId, targetInput });
  return { ...notebook, edges: [...notebook.edges, edge] };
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
    const source = renderedSourceCell(notebook, input);
    const result = placeOutput(engine, notebook, input, label, source?.id ?? null);
    placement.cell_id = result.cell.id;
    placement.address = notebookGridTag(result.cell.slot);
    if (!source || source.id === result.cell.id) return result.notebook;
    if (result.cell.inputs?.sourceArtifactId !== input.sourceArtifactId) return result.notebook;
    return withDerivedEdge(engine, result.notebook, source.id, result.cell.id, derivedEdgeTargetInput(input));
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
