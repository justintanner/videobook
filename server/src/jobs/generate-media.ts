import { withHarLocalFailure } from "../har-capture.js";
import { generationHarEndpoint } from "../media/har-endpoint.js";
import { currentBookContext, withBookContext } from "../book-context.js";
import { isSeedanceEdit } from "../media/seedance-edit.js";
import type { Engine } from "videobook-engine";
import type { CostEstimate, CostHints } from "@apicity/cost";
import { withQuotedEstimate } from "../provider-usage.js";
import { registerJobHandler, type JobHandlerContext } from "../queue.js";
import { assertProviderPayload } from "../provider-prompt-transform.js";
import { requireApiKey } from "../api-key.js";
import { guardGoalSubmission } from "../goal-automation-guard.js";
import { isDubVideoModel } from "../dub-video.js";
import { referenceVideoDuration } from "../reference-video-duration.js";
import { resolveModel } from "../media/descriptor.js";
import { buildWireRequest, modeSendsNoDuration, type RefParams } from "../media/request.js";
import { applyPromptDialect } from "../media/prompt-dialects.js";
import { checkSeedanceEditSource, checkInsertVideoTiming, checkReframeVideoGeometry, checkRefDurations, resolveRefInput, uploadFieldRefs, uploadRefs, type ResolvedRefs } from "../media/refs.js";
import { kieTaskSourceCostHints } from "../media/kie-task-source.js";
import { resolveGenerationSource } from "../media/generation-source.js";
import { assertGoalLineageCurrent, generationReferenceSnapshot, type GoalGenerationLineage, type GoalGenerationOrigin } from "../goal-generation-provenance.js";
import { adapterFor } from "../media/adapters/index.js";
import { completeMediaGeneration } from "../media/complete.js";
import type { FieldRefs, MediaRefs, ResolvedModel } from "../media/types.js";

export type GenerateMediaJob = {
  type: "generate_media";
  model: string;
  runId?: string;
  generationId?: string;
  notebookId?: string;
  cellId?: string;
  bookId: string;
  assetId: string;
  assetDir: string;
  prompt?: string;
  refs: MediaRefs;
  fieldRefs?: FieldRefs;
  refParams?: RefParams;
  options: Record<string, unknown>;
  mode?: string;
  replaceAudioWith?: string;
  transcribe?: false;
  skipDownstreamJobs?: boolean;
  skipAssetTagging?: boolean;
  noProviderRetry?: boolean;
  trendingRemake?: boolean;
  goalOrigin?: GoalGenerationOrigin;
  quotedEstimate?: CostEstimate;
};

function storedPayload(model: ResolvedModel, request: Record<string, unknown>): Record<string, unknown> {
  return model.provider === "fal" ? { endpoint_id: model.apiId, input: request } : request;
}

async function replaceAudioMeta(engine: Engine, ref: string | undefined): Promise<Record<string, unknown>> {
  if (!ref) return {};
  const input = await resolveRefInput(engine, "audio", ref);
  return { replaceAudioWith: { assetId: input.assetId, filename: input.filename } };
}

async function sourceAudioSeconds(engine: Engine, assetIds: readonly string[]): Promise<number | undefined> {
  for (const assetId of assetIds) {
    const metadata = await engine.metadata.artifacts.read<{ duration?: unknown }>(assetId, "original");
    const seconds = metadata.ok ? metadata.value.duration : undefined;
    if (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0) return seconds;
  }
  return undefined;
}

export async function generationSourceCostHints(engine: Engine, refs: ResolvedRefs, job: Pick<GenerateMediaJob, "model" | "mode"> & Partial<Pick<GenerateMediaJob, "options">>): Promise<CostHints> {
  const draftHints = await kieTaskSourceCostHints(engine, job.model, job.options ?? {});
  if (Object.keys(draftHints).length > 0) return draftHints;
  const model = resolveModel(job.model);
  if (model.entry.outputLength === "audio") {
    const seconds = await sourceAudioSeconds(engine, refs.sourceAudioIds);
    return seconds === undefined ? {} : { durationSeconds: seconds };
  }
  const videoSeconds = await referenceVideoDuration(engine, refs.sourceVideoIds, { probeMissing: isDubVideoModel(model.id) });
  if (videoSeconds !== undefined) {
    const followsVideo = model.entry.outputLength === "video" || isSeedanceEdit(job.model, job.mode) || modeSendsNoDuration(model, refs.urls, job.mode);
    return { inputDurationSeconds: videoSeconds, ...(followsVideo ? { durationSeconds: videoSeconds } : {}) };
  }
  if (model.provider !== "fal") return {};
  const seconds = await sourceAudioSeconds(engine, refs.sourceAudioIds);
  return seconds === undefined ? {} : { inputDurationSeconds: seconds };
}

function generationMeta(job: GenerateMediaJob, model: ResolvedModel, refs: ResolvedRefs): Record<string, unknown> {
  return {
    model: model.id,
    runId: job.runId,
    attemptId: job.generationId ?? job.assetId,
    media: model.media,
    ...(job.trendingRemake ? { trendingRemake: true } : {}),
    prompt: job.prompt ?? "",
    sourceImageIds: refs.sourceImageIds,
    sourceVideoIds: refs.sourceVideoIds,
    sourceAudioIds: refs.sourceAudioIds,
    ...(job.transcribe === false ? { transcribe: false } : {}),
    ...(job.skipDownstreamJobs ? { skipDownstreamJobs: true } : {}),
    ...(job.skipAssetTagging ? { skipAssetTagging: true } : {}),
  };
}

