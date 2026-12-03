import type { NotebookGridSlot } from "videobook-engine";
import {
  firstEmptyNotebookGridSlot,
  NOTEBOOK_GRID_COLUMN_COUNT,
  NOTEBOOK_GRID_ROW_COUNT,
  notebookOccupiedSlots,
} from "videobook-engine/notebook-grid";
import {
  compareIds,
  compareRoundsInputs,
  generatorRoundsOf,
  isLinkedCell,
  notebookRoundsModel,
  notebookSlotKey,
  type NotebookRoundsModel,
  type RoundsCell,
  type RoundsDocument,
} from "./notebook-rounds.js";

export interface RoundsPlacement<T extends RoundsCell> {
  cells: T[];
  slot: NotebookGridSlot;
}

export interface NotebookSlotPlacement {
  slot: NotebookGridSlot;
  makeRoom: boolean;
}

const PENDING_CELL = "rounds-pending-";
const LAST_COLUMN = NOTEBOOK_GRID_COLUMN_COUNT - 1;

function takenKeys(cells: readonly RoundsCell[]): Set<string> {
  return new Set(notebookOccupiedSlots(cells).map(notebookSlotKey));
}

function isTaken(taken: ReadonlySet<string>, row: number, column: number): boolean {
  return taken.has(notebookSlotKey({ row, column }));
}

function onBoard(slot: NotebookGridSlot): boolean {
  return slot.row < NOTEBOOK_GRID_ROW_COUNT && slot.column < NOTEBOOK_GRID_COLUMN_COUNT;
}

function firstFree<T extends RoundsCell>(cells: T[]): RoundsPlacement<T> {
  return { cells, slot: firstEmptyNotebookGridSlot(notebookOccupiedSlots(cells)) };
}

function shiftRowsDown<T extends RoundsCell>(cells: readonly T[], from: number, count: number): T[] | null {
  const lowest = Math.max(-1, ...cells.filter((cell) => cell.slot.row >= from).map((cell) => cell.slot.row));
  if (lowest + count >= NOTEBOOK_GRID_ROW_COUNT) return null;
  return cells.map((cell) => cell.slot.row >= from
    ? { ...cell, slot: { row: cell.slot.row + count, column: cell.slot.column } }
    : cell);
}

function rowIsEmpty(cells: readonly RoundsCell[], row: number): boolean {
  return !cells.some((cell) => cell.slot.row === row);
}

function rowOwnedBy(cells: readonly RoundsCell[], model: NotebookRoundsModel, row: number, band: string): boolean {
  return cells.every((cell) => cell.slot.row !== row
    || (cell.type !== "timeline" && model.bandOf.get(cell.id) === band && !model.sourceIds.includes(cell.id)));
}

function openRowAt<T extends RoundsCell>(cells: T[], slot: NotebookGridSlot): RoundsPlacement<T> | null {
  if (!onBoard(slot)) return null;
  if (rowIsEmpty(cells, slot.row)) return { cells, slot };
  const shifted = shiftRowsDown(cells, slot.row, 1);
  return shifted ? { cells: shifted, slot } : null;
}

function readingOrder(left: RoundsCell, right: RoundsCell): number {
  return left.slot.row - right.slot.row || left.slot.column - right.slot.column || compareIds(left.id, right.id);
}

function isSourceRowCell(model: NotebookRoundsModel, cell: RoundsCell): boolean {
  if (cell.type === "timeline") return false;
  return model.sourceIds.includes(cell.id) || !model.bandOf.has(cell.id);
}

function isStageCell(model: NotebookRoundsModel, cell: RoundsCell): boolean {
  return cell.type !== "timeline" && model.bandOf.has(cell.id) && !model.sourceIds.includes(cell.id);
}

function sourceRegionEnd(cells: readonly RoundsCell[], model: NotebookRoundsModel): number {
  const rows = cells
    .filter((cell) => cell.type === "timeline" || model.noteIds.includes(cell.id) || isStageCell(model, cell))
    .map((cell) => cell.slot.row);
  return rows.length > 0 ? Math.min(...rows) : nextOpenRow(cells);
}

function stagesEnd(cells: readonly RoundsCell[], model: NotebookRoundsModel): number {
  const rows = cells.filter((cell) => isStageCell(model, cell)).map((cell) => cell.slot.row);
  return rows.length > 0 ? Math.max(...rows) + 1 : sourceRegionEnd(cells, model);
}

