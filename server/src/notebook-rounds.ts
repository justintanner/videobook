import type { NotebookCell, NotebookCellType, NotebookEdge, NotebookGridSlot } from "videobook-engine";
import { notebookOccupiedSlots } from "videobook-engine/notebook-grid";
import { generationInputMentions } from "./generation-input-mentions.js";

export type RoundsCell = Pick<NotebookCell, "id" | "type" | "slot">
  & Partial<Pick<NotebookCell, "inputs" | "outputArtifactId" | "prompt" | "model" | "provider">>;

export type RoundsEdge = Pick<NotebookEdge, "source" | "target" | "targetInput">;

export interface RoundsDocument<T extends RoundsCell = RoundsCell> {
  cells: readonly T[];
  edges: readonly RoundsEdge[];
}

export interface GenerationRunInputRef {
  cellId: string;
  artifactId: string | null;
}

export type GenerationRunInputs = Record<string, GenerationRunInputRef>;

export type NotebookPromptChange =
  | { kind: "first" }
  | { kind: "unchanged" }
  | { kind: "rewritten" }
  | { kind: "edited"; removed: string[]; added: string[] };

export interface NotebookModelChange {
  fromModel: string | null;
  toModel: string | null;
  fromProvider: string | null;
  toProvider: string | null;
}

export type NotebookInputChangeKind = "added" | "removed" | "swapped";

export interface NotebookInputChange {
  slot: string;
  kind: NotebookInputChangeKind;
  from: GenerationRunInputRef | null;
  to: GenerationRunInputRef | null;
}

export interface NotebookRunDelta {
  takeId: string;
  previousTakeId: string | null;
  runOrdinal: number;
  promptChange: NotebookPromptChange;
  modelChange: NotebookModelChange | null;
  inputChanges: NotebookInputChange[];
}

export interface NotebookTakeSnapshot {
  takeId: string;
  generatorId: string;
  runOrdinal: number;
  prompt: string;
  promptKey: string;
  roundIndex: number;
  model: string | null;
  provider: string | null;
  runInputs: GenerationRunInputs | null;
}

export interface NotebookRound {
  key: string;
  prompt: string;
  takeIds: string[];
}

export interface GeneratorRounds {
  generatorId: string;
  stageIndex: number;
  stageDepth: number;
  upstreamGeneratorIds: string[];
  rounds: NotebookRound[];
  currentRound: number;
  takes: NotebookTakeSnapshot[];
  runDeltas: NotebookRunDelta[];
}

export interface NotebookRoundsModel {
  cellsById: ReadonlyMap<string, RoundsCell>;
  parents: ReadonlyMap<string, readonly string[]>;
  children: ReadonlyMap<string, readonly string[]>;
  takeOwner: ReadonlyMap<string, string>;
  generators: readonly GeneratorRounds[];
  sourceIds: readonly string[];
  noteIds: readonly string[];
  bandOf: ReadonlyMap<string, string>;
  inputsOf: ReadonlyMap<string, readonly string[]>;
  finishesOf: ReadonlyMap<string, readonly string[]>;
}

const GENERATOR_TYPES: ReadonlySet<NotebookCellType> = new Set([
  "generate_video",
  "generate_image",
  "generate_audio",
]);

const VIDEO_FAMILY: ReadonlySet<NotebookCellType> = new Set(["video", "concat", "splice", "split_video"]);
const IMAGE_FAMILY: ReadonlySet<NotebookCellType> = new Set(["image"]);
const AUDIO_FAMILY: ReadonlySet<NotebookCellType> = new Set(["audio", "extract_audio"]);
const PUBLISHED_POST_OPERATION = "post_to_x";
const PREP_MEDIA_ROLES: ReadonlySet<string> = new Set([
  "cut-clip-output",
  "extract-frame-output",
  "extract-audio-output",
]);
const PREP_SOURCE_OPERATIONS: ReadonlySet<string> = new Set([
  "extract_video_clip",
  "trim_video",
  "extract_frame",
  "extract_audio",
]);
const TRENDING_NOTES_ROLE = /^trending-notes-\d+$/u;

const PROMPT_TOKEN = /[^\s,.;:!?]+|[,.;:!?]/gu;
const NOT_RUN = "~";
const REWRITE_SIMILARITY = 0.5;
const DIFF_CELL_LIMIT = 40_000;
const PUNCTUATION = /^[,.;:!?]$/u;
const PROVIDER_PREFIX = /^([a-z][a-z0-9-]*):/u;

type DiffKind = "same" | "removed" | "added";

interface DiffToken {
  kind: DiffKind;
  token: string;
}

