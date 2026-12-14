import type {
  Engine,
  NotebookCell,
  NotebookDocument,
} from "videobook-engine";
import {
  findVideoFile,
  notebookGridTag,
  resolveNotebookCellArtifactId,
} from "videobook-engine";
import { join } from "node:path";
import { v7 as uuidv7 } from "uuid";
import { mutateNotebook } from "./notebook-mutations.js";
import { resolveAudioExtractionRange } from "./notebook-media-ops.js";
import { probeVideo } from "./ffmpeg.js";
import {
  EXTRACT_AUDIO_OUTPUT_ROLE,
  EXTRACT_FRAME_OUTPUT_ROLE,
  findGenerationMediaOutput,
  normalizeLegacyExtractCells,
} from "./notebook-cell-outputs.js";
import { placeDerivedCell } from "./notebook-rounds-placement.js";
import { resolvePublishedPostSourceCell } from "./notebook-published-post.js";
import {
  notebookCellFingerprint,
  notebookCellMediaType,
} from "./jobs/run-notebook.js";
import type { ExtractNotebookFramePayload } from "./jobs/extract-notebook-frame.js";
import type { ExtractNotebookAudioPayload } from "./jobs/extract-notebook-audio.js";
import { queue } from "./queue.js";
import type { ToolResult } from "./tools/tool-def.js";
import { toolError } from "./tools/_shared.js";

type FrameMode = "first" | "time" | "last";

type ExtractionTargetArgs = {
  asset_id?: string;
  notebook_id?: string;
  cell_id?: string;
  label?: string;
  expected_revision?: string;
};

type ExtractionTarget =
  | { kind: "asset"; assetId: string }
  | { kind: "cell"; notebookId: string; cellId: string };

type NotebookExtractionTarget = {
  bookId: string;
  notebookId: string;
  cellId: string;
  label?: string;
  expectedRevision?: string;
};

type NotebookFrameExtraction = NotebookExtractionTarget & {
  frameMode: FrameMode;
  timestampSeconds?: number;
};

type NotebookAudioExtraction = NotebookExtractionTarget & {
  startSeconds?: number;
  durationSeconds?: number;
};

type ResolvedSource = {
  source: NotebookCell;
  sourceArtifactId: string;
};

type ExtractedCellRequest = {
  operation: string;
  runId: string;
  cell: Pick<NotebookCell, "type" | "label" | "inputs">;
  details: Record<string, unknown>;
};

type AudioRange = { startSeconds: number; durationSeconds?: number };

function cellTarget(args: ExtractionTargetArgs, cellId: string): ExtractionTarget | string {
  if (args.asset_id !== undefined) return "Pass asset_id or cell_id, not both";
  if (args.notebook_id === undefined) return "cell_id requires notebook_id";
  return { kind: "cell", notebookId: args.notebook_id, cellId };
}

function assetTarget(args: ExtractionTargetArgs): ExtractionTarget | string {
  if (args.asset_id === undefined) return "Pass asset_id, or notebook_id with cell_id";
  if (args.label !== undefined || args.expected_revision !== undefined) {
    return "label and expected_revision require notebook_id with cell_id";
  }
  return { kind: "asset", assetId: args.asset_id };
}

export function resolveExtractionTarget(args: ExtractionTargetArgs): ExtractionTarget | string {
  return args.cell_id === undefined ? assetTarget(args) : cellTarget(args, args.cell_id);
}

function frameLabel(mode: FrameMode, timestampSeconds?: number): string {
  if (mode === "first") return "First frame";
  if (mode === "last") return "Last frame";
  return `Frame at ${timestampSeconds}s`;
}

function audioLabel(startSeconds?: number): string {
  return startSeconds === undefined ? "Extracted audio" : `Audio ${startSeconds}s`;
}

function effectiveVideoSource(
  document: NotebookDocument,
  cell: NotebookCell,
): NotebookCell {
  const holder = resolvePublishedPostSourceCell(document, cell);
  const output = findGenerationMediaOutput(document, holder);
  return output?.outputCell ?? holder;
}