function nextOpenRow(cells: readonly RoundsCell[]): number {
  return Math.max(-1, ...cells.map((cell) => cell.slot.row)) + 1;
}

export function placeGenerationTake<T extends RoundsCell>(
  document: RoundsDocument<T>,
  producerId: string,
): RoundsPlacement<T> {
  const cells = [...document.cells];
  const model = notebookRoundsModel(document);
  const generator = model.cellsById.get(producerId);
  const rounds = generatorRoundsOf(model, producerId);
  if (!generator || !rounds) return firstFree(cells);
  const takes = rounds.takes.flatMap((take) => {
    const cell = model.cellsById.get(take.takeId);
    return cell ? [cell] : [];
  }).sort(readingOrder);
  const last = takes.at(-1) ?? generator;
  const taken = takenKeys(cells);
  if (last.slot.column < LAST_COLUMN && !isTaken(taken, last.slot.row, last.slot.column + 1)) {
    return { cells, slot: { row: last.slot.row, column: last.slot.column + 1 } };
  }
  const column = Math.min(generator.slot.column + 1, LAST_COLUMN);
  return openRowAt(cells, { row: last.slot.row + 1, column }) ?? firstFree(cells);
}

function sourcePlacement<T extends RoundsCell>(
  cells: T[],
  model: NotebookRoundsModel,
  anchor: RoundsCell,
): RoundsPlacement<T> | null {
  const taken = takenKeys(cells);
  if (anchor.slot.column < LAST_COLUMN && !isTaken(taken, anchor.slot.row, anchor.slot.column + 1)) {
    return { cells, slot: { row: anchor.slot.row, column: anchor.slot.column + 1 } };
  }
  const end = Math.max(sourceRegionEnd(cells, model), anchor.slot.row + 1);
  for (let row = anchor.slot.row; row < end; row += 1) {
    for (let column = 0; column < NOTEBOOK_GRID_COLUMN_COUNT; column += 1) {
      if (!isTaken(taken, row, column)) return { cells, slot: { row, column } };
    }
  }
  return openRowAt(cells, { row: end, column: 0 });
}

function columnPlacement<T extends RoundsCell>(
  cells: T[],
  model: NotebookRoundsModel,
  band: string,
  fromRow: number,
  column: number,
): RoundsPlacement<T> | null {
  const taken = takenKeys(cells);
  for (let row = fromRow; row < NOTEBOOK_GRID_ROW_COUNT; row += 1) {
    if (rowIsEmpty(cells, row)) return { cells, slot: { row, column } };
    if (!rowOwnedBy(cells, model, row, band)) return openRowAt(cells, { row, column });
    if (!isTaken(taken, row, column)) return { cells, slot: { row, column } };
  }
  return null;
}

function finishPlacement<T extends RoundsCell>(
  cells: T[],
  model: NotebookRoundsModel,
  anchor: RoundsCell,
  band: string,
): RoundsPlacement<T> | null {
  const stageAnchor = model.takeOwner.has(anchor.id) || model.cellsById.get(band)?.id === anchor.id;
  if (stageAnchor) return columnPlacement(cells, model, band, anchor.slot.row + 1, anchor.slot.column);
  const taken = takenKeys(cells);
  if (anchor.slot.column < LAST_COLUMN && !isTaken(taken, anchor.slot.row, anchor.slot.column + 1)) {
    return { cells, slot: { row: anchor.slot.row, column: anchor.slot.column + 1 } };
  }
  return columnPlacement(cells, model, band, anchor.slot.row + 1, Math.min(anchor.slot.column + 1, LAST_COLUMN));
}

function derivedPlacement<T extends RoundsCell>(
  document: RoundsDocument<T>,
  anchorId: string,
): RoundsPlacement<T> {
  const cells = [...document.cells];
  const model = notebookRoundsModel(document);
  const anchor = model.cellsById.get(anchorId);
  if (!anchor) return firstFree(cells);
  const band = model.bandOf.get(anchorId);
  const placed = band === undefined || isSourceRowCell(model, anchor)
    ? sourcePlacement(cells, model, anchor)
    : finishPlacement(cells, model, anchor, band);
  return placed ?? firstFree(cells);
}

