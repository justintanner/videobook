import type { Engine, Job } from "videobook-engine";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { failedDownloadForArtifact } from "../download-recovery.js";
import { withMediaOutputLock } from "../media-output-path.js";
import { queue } from "../queue.js";
import { toolError } from "./_shared.js";
import type { ToolDef, ToolResult } from "./tool-def.js";

interface RetrySource {
  job: Job | null;
  type: string;
  payload: Record<string, unknown>;
  artifactId: string | null;
}

interface RetryRequest {
  source: RetrySource;
  retryId: string;
  useChromeProfile: boolean;
}

function json(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function isRetryable(job: Job): boolean {
  return job.state === "failed" || job.state === "aborted";
}

function isActive(job: Job): boolean {
  return job.state === "queued" || job.state === "running" || job.state === "completing";
}

function jobSource(job: Job): RetrySource {
  return { job, type: job.type, payload: job.payload, artifactId: job.artifactId };
}

function sourceForJob(engine: Engine, jobId: number): RetrySource | string {
  const job = engine.jobs.queue.get(jobId);
  if (!job) return `Job ${jobId} was not found`;
  if (!isRetryable(job)) return `Job ${jobId} is ${job.state}, not retryable`;
  return jobSource(job);
}

async function generationRequestSource(engine: Engine, assetId: string): Promise<RetrySource | string> {
  const request = await engine.metadata.artifacts.read<Record<string, unknown>>(assetId, "generation-request");
  if (!request.ok || request.value === null) {
    return `No failed job or generation-request metadata found for ${assetId}; regenerate it instead`;
  }
  const payload = request.value;
  const type = typeof payload.type === "string" ? payload.type : "";
  if (type !== "generate_media") {
    return `Stored generation-request for ${assetId} is not a replayable generation (type: ${type || "unknown"}); regenerate it with generate_image, generate_video or generate_audio`;
  }
  const embeddedId = typeof payload.assetId === "string" ? payload.assetId : null;
  if (embeddedId !== assetId) {
    return `generation-request payload targets a different asset (${embeddedId ?? "none"}) than ${assetId}`;
  }
  return { job: null, type, payload, artifactId: assetId };
}

async function sourceForAsset(engine: Engine, assetId: string): Promise<RetrySource | string> {
  const artifact = engine.artifacts.get(assetId);
  if (!artifact.ok) return artifact.error.message;
  const [latest] = engine.jobs.queue.list({ artifactId: assetId, limit: 1 });
  if (latest && isRetryable(latest)) return jobSource(latest);
  if (latest && isActive(latest)) return `${assetId} already has job ${latest.id} ${latest.state}; wait for it to finish`;
  const failed = engine.jobs.failures.read(assetId);
  if (!failed.ok || failed.value === null) return `${assetId} has no failed job or generation to retry`;
  return generationRequestSource(engine, assetId);
}

async function retrySource(engine: Engine, args: Record<string, unknown>): Promise<RetrySource | string> {
  const hasJob = typeof args.job_id === "number";
  const hasAsset = typeof args.asset_id === "string";
  if (hasJob === hasAsset) return "Pass exactly one of job_id or asset_id";
  if (hasJob) return sourceForJob(engine, Number(args.job_id));
  return sourceForAsset(engine, String(args.asset_id).replace(/^@/, ""));
}

function activeProviderTask(engine: Engine, artifactId: string | null): string | null {
  if (!artifactId) return null;
  const pending = engine.jobs.pending.read(artifactId);
  return pending.ok && pending.value ? pending.value.taskId : null;
}

async function clearArtifactFailure(engine: Engine, artifactId: string | null): Promise<void> {
  if (!artifactId) return;
  const cleared = await engine.jobs.failures.clear(artifactId);
  if (!cleared.ok) throw new Error(`Failed to clear error for ${artifactId}: ${cleared.error.message}`);
}

async function enqueueRetry(engine: Engine, request: RetryRequest): Promise<void> {
  const { source, retryId, useChromeProfile } = request;
  await clearArtifactFailure(engine, source.artifactId);
  await queue.enqueue(retryId, {
    ...source.payload,
    ...(source.type === "download_video" ? { useChromeProfile } : {}),
    type: source.type,
    bookId: engine.book.get().bookId,
  });
}

async function enqueueDownloadRetry(engine: Engine, request: RetryRequest, job: Job, artifactId: string): Promise<void> {
  const artifact = engine.artifacts.get(artifactId);
  if (!artifact.ok) throw new Error(artifact.error.message);
  await withMediaOutputLock(engine, artifact.value.path, undefined, async () => {
    const download = failedDownloadForArtifact(engine, artifact.value.artifactId);
    if (download?.jobId !== job.id) {
      throw new Error("This download has changed. Refresh the cell before retrying.");
    }
    if (request.useChromeProfile && !download.chromeRetryAvailable) {
      throw new Error("Retry with Chrome requires a TikTok URL and a configured Chrome profile.");
    }
    await enqueueRetry(engine, request);
  });
}

function dispatchRetry(engine: Engine, request: RetryRequest): Promise<void> {
  const { job, type, artifactId } = request.source;
  if (job && type === "download_video" && artifactId) return enqueueDownloadRetry(engine, request, job, artifactId);
  return enqueueRetry(engine, request);
}

function retryResult(request: RetryRequest): Record<string, unknown> {
  const { job, artifactId } = request.source;
  return {
    status: "enqueued",
    retry_job_id: request.retryId,
    ...(job ? { source_job_id: job.id } : {}),
    ...(artifactId ? { asset_id: artifactId } : {}),
  };
}

export function retryJobDef(engine: Engine): ToolDef {
  return {
    name: "retry_job",
    description: "Re-enqueue a failed or cancelled job with its original payload, clearing its asset's error first. Pass job_id, or asset_id to retry that asset's latest job when it failed, or to replay the asset's failed generation request when its submitting job had finished.",
    scope: "book",
    schema: {
      book_id: z.string().uuid(),
      job_id: z.number().int().positive().optional().describe("Numeric id of the failed job; pass this or asset_id"),
      asset_id: z.string().min(1).optional().describe("Asset whose failed job or failed generation to retry; pass this or job_id"),
      use_chrome_profile: z.boolean().optional().describe("Use the server's configured Chrome profile for this TikTok download retry"),
    },
    handler: async (args) => {
      const source = await retrySource(engine, args);
      if (typeof source === "string") return toolError(source);
      const useChromeProfile = args.use_chrome_profile === true;
      if (useChromeProfile && (source.type !== "download_video" || !source.artifactId)) {
        return toolError("Retry with Chrome is available for TikTok downloads only.");
      }
      const activeTask = activeProviderTask(engine, source.artifactId);
      if (activeTask) {
        return toolError(`${source.artifactId} already has an active provider task in progress (task ${activeTask}); wait for it, or cancel it with cancel_job asset_id and expected_task_id`);
      }
      const request: RetryRequest = { source, retryId: `retry-${source.type}-${uuidv7()}`, useChromeProfile };
      try {
        await dispatchRetry(engine, request);
      } catch (error) {
        return toolError(error instanceof Error ? error.message : String(error));
      }
      return json(retryResult(request));
    },
  };
}
