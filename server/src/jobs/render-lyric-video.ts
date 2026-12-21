import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Engine } from "videobook-engine";
import { renderLabel } from "../artifact-label.js";
import { getJobTimeoutMs } from "../job-deadline.js";
import type { MasterCheck } from "../lyric-video/encode.js";
import { encodeMaster, masterFrameCount, verifyMaster } from "../lyric-video/encode.js";
import { gateLines } from "../lyric-video/export.js";
import type { FlashReport } from "../lyric-video/flash.js";
import { countFlashes } from "../lyric-video/flash.js";
import type { LyricFramesResult } from "../lyric-video/frames.js";
import { renderLyricFrames } from "../lyric-video/frames.js";
import type { SongMedia } from "../lyric-video/media.js";
import { boardMedia, songMedia } from "../lyric-video/media.js";
import type { EngineInfo, LayerCheckResult, LyricGateResult, MissingMediaReport } from "../lyric-video/probes.js";
import { engineInfo, layerCheck, lyricGate, missingMedia } from "../lyric-video/probes.js";
import type { LyricRenderStage, LyricVideoRenderRequest } from "../lyric-video/request.js";
import { LYRIC_VIDEO_OPERATION, LYRIC_VIDEO_RENDER_JOB, lyricVideoDestination, readLyricRenderRequest, writeLyricRenderProgress } from "../lyric-video/request.js";
import type { SongAnalysis } from "../lyric-video/song-analysis.js";
import { readSongAnalysis } from "../lyric-video/song-analysis.js";
import type { ShortClip, StagedLyricProject } from "../lyric-video/stage.js";
import { withStagedLyricProject } from "../lyric-video/stage.js";
import { vendoredEngineCommit } from "../lyric-video/vendored-engine.js";
import type { JobHandlerContext } from "../queue.js";
import { registerJobHandler } from "../queue.js";
import { getSharedBundleLocation } from "../remotion/shared-bundle.js";
import { withLocalLease } from "./_lease.js";
import type { RenderedCellPlacement } from "./_render-output.js";
import { placeRenderedCell, processRenderedVideo, writeRenderedVideo } from "./_render-output.js";

const RENDER_NAME = ".lyric-video-render.mp4";
const BOARD_SNAPSHOT = "lyric-video.json";
const CHECKS_FILE = "lyric-video-checks.json";
const DEADLINE_MARGIN_MS = 60_000;
const FALLBACK_DEADLINE_MS = 120 * 60_000;
const PROGRESS_CHUNK_FRAMES = 240;
const PROGRESS_INTERVAL_MS = 1000;
const LISTED_FAILURES = 8;

interface RenderLyricVideoPayload {
  bookId: string;
  assetId: string;
  requestId: string;
}

interface FrameChecks {
  lyricGate: LyricGateResult;
  missingMedia: MissingMediaReport;
  layers: LayerCheckResult;
  engine: EngineInfo;
  shortClips: ShortClip[];
  warnings: string[];
  consoleErrors: string[];
}

interface LyricVideoChecks extends FrameChecks {
  encode: MasterCheck;
  flash: FlashReport;
  failures: string[];
}

interface RenderContext {
  engine: Engine;
  request: LyricVideoRenderRequest;
  song: SongMedia;
  analysis: SongAnalysis;
  outputPath: string;
  signal: AbortSignal;
  deadlineAt: number;
}

export interface LyricVideoRenderResult extends RenderedCellPlacement {
  output_asset_id: string;
  draft: boolean;
  failures: string[];
  lyric_gate: string;
  missing_media: string[];
  flashes: number;
  worst_flashes_per_second: number;
  encode_verified: boolean;
  frames: number;
  duration: number;
}

function requireRequest(engine: Engine, payload: RenderLyricVideoPayload): LyricVideoRenderRequest {
  const request = readLyricRenderRequest(engine, payload.requestId);
  if (!request || request.outputArtifactId !== payload.assetId) throw new Error("This lyric video render request is no longer available. Start a new render.");
  return request;
}

function remainingMs(context: RenderContext): number {
  return Math.max(DEADLINE_MARGIN_MS, context.deadlineAt - Date.now() - DEADLINE_MARGIN_MS);
}

function progress(context: RenderContext, stage: LyricRenderStage, framesDone: number, framesTotal: number): void {
  writeLyricRenderProgress(context.engine, context.request.requestId, { stage, framesDone, framesTotal });
}

function missingNames(report: MissingMediaReport): string[] {
  const files = report.files.map((file) => (file.why ? `${file.src} (${file.why})` : file.src));
  const framed = report.frames.flatMap((frame) => frame.missing);
  return [...new Set([...files, ...framed])];
}