function pendingCell(index: number, source: RoundsCell, slot: NotebookGridSlot): RoundsCell {
  return { id: `${PENDING_CELL}${index}`, type: source.type, slot, inputs: { sourceCellId: source.id } };
}

export function placeDerivedCells<T extends RoundsCell>(
  document: RoundsDocument<T>,
  sourceId: string,
  count: number,
): { cells: T[]; slots: NotebookGridSlot[] } {
  const source = document.cells.find((cell) => cell.id === sourceId);
  if (!source) {
    const occupied = notebookOccupiedSlots(document.cells);
    const slots: NotebookGridSlot[] = [];
    for (let index = 0; index < count; index += 1) slots.push(firstEmptyNotebookGridSlot([...occupied, ...slots]));
    return { cells: [...document.cells], slots };
  }
  let working: RoundsCell[] = [...document.cells];
  for (let index = 0; index < count; index += 1) {
    const anchorId = index === 0 ? sourceId : `${PENDING_CELL}${index - 1}`;
    const placed = derivedPlacement({ cells: working, edges: document.edges }, anchorId);
    working = [...placed.cells, pendingCell(index, source, placed.slot)];
  }
  const slots = Array.from({ length: count }, (_, index) =>
    working.find((cell) => cell.id === `${PENDING_CELL}${index}`)!.slot);
  return { cells: working.filter((cell) => !cell.id.startsWith(PENDING_CELL)) as T[], slots };
}

export function placeDerivedCell<T extends RoundsCell>(
  document: RoundsDocument<T>,
  sourceId: string,
): RoundsPlacement<T> {
  const placed = placeDerivedCells(document, sourceId, 1);
  return { cells: placed.cells, slot: placed.slots[0]! };
}

function nearestFreeColumn(taken: ReadonlySet<string>, row: number, column: number): number | undefined {
  for (let distance = 0; distance <= LAST_COLUMN; distance += 1) {
    const right = column + distance;
    if (right <= LAST_COLUMN && !isTaken(taken, row, right)) return right;
    const left = column - distance;
    if (distance > 0 && left >= 0 && !isTaken(taken, row, left)) return left;
  }
  return undefined;
}

export function placePostCell<T extends RoundsCell>(
  document: RoundsDocument<T>,
  sourceId: string,
): RoundsPlacement<T> {
  const cells = [...document.cells];
  const model = notebookRoundsModel(document);
  const source = model.cellsById.get(sourceId);
  if (!source) return firstFree(cells);
  const band = model.bandOf.get(sourceId);
  const taken = takenKeys(cells);
  const siblings = (row: number) => cells.every((cell) => cell.slot.row !== row
    || (model.parents.get(cell.id) ?? []).includes(sourceId));
  for (let row = source.slot.row + 1; row < NOTEBOOK_GRID_ROW_COUNT; row += 1) {
    if (rowIsEmpty(cells, row)) return { cells, slot: { row, column: source.slot.column } };
    const owned = (band !== undefined && rowOwnedBy(cells, model, row, band)) || siblings(row);
    if (!owned) return openRowAt(cells, { row, column: source.slot.column }) ?? firstFree(cells);
    const column = nearestFreeColumn(taken, row, source.slot.column);
    if (column !== undefined) return { cells, slot: { row, column } };
  }
  return firstFree(cells);
}

function notesTopRow(cells: readonly RoundsCell[], model: NotebookRoundsModel): number {
  const rows = cells
    .filter((cell) => cell.type === "timeline" || model.noteIds.includes(cell.id))
    .map((cell) => cell.slot.row);
  const contentRows = cells.filter((cell) => !rows.includes(cell.slot.row)).map((cell) => cell.slot.row);
  const below = Math.max(-1, ...contentRows) + 1;
  const notes = rows.filter((row) => row >= below);
  return notes.length > 0 ? Math.min(...notes) : nextOpenRow(cells);
}

function newGeneratorSlot(document: RoundsDocument, inputIds: readonly string[]): NotebookGridSlot {
  const model = notebookRoundsModel(document);
  const primary = inputIds
    .filter((id) => model.cellsById.has(id))
    .sort(compareRoundsInputs(model.cellsById))[0];
  const anchor = primary === undefined ? undefined : model.cellsById.get(primary)!;
  const end = stagesEnd(document.cells, model);
  if (!anchor) return { row: end, column: 0 };
  return {
    row: Math.max(end, anchor.slot.row + 1),
    column: Math.min(anchor.slot.column, LAST_COLUMN - 1),
  };
}

