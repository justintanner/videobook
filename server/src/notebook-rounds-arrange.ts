import type { NotebookGridSlot } from "videobook-engine";
import { NOTEBOOK_GRID_COLUMN_COUNT, NOTEBOOK_GRID_ROW_COUNT } from "videobook-engine/notebook-grid";
import { notebookGenerationInputKind } from "./notebook-generation-contract.js";
import {
  compareIds,
  isLinkedCell,
  isPostLikeCell,
  notebookRoundsModel,
  type GeneratorRounds,
  type NotebookRoundsModel,
  type RoundsCell,
  type RoundsDocument,
} from "./notebook-rounds.js";

const TRENDING_VIDEO_ROLE = /^trending-video-(\d+)$/u;
const TRENDING_NOTES_ROLE = /^trending-notes-(\d+)$/u;
const LAST_COLUMN = NOTEBOOK_GRID_COLUMN_COUNT - 1;
type NotebookGenerationInputKind = NonNullable<ReturnType<typeof notebookGenerationInputKind>>;
const INPUT_KIND_ORDER: readonly NotebookGenerationInputKind[] = ["video", "image", "audio"];
const GENERATOR_OUTPUT_KIND: Readonly<Record<string, NotebookGenerationInputKind>> = {
  generate_video: "video",
  generate_image: "image",
  generate_audio: "audio",
};
const GENERATOR_TAKE_INPUT = "media";

export interface NotebookRoundsSlot {
  id: string;
  row: number;
  column: number;
}

export type NotebookRoundsArrangement =
  | { ok: true; rowCount: number; slots: NotebookRoundsSlot[] }
  | { ok: false; requiredRows: number };

interface Board {
  slots: Map<string, NotebookGridSlot>;
  taken: Set<string>;
}

interface TreeRow {
  ids: string[];
}

interface InputCandidate {
  id: string;
  kind: NotebookGenerationInputKind | null;
  port: string;
  index: number;
}

interface PendingPost {
  id: string;
  column: number;
}

function slotKey(row: number, column: number): string {
  return `${row}:${column}`;
}

function place(board: Board, id: string, row: number, column: number): void {
  board.slots.set(id, { row, column });
  board.taken.add(slotKey(row, column));
}

function isFree(board: Board, row: number, column: number): boolean {
  return !board.taken.has(slotKey(row, column));
}

function firstFreeRow(board: Board, column: number, minRow: number): number {
  let row = minRow;
  while (!isFree(board, row, column)) row += 1;
  return row;
}

function columnsNearest(column: number): number[] {
  const columns = [column];
  for (let distance = 1; distance <= LAST_COLUMN; distance += 1) {
    if (column + distance <= LAST_COLUMN) columns.push(column + distance);
    if (column - distance >= 0) columns.push(column - distance);
  }
  return columns;
}

function nearestFreeSlot(board: Board, column: number, minRow: number): NotebookGridSlot {
  for (let row = minRow; ; row += 1) {
    const free = columnsNearest(column).find((candidate) => isFree(board, row, candidate));
    if (free !== undefined) return { row, column: free };
  }
}

function placePackedRowGroup(board: Board, ids: readonly string[], top: number): number {
  if (ids.length === 0) return top;
  ids.forEach((id, index) => {
    place(
      board,
      id,
      top + Math.floor(index / NOTEBOOK_GRID_COLUMN_COUNT),
      index % NOTEBOOK_GRID_COLUMN_COUNT,
    );
  });
  return top + Math.ceil(ids.length / NOTEBOOK_GRID_COLUMN_COUNT);
}

function treeRows(
  roots: readonly string[],
  childrenOf: (id: string) => readonly string[],
  visited: Set<string> = new Set(),
): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (id: string, row: TreeRow | null): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const current = row ?? { ids: [] };
    if (!row) rows.push(current);
    current.ids.push(id);
    childrenOf(id)
      .filter((child) => !visited.has(child))
      .forEach((child, index) => walk(child, index === 0 ? current : null));
  };
  roots.forEach((root) => walk(root, null));
  return rows;
}