export function compareIds(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export function isRoundsGenerator(cell: Pick<RoundsCell, "type">): boolean {
  return GENERATOR_TYPES.has(cell.type);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function replaceArtifactSlotMentions(
  text: string,
  artifactSlotMap: ReadonlyMap<string, string>,
): string {
  let out = text;
  const entries = [...artifactSlotMap.entries()]
    .filter(([artifactId, slot]) => artifactId.length > 0 && slot.length > 0)
    .sort((left, right) => right[0].length - left[0].length);
  for (const [artifactId, slot] of entries) {
    const pattern = new RegExp(`@${escapeRegExp(artifactId)}(?![\\w-])`, "giu");
    out = out.replace(pattern, `@${slot.toLowerCase()}`);
  }
  return out;
}

export function canonicalizeNotebookPrompt(
  text: string,
  artifactSlotMap?: ReadonlyMap<string, string>,
): string {
  let out = artifactSlotMap && artifactSlotMap.size > 0
    ? replaceArtifactSlotMentions(text, artifactSlotMap)
    : text;
  out = out
    .replace(/<<<(image|video)_([1-9]\d*)>>>/giu, (_match, kind: string, index: string) =>
      `@${kind.toLowerCase()}${index}`)
    .replace(/<(IMAGE|VIDEO)_REF_(\d+)>/gu, (_match, kind: string, index: string) =>
      `@${kind.toLowerCase()}${Number(index) + 1}`)
    .replace(/<IMAGE_(\d+)>/gu, (_match, index: string) =>
      `@image${Number(index) + 1}`)
    .replace(/<Picture\s+([1-9]\d*)>/giu, (_match, index: string) =>
      `@image${index}`)
    .replace(/\[@reference_image_([1-9]\d*)\]/giu, (_match, index: string) =>
      `@image${index}`)
    .replace(/\[reference_audio_([1-9]\d*)\]/giu, (_match, index: string) =>
      `@audio${index}`)
    .replace(/\[Image\s+([1-9]\d*)\]/giu, (_match, index: string) =>
      `@image${index}`)
    .replace(/@(first|last)_frame(?![\w-])/giu, (_match, which: string) =>
      `@${which.toLowerCase()}frame`)
    .replace(/@(image|video|audio|keyframe)_([1-9]\d*)(?![\w-])/giu, (_match, kind: string, index: string) =>
      `@${kind.toLowerCase()}${index}`)
    .replace(/@(image|video|audio)\s+([1-9]\d*)(?![\w-])/giu, (_match, kind: string, index: string) =>
      `@${kind.toLowerCase()}${index}`)
    .replace(/@(firstframe|lastframe|loop|(?:image|video|audio|keyframe)[1-9]\d*)(?![\w-])/giu, (_match, token: string) =>
      `@${token.toLowerCase()}`)
    .replace(/\bthe\s+source\s+video\b/giu, "@video1")
    .replace(/\breference\s+(image|video|audio)\s+([1-9]\d*)\b/giu, (_match, kind: string, index: string) =>
      `@${kind.toLowerCase()}${index}`)
    .replace(/\bthe\s+first\s+frame\b/giu, "@firstframe")
    .replace(/\bthe\s+last\s+frame\b/giu, "@lastframe")
    .replace(/\bthe\s+loop\s+frame\b/giu, "@loop")
    .replace(/\bkeyframe\s+([1-9]\d*)\b/giu, (_match, index: string) =>
      `@keyframe${index}`);
  return out.replace(/[ \t]{2,}/gu, " ").trim();
}

function notebookPromptTokens(text: string): string[] {
  return text.match(PROMPT_TOKEN) ?? [];
}

export function notebookPromptKey(
  text: string,
  artifactSlotMap?: ReadonlyMap<string, string>,
): string {
  return notebookPromptTokens(canonicalizeNotebookPrompt(text, artifactSlotMap)).join(" ").toLowerCase();
}

function sameToken(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function sharedEnds(previous: readonly string[], next: readonly string[]): { prefix: number; suffix: number } {
  let prefix = 0;
  while (prefix < previous.length && prefix < next.length && sameToken(previous[prefix]!, next[prefix]!)) prefix += 1;
  let suffix = 0;
  while (
    suffix < previous.length - prefix
    && suffix < next.length - prefix
    && sameToken(previous[previous.length - 1 - suffix]!, next[next.length - 1 - suffix]!)
  ) suffix += 1;
  return { prefix, suffix };
}

function lcsTable(previous: readonly string[], next: readonly string[]): number[][] {
  const table = Array.from({ length: previous.length + 1 }, () => new Array<number>(next.length + 1).fill(0));
  for (let i = 1; i <= previous.length; i += 1) {
    for (let j = 1; j <= next.length; j += 1) {
      table[i]![j] = sameToken(previous[i - 1]!, next[j - 1]!)
        ? table[i - 1]![j - 1]! + 1
        : Math.max(table[i - 1]![j]!, table[i]![j - 1]!);
    }
  }
  return table;
}

function middleDiff(previous: readonly string[], next: readonly string[]): DiffToken[] {
  const table = lcsTable(previous, next);
  const tokens: DiffToken[] = [];
  let i = previous.length;
  let j = next.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && sameToken(previous[i - 1]!, next[j - 1]!)) {
      tokens.push({ kind: "same", token: next[j - 1]! });
      i -= 1;
      j -= 1;
    } else if (j > 0 && (i === 0 || table[i]![j - 1]! >= table[i - 1]![j]!)) {
      tokens.push({ kind: "added", token: next[j - 1]! });
      j -= 1;
    } else {
      tokens.push({ kind: "removed", token: previous[i - 1]! });
      i -= 1;
    }
  }
  return tokens.reverse();
}

function joinTokens(tokens: readonly string[]): string {
  return tokens
    .reduce((text, token) => (PUNCTUATION.test(token) || text === "" ? `${text}${token}` : `${text} ${token}`), "")
    .replace(/^[\s,.;:!?]+/u, "")
    .replace(/[\s,;:]+$/u, "");
}

function changedRuns(tokens: readonly DiffToken[], kind: Exclude<DiffKind, "same">): string[] {
  const runs: string[][] = [];
  let open = false;
  for (const entry of tokens) {
    if (entry.kind === kind) {
      if (!open) runs.push([]);
      runs.at(-1)!.push(entry.token);
      open = true;
    } else if (entry.kind === "same") {
      open = false;
    }
  }
  return runs.map(joinTokens).filter((run) => run.length > 0);
}

export function notebookPromptChange(previous: string, next: string): NotebookPromptChange {
  const normalizedPrevious = canonicalizeNotebookPrompt(previous);
  const normalizedNext = canonicalizeNotebookPrompt(next);
  if (notebookPromptKey(normalizedPrevious) === notebookPromptKey(normalizedNext)) {
    return { kind: "unchanged" };
  }
  const before = notebookPromptTokens(normalizedPrevious);
  const after = notebookPromptTokens(normalizedNext);
  const { prefix, suffix } = sharedEnds(before, after);
  const middleBefore = before.slice(prefix, before.length - suffix);
  const middleAfter = after.slice(prefix, after.length - suffix);
  if (middleBefore.length * middleAfter.length > DIFF_CELL_LIMIT) return { kind: "rewritten" };
  const middle = middleDiff(middleBefore, middleAfter);
  const same = prefix + suffix + middle.filter((entry) => entry.kind === "same").length;
  const similarity = (2 * same) / Math.max(1, before.length + after.length);
  if (similarity < REWRITE_SIMILARITY) return { kind: "rewritten" };
  return { kind: "edited", removed: changedRuns(middle, "removed"), added: changedRuns(middle, "added") };
}

function stringInput(cell: RoundsCell, key: string): string | undefined {
  const value = cell.inputs?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function isPostLikeCell(cell: RoundsCell): boolean {
  return cell.type === "post" || stringInput(cell, "sourceOperation") === PUBLISHED_POST_OPERATION;
}

function isTrendingNoteCell(cell: RoundsCell): boolean {
  const role = stringInput(cell, "workflowRole");
  return role === "trending-summary" || (role !== undefined && TRENDING_NOTES_ROLE.test(role));
}

function isSourcePrepCell(cell: RoundsCell): boolean {
  if (cell.type === "extract_audio") return true;
  const mediaRole = stringInput(cell, "mediaRole");
  if (mediaRole && PREP_MEDIA_ROLES.has(mediaRole)) return true;
  const sourceOperation = stringInput(cell, "sourceOperation");
  return sourceOperation !== undefined && PREP_SOURCE_OPERATIONS.has(sourceOperation);
}

function postSourceCellId(cell: RoundsCell, owners: ReadonlyMap<string, string>): string | undefined {
  const post = cell.inputs?.post;
  if (!post || typeof post !== "object") return undefined;
  const source = (post as Record<string, unknown>).source;
  if (!source || typeof source !== "object") return undefined;
  const sourceRecord = source as Record<string, unknown>;
  const cellId = sourceRecord.cellId;
  if (typeof cellId === "string" && cellId.length > 0) return cellId;
  const artifactId = sourceRecord.artifactId;
  return typeof artifactId === "string" && artifactId.length > 0 ? owners.get(artifactId) : undefined;
}

function versionArtifactIds(cell: RoundsCell): string[] {
  const versions = cell.inputs?.outputVersionArtifactIds;
  return Array.isArray(versions)
    ? versions.filter((value): value is string => typeof value === "string")
    : [];
}

function artifactOwners(cells: readonly RoundsCell[]): Map<string, string> {
  const owners = new Map<string, string>();
  for (const cell of cells) {
    if (cell.type === "timeline" || isPostLikeCell(cell)) continue;
    if (cell.outputArtifactId && !owners.has(cell.outputArtifactId)) {
      owners.set(cell.outputArtifactId, cell.id);
    }
  }
  for (const cell of cells) {
    if (cell.type === "timeline" || isPostLikeCell(cell)) continue;
    for (const artifactId of versionArtifactIds(cell)) {
      if (artifactId && !owners.has(artifactId)) owners.set(artifactId, cell.id);
    }
  }
  return owners;
}

function declaredParents(cell: RoundsCell, owners: ReadonlyMap<string, string>): string[] {
  if (cell.type === "timeline") return [];
  const artifactId = stringInput(cell, "sourceArtifactId") ?? stringInput(cell, "source_asset_id");
  return [
    stringInput(cell, "producerCellId"),
    stringInput(cell, "sourceCellId"),
    cell.type === "post"
      ? postSourceCellId(cell, owners)
      : (artifactId === undefined ? undefined : owners.get(artifactId)),
  ].filter((id): id is string => id !== undefined);
}

function familyRank(type: NotebookCellType): number {
  if (VIDEO_FAMILY.has(type)) return 0;
  if (IMAGE_FAMILY.has(type)) return 1;
  if (AUDIO_FAMILY.has(type)) return 2;
  return 3;
}

export function compareRoundsInputs(
  cellsById: ReadonlyMap<string, RoundsCell>,
): (left: string, right: string) => number {
  return (left, right) => {
    const leftCell = cellsById.get(left);
    const rightCell = cellsById.get(right);
    const byFamily = (leftCell ? familyRank(leftCell.type) : 4) - (rightCell ? familyRank(rightCell.type) : 4);
    return byFamily || compareIds(left, right);
  };
}

function linkable(cellsById: ReadonlyMap<string, RoundsCell>, id: string): boolean {
  const cell = cellsById.get(id);
  return cell !== undefined && cell.type !== "timeline";
}

function addLink(links: Map<string, string[]>, from: string, to: string): void {
  const list = links.get(from) ?? [];
  if (!list.includes(to)) list.push(to);
  links.set(from, list);
}

function roundsLinks(
  document: RoundsDocument,
  cellsById: ReadonlyMap<string, RoundsCell>,
  owners: ReadonlyMap<string, string>,
): { parents: Map<string, string[]>; children: Map<string, string[]> } {
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const link = (parent: string, child: string) => {
    if (parent === child || !linkable(cellsById, parent) || !linkable(cellsById, child)) return;
    addLink(parents, child, parent);
    addLink(children, parent, child);
  };
  for (const edge of document.edges) link(edge.source, edge.target);
  for (const cell of document.cells) {
    for (const parent of declaredParents(cell, owners)) link(parent, cell.id);
  }
  return { parents, children };
}

function takeOwners(
  document: RoundsDocument,
  cellsById: ReadonlyMap<string, RoundsCell>,
): Map<string, string> {
  const owners = new Map<string, string>();
  const ownTake = (generatorId: string | undefined, takeId: string) => {
    const generator = generatorId === undefined ? undefined : cellsById.get(generatorId);
    const take = cellsById.get(takeId);
    if (!generator || !take || !isRoundsGenerator(generator) || isRoundsGenerator(take)) return;
    if (take.type === "timeline" || owners.has(takeId)) return;
    owners.set(takeId, generator.id);
  };
  for (const cell of document.cells) ownTake(stringInput(cell, "producerCellId"), cell.id);
  for (const edge of document.edges) {
    if (edge.targetInput === "media") ownTake(edge.source, edge.target);
  }
  return owners;
}

function parseRunInputs(cell: RoundsCell): GenerationRunInputs | null {
  const raw = cell.inputs?.runInputs;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const parsed: GenerationRunInputs = {};
  for (const [slot, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const entry = value as Record<string, unknown>;
    if (typeof entry.cellId !== "string" || entry.cellId.length === 0) continue;
    parsed[slot] = {
      cellId: entry.cellId,
      artifactId: typeof entry.artifactId === "string" && entry.artifactId.length > 0
        ? entry.artifactId
        : null,
    };
  }
  return parsed;
}

function recordedRunOrdinal(cell: RoundsCell): number | null {
  const value = cell.inputs?.runOrdinal;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function compareTakeOrder(
  cellsById: ReadonlyMap<string, RoundsCell>,
): (leftId: string, rightId: string) => number {
  return (leftId, rightId) => {
    const leftCell = cellsById.get(leftId);
    const rightCell = cellsById.get(rightId);
    const leftOrd = leftCell ? recordedRunOrdinal(leftCell) : null;
    const rightOrd = rightCell ? recordedRunOrdinal(rightCell) : null;
    if (leftOrd !== null && rightOrd !== null && leftOrd !== rightOrd) {
      return leftOrd - rightOrd;
    }
    return compareIds(leftId, rightId);
  };
}

function effectiveProvider(model: string | null, provider: string | null): string | null {
  if (provider) return provider;
  if (!model) return null;
  return PROVIDER_PREFIX.exec(model)?.[1] ?? null;
}

function modelChangeBetween(
  previous: Pick<NotebookTakeSnapshot, "model" | "provider">,
  next: Pick<NotebookTakeSnapshot, "model" | "provider">,
): NotebookModelChange | null {
  const prevModel = previous.model ?? null;
  const nextModel = next.model ?? null;
  const prevProvider = previous.provider ?? null;
  const nextProvider = next.provider ?? null;
  if (
    prevModel === nextModel
    && effectiveProvider(prevModel, prevProvider) === effectiveProvider(nextModel, nextProvider)
  ) {
    return null;
  }
  return {
    fromModel: prevModel,
    toModel: nextModel,
    fromProvider: prevProvider,
    toProvider: nextProvider,
  };
}

function inputChangesBetween(
  previous: GenerationRunInputs | null,
  next: GenerationRunInputs | null,
): NotebookInputChange[] {
  if (previous === null || next === null) return [];
  const slots = [...new Set([...Object.keys(previous), ...Object.keys(next)])].sort(compareIds);
  const changes: NotebookInputChange[] = [];
  for (const slot of slots) {
    const from = previous[slot] ?? null;
    const to = next[slot] ?? null;
    if (!from && to) {
      changes.push({ slot, kind: "added", from: null, to });
    } else if (from && !to) {
      changes.push({ slot, kind: "removed", from, to: null });
    } else if (from && to && (from.cellId !== to.cellId || from.artifactId !== to.artifactId)) {
      changes.push({ slot, kind: "swapped", from, to });
    }
  }
  return changes;
}

function notebookTakeDelta(
  previous: NotebookTakeSnapshot | null,
  next: NotebookTakeSnapshot,
): NotebookRunDelta {
  if (!previous) {
    return {
      takeId: next.takeId,
      previousTakeId: null,
      runOrdinal: next.runOrdinal,
      promptChange: { kind: "first" },
      modelChange: null,
      inputChanges: [],
    };
  }
  return {
    takeId: next.takeId,
    previousTakeId: previous.takeId,
    runOrdinal: next.runOrdinal,
    promptChange: previous.promptKey === next.promptKey
      ? { kind: "unchanged" }
      : notebookPromptChange(previous.prompt, next.prompt),
    modelChange: modelChangeBetween(previous, next),
    inputChanges: inputChangesBetween(previous.runInputs, next.runInputs),
  };
}

function generatorArtifactSlots(
  document: RoundsDocument,
  generatorId: string,
  cellsById: ReadonlyMap<string, RoundsCell>,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const mention of generationInputMentions(generatorId, document.cells, document.edges)) {
    const source = cellsById.get(mention.sourceCellId);
    if (!source) continue;
    for (const artifactId of [source.outputArtifactId, ...versionArtifactIds(source)]) {
      if (artifactId && !map.has(artifactId)) map.set(artifactId, mention.token);
    }
  }
  return map;
}

function takeArtifactSlots(
  base: ReadonlyMap<string, string>,
  runInputs: GenerationRunInputs | null,
): Map<string, string> {
  const map = new Map(base);
  if (!runInputs) return map;
  for (const [slot, ref] of Object.entries(runInputs)) {
    if (ref.artifactId) map.set(ref.artifactId, slot);
  }
  return map;
}

function takePrompt(
  cell: RoundsCell,
  artifactSlotMap: ReadonlyMap<string, string>,
): string {
  const raw = cell.prompt ?? stringInput(cell, "resolvedPrompt") ?? "";
  return canonicalizeNotebookPrompt(raw, artifactSlotMap);
}

function generatorRounds(
  document: RoundsDocument,
  generator: RoundsCell,
  takeIds: readonly string[],
  cellsById: ReadonlyMap<string, RoundsCell>,
): GeneratorRounds {
  const baseArtifactSlots = generatorArtifactSlots(document, generator.id, cellsById);
  const rounds: NotebookRound[] = [];
  const takes: NotebookTakeSnapshot[] = [];
  const sortedTakeIds = [...takeIds].sort(compareTakeOrder(cellsById));
  sortedTakeIds.forEach((takeId, index) => {
    const takeCell = cellsById.get(takeId)!;
    const runInputs = parseRunInputs(takeCell);
    const artifactSlotMap = takeArtifactSlots(baseArtifactSlots, runInputs);
    const prompt = takePrompt(takeCell, artifactSlotMap);
    const key = notebookPromptKey(prompt, artifactSlotMap);
    let roundIndex = rounds.findIndex((candidate) => candidate.key === key);
    if (roundIndex >= 0) {
      rounds[roundIndex]!.takeIds.push(takeId);
    } else {
      roundIndex = rounds.length;
      rounds.push({ key, prompt, takeIds: [takeId] });
    }
    takes.push({
      takeId,
      generatorId: generator.id,
      runOrdinal: recordedRunOrdinal(takeCell) ?? index + 1,
      prompt,
      promptKey: key,
      roundIndex,
      model: takeCell.model?.trim() || null,
      provider: takeCell.provider?.trim() || null,
      runInputs,
    });
  });
  const current = notebookPromptKey(generator.prompt ?? "", baseArtifactSlots);
  const runDeltas = takes.map((take, index) =>
    notebookTakeDelta(index > 0 ? takes[index - 1]! : null, take));
  return {
    generatorId: generator.id,
    stageIndex: 0,
    stageDepth: 0,
    upstreamGeneratorIds: [],
    rounds,
    currentRound: rounds.findIndex((round) => round.key === current),
    takes,
    runDeltas,
  };
}

function bandOrder(rounds: GeneratorRounds): string {
  return rounds.takes[0]?.takeId ?? `${NOT_RUN}${rounds.generatorId}`;
}

function compareGeneratorChronology(left: GeneratorRounds, right: GeneratorRounds): number {
  return compareIds(bandOrder(left), bandOrder(right)) || compareIds(left.generatorId, right.generatorId);
}

function resolvedRunInputCellIds(
  takes: readonly NotebookTakeSnapshot[],
  cellsById: ReadonlyMap<string, RoundsCell>,
  owners: ReadonlyMap<string, string>,
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const take of takes) {
    if (!take.runInputs) continue;
    for (const ref of Object.values(take.runInputs)) {
      const resolved = cellsById.has(ref.cellId)
        ? ref.cellId
        : (ref.artifactId ? owners.get(ref.artifactId) : undefined);
      if (!resolved || seen.has(resolved) || !linkable(cellsById, resolved)) continue;
      seen.add(resolved);
      ids.push(resolved);
    }
  }
  return ids;
}

function generatorDependencyGraph(
  generators: readonly GeneratorRounds[],
  cellsById: ReadonlyMap<string, RoundsCell>,
  links: { parents: ReadonlyMap<string, readonly string[]>; children: ReadonlyMap<string, readonly string[]> },
  takeOwner: ReadonlyMap<string, string>,
  owners: ReadonlyMap<string, string>,
): { upstream: Map<string, Set<string>>; downstream: Map<string, Set<string>> } {
  const upstream = new Map<string, Set<string>>();
  const downstream = new Map<string, Set<string>>();
  for (const gen of generators) {
    upstream.set(gen.generatorId, new Set());
    downstream.set(gen.generatorId, new Set());
  }
  for (const gen of generators) {
    const visited = new Set<string>([gen.generatorId]);
    const queue: string[] = [
      ...(links.parents.get(gen.generatorId) ?? []),
      ...resolvedRunInputCellIds(gen.takes, cellsById, owners),
    ];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);
      const cell = cellsById.get(current);
      if (!cell || cell.type === "timeline") continue;
      if (isRoundsGenerator(cell)) {
        if (current !== gen.generatorId && upstream.has(current)) {
          upstream.get(gen.generatorId)!.add(current);
          downstream.get(current)!.add(gen.generatorId);
        }
        continue;
      }
      const owner = takeOwner.get(current);
      if (owner !== undefined) {
        if (owner !== gen.generatorId && upstream.has(owner)) {
          upstream.get(gen.generatorId)!.add(owner);
          downstream.get(owner)!.add(gen.generatorId);
        }
        continue;
      }
      for (const parent of links.parents.get(current) ?? []) {
        if (!visited.has(parent)) queue.push(parent);
      }
    }
  }
  return { upstream, downstream };
}

