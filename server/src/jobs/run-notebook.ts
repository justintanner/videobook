import { withBookContext } from "../book-context.js";
import type { CostEstimate } from "@apicity/cost";
import { FAL_HISTORICAL_ESTIMATE_SOURCE, LOWER_BOUND_ESTIMATE_SOURCE } from "../media/cost.js";
import { generationReferenceSnapshot } from "../goal-generation-provenance.js";
import { resolveCellGoalOrigin } from "../goal-generation-history.js";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  LIGHTNING_VIDEO_MODEL,
  payloadPrompt,
  submittedGenerationPrompt,
} from "../lightning-defaults.js";
import { v5 as uuidv5, v7 as uuidv7 } from "uuid";
import { z } from "zod";
import type {
  EditIntent,
  EditOperation,
  Engine,
  ClipPlacement,
  GenerationPatch,
  NotebookCell,
  NotebookDocument,
  NotebookRunPlan,
  NotebookRun,
  RecordGenerationArgs,
} from "videobook-engine";
import {
  MVP_CONTRACT_VERSION,
  resolveNotebookCellArtifactId,
} from "videobook-engine";
import { notebookGridTag } from "videobook-engine/notebook-grid";
import { logger } from "../logger.js";
import { currentAwaitNotebookOutputPollMs } from "../poll-intervals.js";
import { mutateNotebook } from "../notebook-mutations.js";
import type { NotebookRunPlanRecord, RecordedNotebookRun } from "../notebook-run-plan.js";
import { removeCreditFailedOutput } from "../notebook-credit-retry.js";
import { generationLabel } from "../artifact-label.js";
import {
  allocateGenerateAudioResult,
  allocateGenerateImageResult,
  allocateGenerateVideoResult,
  ensureGenerationMediaOutputs,
  ensureGenerationMediaOutput,
  findGenerationMediaOutput,
  findGenerationResultForRun,
  isConcurrentGenerationProducer,
  isImageVideoGenerationResult,
  migrateStackedGenerationResults,
  normalizeLegacyExtractCells,
  snapshotGenerationRunInputs,
  CUT_CLIP_OUTPUT_ROLE,
} from "../notebook-cell-outputs.js";
import { queue, registerJobHandler, waitForJob } from "../queue.js";
import type { ToolDef, ToolResult } from "../tools/tool-def.js";
import { smoothSceneConcatDef } from "../tools/smooth-scene-concat.js";
import { spliceVideoDef } from "../tools/splice-video.js";
import { runMediaGeneration, type MediaGenerationOverrides } from "../tools/generate-media.js";
import { tryResolveModel } from "../media/descriptor.js";
import { previewGeneration } from "../media/preview.js";
import { sourcedGenerationInput } from "../media/generation-source.js";
import { checkSeedanceEditSource, checkInsertVideoTiming, checkReframeVideoGeometry, normalizeRefs } from "../media/refs.js";
import { REF_ROLES, type Media, type MediaRefs, type RefRole, type ResolvedModel } from "../media/types.js";
import type { RefParams } from "../media/request.js";
import { cellInputParams } from "../generation-input-params.js";
import {
  captureFrame,
  concatSourceRanges,
  exportSequenceMaster,
  extractSourceAudio,
  MINIMUM_SPLIT_PIECE_SECONDS,
  splitSourceRange,
  splitSourceRanges,
  type BurnInCaption,
} from "../notebook-media-ops.js";
import { analyzeNotebookSource } from "../notebook-live-analysis.js";
import { analysisFixtureForCell } from "../notebook-fixtures.js";
import { applyAnalysisResults } from "../notebook-workflow.js";
import {
  normalizeLegacyAnalyzeCell,
  normalizeLegacyAnalyzeDocument,
} from "../notebook-action-catalog.js";
import {
  ANALYSIS_REASONING_EFFORT,
  INTELLIGENCE_MODEL,
  OPENAI_ANALYSIS_TOOL,
} from "../openai-intelligence.js";
import {
  notebookGenerationInputContract,
  notebookGenerationInputError,
  notebookGenerationInputsAreCompatible,
} from "../notebook-generation-contract.js";
import { notebookProviderFailureMessage } from "../notebook-provider-failure.js";
import {
  resolveGenerationInputReferences,
  type NotebookPromptResolution,
} from "../notebook-reference-resolver.js";
import { resolvedInitialGenerationPrompt } from "../notebook-initial-generation-prompt.js";
import { generationInputTarget, sortByGenerationInputPort } from "../generation-input-targets.js";
import { generationInputRoles } from "../generation-input-roles.js";
import { generationPromptSurface } from "../prompt-surfaces.js";
import { recoverNotebookProviderTask } from "../provider-task-record.js";
import { prepareNotebookImageEdit } from "../notebook-image-edit.js";
import { currentStream } from "../current-media-streams.js";

export interface RunNotebookPayload {
  type: "run_notebook";
  bookId: string;
  notebookId: string;
  cellIds?: string[];
  force?: boolean;
  generationPlan?: Record<string, unknown>;
  runPlanId?: string;
  runId?: string;
  outputCellId?: string;
  resume?: boolean;
  actor?: string;
  jobId?: string;
}

type NotebookCellExecutionStatus =
  | "queued"
  | "running"
  | "awaiting-output"
  | "completed"
  | "stale"
  | "error";

interface CellExecution {
  fingerprint: string;
  status: NotebookCellExecutionStatus;
  outputArtifactId?: string;
  providerArtifactId?: string;
  runId?: string;
  completedAt?: string;
  startedAt?: string;
  updatedAt?: string;
  tool?: string;
  error?: string;
  stale?: boolean;
}

function generationPlanStage(
  plan: Record<string, unknown>,
  cellId?: string,
): Record<string, unknown> | null {
  const stages = Array.isArray(plan.stages) ? plan.stages : [];
  const stage = stages.find((candidate) => {
    if (
      !candidate
      || typeof candidate !== "object"
      || Array.isArray(candidate)
      || (candidate as Record<string, unknown>).kind !== "queued"
    ) {
      return false;
    }
    if (!cellId) return true;
    const record = candidate as Record<string, unknown>;
    if (record.cellId === cellId) return true;
    const input = record.input;
    return input
      && typeof input === "object"
      && !Array.isArray(input)
      && (input as Record<string, unknown>).cell_id === cellId;
  }) ?? stages.find((candidate) =>
    candidate
    && typeof candidate === "object"
    && !Array.isArray(candidate)
    && (candidate as Record<string, unknown>).kind === "queued");
  return stage && typeof stage === "object" && !Array.isArray(stage)
    ? stage as Record<string, unknown>
    : null;
}

function plannedStageEstimate(
  plan: Record<string, unknown> | undefined,
  cellId: string,
): CostEstimate | undefined {
  if (!plan) return undefined;
  const stages = Array.isArray(plan.stages)
    ? plan.stages.filter((candidate): candidate is Record<string, unknown> =>
        candidate !== null
        && typeof candidate === "object"
        && !Array.isArray(candidate)
        && (candidate as Record<string, unknown>).kind === "queued")
    : [];
  const stage = stages.find((candidate) => {
    if (candidate.cellId === cellId) return true;
    const input = candidate.input;
    return input !== null
      && typeof input === "object"
      && !Array.isArray(input)
      && (input as Record<string, unknown>).cell_id === cellId;
  }) ?? (stages.length === 1 ? stages[0] : undefined);
  if (!stage || stage.estimateUnavailable === true) return undefined;
  const usd = stage.estimatedCostUsd;
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) return undefined;
  const source = stage.estimateHistorical === true
    ? FAL_HISTORICAL_ESTIMATE_SOURCE
    : stage.estimateLowerBound === true
      ? LOWER_BOUND_ESTIMATE_SOURCE
      : typeof stage.estimateSource === "string" && stage.estimateSource.length > 0
        ? stage.estimateSource
        : usd === 0 ? "free" : "per-unit-table";
  const rateAsOf = typeof stage.estimateRateAsOf === "string" ? stage.estimateRateAsOf : null;
  return {
    usd,
    currency: "USD",
    source: source as CostEstimate["source"],
    breakdown: {},
    rateAsOf,
    warnings: [],
  };
}

export async function updateGenerationPlanState(
  engine: Engine,
  notebookId: string,
  planId: string,
  status: string,
  details: {
    outputArtifactId?: string;
    error?: string;
    runId?: string;
  } = {},
): Promise<void> {
  const updatedAt = new Date().toISOString();
  const result = await mutateNotebook(
    engine,
    notebookId,
    "update_generation_plan",
    (notebook) => {
      const plans = notebook.generationPlans ?? [];
      return {
        ...notebook,
        generationPlans: plans.map((record) =>
          record.planId === planId
          && (
            details.runId === undefined
            || generationPlanClaimRunId(record.plan) === details.runId
          )
              ? {
                  ...record,
                  status,
                  updatedAt,
                  ...(details.outputArtifactId
                    ? { outputArtifactId: details.outputArtifactId }
                    : {}),
                  ...(details.error ? { error: details.error } : {}),
                }
              : record),
      };
    },
    {
      planId,
      status,
      outputArtifactId: details.outputArtifactId,
      error: details.error,
      runId: details.runId,
    },
  );
  if (!result.ok) throw new Error(result.error.message);
}

export async function writeGenerationPlanProvenance(
  engine: Engine,
  payload: RunNotebookPayload,
  cell: NotebookCell,
  outputArtifactId: string,
): Promise<void> {
  const plan = payload.generationPlan;
  if (!plan || typeof plan.planId !== "string") return;
  const stage = generationPlanStage(plan, cell.id);
  const written = await engine.metadata.artifacts.write(
    outputArtifactId,
    "command-plan",
    {
      planId: plan.planId,
      parentActionId: typeof plan.parentActionId === "string"
        ? plan.parentActionId
        : null,
      notebookId: payload.notebookId,
      cellId: cell.id,
      actor: payload.actor ?? "videobook-user",
      sourceSurface: plan.sourceSurface,
      provider: stage?.provider,
      model: stage?.model,
      tool: stage?.tool,
      input: stage?.input,
      estimatedCostUsd: stage?.estimatedCostUsd,
      estimateUnavailable: stage?.estimateUnavailable,
      jobId: payload.jobId,
      outputArtifactId,
      createdAt: new Date().toISOString(),
    },
  );
  if (!written.ok) throw new Error(written.error.message);
}

export function notebookCellMediaType(
  cell: NotebookCell,
): "image" | "video" | "audio" | null {
  if (
    cell.type === "image"
    || cell.type === "generate_image"
  ) return "image";
  if (
    cell.type === "audio"
    || cell.type === "extract_audio"
    || cell.type === "generate_audio"
  ) return "audio";
  if (
    cell.type === "video"
    || cell.type === "split_video"
    || cell.type === "generate_video"
    || cell.type === "concat"
    || cell.type === "splice"
  ) return "video";
  return null;
}

export function notebookCellIsPaid(cell: NotebookCell): boolean {
  return cell.operation === "rewrite_prompt"
    || (cell.tool === "edit_image_subjects" && cell.provider !== "local")
    || notebookCellModel(cell) !== null;
}

export function notebookCellIsRunnable(cell: NotebookCell): boolean {
  if (cell.inputs?.mediaRole === "extract-audio-output") return true;
  if (cell.inputs?.mediaRole === CUT_CLIP_OUTPUT_ROLE) return true;
  return (
    cell.type !== "timeline"
    && cell.type !== "audio"
    && cell.type !== "image"
    && cell.type !== "video"
    && cell.type !== "character"
    && cell.type !== "analysis"
    && Boolean(cell.operation ?? cell.tool ?? cell.model)
  );
}

function textResult(result: ToolResult): unknown {
  const text = result.content.find((item) => item.type === "text")?.text;
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function artifactReference(value: unknown): string | null {
  if (typeof value === "object" && value !== null) {
    for (const [key, nested] of Object.entries(value)) {
      if ((key.endsWith("asset_id") || key.endsWith("AssetId")) && typeof nested === "string") {
        return nested;
      }
      const found = artifactReference(nested);
      if (found) return found;
    }
  }
  if (Array.isArray(value)) {
    for (const nested of value) {
      const found = artifactReference(nested);
      if (found) return found;
    }
  }
  return null;
}

async function executeSpliceCell(
  engine: Engine,
  bookId: string,
  document: NotebookDocument,
  cell: NotebookCell,
): Promise<{ artifactId: string; tool: string }> {
  const inputs = upstreamValues(document, cell);
  const first = inputs.filter((entry) => entry.targetInput === "first");
  const second = inputs.filter((entry) => entry.targetInput === "second");
  if (
    inputs.length !== 2
    || first.length !== 1
    || second.length !== 1
    || !first[0]!.output
    || !second[0]!.output
    || notebookCellMediaType(first[0]!.cell) !== "video"
    || notebookCellMediaType(second[0]!.cell) !== "video"
  ) {
    throw new Error(
      `Splice cell ${cell.id} requires exactly one completed video on first and second`,
    );
  }
  const firstArtifact = engine.artifacts.get(first[0]!.output);
  const secondArtifact = engine.artifacts.get(second[0]!.output);
  if (!firstArtifact.ok) throw new Error(firstArtifact.error.message);
  if (!secondArtifact.ok) throw new Error(secondArtifact.error.message);
  const smooth = cell.operation === "smooth_scene_concat";
  const overlap = Number(cell.inputs?.overlap ?? 0);
  if (!smooth && (!Number.isFinite(overlap) || overlap < 0)) {
    throw new Error("Splice overlap must be a non-negative number");
  }
  const transition = cell.inputs?.transitionSeconds;
  if (
    smooth
    && transition !== undefined
    && (typeof transition !== "number" || !Number.isFinite(transition))
  ) {
    throw new Error("Splice transitionSeconds must be a finite number");
  }
  const definition = smooth
    ? smoothSceneConcatDef(engine)
    : spliceVideoDef(engine);
  const response = await definition.handler({
    first_asset_id: firstArtifact.value.artifactId,
    second_asset_id: secondArtifact.value.artifactId,
    book_id: bookId,
    ...(smooth
      ? (transition === undefined ? {} : { transition_seconds: transition })
      : { overlap }),
  });
  if (response.isError) {
    throw new Error(response.content[0]?.text ?? `${cell.operation} failed`);
  }
  const result = textResult(response);
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new Error(`${cell.operation} returned an invalid result`);
  }
  const record = result as Record<string, unknown>;
  const jobId = typeof record.job_id === "string" ? record.job_id : null;
  const output = typeof record.asset_id === "string" ? record.asset_id : null;
  if (!jobId || !output) {
    throw new Error(`${cell.operation} did not return a queued output`);
  }
  await waitForJob(jobId, 1_800_000);
  const artifact = engine.artifacts.get(output);
  if (!artifact.ok) throw new Error(artifact.error.message);
  return {
    artifactId: artifact.value.artifactId,
    tool: smooth ? "smooth_scene_concat" : "splice_video",
  };
}

function executionState(document: NotebookDocument): Record<string, CellExecution> {
  return (document.execution ?? {}) as Record<string, CellExecution>;
}

function withExecution(
  document: NotebookDocument,
  cellId: string,
  state: CellExecution,
  outputArtifactId?: string,
): NotebookDocument {
  const execution = { ...executionState(document), [cellId]: state };
  return {
    ...document,
    execution,
    cells: document.cells.map((cell) => (
      cell.id === cellId
        ? {
            ...cell,
            ...(outputArtifactId ? { outputArtifactId } : {}),
            inputs: {
              ...(cell.inputs ?? {}),
              state: state.status,
            },
          }
        : cell
    )),
  };
}

export async function markNotebookCellQueued(
  engine: Engine,
  notebookId: string,
  cellId: string,
  runId: string,
): Promise<void> {
  const notebook = engine.notebooks.read(notebookId);
  if (!notebook.ok) throw new Error(notebook.error.message);
  const cell = notebook.value.cells.find((candidate) => candidate.id === cellId);
  if (!cell) throw new Error(`Notebook cell not found: ${cellId}`);
  const updatedAt = new Date().toISOString();
  const state: CellExecution = {
    fingerprint: notebookCellFingerprint(notebook.value, cell),
    status: "queued",
    ...(cell.outputArtifactId ? { outputArtifactId: cell.outputArtifactId } : {}),
    runId,
    startedAt: updatedAt,
    updatedAt,
    tool: cell.tool || cell.model || cell.operation,
  };
  const result = await mutateNotebook(
    engine,
    notebookId,
    "queue_notebook_cell",
    (current) => {
      const existing = executionState(current)[cellId];
      if (existing?.runId === runId && existing.status !== "queued") return current;
      return withExecution(current, cellId, state);
    },
    { cellId, runId },
  );
  if (!result.ok) throw new Error(result.error.message);
}

function upstreamValues(
  document: NotebookDocument,
  cell: NotebookCell,
): Array<{ targetInput: string; cell: NotebookCell; output: string | undefined }> {
  const cells = new Map(document.cells.map((item) => [item.id, item]));
  return document.edges
    .filter((edge) => edge.target === cell.id)
    .flatMap((edge) => {
      const source = cells.get(edge.source);
      if (!source) return [];
      return [{
        targetInput: edge.targetInput,
        cell: source,
        output: resolveNotebookCellArtifactId(document, source),
      }];
    });
}

function stableCellInputs(
  inputs: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const volatile = new Set([
    "state",
    "resolvedPrompt",
    "dispatchedPayload",
    "rawRewriteResult",
    "providerArtifactId",
    "normalizedFromArtifactId",
    "normalizedDurationSeconds",
    "sequenceRevision",
    "sequenceId",
    "clipArtifactIds",
    "audioArtifactId",
    "assemblyDurationFrames",
    "shotCount",
    "outputVersionArtifactIds",
    "atSeconds",
  ]);
  return Object.fromEntries(
    Object.entries(inputs ?? {}).filter(([key]) => !volatile.has(key)),
  );
}

