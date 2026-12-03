import type { Engine } from "videobook-engine";
import { basename, dirname, extname, join } from "node:path";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile as fsReadFile,
  rename,
  rm,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { enqueueAssetTagging } from "./tag-asset.js";
import { isDubVideoModel } from "../dub-video.js";
import { logger } from "../logger.js";
import { registerJobHandler, queue } from "../queue.js";
import { withLocalLease } from "./_lease.js";
import { enqueueLazyAnalysisIfSlotted } from "../lazy-render.js";
import {
  probeVideo,
  runFfmpeg,
  extractMp3,
  extractWaveform,
  isThumbnailBlank,
  H264_MEDIUM,
  AUDIO_OPTS,
  type ProbeResult,
} from "../ffmpeg.js";
import { formatTimestamp, generateTimestamps } from "../frame-utils.js";
import { getApiKey } from "../api-key.js";
import { withTransientStorageRetry } from "./_storage-retry.js";
import {
  videoProxyMetadata,
  videoProxyValidationError,
} from "../video-proxy.js";
import { fileObjectHash } from "../analysis-sidecars.js";
import {
  DEFAULT_TRANSCRIPT_OPTIONS,
  declinesTranscription,
  elevenLabsTranscriptKey,
  openAiTranscriptKey,
} from "../transcript-components.js";

type ProcessVideoPayload = {
  type: "process_video";
  videoPath: string;
  assetId: string;
  assetDir: string;
  bookId: string;
  provenance: Record<string, unknown>;
  force?: boolean;
  skipDownstreamJobs?: boolean;
  skipAssetTagging?: boolean;
  preserveAudioArtifacts?: boolean;
  reviveVisualAnalysis?: boolean;
};

type ProcessVideoResult = {
  success: true;
  width: number;
  height: number;
  duration: number;
  frame_count: number;
};

export type PlanVideoTranscriptJobsInput = {
  skipDownstreamJobs: boolean;
  hasAudio: boolean;
  assetId: string;
  assetDir: string;
  bookId: string;
  videoFilename: string;
  identity: string;
  audioHash: string | null;
  hasOpenAiKey: boolean;
  hasElevenLabsKey: boolean;
};

type OpenAiVideoTranscriptPayload = {
  type: "transcribe_video_audio";
  videoPath: string;
  assetId: string;
  assetDir: string;
  bookId: string;
  sourceFilename: "original.mp3";
  mediaRevision: string;
  componentKey?: string;
};

type ElevenLabsVideoTranscriptPayload = {
  type: "transcribe";
  audioPath: string;
  audioFilename: "original.mp3";
  tagAudioEvents: true;
  diarize: true;
  assetId: string;
  assetDir: string;
  bookId: string;
  componentKey?: string;
};

type VideoTranscriptJobPlan =
  | { jobId: string; payload: OpenAiVideoTranscriptPayload }
  | { jobId: string; payload: ElevenLabsVideoTranscriptPayload };

export function shouldEnqueueAutomaticTagging(payload: Pick<ProcessVideoPayload, "skipAssetTagging" | "provenance">): boolean {
  if (payload.skipAssetTagging) return false;
  const research = payload.provenance?.research as { downstream?: { analyze?: boolean } } | undefined;
  if (research?.downstream?.analyze === false) return false;
  return true;
}

export function planVideoTranscriptJobs(
  input: PlanVideoTranscriptJobsInput,
): VideoTranscriptJobPlan[] {
  if (input.skipDownstreamJobs || !input.hasAudio) return [];

  const jobs: VideoTranscriptJobPlan[] = [];
  if (input.hasOpenAiKey) {
    jobs.push({
      jobId: `transcribe-openai-${input.assetId}-${input.identity}`,
      payload: {
        type: "transcribe_video_audio",
        videoPath: join(input.assetDir, input.videoFilename),
        assetId: input.assetId,
        assetDir: input.assetDir,
        bookId: input.bookId,
        sourceFilename: "original.mp3",
        mediaRevision: input.identity,
        ...(input.audioHash ? { componentKey: openAiTranscriptKey(input.audioHash) } : {}),
      },
    });
  }
  if (input.hasElevenLabsKey) {
    jobs.push({
      jobId: `transcribe-elevenlabs-${input.assetId}-${input.identity}`,
      payload: {
        type: "transcribe",
        audioPath: join(input.assetDir, "original.mp3"),
        audioFilename: "original.mp3",
        tagAudioEvents: true,
        diarize: true,
        assetId: input.assetId,
        assetDir: input.assetDir,
        bookId: input.bookId,
        ...(input.audioHash ? { componentKey: elevenLabsTranscriptKey(input.audioHash, DEFAULT_TRANSCRIPT_OPTIONS) } : {}),
      },
    });
  }
  return jobs;
}

