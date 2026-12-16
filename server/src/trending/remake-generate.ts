import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine } from "videobook-engine";
import { probeVideo } from "../ffmpeg.js";
import { probeImage } from "../image.js";
import { withLocalLease } from "../jobs/_lease.js";
import { runGenerateMedia, type GenerateMediaJob } from "../jobs/generate-media.js";
import { deriveImageVariants } from "../jobs/process-image.js";
import { processVideoFiles } from "../jobs/process-video.js";
import type { ProviderOutput } from "../media/adapters/types.js";
import type { JobHandlerContext, LeaseToken } from "../queue.js";
import {
  audioProvenanceFields,
  clearStaleAudioArtifacts,
  parseTrendingRemakeAudioRecord,
  primaryVideoFilePath,
  replaceTakeAudioWithSource,
} from "./remake-audio.js";
import { waitForRemakeKieOutput } from "./remake-kie.js";
import { remakeModelOptions, type RemakeModel } from "./remake-models.js";
import type { TrendingRemakeAudioRecord } from "./types.js";

const RECEIPT = "trending-remake-completed";
const DOWNLOAD_TIMEOUT_MS = 120_000;
const FINAL_NAME = "final.mp4";

interface StepTarget {
  engine: Engine;
  bookId: string;
  notebookId: string;
  generatorCellId: string;
  artifactId: string;
  prompt: string;
  model: RemakeModel;
  signal: AbortSignal;
}

export interface FrameStep extends StepTarget {
  firstFrameArtifactId: string;
  characterArtifactId: string;
}

export interface EditStep extends StepTarget {
  workingArtifactId: string;
  frameArtifactId: string;
  audioArtifactId: string;
  durationSeconds: number;
}

function inlineContext(signal: AbortSignal): JobHandlerContext {
  let lease: LeaseToken | null = null;
  return {
    jobId: 0,
    signal,
    setLease(token: LeaseToken) {
      lease = token;
    },
    getOwnerId(): string {
      if (lease?.kind === "owner") return lease.ownerId;
      throw new Error("No active owner lease");
    },
    markAssetFailureHandled() {},
  };
}

async function outputBytes(output: ProviderOutput, signal: AbortSignal): Promise<{ bytes: Buffer; extension: string | null }> {
  if ("bytes" in output) return { bytes: output.bytes, extension: output.extension };
  const response = await fetch(output.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Remake output download failed: ${response.status} ${response.statusText}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) throw new Error("Remake output download was empty");
  return { bytes, extension: response.headers.get("content-type")?.split(";")[0]?.split("/")[1]?.trim() ?? null };
}

function imageExtension(extension: string | null): string {
  if (extension === "jpeg" || extension === "jpg") return ".jpg";
  if (extension === "webp") return ".webp";
  return ".png";
}

async function writeReceipt(engine: Engine, artifactId: string, taskId: string, audio?: TrendingRemakeAudioRecord): Promise<void> {
  const written = await engine.metadata.artifacts.write(artifactId, RECEIPT, { taskId, ...(audio ? { audio } : {}) });
  if (!written.ok) throw new Error(written.error.message);
}

export async function readStepReceipt(engine: Engine, artifactId: string): Promise<{ audio: TrendingRemakeAudioRecord | null } | null> {
  const receipt = await engine.metadata.artifacts.read<{ taskId?: unknown; audio?: unknown }>(artifactId, RECEIPT);
  if (!receipt.ok || typeof receipt.value?.taskId !== "string") return null;
  return { audio: parseTrendingRemakeAudioRecord(receipt.value.audio) };
}

async function saveFrame(step: FrameStep, taskId: string, output: ProviderOutput): Promise<void> {
  const { engine, bookId, artifactId, signal } = step;
  const downloaded = await outputBytes(output, signal);
  const dimensions = await probeImage(downloaded.bytes).catch(() => ({ width: 0, height: 0 }));
  if (dimensions.width <= 0 || dimensions.height <= 0) throw new Error(`${step.model.name} returned an unreadable image`);
  const extension = imageExtension(downloaded.extension);
  const written = await engine.files.write(artifactId, `original${extension}`, downloaded.bytes);
  if (!written.ok) throw new Error(written.error.message);
  await deriveImageVariants(engine, {
    assetId: artifactId,
    bookId,
    extension,
    provenance: {
      model: step.model.model,
      prompt: step.prompt,
      source_images: [step.firstFrameArtifactId, step.characterArtifactId],
      generated_at: new Date().toISOString(),
    },
    skipDownstreamJobs: true,
  });
  await writeReceipt(engine, artifactId, taskId);
}

async function replaceSoundtrack(step: EditStep, bytes: Buffer, scratch: string): Promise<TrendingRemakeAudioRecord> {
  const sourceWindowPath = await primaryVideoFilePath(step.engine, step.audioArtifactId);
  if (!sourceWindowPath) throw new Error(`Remake source audio video missing for ${step.audioArtifactId}`);
  const providerPath = join(scratch, "provider.mp4");
  await writeFile(providerPath, bytes);
  const probe = await probeVideo(providerPath, { signal: step.signal });
  if (!probe.videoCodec || probe.width <= 0 || probe.height <= 0 || probe.duration <= 0) {
    throw new Error(`${step.model.name} returned an unplayable video`);
  }
  const replaced = await replaceTakeAudioWithSource({
    takeVideoPath: providerPath,
    sourceWindowPath,
    outputPath: join(scratch, FINAL_NAME),
    signal: step.signal,
  });
  return {
    source: "source-window",
    sourceArtifactId: step.audioArtifactId,
    hasAudio: replaced.hasAudio,
    fit: replaced.fit,
    takeDurationSeconds: replaced.takeDurationSeconds,
    sourceAudioDurationSeconds: replaced.sourceAudioDurationSeconds,
    replacedAt: new Date().toISOString(),
  };
}