function workflowRole(cell: RoundsCell): string | undefined {
  const value = cell.inputs?.workflowRole;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function trendingVideoRank(cell: RoundsCell): number | null {
  const role = workflowRole(cell);
  if (!role) return null;
  const match = TRENDING_VIDEO_ROLE.exec(role);
  return match ? Number(match[1]) : null;
}

function noteRank(cell: RoundsCell): number | null {
  const role = workflowRole(cell);
  if (!role) return null;
  if (role === "trending-summary") return 0;
  const match = TRENDING_NOTES_ROLE.exec(role);
  return match ? Number(match[1]) : null;
}

function byReadingOrder(left: RoundsCell, right: RoundsCell): number {
  return left.slot.row - right.slot.row
    || left.slot.column - right.slot.column
    || compareIds(left.id, right.id);
}

function compareLooseCells(left: RoundsCell, right: RoundsCell): number {
  const leftRank = trendingVideoRank(left);
  const rightRank = trendingVideoRank(right);
  if (leftRank !== null && rightRank !== null && leftRank !== rightRank) {
    return leftRank - rightRank;
  }
  if (leftRank !== null || rightRank !== null) {
    return leftRank !== null ? -1 : 1;
  }
  return byReadingOrder(left, right);
}

function compareNoteCells(left: RoundsCell, right: RoundsCell): number {
  const leftRank = noteRank(left);
  const rightRank = noteRank(right);
  if (leftRank !== null && rightRank !== null && leftRank !== rightRank) {
    return leftRank - rightRank;
  }
  if (leftRank !== null || rightRank !== null) {
    return leftRank !== null ? -1 : 1;
  }
  return byReadingOrder(left, right);
}

function inputPortIndex(port: string): number {
  const match = /_(\d+)$/u.exec(port);
  return match ? Number(match[1]) : 1;
}

function inputKindRank(kind: NotebookGenerationInputKind | null, outputKind: NotebookGenerationInputKind | undefined): number {
  if (kind !== null && kind === outputKind) return 0;
  const index = kind === null ? -1 : INPUT_KIND_ORDER.indexOf(kind);
  return index < 0 ? INPUT_KIND_ORDER.length + 1 : index + 1;
}

function compareInputCandidates(outputKind: NotebookGenerationInputKind | undefined) {
  return (left: InputCandidate, right: InputCandidate): number =>
    inputKindRank(left.kind, outputKind) - inputKindRank(right.kind, outputKind)
    || compareIds(left.port.replace(/_\d+$/u, ""), right.port.replace(/_\d+$/u, ""))
    || left.index - right.index
    || compareIds(left.id, right.id);
}

export function notebookGeneratorPrimaryInputId(
  document: RoundsDocument,
  model: NotebookRoundsModel,
  generatorId: string,
): string | undefined {
  const generator = model.cellsById.get(generatorId);
  const outputKind = generator ? GENERATOR_OUTPUT_KIND[generator.type] : undefined;
  return document.edges
    .filter((edge) => edge.target === generatorId
      && edge.targetInput !== GENERATOR_TAKE_INPUT
      && model.cellsById.has(edge.source))
    .map((edge): InputCandidate => ({
      id: edge.source,
      kind: notebookGenerationInputKind(model.cellsById.get(edge.source)!),
      port: edge.targetInput,
      index: inputPortIndex(edge.targetInput),
    }))
    .sort(compareInputCandidates(outputKind))[0]?.id;
}

function generatorColumn(
  board: Board,
  document: RoundsDocument,
  model: NotebookRoundsModel,
  stage: GeneratorRounds,
): number {
  const takeCount = stage.takes.length;
  if (takeCount > LAST_COLUMN) return 0;
  const inputId = notebookGeneratorPrimaryInputId(document, model, stage.generatorId);
  const anchor = inputId ? board.slots.get(inputId)?.column ?? 0 : 0;
  return Math.min(anchor, LAST_COLUMN - takeCount);
}

function placeGeneratorStage(
  board: Board,
  document: RoundsDocument,
  model: NotebookRoundsModel,
  stage: GeneratorRounds,
  top: number,
): number {
  const column = generatorColumn(board, document, model, stage);
  place(board, stage.generatorId, top, column);
  if (stage.takes.length === 0) return top + 1;
  const perRow = LAST_COLUMN - column;
  stage.takes.forEach((take, index) => {
    place(board, take.takeId, top + Math.floor(index / perRow), column + 1 + (index % perRow));
  });
  return top + Math.ceil(stage.takes.length / perRow);
}

function placeStageFinishes(
  board: Board,
  model: NotebookRoundsModel,
  stage: GeneratorRounds,
  top: number,
): number {
  const finishes = new Set(model.finishesOf.get(stage.generatorId) ?? []);
  if (finishes.size === 0) return top;
  const childrenIn = (id: string) =>
    (model.children.get(id) ?? []).filter((child) => finishes.has(child)).sort(compareIds);
  const visited = new Set<string>();
  const posts: PendingPost[] = [];
  let bottom = top;
  const placeBranch = (id: string, parentColumn: number, column: number, minRow: number): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const cell = model.cellsById.get(id);
    if (cell && isPostLikeCell(cell)) {
      posts.push({ id, column: parentColumn });
      return;
    }
    const target = Math.min(column, LAST_COLUMN);
    const row = firstFreeRow(board, target, minRow);
    place(board, id, row, target);
    bottom = Math.max(bottom, row + 1);
    childrenIn(id).forEach((child, index) => {
      placeBranch(child, target, target + 1, index === 0 ? row : row + 1);
    });
  };
  const anchors = [...stage.takes.map((take) => take.takeId), stage.generatorId];
  for (const anchorId of anchors) {
    const column = board.slots.get(anchorId)?.column ?? 0;
    for (const child of childrenIn(anchorId)) placeBranch(child, column, column, top);
  }
  for (const id of [...finishes].sort(compareIds)) placeBranch(id, 0, 0, top);
  const postTop = bottom;
  for (const post of posts) {
    const slot = nearestFreeSlot(board, post.column, postTop);
    place(board, post.id, slot.row, slot.column);
    bottom = Math.max(bottom, slot.row + 1);
  }
  return bottom;
}

