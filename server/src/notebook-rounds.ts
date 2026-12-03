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

function postSourceCellId(cell: RoundsCell): string | undefined {
  const post = cell.inputs?.post;
  if (!post || typeof post !== "object") return undefined;
  const source = (post as Record<string, unknown>).source;
  if (!source || typeof source !== "object") return undefined;
  const cellId = (source as Record<string, unknown>).cellId;
  return typeof cellId === "string" && cellId.length > 0 ? cellId : undefined;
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
    for (const artifactId of [cell.outputArtifactId, ...versionArtifactIds(cell)]) {
      if (artifactId && !owners.has(artifactId)) owners.set(artifactId, cell.id);
    }
  }
  return owners;
}

function declaredParents(cell: RoundsCell, owners: ReadonlyMap<string, string>): string[] {
  const artifactId = stringInput(cell, "sourceArtifactId") ?? stringInput(cell, "source_asset_id");
  return [
    stringInput(cell, "producerCellId"),
    stringInput(cell, "sourceCellId"),
    artifactId === undefined ? undefined : owners.get(artifactId),
    cell.type === "post" ? postSourceCellId(cell) : undefined,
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
): { parents: Map<string, string[]>; children: Map<string, string[]> } {
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const link = (parent: string, child: string) => {
    if (parent === child || !linkable(cellsById, parent) || !linkable(cellsById, child)) return;
    addLink(parents, child, parent);
    addLink(children, parent, child);
  };
  for (const edge of document.edges) link(edge.source, edge.target);
  const owners = artifactOwners(document.cells);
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
    rounds,
    currentRound: rounds.findIndex((round) => round.key === current),
    takes,
    runDeltas,
  };
}

function bandOrder(rounds: GeneratorRounds): string {
  return rounds.rounds[0]?.takeIds[0] ?? `${NOT_RUN}${rounds.generatorId}`;
}

function orderedGenerators(
  document: RoundsDocument,
  cellsById: ReadonlyMap<string, RoundsCell>,
  takeOwner: ReadonlyMap<string, string>,
): GeneratorRounds[] {
  const takesBy = new Map<string, string[]>();
  for (const [takeId, generatorId] of takeOwner) {
    takesBy.set(generatorId, [...(takesBy.get(generatorId) ?? []), takeId]);
  }
  return document.cells
    .filter(isRoundsGenerator)
    .map((generator) => generatorRounds(document, generator, takesBy.get(generator.id) ?? [], cellsById))
    .sort((left, right) => compareIds(bandOrder(left), bandOrder(right)));
}

export function roundsTakeIds(rounds: GeneratorRounds): string[] {
  return rounds.rounds.flatMap((round) => round.takeIds);
}

function claimWalk(
  start: readonly string[],
  next: ReadonlyMap<string, readonly string[]>,
  claimable: (id: string) => boolean,
  claim: (id: string) => void,
): void {
  const queue = start.filter(claimable);
  queue.forEach(claim);
  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const neighbour of next.get(id) ?? []) {
      if (!claimable(neighbour)) continue;
      claim(neighbour);
      queue.push(neighbour);
    }
  }
}

function claimBands(
  generators: readonly GeneratorRounds[],
  cellsById: ReadonlyMap<string, RoundsCell>,
  links: { parents: ReadonlyMap<string, readonly string[]>; children: ReadonlyMap<string, readonly string[]> },
  takeOwner: ReadonlyMap<string, string>,
): { bandOf: Map<string, string>; inputsOf: Map<string, string[]>; finishesOf: Map<string, string[]> } {
  const bandOf = new Map<string, string>(takeOwner);
  const inputsOf = new Map<string, string[]>();
  const finishesOf = new Map<string, string[]>();
  const claimable = (id: string) => {
    const cell = cellsById.get(id);
    return cell !== undefined && !bandOf.has(id) && !isRoundsGenerator(cell) && cell.type !== "timeline";
  };
  for (const generator of generators) bandOf.set(generator.generatorId, generator.generatorId);
  for (const generator of generators) {
    const band = generator.generatorId;
    const inputs: string[] = [];
    const finishes: string[] = [];
    claimWalk(links.parents.get(band) ?? [], links.parents, claimable, (id) => {
      bandOf.set(id, band);
      inputs.push(id);
    });
    claimWalk(roundsTakeIds(generator).flatMap((take) => links.children.get(take) ?? []), links.children, claimable, (id) => {
      bandOf.set(id, band);
      finishes.push(id);
    });
    inputsOf.set(band, inputs);
    finishesOf.set(band, finishes);
  }
  return { bandOf, inputsOf, finishesOf };
}

export function notebookRoundsModel(document: RoundsDocument): NotebookRoundsModel {
  const cellsById = new Map(document.cells.map((cell) => [cell.id, cell]));
  const links = roundsLinks(document, cellsById);
  const takeOwner = takeOwners(document, cellsById);
  const generators = orderedGenerators(document, cellsById, takeOwner);
  const claims = claimBands(generators, cellsById, links, takeOwner);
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
    rounds.rounds.forEach((round, index) => {
      const slot = roundHeaderSlot(model, round, taken);
      if (!slot) return;
      taken.add(notebookSlotKey(slot));
      headers.push({ generatorId: rounds.generatorId, round: index, slot });
    });
  }
  return headers;
}