async function enqueueVideoTranscriptJobs(
  jobs: readonly VideoTranscriptJobPlan[],
): Promise<void> {
  for (const job of jobs) {
    try {
      await queue.enqueue(job.jobId, job.payload as unknown as Record<string, unknown>);
    } catch (err) {
      logger.warn("process-video-enqueue-failed", { jobType: job.payload.type, error: err });
    }
  }
}

async function videoTranscriptIdentity(
  engine: Engine,
  assetId: string,
  videoFilename: string,
): Promise<string> {
  const manifest = await engine.files.manifest(assetId);
  if (!manifest.ok) return String(Date.now());
  const file = manifest.value.files.find((entry) => entry.name === videoFilename)
    ?? manifest.value.files.find((entry) => entry.name === "original.mp4")
    ?? manifest.value.files.find((entry) => entry.name === "original.mp3");
  return file?.objectHash ?? String(Date.now());
}

// Write a derived binary file, skipping the write when the bytes are unchanged.
//
// The engine commits each write scoped to that file's path. A scoped
// `git commit -- <path>` with no diff exits non-zero ("nothing to commit" on
// stdout, empty stderr) whenever the rest of the tree is dirty — which it is
// on a force re-process, since we just deleted original.jpg + frames. Audio is
// stream-copied during watermarking, so re-extracting original.mp3 yields bytes
// identical to the already-committed file; the scoped commit then finds nothing
// and the engine surfaces a bare "Failed to commit file write:". Skipping the
// no-op write lets idempotent re-processing succeed. Mirrors
// writePlanFileIfChanged in plan-notebook.ts.
async function writeBinaryIfChanged(
  engine: Engine,
  assetId: string,
  filename: string,
  data: Buffer,
): Promise<void> {
  const existing = await engine.files.read(assetId, filename);
  if (existing.ok && existing.value.equals(data)) return;
  const written = await engine.files.write(assetId, filename, data);
  if (!written.ok) {
    throw new Error(`writeFile ${filename} failed for ${assetId}: ${written.error.message}`);
  }
}

export async function registerMediaStreams(
  engine: Engine,
  assetId: string,
  sourcePath: string,
  probe: ProbeResult,
): Promise<void> {
  const manifest = await engine.files.manifest(assetId);
  if (!manifest.ok) {
    throw new Error(`Failed to read media manifest for ${assetId}: ${manifest.error.message}`);
  }
  const objectHash = manifest.value.files.find((file) => file.name === sourcePath)?.objectHash;
  if (!objectHash) throw new Error(`Media source is missing from the manifest: ${sourcePath}`);
  for (const stream of [probe.videoStream, probe.audioStream]) {
    if (!stream) continue;
    const registered = await engine.streams.register({
      artifactId: assetId,
      sourcePath,
      objectHash,
      streamIndex: stream.index,
      kind: stream.video ? "video" : "audio",
      timeBase: stream.timeBase,
      durationTicks: stream.durationTicks,
      codec: stream.codec,
      ...(stream.video ? { video: stream.video } : {}),
      ...(stream.audio ? { audio: stream.audio } : {}),
    });
    if (!registered.ok) {
      throw new Error(`Failed to register media stream for ${assetId}: ${registered.error.message}`);
    }
  }
}

async function snapshotAssetFile(
  engine: Engine,
  assetId: string,
  filename: string,
  targetPath: string,
): Promise<boolean> {
  const manifest = await engine.files.manifest(assetId);
  if (!manifest.ok) {
    throw new Error(`Failed to read media manifest for ${assetId}: ${manifest.error.message}`);
  }
  if (!manifest.value.files.some((file) => file.name === filename)) return false;
  const snapshot = await engine.files.readAtRevision(
    manifest.value.artifactId,
    filename,
    engine.head,
  );
  if (!snapshot.ok) {
    throw new Error(`Failed to read immutable ${filename} for ${assetId}: ${snapshot.error.message}`);
  }
  await fsWriteFile(targetPath, snapshot.value);
  return true;
}

