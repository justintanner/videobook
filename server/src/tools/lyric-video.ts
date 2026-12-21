import { randomUUID } from "node:crypto";
import type { Engine } from "videobook-engine";
import { z } from "zod";
import type { LyricVideoCheckResult } from "../jobs/check-lyric-video.js";
import { auditBoard } from "../lyric-video/audit.js";
import type { BoardEdit } from "../lyric-video/board-patch.js";
import { applyBoardEdits, boardEditSchema } from "../lyric-video/board-patch.js";
import type { BoardWriteResult } from "../lyric-video/board-store.js";
import { readBoard, writeBoard } from "../lyric-video/board-store.js";
import { CHECK_SHEET_READING, LYRIC_VIDEO_CHECK_JOB, LYRIC_VIDEO_DEVICES_JOB } from "../lyric-video/check.js";
import type { DeviceCatalogue } from "../lyric-video/devices.js";
import { knownDeviceCatalogue } from "../lyric-video/devices.js";
import type { PaceName } from "../lyric-video/draft.js";
import { draftBoard } from "../lyric-video/draft.js";
import { boardMedia } from "../lyric-video/media.js";
import type { BoardDocument } from "../lyric-video/model.js";
import type { LyricRenderStatus } from "../lyric-video/request.js";
import { latestLyricRender, LyricRenderRefused, lyricRenderStatus, readLyricRenderRequest, requestLyricVideoRender } from "../lyric-video/request.js";
import { readSongAnalysis, SongAnalysisMissing } from "../lyric-video/song-analysis.js";
import { queue } from "../queue.js";
import { RENDER_NOTEBOOK_DESCRIPTION } from "../render-requests.js";
import { sheetImage, withSheetScratch } from "./sheet-image.js";
import type { ToolDef, ToolResult } from "./tool-def.js";
import { advertisedAs } from "./tool-json-schema.js";
import { resolveVideoAssetReference } from "./video-source-reference.js";

const OPS = ["get", "draft", "update", "audit", "devices", "check", "render", "status"] as const;
const CHECK_WAIT_MS = 30 * 60_000;
const DEVICES_WAIT_MS = 10 * 60_000;
const PACES = ["quick", "studio", "director"] as const;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,80}$/;

type LyricVideoOp = typeof OPS[number];

interface LyricVideoArgs {
  book_id: string;
  asset_id: string;
  notebook_id?: string;
  op?: LyricVideoOp;
  pace?: PaceName;
  expected_revision?: number;
  edits?: BoardEdit[];
  document?: unknown;
  size?: { width: number; height: number };
  fps?: number;
  allow_failed?: boolean;
  request_id?: string;
}

interface AnalysisState {
  ready: boolean;
  duration?: number;
  problem?: string;
}

class LyricVideoInputError extends Error {}

const schema = {
  book_id: z.string().describe("Book id"),
  asset_id: z.string().min(1).describe("The song: an audio asset UUID or a notebook address such as @a1"),
  notebook_id: z.string().uuid().optional().describe(RENDER_NOTEBOOK_DESCRIPTION),
  op: z.enum(OPS).optional()
    .describe("get (default) reads the storyboard, its revision, whether the song's analysis is ready and the latest render; draft writes a first storyboard from the analysis, cutting on beats; update saves edits or a whole document against expected_revision, and changes nothing when any edit is invalid; audit checks the storyboard (shots tile the song, cuts on beats, every sung word typed, a graphic per line, no placeholders, sources that exist and are long enough); devices lists the engine's device kinds with their roles, timing keys, params and an example each; check boots the engine with the storyboard and returns its warnings and errors, missing media, failed fonts, the lyric gate (every sung token on screen), the layers drawn at each shot's middle frame and a picture of those frames, saving nothing; render queues the video in the background and returns the request; status reports a render's stage, frames done and total, frames reused from an earlier attempt, an estimate of the seconds left to draw the rest (after each chunk of 240 frames) and, once completed, its checks"),
  pace: z.enum(PACES).optional().describe("draft: quick, studio (default) or director, from fewest to most shots"),
  expected_revision: z.number().int().min(0).optional()
    .describe("update (required), draft and render: the storyboard revision from get; draft needs it only to replace an existing storyboard, render refuses when the storyboard has moved on"),
  edits: z.array(boardEditSchema).min(1).max(200).optional()
    .describe("update: edits applied in order. set_shot {shot, fields} sets shot fields (null removes one); set_source {shot, source} sets {kind: video, segments: [{at, artifactId, inSeconds, crop?}]}, {kind: image, artifactId} or {kind: none}; add_device {shot, device, index?}, replace_device {shot, index, device} and remove_device {shot, index} change the shot's devices"),
  document: advertisedAs(z.unknown(), {
    type: "object",
    description: "update: a whole storyboard to save instead of edits, in the shape get returns",
  }).optional(),
  size: z.strictObject({
    width: z.number().int().positive().max(4096),
    height: z.number().int().positive().max(4096),
  }).optional().describe("render: frame size for this render (default the storyboard's, 1080x1920); even numbers"),
  fps: z.number().int().min(12).max(60).optional().describe("render: frame rate for this render (default the storyboard's)"),
  allow_failed: z.boolean().optional()
    .describe("render: keep the video, labelled a draft, when a check fails (missing media, a lyric not on screen, the encode check, more than 3 flashes a second) instead of failing the render"),
  request_id: z.string().regex(REQUEST_ID).optional()
    .describe("render: a stable id to reuse when retrying the same render (default a new one); calling render again with the id of a render that failed or was stopped resumes it, drawing only the frames still missing; status: the render to report (default the song's latest)"),
};

