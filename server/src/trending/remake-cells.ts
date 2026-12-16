import type { Engine, NotebookCell, NotebookDocument } from "videobook-engine";
import { NOTEBOOK_GRID_ROW_COUNT } from "videobook-engine/notebook-grid";
import { mutateNotebook } from "../notebook-mutations.js";
import { remakeModelOptions, stepModel, type RemakeModel, type RemakeStepKind } from "./remake-models.js";
import type { TrendingRemakeClipRecord } from "./types.js";

const COLUMN = { source: 0, trim: 1, firstFrame: 2, frameGenerator: 3, frame: 4, editGenerator: 5, edit: 6 } as const;

export interface ClipCellText {
  scheduleId: string;
  label: string;
  sourceUrl: string;
  characterCellId: string;
  characterArtifactId: string;
  framePrompt: string;
  frameResolvedPrompt: string;
  editPrompt: string;
  editResolvedPrompt: string;
}

interface EdgeInput {
  source: string;
  target: string;
  targetInput: string;
}

interface ClipCells {
  cells: NotebookCell[];
  edges: EdgeInput[];
}

export class NotebookFullError extends Error {}

function nextRemakeRow(notebook: NotebookDocument): number {
  return notebook.cells.length === 0 ? 0 : Math.max(...notebook.cells.map((cell) => cell.slot.row)) + 1;
}

export function hasRemakeRow(notebook: NotebookDocument): boolean {
  return nextRemakeRow(notebook) < NOTEBOOK_GRID_ROW_COUNT;
}

function roleInputs(scheduleId: string, role: string, videoId?: string): Record<string, unknown> {
  return { trendingRemakeScheduleId: scheduleId, ...(videoId ? { trendingRemakeVideoId: videoId } : {}), workflowRole: role };
}

function sourceCells(engine: Engine, clip: TrendingRemakeClipRecord, text: ClipCellText, row: number): ClipCells {
  const tags = (role: string) => roleInputs(text.scheduleId, role, clip.videoId);
  const cells: NotebookCell[] = [];
  const edges: EdgeInput[] = [];
  if (clip.newSourceCell) {
    cells.push(engine.notebooks.createCell({
      id: clip.sourceCellId,
      type: "video",
      label: `Remake source · ${text.label}`,
      slot: { row, column: COLUMN.source },
      outputArtifactId: clip.sourceArtifactId,
      inputs: { sourceOperation: "download_video", sourceUrl: text.sourceUrl, state: "completed", ...tags("trending-remake-source") },
    }));
  }
  if (clip.workingCellId !== clip.sourceCellId) {
    const start = clip.plan.trimStartSeconds ?? 0;
    const end = clip.plan.trimEndSeconds ?? clip.plan.durationSeconds;
    cells.push(engine.notebooks.createCell({
      id: clip.workingCellId,
      type: "video",
      label: `Trim ${start}s-${end}s · muted`,
      slot: { row, column: COLUMN.trim },
      outputArtifactId: clip.workingArtifactId,
      inputs: {
        sourceCellId: clip.sourceCellId,
        sourceArtifactId: clip.sourceArtifactId,
        sourceOperation: "trim_video",
        keepRanges: [{ startSeconds: start, endSeconds: end }],
        removeAudio: true,
        state: "completed",
        ...tags("trending-remake-trim"),
      },
    }));
    edges.push({ source: clip.sourceCellId, target: clip.workingCellId, targetInput: "segment" });
  }
  cells.push(engine.notebooks.createCell({
    id: clip.firstFrameCellId,
    type: "image",
    label: `First frame · ${text.label}`,
    slot: { row, column: COLUMN.firstFrame },
    outputArtifactId: clip.firstFrameArtifactId,
    inputs: {
      sourceCellId: clip.workingCellId,
      sourceArtifactId: clip.workingArtifactId,
      sourceOperation: "extract_frame",
      frameMode: "first",
      atSeconds: 0,
      state: "completed",
      ...tags("trending-remake-first-frame"),
    },
  }));
  edges.push({ source: clip.workingCellId, target: clip.firstFrameCellId, targetInput: "segment" });
  return { cells, edges };
}