function timelineRow(cells: readonly RoundsCell[], row: number): boolean {
  return cells.some((cell) => cell.type === "timeline" && cell.slot.row === row);
}

function slotPlacement(cells: readonly RoundsCell[], slot: NotebookGridSlot): NotebookSlotPlacement {
  const fallback = { slot: firstEmptyNotebookGridSlot(notebookOccupiedSlots(cells)), makeRoom: false };
  if (!onBoard(slot)) return fallback;
  if (rowIsEmpty(cells, slot.row)) return { slot, makeRoom: false };
  if (timelineRow(cells, slot.row)) {
    const row = nextOpenRow(cells);
    return row < NOTEBOOK_GRID_ROW_COUNT ? { slot: { row, column: slot.column }, makeRoom: false } : fallback;
  }
  return nextOpenRow(cells) < NOTEBOOK_GRID_ROW_COUNT ? { slot, makeRoom: true } : fallback;
}

export function notebookNewGeneratorPlacement(
  document: RoundsDocument,
  inputIds: readonly string[] = [],
): NotebookSlotPlacement {
  return slotPlacement(document.cells, newGeneratorSlot(document, inputIds));
}

export function placeNewGeneratorCells<T extends RoundsCell>(
  document: RoundsDocument<T>,
  inputIds: readonly string[] = [],
): RoundsPlacement<T> {
  const cells = [...document.cells];
  return openRowAt(cells, newGeneratorSlot(document, inputIds)) ?? firstFree(cells);
}

function isLooseCell(model: NotebookRoundsModel, cell: RoundsCell): boolean {
  return cell.type !== "timeline"
    && !model.bandOf.has(cell.id)
    && !isLinkedCell(model, cell.id)
    && !model.noteIds.includes(cell.id);
}

function looseSlot(document: RoundsDocument): NotebookSlotPlacement {
  const model = notebookRoundsModel(document);
  const cells = document.cells;
  const stageRows = cells
    .filter((cell) => cell.type !== "timeline" && model.bandOf.has(cell.id))
    .map((cell) => cell.slot.row);
  const start = stageRows.length > 0 ? Math.max(...stageRows) + 1 : 0;
  const end = notesTopRow(cells, model);
  const taken = takenKeys(cells);
  for (let row = start; row < end; row += 1) {
    const rowCells = cells.filter((cell) => cell.slot.row === row);
    if (rowCells.length === 0) return { slot: { row, column: 0 }, makeRoom: false };
    if (!rowCells.every((cell) => isLooseCell(model, cell))) continue;
    for (let column = 0; column < NOTEBOOK_GRID_COLUMN_COUNT; column += 1) {
      if (!isTaken(taken, row, column)) return { slot: { row, column }, makeRoom: false };
    }
  }
  return slotPlacement(cells, { row: end, column: 0 });
}

export function notebookLooseCellPlacement(document: RoundsDocument): NotebookSlotPlacement {
  return looseSlot(document);
}

function compareSlots(left: RoundsCell, right: RoundsCell): number {
  return left.slot.row - right.slot.row || left.slot.column - right.slot.column;
}

export function notebookNotePlacement(document: RoundsDocument): NotebookSlotPlacement {
  const model = notebookRoundsModel(document);
  const cells = document.cells;
  const last = cells.filter((cell) => model.noteIds.includes(cell.id)).sort(compareSlots).at(-1);
  if (!last) return slotPlacement(cells, { row: notesTopRow(cells, model), column: 0 });
  const taken = takenKeys(cells);
  const column = last.slot.column + 1;
  if (column < NOTEBOOK_GRID_COLUMN_COUNT && !isTaken(taken, last.slot.row, column)) {
    return { slot: { row: last.slot.row, column }, makeRoom: false };
  }
  return slotPlacement(cells, { row: last.slot.row + 1, column: 0 });
}

export function placeLooseCell(document: RoundsDocument): NotebookGridSlot {
  const placement = looseSlot(document);
  if (!placement.makeRoom) return placement.slot;
  const row = nextOpenRow(document.cells);
  return row < NOTEBOOK_GRID_ROW_COUNT
    ? { row, column: 0 }
    : firstEmptyNotebookGridSlot(notebookOccupiedSlots(document.cells));
}