function gateFailure(gate: LyricGateResult): string {
  const listed = gate.failures.slice(0, LISTED_FAILURES).map((check) => `"${check.txt}" (line ${check.line ?? "-"}, ${check.t0.toFixed(2)} s)`);
  const more = gate.failures.length > LISTED_FAILURES ? ` and ${gate.failures.length - LISTED_FAILURES} more` : "";
  return `the lyric gate drew ${gate.gate} tokens; not on screen: ${listed.join(", ")}${more}`;
}

function frameFailures(checks: FrameChecks): string[] {
  const failures: string[] = [];
  const missing = missingNames(checks.missingMedia);
  if (missing.length > 0) failures.push(`missing media: ${missing.join(", ")}`);
  if (!checks.lyricGate.ok) failures.push(gateFailure(checks.lyricGate));
  return failures;
}

function masterFailures(encode: MasterCheck, flash: FlashReport): string[] {
  const failures: string[] = [];
  if (!encode.ok) failures.push(`the encode did not verify: ${encode.problems.join("; ")}`);
  if (!flash.pass) failures.push(`${flash.worstPerSecond} flashes in one second (the limit is ${flash.limit}), first at ${flash.fails[0]?.t ?? 0} s`);
  return failures;
}

function refuse(failures: readonly string[]): never {
  throw new Error(`The lyric video failed its checks: ${failures.join("; ")}. Fix the board, or render with allow_failed to keep a draft.`);
}

function frameChecks(context: RenderContext, project: StagedLyricProject, frames: LyricFramesResult): FrameChecks {
  const fps = context.request.board.fps;
  return {
    lyricGate: lyricGate(gateLines(context.analysis.analysis), frames.probes, fps),
    missingMedia: missingMedia(frames.probes, frames.info),
    layers: layerCheck(context.request.board.shots, frames.probes, fps),
    engine: engineInfo(frames.info),
    shortClips: project.shortClips,
    warnings: [...project.exported.warnings, ...project.exported.unresolved.map((entry) => `${entry.shot}: ${entry.problem}`)],
    consoleErrors: frames.console.filter((line) => line.type === "error").map((line) => line.text),
  };
}

async function renderFrames(context: RenderContext, project: StagedLyricProject): Promise<FrameChecks> {
  const { board } = context.request;
  const total = masterFrameCount(context.analysis.duration, board.fps);
  const outputDir = join(project.dir, "frames");
  progress(context, "frames", 0, total);
  let reportedAt = Date.now();
  const frames = await renderLyricFrames(project.dir, {
    outputDir,
    width: board.size.width,
    height: board.size.height,
    fps: board.fps,
    durationInFrames: total,
    onProgress: (done) => {
      if (done % PROGRESS_CHUNK_FRAMES !== 0 && done !== total && Date.now() - reportedAt < PROGRESS_INTERVAL_MS) return;
      reportedAt = Date.now();
      progress(context, "frames", done, total);
    },
  }, context.signal);
  return frameChecks(context, project, frames);
}

async function renderMaster(context: RenderContext, project: StagedLyricProject): Promise<LyricVideoChecks> {
  const checks = await renderFrames(context, project);
  const early = frameFailures(checks);
  if (early.length > 0 && !context.request.allowFailed) refuse(early);
  const total = masterFrameCount(context.analysis.duration, context.request.board.fps);
  progress(context, "encoding", total, total);
  const master = await encodeMaster(join(project.dir, "frames"), context.song.path, {
    outPath: context.outputPath,
    fps: context.request.board.fps,
    duration: context.analysis.duration,
    signal: context.signal,
    timeoutMs: remainingMs(context),
  });
  progress(context, "checking", total, total);
  const encode = await verifyMaster(master.path, master.expected, context.signal);
  const flash = await countFlashes(master.path, { signal: context.signal, timeoutMs: remainingMs(context) });
  const failures = [...early, ...masterFailures(encode, flash)];
  if (failures.length > 0 && !context.request.allowFailed) refuse(failures);
  return { ...checks, encode, flash, failures };
}

async function writeJson(engine: Engine, artifactId: string, name: string, value: unknown): Promise<void> {
  const written = await engine.files.write(artifactId, name, JSON.stringify(value, null, 2));
  if (!written.ok) throw new Error(written.error.message);
}

async function labelOutput(context: RenderContext, draft: boolean): Promise<void> {
  const label = renderLabel(context.song.label, draft ? "Lyric video (draft)" : "Lyric video", "Song");
  const renamed = await context.engine.artifacts.rename(context.request.outputArtifactId, label);
  if (!renamed.ok) throw new Error(renamed.error.message);
}