function staleRevision(engine: Engine, expectedRevision?: string): string | null {
  return expectedRevision !== undefined && expectedRevision !== engine.head
    ? `Stale notebook revision: expected ${expectedRevision}`
    : null;
}

function resolveVideoSource(
  engine: Engine,
  target: NotebookExtractionTarget,
): ResolvedSource | string {
  const stale = staleRevision(engine, target.expectedRevision);
  if (stale) return stale;
  const read = engine.notebooks.read(target.notebookId);
  if (!read.ok) return read.error.message;
  const document = normalizeLegacyExtractCells(read.value);
  const requested = document.cells.find((cell) => cell.id === target.cellId);
  if (!requested) return `Source cell not found: ${target.cellId}`;
  const source = effectiveVideoSource(document, requested);
  if (notebookCellMediaType(source) !== "video" || source.type === "split_video") {
    return `${notebookGridTag(source.slot)} is not a video-producing cell`;
  }
  const sourceArtifactId = resolveNotebookCellArtifactId(document, source);
  if (!sourceArtifactId) {
    return `${notebookGridTag(source.slot)} has no video to extract from yet`;
  }
  return { source, sourceArtifactId };
}

function withExtractedCell(
  engine: Engine,
  target: NotebookExtractionTarget,
  source: NotebookCell,
  request: ExtractedCellRequest,
  placement: { cell: NotebookCell | null },
): (notebook: NotebookDocument) => NotebookDocument {
  return (notebook) => {
    const stale = staleRevision(engine, target.expectedRevision);
    if (stale) throw new Error(stale);
    const anchor = notebook.cells.find((cell) => cell.id === source.id);
    if (!anchor) throw new Error(`Source cell not found: ${source.id}`);
    const placed = placeDerivedCell(notebook, anchor.id);
    const cell = engine.notebooks.createCell({
      ...request.cell,
      slot: placed.slot,
      inputs: { ...request.cell.inputs, sourceCellId: anchor.id, state: "queued" },
    });
    const edge = engine.notebooks.createEdge({
      source: anchor.id,
      target: cell.id,
      targetInput: "segment",
    });
    placement.cell = cell;
    const queuedAt = new Date().toISOString();
    return {
      ...notebook,
      cells: [...placed.cells, cell],
      edges: [...notebook.edges, edge],
      execution: {
        ...(notebook.execution ?? {}),
        [cell.id]: {
          fingerprint: notebookCellFingerprint(notebook, cell),
          status: "queued",
          runId: request.runId,
          startedAt: queuedAt,
          updatedAt: queuedAt,
          tool: "ffmpeg",
        },
      },
    };
  };
}

async function placeExtractedCell(
  engine: Engine,
  target: NotebookExtractionTarget,
  source: NotebookCell,
  request: ExtractedCellRequest,
): Promise<NotebookCell | string> {
  const placement: { cell: NotebookCell | null } = { cell: null };
  const result = await mutateNotebook(
    engine,
    target.notebookId,
    request.operation,
    withExtractedCell(engine, target, source, request, placement),
    { sourceCellId: source.id, ...request.details, runId: request.runId },
  );
  if (!result.ok) return result.error.message;
  return placement.cell ?? "Extracted cell was not created";
}

function acceptedResult(
  cell: NotebookCell,
  source: NotebookCell,
  notebookId: string,
  identifiers: { jobId: string; runId: string },
  message: string,
): ToolResult {
  return {
    content: [{
      type: "text" as const,
      text: JSON.stringify({
        cell_id: cell.id,
        address: notebookGridTag(cell.slot),
        job_id: identifiers.jobId,
        run_id: identifiers.runId,
        notebook_id: notebookId,
        source_cell_id: source.id,
        source_address: notebookGridTag(source.slot),
        message,
      }),
    }],
  };
}

