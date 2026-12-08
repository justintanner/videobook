import type { NotebookGridSlot } from "videobook-engine";
import { NOTEBOOK_GRID_COLUMN_COUNT, NOTEBOOK_GRID_ROW_COUNT } from "videobook-engine/notebook-grid";
import { notebookGenerationInputKind } from "./notebook-generation-contract.js";
import {
  compareIds,
  isLinkedCell,
  isPostLikeCell,
  isRoundsGenerator,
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

const RUN_GROUP_SPLIT_WEIGHT = 100;
const RUN_GROUP_SPAN_WEIGHT = 10;
const PARENT_LINK_SPLIT_WEIGHT = 20;
const PARENT_LINK_SPAN_WEIGHT = 2;
const UNRUN_GROUP_SPLIT_WEIGHT = 15;
const UNRUN_GROUP_SPAN_WEIGHT = 2;
const CHAIN_GROUP_SPLIT_WEIGHT = 5;
const CHAIN_GROUP_SPAN_WEIGHT = 1;
const EXACT_SOURCE_DP_LIMIT = 10;
const MAX_LOCAL_REFINE_PASSES = 32;
const MAX_LOCAL_BLOCK_SIZE = 3;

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
  postRows: Set<number>;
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
  minRow: number;
}

interface SourceAffinityGroup {
  members: number[];
  splitWeight: number;
  spanWeight: number;
}

interface DpEntry {
  cost: number;
  inversions: number;
  prevKey: number;
  node: number;
}

interface DownstreamPull {
  takeOffset: number;
  targetColumn: number;
}

