import { randomUUID } from "node:crypto";
import type { Engine, Job, NotebookCell, NotebookDocument } from "videobook-engine";
import { z } from "zod";
import { renderLabel } from "../artifact-label.js";
import { withNotebookMutation } from "../notebook-mutations.js";
import { queue } from "../queue.js";
import type { RenderNotebookTarget, RenderRequestStatus } from "../render-requests.js";
import {
  indexRenderRequest,
  renderDestination,
  renderNotebookTarget,
  renderRequestFingerprint,
  renderRequestRunning,
  renderRequestStatus,
  renderResultPlace,
  writeRenderSetting,
} from "../render-requests.js";
import { readBoard } from "./board-store.js";
import { songMedia } from "./media.js";
import type { BoardDocument, BoardSize } from "./model.js";
import { boardDocumentSchema } from "./model.js";
import { readSongAnalysis } from "./song-analysis.js";

export const LYRIC_VIDEO_RENDER_JOB = "render_lyric_video";
export const LYRIC_VIDEO_OPERATION = "lyric_video";

const FULL_NOTEBOOK = "The notebook needs one empty cell for the lyric video.";
const SERVER_STARTED_AT = performance.timeOrigin;
const LIVE_JOB_STATES: ReadonlySet<string> = new Set(["running", "completing"]);

export type LyricRenderStage = "staging" | "frames" | "encoding" | "checking" | "saving";

export interface LyricRenderProgress {
  stage: LyricRenderStage;
  framesDone: number;
  framesTotal: number;
  framesReused?: number;
  secondsLeft?: number | null;
  updatedAt: string;
}

export interface LyricVideoRenderRequest extends RenderNotebookTarget {
  requestId: string;
  fingerprint: string;
  songArtifactId: string;
  outputArtifactId: string;
  boardRevision: number;
  board: BoardDocument;
  songHash: string;
  analysisHash: string;
  allowFailed: boolean;
  jobId: number | null;
  createdAt: string;
  progress: LyricRenderProgress | null;
}

export interface LyricRenderInput {
  requestId: string;
  notebookId: string | null;
  expectedRevision?: number;
  size?: BoardSize;
  fps?: number;
  allowFailed: boolean;
}

export interface LyricRenderStatus extends RenderRequestStatus {
  stage: LyricRenderStage | "queued" | "completed" | "failed";
  frames_done: number;
  frames_total: number;
  frames_reused: number;
  seconds_left: number | null;
  board_revision: number;
  result: Record<string, unknown> | null;
}

export class LyricRenderRefused extends Error {}

function requestKey(requestId: string): string {
  return `lyric-video.request.${requestId}`;
}

function latestKey(songArtifactId: string): string {
  return `lyric-video.render.${songArtifactId}`;
}

function indexKey(songArtifactId: string): string {
  return `lyric-video.requests.${songArtifactId}`;
}

export function readLyricRenderRequest(engine: Engine, requestId: string): LyricVideoRenderRequest | null {
  const value = engine.settings.get<LyricVideoRenderRequest>(requestKey(requestId));
  if (!value || typeof value.outputArtifactId !== "string" || typeof value.songArtifactId !== "string") return null;
  const board = boardDocumentSchema.safeParse(value.board);
  if (!board.success) return null;
  return { ...value, board: board.data, progress: value.progress ?? null };
}

export function writeLyricRenderProgress(engine: Engine, requestId: string, progress: Omit<LyricRenderProgress, "updatedAt">): void {
  const request = readLyricRenderRequest(engine, requestId);
  if (!request) return;
  writeRenderSetting(engine, requestKey(requestId), { ...request, progress: { ...progress, updatedAt: new Date().toISOString() } });
}

function restartedMessage(requestId: string): string {
  return `The server restarted during this render: call render again with request_id ${requestId} to continue it from the frames already drawn.`;
}

export function diedWithEarlierServer(job: Job | null, serverStartedAt: number = SERVER_STARTED_AT): boolean {
  return job !== null && LIVE_JOB_STATES.has(job.state) && job.startedAt !== null && job.startedAt < serverStartedAt;
}

function requestJob(engine: Engine, request: LyricVideoRenderRequest): Job | null {
  return request.jobId ? engine.jobs.queue.get(request.jobId) : null;
}

function jobResult(job: Job | null): Record<string, unknown> | null {
  const result = job?.result;
  return result && typeof result === "object" ? result as Record<string, unknown> : null;
}

export function lyricRenderStatus(engine: Engine, request: LyricVideoRenderRequest): LyricRenderStatus {
  const job = requestJob(engine, request);
  const orphaned = diedWithEarlierServer(job);
  const base = orphaned
    ? { ...renderRequestStatus(engine, request), status: "failed" as const, error: restartedMessage(request.requestId) }
    : renderRequestStatus(engine, request);
  const progress = request.progress;
  const stage = base.status === "running" ? progress?.stage ?? "staging" : base.status;
  return {
    ...base,
    stage,
    frames_done: progress?.framesDone ?? 0,
    frames_total: progress?.framesTotal ?? 0,
    frames_reused: progress?.framesReused ?? 0,
    seconds_left: stage === "frames" ? progress?.secondsLeft ?? null : null,
    board_revision: request.boardRevision,
    result: base.status === "completed" ? jobResult(job) : null,
  };
}