function generatorInputs(model: RemakeModel, clip: TrendingRemakeClipRecord, resolvedPrompt: string): Record<string, unknown> {
  return {
    ...(model.mode ? { generationMode: model.mode } : {}),
    generationSettings: remakeModelOptions(model, clip.plan.durationSeconds),
    resolvedPrompt,
  };
}

function modelFields(model: RemakeModel, prompt: string): Pick<NotebookCell, "prompt" | "provider" | "model" | "tool"> {
  return { prompt, provider: model.provider, model: model.model, tool: model.tool };
}

function frameCells(engine: Engine, clip: TrendingRemakeClipRecord, text: ClipCellText, row: number): ClipCells {
  const tags = (role: string) => roleInputs(text.scheduleId, role, clip.videoId);
  const model = stepModel("frame", clip.frame);
  const shared = modelFields(model, text.framePrompt);
  const generator = engine.notebooks.createCell({
    id: clip.frame.generatorCellId,
    type: "generate_image",
    label: `${model.name} · ${text.label}`,
    slot: { row, column: COLUMN.frameGenerator },
    ...shared,
    operation: model.operation,
    inputs: { ...generatorInputs(model, clip, text.frameResolvedPrompt), ...tags("trending-remake-frame-generator") },
  });
  const output = engine.notebooks.createCell({
    id: clip.frame.cellId,
    type: "image",
    label: `${model.name} frame · ${text.label}`,
    slot: { row, column: COLUMN.frame },
    ...shared,
    outputArtifactId: clip.frame.artifactId,
    inputs: {
      producerCellId: clip.frame.generatorCellId,
      mediaRole: "generate-image-output",
      runOrdinal: 1,
      runInputs: {
        image1: { cellId: clip.firstFrameCellId, artifactId: clip.firstFrameArtifactId },
        image2: { cellId: text.characterCellId, artifactId: text.characterArtifactId },
      },
      resolvedPrompt: text.frameResolvedPrompt,
      state: clip.frame.stage,
      ...tags("trending-remake-frame"),
    },
  });
  return {
    cells: [generator, output],
    edges: [
      { source: clip.firstFrameCellId, target: generator.id, targetInput: "image" },
      { source: text.characterCellId, target: generator.id, targetInput: "image_2" },
      { source: generator.id, target: output.id, targetInput: "media" },
    ],
  };
}

function editCells(engine: Engine, clip: TrendingRemakeClipRecord, text: ClipCellText, row: number): ClipCells {
  const tags = (role: string) => roleInputs(text.scheduleId, role, clip.videoId);
  const model = stepModel("edit", clip.edit);
  const shared = modelFields(model, text.editPrompt);
  const generator = engine.notebooks.createCell({
    id: clip.edit.generatorCellId,
    type: "generate_video",
    label: `${model.name} · ${text.label}`,
    slot: { row, column: COLUMN.editGenerator },
    ...shared,
    operation: model.operation,
    inputs: { ...generatorInputs(model, clip, text.editResolvedPrompt), ...tags("trending-remake-edit-generator") },
  });
  const output = engine.notebooks.createCell({
    id: clip.edit.cellId,
    type: "video",
    label: `${model.name} edit · ${text.label}`,
    slot: { row, column: COLUMN.edit },
    ...shared,
    outputArtifactId: clip.edit.artifactId,
    inputs: {
      producerCellId: clip.edit.generatorCellId,
      mediaRole: "generate-video-output",
      runOrdinal: 1,
      runInputs: {
        video1: { cellId: clip.workingCellId, artifactId: clip.workingArtifactId },
        image1: { cellId: clip.frame.cellId, artifactId: clip.frame.artifactId },
      },
      resolvedPrompt: text.editResolvedPrompt,
      state: clip.edit.stage,
      ...tags("trending-remake-edit"),
    },
  });
  return {
    cells: [generator, output],
    edges: [
      { source: clip.workingCellId, target: generator.id, targetInput: "video" },
      { source: clip.frame.cellId, target: generator.id, targetInput: "image" },
      { source: generator.id, target: output.id, targetInput: "media" },
    ],
  };
}

function clipCells(engine: Engine, clip: TrendingRemakeClipRecord, text: ClipCellText, row: number): ClipCells {
  const parts = [sourceCells(engine, clip, text, row), frameCells(engine, clip, text, row), editCells(engine, clip, text, row)];
  return { cells: parts.flatMap((part) => part.cells), edges: parts.flatMap((part) => part.edges) };
}

