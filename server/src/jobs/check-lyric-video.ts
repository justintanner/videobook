import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Engine } from "videobook-engine";
import type { SheetTile } from "../frame-sheet.js";
import { composeFrameSheet } from "../frame-sheet.js";
import { readBoard } from "../lyric-video/board-store.js";
import type { CheckPlan, LyricCheckReport } from "../lyric-video/check.js";
import { checkPlan, checkReport, checkSheetLayout, checkTileLabel, LYRIC_VIDEO_CHECK_JOB, LYRIC_VIDEO_DEVICES_JOB } from "../lyric-video/check.js";
import { deviceCatalogue } from "../lyric-video/devices.js";
import { gateLines } from "../lyric-video/export.js";
import type { LyricTimeFrame } from "../lyric-video/frames.js";
import { renderLyricTimes } from "../lyric-video/frames.js";
import { boardMedia, songMedia } from "../lyric-video/media.js";
import type { BoardDocument } from "../lyric-video/model.js";
import { readSongAnalysis } from "../lyric-video/song-analysis.js";
import { withStagedLyricProject } from "../lyric-video/stage.js";
import { registerJobHandler } from "../queue.js";
import { getSharedBundleLocation } from "../remotion/shared-bundle.js";

const SHEET_FILE = "sheet.jpg";

interface CheckLyricVideoPayload {
  bookId: string;
  sourceAssetId: string;
  scratchDir: string;
}

export interface CheckSheet {
  path: string;
  columns: number;
  rows: number;
  tile_width: number;
  tile_height: number;
  width: number;
  height: number;
}

export interface LyricVideoCheckResult extends LyricCheckReport {
  revision: number;
  frames_drawn: number;
  sheet: CheckSheet;
}

async function shotSheet(scratchDir: string, board: BoardDocument, plan: CheckPlan, frames: readonly LyricTimeFrame[]): Promise<CheckSheet> {
  const pictures = new Map(plan.frames.map((frame, index) => [frame, frames[index]!.jpeg]));
  const tiles: SheetTile[] = [];
  for (const [index, shot] of plan.shots.entries()) {
    const path = join(scratchDir, `shot-${index + 1}.jpg`);
    await writeFile(path, pictures.get(shot.frame)!);
    tiles.push({ path, label: checkTileLabel(shot) });
  }
  const layout = checkSheetLayout(tiles.length, board.size);
  const sheet = await composeFrameSheet(tiles, layout);
  const path = join(scratchDir, SHEET_FILE);
  await writeFile(path, sheet.jpeg);
  return { path, columns: sheet.columns, rows: sheet.rows, tile_width: layout.tileWidth, tile_height: layout.tileHeight, width: sheet.width, height: sheet.height };
}

async function checkLyricVideo(engine: Engine, payload: CheckLyricVideoPayload, signal: AbortSignal): Promise<LyricVideoCheckResult> {
  const songId = payload.sourceAssetId;
  const stored = await readBoard(engine, songId);
  const board = stored.document;
  if (!board) throw new Error("This song has no storyboard yet: draft one first.");
  if (board.shots.length === 0) throw new Error("The storyboard has no shots to check.");
  const song = await songMedia(engine, songId);
  const analysis = await readSongAnalysis(engine, songId);
  const lines = gateLines(analysis.analysis);
  const plan = checkPlan(board, lines);
  const media = await boardMedia(engine, board);
  return withStagedLyricProject(board, analysis.analysis, media.sources, {
    bundleDir: await getSharedBundleLocation(),
    requestId: `check-${randomUUID()}`,
    title: song.label,
    signal,
    frames: plan.frames,
  }, async (project) => {
    const times = plan.frames.map((frame) => frame / board.fps);
    const rendered = await renderLyricTimes(project.dir, times, { width: board.size.width, height: board.size.height, fps: board.fps }, signal);
    const probes = rendered.frames.flatMap((entry, index) => (entry.probe ? [{ ...entry.probe, frame: plan.frames[index]! }] : []));
    const report = checkReport({
      board,
      lines,
      plan,
      probes,
      info: rendered.info,
      warnings: project.exported.warnings,
      unresolved: project.exported.unresolved,
      shortClips: project.shortClips,
    });
    const sheet = await shotSheet(payload.scratchDir, board, plan, rendered.frames);
    return { ...report, revision: stored.revision, frames_drawn: plan.frames.length, sheet };
  });
}

export function registerCheckLyricVideoJobs(engine: Engine): void {
  registerJobHandler(LYRIC_VIDEO_CHECK_JOB, (input, ctx) => checkLyricVideo(engine, input as unknown as CheckLyricVideoPayload, ctx.signal));
  registerJobHandler(LYRIC_VIDEO_DEVICES_JOB, (_input, ctx) => deviceCatalogue(ctx.signal));
}