function json(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function errorResult(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

async function analysisState(engine: Engine, songId: string): Promise<AnalysisState> {
  try {
    return { ready: true, duration: (await readSongAnalysis(engine, songId)).duration };
  } catch (error) {
    return { ready: false, problem: error instanceof Error ? error.message : String(error) };
  }
}

async function getBoard(engine: Engine, songId: string): Promise<ToolResult> {
  const stored = await readBoard(engine, songId);
  return json({
    asset_id: songId,
    revision: stored.revision,
    updated_at: stored.updatedAt,
    board: stored.document,
    analysis: await analysisState(engine, songId),
    render: latestLyricRender(engine, songId),
  });
}

function written(songId: string, result: BoardWriteResult, document: BoardDocument): ToolResult {
  if (!result.ok) return errorResult(`Nothing was saved: ${result.message}`);
  return json({ asset_id: songId, status: "saved", revision: result.revision, updated_at: result.updatedAt, board: document });
}

async function draft(engine: Engine, songId: string, args: LyricVideoArgs): Promise<ToolResult> {
  const analysis = await readSongAnalysis(engine, songId);
  const document = draftBoard(analysis.analysis, { songArtifactId: songId, ...(args.pace ? { pace: args.pace } : {}) });
  return written(songId, await writeBoard(engine, songId, document, args.expected_revision ?? 0), document);
}

async function updatedDocument(engine: Engine, songId: string, args: LyricVideoArgs): Promise<BoardDocument | string> {
  if (args.document !== undefined) return args.document as BoardDocument;
  const stored = await readBoard(engine, songId);
  if (!stored.document) return "This song has no storyboard yet: draft one first.";
  const patched = applyBoardEdits(stored.document, args.edits ?? []);
  return patched.ok ? patched.document : patched.message;
}

async function update(engine: Engine, songId: string, args: LyricVideoArgs): Promise<ToolResult> {
  if (args.expected_revision === undefined) throw new LyricVideoInputError("update needs expected_revision from get.");
  if ((args.document === undefined) === (args.edits === undefined)) throw new LyricVideoInputError("update needs either edits or document, not both.");
  const document = await updatedDocument(engine, songId, args);
  if (typeof document === "string") return errorResult(`Nothing was saved: ${document}`);
  return written(songId, await writeBoard(engine, songId, document, args.expected_revision), document);
}

async function audit(engine: Engine, songId: string): Promise<ToolResult> {
  const stored = await readBoard(engine, songId);
  if (!stored.document) throw new LyricVideoInputError("This song has no storyboard yet: draft one first.");
  const analysis = await readSongAnalysis(engine, songId);
  const media = await boardMedia(engine, stored.document);
  return json({ asset_id: songId, revision: stored.revision, ...auditBoard(stored.document, analysis.analysis, { resolveSource: media.resolve }) });
}

async function render(engine: Engine, songId: string, args: LyricVideoArgs): Promise<ToolResult> {
  const status = await requestLyricVideoRender(engine, args.book_id, songId, {
    requestId: args.request_id ?? randomUUID(),
    notebookId: args.notebook_id ?? null,
    allowFailed: args.allow_failed === true,
    ...(args.expected_revision === undefined ? {} : { expectedRevision: args.expected_revision }),
    ...(args.size ? { size: args.size } : {}),
    ...(args.fps ? { fps: args.fps } : {}),
  });
  return json({ asset_id: songId, ...status });
}

async function devices(args: LyricVideoArgs): Promise<ToolResult> {
  const known = await knownDeviceCatalogue();
  const catalogue = known ?? await queue.enqueueAndWait<DeviceCatalogue>(`lyric-video-devices-${randomUUID()}`, {
    type: LYRIC_VIDEO_DEVICES_JOB,
    bookId: args.book_id,
  }, DEVICES_WAIT_MS);
  return json({ vendored_commit: catalogue.vendored_commit, cached: known !== null, count: catalogue.kinds.length, kinds: catalogue.kinds });
}

async function check(engine: Engine, songId: string, args: LyricVideoArgs): Promise<ToolResult> {
  const stored = await readBoard(engine, songId);
  if (!stored.document) throw new LyricVideoInputError("This song has no storyboard yet: draft one first.");
  if (stored.document.shots.length === 0) throw new LyricVideoInputError("The storyboard has no shots to check.");
  await readSongAnalysis(engine, songId);
  return withSheetScratch("videobook-lyric-check-", async (scratchDir) => {
    const result = await queue.enqueueAndWait<LyricVideoCheckResult>(`lyric-video-check-${randomUUID()}`, {
      type: LYRIC_VIDEO_CHECK_JOB,
      bookId: args.book_id,
      sourceAssetId: songId,
      scratchDir,
    }, CHECK_WAIT_MS);
    const { sheet, ...facts } = result;
    const { path, ...shape } = sheet;
    return {
      content: [{ type: "text" as const, text: JSON.stringify({ asset_id: songId, ...facts, sheet: { ...shape, reading: CHECK_SHEET_READING } }) }],
      images: [await sheetImage(path)],
    };
  });
}

function status(engine: Engine, songId: string, args: LyricVideoArgs): ToolResult {
  const request = args.request_id ? readLyricRenderRequest(engine, args.request_id) : null;
  if (args.request_id && (!request || request.songArtifactId !== songId)) throw new LyricVideoInputError(`There is no lyric video render ${args.request_id} for this song.`);
  const found: LyricRenderStatus | null = request ? lyricRenderStatus(engine, request) : latestLyricRender(engine, songId);
  if (!found) throw new LyricVideoInputError("This song has no lyric video render yet.");
  return json({ asset_id: songId, ...found });
}

async function run(engine: Engine, op: LyricVideoOp, songId: string, args: LyricVideoArgs): Promise<ToolResult> {
  if (op === "draft") return draft(engine, songId, args);
  if (op === "update") return update(engine, songId, args);
  if (op === "audit") return audit(engine, songId);
  if (op === "devices") return devices(args);
  if (op === "check") return check(engine, songId, args);
  if (op === "render") return render(engine, songId, args);
  if (op === "status") return status(engine, songId, args);
  return getBoard(engine, songId);
}

function knownError(error: unknown): boolean {
  return error instanceof LyricVideoInputError || error instanceof LyricRenderRefused || error instanceof SongAnalysisMissing;
}

export function lyricVideoDef(engine: Engine): ToolDef {
  return {
    name: "lyric_video",
    description:
      "Make a lyric music video for a song from the analysis analyze_song keeps on it (beats, sections, hits, timed words and display lines). draft, audit, check and render refuse while that analysis is missing, has no timed words or is stale (the song, its stems, its lyric or display sheet or its corrections changed since), naming the analyze_song call to make. get reads the storyboard; draft writes a first one with shots cut on beats and each lyric line typed; update edits shots, their sources (footage segments, a still or nothing for a drawn shot) and their devices against the storyboard revision; audit lists the shots to fix; devices lists the device kinds the engine draws, with their params and an example each; check boots the engine with the storyboard and returns its warnings, missing media, the lyric gate, the layers at each shot's middle frame and a picture of one frame per shot, without saving anything; render draws every frame with Claudia's lyric engine, encodes a BT.709 H.264 master with the song, checks that no media is missing, every lyric token is on screen, the encode is right and nothing flashes more than 3 times a second, then places the video in a new cell beside the song; a later render replaces the video in that cell and keeps the earlier ones as its versions. Rendering runs in the background: follow it with status, which reports frames done and an estimate of the time left after every chunk. Drawn frames are kept with the song until the video is saved, keyed by the storyboard revision, the analysis, the footage, the size, the frame rate and the engine version: render again with the same request_id after a failure, a cancel or a restart and only the missing frames are drawn, while any change to those inputs draws every frame again. All ops are free.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    schema,
    handler: async (input) => {
      const args = input as unknown as LyricVideoArgs;
      try {
        const songId = resolveVideoAssetReference(engine, args.asset_id, args.notebook_id, "Song");
        return await run(engine, args.op ?? "get", songId, args);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return errorResult(knownError(error) ? message : `lyric_video failed: ${message}`);
      }
    },
  };
}