function orderedGenerators(
  document: RoundsDocument,
  cellsById: ReadonlyMap<string, RoundsCell>,
  links: { parents: ReadonlyMap<string, readonly string[]>; children: ReadonlyMap<string, readonly string[]> },
  takeOwner: ReadonlyMap<string, string>,
  owners: ReadonlyMap<string, string>,
): GeneratorRounds[] {
  const takesBy = new Map<string, string[]>();
  for (const [takeId, generatorId] of takeOwner) {
    takesBy.set(generatorId, [...(takesBy.get(generatorId) ?? []), takeId]);
  }
  const unsorted = document.cells
    .filter(isRoundsGenerator)
    .map((generator) => generatorRounds(document, generator, takesBy.get(generator.id) ?? [], cellsById));
  if (unsorted.length === 0) return [];
  const { upstream, downstream } = generatorDependencyGraph(unsorted, cellsById, links, takeOwner, owners);
  const indegree = new Map<string, number>();
  for (const gen of unsorted) {
    indegree.set(gen.generatorId, upstream.get(gen.generatorId)?.size ?? 0);
  }
  const remaining = new Map(unsorted.map((gen) => [gen.generatorId, gen]));
  const ordered: GeneratorRounds[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining.values()]
      .filter((gen) => (indegree.get(gen.generatorId) ?? 0) === 0)
      .sort(compareGeneratorChronology);
    const next = ready[0] ?? [...remaining.values()].sort(compareGeneratorChronology)[0]!;
    remaining.delete(next.generatorId);
    ordered.push(next);
    for (const dependentId of downstream.get(next.generatorId) ?? []) {
      const current = indegree.get(dependentId);
      if (current !== undefined && current > 0) indegree.set(dependentId, current - 1);
    }
  }
  const stageIndexById = new Map(ordered.map((gen, index) => [gen.generatorId, index]));
  const depthById = new Map<string, number>();
  return ordered.map((gen, stageIndex) => {
    const upstreamIds = [...(upstream.get(gen.generatorId) ?? [])]
      .sort((left, right) => (stageIndexById.get(left) ?? 0) - (stageIndexById.get(right) ?? 0));
    const placedUpstreamDepths = upstreamIds
      .map((id) => depthById.get(id))
      .filter((depth): depth is number => depth !== undefined);
    const stageDepth = placedUpstreamDepths.length === 0 ? 0 : 1 + Math.max(...placedUpstreamDepths);
    depthById.set(gen.generatorId, stageDepth);
    return {
      ...gen,
      stageIndex,
      stageDepth,
      upstreamGeneratorIds: upstreamIds,
    };
  });
}