async function persistProxyMetadata(
  engine: Engine,
  assetId: string,
  sourceFilename: string,
  proxy: ProbeResult,
): Promise<void> {
  const manifest = await engine.files.manifest(assetId);
  if (!manifest.ok) {
    throw new Error(`Failed to read media manifest for ${assetId}: ${manifest.error.message}`);
  }
  const sourceFile = manifest.value.files.find((file) => file.name === sourceFilename);
  const proxyFile = manifest.value.files.find((file) => file.name === "proxy.mp4");
  if (!sourceFile || !proxyFile) {
    throw new Error(`Failed to record video proxy metadata for ${assetId}`);
  }
  const written = await engine.metadata.artifacts.write(
    assetId,
    "proxy",
    videoProxyMetadata(sourceFile, proxyFile, proxy),
  );
  if (!written.ok) {
    throw new Error(`Failed to record video proxy metadata for ${assetId}: ${written.error.message}`);
  }
}

export async function processVideoFiles(
  engine: Engine,
  payload: ProcessVideoPayload,
  signal?: AbortSignal,
): Promise<ProcessVideoResult> {
  const sourceWorkspace = await mkdtemp(join(tmpdir(), "videobook-source-"));
  const sourceFilename = basename(payload.videoPath);
  const sourcePath = join(sourceWorkspace, sourceFilename);
  try {
    if (!await snapshotAssetFile(engine, payload.assetId, sourceFilename, sourcePath)) {
      await copyFile(payload.videoPath, sourcePath);
    }
    return await processVideoSnapshot(
      engine,
      { ...payload, videoPath: sourcePath },
      signal,
    );
  } finally {
    await rm(sourceWorkspace, { recursive: true, force: true });
  }
}

const RETAINED_SOURCE_FIELDS = [
  "source_url",
  "webpage_url",
  "platform",
  "uploader",
  "title",
  "description",
  "thumbnail",
  "downloaded_at",
  "transcribe",
] as const;

async function retainedSourceFields(engine: Engine, assetId: string): Promise<Record<string, unknown>> {
  const previous = await engine.metadata.artifacts.read<Record<string, unknown>>(assetId, "original");
  const value = previous.ok ? previous.value : null;
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(RETAINED_SOURCE_FIELDS.flatMap((field) => (value[field] === undefined ? [] : [[field, value[field]]])));
}

async function prepareVideoSnapshot(engine: Engine, payload: ProcessVideoPayload, signal?: AbortSignal): Promise<ProbeResult> {
  const { videoPath, assetId, provenance } = payload;
  const probe = await probeVideo(videoPath, { signal });
  if (!probe.hasSubtitles || extname(videoPath).toLowerCase() !== ".mp4"
    || typeof provenance.model !== "string" || !isDubVideoModel(provenance.model)) return probe;
  const request = await engine.metadata.artifacts.read<{ input?: { enable_caption?: boolean } }>(assetId, "generation-payload");
  if (!request.ok || request.value?.input?.enable_caption !== false) return probe;

  const output = join(dirname(videoPath), "without-subtitles.mp4");
  await runFfmpeg(["-y", "-i", videoPath, "-map", "0", "-map", "-0:s", "-c", "copy", "-movflags", "+faststart", output], { signal });
  await rename(output, videoPath);
  return probeVideo(videoPath, { signal });
}