function leftoverComponents(model: NotebookRoundsModel, ids: readonly string[]): string[][] {
  const remaining = new Set(ids);
  const components: string[][] = [];
  for (const id of [...ids].sort(compareIds)) {
    if (!remaining.has(id)) continue;
    remaining.delete(id);
    const component = [id];
    for (let index = 0; index < component.length; index += 1) {
      const current = component[index]!;
      for (const next of [...(model.parents.get(current) ?? []), ...(model.children.get(current) ?? [])]) {
        if (!remaining.has(next)) continue;
        remaining.delete(next);
        component.push(next);
      }
    }
    components.push(component);
  }
  return components;
}

function placeComponent(
  board: Board,
  model: NotebookRoundsModel,
  component: readonly string[],
  top: number,
): number {
  const members = new Set(component);
  const childrenIn = (id: string) =>
    (model.children.get(id) ?? []).filter((child) => members.has(child)).sort(compareIds);
  const roots = component
    .filter((id) => !(model.parents.get(id) ?? []).some((parent) => members.has(parent)))
    .sort(compareIds);
  let row = top;
  for (const treeRow of treeRows([...roots, ...[...component].sort(compareIds)], childrenIn)) {
    row = placePackedRowGroup(board, treeRow.ids, row);
  }
  return row;
}

function placeOtherCells(
  board: Board,
  model: NotebookRoundsModel,
  cells: readonly RoundsCell[],
  excludedIds: ReadonlySet<string>,
  top: number,
): number {
  const rest = cells.filter((cell) =>
    cell.type !== "timeline" && !board.slots.has(cell.id) && !excludedIds.has(cell.id));
  const linkedIds = rest.filter((cell) => isLinkedCell(model, cell.id)).map((cell) => cell.id);
  const components = leftoverComponents(model, linkedIds);
  let row = top;
  const singles = new Set(components.filter((component) => component.length === 1).flat());
  for (const component of components.filter((candidate) => candidate.length > 1)) {
    row = placeComponent(board, model, component, row);
  }
  const loose = rest
    .filter((cell) => singles.has(cell.id) || !isLinkedCell(model, cell.id))
    .sort(compareLooseCells)
    .map((cell) => cell.id);
  return placePackedRowGroup(board, loose, row);
}

function placeNotes(
  board: Board,
  cells: readonly RoundsCell[],
  noteIds: ReadonlySet<string>,
  top: number,
): number {
  const notes = cells
    .filter((cell) => noteIds.has(cell.id) && !board.slots.has(cell.id))
    .sort(compareNoteCells)
    .map((cell) => cell.id);
  return placePackedRowGroup(board, notes, top);
}

function placeTimelines(board: Board, cells: readonly RoundsCell[], top: number): number {
  const timelines = cells.filter((cell) => cell.type === "timeline").sort(byReadingOrder);
  timelines.forEach((cell, index) => place(board, cell.id, top + index, 0));
  return top + timelines.length;
}

export function arrangeNotebookRounds(document: RoundsDocument): NotebookRoundsArrangement {
  const model = notebookRoundsModel(document);
  const board: Board = { slots: new Map(), taken: new Set() };
  const noteIds = new Set(model.noteIds);
  let row = 0;

  row = placePackedRowGroup(board, model.sourceIds, row);
  for (const stage of model.generators) {
    row = placeGeneratorStage(board, document, model, stage, row);
    row = placeStageFinishes(board, model, stage, row);
  }
  row = placeOtherCells(board, model, document.cells, noteIds, row);
  row = placeNotes(board, document.cells, noteIds, row);
  row = placeTimelines(board, document.cells, row);

  if (row > NOTEBOOK_GRID_ROW_COUNT) return { ok: false, requiredRows: row };
  return {
    ok: true,
    rowCount: row,
    slots: [...board.slots].map(([id, slot]) => ({ id, ...slot })),
  };
}