export function notebookCellFingerprint(
  document: NotebookDocument,
  cell: NotebookCell,
): string {
  const payload = {
    type: cell.type,
    id: cell.id,
    prompt: cell.prompt ?? "",
    provider: cell.provider ?? "",
    model: cell.model ?? "",
    operation: cell.operation ?? "",
    tool: cell.tool ?? "",
    inputs: stableCellInputs(cell.inputs),
    upstream: upstreamValues(document, cell).map(({ targetInput, cell: source, output }) => ({
      targetInput,
      sourceId: source.id,
      sourceType: source.type,
      prompt: source.prompt ?? "",
      provider: source.provider ?? "",
      model: source.model ?? "",
      operation: source.operation ?? "",
      tool: source.tool ?? "",
      output: output ?? null,
      outputHash: typeof source.inputs?.objectHash === "string"
        ? source.inputs.objectHash
        : null,
      sequenceRevision: typeof source.inputs?.sequenceRevision === "string"
        ? source.inputs.sequenceRevision
        : null,
      range: {
        startSeconds: source.inputs?.startSeconds ?? null,
        endSeconds: source.inputs?.endSeconds ?? null,
      },
    })),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function notebookCellDefinitionFingerprint(
  document: NotebookDocument,
  cell: NotebookCell,
): string {
  const payload = {
    type: cell.type,
    id: cell.id,
    prompt: cell.prompt ?? "",
    provider: cell.provider ?? "",
    model: cell.model ?? "",
    operation: cell.operation ?? "",
    tool: cell.tool ?? "",
    inputs: stableCellInputs(cell.inputs),
    upstream: upstreamValues(document, cell).map(({ targetInput, cell: source }) => ({
      targetInput,
      sourceId: source.id,
      sourceType: source.type,
      prompt: source.prompt ?? "",
      provider: source.provider ?? "",
      model: source.model ?? "",
      operation: source.operation ?? "",
      tool: source.tool ?? "",
      inputs: stableCellInputs(source.inputs),
    })),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function firstUpstreamArtifact(
  document: NotebookDocument,
  cell: NotebookCell,
  targetInput?: string,
): string | null {
  const upstream = upstreamValues(document, cell)
    .filter((entry) => (targetInput ? entry.targetInput === targetInput : true))
    .map((entry) => entry.output)
    .find((value): value is string => typeof value === "string" && value.length > 0);
  return upstream ?? null;
}

function requiredVideoInputArtifact(
  document: NotebookDocument,
  cell: NotebookCell,
): string {
  const input = upstreamValues(document, cell)
    .find((entry) =>
      entry.targetInput === "video" || entry.targetInput === "segment");
  if (!input) {
    throw new Error(`${cell.type} cell ${cell.id} requires a video input`);
  }
  if (
    notebookCellMediaType(input.cell) !== "video"
    || input.cell.type === "split_video"
  ) {
    throw new Error(`${cell.type} cell ${cell.id} input must be video`);
  }
  if (!input.output) {
    throw new Error(`${cell.type} cell ${cell.id} video input is not completed`);
  }
  return input.output;
}

function requiredMediaOutputCellIds(
  document: NotebookDocument,
  cell: NotebookCell,
  type: "audio" | "image" | "video",
): Set<string> {
  const connectedIds = new Set(
    document.edges
      .filter((edge) =>
        edge.source === cell.id
        && edge.targetInput === "media")
      .map((edge) => edge.target),
  );
  const outputIds = new Set(
    document.cells
      .filter((candidate) =>
        connectedIds.has(candidate.id)
        && candidate.type === type)
      .map((candidate) => candidate.id),
  );
  if (outputIds.size === 0) {
    throw new Error(
      `${cell.type} cell ${cell.id} requires a downstream ${type} media cell`,
    );
  }
  return outputIds;
}

function requiredTwoWaySplitVideoOutputCellIds(
  document: NotebookDocument,
  cell: NotebookCell,
): { first: Set<string>; remaining: Set<string> } {
  const videoCellIds = requiredMediaOutputCellIds(
    document,
    cell,
    "video",
  );
  const first = new Set<string>();
  const remaining = new Set<string>();
  for (const candidate of document.cells) {
    if (!videoCellIds.has(candidate.id)) continue;
    if (candidate.inputs?.splitRole === "first") first.add(candidate.id);
    if (candidate.inputs?.splitRole === "remaining") {
      remaining.add(candidate.id);
    }
  }
  if (
    videoCellIds.size !== 2
    || first.size !== 1
    || remaining.size !== 1
  ) {
    throw new Error(
      `split_video cell ${cell.id} requires first and remaining video outputs`,
    );
  }
  return { first, remaining };
}

function parseSplitOutputGroups(
  value: unknown,
): Array<Array<{ startSeconds: number; endSeconds: number }>> {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("outputsSeconds must be a non-empty list of range groups");
  }
  return value.map((group) => {
    if (!Array.isArray(group) || group.length === 0) {
      throw new Error("Each split output group must contain at least one range");
    }
    return group.map((entry) => {
      const record = entry && typeof entry === "object"
        ? entry as Record<string, unknown>
        : {};
      const startSeconds = Number(record.startSeconds);
      const endSeconds = Number(record.endSeconds);
      if (
        !Number.isFinite(startSeconds)
        || !Number.isFinite(endSeconds)
        || !(endSeconds > startSeconds)
      ) {
        throw new Error("Split output ranges must use finite start and end seconds");
      }
      return { startSeconds, endSeconds };
    });
  });
}

function requiredIndexedSplitVideoOutputCellIds(
  document: NotebookDocument,
  cell: NotebookCell,
  chunkCount: number,
): Set<string>[] {
  const videoCellIds = requiredMediaOutputCellIds(document, cell, "video");
  const outputIds = new Array<string | undefined>(chunkCount);
  for (const candidate of document.cells) {
    if (!videoCellIds.has(candidate.id)) continue;
    const chunkIndex = candidate.inputs?.chunkIndex;
    const candidateChunkCount = candidate.inputs?.chunkCount;
    if (
      !Number.isSafeInteger(chunkIndex)
      || Number(candidateChunkCount) !== chunkCount
      || Number(chunkIndex) < 0
      || Number(chunkIndex) >= chunkCount
      || outputIds[Number(chunkIndex)]
    ) {
      throw new Error(
        `split_video cell ${cell.id} has invalid indexed video outputs`,
      );
    }
    outputIds[Number(chunkIndex)] = candidate.id;
  }
  if (
    videoCellIds.size !== chunkCount
    || outputIds.filter(Boolean).length !== chunkCount
  ) {
    throw new Error(
      `split_video cell ${cell.id} requires ${chunkCount} indexed video outputs`,
    );
  }
  return Array.from(
    { length: chunkCount },
    (_, index) => new Set([outputIds[index]!]),
  );
}

function splitFrameOutputCellIds(
  document: NotebookDocument,
  videoCellIds: Set<string>,
): { first: Set<string>; last: Set<string> } {
  const connectedIds = new Set(
    document.edges
      .filter((edge) =>
        videoCellIds.has(edge.source)
        && edge.targetInput === "segment")
      .map((edge) => edge.target),
  );
  const first = new Set<string>();
  const last = new Set<string>();
  for (const candidate of document.cells) {
    if (!connectedIds.has(candidate.id) || candidate.type !== "image") continue;
    if (candidate.inputs?.frameRole === "first") first.add(candidate.id);
    if (candidate.inputs?.frameRole === "last") last.add(candidate.id);
  }
  return { first, last };
}

function withOutputVersionIds(
  cell: NotebookCell,
  artifactId: string,
): string[] {
  const persisted = Array.isArray(cell.inputs?.outputVersionArtifactIds)
    ? cell.inputs.outputVersionArtifactIds.filter(
        (value): value is string =>
          typeof value === "string" && value.length > 0,
      )
    : [];
  return [...new Set([
    ...persisted,
    ...(cell.outputArtifactId ? [cell.outputArtifactId] : []),
    artifactId,
  ])];
}

function withMediaOutput(
  document: NotebookDocument,
  outputCellIds: Set<string>,
  artifactId: string,
  inputs: Record<string, unknown>,
): NotebookDocument {
  return {
    ...document,
    cells: document.cells.map((candidate) => {
      if (!outputCellIds.has(candidate.id)) return candidate;
      if (isImageVideoGenerationResult(candidate)) {
        const state = typeof inputs.state === "string"
          ? inputs.state
          : "completed";
        const nextInputs: Record<string, unknown> = {
          ...(candidate.inputs ?? {}),
          ...inputs,
          state,
        };
        delete nextInputs.outputVersionArtifactIds;
        return {
          ...candidate,
          outputArtifactId: artifactId,
          inputs: nextInputs,
        };
      }
      const persisted = Array.isArray(candidate.inputs?.outputVersionArtifactIds)
        ? candidate.inputs.outputVersionArtifactIds.filter(
            (value): value is string =>
              typeof value === "string" && value.length > 0,
          )
        : [];
      const outputVersionArtifactIds = [...new Set([
        ...persisted,
        ...(candidate.outputArtifactId ? [candidate.outputArtifactId] : []),
        artifactId,
      ])];
      return {
        ...candidate,
        outputArtifactId: artifactId,
        inputs: {
          ...(candidate.inputs ?? {}),
          ...inputs,
          outputVersionArtifactIds,
          state: "completed",
        },
      };
    }),
  };
}

function rollbackGenerationMediaOutput(
  document: NotebookDocument,
  cell: NotebookCell,
  staleArtifactId: string | undefined,
  outputCellIdHint?: string,
): NotebookDocument {
  const mediaOutput = findGenerationResultForRun(document, cell, {
    outputCellId: outputCellIdHint,
  });
  if (!mediaOutput) return document;
  const outputCellId = mediaOutput.outputCell.id;
  const remainingExecution = { ...executionState(document) };
  delete remainingExecution[outputCellId];
  return {
    ...document,
    cells: document.cells.map((candidate) => {
      if (candidate.id !== outputCellId) return candidate;
      const versions = Array.isArray(candidate.inputs?.outputVersionArtifactIds)
        ? candidate.inputs.outputVersionArtifactIds.filter(
            (value): value is string =>
              typeof value === "string"
              && value.length > 0
              && value !== staleArtifactId,
          )
        : [];
      const restored = versions.at(-1);
      const inputs = { ...(candidate.inputs ?? {}) };
      delete inputs.state;
      return {
        ...candidate,
        outputArtifactId: restored,
        inputs: {
          ...inputs,
          outputVersionArtifactIds: versions,
          ...(restored ? { state: "completed" } : {}),
        },
      };
    }),
    execution: remainingExecution,
  };
}

// A crash, an abort, or a failure predating the rollback in
// failAwaitingNotebookCell can leave the paired output cell holding an
// awaiting-output stamp and a placeholder artifact that will never land.
// Heal that residue when the producer starts a fresh run so the pair always
// begins clean and a later synchronous failure cannot expose stale state.
export function healGenerationMediaOutputResidue(
  document: NotebookDocument,
  cell: NotebookCell,
  outputCellId?: string,
): NotebookDocument {
  if (isConcurrentGenerationProducer(cell) && !outputCellId) {
    return document;
  }
  const mediaOutput = findGenerationResultForRun(document, cell, { outputCellId });
  if (!mediaOutput) return document;
  if (
    isConcurrentGenerationProducer(cell)
    && outputCellId
    && mediaOutput.outputCell.id !== outputCellId
  ) {
    return document;
  }
  const outputCell = mediaOutput.outputCell;
  const awaitingInputs = outputCell.inputs?.state === "awaiting-output";
  const awaitingExecution =
    executionState(document)[outputCell.id]?.status === "awaiting-output";
  if (!awaitingInputs && !awaitingExecution) return document;
  return rollbackGenerationMediaOutput(
    document,
    cell,
    outputCell.outputArtifactId,
    outputCell.id,
  );
}

function withSplitOutputs(
  document: NotebookDocument,
  targets: {
    video: Set<string>;
    first: Set<string>;
    last: Set<string>;
  },
  outputs: {
    videoArtifactId: string;
    firstFrameArtifactId: string;
    lastFrameArtifactId: string;
    durationSeconds: number;
    firstAtSeconds: number;
    lastAtSeconds: number;
  },
): NotebookDocument {
  return {
    ...document,
    cells: document.cells.map((candidate) => {
      const outputArtifactId = targets.video.has(candidate.id)
        ? outputs.videoArtifactId
        : targets.first.has(candidate.id)
          ? outputs.firstFrameArtifactId
          : targets.last.has(candidate.id)
            ? outputs.lastFrameArtifactId
            : null;
      if (!outputArtifactId) return candidate;
      return {
        ...candidate,
        outputArtifactId,
        inputs: {
          ...(candidate.inputs ?? {}),
          ...(targets.video.has(candidate.id)
            ? { durationSeconds: outputs.durationSeconds }
            : {
                atSeconds: targets.first.has(candidate.id)
                  ? outputs.firstAtSeconds
                  : outputs.lastAtSeconds,
              }),
          state: "completed",
        },
      };
    }),
  };
}

function promptFor(document: NotebookDocument, cell: NotebookCell): string {
  const upstream = upstreamValues(document, cell)
    .filter(({ cell: source }) => source.type === "prompt" || source.operation === "rewrite_prompt")
    .map(({ cell: source }) =>
      source.operation === "rewrite_prompt" && typeof source.inputs?.resolvedPrompt === "string"
        ? source.inputs.resolvedPrompt
        : source.prompt ?? "")
    .filter(Boolean);
  const own = cell.operation === "rewrite_prompt"
    ? [
        typeof cell.inputs?.featureBrief === "string"
          ? cell.inputs.featureBrief
          : "",
        cell.prompt ?? "",
        cell.inputs?.shotContext
          ? `Shot context: ${JSON.stringify(cell.inputs.shotContext)}`
          : "",
        typeof cell.inputs?.audioContext === "string"
          ? cell.inputs.audioContext
          : "",
      ]
    : [
        cell.type === "generate_image" || cell.type === "generate_video"
          ? !cell.prompt?.trim() && upstream.length > 0
            ? ""
            : resolvedInitialGenerationPrompt(document, cell)
          : cell.prompt ?? "",
      ];
  return [...new Set([...own, ...upstream].filter(Boolean))]
    .join("\n\n")
    .trim();
}

function cellGenerationSettings(cell: NotebookCell): Record<string, unknown> {
  const settings = cell.inputs?.generationSettings;
  return settings && typeof settings === "object" && !Array.isArray(settings)
    ? settings as Record<string, unknown>
    : {};
}

type UpstreamEntry = ReturnType<typeof upstreamValues>[number];

function outputsOf(entries: readonly UpstreamEntry[]): string[] {
  return entries.flatMap(({ output }) => typeof output === "string" ? [output] : []);
}

function upstreamOfKind(upstream: readonly UpstreamEntry[], kind: "image" | "video" | "audio"): UpstreamEntry[] {
  return upstream.filter(({ cell: source, output }) =>
    typeof output === "string" && notebookCellMediaType(source) === kind);
}

function toolArgsWithMentions(
  definition: ToolDef,
  document: NotebookDocument,
  cell: NotebookCell,
  bookId: string,
  engine?: Engine,
): { input: Record<string, unknown>; mentions: NotebookPromptResolution } {
  const mentions = resolveGenerationInputReferences({ engine, document, cell, prompt: promptFor(document, cell) });
  const args: Record<string, unknown> = {
    ...(cell.inputs ?? {}),
    ...cellGenerationSettings(cell),
    book_id: bookId,
    prompt: mentions.prompt,
  };
  delete args.generationMode;
  delete args.generationSettings;
  delete args.inputParams;
  if (cell.operation === "rewrite_prompt" && "model" in definition.schema) {
    args.model = typeof cell.inputs?.targetModel === "string" ? cell.inputs.targetModel : "seedance25";
  }
  const images = sortByGenerationInputPort(
    upstreamOfKind(upstreamValues(document, cell), "image")
      .filter(({ targetInput }) => generationInputTarget("image", targetInput) === "image"),
    "image",
  );
  if ("image_refs" in definition.schema && images.length > 0) args.image_refs = outputsOf(images);
  return { input: args, mentions };
}

function generationModeFor(
  model: ResolvedModel,
  document: NotebookDocument,
  cell: NotebookCell,
  upstream: readonly UpstreamEntry[],
): string | undefined {
  const contract = notebookGenerationInputContract(model);
  const configured = typeof cell.inputs?.generationMode === "string" ? cell.inputs.generationMode : undefined;
  if (contract.modes.some((mode) => mode.id === configured)) return configured;
  const compatible = contract.modes.filter((mode) =>
    notebookGenerationInputsAreCompatible(contract, document, cell, mode.id));
  const hasFrameInput = upstream.some((entry) =>
    entry.targetInput === "first_frame" || entry.targetInput === "last_frame");
  return compatible.find((mode) => mode.id === (hasFrameInput ? "i2v" : "r2v"))?.id
    ?? compatible[0]?.id
    ?? configured;
}

type MediaInputPorts = Partial<Record<RefRole, string[]>>;

function mediaInputsFor(
  model: ResolvedModel,
  upstream: readonly UpstreamEntry[],
  mode: string | undefined,
): { refs: MediaRefs; ports: MediaInputPorts } {
  const roles = new Set(model.slots.map((slot) => slot.role));
  const modeRoles = new Set(model.modes.find((candidate) => candidate.id === mode)?.roles ?? [...roles]);
  const entries = upstream.flatMap((entry) => {
    const kind = notebookCellMediaType(entry.cell);
    return kind && typeof entry.output === "string" ? [{ ...entry, kind }] : [];
  });
  const assigned = generationInputRoles(entries, modeRoles, mode);
  const refs: MediaRefs = {};
  const ports: MediaInputPorts = {};
  for (const role of REF_ROLES) {
    const list = assigned[role];
    if (!list) continue;
    refs[role] = outputsOf(list);
    ports[role] = list.map((entry) => entry.targetInput);
  }
  return { refs, ports };
}

export function notebookCellInputPorts(
  model: ResolvedModel,
  document: NotebookDocument,
  cell: NotebookCell,
): MediaInputPorts {
  const upstream = upstreamValues(document, cell).map((entry) => ({ ...entry, output: entry.output ?? entry.cell.id }));
  return mediaInputsFor(model, upstream, generationModeFor(model, document, cell, upstream)).ports;
}

function fieldRefsFor(model: ResolvedModel, upstream: readonly UpstreamEntry[]): Record<string, string[]> {
  return Object.fromEntries(model.fieldSlots.flatMap((slot) => {
    const entries = sortByGenerationInputPort(upstream.filter((entry) =>
      typeof entry.output === "string"
      && notebookCellMediaType(entry.cell) === slot.kind
      && generationInputTarget(slot.kind, entry.targetInput) === slot.target), slot.target);
    const outputs = outputsOf(entries);
    return outputs.length > 0 ? [[slot.field, outputs]] : [];
  }));
}

function refParamsFor(model: ResolvedModel, cell: NotebookCell, ports: MediaInputPorts): RefParams {
  const stored = cellInputParams(cell);
  const params: Partial<Record<RefRole, Array<Record<string, number> | null>>> = {};
  for (const slot of model.slots) {
    const names = new Set(slot.itemParams.map((spec) => spec.name));
    const list = (ports[slot.role] ?? []).map((port) => {
      const values = Object.fromEntries(Object.entries(stored[port] ?? {}).filter(([name]) => names.has(name)));
      return Object.keys(values).length > 0 ? values : null;
    });
    if (list.some((values) => values !== null)) params[slot.role] = list;
  }
  return params;
}

function mediaOptions(model: ResolvedModel, cell: NotebookCell): Record<string, unknown> {
  const settings = cellGenerationSettings(cell);
  const names = new Set(model.options.map((option) => option.name));
  return Object.fromEntries(Object.entries(settings).filter(([name, value]) =>
    names.has(name) && value !== undefined && value !== ""));
}

export function mediaGenerationArgs(
  model: ResolvedModel,
  document: NotebookDocument,
  cell: NotebookCell,
  bookId: string,
  engine?: Engine,
): { input: Record<string, unknown>; mentions: NotebookPromptResolution; authoredPrompt: string } {
  const upstream = upstreamValues(document, cell);
  const mode = generationModeFor(model, document, cell, upstream);
  const generationCell = { ...cell, inputs: { ...cell.inputs, generationMode: mode } };
  const authoredPrompt = model.promptField === null ? "" : promptFor(document, generationCell);
  const mentions = resolveGenerationInputReferences({
    engine,
    document,
    cell: generationCell,
    prompt: authoredPrompt,
  });
  const replacementAudio = upstream.find((entry) =>
    entry.targetInput === "replace_audio" && typeof entry.output === "string");
  const { refs, ports } = mediaInputsFor(model, upstream, mode);
  const refParams = refParamsFor(model, cell, ports);
  const fieldRefs = fieldRefsFor(model, upstream);
  const input: Record<string, unknown> = {
    book_id: bookId,
    model: model.id,
    ...(mentions.prompt ? { prompt: mentions.prompt } : {}),
    refs,
    ...(Object.keys(fieldRefs).length > 0 ? { field_refs: fieldRefs } : {}),
    ...(Object.keys(refParams).length > 0 ? { ref_params: refParams } : {}),
    options: mediaOptions(model, cell),
    ...(mode && mode !== "default" ? { mode } : {}),
    ...(replacementAudio?.output && model.media === "video" ? { replace_audio_with: replacementAudio.output } : {}),
  };
  return { input, mentions, authoredPrompt };
}

export function notebookCellModel(cell: NotebookCell): ResolvedModel | null {
  if (cell.type !== "generate_image" && cell.type !== "generate_video" && cell.type !== "generate_audio") return null;
  if (cell.tool === "edit_image_subjects") return null;
  return cell.model ? tryResolveModel(cell.model.trim()) : null;
}

export function resolveNotebookGenerationTool(cell: NotebookCell): string | null {
  const model = notebookCellModel(cell);
  if (model) return `generate_${model.media}`;
  return cell.tool?.trim() || null;
}

function formatNotebookGenerationSchemaError(error: z.ZodError): string {
  return error.issues.map((issue) => {
    const label = issue.path
      .map(String)
      .join(".")
      .replaceAll("_", " ")
      .replace(/^./u, (character) => character.toUpperCase());
    const input = "input" in issue ? issue.input : undefined;
    const missing = issue.code === "invalid_type" && (
      input === undefined
      || input === null
      || (typeof input === "number" && Number.isNaN(input))
    );
    const message = missing ? "Required" : issue.message;
    return label ? `${label}: ${message}` : message;
  }).join("; ");
}

type PreparedNotebookGeneration = {
  tool: string;
  provider: string;
  model: string;
  input: Record<string, unknown>;
  mentions: NotebookPromptResolution;
  authoredPrompt?: string;
  imageEdit?: Awaited<ReturnType<typeof prepareNotebookImageEdit>>;
};

function referenceIssueError(cell: NotebookCell, mentions: NotebookPromptResolution): string | null {
  const issues = [...mentions.unresolved, ...mentions.unconnected];
  return issues.length > 0
    ? `Cannot prepare ${notebookGridTag(cell.slot)}: ${issues.map((reference) => reference.message).join("; ")}`
    : null;
}

async function prepareMediaGeneration(
  model: ResolvedModel,
  document: NotebookDocument,
  cell: NotebookCell,
  bookId: string,
  engine: Engine,
  options: { allowReferenceIssues?: boolean },
): Promise<PreparedNotebookGeneration> {
  const expected = cell.type.replace(/^generate_/u, "");
  if (model.media !== expected) {
    throw new Error(`${model.id} generates ${model.media}, not ${cell.type}`);
  }
  const contract = notebookGenerationInputContract(model);
  const configuredMode = typeof cell.inputs?.generationMode === "string" ? cell.inputs.generationMode : undefined;
  if (!notebookGenerationInputsAreCompatible(contract, document, cell, configuredMode)) {
    const inputError = notebookGenerationInputError(contract, document, cell, configuredMode);
    throw new Error(
      `${model.title}${configuredMode ? ` mode ${configuredMode}` : ""} does not accept the current media inputs for ${notebookGridTag(cell.slot)}${inputError ? `. ${inputError}` : ""}`,
    );
  }
  const prepared = mediaGenerationArgs(model, document, cell, bookId, engine);
  const referenceError = referenceIssueError(cell, prepared.mentions);
  if (!options.allowReferenceIssues && referenceError) throw new Error(referenceError);
  if (!referenceError) {
    const sourced = await sourcedGenerationInput(engine, prepared.input);
    if (!sourced.ok) throw new Error(sourced.error);
    const preview = previewGeneration(sourced.input);
    if (!preview.ok) throw new Error(preview.error);
    const timingError = await checkInsertVideoTiming(engine, model, normalizeRefs(prepared.input.refs),
      preview.preview.payload.input as Record<string, unknown> ?? {});
    if (timingError) throw new Error(timingError);
    const geometryError = await checkReframeVideoGeometry(engine, model, normalizeRefs(prepared.input.refs),
      preview.preview.payload.input as Record<string, unknown> ?? {});
    if (geometryError) throw new Error(geometryError);
    const sourceError = await checkSeedanceEditSource(engine, model, normalizeRefs(prepared.input.refs), prepared.input.mode);
    if (sourceError) throw new Error(sourceError);
  }
  return {
    tool: `generate_${model.media}`,
    provider: model.provider,
    model: model.id,
    input: prepared.input,
    mentions: prepared.mentions,
    authoredPrompt: prepared.authoredPrompt,
  };
}

async function prepareImageEditGeneration(
  engine: Engine,
  document: NotebookDocument,
  cell: NotebookCell,
  options: { allowReferenceIssues?: boolean },
): Promise<PreparedNotebookGeneration> {
  const authoredPrompt = (cell.prompt ?? "").trim();
  const mentions = resolveGenerationInputReferences({ engine, document, cell, prompt: cell.prompt ?? "" });
  const issues = [...mentions.unresolved, ...mentions.unconnected];
  if (!options.allowReferenceIssues && issues.length > 0) {
    throw new Error(issues.map((issue) => issue.message).join("; "));
  }
  const imageEdit = await prepareNotebookImageEdit(engine, document, cell, mentions.prompt);
  return { tool: "edit_image_subjects", provider: imageEdit.provider, model: imageEdit.model,
    input: imageEdit.input, mentions, authoredPrompt, imageEdit };
}

async function prepareToolGeneration(
  engine: Engine,
  document: NotebookDocument,
  cell: NotebookCell,
  bookId: string,
  tool: string,
  options: { allowReferenceIssues?: boolean },
): Promise<PreparedNotebookGeneration> {
  const { getAllToolDefs } = await import("../tools/index.js");
  const definition = getAllToolDefs(engine).find((candidate) => candidate.name === tool);
  if (!definition) throw new Error(`Unknown notebook generation tool: ${tool}`);
  const authoredPrompt = promptFor(document, cell);
  const prepared = toolArgsWithMentions(definition, document, cell, bookId, engine);
  const referenceError = referenceIssueError(cell, prepared.mentions);
  if (!options.allowReferenceIssues && referenceError) throw new Error(referenceError);
  const parsed = z.object(definition.schema).safeParse(prepared.input);
  if (!parsed.success) throw new Error(formatNotebookGenerationSchemaError(parsed.error));
  return {
    tool,
    provider: cell.provider ?? "unknown",
    model: cell.model ?? tool,
    input: parsed.data as Record<string, unknown>,
    mentions: prepared.mentions,
    authoredPrompt,
  };
}

export async function prepareNotebookGeneration(
  engine: Engine,
  document: NotebookDocument,
  cell: NotebookCell,
  bookId: string,
  options: { allowReferenceIssues?: boolean } = {},
): Promise<PreparedNotebookGeneration> {
  if (cell.tool === "edit_image_subjects") return prepareImageEditGeneration(engine, document, cell, options);
  const model = notebookCellModel(cell);
  if (model) return prepareMediaGeneration(model, document, cell, bookId, engine, options);
  if (cell.type === "generate_image" || cell.type === "generate_video" || cell.type === "generate_audio") {
    throw new Error(
      `${notebookGridTag(cell.slot)} uses ${cell.model || cell.tool || "no model"}, which is not a generation model; pick one from list_generation_models`,
    );
  }
  const tool = resolveNotebookGenerationTool(cell);
  if (!tool) throw new Error(`No generation tool for ${cell.type} cell ${cell.id}`);
  return prepareToolGeneration(engine, document, cell, bookId, tool, options);
}

const GENERATION_ERROR_MAX_LENGTH = 500;

function truncateGenerationError(message: string): string {
  return message.length > GENERATION_ERROR_MAX_LENGTH
    ? message.slice(0, GENERATION_ERROR_MAX_LENGTH)
    : message;
}

async function recordGenerationDispatch(
  engine: Engine,
  args: RecordGenerationArgs,
): Promise<string | null> {
  try {
    const result = await engine.generations.record(args);
    if (!result.ok) {
      logger.warn("generation-record-failed", { cellId: args.cellId, error: result.error });
      return null;
    }
    return result.value.generationId;
  } catch (cause) {
    logger.warn("generation-record-failed", { cellId: args.cellId, error: cause });
    return null;
  }
}

async function recordGenerationPrompt(
  engine: Engine,
  cell: NotebookCell,
  context: Record<string, string>,
): Promise<void> {
  const surface = generationPromptSurface(cell.type);
  if (!surface || !cell.prompt?.trim()) return;
  try {
    const result = await engine.prompts.record({ surface, prompt: cell.prompt, context });
    if (!result.ok) {
      logger.warn("prompt-record-failed", { cellId: cell.id, error: result.error });
    }
  } catch (cause) {
    logger.warn("prompt-record-failed", { cellId: cell.id, error: cause });
  }
}

async function patchGeneration(
  engine: Engine,
  generationId: string | null,
  patch: GenerationPatch,
): Promise<void> {
  if (!generationId) return;
  try {
    const result = await engine.generations.update(generationId, patch);
    if (!result.ok) {
      logger.warn("generation-update-failed", { generationId, error: result.error });
    }
  } catch (cause) {
    logger.warn("generation-update-failed", { generationId, error: cause });
  }
}

function activeGenerationIdForRun(
  engine: Engine,
  notebookId: string,
  cellId: string,
  runId: string | undefined,
  providerArtifactId: string | undefined,
): string | null {
  try {
    const listed = engine.generations.listForCell(notebookId, cellId);
    if (!listed.ok) {
      logger.warn("generation-list-failed", { cellId, error: listed.error });
      return null;
    }
    const match = listed.value.find((generation) =>
      (
        generation.status === "dispatched"
        || generation.status === "awaiting_provider"
      )
      && (
        (runId !== undefined && generation.runId === runId)
        || (
          providerArtifactId !== undefined
          && generation.providerArtifactId === providerArtifactId
        )
      ));
    return match?.generationId ?? null;
  } catch (cause) {
    logger.warn("generation-list-failed", { cellId, error: cause });
    return null;
  }
}

async function generationTool(
  engine: Engine,
  document: NotebookDocument,
  cell: NotebookCell,
  bookId: string,
  options: {
    runId?: string;
    outputCellId?: string;
    artifactLabel?: string;
    artifactMetadata?: Record<string, Record<string, unknown>>;
    quotedEstimate?: CostEstimate;
  } = {},
): Promise<{
  artifactId: string;
  jobId?: string;
  tool: string;
  provider: string;
  model: string;
  authoredPrompt: string;
  resolvedPrompt: string;
}> {
  const prepared = await prepareNotebookGeneration(engine, document, cell, bookId);
  const { getAllToolDefs } = await import("../tools/index.js");
  const definition = getAllToolDefs(engine).find(
    (candidate) => candidate.name === prepared.tool,
  );
  if (!definition) {
    throw new Error(`Unknown notebook generation model: ${prepared.tool}`);
  }
  const authoredPrompt = prepared.authoredPrompt ?? "";
  const resolvedPrompt = typeof prepared.input.prompt === "string"
    ? prepared.input.prompt
    : "";
  const outputCellId = options.outputCellId
    ?? findGenerationResultForRun(document, cell, {
      runId: options.runId,
      outputCellId: options.outputCellId,
    })?.outputCell.id;
  const generationId = await recordGenerationDispatch(engine, {
    notebookId: document.id,
    cellId: cell.id,
    tool: prepared.tool,
    status: "dispatched",
    provider: prepared.provider,
    model: prepared.model,
    ...(cell.prompt ? { prompt: cell.prompt } : {}),
    ...(resolvedPrompt ? { resolvedPrompt } : {}),
    ...(options.runId ? { runId: options.runId } : {}),
    ...(outputCellId ? { outputCellId } : {}),
  });
  await recordGenerationPrompt(engine, cell, {
    tool: prepared.tool,
    provider: prepared.provider,
    model: prepared.model,
    notebook_id: document.id,
    cell_id: cell.id,
  });
  const fail = async (message: string): Promise<never> => {
    await patchGeneration(engine, generationId, {
      status: "failed",
      error: truncateGenerationError(message),
    });
    throw new Error(message);
  };
  let response: ToolResult;
  try {
    if (prepared.imageEdit) {
      if (!outputCellId) throw new Error("Image edit has no notebook output cell");
      const output = await engine.artifacts.create({ kind: "image", label: cell.label ?? "Edited image" });
      if (!output.ok) throw new Error(output.error.message);
      const imageAssetId = output.value.artifactId;
      const origin = resolveCellGoalOrigin(engine, document.id, cell);
      if (origin) {
        const input = prepared.imageEdit.jobInput;
        const references = await generationReferenceSnapshot(engine, { image: [input.sourceArtifactId, ...input.replacementRefs?.map(reference => reference.assetId) ?? []] });
        const written = await engine.metadata.artifacts.write(imageAssetId, "goal-generation-lineage", { version: 1, origin, references });
        if (!written.ok) throw new Error(written.error.message);
      }
      const jobId = `notebook-image-edit-${imageAssetId}`;
      await queue.enqueue(jobId, {
        ...prepared.imageEdit.jobInput,
        type: "generate_image_subject_edit", imageAssetId, bookId,
        runId: options.runId, model: prepared.model,
        notebookId: document.id, producerCellId: cell.id, outputCellId, jobId,
        managedByNotebook: true,
        ...(generationId ? { generationId } : {}),
      });
      response = { content: [{ type: "text", text: JSON.stringify({ image_asset_id: imageAssetId, job_id: jobId }) }] };
    } else {
      const resolvedMediaModel = tryResolveModel(prepared.model);
      const artifactLabel = options.artifactLabel
        ?? (resolvedMediaModel && authoredPrompt
          ? generationLabel(resolvedMediaModel.title, authoredPrompt)
          : undefined);
      const overrides: MediaGenerationOverrides | undefined = artifactLabel || options.artifactMetadata || options.quotedEstimate
        ? {
            ...(artifactLabel ? { label: artifactLabel } : {}),
            ...(options.artifactMetadata ? { metadata: options.artifactMetadata } : {}),
            ...(options.quotedEstimate ? { quotedEstimate: options.quotedEstimate } : {}),
          }
        : undefined;
      const mediaTool: Media | null = prepared.tool === "generate_image"
        ? "image"
        : prepared.tool === "generate_video"
          ? "video"
          : prepared.tool === "generate_audio"
            ? "audio"
            : null;
      response = await withBookContext({
        bookId, engine, operation: prepared.tool, notebookId: document.id, cellId: cell.id,
        ...(options.runId ? { runId: options.runId } : {}),
        ...(generationId ? { attemptId: generationId } : {}),
        model: prepared.model,
        goalOrigin: resolveCellGoalOrigin(engine, document.id, cell),
      }, () => mediaTool
        ? runMediaGeneration(engine, mediaTool, prepared.input, overrides)
        : definition.handler(prepared.input));
    }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return fail(message);
  }
  if (response.isError) {
    return fail(response.content[0]?.text ?? `${prepared.tool} failed`);
  }
  const parsed = textResult(response);
  const reference = artifactReference(parsed);
  if (!reference) {
    return fail(`${prepared.tool} did not return an output artifact`);
  }
  const jobId = parsed && typeof parsed === "object" && !Array.isArray(parsed)
    && typeof (parsed as Record<string, unknown>).job_id === "string"
    ? (parsed as Record<string, unknown>).job_id as string
    : undefined;
  const artifact = engine.artifacts.get(reference);
  if (!artifact.ok) return fail(artifact.error.message);
  await patchGeneration(engine, generationId, {
    status: "awaiting_provider",
    providerArtifactId: artifact.value.artifactId,
  });
  return {
    artifactId: artifact.value.artifactId,
    ...(jobId ? { jobId } : {}),
    tool: prepared.tool,
    provider: prepared.provider,
    model: prepared.model,
    authoredPrompt,
    resolvedPrompt,
  };
}

async function rewritePromptCell(
  engine: Engine,
  document: NotebookDocument,
  cell: NotebookCell,
  bookId: string,
): Promise<{
  artifactId: string;
  tool: string;
  resolvedPrompt: string;
  rawResult: Record<string, unknown>;
}> {
  const prepared = await prepareNotebookGeneration(
    engine,
    document,
    cell,
    bookId,
  );
  if (prepared.tool !== "rewrite_prompt") {
    throw new Error(`Note ${cell.id} must use rewrite_prompt`);
  }
  const { getAllToolDefs } = await import("../tools/index.js");
  const definition = getAllToolDefs(engine).find((candidate) =>
    candidate.name === prepared.tool);
  if (!definition) throw new Error("rewrite_prompt is unavailable");
  const response = await definition.handler(prepared.input);
  if (response.isError) {
    throw new Error(response.content[0]?.text ?? "rewrite_prompt failed");
  }
  const value = textResult(response);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("rewrite_prompt returned an invalid result");
  }
  const rawResult = value as Record<string, unknown>;
  const resolvedPrompt = typeof rawResult.rewritten_prompt === "string"
    ? rawResult.rewritten_prompt.trim()
    : "";
  if (!resolvedPrompt) {
    throw new Error("rewrite_prompt did not return rewritten_prompt");
  }
  const artifact = await engine.artifacts.create({
    kind: "script",
    label: `script ${notebookGridTag(cell.slot)} resolved prompt`,
  });
  if (!artifact.ok) throw new Error(artifact.error.message);
  const written = await engine.files.write(
    artifact.value.artifactId,
    "prompt.json",
    JSON.stringify({
      version: 1,
      originalPrompt: cell.prompt ?? "",
      resolvedPrompt,
      request: prepared.input,
      result: rawResult,
      featureId: cell.inputs?.featureId ?? null,
      shotContext: cell.inputs?.shotContext ?? null,
      audioContext: cell.inputs?.audioContext ?? null,
      resolvedAt: new Date().toISOString(),
    }, null, 2),
  );
  if (!written.ok) throw new Error(written.error.message);
  return {
    artifactId: artifact.value.artifactId,
    tool: prepared.tool,
    resolvedPrompt,
    rawResult,
  };
}

async function failedArtifact(
  engine: Engine,
  cell: NotebookCell,
  message: string,
): Promise<string> {
  const kind = notebookCellMediaType(cell) ?? "script";
  const result = await engine.artifacts.create({
    kind,
    label: kind === "script"
      ? `script ${notebookGridTag(cell.slot)} failed`
      : `${notebookGridTag(cell.slot)} failed`,
  });
  if (!result.ok) throw new Error(result.error.message);
  const written = await engine.files.write(
    result.value.artifactId,
    "error.json",
    JSON.stringify({ message, failedAt: new Date().toISOString() }),
  );
  if (!written.ok) throw new Error(written.error.message);
  return result.value.artifactId;
}

async function assembleCanonicalSequence(
  engine: Engine,
  document: NotebookDocument,
  cell: NotebookCell,
): Promise<{
  scriptArtifactId: string;
  sequenceRevision: string;
  sequenceId: string;
  clipArtifactIds: string[];
  audioArtifactId: string | null;
  assemblyDurationFrames: number;
}> {
  const orderedClips = upstreamValues(document, cell)
    .filter((entry) => /^clip:\d+$/.test(entry.targetInput))
    .sort((left, right) =>
      Number(left.targetInput.slice(5)) - Number(right.targetInput.slice(5)));
  if (orderedClips.length < 2) {
    throw new Error(`Concat cell ${cell.id} requires at least two clip inputs`);
  }
  for (let index = 0; index < orderedClips.length; index += 1) {
    const entry = orderedClips[index]!;
    if (entry.targetInput !== `clip:${index}`) {
      throw new Error(
        `Concat cell ${cell.id} requires contiguous clip:0 through clip:${orderedClips.length - 1}`,
      );
    }
    if (!entry.output || notebookCellMediaType(entry.cell) !== "video") {
      throw new Error(
        `Concat input ${entry.targetInput} must be a completed video`,
      );
    }
  }
  const clips = orderedClips.map((entry) => entry.output!);
  const audioId = firstUpstreamArtifact(document, cell, "audio")
    ?? firstUpstreamArtifact(document, cell, "source-audio");

  let primary = engine.sequences.getPrimary();
  const videoTrack = primary.tracks.find((track) =>
    track.kind === "video" && track.ordinal === 0)
    ?? primary.tracks.find((track) => track.kind === "video");
  if (!videoTrack) {
    throw new Error("Primary sequence has no video track for assembly");
  }
  if (!primary.tracks.some((track) => track.kind === "caption")) {
    const added = await engine.sequences.addTrack(primary.sequenceId, {
      kind: "caption",
      name: "Feature captions",
    });
    if (!added.ok) throw new Error(added.error.message);
    primary = engine.sequences.getPrimary();
  }
  const activeVideoTrack = primary.tracks.find((track) =>
    track.trackId === videoTrack.trackId);
  if (!activeVideoTrack || activeVideoTrack.kind !== "video") {
    throw new Error("Primary video track changed during assembly");
  }
  const audioTrack = primary.tracks.find((track) => track.kind === "audio");
  const captionTrack = primary.tracks.find((track) => track.kind === "caption");
  const fps = primary.frameRate.numerator / primary.frameRate.denominator;
  const placements: ClipPlacement[] = [];
  const clipDurations: number[] = [];
  let timelineStartFrame = 0;

  for (const [index, clipId] of clips.entries()) {
    const videoStream = await currentStream(engine, clipId, "video");
    if (!videoStream) {
      throw new Error(`Wait for concat input clip:${index} to finish processing`);
    }
    const seconds = videoStream.durationTicks
      * videoStream.timeBase.numerator
      / videoStream.timeBase.denominator;
    const durationFrames = Math.max(1, Math.round(seconds * fps));
    placements.push({
      trackId: activeVideoTrack.trackId,
      timelineStartFrame,
      durationFrames,
      source: {
        kind: "timed",
        artifactId: clipId,
        range: {
          streamId: videoStream.streamId,
          objectHash: videoStream.objectHash,
          startTick: 0,
          durationTicks: videoStream.durationTicks,
          timeBase: videoStream.timeBase,
        },
      },
      speed: { numerator: 1, denominator: 1 },
      reverse: false,
      audioPolicy: "mute",
      audio: {
        gainDb: 0,
        muted: true,
        fadeInFrames: 0,
        fadeOutFrames: 0,
      },
    });
    clipDurations.push(durationFrames);
    timelineStartFrame += durationFrames;
  }

  if (audioId && audioTrack) {
    const audioStream = await currentStream(engine, audioId, "audio");
    if (!audioStream) {
      throw new Error("Wait for the concat audio input to finish processing");
    }
    const seconds = audioStream.durationTicks
      * audioStream.timeBase.numerator
      / audioStream.timeBase.denominator;
    placements.push({
      trackId: audioTrack.trackId,
      timelineStartFrame: 0,
      durationFrames: Math.min(
        timelineStartFrame,
        Math.max(1, Math.round(seconds * fps)),
      ),
      source: {
        kind: "timed",
        artifactId: audioId,
        range: {
          streamId: audioStream.streamId,
          objectHash: audioStream.objectHash,
          startTick: 0,
          durationTicks: audioStream.durationTicks,
          timeBase: audioStream.timeBase,
        },
      },
      speed: { numerator: 1, denominator: 1 },
      reverse: false,
      audioPolicy: "preserve-pitch",
      audio: {
        gainDb: 0,
        muted: false,
        fadeInFrames: 0,
        fadeOutFrames: 0,
      },
    });
  }
  const targetTrackIds = [
    activeVideoTrack.trackId,
    ...(audioTrack ? [audioTrack.trackId] : []),
  ];
  const occupiedDuration = primary.clips
    .filter((clip) => targetTrackIds.includes(clip.trackId))
    .reduce((maximum, clip) =>
      Math.max(maximum, clip.timelineStartFrame + clip.durationFrames), 0);
  const previousDuration = Number(cell.inputs?.assemblyDurationFrames ?? 0);
  const replacementDuration = Math.max(
    1,
    occupiedDuration,
    previousDuration,
    timelineStartFrame,
  );
  const operations: EditOperation[] = [{
    kind: "batch-replace-range",
    range: {
      sequenceId: primary.sequenceId,
      startFrame: 0,
      durationFrames: replacementDuration,
    },
    trackIds: targetTrackIds,
    placements,
    ripple: false,
  }];
  const captionTexts = Array.isArray(cell.inputs?.captions)
    ? cell.inputs.captions.filter((value): value is string =>
      typeof value === "string" && value.trim().length > 0)
    : [];
  if (captionTrack) {
    let captionStartFrame = 0;
    for (let index = 0; index < clipDurations.length; index += 1) {
      const durationFrames = clipDurations[index]!;
      const text = captionTexts[index];
      if (text) {
        operations.push({
          kind: "upsert-caption-cue",
          cue: {
            cueId: uuidv5(
              `${primary.sequenceId}:notebook-feature-caption:${index}`,
              uuidv5.URL,
            ),
            trackId: captionTrack.trackId,
            timelineStartFrame: captionStartFrame,
            durationFrames,
            text,
            styleId: "high-contrast",
          },
        });
      }
      captionStartFrame += durationFrames;
    }
  }

  const intent: EditIntent = {
    intentVersion: MVP_CONTRACT_VERSION,
    commandId: uuidv7(),
    sequenceId: primary.sequenceId,
    baseRevision: engine.head,
    actor: "notebook-assembly",
    sourceSurface: "system",
    confirmationPolicy: "reversible-single-step",
    operations,
  };
  const preview = engine.edits.preview(intent);
  if (!preview.ok) throw new Error(preview.error.message);
  const commit = await engine.edits.commit(intent, preview.value.previewHash);
  if (!commit.ok) throw new Error(commit.error.message);

  const sequenceRevision = engine.head;
  const script = await engine.artifacts.create({
    kind: "script",
    label: `${notebookGridTag(cell.slot)} assembly`,
  });
  if (!script.ok) throw new Error(script.error.message);
  const written = await engine.files.write(
    script.value.artifactId,
    "assembly.json",
    JSON.stringify({
      sequenceId: primary.sequenceId,
      sequenceRevision,
      clipArtifactIds: clips,
      audioArtifactId: audioId,
      assemblyDurationFrames: timelineStartFrame,
      captionTexts,
      assembledAt: new Date().toISOString(),
      operationCount: operations.length,
    }),
  );
  if (!written.ok) throw new Error(written.error.message);

  return {
    scriptArtifactId: script.value.artifactId,
    sequenceRevision,
    sequenceId: primary.sequenceId,
    clipArtifactIds: clips,
    audioArtifactId: audioId,
    assemblyDurationFrames: timelineStartFrame,
  };
}

async function executeLocalOrGeneration(
  engine: Engine,
  bookId: string,
  document: NotebookDocument,
  cell: NotebookCell,
  options: {
    confirmPaid?: boolean;
    runId?: string;
    outputCellId?: string;
    artifactLabel?: string;
    artifactMetadata?: Record<string, Record<string, unknown>>;
    quotedEstimate?: CostEstimate;
  } = {},
): Promise<{
  artifactId: string;
  jobId?: string;
  tool: string;
  provider?: string;
  model?: string;
  authoredPrompt?: string;
  document?: NotebookDocument;
  cellInputs?: Record<string, unknown>;
  awaitingOutput?: boolean;
}> {
  if (cell.type === "split_video" && cell.operation === "split_ranges") {
    const sourceId = requiredVideoInputArtifact(document, cell);
    const groups = parseSplitOutputGroups(cell.inputs?.outputsSeconds);
    if (groups.length === 0) {
      throw new Error(
        `split_video cell ${cell.id} requires outputsSeconds range groups`,
      );
    }
    for (const group of groups) {
      const total = group.reduce(
        (sum, range) => sum + (range.endSeconds - range.startSeconds),
        0,
      );
      if (total < MINIMUM_SPLIT_PIECE_SECONDS) {
        throw new Error(
          `split_video cell ${cell.id} requires every output range to be at least ${MINIMUM_SPLIT_PIECE_SECONDS}s`,
        );
      }
    }
    const outputCellIds = requiredIndexedSplitVideoOutputCellIds(
      document,
      cell,
      groups.length,
    );
    const results = [];
    for (const [index, group] of groups.entries()) {
      const title = `${notebookGridTag(cell.slot)} output ${String(index + 1).padStart(2, "0")}`;
      const result = group.length === 1
        ? await splitSourceRange(engine, sourceId, group[0]!, title)
        : await concatSourceRanges(engine, sourceId, group, title);
      results.push(result);
    }
    const [firstFrame, lastFrame] = await Promise.all([
      captureFrame(engine, results[0]!.artifactId, {
        role: "first",
        title: `${notebookGridTag(cell.slot)} · first frame`,
      }),
      captureFrame(engine, results.at(-1)!.artifactId, {
        role: "last",
        title: `${notebookGridTag(cell.slot)} · last frame`,
      }),
    ]);
    let withOutputs = document;
    for (const [index, result] of results.entries()) {
      withOutputs = withMediaOutput(
        withOutputs,
        outputCellIds[index]!,
        result.artifactId,
        { durationSeconds: result.durationSeconds },
      );
    }
    return {
      artifactId: results[0]!.artifactId,
      tool: "ffmpeg",
      document: withOutputs,
      cellInputs: {
        durationSeconds: results.reduce(
          (total, result) => total + result.durationSeconds,
          0,
        ),
        firstFrameArtifactId: firstFrame.artifactId,
        lastFrameArtifactId: lastFrame.artifactId,
      },
    };
  }

  if (cell.type === "split_video" && cell.operation === "split_at_points") {
    const sourceId = requiredVideoInputArtifact(document, cell);
    const rawCutPoints = cell.inputs?.cutPointsSeconds;
    const sourceDurationSeconds = Number(
      cell.inputs?.sourceDurationSeconds ?? cell.inputs?.endSeconds,
    );
    if (
      !Array.isArray(rawCutPoints)
      || rawCutPoints.length === 0
      || !Number.isFinite(sourceDurationSeconds)
    ) {
      throw new Error(
        `split_video cell ${cell.id} requires cut points and a source duration`,
      );
    }
    const cutPoints = rawCutPoints.map((value) =>
      typeof value === "number" ? value : Number.NaN);
    let previous = 0;
    for (const cutPoint of cutPoints) {
      if (
        !Number.isFinite(cutPoint)
        || cutPoint <= previous
        || sourceDurationSeconds - cutPoint < MINIMUM_SPLIT_PIECE_SECONDS
        || cutPoint - previous < MINIMUM_SPLIT_PIECE_SECONDS
      ) {
        throw new Error(
          `split_video cell ${cell.id} requires ordered cut points at least ${MINIMUM_SPLIT_PIECE_SECONDS}s apart`,
        );
      }
      previous = cutPoint;
    }
    const boundaries = [0, ...cutPoints, sourceDurationSeconds];
    const ranges = boundaries.slice(0, -1).map((startSeconds, index) => ({
      endSeconds: boundaries[index + 1]!,
      startSeconds,
    }));
    const outputCellIds = requiredIndexedSplitVideoOutputCellIds(
      document,
      cell,
      ranges.length,
    );
    const results = await splitSourceRanges(
      engine,
      sourceId,
      ranges.map((range, index) => ({
        range,
        title: `${notebookGridTag(cell.slot)} chunk ${String(index + 1).padStart(2, "0")}`,
      })),
      2,
    );
    const [firstFrame, lastFrame] = await Promise.all([
      captureFrame(engine, results[0]!.artifactId, {
        role: "first",
        title: `${notebookGridTag(cell.slot)} · first frame`,
      }),
      captureFrame(engine, results.at(-1)!.artifactId, {
        role: "last",
        title: `${notebookGridTag(cell.slot)} · last frame`,
      }),
    ]);
    let withOutputs = document;
    for (const [index, result] of results.entries()) {
      withOutputs = withMediaOutput(
        withOutputs,
        outputCellIds[index]!,
        result.artifactId,
        { durationSeconds: result.durationSeconds },
      );
    }
    return {
      artifactId: results[0]!.artifactId,
      tool: "ffmpeg",
      document: withOutputs,
      cellInputs: {
        durationSeconds: results.reduce(
          (total, result) => total + result.durationSeconds,
          0,
        ),
        firstFrameArtifactId: firstFrame.artifactId,
        lastFrameArtifactId: lastFrame.artifactId,
      },
    };
  }

  if (
    cell.type === "split_video"
    && cell.operation === "split_range"
    && typeof cell.inputs?.splitAtSeconds === "number"
  ) {
    const sourceId = requiredVideoInputArtifact(document, cell);
    const splitAtSeconds = cell.inputs.splitAtSeconds;
    const sourceDurationSeconds = Number(
      cell.inputs.sourceDurationSeconds ?? cell.inputs.endSeconds,
    );
    if (
      !Number.isFinite(splitAtSeconds)
      || !Number.isFinite(sourceDurationSeconds)
      || !(splitAtSeconds > 0)
      || !(sourceDurationSeconds > splitAtSeconds)
    ) {
      throw new Error(
        `split_video cell ${cell.id} requires a split boundary within the source duration`,
      );
    }
    const outputCellIds = requiredTwoWaySplitVideoOutputCellIds(
      document,
      cell,
    );
    const [first, remaining] = await Promise.all([
      splitSourceRange(
        engine,
        sourceId,
        { startSeconds: 0, endSeconds: splitAtSeconds },
        `${notebookGridTag(cell.slot)} first`,
      ),
      splitSourceRange(
        engine,
        sourceId,
        {
          startSeconds: splitAtSeconds,
          endSeconds: sourceDurationSeconds,
        },
        `${notebookGridTag(cell.slot)} remaining`,
      ),
    ]);
    const [firstFrame, lastFrame] = await Promise.all([
      captureFrame(engine, first.artifactId, {
        role: "first",
        title: `${notebookGridTag(cell.slot)} · first frame`,
      }),
      captureFrame(engine, remaining.artifactId, {
        role: "last",
        title: `${notebookGridTag(cell.slot)} · last frame`,
      }),
    ]);
    const withFirstOutput = withMediaOutput(
      document,
      outputCellIds.first,
      first.artifactId,
      { durationSeconds: first.durationSeconds },
    );
    return {
      artifactId: first.artifactId,
      tool: "ffmpeg",
      document: withMediaOutput(
        withFirstOutput,
        outputCellIds.remaining,
        remaining.artifactId,
        { durationSeconds: remaining.durationSeconds },
      ),
      cellInputs: {
        durationSeconds: first.durationSeconds + remaining.durationSeconds,
        firstFrameArtifactId: firstFrame.artifactId,
        lastFrameArtifactId: lastFrame.artifactId,
      },
    };
  }

  if (cell.type === "split_video" && cell.operation === "split_range") {
    const sourceId = requiredVideoInputArtifact(document, cell);
    const videoCellIds = requiredMediaOutputCellIds(
      document,
      cell,
      "video",
    );
    const frameCellIds = splitFrameOutputCellIds(document, videoCellIds);
    const startSeconds = Number(cell.inputs?.startSeconds ?? 0);
    const endSeconds = Number(cell.inputs?.endSeconds ?? 0);
    const result = await splitSourceRange(
      engine,
      sourceId,
      { startSeconds, endSeconds },
      notebookGridTag(cell.slot),
    );
    const firstFrame = await captureFrame(engine, result.artifactId, {
      role: "first",
      title: `${notebookGridTag(cell.slot)} · first frame`,
    });
    const lastFrame = await captureFrame(engine, result.artifactId, {
      role: "last",
      title: `${notebookGridTag(cell.slot)} · last frame`,
    });
    return {
      artifactId: result.artifactId,
      tool: "ffmpeg",
      document: withSplitOutputs(
        document,
        {
          video: videoCellIds,
          first: frameCellIds.first,
          last: frameCellIds.last,
        },
        {
          videoArtifactId: result.artifactId,
          firstFrameArtifactId: firstFrame.artifactId,
          lastFrameArtifactId: lastFrame.artifactId,
          durationSeconds: result.durationSeconds,
          firstAtSeconds: firstFrame.atSeconds,
          lastAtSeconds: lastFrame.atSeconds,
        },
      ),
      cellInputs: {
        durationSeconds: result.durationSeconds,
        firstFrameArtifactId: firstFrame.artifactId,
        lastFrameArtifactId: lastFrame.artifactId,
      },
    };
  }

  if (cell.inputs?.mediaRole === CUT_CLIP_OUTPUT_ROLE) {
    const sourceId = requiredVideoInputArtifact(document, cell);
    const ranges = parseSplitOutputGroups([cell.inputs.keepRanges])[0]!;
    const title = notebookGridTag(cell.slot);
    const result = ranges.length === 1
      ? await splitSourceRange(engine, sourceId, ranges[0]!, title)
      : await concatSourceRanges(engine, sourceId, ranges, title);
    return {
      artifactId: result.artifactId,
      tool: "ffmpeg",
      cellInputs: {
        durationSeconds: result.durationSeconds,
        outputVersionArtifactIds: withOutputVersionIds(cell, result.artifactId),
        state: "completed",
      },
    };
  }

  if (
    (cell.type === "extract_audio" && cell.operation === "extract_audio")
    || cell.inputs?.mediaRole === "extract-audio-output"
  ) {
    const sourceId = requiredVideoInputArtifact(document, cell);
    const previous = cell.outputArtifactId && cell.inputs?.audioRange === undefined
      ? await engine.metadata.artifacts.read<Record<string, unknown>>(cell.outputArtifactId, "original")
      : undefined;
    const previousRange = previous?.ok && previous.value.origin === "extract_audio"
      && previous.value.sourceArtifactId === sourceId && typeof previous.value.startSeconds === "number"
      ? previous.value : undefined;
    const savedRange = cell.inputs?.audioRange ?? previousRange;
    const rangeInputs = savedRange && typeof savedRange === "object" && !Array.isArray(savedRange)
      ? savedRange as Record<string, unknown>
      : undefined;
    const range = rangeInputs === undefined ? undefined : {
      startSeconds: Number(rangeInputs.startSeconds ?? 0),
      ...(rangeInputs.durationSeconds === undefined ? {} : { durationSeconds: Number(rangeInputs.durationSeconds) }),
    };
    const result = await extractSourceAudio(engine, sourceId, notebookGridTag(cell.slot), range);
    return {
      artifactId: result.artifactId,
      tool: "ffmpeg",
      cellInputs: {
        durationSeconds: result.durationSeconds,
        outputVersionArtifactIds: withOutputVersionIds(cell, result.artifactId),
        state: "completed",
      },
    };
  }

  if (cell.type === "analyze" && cell.operation === "analyze_source") {
    const sourceId = firstUpstreamArtifact(document, cell, "source")
      ?? firstUpstreamArtifact(document, cell);
    if (!sourceId) throw new Error(`Analyze cell ${cell.id} has no source artifact`);
    const fixture = analysisFixtureForCell(cell);
    const configuredDuration = Number(
      cell.inputs?.sourceDurationSeconds
        ?? (
          fixture && typeof fixture === "object"
            ? (fixture as { sourceDurationSeconds?: number }).sourceDurationSeconds
            : undefined
        ),
    );
    const analysisRun = fixture !== null
      ? {
          rawOutput: fixture,
          sourceDurationSeconds: Number.isFinite(configuredDuration)
            ? configuredDuration
            : 60,
          request: {
            provider: "openai",
            model: INTELLIGENCE_MODEL,
            reasoning: { effort: ANALYSIS_REASONING_EFFORT },
            mode: "fixture",
            prompt: cell.prompt ?? "",
          },
        }
      : await analyzeNotebookSource(
          engine,
          sourceId,
          cell.prompt ?? "",
          {
            ...(Number.isFinite(configuredDuration)
              ? { sourceDurationSeconds: configuredDuration }
              : {}),
          },
        );
    if (
      !Number.isFinite(analysisRun.sourceDurationSeconds)
      || analysisRun.sourceDurationSeconds <= 0
    ) {
      throw new Error(
        `Analyze cell ${cell.id} requires a positive source duration`,
      );
    }
    const next = await applyAnalysisResults(engine, document, cell.id, {
      rawOutput: analysisRun.rawOutput,
      sourceDurationSeconds: analysisRun.sourceDurationSeconds,
      request: analysisRun.request,
      sourceArtifactId: sourceId,
      ...("llmExchanges" in analysisRun
        ? { llmExchanges: analysisRun.llmExchanges }
        : {}),
      ...("evidence" in analysisRun
        ? { evidence: analysisRun.evidence }
        : {}),
      ...("boundaries" in analysisRun
        ? { boundaries: analysisRun.boundaries }
        : {}),
    });
    const completedAnalysis = next.cells.find((candidate) =>
      candidate.id === cell.id);
    if (!completedAnalysis?.outputArtifactId) {
      throw new Error("Analysis did not produce a script artifact");
    }
    return {
      artifactId: completedAnalysis.outputArtifactId,
      tool: cell.tool ?? OPENAI_ANALYSIS_TOOL,
      document: next,
    };
  }

  if (cell.type === "concat" && cell.operation === "concat_video") {
    const assembled = await assembleCanonicalSequence(
      engine,
      document,
      cell,
    );
    const currentSequence = engine.sequences.getPrimary();
    const frameSeconds = currentSequence.frameRate.denominator
      / currentSequence.frameRate.numerator;
    const captions: BurnInCaption[] = currentSequence.captions.map((caption) => ({
      text: caption.text,
      startSeconds: caption.timelineStartFrame * frameSeconds,
      durationSeconds: caption.durationFrames * frameSeconds,
    }));
    const result = await exportSequenceMaster(
      engine,
      assembled.clipArtifactIds,
      assembled.audioArtifactId,
      notebookGridTag(cell.slot),
      { captions },
    );
    return {
      artifactId: result.artifactId,
      tool: "ffmpeg",
      cellInputs: {
        sequenceRevision: assembled.sequenceRevision,
        sequenceId: assembled.sequenceId,
        clipArtifactIds: assembled.clipArtifactIds,
        audioArtifactId: assembled.audioArtifactId,
        assemblyDurationFrames: assembled.assemblyDurationFrames,
        state: "completed",
      },
    };
  }

  if (
    cell.type === "splice"
    && (
      cell.operation === "splice_video"
      || cell.operation === "smooth_scene_concat"
    )
  ) {
    const result = await executeSpliceCell(
      engine,
      bookId,
      document,
      cell,
    );
    return {
      artifactId: result.artifactId,
      tool: result.tool,
      cellInputs: {
        state: "completed",
      },
    };
  }

  if (cell.type === "prompt" && cell.operation === "rewrite_prompt") {
    if (!options.confirmPaid) {
      throw new Error(
        `Paid prompt rewrite for ${notebookGridTag(cell.slot)} requires confirmation before starting`,
      );
    }
    const output = await rewritePromptCell(engine, document, cell, bookId);
    return {
      artifactId: output.artifactId,
      tool: output.tool,
      cellInputs: {
        resolvedPrompt: output.resolvedPrompt,
        rawRewriteResult: output.rawResult,
        state: "completed",
      },
    };
  }

  if (
    (
      cell.type === "generate_video"
      || cell.type === "generate_image"
      || cell.type === "generate_audio"
    )
    && (notebookCellModel(cell) !== null
      || cell.tool === "edit_image_subjects")
  ) {
    const requiresConfirmation = cell.inputs?.requiresConfirmation === true
      || (cell.tool === "edit_image_subjects" && cell.provider !== "local")
      || (cell.model ?? "").includes("seedance")
      || cell.model === LIGHTNING_VIDEO_MODEL;
    if (requiresConfirmation && !options.confirmPaid) {
      throw new Error(
        `Paid generation for ${notebookGridTag(cell.slot)} requires confirmation before starting`,
      );
    }
    const output = await generationTool(engine, document, cell, bookId, {
      ...(options.runId ? { runId: options.runId } : {}),
      ...(options.outputCellId ? { outputCellId: options.outputCellId } : {}),
      ...(options.artifactLabel ? { artifactLabel: options.artifactLabel } : {}),
      ...(options.artifactMetadata ? { artifactMetadata: options.artifactMetadata } : {}),
      ...(options.quotedEstimate ? { quotedEstimate: options.quotedEstimate } : {}),
    });
    const surface = cell.type === "generate_image"
      ? "image_generate"
      : cell.type === "generate_video"
        ? "video_generate"
        : cell.type === "generate_audio"
          ? "audio_generate"
          : null;
    const recordedPrompt = output.authoredPrompt || output.resolvedPrompt;
    if (surface && recordedPrompt) {
      void engine.prompts.record({
        surface,
        prompt: recordedPrompt,
        context: {
          notebookId: document.id,
          cellId: cell.id,
          tool: output.tool,
          model: output.model,
          artifactId: output.artifactId,
        },
      }).catch(() => {});
    }
    return {
      artifactId: output.artifactId,
      ...(output.jobId ? { jobId: output.jobId } : {}),
      tool: output.tool,
      provider: output.provider,
      model: output.model,
      authoredPrompt: output.authoredPrompt,
      awaitingOutput: true,
      cellInputs: {
        providerArtifactId: output.artifactId,
        ...(output.resolvedPrompt
          ? { resolvedPrompt: output.resolvedPrompt }
          : {}),
        state: "awaiting-output",
      },
    };
  }

  if (cell.type === "generate_video" || cell.type === "generate_image" || cell.type === "generate_audio") {
    throw new Error(
      `${notebookGridTag(cell.slot)} uses ${cell.model || cell.tool || "no model"}, which is not a generation model; pick one from list_generation_models`,
    );
  }
  throw new Error(`Cell operation ${cell.operation ?? "unset"} is not runnable`);
}

export async function runNotebookCell(
  engine: Engine,
  bookId: string,
  notebookId: string,
  document: NotebookDocument,
  cell: NotebookCell,
  options: {
    confirmPaid?: boolean;
    runId?: string;
    outputCellId?: string;
    artifactLabel?: string;
    artifactMetadata?: Record<string, Record<string, unknown>>;
    quotedEstimate?: CostEstimate;
  } = {},
): Promise<{
  document: NotebookDocument;
  outputArtifactId: string;
  status: "completed" | "awaiting-output";
  jobId?: string;
  outputCellId?: string;
}> {
  let normalizedDocument = migrateStackedGenerationResults(
    engine,
    normalizeLegacyExtractCells(normalizeLegacyAnalyzeDocument(document)),
  );
  let normalizedCell = normalizedDocument.cells.find((candidate) =>
    candidate.id === cell.id) ?? normalizeLegacyAnalyzeCell(cell);
  const generateMediaOutput = normalizedCell.type === "generate_audio"
    ? ensureGenerationMediaOutput(
        engine,
        normalizedDocument,
        normalizedCell,
      )
    : isConcurrentGenerationProducer(normalizedCell)
      ? findGenerationResultForRun(normalizedDocument, normalizedCell, {
          runId: options.runId,
          outputCellId: options.outputCellId,
        })
      : null;
  if (
    isConcurrentGenerationProducer(normalizedCell)
    && !generateMediaOutput
  ) {
    if (options.outputCellId) {
      throw new Error(
        `Generation output cell not found for run: ${options.outputCellId}`,
      );
    }
    const allocated = normalizedCell.type === "generate_image"
      ? allocateGenerateImageResult(engine, normalizedDocument, normalizedCell.id, {
          runId: options.runId ?? uuidv7(),
          acceptedAt: new Date().toISOString(),
        })
      : allocateGenerateVideoResult(engine, normalizedDocument, normalizedCell.id, {
          runId: options.runId ?? uuidv7(),
          acceptedAt: new Date().toISOString(),
        });
    const reserved = await mutateNotebook(
      engine,
      notebookId,
      normalizedCell.type === "generate_image"
        ? "allocate_generate_image_output"
        : "allocate_generate_video_output",
      () => allocated.document,
      { cellId: normalizedCell.id, outputCellId: allocated.outputCell.id },
    );
    if (!reserved.ok) throw new Error(reserved.error.message);
    const refreshed = engine.notebooks.read(notebookId);
    if (!refreshed.ok) throw new Error(refreshed.error.message);
    normalizedDocument = refreshed.value;
    normalizedCell = normalizedDocument.cells.find((candidate) =>
      candidate.id === cell.id) ?? normalizedCell;
    options = { ...options, outputCellId: allocated.outputCell.id };
  }
  if (
    generateMediaOutput
    && "document" in generateMediaOutput
    && generateMediaOutput.document !== normalizedDocument
  ) {
    const repaired = await mutateNotebook(
      engine,
      notebookId,
      "ensure_generate_audio_output",
      (current) => ensureGenerationMediaOutput(
        engine,
        current,
        normalizedCell,
      ).document,
      { cellId: normalizedCell.id },
    );
    if (!repaired.ok) throw new Error(repaired.error.message);
    const refreshed = engine.notebooks.read(notebookId);
    if (!refreshed.ok) throw new Error(refreshed.error.message);
    normalizedDocument = normalizeLegacyAnalyzeDocument(refreshed.value);
    normalizedCell = normalizedDocument.cells.find((candidate) =>
      candidate.id === cell.id) ?? normalizedCell;
  }
  const nextFingerprint = notebookCellFingerprint(
    normalizedDocument,
    normalizedCell,
  );
  const startedAt = new Date().toISOString();
  const runningState: CellExecution = {
    fingerprint: nextFingerprint,
    status: "running",
    ...(normalizedCell.outputArtifactId
      ? { outputArtifactId: normalizedCell.outputArtifactId }
      : {}),
    ...(options.runId ? { runId: options.runId } : {}),
    startedAt,
    updatedAt: startedAt,
    tool: normalizedCell.tool
      || normalizedCell.model
      || normalizedCell.operation,
  };
  const started = await mutateNotebook(
    engine,
    notebookId,
    "start_notebook_cell",
    (current) => withExecution(
      healGenerationMediaOutputResidue(
        normalizeLegacyAnalyzeDocument(current),
        normalizedCell,
        options.outputCellId,
      ),
      options.outputCellId && isConcurrentGenerationProducer(normalizedCell)
        ? options.outputCellId
        : normalizedCell.id,
      runningState,
    ),
    { cellId: normalizedCell.id, runId: options.runId, outputCellId: options.outputCellId },
  );
  if (!started.ok) throw new Error(started.error.message);
  const activeDocument = withExecution(
    healGenerationMediaOutputResidue(
      normalizedDocument,
      normalizedCell,
      options.outputCellId,
    ),
    options.outputCellId && isConcurrentGenerationProducer(normalizedCell)
      ? options.outputCellId
      : normalizedCell.id,
    runningState,
  );
  const activeCell = activeDocument.cells.find((candidate) =>
    candidate.id === normalizedCell.id);
  if (!activeCell) {
    throw new Error(`Notebook cell not found: ${normalizedCell.id}`);
  }
  try {
    const output = await withBookContext({
      bookId,
      engine,
      notebookId,
      cellId: activeCell.id,
      operation: activeCell.operation ?? activeCell.type,
      ...(options.runId ? { runId: options.runId } : {}),
    }, () => executeLocalOrGeneration(
      engine,
      bookId,
      activeDocument,
      activeCell,
      options,
    ));
    const updatedAt = new Date().toISOString();
    const status = output.awaitingOutput ? "awaiting-output" : "completed";
    const state: CellExecution = {
      fingerprint: nextFingerprint,
      status,
      outputArtifactId: output.artifactId,
      ...(output.awaitingOutput
        ? { providerArtifactId: output.artifactId }
        : { completedAt: updatedAt }),
      ...(options.runId ? { runId: options.runId } : {}),
      updatedAt,
      tool: output.tool,
    };
    const write = await mutateNotebook(
      engine,
      notebookId,
      "run_notebook_cell",
      (current) => {
        const base = output.document ?? current;
        const mediaOutput = findGenerationResultForRun(base, activeCell, {
          runId: options.runId,
          outputCellId: options.outputCellId,
        });
        // New-style generate_video / generate_image: artifact lives on the
        // dedicated output cell. Legacy/other cells keep inline
        // outputArtifactId on the action cell.
        const actionArtifactId = mediaOutput ? undefined : output.artifactId;
        const executionCellId = options.outputCellId
          && isConcurrentGenerationProducer(activeCell)
          ? options.outputCellId
          : activeCell.id;
        let withOutput = withExecution(
          base,
          executionCellId,
          state,
          actionArtifactId,
        );
        const authoredPrompt = output.authoredPrompt?.trim() ?? "";
        const resolvedPrompt =
          typeof output.cellInputs?.resolvedPrompt === "string"
            ? output.cellInputs.resolvedPrompt
            : "";
        if (mediaOutput) {
          const existingRunInputs = mediaOutput.outputCell.inputs?.runInputs;
          const missingRunInputArtifact = !existingRunInputs
            || typeof existingRunInputs !== "object"
            || Array.isArray(existingRunInputs)
            || Object.values(existingRunInputs as Record<string, unknown>).some((entry) =>
              !entry
              || typeof entry !== "object"
              || Array.isArray(entry)
              || (entry as Record<string, unknown>).artifactId == null);
          withOutput = withMediaOutput(
            withOutput,
            new Set([mediaOutput.outputCell.id]),
            output.artifactId,
            {
              state: status,
              ...(resolvedPrompt ? { resolvedPrompt } : {}),
              ...(missingRunInputArtifact
                ? { runInputs: snapshotGenerationRunInputs(base, activeCell) }
                : {}),
            },
          );
        }
        const actionBefore = withOutput.cells.find((candidate) =>
          candidate.id === activeCell.id);
        const actionFillPrompt = authoredPrompt || resolvedPrompt;
        const fillActionPrompt = Boolean(actionFillPrompt)
          && !actionBefore?.prompt;
        const fillActionModel = output.model !== undefined
          && actionBefore?.tool !== "edit_image_subjects"
          && output.model !== actionBefore?.model;
        const fillActionTool = fillActionModel && !actionBefore?.tool;
        const actionCellChanged = fillActionPrompt || fillActionModel;
        const concurrentProducer = isConcurrentGenerationProducer(activeCell);
        const withCells = {
          ...withOutput,
          cells: withOutput.cells.map((candidate) => {
            if (candidate.id === activeCell.id) {
              const nextInputs = { ...(candidate.inputs ?? {}) };
              if (!concurrentProducer && output.cellInputs) {
                Object.assign(nextInputs, output.cellInputs);
              } else if (concurrentProducer) {
                delete nextInputs.state;
                delete nextInputs.providerArtifactId;
                if (
                  typeof output.cellInputs?.resolvedPrompt === "string"
                  && output.cellInputs.resolvedPrompt
                ) {
                  nextInputs.resolvedPrompt = output.cellInputs.resolvedPrompt;
                }
              }
              return {
                ...candidate,
                ...(fillActionPrompt ? { prompt: actionFillPrompt } : {}),
                ...(fillActionModel ? { model: output.model } : {}),
                ...(fillActionTool ? { tool: output.tool } : {}),
                inputs: nextInputs,
              };
            }
            if (candidate.id === mediaOutput?.outputCell.id) {
              const fillOutputPrompt = Boolean(authoredPrompt) && !candidate.prompt?.trim();
              if (
                !fillOutputPrompt
                && output.model === undefined
                && output.provider === undefined
              ) {
                return candidate;
              }
              return {
                ...candidate,
                ...(fillOutputPrompt ? { prompt: authoredPrompt } : {}),
                ...(output.model !== undefined ? { model: output.model } : {}),
                ...(output.provider !== undefined ? { provider: output.provider } : {}),
              };
            }
            return candidate;
          }),
        };
        // Filling the empty prompt column changes the cell's fingerprint, so
        // the stored execution fingerprint must come from the updated
        // document — otherwise the cell would immediately read as stale.
        const finalCell = withCells.cells.find((candidate) =>
          candidate.id === activeCell.id);
        const fingerprint = actionCellChanged && finalCell
          ? notebookCellFingerprint(withCells, finalCell)
          : state.fingerprint;
        if (!mediaOutput && !actionCellChanged) return withCells;
        const concurrent = isConcurrentGenerationProducer(activeCell);
        const nextExecution = { ...executionState(withCells) };
        if (
          concurrent
          && options.runId
          && nextExecution[activeCell.id]?.runId === options.runId
        ) {
          delete nextExecution[activeCell.id];
        }
        return {
          ...withCells,
          execution: {
            ...nextExecution,
            ...(concurrent
              ? {}
              : {
                  [activeCell.id]: {
                    ...state,
                    fingerprint,
                    outputArtifactId: output.artifactId,
                  },
                }),
            ...(mediaOutput
              ? {
                  [mediaOutput.outputCell.id]: {
                    fingerprint,
                    status: status === "awaiting-output"
                      ? "awaiting-output"
                      : "completed",
                    outputArtifactId: output.artifactId,
                    ...(state.providerArtifactId
                      ? { providerArtifactId: state.providerArtifactId }
                      : {}),
                    updatedAt: state.updatedAt,
                    ...(state.completedAt
                      ? { completedAt: state.completedAt }
                      : {}),
                    ...(state.runId ? { runId: state.runId } : {}),
                    tool: state.tool,
                  } satisfies CellExecution,
                }
              : {}),
          },
        };
      },
      {
        cellId: activeCell.id,
        outputArtifactId: output.artifactId,
        tool: output.tool,
        status,
        runId: options.runId,
      },
      { artifactId: output.artifactId },
    );
    if (!write.ok) throw new Error(write.error.message);
    const read = engine.notebooks.read(notebookId);
    if (!read.ok) throw new Error(read.error.message);
    return {
      document: read.value,
      outputArtifactId: output.artifactId,
      status,
      ...(output.jobId ? { jobId: output.jobId } : {}),
      ...(options.outputCellId ? { outputCellId: options.outputCellId } : {}),
    };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    await patchGeneration(
      engine,
      activeGenerationIdForRun(
        engine,
        notebookId,
        activeCell.id,
        options.runId,
        undefined,
      ),
      { status: "failed", error: truncateGenerationError(message) },
    );
    const outputArtifactId = await failedArtifact(engine, activeCell, message);
    const state: CellExecution = {
      fingerprint: nextFingerprint,
      status: "error",
      outputArtifactId,
      completedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...(options.runId ? { runId: options.runId } : {}),
      tool: activeCell.tool
        || activeCell.model
        || activeCell.operation,
      error: message,
    };
    const write = await mutateNotebook(
      engine,
      notebookId,
      "run_notebook_cell_failed",
      (current) => {
        const concurrent = isConcurrentGenerationProducer(activeCell);
        const targetCellId = concurrent && options.outputCellId
          ? options.outputCellId
          : activeCell.id;
        const withFailure = withExecution(
          current,
          targetCellId,
          state,
          concurrent ? undefined : outputArtifactId,
        );
        if (!concurrent) return withFailure;
        const execution = { ...executionState(withFailure) };
        if (
          options.runId
          && execution[activeCell.id]?.runId === options.runId
        ) {
          delete execution[activeCell.id];
        }
        const cells = withFailure.cells.map((candidate) => {
          if (candidate.id !== activeCell.id) return candidate;
          const inputs = { ...(candidate.inputs ?? {}) };
          delete inputs.state;
          delete inputs.providerArtifactId;
          return { ...candidate, inputs };
        });
        return { ...withFailure, execution, cells };
      },
      {
        cellId: activeCell.id,
        outputArtifactId,
        error: message.slice(0, 500),
        runId: options.runId,
        tool: state.tool,
      },
      { artifactId: outputArtifactId },
    );
    if (!write.ok) throw new Error(write.error.message);
    throw new Error(message);
  }
}

export function notebookCellIsStale(
  engine: Engine,
  document: NotebookDocument,
  cell: NotebookCell,
): boolean {
  const execution = executionState(document)[cell.id];
  if (!execution) return true;
  if (
    execution.status === "running"
    || execution.status === "awaiting-output"
  ) {
    return false;
  }
  if (execution.fingerprint !== notebookCellFingerprint(document, cell)) return true;
  if (execution.status === "error" || execution.error) return true;
  if (execution.status === "stale" || execution.stale) return true;
  // generate_video / generate_image may hold the artifact only on the output cell.
  const artifactId = resolveNotebookCellArtifactId(document, cell)
    ?? execution.outputArtifactId;
  if (!artifactId) return true;
  if (!engine.artifacts.get(artifactId).ok) return true;
  return false;
}

function notebookCellNeedsExecution(
  engine: Engine,
  document: NotebookDocument,
  cell: NotebookCell,
): boolean {
  if (notebookCellIsRunnable(cell)) {
    return notebookCellIsStale(engine, document, cell);
  }
  const artifactId = resolveNotebookCellArtifactId(document, cell)
    ?? cell.outputArtifactId
    ?? cell.outputEntityId;
  return !artifactId || !engine.artifacts.get(artifactId).ok;
}

function notebookCellHasReusableMediaOutput(
  engine: Engine,
  document: NotebookDocument,
  cell: NotebookCell,
): boolean {
  const mediaType = notebookCellMediaType(cell);
  if (!mediaType) return false;
  const artifactId = resolveNotebookCellArtifactId(document, cell)
    ?? cell.outputArtifactId
    ?? cell.outputEntityId;
  if (!artifactId) return false;
  const artifact = engine.artifacts.get(artifactId);
  const artifactMediaType = artifact.ok && artifact.value.kind === "final"
    ? "video"
    : artifact.ok ? artifact.value.kind : null;
  if (!artifact.ok || artifactMediaType !== mediaType) return false;
  if (!notebookCellIsRunnable(cell)) return true;
  const mediaOutput = findGenerationMediaOutput(document, cell);
  if (mediaOutput) {
    const outputExecution = executionState(document)[mediaOutput.outputCell.id];
    if (
      mediaOutput.outputCell.inputs?.state === "completed"
      || outputExecution?.status === "completed"
    ) {
      return true;
    }
  }
  const execution = executionState(document)[cell.id];
  return execution?.status === "completed" && !execution.error;
}

function requiredNotebookCellIds(
  engine: Engine,
  document: NotebookDocument,
  cellIds: readonly string[],
  forceSelected: boolean,
): Set<string> {
  const cells = new Map(document.cells.map((cell) => [cell.id, cell]));
  const parents = new Map<string, string[]>();
  for (const edge of document.edges) {
    const list = parents.get(edge.target) ?? [];
    list.push(edge.source);
    parents.set(edge.target, list);
  }
  const required = new Set(cellIds);
  const expanded = new Set<string>();
  const stack = cellIds.filter((cellId) => {
    const cell = cells.get(cellId);
    return forceSelected || !cell || notebookCellNeedsExecution(
      engine,
      document,
      cell,
    );
  });
  while (stack.length > 0) {
    const id = stack.pop();
    if (!id || expanded.has(id)) continue;
    expanded.add(id);
    for (const parentId of parents.get(id) ?? []) {
      const parent = cells.get(parentId);
      if (
        parent
        && notebookCellHasReusableMediaOutput(engine, document, parent)
      ) {
        continue;
      }
      required.add(parentId);
      if (!parent) continue;
      if (!notebookCellNeedsExecution(engine, document, parent)) continue;
      stack.push(parentId);
    }
  }
  return required;
}

function generationPlanClaimField(
  plan: Record<string, unknown>,
  field: "runId" | "outputCellId",
): string | null {
  const claim = plan.executionClaim;
  return claim
    && typeof claim === "object"
    && !Array.isArray(claim)
    && typeof (claim as Record<string, unknown>)[field] === "string"
    ? (claim as Record<string, unknown>)[field] as string
    : null;
}

function generationPlanClaimRunId(
  plan: Record<string, unknown>,
): string | null {
  return generationPlanClaimField(plan, "runId");
}

export function generationPlanClaimOutputCellId(
  plan: Record<string, unknown>,
): string | null {
  return generationPlanClaimField(plan, "outputCellId");
}

function concurrentProducerIdForCell(cell: NotebookCell): string | null {
  if (isConcurrentGenerationProducer(cell)) return cell.id;
  const producerId = cell.inputs?.producerCellId;
  if (isImageVideoGenerationResult(cell) && typeof producerId === "string") {
    return producerId;
  }
  return null;
}

function awaitJobCoverageIds(payload: Record<string, unknown>): string[] {
  const ids: string[] = [];
  if (typeof payload.cellId === "string") ids.push(payload.cellId);
  if (typeof payload.outputCellId === "string") ids.push(payload.outputCellId);
  return [...new Set(ids)];
}

function awaitJobCoversExecution(input: {
  payload: Record<string, unknown>;
  notebookId: string;
  cellId: string;
  producerCellId: string | null;
  runId: string;
}): boolean {
  if (input.payload.notebookId !== input.notebookId) return false;
  if (
    typeof input.payload.runId === "string"
    && input.payload.runId !== input.runId
  ) {
    return false;
  }
  const covered = awaitJobCoverageIds(input.payload);
  if (covered.includes(input.cellId)) return true;
  if (input.producerCellId && covered.includes(input.producerCellId)) {
    const jobOutput = typeof input.payload.outputCellId === "string"
      ? input.payload.outputCellId
      : null;
    if (!jobOutput) return true;
    return jobOutput === input.cellId;
  }
  return false;
}

function resolveAwaitNotebookTarget(
  document: NotebookDocument,
  input: { cellId: string; outputCellId?: string },
): { cell: NotebookCell | undefined; outputCellId?: string } {
  const requested = document.cells.find((candidate) =>
    candidate.id === input.cellId);
  if (!requested) {
    return { cell: undefined, outputCellId: input.outputCellId };
  }
  if (isImageVideoGenerationResult(requested)) {
    const producerId = requested.inputs?.producerCellId;
    const producer = typeof producerId === "string"
      ? document.cells.find((candidate) => candidate.id === producerId)
      : undefined;
    return {
      cell: producer ?? requested,
      outputCellId: input.outputCellId ?? requested.id,
    };
  }
  return { cell: requested, outputCellId: input.outputCellId };
}

export async function claimNotebookGenerationPlan(
  engine: Engine,
  notebookId: string,
  cellId: string,
  planId: string,
  runId: string,
  retryFailedCellId?: string,
): Promise<Record<string, unknown>> {
  let claimedPlan: Record<string, unknown> | null = null;
  const claimedAt = new Date().toISOString();
  const result = await mutateNotebook(
    engine,
    notebookId,
    "claim_notebook_generation_plan",
    (document) => {
      const record = (document.generationPlans ?? []).find((candidate) =>
        candidate.planId === planId && candidate.cellId === cellId);
      if (!record) throw new Error("Generation plan is not preserved in this notebook");
      if (record.status !== "planned") {
        throw new Error(`Generation plan is already ${record.status}`);
      }
      if (generationPlanClaimRunId(record.plan)) {
        throw new Error("Generation plan is already claimed");
      }
      const cell = document.cells.find((candidate) => candidate.id === cellId);
      if (!cell) throw new Error("Notebook cell not found");
      const expected = record.plan.cellDefinitionFingerprint
        ?? record.plan.cellFingerprint;
      if (expected !== notebookCellDefinitionFingerprint(document, cell)) {
        throw new Error("Generation plan is stale for the selected cell");
      }
      const execution = executionState(document)[cellId];
      const concurrent = isConcurrentGenerationProducer(cell);
      if (
        !concurrent
        && (
          execution?.status === "queued"
          || execution?.status === "running"
          || execution?.status === "awaiting-output"
        )
      ) {
        throw new Error(
          `Notebook cell ${notebookGridTag(cell.slot)} is already ${execution.status}`,
        );
      }
      let working = retryFailedCellId
        ? removeCreditFailedOutput(engine, document, cellId, retryFailedCellId)
        : document;
      let outputCellId: string | undefined;
      if (cell.type === "generate_image" || cell.type === "generate_video"
        || (cell.type === "generate_audio" && retryFailedCellId)) {
        const allocate = cell.type === "generate_image" ? allocateGenerateImageResult
          : cell.type === "generate_audio" ? allocateGenerateAudioResult
            : allocateGenerateVideoResult;
        const allocated = allocate(engine, working, cell.id, { runId, planId, acceptedAt: claimedAt });
        working = allocated.document;
        outputCellId = allocated.outputCell.id;
        const retrySlot = document.cells.find((candidate) => candidate.id === retryFailedCellId)?.slot;
        if (retrySlot) {
          working = {
            ...working,
            cells: working.cells.map((candidate) => candidate.id === outputCellId
              ? { ...candidate, slot: retrySlot }
              : candidate),
          };
        }
      }
      claimedPlan = {
        ...record.plan,
        executionClaim: {
          runId,
          claimedAt,
          ...(outputCellId ? { outputCellId } : {}),
        },
      };
      const state: CellExecution = {
        fingerprint: notebookCellFingerprint(working, cell),
        status: "queued",
        runId,
        startedAt: claimedAt,
        updatedAt: claimedAt,
        tool: cell.tool || cell.model || cell.operation,
      };
      let queued = outputCellId
        ? withExecution(working, outputCellId, state)
        : withExecution(working, cellId, {
            ...state,
            ...(cell.outputArtifactId
              ? { outputArtifactId: cell.outputArtifactId }
              : {}),
          });
      if (outputCellId && !concurrent) queued = withExecution(queued, cellId, state);
      return {
        ...queued,
        generationPlans: (queued.generationPlans ?? []).map((candidate) =>
          candidate.planId === planId
            ? {
                ...candidate,
                status: "queued",
                plan: claimedPlan!,
                updatedAt: claimedAt,
              }
            : candidate),
      };
    },
    { notebookId, cellId, planId, runId },
  );
  if (!result.ok) throw new Error(result.error.message);
  if (!claimedPlan) throw new Error("Generation plan claim was not persisted");
  return claimedPlan;
}

interface QueuedNotebookFailureOptions {
  cellIds: readonly string[];
  runId?: string;
  error: string;
  generationPlanId?: string;
  runPlanId?: string;
  allowLegacyUnboundGenerationPlan?: boolean;
}

export async function failQueuedNotebookCells(
  engine: Engine,
  notebookId: string,
  options: QueuedNotebookFailureOptions,
): Promise<number> {
  const selected = new Set(options.cellIds);
  if (
    selected.size === 0
    && !options.generationPlanId
    && !options.runPlanId
  ) return 0;
  const snapshot = engine.notebooks.read(notebookId);
  if (!snapshot.ok) return 0;
  const queuedCellIds = new Set([
    ...[...selected].filter((cellId) => {
      const state = executionState(snapshot.value)[cellId];
      return state?.status === "queued" && state.runId === options.runId;
    }),
    ...Object.entries(executionState(snapshot.value)).flatMap(([cellId, state]) =>
      state?.status === "queued" && state.runId === options.runId ? [cellId] : []),
  ]);
  const failedCellIds = new Set([...selected].filter((cellId) => {
    const state = executionState(snapshot.value)[cellId];
    return state?.status === "error" && state.runId === options.runId;
  }));
  const terminalCellIds = new Set([...queuedCellIds, ...failedCellIds]);
  const hasGenerationPlan = (snapshot.value.generationPlans ?? []).some((record) =>
    record.status === "queued"
    && terminalCellIds.has(record.cellId)
    && record.planId === options.generationPlanId
    && (
      generationPlanClaimRunId(record.plan) === options.runId
      || (
        options.allowLegacyUnboundGenerationPlan === true
        && generationPlanClaimRunId(record.plan) === null
      )
    ));
  const hasRunPlan = Boolean(
    options.runPlanId
    && notebookRunPlanRecords(snapshot.value).some((record) =>
      record.planId === options.runPlanId
      && record.status === "queued"
      && record.runId === options.runId
      && (selected.size === 0 || terminalCellIds.size > 0)),
  );
  if (queuedCellIds.size === 0 && !hasGenerationPlan && !hasRunPlan) return 0;

  const updatedAt = new Date().toISOString();
  let terminalized = 0;
  const result = await mutateNotebook(
    engine,
    notebookId,
    "fail_queued_notebook_cells",
    (document) => {
      const execution = { ...executionState(document) };
      const transitionedCellIds = new Set<string>();
      for (const [cellId, state] of Object.entries(execution)) {
        if (state?.status !== "queued" || state.runId !== options.runId) continue;
        if (selected.size > 0 && !queuedCellIds.has(cellId) && !selected.has(cellId)) {
          continue;
        }
        execution[cellId] = {
          ...state,
          status: "error",
          completedAt: updatedAt,
          updatedAt,
          error: options.error,
        };
        transitionedCellIds.add(cellId);
      }
      const planCellIds = new Set([...selected, ...transitionedCellIds]);
      for (const [cellId, state] of Object.entries(execution)) {
        if (state?.status === "error" && state.runId === options.runId) {
          planCellIds.add(cellId);
        }
      }
      terminalized = transitionedCellIds.size;
      return {
        ...document,
        execution,
        cells: document.cells.map((cell) =>
          transitionedCellIds.has(cell.id)
            ? {
                ...cell,
                inputs: { ...(cell.inputs ?? {}), state: "error" },
              }
            : cell),
        generationPlans: (document.generationPlans ?? []).map((record) =>
          record.status === "queued"
          && planCellIds.has(record.cellId)
          && record.planId === options.generationPlanId
          && (
            generationPlanClaimRunId(record.plan) === options.runId
            || (
              options.allowLegacyUnboundGenerationPlan === true
              && generationPlanClaimRunId(record.plan) === null
            )
          )
            ? {
                ...record,
                status: "failed",
                updatedAt,
                error: truncateGenerationError(options.error),
              }
            : record),
        notebookRunPlans: notebookRunPlanRecords(document).map((record) =>
          record.planId === options.runPlanId
          && record.status === "queued"
          && record.runId === options.runId
          && (selected.size === 0 || planCellIds.size > 0)
            ? {
                ...record,
                status: "failed",
                updatedAt,
                error: options.error,
              }
            : record),
      };
    },
    {
      cellIds: [...selected],
      runId: options.runId,
      error: options.error.slice(0, 500),
      generationPlanId: options.generationPlanId,
      runPlanId: options.runPlanId,
      allowLegacyUnboundGenerationPlan: options.allowLegacyUnboundGenerationPlan,
    },
  );
  if (!result.ok) throw new Error(result.error.message);
  return terminalized;
}

export interface AwaitNotebookOutputPayload {
  type: "await_notebook_output";
  bookId: string;
  notebookId: string;
  cellId: string;
  providerArtifactId: string;
  runId: string;
  outputCellId?: string;
  runPlanId?: string;
  generationPlan?: Record<string, unknown>;
  actor?: string;
  cellIds?: string[];
}

function notebookRunPlanRecords(
  document: NotebookDocument,
): NotebookRunPlan[] {
  return document.notebookRunPlans ?? [];
}

async function updateNotebookRunPlanState(
  engine: Engine,
  notebookId: string,
  planId: string,
  status: string,
  details: Partial<NotebookRunPlan> = {},
  recordedRun?: RecordedNotebookRun,
): Promise<void> {
  const result = await mutateNotebook(
    engine,
    notebookId,
    "update_notebook_run_plan",
    (document) => ({
      ...document,
      notebookRunPlans: notebookRunPlanRecords(document).map((record) =>
        record.planId === planId
        && typeof details.runId === "string"
        && record.runId === details.runId
          ? {
              ...record,
              status,
              ...details,
              ...(recordedRun ? {
                plan: {
                  ...record.plan,
                  recordedRunId: recordedRun.recordedRunId,
                  recordedRuns: [
                    ...((record as NotebookRunPlanRecord).plan.recordedRuns ?? []),
                    recordedRun,
                  ],
                },
                error: recordedRun.error,
              } : {}),
              updatedAt: new Date().toISOString(),
            }
          : record),
    }),
    { planId, status, ...details },
  );
  if (!result.ok) throw new Error(result.error.message);
}

function paidCellAuthorized(
  document: NotebookDocument,
  cell: NotebookCell,
  input: RunNotebookPayload,
): boolean {
  if (!notebookCellIsPaid(cell)) return true;
  const expectedFingerprint = notebookCellDefinitionFingerprint(document, cell);
  if (input.runPlanId) {
    const record = notebookRunPlanRecords(document).find((candidate) =>
      candidate.planId === input.runPlanId);
    const fingerprints = record?.cellDefinitionFingerprints;
    return Boolean(
      record
      && (record.status === "queued" || record.status === "awaiting-output")
      && record.runId === input.runId
      && fingerprints?.[cell.id] === expectedFingerprint,
    );
  }
  const planId = input.generationPlan?.planId;
  if (typeof planId !== "string") return false;
  const records = document.generationPlans ?? [];
  const record = records.find((candidate) =>
    candidate.planId === planId && candidate.cellId === cell.id);
  const plan = record?.plan;
  return Boolean(
    record
    && (record.status === "queued" || record.status === "awaiting-output")
    && generationPlanClaimRunId(record.plan) === input.runId
    && plan
    && typeof plan === "object"
    && !Array.isArray(plan)
    && (
      (plan as Record<string, unknown>).cellDefinitionFingerprint
        ?? (plan as Record<string, unknown>).cellFingerprint
    ) === expectedFingerprint,
  );
}

function dispatchedPromptFor(
  cell: NotebookCell,
  dispatchedPayload: Record<string, unknown> | null,
): string {
  return submittedGenerationPrompt({
    dispatchedPrompt: payloadPrompt(dispatchedPayload),
    cellPrompt: cell.prompt,
    resolvedPrompt: cell.inputs?.resolvedPrompt,
  });
}

async function finishAwaitingNotebookCell(
  engine: Engine,
  input: AwaitNotebookOutputPayload,
): Promise<{ outputArtifactId: string; document: NotebookDocument }> {
  const read = engine.notebooks.read(input.notebookId);
  if (!read.ok) throw new Error(read.error.message);
  const resolvedTarget = resolveAwaitNotebookTarget(read.value, input);
  const cell = resolvedTarget.cell;
  if (!cell) throw new Error(`Awaiting notebook cell not found: ${input.cellId}`);
  input = {
    ...input,
    cellId: cell.id,
    ...(resolvedTarget.outputCellId
      ? { outputCellId: resolvedTarget.outputCellId }
      : {}),
  };
  const initialOutput = isConcurrentGenerationProducer(cell)
    ? findGenerationResultForRun(read.value, cell, {
        runId: input.runId,
        outputCellId: input.outputCellId,
      })
    : null;
  if (isConcurrentGenerationProducer(cell) && !initialOutput) {
    throw new Error(`Awaiting generation result not found for run ${input.runId}`);
  }
  const generationId = activeGenerationIdForRun(
    engine,
    input.notebookId,
    cell.id,
    input.runId,
    input.providerArtifactId,
  );
  const current = executionState(read.value)[
    initialOutput?.outputCell.id ?? cell.id
  ];
  if (
    current?.status === "completed"
    && current.outputArtifactId
    && engine.artifacts.get(current.outputArtifactId).ok
  ) {
    await patchGeneration(engine, generationId, {
      status: "completed",
      outputArtifactId: current.outputArtifactId,
    });
    return {
      outputArtifactId: current.outputArtifactId,
      document: read.value,
    };
  }
  const outputArtifactId = input.providerArtifactId;
  const payloadResult = await engine.metadata.artifacts.read<
    Record<string, unknown>
  >(input.providerArtifactId, "generation-payload");
  const dispatchedPayload = payloadResult.ok ? payloadResult.value : null;
  const resolvedPrompt = dispatchedPromptFor(cell, dispatchedPayload);
  const cellInputs: Record<string, unknown> = {
    providerArtifactId: input.providerArtifactId,
    ...(dispatchedPayload ? { dispatchedPayload } : {}),
    ...(resolvedPrompt ? { resolvedPrompt } : {}),
    state: "completed",
  };
  const completedAt = new Date().toISOString();
  const state: CellExecution = {
    fingerprint: current?.fingerprint
      ?? notebookCellFingerprint(read.value, cell),
    status: "completed",
    outputArtifactId,
    providerArtifactId: input.providerArtifactId,
    runId: input.runId,
    completedAt,
    updatedAt: completedAt,
    tool: current?.tool ?? cell.tool ?? cell.model,
  };
  const updated = await mutateNotebook(
    engine,
    input.notebookId,
    "complete_notebook_provider_output",
    (document) => {
      let working = document;
      let resolvedOutput = findGenerationResultForRun(working, cell, {
        runId: input.runId,
        outputCellId: input.outputCellId,
      });
      if (
        cell.type === "generate_audio"
        && !resolvedOutput
      ) {
        const ensured = ensureGenerationMediaOutput(engine, working, cell);
        working = ensured.document;
        resolvedOutput = {
          outputCell: ensured.outputCell,
          outputEdge: ensured.outputEdge,
        };
      }
      const concurrent = isConcurrentGenerationProducer(cell);
      const executionCellId = concurrent && resolvedOutput
        ? resolvedOutput.outputCell.id
        : cell.id;
      let withOutput = withExecution(
        working,
        executionCellId,
        state,
        concurrent || resolvedOutput ? undefined : outputArtifactId,
      );
      if (resolvedOutput) {
        withOutput = withMediaOutput(
          withOutput,
          new Set([resolvedOutput.outputCell.id]),
          outputArtifactId,
          {
            state: "completed",
            ...(resolvedPrompt ? { resolvedPrompt } : {}),
            ...(dispatchedPayload ? { dispatchedPayload } : {}),
          },
        );
      }
      const outputCellId = resolvedOutput?.outputCell.id;
      const actionBefore = withOutput.cells.find((candidate) =>
        candidate.id === cell.id);
      const outputPrompt = resolvedOutput?.outputCell.prompt?.trim() || "";
      const actionFillPrompt = outputPrompt || resolvedPrompt;
      const fillActionPrompt = Boolean(actionFillPrompt)
        && !actionBefore?.prompt;
      const withCells = {
        ...withOutput,
        cells: withOutput.cells.map((candidate) => {
          if (candidate.id === cell.id) {
            const nextInputs = { ...(candidate.inputs ?? {}) };
            if (!concurrent) Object.assign(nextInputs, cellInputs);
            else {
              delete nextInputs.state;
              delete nextInputs.providerArtifactId;
              if (resolvedPrompt) {
                nextInputs.resolvedPrompt = resolvedPrompt;
              }
            }
            return {
              ...candidate,
              ...(fillActionPrompt ? { prompt: actionFillPrompt } : {}),
              inputs: nextInputs,
            };
          }
          if (candidate.id === outputCellId && !candidate.prompt?.trim() && resolvedPrompt) {
            return { ...candidate, prompt: resolvedPrompt };
          }
          return candidate;
        }),
      };
      // Filling the empty prompt column changes the cell's fingerprint, so
      // the stored execution fingerprint must come from the updated document
      // — otherwise the completed cell would immediately read as stale.
      const finalCell = withCells.cells.find((candidate) =>
        candidate.id === cell.id);
      const fingerprint = fillActionPrompt && finalCell
        ? notebookCellFingerprint(withCells, finalCell)
        : state.fingerprint;
      const nextExecution = { ...executionState(withCells) };
      if (concurrent && nextExecution[cell.id]?.runId === input.runId) {
        delete nextExecution[cell.id];
      }
      return {
        ...withCells,
        execution: {
          ...nextExecution,
          ...(concurrent
            ? {}
            : {
                [cell.id]: {
                  ...state,
                  fingerprint,
                  outputArtifactId,
                },
              }),
          ...(outputCellId
            ? {
                [outputCellId]: {
                  fingerprint,
                  status: "completed",
                  outputArtifactId,
                  completedAt,
                  updatedAt: completedAt,
                  ...(input.runId ? { runId: input.runId } : {}),
                  tool: state.tool,
                } satisfies CellExecution,
              }
            : {}),
        },
      };
    },
    {
      cellId: cell.id,
      providerArtifactId: input.providerArtifactId,
      outputArtifactId,
      runId: input.runId,
      tool: state.tool,
    },
    { artifactId: outputArtifactId },
  );
  if (!updated.ok) throw new Error(updated.error.message);
  await patchGeneration(engine, generationId, {
    status: "completed",
    outputArtifactId,
  });
  const refreshed = engine.notebooks.read(input.notebookId);
  if (!refreshed.ok) throw new Error(refreshed.error.message);
  return { outputArtifactId, document: refreshed.value };
}

function withFailedGenerationPlan(
  document: NotebookDocument,
  cellId: string,
  runId: string,
  error: string,
  updatedAt: string,
): NotebookDocument {
  return {
    ...document,
    generationPlans: (document.generationPlans ?? []).map((record) =>
      record.cellId === cellId
      && (record.status === "queued" || record.status === "awaiting-output")
      && generationPlanClaimRunId(record.plan) === runId
        ? {
            ...record,
            status: "failed",
            updatedAt,
            error: truncateGenerationError(error),
          }
        : record),
  };
}

async function failAwaitingNotebookCell(
  engine: Engine,
  input: AwaitNotebookOutputPayload,
  message: string,
): Promise<NotebookDocument> {
  const updatedAt = new Date().toISOString();
  const result = await mutateNotebook(
    engine,
    input.notebookId,
    "fail_notebook_provider_output",
    (document) => {
      const resolvedTarget = resolveAwaitNotebookTarget(document, input);
      const cell = resolvedTarget.cell;
      if (!cell) return document;
      const outputCellId = resolvedTarget.outputCellId;
      const concurrent = isConcurrentGenerationProducer(cell);
      const runMatchedOutput = concurrent
        ? document.cells.find((candidate) =>
          candidate.id !== cell.id
          && (
            candidate.inputs?.generationRunId === input.runId
            || executionState(document)[candidate.id]?.runId === input.runId
          ))
        : undefined;
      const failTargetId = (concurrent
        ? outputCellId ?? runMatchedOutput?.id
        : undefined) ?? cell.id;
      const current = executionState(document)[failTargetId]
        ?? executionState(document)[cell.id];
      const withFailure = withExecution(withFailedGenerationPlan(
        document,
        cell.id,
        input.runId,
        message,
        updatedAt,
      ), failTargetId, {
        fingerprint: current?.fingerprint
          ?? notebookCellFingerprint(document, cell),
        status: "error",
        outputArtifactId: input.providerArtifactId,
        providerArtifactId: input.providerArtifactId,
        runId: input.runId,
        completedAt: updatedAt,
        updatedAt,
        tool: current?.tool ?? cell.tool ?? cell.model,
        error: message,
      }, isConcurrentGenerationProducer(cell) ? undefined : input.providerArtifactId);
      if (isConcurrentGenerationProducer(cell)) {
        const execution = { ...executionState(withFailure) };
        if (
          execution[cell.id]?.runId === input.runId
          && execution[cell.id]?.status === "awaiting-output"
        ) {
          delete execution[cell.id];
        }
        return {
          ...withFailure,
          execution,
          cells: withFailure.cells.map((candidate) =>
            candidate.id === failTargetId
              ? {
                  ...candidate,
                  inputs: {
                    ...(candidate.inputs ?? {}),
                    state: "error",
                  },
                }
              : candidate),
        };
      }
      return rollbackGenerationMediaOutput(
        withFailure,
        cell,
        input.providerArtifactId,
        outputCellId,
      );
    },
    {
      cellId: input.cellId,
      providerArtifactId: input.providerArtifactId,
      runId: input.runId,
      error: message.slice(0, 500),
    },
    { artifactId: input.providerArtifactId },
  );
  if (!result.ok) throw new Error(result.error.message);
  await patchGeneration(
    engine,
    activeGenerationIdForRun(
      engine,
      input.notebookId,
      input.cellId,
      input.runId,
      input.providerArtifactId,
    ),
    { status: "failed", error: truncateGenerationError(message) },
  );
  const read = engine.notebooks.read(input.notebookId);
  if (!read.ok) throw new Error(read.error.message);
  return read.value;
}

export async function failNotebookProviderOutput(
  engine: Engine,
  input: AwaitNotebookOutputPayload,
): Promise<NotebookDocument> {
  return await failAwaitingNotebookCell(
    engine,
    input,
    notebookProviderFailureMessage(engine, input),
  );
}

function runHasAwaitingCells(
  document: NotebookDocument,
  runId: string,
): boolean {
  return Object.values(executionState(document)).some((execution) =>
    execution.runId === runId && execution.status === "awaiting-output");
}

async function enqueueNotebookResume(
  input: AwaitNotebookOutputPayload,
  document: NotebookDocument,
): Promise<void> {
  const producer = document.cells.find(cell => cell.id === input.cellId);
  if (producer?.inputs?.chainRunId === input.runId) return;
  if (runHasAwaitingCells(document, input.runId)) return;
  await queue.enqueue(`resume-notebook-${input.runId}`, {
    type: "run_notebook",
    bookId: input.bookId,
    notebookId: input.notebookId,
    runId: input.runId,
    resume: true,
    force: false,
    ...(input.cellIds ? { cellIds: input.cellIds } : {}),
    ...(input.outputCellId ? { outputCellId: input.outputCellId } : {}),
    ...(input.runPlanId ? { runPlanId: input.runPlanId } : {}),
    ...(input.generationPlan ? { generationPlan: input.generationPlan } : {}),
    ...(input.actor ? { actor: input.actor } : {}),
  });
}

async function awaitNotebookOutput(
  engine: Engine,
  input: AwaitNotebookOutputPayload,
  signal: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + 45 * 60_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const status = await engine.status.get(input.providerArtifactId);
    if (!status.ok) throw new Error(status.error.message);
    if (status.value === "ready") {
      const completed = await finishAwaitingNotebookCell(engine, input);
      if (
        input.generationPlan
        && !input.runPlanId
        && typeof input.generationPlan.planId === "string"
      ) {
        await updateGenerationPlanState(
          engine,
          input.notebookId,
          input.generationPlan.planId,
          "continued",
          { outputArtifactId: completed.outputArtifactId, runId: input.runId },
        );
      }
      await enqueueNotebookResume(input, completed.document);
      return;
    }
    if (status.value === "error") {
      const pending = engine.jobs.pending.read(input.providerArtifactId);
      const failure = engine.jobs.failures.read(input.providerArtifactId);
      if (!pending.ok || !pending.value || (failure.ok && failure.value)) {
        const document = await failNotebookProviderOutput(engine, input);
        await enqueueNotebookResume(input, document);
        return;
      }
    }
    await delay(currentAwaitNotebookOutputPollMs(), undefined, { signal });
  }
  const document = await failAwaitingNotebookCell(
    engine,
    input,
    `Provider output ${input.providerArtifactId} timed out`,
  );
  await enqueueNotebookResume(input, document);
}

export function registerRunNotebookJob(engine: Engine): void {
  registerJobHandler("await_notebook_output", async (payload, context) => {
    const input = payload as unknown as AwaitNotebookOutputPayload;
    try {
      await awaitNotebookOutput(engine, input, context.signal);
      return { status: "completed" };
    } catch (cause) {
      const reason: unknown = context.signal.aborted ? context.signal.reason : cause;
      const message = reason instanceof Error ? reason.message : String(reason);
      if (context.signal.aborted && message === "Queue stopped") throw reason;
      try {
        await failAwaitingNotebookCell(engine, input, message);
      } catch {
        // Best-effort: surface the original await failure if we cannot write
        // execution state (for example, notebook already deleted).
      }
      throw cause;
    }
  });
  const runNotebookHandler = async (payload: Record<string, unknown>) => {
    const input = payload as unknown as RunNotebookPayload;
    const runId = input.runId ?? uuidv7();
    const initial = engine.notebooks.read(input.notebookId);
    if (!initial.ok) throw new Error(initial.error.message);
    let document = normalizeLegacyAnalyzeDocument(initial.value);
    if (document !== initial.value) {
      const normalized = await mutateNotebook(
        engine,
        input.notebookId,
        "normalize_legacy_analyze_cells",
        normalizeLegacyAnalyzeDocument,
      );
      if (!normalized.ok) throw new Error(normalized.error.message);
      const refreshed = engine.notebooks.read(input.notebookId);
      if (!refreshed.ok) throw new Error(refreshed.error.message);
      document = refreshed.value;
    }
    const selected = input.cellIds ? new Set(input.cellIds) : null;
    const required = selected
      ? requiredNotebookCellIds(
          engine,
          document,
          [...selected],
          input.force === true,
        )
      : new Set<string>();
    const ordered = topologicalOrder(document);
    const requestedOutputCellId = input.outputCellId
      ?? generationPlanClaimOutputCellId(input.generationPlan ?? {})
      ?? undefined;
    const outputs: Record<string, string> = {};
    const errors: string[] = [];
    const blocked = new Set<string>();
    const waiting = new Set<string>();
    for (const cell of ordered) {
      if (!notebookCellIsRunnable(cell)) {
        const output = resolveNotebookCellArtifactId(document, cell)
          ?? cell.outputArtifactId
          ?? cell.outputEntityId;
        if (output) outputs[cell.id] = output;
        continue;
      }
      if (selected && !required.has(cell.id)) continue;
      const upstreamBlocked = document.edges
        .filter((edge) => edge.target === cell.id)
        .some((edge) => blocked.has(edge.source));
      if (upstreamBlocked) {
        blocked.add(cell.id);
        errors.push(`${notebookGridTag(cell.slot)}: blocked by failed upstream dependency`);
        continue;
      }
      const upstreamWaiting = document.edges
        .filter((edge) => edge.target === cell.id)
        .some((edge) => waiting.has(edge.source));
      if (upstreamWaiting) {
        waiting.add(cell.id);
        continue;
      }
      const invocationOutput = isConcurrentGenerationProducer(cell)
        ? findGenerationResultForRun(document, cell, {
            runId,
            outputCellId: requestedOutputCellId,
          })
        : null;
      const invocationExecution = invocationOutput
        ? executionState(document)[invocationOutput.outputCell.id]
        : undefined;
      const currentExecution = invocationExecution?.runId === runId
        ? invocationExecution
        : executionState(document)[cell.id];
      if (
        currentExecution?.status === "awaiting-output"
        || currentExecution?.status === "running"
      ) {
        waiting.add(cell.id);
        continue;
      }
      if (
        input.resume
        && currentExecution?.runId === runId
        && currentExecution.status === "error"
      ) {
        const message = currentExecution.error ?? "provider output failed";
        errors.push(`${notebookGridTag(cell.slot)}: ${message}`);
        blocked.add(cell.id);
        continue;
      }
      if (
        input.resume
        && invocationOutput
        && currentExecution?.runId === runId
        && currentExecution.status === "completed"
      ) {
        const artifactId = currentExecution.outputArtifactId
          ?? invocationOutput.outputCell.outputArtifactId;
        if (artifactId && engine.artifacts.get(artifactId).ok) {
          outputs[cell.id] = artifactId;
          continue;
        }
      }
      const stale = notebookCellIsStale(engine, document, cell);
      const forceCell = input.force === true
        && (!selected || selected.has(cell.id));
      if (!forceCell && !stale) {
        const artifactId = resolveNotebookCellArtifactId(document, cell)
          ?? cell.outputArtifactId;
        if (artifactId) outputs[cell.id] = artifactId;
        continue;
      }
      const paidAuthorized = paidCellAuthorized(document, cell, input);
      if (notebookCellIsPaid(cell) && !paidAuthorized) {
        const message =
          `${notebookGridTag(cell.slot)}: the saved plan no longer matches this cell's contents; rerun the cell to replan`;
        errors.push(message);
        blocked.add(cell.id);
        continue;
      }
      try {
        const activePlan = input.generationPlan
          ?? (input.runPlanId
            ? (document.notebookRunPlans ?? []).find((candidate) => candidate.planId === input.runPlanId)?.plan
            : undefined);
        const quotedEstimate = plannedStageEstimate(activePlan, cell.id);
        const result = await runNotebookCell(
          engine,
          input.bookId,
          input.notebookId,
          document,
          cell,
          {
            confirmPaid: paidAuthorized,
            runId,
            ...(requestedOutputCellId
              ? { outputCellId: requestedOutputCellId }
              : {}),
            ...(quotedEstimate ? { quotedEstimate } : {}),
          },
        );
        document = result.document;
        outputs[cell.id] = result.outputArtifactId;
        if (
          input.generationPlan
          && !input.runPlanId
          && typeof input.generationPlan.planId === "string"
        ) {
          await writeGenerationPlanProvenance(
            engine,
            input,
            cell,
            result.outputArtifactId,
          );
          await updateGenerationPlanState(
            engine,
            input.notebookId,
            input.generationPlan.planId,
            result.status === "awaiting-output"
              ? "awaiting-output"
              : "continued",
            { outputArtifactId: result.outputArtifactId, runId },
          );
        }
        if (result.status === "awaiting-output") {
          waiting.add(cell.id);
          await queue.enqueue(
            `await-notebook-${runId}-${cell.id}-${result.outputArtifactId}`,
            {
              type: "await_notebook_output",
              bookId: input.bookId,
              notebookId: input.notebookId,
              cellId: cell.id,
              providerArtifactId: result.outputArtifactId,
              runId,
              ...(requestedOutputCellId
                ? {
                    outputCellId: requestedOutputCellId,
                  }
                : {}),
              ...(input.runPlanId ? { runPlanId: input.runPlanId } : {}),
              ...(input.generationPlan
                ? { generationPlan: input.generationPlan }
                : {}),
              ...(input.actor ? { actor: input.actor } : {}),
              ...(input.cellIds ? { cellIds: input.cellIds } : {}),
            },
          );
        }
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        errors.push(`${notebookGridTag(cell.slot)}: ${message}`);
        blocked.add(cell.id);
        if (
          input.generationPlan
          && !input.runPlanId
          && typeof input.generationPlan.planId === "string"
        ) {
          await updateGenerationPlanState(
            engine,
            input.notebookId,
            input.generationPlan.planId,
            "failed",
            { error: message, runId },
          );
        }
        const refreshed = engine.notebooks.read(input.notebookId);
        if (refreshed.ok) document = refreshed.value;
      }
    }
    if (waiting.size > 0) {
      if (input.runPlanId) {
        await updateNotebookRunPlanState(
          engine,
          input.notebookId,
          input.runPlanId,
          "awaiting-output",
          {
            runId,
            outputs,
            ...(errors.length > 0 ? { error: errors.join("\n") } : {}),
          },
        );
      }
      if (errors.length > 0) {
        throw new Error(
          `Notebook run is awaiting output with cell errors:\n${errors.join("\n")}`,
        );
      }
      return {
        id: runId,
        notebookId: input.notebookId,
        status: "awaiting-output",
        cellOrder: ordered.map((cell) => cell.id),
        outputs,
        waitingCellIds: [...waiting],
        errors,
      };
    }
    const now = new Date().toISOString();
    const run: NotebookRun = {
      id: uuidv7(),
      notebookId: input.notebookId,
      status: errors.length === 0 ? "completed" : "failed",
      startedAt: now,
      completedAt: now,
      cellOrder: ordered.map((cell) => cell.id),
      outputs,
      ...(errors.length > 0 ? { error: errors.join("\n") } : {}),
    };
    const recorded = await engine.notebooks.recordRun(run);
    if (!recorded.ok) throw new Error(recorded.error.message);
    if (input.runPlanId) {
      await updateNotebookRunPlanState(
        engine,
        input.notebookId,
        input.runPlanId,
        errors.length === 0 ? "completed" : "failed",
        {
          runId,
          outputs,
          ...(errors.length > 0 ? { error: errors.join("\n") } : {}),
        },
        {
          recordedRunId: run.id,
          status: run.status,
          completedAt: now,
          ...(run.error ? { error: run.error } : {}),
        },
      );
    }
    if (errors.length > 0) throw new Error(errors.join("\n"));
    return { ...run, id: runId, runId, recordedRunId: run.id };
  };
  registerJobHandler("run_notebook", async (payload) => {
    const input = payload as unknown as RunNotebookPayload;
    try {
      return await runNotebookHandler(payload);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      const generationPlanId = typeof input.generationPlan?.planId === "string"
        ? input.generationPlan.planId
        : undefined;
      if (typeof input.runId === "string") {
        await failQueuedNotebookCells(engine, input.notebookId, {
          cellIds: input.cellIds ?? [],
          runId: input.runId,
          error: message,
          ...(generationPlanId ? { generationPlanId } : {}),
          ...(input.runPlanId ? { runPlanId: input.runPlanId } : {}),
        }).catch(() => undefined);
      }
      throw cause;
    }
  });
}

export async function reconcileAwaitingNotebookOutputs(
  engine: Engine,
  bookId: string,
): Promise<number> {
  const activeJobs = engine.jobs.queue.list({
    states: ["queued", "running", "completing"],
    type: "await_notebook_output",
  });
  const failedJobs = engine.jobs.queue.list({
    states: ["failed", "aborted"],
    type: "await_notebook_output",
  });
  let enqueued = 0;
  for (const notebook of engine.notebooks.list()) {
    const execution = executionState(notebook);
    for (const [cellId, state] of Object.entries(execution)) {
      if (
        state.status !== "awaiting-output"
        || !state.runId
      ) {
        continue;
      }
      const stateRunId = state.runId;
      const cell = notebook.cells.find((candidate) => candidate.id === cellId);
      const providerArtifactId = state.providerArtifactId
        ?? state.outputArtifactId
        ?? cell?.outputArtifactId;
      if (!providerArtifactId) continue;
      const producerCellId = cell
        ? concurrentProducerIdForCell(cell)
        : null;
      const coveredByActive = activeJobs.some((job) =>
        awaitJobCoversExecution({
          payload: job.payload,
          notebookId: notebook.id,
          cellId,
          producerCellId,
          runId: stateRunId,
        }));
      if (coveredByActive) continue;
      const matchingFailed = failedJobs
        .filter((job) =>
          awaitJobCoversExecution({
            payload: job.payload,
            notebookId: notebook.id,
            cellId,
            producerCellId,
            runId: stateRunId,
          }))
        .sort((left, right) => right.id - left.id);
      const latestFailed = matchingFailed[0];
      const awaitProducerId = producerCellId ?? cellId;
      const awaitOutputCellId = cell && isImageVideoGenerationResult(cell)
        ? cellId
        : undefined;
      const interrupted = latestFailed?.state === "aborted"
        && latestFailed.error?.message === "Queue stopped";
      if (latestFailed && !interrupted) {
        const failure = engine.jobs.failures.read(providerArtifactId);
        const message = failure.ok && failure.value
          ? notebookProviderFailureMessage(engine, {
              notebookId: notebook.id, cellId: awaitProducerId, providerArtifactId,
            })
          : latestFailed.error?.message ?? `Notebook await ${latestFailed.state}`;
        await failAwaitingNotebookCell(
          engine,
          {
            type: "await_notebook_output",
            bookId,
            notebookId: notebook.id,
            cellId: awaitProducerId,
            providerArtifactId,
            runId: stateRunId,
            ...(awaitOutputCellId ? { outputCellId: awaitOutputCellId } : {}),
          },
          message,
        );
        continue;
      }
      const recovered = await recoverNotebookProviderTask(engine, providerArtifactId);
      if (!recovered) {
        const status = await engine.status.get(providerArtifactId);
        const failure = engine.jobs.failures.read(providerArtifactId);
        const active = engine.jobs.queue.list({
          artifactId: providerArtifactId, states: ["queued", "running", "completing"],
        });
        if (status.ok && status.value !== "ready" && failure.ok && !failure.value
          && active.length === 0) {
          const written = await engine.jobs.failures.write(providerArtifactId, {
            message: "Provider task could not be recovered after restart. No saved task ID or output is available.",
          });
          if (!written.ok) throw new Error(written.error.message);
        }
      }
      const runPlan = notebookRunPlanRecords(notebook).find((record) =>
        record.runId === stateRunId
        && (
          record.status === "queued"
          || record.status === "awaiting-output"
        ));
      const generationRecords = notebook.generationPlans ?? [];
      const generationRecord = generationRecords.find((candidate) =>
        (candidate.cellId === awaitProducerId || candidate.cellId === cellId)
        && (
          candidate.status === "queued"
          || candidate.status === "awaiting-output"
        )
        && (
          generationPlanClaimRunId(candidate.plan) === stateRunId
          || generationPlanClaimRunId(candidate.plan) === null
        ));
      const generationPlan = runPlan?.plan ?? generationRecord?.plan;
      await queue.enqueue(
        `reconcile-await-notebook-${stateRunId}-${awaitProducerId}-${
          awaitOutputCellId ?? cellId
        }-${Date.now()}`,
        {
          type: "await_notebook_output",
          bookId,
          notebookId: notebook.id,
          cellId: awaitProducerId,
          providerArtifactId,
          runId: stateRunId,
          ...(awaitOutputCellId ? { outputCellId: awaitOutputCellId } : {}),
          ...(typeof runPlan?.planId === "string"
            ? { runPlanId: runPlan.planId }
            : {}),
          ...(generationPlan ? { generationPlan } : {}),
          cellIds: [awaitProducerId],
          actor: "notebook-reconciler",
        },
      );
      enqueued += 1;
    }
  }
  return enqueued;
}

export async function reconcileGenerationMediaOutputs(
  engine: Engine,
): Promise<number> {
  let repaired = 0;
  for (const notebook of engine.notebooks.list()) {
    const normalized = ensureGenerationMediaOutputs(engine, notebook);
    if (normalized === notebook) continue;
    const result = await mutateNotebook(
      engine,
      notebook.id,
      "reconcile_generation_media_outputs",
      (current) => ensureGenerationMediaOutputs(engine, current),
    );
    if (!result.ok) throw new Error(result.error.message);
    repaired += 1;
  }
  return repaired;
}

async function notebookRunHasLiveWork(
  engine: Engine,
  document: NotebookDocument,
  runId: string,
  runPlanId?: string,
): Promise<boolean> {
  if (notebookRunPlanRecords(document).some((record) =>
    (record.runId === runId || record.planId === runPlanId)
    && record.status === "awaiting-output")) return true;
  const activeJobs = engine.jobs.queue.list({
    states: ["queued", "running", "completing"],
  });
  if (activeJobs.some((job) =>
    job.payload.notebookId === document.id
    && job.payload.runId === runId
    && (job.type === "run_notebook" || job.type === "await_notebook_output"))) {
    return true;
  }
  const pending = await engine.jobs.pending.findAll();
  if (!pending.ok) return true;
  const activeArtifactIds = new Set(pending.value.map((task) => task.artifactId));
  for (const job of activeJobs) {
    if (job.artifactId) activeArtifactIds.add(job.artifactId);
  }
  if (activeArtifactIds.size === 0) return false;
  const runArtifactIds = new Set<string>();
  for (const state of Object.values(executionState(document))) {
    if (state.runId !== runId) continue;
    if (state.providerArtifactId) runArtifactIds.add(state.providerArtifactId);
    if (state.outputArtifactId) runArtifactIds.add(state.outputArtifactId);
  }
  for (const cell of document.cells) {
    const generations = engine.generations.listForCell(document.id, cell.id);
    if (!generations.ok) return true;
    for (const generation of generations.value) {
      if (generation.runId !== runId) continue;
      if (generation.providerArtifactId) {
        runArtifactIds.add(generation.providerArtifactId);
      }
      if (generation.outputArtifactId) {
        runArtifactIds.add(generation.outputArtifactId);
      }
    }
  }
  return [...runArtifactIds].some((artifactId) =>
    activeArtifactIds.has(artifactId));
}

export async function reconcileQueuedNotebookCells(
  engine: Engine,
): Promise<number> {
  let terminalized = 0;
  for (const listed of engine.notebooks.list()) {
    for (const [cellId, listedState] of Object.entries(executionState(listed))) {
      if (listedState.status !== "queued" || !listedState.runId) continue;
      const read = engine.notebooks.read(listed.id);
      if (!read.ok) continue;
      const document = read.value;
      const state = executionState(document)[cellId];
      if (state?.status !== "queued" || state.runId !== listedState.runId) continue;
      const cell = document.cells.find((candidate) => candidate.id === cellId);
      const invocationResult = Boolean(cell && isImageVideoGenerationResult(cell));
      const producerCellId = cell
        ? concurrentProducerIdForCell(cell) ?? cell.id
        : cellId;
      const producer = document.cells.find((candidate) =>
        candidate.id === producerCellId) ?? cell;
      if (!cell || (!invocationResult && !notebookCellIsRunnable(cell))) continue;
      const terminalJobs = engine.jobs.queue.list({
        states: ["done", "failed", "aborted"],
        type: "run_notebook",
      });
      const matchingTerminal = terminalJobs
        .filter((job) => {
          if (
            job.payload.notebookId !== document.id
            || job.payload.runId !== state.runId
          ) return false;
          const cellIds = job.payload.cellIds;
          const jobOutputCellId = typeof job.payload.outputCellId === "string"
            ? job.payload.outputCellId
            : null;
          return !Array.isArray(cellIds)
            || cellIds.includes(cellId)
            || cellIds.includes(producerCellId)
            || jobOutputCellId === cellId;
        })
        .sort((left, right) => right.id - left.id);
      const terminalJob = matchingTerminal[0];
      if (terminalJob?.state === "done") continue;
      const claimedPlans = (document.generationPlans ?? []).filter((record) =>
        record.cellId === producerCellId
        && record.status === "queued"
        && generationPlanClaimRunId(record.plan) === state.runId
        && (
          !invocationResult
          || generationPlanClaimOutputCellId(record.plan) === cellId
          || generationPlanClaimOutputCellId(record.plan) === null
        ));
      if (
        !terminalJob
        && producer
        && notebookCellIsPaid(producer)
        && claimedPlans.length !== 1
      ) continue;
      const runPlanId = typeof terminalJob?.payload.runPlanId === "string"
        ? terminalJob.payload.runPlanId
        : undefined;
      if (await notebookRunHasLiveWork(
        engine,
        document,
        state.runId,
        runPlanId,
      )) continue;
      const latest = engine.notebooks.read(document.id);
      if (!latest.ok) continue;
      const latestState = executionState(latest.value)[cellId];
      if (latestState?.status !== "queued" || latestState.runId !== state.runId) {
        continue;
      }
      if (await notebookRunHasLiveWork(
        engine,
        latest.value,
        state.runId,
        runPlanId,
      )) continue;
      const message = terminalJob?.error?.message
        ?? (terminalJob
          ? `Notebook run ${terminalJob.state} before queued cell ${
              notebookGridTag(cell.slot)
            } started`
          : `Queued notebook run has no persisted job for ${
              notebookGridTag(cell.slot)
            }`);
      const plan = terminalJob?.payload.generationPlan;
      const terminalPlanId = plan
        && typeof plan === "object"
        && !Array.isArray(plan)
        && typeof (plan as Record<string, unknown>).planId === "string"
        ? (plan as Record<string, unknown>).planId as string
        : undefined;
      const generationPlanId = terminalPlanId ?? claimedPlans[0]?.planId;
      terminalized += await failQueuedNotebookCells(engine, document.id, {
        cellIds: [...new Set([cellId, producerCellId])],
        runId: state.runId,
        error: message,
        ...(generationPlanId ? { generationPlanId } : {}),
        ...(runPlanId ? { runPlanId } : {}),
        ...(terminalJob ? { allowLegacyUnboundGenerationPlan: true } : {}),
      });
    }
  }
  for (const listed of engine.notebooks.list()) {
    for (const listedPlan of notebookRunPlanRecords(listed)) {
      if (listedPlan.status !== "queued" || !listedPlan.runId) continue;
      const read = engine.notebooks.read(listed.id);
      if (!read.ok) continue;
      const document = read.value;
      const plan = notebookRunPlanRecords(document).find((candidate) =>
        candidate.planId === listedPlan.planId);
      if (
        plan?.status !== "queued"
        || plan.runId !== listedPlan.runId
      ) continue;
      const terminalJobs = engine.jobs.queue.list({
        states: ["done", "failed", "aborted"],
        type: "run_notebook",
      });
      const terminalJob = terminalJobs
        .filter((job) =>
          job.payload.notebookId === document.id
          && job.payload.runId === plan.runId)
        .sort((left, right) => right.id - left.id)[0];
      if (terminalJob?.state === "done") continue;
      if (await notebookRunHasLiveWork(
        engine,
        document,
        plan.runId,
        plan.planId,
      )) continue;
      const latest = engine.notebooks.read(document.id);
      if (!latest.ok) continue;
      const latestPlan = notebookRunPlanRecords(latest.value).find((candidate) =>
        candidate.planId === plan.planId);
      if (
        latestPlan?.status !== "queued"
        || latestPlan.runId !== plan.runId
      ) continue;
      if (await notebookRunHasLiveWork(
        engine,
        latest.value,
        plan.runId,
        plan.planId,
      )) continue;
      const message = terminalJob?.error?.message
        ?? (terminalJob
          ? `Notebook run ${terminalJob.state} before aggregate plan completed`
          : "Claimed aggregate notebook run has no persisted job");
      await failQueuedNotebookCells(engine, document.id, {
        cellIds: [],
        runId: plan.runId,
        runPlanId: plan.planId,
        error: message,
      });
      const reconciled = engine.notebooks.read(document.id);
      if (
        reconciled.ok
        && notebookRunPlanRecords(reconciled.value).some((candidate) =>
          candidate.planId === plan.planId && candidate.status === "failed")
      ) terminalized += 1;
    }
  }
  return terminalized;
}

export async function abortLeasedNotebookRunsOnStartup(
  engine: Engine,
): Promise<number> {
  const leased = engine.jobs.queue.list({
    states: ["running", "completing"],
    type: "run_notebook",
  });
  let aborted = 0;
  for (const job of leased) {
    if (await engine.jobs.queue.abort(
      job.id,
      "Server restarted before notebook run completed",
    )) aborted += 1;
  }
  return aborted;
}

export function topologicalOrder(notebook: NotebookDocument): NotebookCell[] {
  const cells = new Map(notebook.cells.map((cell) => [cell.id, cell]));
  const incoming = new Map(notebook.cells.map((cell) => [cell.id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const edge of notebook.edges) {
    if (!cells.has(edge.source) || !cells.has(edge.target)) {
      throw new Error(`Notebook edge references a missing cell: ${edge.id}`);
    }
    incoming.set(edge.target, (incoming.get(edge.target) ?? 0) + 1);
    const targets = outgoing.get(edge.source) ?? [];
    targets.push(edge.target);
    outgoing.set(edge.source, targets);
  }
  const ready = notebook.cells
    .filter((cell) => incoming.get(cell.id) === 0)
    .map((cell) => cell.id);
  const ordered: NotebookCell[] = [];
  while (ready.length > 0) {
    const id = ready.shift();
    if (!id) continue;
    const cell = cells.get(id);
    if (cell) ordered.push(cell);
    for (const target of outgoing.get(id) ?? []) {
      const count = (incoming.get(target) ?? 0) - 1;
      incoming.set(target, count);
      if (count === 0) ready.push(target);
    }
  }
  if (ordered.length !== notebook.cells.length) throw new Error("Notebook graph contains a cycle");
  return ordered;
}