async function writeOutput(context: RenderContext, checks: LyricVideoChecks): Promise<number> {
  const { engine, request } = context;
  const draft = checks.failures.length > 0;
  await labelOutput(context, draft);
  const probe = await writeRenderedVideo(engine, request.outputArtifactId, context.outputPath, {
    artifactId: request.songArtifactId,
    durationSeconds: context.analysis.duration,
    fps: request.board.fps,
  }, context.signal);
  await writeJson(engine, request.outputArtifactId, BOARD_SNAPSHOT, request.board);
  await writeJson(engine, request.outputArtifactId, CHECKS_FILE, checks);
  const metadata = await engine.metadata.artifacts.write(request.outputArtifactId, "lyric-video", {
    requestId: request.requestId,
    songArtifactId: request.songArtifactId,
    songHash: request.songHash,
    analysisHash: request.analysisHash,
    boardRevision: request.boardRevision,
    vendoredCommit: await vendoredEngineCommit(),
    size: request.board.size,
    fps: request.board.fps,
    draft,
    failures: checks.failures,
    renderedAt: new Date().toISOString(),
  });
  if (!metadata.ok) throw new Error(metadata.error.message);
  return probe.videoDuration;
}

function placeCell(engine: Engine, request: LyricVideoRenderRequest): Promise<RenderedCellPlacement> {
  return placeRenderedCell(engine, {
    notebookId: request.notebookId,
    placementWarning: request.placementWarning,
    operation: LYRIC_VIDEO_RENDER_JOB,
    sourceArtifactId: request.songArtifactId,
    outputArtifactId: request.outputArtifactId,
    fallbackLabel: "Lyric video",
    destination: (notebook) => lyricVideoDestination(notebook, request.songArtifactId),
    inputs: { sourceOperation: LYRIC_VIDEO_OPERATION, sourceArtifactId: request.songArtifactId },
  });
}

function summary(request: LyricVideoRenderRequest, checks: LyricVideoChecks, duration: number, placement: RenderedCellPlacement): LyricVideoRenderResult {
  return {
    output_asset_id: request.outputArtifactId,
    ...placement,
    draft: checks.failures.length > 0,
    failures: checks.failures,
    lyric_gate: checks.lyricGate.gate,
    missing_media: missingNames(checks.missingMedia),
    flashes: checks.flash.flashes,
    worst_flashes_per_second: checks.flash.worstPerSecond,
    encode_verified: checks.encode.ok,
    frames: checks.encode.frames,
    duration,
  };
}

async function renderContext(engine: Engine, payload: RenderLyricVideoPayload, signal: AbortSignal, deadlineAt: number): Promise<RenderContext> {
  const request = requireRequest(engine, payload);
  const song = await songMedia(engine, request.songArtifactId);
  if (song.songHash !== request.songHash) throw new Error("The song changed after this render was requested. Render again.");
  const analysis = await readSongAnalysis(engine, request.songArtifactId);
  if (analysis.analysisHash !== request.analysisHash) throw new Error("The song's analysis changed after this render was requested. Render again.");
  const manifest = await engine.files.manifest(request.outputArtifactId);
  if (!manifest.ok) throw new Error(manifest.error.message);
  return { engine, request, song, analysis, outputPath: join(manifest.value.path, RENDER_NAME), signal, deadlineAt };
}

async function renderLyricVideo(engine: Engine, payload: RenderLyricVideoPayload, ctx: JobHandlerContext, deadlineAt: number): Promise<LyricVideoRenderResult> {
  const context = await renderContext(engine, payload, ctx.signal, deadlineAt);
  const { request } = context;
  progress(context, "staging", 0, masterFrameCount(context.analysis.duration, request.board.fps));
  const media = await boardMedia(engine, request.board);
  try {
    const checks = await withStagedLyricProject(request.board, context.analysis.analysis, media.sources, {
      bundleDir: await getSharedBundleLocation(),
      requestId: request.requestId,
      title: context.song.label,
      signal: ctx.signal,
      ffmpegTimeoutMs: remainingMs(context),
    }, (project) => renderMaster(context, project));
    ctx.signal.throwIfAborted();
    progress(context, "saving", checks.encode.frames, checks.encode.frames);
    const duration = await writeOutput(context, checks);
    return summary(request, checks, duration, await placeCell(engine, request));
  } finally {
    await rm(context.outputPath, { force: true });
  }
}

export function registerRenderLyricVideoJob(engine: Engine): void {
  registerJobHandler(LYRIC_VIDEO_RENDER_JOB, async (input, ctx) => {
    const payload = input as unknown as RenderLyricVideoPayload;
    const deadlineAt = Date.now() + (getJobTimeoutMs(LYRIC_VIDEO_RENDER_JOB) ?? FALLBACK_DEADLINE_MS);
    const rendered = await withLocalLease(engine, payload.assetId, ctx, "render", () => renderLyricVideo(engine, payload, ctx, deadlineAt));
    await processRenderedVideo(engine, payload.bookId, rendered.output_asset_id, { origin: LYRIC_VIDEO_OPERATION, request_id: payload.requestId, rendered_at: new Date().toISOString() });
    return rendered;
  });
}