interface StageColumnScore {
  components: number;
  directContacts: number;
  disconnectedSpan: number;
  blockedCorridors: number;
  downstreamPull: number;
  anchorDistance: number;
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

function rowHasCells(board: Board, row: number): boolean {
  for (let column = 0; column <= LAST_COLUMN; column += 1) {
    if (!isFree(board, row, column)) return true;
  }
  return false;
}

function firstFreeRow(board: Board, column: number, minRow: number): number {
  let row = minRow;
  while (board.postRows.has(row) || !isFree(board, row, column)) row += 1;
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

function nearestFreePostSlot(board: Board, column: number, minRow: number): NotebookGridSlot {
  for (let row = minRow; ; row += 1) {
    if (rowHasCells(board, row) && !board.postRows.has(row)) continue;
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

function slotComponents(slots: readonly NotebookGridSlot[]): { count: number; componentOf: Map<string, number> } {
  const byKey = new Map<string, NotebookGridSlot>();
  for (const slot of slots) byKey.set(slotKey(slot.row, slot.column), slot);
  const componentOf = new Map<string, number>();
  let count = 0;
  for (const [startKey, startSlot] of byKey) {
    if (componentOf.has(startKey)) continue;
    const component = count;
    count += 1;
    componentOf.set(startKey, component);
    const queue = [startSlot];
    for (let index = 0; index < queue.length; index += 1) {
      const current = queue[index]!;
      const neighbours: NotebookGridSlot[] = [
        { row: current.row - 1, column: current.column },
        { row: current.row + 1, column: current.column },
        { row: current.row, column: current.column - 1 },
        { row: current.row, column: current.column + 1 },
      ];
      for (const next of neighbours) {
        const nextKey = slotKey(next.row, next.column);
        if (!byKey.has(nextKey) || componentOf.has(nextKey)) continue;
        componentOf.set(nextKey, component);
        queue.push(next);
      }
    }
  }
  return { count, componentOf };
}

function sourceInputIndices(
  ids: readonly string[],
  indexById: ReadonlyMap<string, number>,
): number[] {
  const seen = new Set<number>();
  const indices: number[] = [];
  for (const id of ids) {
    const index = indexById.get(id);
    if (index === undefined || seen.has(index)) continue;
    seen.add(index);
    indices.push(index);
  }
  return indices;
}

function collectSourceAffinityGroups(
  document: RoundsDocument,
  model: NotebookRoundsModel,
  baseline: readonly string[],
  prereqs: readonly (readonly number[])[],
): { groups: SourceAffinityGroup[]; hasMultiwayConsumer: boolean } {
  const indexById = new Map(baseline.map((id, index) => [id, index]));
  const groups: SourceAffinityGroup[] = [];
  let hasMultiwayConsumer = false;

  const directSourceIndicesByGen = new Map<string, number[]>();
  for (const stage of model.generators) {
    const members = sourceInputIndices(model.parents.get(stage.generatorId) ?? [], indexById);
    directSourceIndicesByGen.set(stage.generatorId, members);
    if (members.length >= 2) {
      hasMultiwayConsumer = true;
      const run = stage.takes.length > 0;
      groups.push({
        members,
        splitWeight: run ? RUN_GROUP_SPLIT_WEIGHT : UNRUN_GROUP_SPLIT_WEIGHT,
        spanWeight: run ? RUN_GROUP_SPAN_WEIGHT : UNRUN_GROUP_SPAN_WEIGHT,
      });
    }
  }

  for (const cell of document.cells) {
    if (cell.type === "timeline" || isRoundsGenerator(cell)) continue;
    const parentIndices = sourceInputIndices(model.parents.get(cell.id) ?? [], indexById);
    const selfIndex = indexById.get(cell.id);
    if (selfIndex === undefined) {
      if (parentIndices.length >= 2) {
        hasMultiwayConsumer = true;
        groups.push({
          members: parentIndices,
          splitWeight: RUN_GROUP_SPLIT_WEIGHT,
          spanWeight: RUN_GROUP_SPAN_WEIGHT,
        });
      }
    } else if (parentIndices.length >= 2) {
      hasMultiwayConsumer = true;
      groups.push({
        members: [selfIndex, ...parentIndices],
        splitWeight: RUN_GROUP_SPLIT_WEIGHT,
        spanWeight: RUN_GROUP_SPAN_WEIGHT,
      });
    }
  }

  for (let child = 0; child < prereqs.length; child += 1) {
    for (const parent of prereqs[child]!) {
      groups.push({
        members: [parent, child],
        splitWeight: PARENT_LINK_SPLIT_WEIGHT,
        spanWeight: PARENT_LINK_SPAN_WEIGHT,
      });
    }
  }

  const transitiveSources = new Map<string, Set<number>>();
  for (const stage of model.generators) {
    const combined = new Set(directSourceIndicesByGen.get(stage.generatorId) ?? []);
    const upstreamOnly = new Set<number>();
    for (const upstreamId of stage.upstreamGeneratorIds) {
      for (const index of transitiveSources.get(upstreamId) ?? []) {
        combined.add(index);
        upstreamOnly.add(index);
      }
    }
    transitiveSources.set(stage.generatorId, combined);
    const direct = directSourceIndicesByGen.get(stage.generatorId) ?? [];
    if (direct.length > 0 && upstreamOnly.size > 0 && combined.size >= 2) {
      groups.push({
        members: [...combined],
        splitWeight: CHAIN_GROUP_SPLIT_WEIGHT,
        spanWeight: CHAIN_GROUP_SPAN_WEIGHT,
      });
    }
  }

  return { groups, hasMultiwayConsumer };
}

function bitCount(mask: number): number {
  let count = 0;
  let value = mask;
  while (value > 0) {
    value &= value - 1;
    count += 1;
  }
  return count;
}

function solveSourceOrderExact(
  count: number,
  prereqs: readonly (readonly number[])[],
  groups: readonly SourceAffinityGroup[],
): number[] {
  const prereqMasks = prereqs.map((parents) => parents.reduce((mask, parent) => mask | (1 << parent), 0));
  const groupMasks = groups.map((group) => ({
    mask: group.members.reduce((mask, member) => mask | (1 << member), 0),
    splitWeight: group.splitWeight,
    spanWeight: group.spanWeight,
  }));

  const fullMask = (1 << count) - 1;
  const states = new Map<number, DpEntry>();
  const layers: Array<Map<number, DpEntry>> = Array.from({ length: count + 1 }, () => new Map());

  for (let node = 0; node < count; node += 1) {
    if (prereqMasks[node]! !== 0) continue;
    const mask = 1 << node;
    const key = mask * count + node;
    const entry: DpEntry = { cost: 0, inversions: 0, prevKey: -1, node };
    states.set(key, entry);
    layers[1]!.set(key, entry);
  }

  for (let size = 1; size < count; size += 1) {
    const currentLayer = layers[size]!;
    const nextLayer = layers[size + 1]!;
    for (const [key, entry] of currentLayer) {
      const mask = Math.floor(key / count);
      const last = key % count;
      for (let next = 0; next < count; next += 1) {
        const bit = 1 << next;
        if ((mask & bit) !== 0) continue;
        if ((mask & prereqMasks[next]!) !== prereqMasks[next]!) continue;
        let stepCost = 0;
        for (const group of groupMasks) {
          const started = (mask & group.mask) !== 0;
          if ((group.mask & bit) !== 0) {
            if (started && (group.mask & (1 << last)) === 0) stepCost += group.splitWeight;
          } else if (started && (mask & group.mask) !== group.mask) {
            stepCost += group.spanWeight;
          }
        }
        const higherMask = mask & ~((1 << (next + 1)) - 1);
        const nextCost = entry.cost + stepCost;
        const nextInversions = entry.inversions + bitCount(higherMask);
        const nextKey = (mask | bit) * count + next;
        const existing = nextLayer.get(nextKey);
        if (
          existing === undefined
          || nextCost < existing.cost
          || (nextCost === existing.cost && nextInversions < existing.inversions)
        ) {
          const updated: DpEntry = { cost: nextCost, inversions: nextInversions, prevKey: key, node: next };
          nextLayer.set(nextKey, updated);
          states.set(nextKey, updated);
        }
      }
    }
  }

  let bestKey = -1;
  let bestEntry: DpEntry | undefined;
  for (const [key, entry] of layers[count]!) {
    if (Math.floor(key / count) !== fullMask) continue;
    if (
      bestEntry === undefined
      || entry.cost < bestEntry.cost
      || (entry.cost === bestEntry.cost && entry.inversions < bestEntry.inversions)
      || (entry.cost === bestEntry.cost && entry.inversions === bestEntry.inversions && entry.node < bestEntry.node)
    ) {
      bestEntry = entry;
      bestKey = key;
    }
  }

  if (bestKey < 0) return Array.from({ length: count }, (_, index) => index);
  const order: number[] = [];
  let cursor = bestKey;
  while (cursor >= 0) {
    const entry = states.get(cursor)!;
    order.push(entry.node);
    cursor = entry.prevKey;
  }
  return order.reverse();
}

function solveSourceOrderGreedy(
  count: number,
  prereqs: readonly (readonly number[])[],
  groups: readonly SourceAffinityGroup[],
): number[] {
  const placed = new Set<number>();
  const groupSets = groups.map((group) => ({
    members: new Set(group.members),
    splitWeight: group.splitWeight,
    spanWeight: group.spanWeight,
    placedCount: 0,
  }));
  const order: number[] = [];
  let last = -1;

  while (order.length < count) {
    let bestNode = -1;
    let bestStepCost = Infinity;
    for (let candidate = 0; candidate < count; candidate += 1) {
      if (placed.has(candidate)) continue;
      if (!prereqs[candidate]!.every((parent) => placed.has(parent))) continue;
      let stepCost = 0;
      for (const group of groupSets) {
        const started = group.placedCount > 0;
        if (group.members.has(candidate)) {
          if (started && (last < 0 || !group.members.has(last))) stepCost += group.splitWeight;
        } else if (started && group.placedCount < group.members.size) {
          stepCost += group.spanWeight;
        }
      }
      if (stepCost < bestStepCost) {
        bestStepCost = stepCost;
        bestNode = candidate;
      }
    }
    if (bestNode < 0) break;
    placed.add(bestNode);
    order.push(bestNode);
    last = bestNode;
    for (const group of groupSets) {
      if (group.members.has(bestNode)) group.placedCount += 1;
    }
  }
  return order;
}

function isValidSourceTopology(
  order: readonly number[],
  prereqs: readonly (readonly number[])[],
): boolean {
  const position = new Array<number>(order.length);
  order.forEach((node, index) => {
    position[node] = index;
  });
  for (let child = 0; child < prereqs.length; child += 1) {
    const childPos = position[child]!;
    for (const parent of prereqs[child]!) {
      if (position[parent]! >= childPos) return false;
    }
  }
  return true;
}

function evaluateSourceOrder2D(
  order: readonly number[],
  groups: readonly SourceAffinityGroup[],
): { cost: number; inversions: number } {
  const position = new Array<number>(order.length);
  order.forEach((node, index) => {
    position[node] = index;
  });

  let cost = 0;
  for (const group of groups) {
    const positions = group.members.map((member) => position[member]!);
    const slots = positions.map((index): NotebookGridSlot => ({
      row: Math.floor(index / NOTEBOOK_GRID_COLUMN_COUNT),
      column: index % NOTEBOOK_GRID_COLUMN_COUNT,
    }));
    const { count } = slotComponents(slots);
    const minPos = Math.min(...positions);
    const maxPos = Math.max(...positions);
    const spanExcess = Math.max(0, maxPos - minPos + 1 - group.members.length);
    cost += (count - 1) * group.splitWeight + spanExcess * group.spanWeight;
  }

  let inversions = 0;
  for (let left = 0; left < order.length; left += 1) {
    for (let right = left + 1; right < order.length; right += 1) {
      if (order[left]! > order[right]!) inversions += 1;
    }
  }
  return { cost, inversions };
}

function refineSourceOrder2D(
  initial: readonly number[],
  prereqs: readonly (readonly number[])[],
  groups: readonly SourceAffinityGroup[],
): number[] {
  let best = [...initial];
  let bestScore = evaluateSourceOrder2D(best, groups);

  for (let pass = 0; pass < MAX_LOCAL_REFINE_PASSES; pass += 1) {
    let improved = false;
    for (let size = 1; size <= Math.min(MAX_LOCAL_BLOCK_SIZE, best.length - 1); size += 1) {
      for (let start = 0; start + size <= best.length; start += 1) {
        const block = best.slice(start, start + size);
        const rest = [...best.slice(0, start), ...best.slice(start + size)];
        for (let target = 0; target <= rest.length; target += 1) {
          if (target === start) continue;
          const candidate = [...rest.slice(0, target), ...block, ...rest.slice(target)];
          if (!isValidSourceTopology(candidate, prereqs)) continue;
          const score = evaluateSourceOrder2D(candidate, groups);
          if (
            score.cost < bestScore.cost
            || (score.cost === bestScore.cost && score.inversions < bestScore.inversions)
          ) {
            best = candidate;
            bestScore = score;
            improved = true;
          }
        }
      }
    }
    if (!improved) break;
  }
  return best;
}

function orderSourceIds(document: RoundsDocument, model: NotebookRoundsModel): string[] {
  const baseline = [...model.sourceIds];
  if (baseline.length <= 2) return baseline;

  const indexById = new Map(baseline.map((id, index) => [id, index]));
  const prereqs = baseline.map((id, childIndex) =>
    (model.parents.get(id) ?? [])
      .map((parent) => indexById.get(parent))
      .filter((parentIndex): parentIndex is number => parentIndex !== undefined && parentIndex < childIndex));

  const { groups, hasMultiwayConsumer } = collectSourceAffinityGroups(document, model, baseline, prereqs);
  if (!hasMultiwayConsumer) return baseline;

  const solved = baseline.length <= EXACT_SOURCE_DP_LIMIT
    ? solveSourceOrderExact(baseline.length, prereqs, groups)
    : solveSourceOrderGreedy(baseline.length, prereqs, groups);
  const refined = baseline.length > NOTEBOOK_GRID_COLUMN_COUNT
    ? refineSourceOrder2D(solved, prereqs, groups)
    : solved;
  return refined.map((index) => baseline[index]!);
}

function placedDirectInputs(
  board: Board,
  model: NotebookRoundsModel,
  cellId: string,
): string[] {
  return (model.parents.get(cellId) ?? []).filter((id) => board.slots.has(id));
}

function minPlacedInputColumn(
  board: Board,
  model: NotebookRoundsModel,
  stage: GeneratorRounds,
): number {
  const columns = placedDirectInputs(board, model, stage.generatorId)
    .map((id) => board.slots.get(id)!.column);
  return columns.length > 0 ? Math.min(...columns) : NOTEBOOK_GRID_COLUMN_COUNT;
}

function spanFitsOnRow(board: Board, row: number, column: number, width: number): boolean {
  if (board.postRows.has(row)) return false;
  if (column < 0 || column + width > NOTEBOOK_GRID_COLUMN_COUNT) return false;
  for (let col = column; col < column + width; col += 1) {
    if (!isFree(board, row, col)) return false;
  }
  if (!rowHasCells(board, row)) return true;
  if (column > 0 && !isFree(board, row, column - 1)) return false;
  if (column + width <= LAST_COLUMN && !isFree(board, row, column + width)) return false;
  return true;
}

function takeReachableGenerators(
  model: NotebookRoundsModel,
  takeId: string,
): Set<string> {
  const reached = new Set<string>();
  const visited = new Set<string>([takeId]);
  const queue = [...(model.children.get(takeId) ?? [])];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const cell = model.cellsById.get(current);
    if (!cell || cell.type === "timeline") continue;
    if (isRoundsGenerator(cell)) {
      reached.add(current);
      for (const nextGen of model.generators) {
        if (nextGen.upstreamGeneratorIds.includes(current) && !visited.has(nextGen.generatorId)) {
          queue.push(nextGen.generatorId);
        }
      }
      continue;
    }
    for (const child of model.children.get(current) ?? []) {
      if (!visited.has(child)) queue.push(child);
    }
  }
  return reached;
}

function collectDownstreamPulls(
  board: Board,
  model: NotebookRoundsModel,
  stage: GeneratorRounds,
): DownstreamPull[] {
  if (stage.takes.length === 0) return [];
  const ownInputs = new Set(model.parents.get(stage.generatorId) ?? []);
  const pulls: DownstreamPull[] = [];
  stage.takes.forEach((take, index) => {
    const offset = index + 1;
    const seenTargets = new Set<string>();
    for (const downstreamId of takeReachableGenerators(model, take.takeId)) {
      if (downstreamId === stage.generatorId) continue;
      for (const parentId of model.parents.get(downstreamId) ?? []) {
        if (ownInputs.has(parentId) || parentId === take.takeId || seenTargets.has(parentId)) continue;
        const slot = board.slots.get(parentId);
        if (!slot) continue;
        seenTargets.add(parentId);
        pulls.push({ takeOffset: offset, targetColumn: slot.column });
      }
    }
  });
  return pulls;
}

function horizontalDistanceToInterval(column: number, left: number, right: number): number {
  if (column < left) return left - column;
  if (column > right) return column - right;
  return 0;
}

function scoreStageColumn(
  row: number,
  column: number,
  width: number,
  inputSlots: readonly NotebookGridSlot[],
  pulls: readonly DownstreamPull[],
  anchorColumn: number,
): StageColumnScore {
  const stageSlots = Array.from({ length: width }, (_, index): NotebookGridSlot => ({
    row,
    column: column + index,
  }));
  const { count, componentOf } = slotComponents([...inputSlots, ...stageSlots]);
  const stageComponent = componentOf.get(slotKey(row, column));
  const right = column + width - 1;

  let directContacts = 0;
  let disconnectedSpan = 0;
  for (const input of inputSlots) {
    if (input.row === row - 1 && input.column >= column && input.column <= right) {
      directContacts += 1;
    }
    if (componentOf.get(slotKey(input.row, input.column)) !== stageComponent) {
      disconnectedSpan += horizontalDistanceToInterval(input.column, column, right);
    }
  }

  let blockedCorridors = 0;
  let downstreamPull = 0;
  for (const pull of pulls) {
    const takeColumn = column + pull.takeOffset;
    if (pull.targetColumn >= column && pull.targetColumn <= right && pull.targetColumn !== takeColumn) {
      blockedCorridors += 1;
    }
    downstreamPull += Math.abs(takeColumn - pull.targetColumn);
  }

  return {
    components: count,
    directContacts,
    disconnectedSpan,
    blockedCorridors,
    downstreamPull,
    anchorDistance: Math.abs(column - anchorColumn),
    column,
  };
}

function compareStageColumnScores(left: StageColumnScore, right: StageColumnScore): number {
  return left.components - right.components
    || right.directContacts - left.directContacts
    || left.disconnectedSpan - right.disconnectedSpan
    || left.blockedCorridors - right.blockedCorridors
    || left.downstreamPull - right.downstreamPull
    || left.anchorDistance - right.anchorDistance
    || left.column - right.column;
}

function stageAnchorColumn(
  board: Board,
  document: RoundsDocument,
  model: NotebookRoundsModel,
  stage: GeneratorRounds,
  row: number,
  inputSlots: readonly NotebookGridSlot[],
  maxColumn: number,
): number {
  const aboveColumns = inputSlots
    .filter((slot) => slot.row === row - 1)
    .map((slot) => slot.column);
  if (aboveColumns.length >= 2) return Math.min(Math.min(...aboveColumns), maxColumn);
  const primaryId = notebookGeneratorPrimaryInputId(document, model, stage.generatorId);
  const anchor = primaryId ? board.slots.get(primaryId)?.column ?? 0 : 0;
  return Math.min(anchor, maxColumn);
}

function bestColumnOnRow(
  board: Board,
  document: RoundsDocument,
  model: NotebookRoundsModel,
  stage: GeneratorRounds,
  row: number,
  width: number,
  inputSlots: readonly NotebookGridSlot[],
  pulls: readonly DownstreamPull[],
  requireDirectContact: boolean,
): StageColumnScore | null {
  const maxColumn = NOTEBOOK_GRID_COLUMN_COUNT - width;
  const anchor = stageAnchorColumn(board, document, model, stage, row, inputSlots, maxColumn);
  let best: StageColumnScore | null = null;
  for (let column = 0; column <= maxColumn; column += 1) {
    if (!spanFitsOnRow(board, row, column, width)) continue;
    const score = scoreStageColumn(row, column, width, inputSlots, pulls, anchor);
    if (requireDirectContact && score.directContacts === 0) continue;
    if (best === null || compareStageColumnScores(score, best) < 0) best = score;
  }
  return best;
}

function placeGeneratorStage(
  board: Board,
  document: RoundsDocument,
  model: NotebookRoundsModel,
  stage: GeneratorRounds,
  sectionTop: number,
  bottom: number,
): { stageRow: number; stageBottom: number; bottom: number } {
  const takeCount = stage.takes.length;
  const inputIds = placedDirectInputs(board, model, stage.generatorId);
  const inputSlots = inputIds.map((id) => board.slots.get(id)!);
  const minRow = Math.max(
    sectionTop,
    ...inputSlots.map((slot) => slot.row + 1),
  );

  if (takeCount > LAST_COLUMN) {
    const startRow = Math.max(minRow, bottom);
    place(board, stage.generatorId, startRow, 0);
    stage.takes.forEach((take, index) => {
      place(board, take.takeId, startRow + Math.floor(index / LAST_COLUMN), 1 + (index % LAST_COLUMN));
    });
    const stageBottom = startRow + Math.ceil(takeCount / LAST_COLUMN);
    return { stageRow: startRow, stageBottom, bottom: Math.max(bottom, stageBottom) };
  }

  const width = 1 + takeCount;
  const pulls = collectDownstreamPulls(board, model, stage);

  let chosenRow = -1;
  let chosenColumn = 0;
  for (let row = minRow; row < bottom; row += 1) {
    if (board.postRows.has(row)) continue;
    const occupied = rowHasCells(board, row);
    const candidate = bestColumnOnRow(board, document, model, stage, row, width, inputSlots, pulls, occupied);
    if (candidate !== null) {
      chosenRow = row;
      chosenColumn = candidate.column;
      break;
    }
  }

  if (chosenRow < 0) {
    chosenRow = Math.max(minRow, bottom);
    const candidate = bestColumnOnRow(board, document, model, stage, chosenRow, width, inputSlots, pulls, false);
    chosenColumn = candidate?.column ?? 0;
  }

  place(board, stage.generatorId, chosenRow, chosenColumn);
  stage.takes.forEach((take, index) => {
    place(board, take.takeId, chosenRow, chosenColumn + 1 + index);
  });
  return {
    stageRow: chosenRow,
    stageBottom: chosenRow + 1,
    bottom: Math.max(bottom, chosenRow + 1),
  };
}

function placeStageFinishes(
  board: Board,
  model: NotebookRoundsModel,
  stage: GeneratorRounds,
  top: number,
  deferredPosts: PendingPost[],
): number {
  const finishes = new Set(model.finishesOf.get(stage.generatorId) ?? []);
  if (finishes.size === 0) return top;
  const childrenIn = (id: string) =>
    (model.children.get(id) ?? []).filter((child) => finishes.has(child)).sort(compareIds);
  const visited = new Set<string>();
  let bottom = top;
  const placeBranch = (id: string, parentColumn: number, column: number, minRow: number): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const cell = model.cellsById.get(id);
    if (cell && isPostLikeCell(cell)) {
      deferredPosts.push({ id, column: parentColumn, minRow });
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
  return bottom;
}

function activeGeneratorIds(generators: readonly GeneratorRounds[]): Set<string> {
  const active = new Set(
    generators.filter((stage) => stage.takes.length > 0).map((stage) => stage.generatorId),
  );
  const byId = new Map(generators.map((stage) => [stage.generatorId, stage]));
  const queue = [...active];
  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const upstreamId of byId.get(id)?.upstreamGeneratorIds ?? []) {
      if (active.has(upstreamId)) continue;
      active.add(upstreamId);
      queue.push(upstreamId);
    }
  }
  return active;
}

function placeStageGroup(
  board: Board,
  document: RoundsDocument,
  model: NotebookRoundsModel,
  stages: readonly GeneratorRounds[],
  sectionTop: number,
): number {
  if (stages.length === 0) return sectionTop;
  const depths = [...new Set(stages.map((stage) => stage.stageDepth))].sort((left, right) => left - right);
  const deferredPosts: PendingPost[] = [];
  let bottom = sectionTop;

  for (const depth of depths) {
    const wave = stages
      .filter((stage) => stage.stageDepth === depth)
      .sort((left, right) =>
        minPlacedInputColumn(board, model, left) - minPlacedInputColumn(board, model, right)
        || left.stageIndex - right.stageIndex);
    for (const stage of wave) {
      const placed = placeGeneratorStage(board, document, model, stage, sectionTop, bottom);
      bottom = placed.bottom;
      const finishBottom = placeStageFinishes(board, model, stage, placed.stageBottom, deferredPosts);
      bottom = Math.max(bottom, finishBottom);
    }
  }

  const postTop = bottom;
  for (const post of deferredPosts) {
    const slot = nearestFreePostSlot(board, post.column, Math.max(postTop, post.minRow));
    place(board, post.id, slot.row, slot.column);
    board.postRows.add(slot.row);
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

function orderMergeLayer(
  layer: readonly string[],
  component: readonly string[],
  parentsIn: (id: string) => readonly string[],
): string[] {
  if (layer.length <= 2) return [...layer];
  const indexById = new Map(layer.map((id, index) => [id, index]));
  const groups: SourceAffinityGroup[] = [];
  for (const id of component) {
    const parentIndices = sourceInputIndices(parentsIn(id), indexById);
    if (parentIndices.length >= 2) {
      groups.push({
        members: parentIndices,
        splitWeight: RUN_GROUP_SPLIT_WEIGHT,
        spanWeight: RUN_GROUP_SPAN_WEIGHT,
      });
    }
  }
  if (groups.length === 0) return [...layer];
  const emptyPrereqs = layer.map(() => [] as number[]);
  const solved = layer.length <= EXACT_SOURCE_DP_LIMIT
    ? solveSourceOrderExact(layer.length, emptyPrereqs, groups)
    : solveSourceOrderGreedy(layer.length, emptyPrereqs, groups);
  const refined = layer.length > NOTEBOOK_GRID_COLUMN_COUNT
    ? refineSourceOrder2D(solved, emptyPrereqs, groups)
    : solved;
  return refined.map((index) => layer[index]!);
}

function placeMergeComponent(
  board: Board,
  model: NotebookRoundsModel,
  component: readonly string[],
  top: number,
): number {
  const members = new Set(component);
  const parentsIn = (id: string) =>
    (model.parents.get(id) ?? []).filter((parent) => members.has(parent)).sort(compareIds);
  const childrenIn = (id: string) =>
    (model.children.get(id) ?? []).filter((child) => members.has(child)).sort(compareIds);

  const indegree = new Map<string, number>();
  for (const id of component) indegree.set(id, parentsIn(id).length);
  const remaining = new Set(component);
  const ordered: string[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining].filter((id) => (indegree.get(id) ?? 0) === 0).sort(compareIds);
    const next = ready[0] ?? [...remaining].sort(compareIds)[0]!;
    remaining.delete(next);
    ordered.push(next);
    for (const child of childrenIn(next)) {
      const current = indegree.get(child);
      if (current !== undefined && current > 0) indegree.set(child, current - 1);
    }
  }

  const depthOf = new Map<string, number>();
  for (const id of ordered) {
    const parentDepths = parentsIn(id)
      .map((parent) => depthOf.get(parent))
      .filter((depth): depth is number => depth !== undefined);
    depthOf.set(id, parentDepths.length === 0 ? 0 : 1 + Math.max(...parentDepths));
  }

  const maxDepth = Math.max(...depthOf.values());
  let bottom = top;
  for (let depth = 0; depth <= maxDepth; depth += 1) {
    const layer = ordered.filter((id) => depthOf.get(id) === depth);
    if (depth === 0) {
      const orderedRoots = orderMergeLayer(layer, ordered, parentsIn);
      bottom = placePackedRowGroup(board, orderedRoots, bottom);
      continue;
    }
    const rowStart = bottom;
    for (const id of layer) {
      const parentSlots = parentsIn(id)
        .map((parent) => board.slots.get(parent))
        .filter((slot): slot is NotebookGridSlot => slot !== undefined);
      const preferred = parentSlots.length > 0 ? Math.min(...parentSlots.map((slot) => slot.column)) : 0;
      const column = columnsNearest(preferred).find((candidate) => isFree(board, rowStart, candidate));
      if (column !== undefined) {
        place(board, id, rowStart, column);
        bottom = Math.max(bottom, rowStart + 1);
      } else {
        const row = firstFreeRow(board, preferred, rowStart + 1);
        place(board, id, row, preferred);
        bottom = Math.max(bottom, row + 1);
      }
    }
  }
  return bottom;
}

function placeComponent(
  board: Board,
  model: NotebookRoundsModel,
  component: readonly string[],
  top: number,
): number {
  const members = new Set(component);
  const hasMultiParent = component.some((id) =>
    (model.parents.get(id) ?? []).filter((parent) => members.has(parent)).length >= 2);
  if (hasMultiParent) return placeMergeComponent(board, model, component, top);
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
  const board: Board = { slots: new Map(), taken: new Set(), postRows: new Set() };
  const noteIds = new Set(model.noteIds);
  let row = 0;

  row = placePackedRowGroup(board, orderSourceIds(document, model), row);
  const activeIds = activeGeneratorIds(model.generators);
  const activeStages = model.generators.filter((stage) => activeIds.has(stage.generatorId));
  const unrunStages = model.generators.filter((stage) => !activeIds.has(stage.generatorId));
  row = placeStageGroup(board, document, model, activeStages, row);
  row = placeStageGroup(board, document, model, unrunStages, row);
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