export async function writeClipCells(
  engine: Engine,
  notebookId: string,
  clip: TrendingRemakeClipRecord,
  text: ClipCellText,
): Promise<void> {
  const written = await mutateNotebook(engine, notebookId, "trending-remake-clip", (notebook) => {
    if (notebook.cells.some((cell) => cell.id === clip.frame.generatorCellId)) return notebook;
    const row = nextRemakeRow(notebook);
    if (row >= NOTEBOOK_GRID_ROW_COUNT) throw new NotebookFullError("The day book notebook has no free row for another clip");
    const added = clipCells(engine, clip, text, row);
    return {
      ...notebook,
      cells: [...notebook.cells, ...added.cells],
      edges: [...notebook.edges, ...added.edges.map((edge) => engine.notebooks.createEdge(edge))],
    };
  });
  if (!written.ok) throw new Error(written.error.message);
}

export async function ensureCharacterCell(
  engine: Engine,
  notebookId: string,
  scheduleId: string,
  artifactId: string,
  label: string,
): Promise<string> {
  let cellId: string | undefined;
  const written = await mutateNotebook(engine, notebookId, "trending-remake-character", (notebook) => {
    const existing = notebook.cells.find((cell) =>
      cell.inputs?.trendingRemakeScheduleId === scheduleId && cell.inputs?.workflowRole === "trending-remake-character");
    if (existing) {
      cellId = existing.id;
      return notebook;
    }
    const row = nextRemakeRow(notebook);
    if (row >= NOTEBOOK_GRID_ROW_COUNT) throw new NotebookFullError("The day book notebook has no free row for the remake character");
    const cell = engine.notebooks.createCell({
      type: "image",
      label,
      slot: { row, column: 0 },
      outputArtifactId: artifactId,
      inputs: { state: "completed", ...roleInputs(scheduleId, "trending-remake-character") },
    });
    cellId = cell.id;
    return { ...notebook, cells: [...notebook.cells, cell] };
  });
  if (!written.ok) throw new Error(written.error.message);
  return cellId!;
}

export async function setRemakeCellState(
  engine: Engine,
  notebookId: string,
  cellId: string,
  state: string,
  error?: string,
): Promise<void> {
  const written = await mutateNotebook(engine, notebookId, "trending-remake-cell-state", (notebook) => ({
    ...notebook,
    cells: notebook.cells.map((cell) => {
      if (cell.id !== cellId) return cell;
      const { error: _previous, ...rest } = cell.inputs ?? {};
      return { ...cell, inputs: { ...rest, state, ...(error ? { error } : {}) } };
    }),
  }));
  if (!written.ok) throw new Error(written.error.message);
}

export interface RemakeCellModel {
  kind: RemakeStepKind;
  model: RemakeModel;
  label: string;
  prompt: string;
  resolvedPrompt: string;
}

function generatorWithModel(cell: NotebookCell, clip: TrendingRemakeClipRecord, next: RemakeCellModel): NotebookCell {
  const { generationMode: _mode, ...rest } = cell.inputs ?? {};
  return {
    ...cell,
    ...modelFields(next.model, next.prompt),
    label: `${next.model.name} · ${next.label}`,
    operation: next.model.operation,
    inputs: { ...rest, ...generatorInputs(next.model, clip, next.resolvedPrompt) },
  };
}

function outputWithModel(cell: NotebookCell, next: RemakeCellModel): NotebookCell {
  return {
    ...cell,
    ...modelFields(next.model, next.prompt),
    label: `${next.model.name} ${next.kind} · ${next.label}`,
    inputs: { ...cell.inputs, resolvedPrompt: next.resolvedPrompt },
  };
}

export async function setRemakeCellModel(
  engine: Engine,
  notebookId: string,
  clip: TrendingRemakeClipRecord,
  next: RemakeCellModel,
): Promise<void> {
  const step = clip[next.kind];
  const written = await mutateNotebook(engine, notebookId, "trending-remake-cell-model", (notebook) => ({
    ...notebook,
    cells: notebook.cells.map((cell) => {
      if (cell.id === step.generatorCellId) return generatorWithModel(cell, clip, next);
      if (cell.id === step.cellId) return outputWithModel(cell, next);
      return cell;
    }),
  }));
  if (!written.ok) throw new Error(written.error.message);
}
