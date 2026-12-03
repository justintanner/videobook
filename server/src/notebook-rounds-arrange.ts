import type { NotebookGridSlot } from "videobook-engine";
import { NOTEBOOK_GRID_COLUMN_COUNT, NOTEBOOK_GRID_ROW_COUNT } from "videobook-engine/notebook-grid";
import {
  compareIds,
  isLinkedCell,
  notebookRoundsModel,
  type GeneratorRounds,
  type NotebookRoundsModel,
  type RoundsCell,
  type RoundsDocument,
} from "./notebook-rounds.js";

const TRENDING_VIDEO_ROLE = /^trending-video-(\d+)$/u;
const TRENDING_NOTES_ROLE = /^trending-notes-(\d+)$/u;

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
}

interface TreeRow {
  ids: string[];
}

function place(board: Board, id: string, row: number, column: number): void {
  board.slots.set(id, { row, column });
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

function placeGeneratorStage(board: Board, stage: GeneratorRounds, top: number): number {
  const orderedIds = [stage.generatorId, ...stage.takes.map((take) => take.takeId)];
  return placePackedRowGroup(board, orderedIds, top);
}

function stageFinishRows(model: NotebookRoundsModel, stage: GeneratorRounds): string[][] {
  const finishes = new Set(model.finishesOf.get(stage.generatorId) ?? []);
  if (finishes.size === 0) return [];
  const childrenIn = (id: string) =>
    (model.children.get(id) ?? []).filter((child) => finishes.has(child)).sort(compareIds);
  const visited = new Set<string>();
  const rows: string[][] = [];
  const anchors = [
    ...stage.takes.map((take) => take.takeId),
    stage.generatorId,
  ];
  for (const anchorId of anchors) {
    for (const treeRow of treeRows(childrenIn(anchorId), childrenIn, visited)) {
      rows.push(treeRow.ids);
    }
  }
  const remaining = [...finishes].filter((id) => !visited.has(id)).sort(compareIds);
  if (remaining.length > 0) {
    for (const treeRow of treeRows(remaining, childrenIn, visited)) {
      rows.push(treeRow.ids);
    }
  }
  return rows;
}

function placeStageFinishes(
  board: Board,
  model: NotebookRoundsModel,
  stage: GeneratorRounds,
  top: number,
): number {
  let row = top;
  for (const chain of stageFinishRows(model, stage)) {
    row = placePackedRowGroup(board, chain, row);
  }
  return row;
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
  noteIds: ReadonlySet<string>,
  top: number,
): number {
  const rest = cells.filter((cell) =>
    cell.type !== "timeline" && !board.slots.has(cell.id) && !noteIds.has(cell.id));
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
  const board: Board = { slots: new Map() };
  const noteIds = new Set(model.noteIds);
  let row = 0;

  row = placePackedRowGroup(board, model.sourceIds, row);
  for (const stage of model.generators) {
    row = placeGeneratorStage(board, stage, row);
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