async function generateMedia(engine: Engine, job: GenerateMediaJob, ctx: JobHandlerContext): Promise<Record<string, unknown>> {
  const model = resolveModel(job.model);
  const adapter = adapterFor(model);
  requireApiKey(adapter.envKey);
  await engine.metadata.artifacts.write(job.assetId, "generation-request", job);
  const lineageRefs = { ...job.refs, ...Object.fromEntries(Object.entries(job.fieldRefs ?? {}).map(([field, ids]) => [`field:${field}`, ids])) };
  const lineage: GoalGenerationLineage | null = job.goalOrigin ? { version: 1, origin: job.goalOrigin, references: await generationReferenceSnapshot(engine, lineageRefs) } : null;
  if (lineage) {
    const written = await engine.metadata.artifacts.write(job.assetId, "goal-generation-lineage", lineage);
    if (!written.ok) throw new Error(written.error.message);
    await assertGoalLineageCurrent(engine, lineage);
  }
  const fieldIds = Object.values(job.fieldRefs ?? {}).flatMap((ids) => ids ?? []);
  const prompt = job.prompt === undefined ? undefined : applyPromptDialect(model.entry.dialect, job.prompt, job.refs, fieldIds);
  const sourceError = (await checkInsertVideoTiming(engine, model, job.refs, job.options))
    ?? (await checkReframeVideoGeometry(engine, model, job.refs, job.options))
    ?? (await checkSeedanceEditSource(engine, model, job.refs, job.mode))
    ?? await checkRefDurations(engine, model, job.refs, job.fieldRefs);
  if (sourceError) throw new Error(sourceError);
  const source = await resolveGenerationSource(engine, model, job.refs, job.options);
  if (!source.ok) throw new Error(source.error);
  await guardGoalSubmission(engine, job, false);
  const uploaded = await uploadRefs(engine, adapter, model, source.refs, ctx.signal);
  const fieldUrls = await uploadFieldRefs(engine, adapter, model, job.fieldRefs ?? {}, uploaded, ctx.signal);
  if (lineage) await assertGoalLineageCurrent(engine, lineage);
  ctx.signal.throwIfAborted();
  const refs = { ...uploaded, sourceVideoIds: [...source.sourceVideoIds, ...uploaded.sourceVideoIds] };
  const built = buildWireRequest(model, { prompt, refUrls: refs.urls, fieldUrls, ...(job.refParams ? { refParams: job.refParams } : {}), options: { ...job.options, ...source.options }, mode: job.mode });
  if (!built.ok) throw new Error(built.error);
  if (job.trendingRemake) {
    const urls = built.request.reference_video_urls;
    if (!Array.isArray(urls) || typeof urls[0] !== "string") throw new Error("Missing remake video reference");
    const reference = new URL(urls[0]);
    reference.hash = job.assetId;
    built.request.reference_video_urls = [reference.href];
  }
  assertProviderPayload(built.request, { toolName: model.id, wire: true });
  const stored = await engine.metadata.artifacts.write(job.assetId, "generation-payload", storedPayload(model, built.request));
  if (!stored.ok && job.trendingRemake) throw new Error(stored.error.message);
  const meta = { ...generationMeta(job, model, refs), ...(await replaceAudioMeta(engine, job.replaceAudioWith)) };
  const costHints = { ...await generationSourceCostHints(engine, refs, job), ...source.costHints };
  await guardGoalSubmission(engine, job, true);
  ctx.signal.throwIfAborted();
  const submit = () => adapter.submit(built.request, {
    engine,
    ctx,
    model,
    bookId: job.bookId,
    assetId: job.assetId,
    assetDir: job.assetDir,
    meta,
    costHints,
    ...(job.noProviderRetry || job.goalOrigin?.creativeRetries === 0 ? { creativeRetries: 0 } : {}),
  });
  const result = job.quotedEstimate
    ? await withQuotedEstimate(job.quotedEstimate, submit)
    : await submit();
  if (result.kind === "done") {
    await completeMediaGeneration({ engine, assetId: job.assetId, assetDir: job.assetDir, bookId: job.bookId, meta, outputs: result.outputs, signal: ctx.signal });
  }
  return { success: true, model: model.id, taskId: result.taskId, status: result.kind };
}

export async function runGenerateMedia(engine: Engine, job: GenerateMediaJob, ctx: JobHandlerContext): Promise<Record<string, unknown>> {
  const parent = currentBookContext();
  const runId = job.runId ?? parent?.runId;
  const notebookId = job.notebookId ?? parent?.notebookId;
  const cellId = job.cellId ?? parent?.cellId;
  return withBookContext({
    bookId: job.bookId, engine, operation: "generate_media", artifactId: job.assetId,
    attemptId: job.generationId ?? job.assetId, model: job.model,
    ...(runId ? { runId } : {}),
    ...(notebookId ? { notebookId } : {}),
    ...(cellId ? { cellId } : {}),
    ...(parent?.jobId ? { jobId: parent.jobId } : {}),
  }, () => withHarLocalFailure({ provider: resolveModel(job.model).provider, endpoint: generationHarEndpoint(resolveModel(job.model), job.refs), input: job }, () => generateMedia(engine, job, ctx)));
}

export function registerGenerateMediaJob(engine: Engine): void {
  registerJobHandler("generate_media", (payload, ctx) => runGenerateMedia(engine, payload as GenerateMediaJob, ctx));
}