function roundsTakeIds(rounds: GeneratorRounds): string[] {
  return rounds.takes.map((take) => take.takeId);
}

function collectStageFinishes(
  generators: readonly GeneratorRounds[],
  cellsById: ReadonlyMap<string, RoundsCell>,
  links: { parents: ReadonlyMap<string, readonly string[]>; children: ReadonlyMap<string, readonly string[]> },
  takeOwner: ReadonlyMap<string, string>,
): { finishOwner: Map<string, string>; finishesOf: Map<string, string[]> } {
  const latestStageByCell = new Map<string, number>();
  const canBeFinish = (id: string) => {
    const cell = cellsById.get(id);
    return cell !== undefined && !isRoundsGenerator(cell) && !takeOwner.has(id) && cell.type !== "timeline";
  };
  generators.forEach((generator, stageIndex) => {
    const visited = new Set<string>();
    const queue = [
      ...roundsTakeIds(generator).flatMap((takeId) => links.children.get(takeId) ?? []),
      ...(links.children.get(generator.generatorId) ?? []),
    ].filter(canBeFinish);
    for (const id of queue) visited.add(id);
    while (queue.length > 0) {
      const id = queue.shift()!;
      const previous = latestStageByCell.get(id);
      if (previous === undefined || stageIndex > previous) {
        latestStageByCell.set(id, stageIndex);
      }
      for (const child of links.children.get(id) ?? []) {
        if (!canBeFinish(child) || visited.has(child)) continue;
        visited.add(child);
        queue.push(child);
      }
    }
  });
  const finishOwner = new Map<string, string>();
  const finishesOf = new Map<string, string[]>(generators.map((generator) => [generator.generatorId, []]));
  for (const [cellId, stageIndex] of latestStageByCell) {
    const generatorId = generators[stageIndex]!.generatorId;
    finishOwner.set(cellId, generatorId);
    finishesOf.get(generatorId)!.push(cellId);
  }
  return { finishOwner, finishesOf };
}