export async function extractNotebookFrame(
  engine: Engine,
  request: NotebookFrameExtraction,
): Promise<ToolResult> {
  const { frameMode, timestampSeconds } = request;
  const resolved = resolveVideoSource(engine, request);
  if (typeof resolved === "string") return toolError(resolved);
  const { source, sourceArtifactId } = resolved;
  const runId = uuidv7();
  const cell = await placeExtractedCell(engine, request, source, {
    operation: "extract_notebook_frame",
    runId,
    cell: {
      type: "image",
      label: request.label || frameLabel(frameMode, timestampSeconds),
      inputs: {
        mediaRole: EXTRACT_FRAME_OUTPUT_ROLE,
        frameMode,
        ...(timestampSeconds === undefined ? {} : { timestampSeconds }),
      },
    },
    details: { frameMode },
  });
  if (typeof cell === "string") return toolError(cell);

  const address = notebookGridTag(cell.slot);
  const jobId = `extract-notebook-frame-${cell.id}`;
  const payload: ExtractNotebookFramePayload = {
    type: "extract_notebook_frame",
    bookId: request.bookId,
    notebookId: request.notebookId,
    cellId: cell.id,
    runId,
    sourceCellId: source.id,
    sourceArtifactId,
    frameMode,
    ...(timestampSeconds === undefined ? {} : { timestampSeconds }),
    title: `${address} · ${frameMode} frame`,
  };
  await queue.enqueue(jobId, payload as unknown as Record<string, unknown>);
  return acceptedResult(cell, source, request.notebookId, { jobId, runId }, `Extracting ${frameMode} frame into ${address}`);
}

async function audioRangeError(
  engine: Engine,
  sourceArtifactId: string,
  audioRange: AudioRange | undefined,
): Promise<string | null> {
  try {
    const manifest = await engine.files.manifest(sourceArtifactId);
    if (!manifest.ok) throw new Error(manifest.error.message);
    const file = findVideoFile(manifest.value.files);
    if (!file) throw new Error("Source has no video file");
    resolveAudioExtractionRange(await probeVideo(join(manifest.value.path, file.name)), audioRange);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function requestedAudioRange(request: NotebookAudioExtraction): AudioRange | undefined {
  const { startSeconds, durationSeconds } = request;
  if (startSeconds === undefined && durationSeconds === undefined) return undefined;
  return { startSeconds: startSeconds ?? 0, ...(durationSeconds === undefined ? {} : { durationSeconds }) };
}

export async function extractNotebookAudio(
  engine: Engine,
  request: NotebookAudioExtraction,
): Promise<ToolResult> {
  const { startSeconds, durationSeconds } = request;
  const resolved = resolveVideoSource(engine, request);
  if (typeof resolved === "string") return toolError(resolved);
  const { source, sourceArtifactId } = resolved;
  const audioRange = requestedAudioRange(request);
  const rangeError = await audioRangeError(engine, sourceArtifactId, audioRange);
  if (rangeError) return toolError(rangeError);

  const runId = uuidv7();
  const cell = await placeExtractedCell(engine, request, source, {
    operation: "extract_notebook_audio",
    runId,
    cell: {
      type: "audio",
      label: request.label || audioLabel(startSeconds),
      inputs: {
        mediaRole: EXTRACT_AUDIO_OUTPUT_ROLE,
        ...(startSeconds === undefined ? {} : { startSeconds }),
        ...(durationSeconds === undefined ? {} : { durationSeconds }),
        ...(audioRange === undefined ? {} : { audioRange }),
      },
    },
    details: {},
  });
  if (typeof cell === "string") return toolError(cell);

  const address = notebookGridTag(cell.slot);
  const jobId = `extract-notebook-audio-${cell.id}`;
  const payload: ExtractNotebookAudioPayload = {
    type: "extract_notebook_audio",
    bookId: request.bookId,
    notebookId: request.notebookId,
    cellId: cell.id,
    runId,
    sourceCellId: source.id,
    sourceArtifactId,
    title: `${address} · extracted audio`,
    ...(startSeconds === undefined ? {} : { startSeconds }),
    ...(durationSeconds === undefined ? {} : { durationSeconds }),
  };
  await queue.enqueue(jobId, payload as unknown as Record<string, unknown>);
  return acceptedResult(cell, source, request.notebookId, { jobId, runId }, `Extracting audio into ${address}`);
}