export function latestLyricRender(engine: Engine, songArtifactId: string): LyricRenderStatus | null {
  const requestId = engine.settings.get<string>(latestKey(songArtifactId));
  const request = typeof requestId === "string" ? readLyricRenderRequest(engine, requestId) : null;
  return request ? lyricRenderStatus(engine, request) : null;
}

function isLyricVideoCell(cell: NotebookCell, songArtifactId: string): boolean {
  return cell.type === "video" && cell.inputs?.sourceOperation === LYRIC_VIDEO_OPERATION && cell.inputs?.sourceArtifactId === songArtifactId;
}

export function lyricVideoDestination(notebook: NotebookDocument, songArtifactId: string) {
  return renderDestination(notebook, songArtifactId, (cell) => isLyricVideoCell(cell, songArtifactId), FULL_NOTEBOOK);
}

function checkDestination(engine: Engine, notebookId: string | null, songArtifactId: string): void {
  if (!notebookId) return;
  const notebook = engine.notebooks.read(notebookId);
  if (!notebook.ok) throw new LyricRenderRefused(notebook.error.message);
  try {
    lyricVideoDestination(notebook.value, songArtifactId);
  } catch (error) {
    throw new LyricRenderRefused(error instanceof Error ? error.message : String(error));
  }
}

function renderedBoard(document: BoardDocument, input: LyricRenderInput): BoardDocument {
  const parsed = boardDocumentSchema.safeParse({ ...document, size: input.size ?? document.size, fps: input.fps ?? document.fps });
  if (!parsed.success) throw new LyricRenderRefused(`The render size or fps is not valid: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

async function outputArtifact(engine: Engine, songLabel: string): Promise<string> {
  const created = await engine.artifacts.create({ kind: "video", label: renderLabel(songLabel, "Lyric video", "Song") });
  if (!created.ok) throw new Error(created.error.message);
  return created.value.artifactId;
}

async function reusable(engine: Engine, existing: LyricVideoRenderRequest, fingerprint: string): Promise<LyricRenderStatus | null> {
  if (existing.fingerprint !== fingerprint) throw new LyricRenderRefused("This request_id belongs to a different render. Start a new request.");
  if (!engine.artifacts.get(existing.outputArtifactId).ok) throw new LyricRenderRefused("The lyric video of this request was deleted. Start a new request.");
  const job = requestJob(engine, existing);
  if (job && diedWithEarlierServer(job)) await engine.jobs.queue.abort(job.id, restartedMessage(existing.requestId));
  return renderRequestRunning(engine, existing) ? lyricRenderStatus(engine, existing) : null;
}

async function storedBoard(engine: Engine, songArtifactId: string, expectedRevision: number | undefined): Promise<{ revision: number; document: BoardDocument }> {
  const stored = await readBoard(engine, songArtifactId);
  if (!stored.document) throw new LyricRenderRefused("This song has no lyric video board yet: draft one first.");
  if (expectedRevision !== undefined && expectedRevision !== stored.revision) {
    throw new LyricRenderRefused(`The board is at revision ${stored.revision}, not ${expectedRevision}: read it again before rendering.`);
  }
  return { revision: stored.revision, document: stored.document };
}

export async function requestLyricVideoRender(engine: Engine, bookId: string, songArtifactId: string, input: LyricRenderInput): Promise<LyricRenderStatus> {
  return withNotebookMutation(`lyric-video-render:${bookId}:${input.requestId}`, async () => {
    const stored = await storedBoard(engine, songArtifactId, input.expectedRevision);
    const board = renderedBoard(stored.document, input);
    const song = await songMedia(engine, songArtifactId);
    const analysis = await readSongAnalysis(engine, songArtifactId);
    const fingerprint = renderRequestFingerprint([songArtifactId, input.notebookId, stored.revision, analysis.analysisHash, song.songHash, board.size, board.fps, input.allowFailed]);
    const existing = readLyricRenderRequest(engine, input.requestId);
    const reused = existing ? await reusable(engine, existing, fingerprint) : null;
    if (reused) return reused;
    const target = renderNotebookTarget(engine, songArtifactId, input.notebookId);
    checkDestination(engine, target.notebookId, songArtifactId);
    const request: LyricVideoRenderRequest = {
      requestId: input.requestId,
      fingerprint,
      songArtifactId,
      outputArtifactId: existing?.outputArtifactId ?? await outputArtifact(engine, song.label),
      ...target,
      boardRevision: stored.revision,
      board,
      songHash: song.songHash,
      analysisHash: analysis.analysisHash,
      allowFailed: input.allowFailed,
      jobId: null,
      createdAt: new Date().toISOString(),
      progress: null,
    };
    writeRenderSetting(engine, requestKey(request.requestId), request);
    indexRenderRequest(engine, indexKey(songArtifactId), request.requestId);
    writeRenderSetting(engine, latestKey(songArtifactId), request.requestId);
    const job = await queue.enqueue(`lyric-video-render-${request.requestId}-${randomUUID()}`, {
      type: LYRIC_VIDEO_RENDER_JOB,
      bookId,
      assetId: request.outputArtifactId,
      requestId: request.requestId,
      resultPlace: renderResultPlace(engine, request, songArtifactId, (cell) => isLyricVideoCell(cell, songArtifactId)),
    });
    const queued = { ...request, jobId: job.id };
    writeRenderSetting(engine, requestKey(queued.requestId), queued);
    return lyricRenderStatus(engine, queued);
  });
}