function orderSources(
  sourceSet: ReadonlySet<string>,
  cellsById: ReadonlyMap<string, RoundsCell>,
  links: { parents: ReadonlyMap<string, readonly string[]>; children: ReadonlyMap<string, readonly string[]> },
): string[] {
  if (sourceSet.size === 0) return [];
  const compare = compareRoundsInputs(cellsById);
  const parentsIn = (id: string) => (links.parents.get(id) ?? []).filter((parent) => sourceSet.has(parent));
  const childrenIn = (id: string) => (links.children.get(id) ?? []).filter((child) => sourceSet.has(child)).sort(compare);
  const roots = [...sourceSet].filter((id) => parentsIn(id).length === 0).sort(compare);
  const ordered: string[] = [];
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    ordered.push(id);
    for (const child of childrenIn(id)) {
      if (visited.has(child)) continue;
      if (parentsIn(child).every((parent) => visited.has(parent))) {
        visit(child);
      }
    }
  };
  roots.forEach(visit);
  [...sourceSet].filter((id) => !visited.has(id)).sort(compare).forEach(visit);
  return ordered;
}

function claimBands(
  document: RoundsDocument,
  generators: readonly GeneratorRounds[],
  cellsById: ReadonlyMap<string, RoundsCell>,
  links: { parents: ReadonlyMap<string, readonly string[]>; children: ReadonlyMap<string, readonly string[]> },
  takeOwner: ReadonlyMap<string, string>,
  owners: ReadonlyMap<string, string>,
): {
  sourceIds: string[];
  noteIds: string[];
  bandOf: Map<string, string>;
  inputsOf: Map<string, string[]>;
  finishesOf: Map<string, string[]>;
} {
  const bandOf = new Map<string, string>(takeOwner);
  for (const generator of generators) bandOf.set(generator.generatorId, generator.generatorId);

  const { finishOwner, finishesOf } = collectStageFinishes(generators, cellsById, links, takeOwner);
  for (const [cellId, generatorId] of finishOwner) bandOf.set(cellId, generatorId);

  const sourceSet = new Set<string>();
  const inputsOf = new Map<string, string[]>(generators.map((generator) => [generator.generatorId, []]));
  const claimableSource = (id: string) => {
    const cell = cellsById.get(id);
    return cell !== undefined && !bandOf.has(id) && !isRoundsGenerator(cell) && cell.type !== "timeline";
  };

  for (const generator of generators) {
    const band = generator.generatorId;
    const inputs = inputsOf.get(band)!;
    const queue = [
      ...(links.parents.get(band) ?? []),
      ...resolvedRunInputCellIds(generator.takes, cellsById, owners),
    ].filter(claimableSource);
    const queued = new Set<string>();
    const claimSource = (id: string) => {
      if (!claimableSource(id)) return;
      bandOf.set(id, band);
      sourceSet.add(id);
      inputs.push(id);
    };
    for (const id of queue) {
      if (queued.has(id)) continue;
      queued.add(id);
      claimSource(id);
    }
    for (let index = 0; index < queue.length; index += 1) {
      const id = queue[index]!;
      for (const parent of links.parents.get(id) ?? []) {
        if (!claimableSource(parent) || queued.has(parent)) continue;
        queued.add(parent);
        claimSource(parent);
        queue.push(parent);
      }
    }
  }

  const prepQueue = [...sourceSet];
  for (let index = 0; index < prepQueue.length; index += 1) {
    const id = prepQueue[index]!;
    const band = bandOf.get(id);
    if (!band) continue;
    for (const child of links.children.get(id) ?? []) {
      const childCell = cellsById.get(child);
      if (!childCell || !claimableSource(child) || !isSourcePrepCell(childCell)) continue;
      bandOf.set(child, band);
      sourceSet.add(child);
      inputsOf.get(band)!.push(child);
      prepQueue.push(child);
    }
  }

  const sourceIds = orderSources(sourceSet, cellsById, links);
  const hasLinks = (id: string) =>
    (links.parents.get(id)?.length ?? 0) > 0 || (links.children.get(id)?.length ?? 0) > 0;
  const noteIds = document.cells
    .filter((cell) =>
      cell.type !== "timeline"
      && !bandOf.has(cell.id)
      && (isTrendingNoteCell(cell) || (cell.type === "prompt" && !hasLinks(cell.id))))
    .map((cell) => cell.id);

  return { sourceIds, noteIds, bandOf, inputsOf, finishesOf };
}