async function writeEditVideo(step: EditStep, bytes: Buffer): Promise<TrendingRemakeAudioRecord> {
  const scratch = await mkdtemp(join(tmpdir(), "videobook-remake-edit-"));
  try {
    const audio = await replaceSoundtrack(step, bytes, scratch);
    step.signal.throwIfAborted();
    const written = await step.engine.files.writeFromPath(step.artifactId, "original.mp4", join(scratch, FINAL_NAME));
    if (!written.ok) throw new Error(written.error.message);
    return audio;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function saveEdit(step: EditStep, taskId: string, output: ProviderOutput): Promise<TrendingRemakeAudioRecord> {
  const { engine, bookId, artifactId, signal } = step;
  const downloaded = await outputBytes(output, signal);
  const audio = await writeEditVideo(step, downloaded.bytes);
  await clearStaleAudioArtifacts(engine, artifactId);
  const manifest = await engine.files.manifest(artifactId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  await processVideoFiles(engine, {
    type: "process_video",
    videoPath: join(manifest.value.path, "original.mp4"),
    assetId: artifactId,
    assetDir: manifest.value.path,
    bookId,
    provenance: {
      model: step.model.model,
      prompt: step.prompt,
      source_videos: [step.workingArtifactId],
      source_images: [step.frameArtifactId],
      ...audioProvenanceFields(audio),
      generated_at: new Date().toISOString(),
      transcribe: false,
    },
    skipDownstreamJobs: true,
    skipAssetTagging: true,
  }, signal);
  await writeReceipt(engine, artifactId, taskId, audio);
  return audio;
}

type SaveOutput = (taskId: string, output: ProviderOutput) => Promise<void>;

function pendingKieTask(step: StepTarget): string | null {
  if (step.model.provider !== "kie") return null;
  const pending = step.engine.jobs.pending.read(step.artifactId);
  return pending.ok && pending.value?.meta.trendingRemake === true ? pending.value.taskId : null;
}

async function finishKieTask(step: StepTarget, taskId: string, save: SaveOutput): Promise<void> {
  try {
    await save(taskId, await waitForRemakeKieOutput(taskId, step.model.name, step.signal));
  } catch (error) {
    if (!step.signal.aborted) await step.engine.jobs.pending.delete(step.artifactId, taskId);
    throw error;
  }
  await step.engine.jobs.pending.delete(step.artifactId, taskId);
}

async function submitStep(
  step: StepTarget,
  job: Omit<GenerateMediaJob, "type" | "notebookId" | "cellId" | "bookId" | "assetId" | "assetDir" | "prompt">,
  save: SaveOutput,
): Promise<Record<string, unknown>> {
  const artifact = step.engine.artifacts.get(step.artifactId);
  if (!artifact.ok) throw new Error(artifact.error.message);
  const cleared = await step.engine.jobs.failures.clear(step.artifactId);
  if (!cleared.ok) throw new Error(cleared.error.message);
  const ctx = inlineContext(step.signal);
  return withLocalLease(step.engine, step.artifactId, ctx, "generate", () => runGenerateMedia(step.engine, {
    ...job,
    type: "generate_media",
    notebookId: step.notebookId,
    cellId: step.generatorCellId,
    bookId: step.bookId,
    assetId: step.artifactId,
    assetDir: artifact.value.path,
    prompt: step.prompt,
    transcribe: false,
    skipDownstreamJobs: true,
    skipAssetTagging: true,
    noProviderRetry: true,
    trendingRemake: true,
  }, ctx, save));
}

async function runStep(
  step: StepTarget,
  job: Omit<GenerateMediaJob, "type" | "notebookId" | "cellId" | "bookId" | "assetId" | "assetDir" | "prompt">,
  save: SaveOutput,
): Promise<void> {
  const resumed = pendingKieTask(step);
  if (resumed) return finishKieTask(step, resumed, save);
  const result = await submitStep(step, job, save);
  if (result.status === "pending") await finishKieTask(step, String(result.taskId), save);
}

export async function generateRemakeFrame(step: FrameStep): Promise<void> {
  await runStep(step, {
    model: step.model.model,
    refs: { image: [step.firstFrameArtifactId, step.characterArtifactId] },
    options: remakeModelOptions(step.model, 0),
  }, (taskId, output) => saveFrame(step, taskId, output));
}

export async function generateRemakeEdit(step: EditStep): Promise<TrendingRemakeAudioRecord> {
  let audio: TrendingRemakeAudioRecord | undefined;
  await runStep(step, {
    model: step.model.model,
    ...(step.model.mode ? { mode: step.model.mode } : {}),
    refs: { video: [step.workingArtifactId], image: [step.frameArtifactId] },
    options: remakeModelOptions(step.model, step.durationSeconds),
  }, async (taskId, output) => {
    audio = await saveEdit(step, taskId, output);
  });
  if (!audio) throw new Error(`${step.model.name} finished without a saved video`);
  return audio;
}