async function processVideoSnapshot(
  engine: Engine,
  payload: ProcessVideoPayload,
  signal?: AbortSignal,
): Promise<ProcessVideoResult> {
    const {
      videoPath, assetId, assetDir, bookId, provenance,
      force, skipDownstreamJobs, skipAssetTagging, preserveAudioArtifacts, reviveVisualAnalysis,
    } = payload;

    signal?.throwIfAborted();
    const probe = await prepareVideoSnapshot(engine, payload, signal);
    if (probe.videoCodec === null || probe.width <= 0 || probe.height <= 0) {
      throw new Error(`process_video requires a video stream: ${assetId}`);
    }
    const { width, height, duration } = probe;
    const sourceFilename = basename(videoPath);
    const importedSource = await engine.files.writeFromPath(assetId, sourceFilename, videoPath
    );
    if (!importedSource.ok) {
      throw new Error(
        `Failed to persist source video ${sourceFilename}: ${importedSource.error.message}`,
      );
    }

    // Generate original.mp4 alongside non-mp4 uploads so downstream consumers
    // (browser <video>, ffmpeg jobs, transcribe) get a canonical container.
    // The source file (original.mkv / .mov / etc.) stays on disk as the
    // archival truth — only the derived mp4 is fresh work.
    let activeVideoPath = videoPath;
    const sourceExt = extname(videoPath).toLowerCase();
    if (sourceExt !== ".mp4") {
      const tempPath = join(dirname(videoPath), "canonical.mp4");
      // Explicit -map drops subtitle/data/attachment streams that the mp4
      // muxer can't handle (e.g. subrip from MKV rips), which would otherwise
      // fail the whole transcode. Also pin to the first audio track so files
      // with multiple language tracks pick a deterministic stream.
      //
      // Stream-copy when the source codec is already mp4-compatible (h264
      // video, aac audio). For a 10-min h264 mkv this turns a multi-minute
      // re-encode into a few-second remux. Fall back to libx264 / aac for
      // anything else (hevc, vp9, dts, opus, etc).
      const canCopyVideo = probe.videoCodec === "h264";
      const canCopyAudio = probe.audioCodec === "aac";
      const videoArgs = canCopyVideo ? ["-c:v", "copy"] : H264_MEDIUM;
      const audioArgs = !probe.hasAudio
        ? ["-an"]
        : canCopyAudio
          ? ["-c:a", "copy"]
          : AUDIO_OPTS;
      const transcodeArgs = [
        "-y",
        "-i", videoPath,
        "-map", "0:v:0",
        ...(probe.hasAudio ? ["-map", "0:a:0"] : []),
        ...videoArgs,
        ...audioArgs,
        "-movflags", "+faststart",
        "-f", "mp4",
        tempPath,
      ];
      await runFfmpeg(transcodeArgs, { signal });
      const mp4Buf = await fsReadFile(tempPath);
      await writeBinaryIfChanged(engine, assetId, "original.mp4", mp4Buf);
      activeVideoPath = tempPath;
    }
    const activeSourcePath = sourceExt === ".mp4" ? sourceFilename : "original.mp4";
    const activeProbe = sourceExt === ".mp4" ? probe : await probeVideo(activeVideoPath, { signal });
    await registerMediaStreams(engine, assetId, activeSourcePath, activeProbe);
    let frameCount = 0;
    const original = { ...await retainedSourceFields(engine, assetId), ...provenance, width, height, duration, fps: probe.fps, hasAudio: probe.hasAudio };
    {

    await engine.metadata.artifacts.write(assetId, "original", original);

    if (duration <= 0) return { success: true, width, height, duration, frame_count: 0 };

    if (force) {
      const currentManifest = await engine.files.manifest(assetId);
      if (!currentManifest.ok) throw new Error(currentManifest.error.message);
      const staleFiles = currentManifest.value.files
        .map((file) => file.name)
        .filter((filename) =>
          filename === "original.jpg" ||
          filename === "proxy.mp4" ||
          filename.startsWith("original_frames/") ||
          ["landscape", "portrait", "square"].some(
            (orientation) =>
              filename === `${orientation}.mp4` ||
              filename === `${orientation}.jpg` ||
              filename.startsWith(`${orientation}_frames/`),
          ),
        );
      for (const filename of staleFiles) {
        const deleted = await engine.files.delete(assetId, filename);
        if (!deleted.ok) throw new Error(deleted.error.message);
      }
      // Renders are derived from the old source video — drop them so the UI
      // falls back to original.mp4 and prompts a re-render.
      for (const orient of ["landscape", "portrait", "square"] as const) {
        await engine.metadata.artifacts.delete(assetId, `${orient}.render`);
      }
      await engine.metadata.artifacts.delete(assetId, "proxy");
    }

    const proxyWorkspace = await mkdtemp(join(tmpdir(), "videobook-proxy-"));
    const proxyPath = join(proxyWorkspace, "proxy.mp4");
    try {
      let proxyProbe: ProbeResult | null = null;
      if (await snapshotAssetFile(engine, assetId, "proxy.mp4", proxyPath)) {
        try {
          const candidate = await probeVideo(proxyPath, { signal });
          if (videoProxyValidationError(activeProbe, candidate) === null) {
            proxyProbe = candidate;
          }
        } catch {
          proxyProbe = null;
        }
      }
      if (!proxyProbe) {
        const currentManifest = await engine.files.manifest(assetId);
        if (!currentManifest.ok) {
          throw new Error(
            `Failed to read media manifest for ${assetId}: ${currentManifest.error.message}`,
          );
        }
        if (currentManifest.value.files.some((file) => file.name === "proxy.mp4")) {
          const deleted = await engine.files.delete(assetId, "proxy.mp4");
          if (!deleted.ok) throw new Error(deleted.error.message);
        }
        await engine.metadata.artifacts.delete(assetId, "proxy");
        const proxySourcePath = join(proxyWorkspace, `source${extname(activeSourcePath)}`);
        if (!await snapshotAssetFile(engine, assetId, activeSourcePath, proxySourcePath)) {
          throw new Error(`Media source is missing from the manifest: ${activeSourcePath}`);
        }
        const proxyArgs = (fpsMode: string[]) => [
          "-y",
          "-i", proxySourcePath,
          ...fpsMode,
          "-map", "0:v:0",
          ...(activeProbe.hasAudio ? ["-map", "0:a:0"] : []),
          "-vf",
          "scale=1280:720:force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2",
          "-c:v", "libx264",
          "-preset", "veryfast",
          "-crf", "28",
          "-pix_fmt", "yuv420p",
          ...(activeProbe.hasAudio ? AUDIO_OPTS : ["-an"]),
          "-movflags", "+faststart",
          proxyPath,
        ];
        // Passthrough keeps the source's exact frame timing — retimed
        // (change_video_speed) and VFR sources would otherwise be resampled
        // back onto the nominal frame grid, dropping frames and drifting the
        // proxy away from the canonical duration. Fall back to the default
        // sync mode for sources whose timestamps the muxer rejects.
        try {
          await runFfmpeg(proxyArgs(["-fps_mode:v", "passthrough"]), { signal });
        } catch {
          await runFfmpeg(proxyArgs([]), { signal });
        }
        const candidate = await probeVideo(proxyPath, { signal });
        const validationError = videoProxyValidationError(activeProbe, candidate);
        if (validationError) {
          throw new Error(`Invalid video proxy for ${assetId}: ${validationError}`);
        }
        const proxy = await engine.files.writeFromPath(assetId, "proxy.mp4", proxyPath);
        if (!proxy.ok) throw new Error(proxy.error.message);
        proxyProbe = candidate;
      }
      await persistProxyMetadata(engine, assetId, activeSourcePath, proxyProbe);
    } finally {
      await rm(proxyWorkspace, { recursive: true, force: true });
    }

    const timestamps = generateTimestamps(duration);

    const framesDir = join(dirname(videoPath), "original_frames");
    await mkdir(framesDir, { recursive: true });
    const extractedFrames: string[] = [];

    for (const ts of timestamps) {
      const framePath = join(framesDir, `${formatTimestamp(ts)}.jpg`);
      let frameData: Buffer;
      try {
        await runFfmpeg([
          "-y",
          "-ss", String(ts),
          "-i", activeVideoPath,
          "-frames:v", "1",
          "-q:v", "2",
          "-strict", "unofficial",
          framePath,
        ], { signal });
        frameData = await fsReadFile(framePath);
      } catch {
        // frame extraction failure is non-fatal
        signal?.throwIfAborted();
        continue;
      }
      const frame = await engine.files.write(
        assetId, `original_frames/${formatTimestamp(ts)}.jpg`, frameData,
      );
      if (!frame.ok) throw new Error(frame.error.message);
      extractedFrames.push(framePath);
      frameCount += 1;
    }
    if (frameCount === 0) throw new Error(`No frames could be extracted for ${assetId}`);

    // Extract original.mp3 from the video (kept in sync with original.mp4 so
    // standalone audio reads — timeline, transcription — match the source).
    const existingMp3 = preserveAudioArtifacts
      ? await engine.files.read(assetId, "original.mp3")
      : null;
    if (probe.hasAudio && (!existingMp3 || !existingMp3.ok)) {
      const mp3TempPath = join(dirname(videoPath), "original.mp3.tmp");
      await extractMp3(activeVideoPath, mp3TempPath, signal);
      try {
        const mp3Buf = await fsReadFile(mp3TempPath);
        await writeBinaryIfChanged(engine, assetId, "original.mp3", mp3Buf);
      } finally {
        await rm(mp3TempPath, { force: true });
      }
    }

    const existingWaveform = preserveAudioArtifacts
      ? await engine.metadata.waveforms.read(assetId)
      : null;
    if (!existingWaveform || !existingWaveform.ok) {
      const waveform = await extractWaveform(activeVideoPath);
      if (waveform.length > 0) {
        const wavResult = await engine.metadata.waveforms.write(assetId, waveform);
        if (!wavResult.ok) {
          logger.warn("waveform-write-failed", { assetId, error: wavResult.error });
        }
      }
    }

    // Create original.jpg from first frame if not already set (e.g., from OG image)
    const thumbResult = await engine.files.read(assetId, "original.jpg");
    if (!thumbResult.ok) {
      const firstFrameBuf = await fsReadFile(extractedFrames[0]!);
      await writeBinaryIfChanged(engine, assetId, "original.jpg", firstFrameBuf);
    }

    // If thumbnail is blank (all black/grey), replace with a mid-video frame
    const thumbPath = join(dirname(videoPath), "poster.jpg");
    if (await snapshotAssetFile(engine, assetId, "original.jpg", thumbPath)
      && await isThumbnailBlank(thumbPath) && extractedFrames.length > 1) {
      const midFrameBuf = await fsReadFile(extractedFrames[Math.floor(extractedFrames.length / 2)]!);
      await writeBinaryIfChanged(engine, assetId, "original.jpg", midFrameBuf);
    }

    const recorded = await engine.history.recordOperation(
      "process_video",
      assetId,
      { width, height, duration, frame_count: frameCount },
    );
    if (!recorded.ok) throw new Error(recorded.error.message);

    }

    // Speech-to-text stays eager: cheap and useful as
    // a standalone artifact even if the asset never lands in a slot. Vision
    // analysis (Gemini) is limited to the slot-gated revival below for
    // re-processed (trimmed/re-downloaded) videos, whose analysis sidecar was
    // just invalidated.
    const research = provenance.research as { downstream?: { transcribe?: boolean } } | undefined;
    const allowTranscription = research?.downstream?.transcribe !== false && !declinesTranscription(original);
    const transcriptJobs = planVideoTranscriptJobs({
      skipDownstreamJobs: Boolean(skipDownstreamJobs) || !allowTranscription,
      hasAudio: probe.hasAudio,
      assetId,
      assetDir,
      bookId,
      videoFilename: activeSourcePath,
      identity: await videoTranscriptIdentity(engine, assetId, activeSourcePath),
      audioHash: await fileObjectHash(engine, assetId, "original.mp3"),
      hasOpenAiKey: Boolean(getApiKey("OPENAI_API_KEY")),
      hasElevenLabsKey: Boolean(getApiKey("ELEVENLABS_API_KEY")),
    });
    if (process.env.NODE_ENV !== "test") {
      await queue.enqueue(`semantic-index-${assetId}-${Date.now()}`, {
        type: "semantic_index",
        assetId,
        bookId,
      } as unknown as Record<string, unknown>);
      // Analysis revival below still respects slotting; tagging does not,
      // because a Library clip has to be findable without being placed first.
      if (shouldEnqueueAutomaticTagging({ skipAssetTagging, provenance })) {
        await enqueueAssetTagging(engine, assetId);
      }
      if (!skipDownstreamJobs && allowTranscription && probe.hasAudio) {
        await enqueueVideoTranscriptJobs(transcriptJobs);
      } else if (!skipDownstreamJobs || reviveVisualAnalysis) {
        // Silent video: no transcribe job will run, so revive the slot-drop
        // vision analysis here; transcribe_video_audio's tail owns it for
        // videos with audio (after the fresh transcript lands).
        try {
          await enqueueLazyAnalysisIfSlotted(engine, bookId, assetId);
        } catch {
          // best-effort — analysis revival must not fail processing
        }
      }
    }

    return { success: true, width, height, duration, frame_count: frameCount };
}

export function registerProcessVideoJob(engine: Engine): void {
  registerJobHandler("process_video", async (payload, ctx) => {
    const processPayload = payload as ProcessVideoPayload;
    return withLocalLease(
      engine,
      processPayload.assetId,
      ctx,
      "process",
      async () => withTransientStorageRetry(
        () => processVideoFiles(engine, processPayload, ctx.signal),
        ctx.signal,
      ),
    );
  });
}