export function notebookRoundsModel(document: RoundsDocument): NotebookRoundsModel {
  const cellsById = new Map(document.cells.map((cell) => [cell.id, cell]));
  const owners = artifactOwners(document.cells);
  const links = roundsLinks(document, cellsById, owners);
  const takeOwner = takeOwners(document, cellsById);
  const generators = orderedGenerators(document, cellsById, links, takeOwner, owners);
  const claims = claimBands(document, generators, cellsById, links, takeOwner, owners);
  return {
    cellsById,
    parents: links.parents,
    children: links.children,
    takeOwner,
    generators,
    ...claims,
  };
}

export function generatorRoundsOf(
  model: NotebookRoundsModel,
  generatorId: string,
): GeneratorRounds | undefined {
  return model.generators.find((rounds) => rounds.generatorId === generatorId);
}

export function isLinkedCell(model: NotebookRoundsModel, id: string): boolean {
  return (model.parents.get(id)?.length ?? 0) > 0 || (model.children.get(id)?.length ?? 0) > 0;
}

export interface RoundHeaderSlot {
  generatorId: string;
  round: number;
  slot: NotebookGridSlot;
}

export function notebookSlotKey(slot: NotebookGridSlot): string {
  return `${slot.row}:${slot.column}`;
}

function stackedColumn(cells: readonly RoundsCell[]): NotebookGridSlot | null {
  const column = cells[0]?.slot.column;
  if (column === undefined || cells.some((cell) => cell.slot.column !== column)) return null;
  const rows = cells.map((cell) => cell.slot.row).sort((left, right) => left - right);
  const contiguous = rows.every((row, index) => index === 0 || row === rows[index - 1]! + 1);
  return contiguous ? { row: rows[0]!, column } : null;
}

function roundHeaderSlot(
  model: NotebookRoundsModel,
  round: NotebookRound,
  taken: ReadonlySet<string>,
): NotebookGridSlot | null {
  const top = stackedColumn(round.takeIds.map((id) => model.cellsById.get(id)!));
  if (!top || top.row === 0) return null;
  const slot = { row: top.row - 1, column: top.column };
  return taken.has(notebookSlotKey(slot)) ? null : slot;
}

export function notebookRoundHeaderSlots(model: NotebookRoundsModel): RoundHeaderSlot[] {
  const taken = new Set(notebookOccupiedSlots([...model.cellsById.values()]).map(notebookSlotKey));
  const headers: RoundHeaderSlot[] = [];
  for (const rounds of model.generators.filter((candidate) => candidate.rounds.length > 1)) {
    const generator = model.cellsById.get(rounds.generatorId);
    if (!generator) continue;
    if (rounds.takes.some((take) => model.cellsById.get(take.takeId)?.slot.row === generator.slot.row)) {
      continue;
    }
    rounds.rounds.forEach((round, index) => {
      const slot = roundHeaderSlot(model, round, taken);
      if (!slot) return;
      taken.add(notebookSlotKey(slot));
      headers.push({ generatorId: rounds.generatorId, round: index, slot });
    });
  }
  return headers;
}
