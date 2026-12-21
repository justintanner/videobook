import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import sharp from "sharp";
import type { Engine } from "videobook-engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEngineForTest } from "../engine.js";
import { runFfmpeg } from "../ffmpeg.js";
import { BOARD_FILE } from "../lyric-video/board-store.js";
import type { BoardDocument } from "../lyric-video/model.js";
import { SONG_ANALYSIS_FILE } from "../lyric-video/song-analysis.js";
import { demoSongAnalysisDocument } from "../lyric-video/test-analysis.js";
import { createTestClient } from "../test-client.js";
import { testBudget } from "../test-budget.js";

type TextContent = Array<{ type: string; text: string }>;

interface BoardRead {
  asset_id: string;
  revision: number;
  board: BoardDocument | null;
  analysis: { ready: boolean; duration?: number; problem?: string };
  render: { status: string } | null;
}

interface Saved {
  status: "saved";
  revision: number;
  board: BoardDocument;
}

interface AuditRead {
  revision: number;
  ok: boolean;
  gates: Array<{ gate: string; ok: boolean; shots: string[] }>;
}

const BOOK = "lyric-video-tool-book";

describe("lyric_video", () => {
  let client: Client;
  let engine: Engine;
  let tempDir = "";
  let songId = "";
  let bareSongId = "";
  let imageId = "";

  async function call(args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
    const result = await client.callTool({ name: "lyric_video", arguments: { book_id: BOOK, asset_id: songId, ...args } });
    return { isError: result.isError === true, text: (result.content as TextContent)[0]!.text };
  }

  async function ok<T>(args: Record<string, unknown>): Promise<T> {
    const result = await call(args);
    if (result.isError) throw new Error(result.text);
    return JSON.parse(result.text) as T;
  }

  async function refused(args: Record<string, unknown>): Promise<string> {
    const result = await call(args);
    expect(result.isError).toBe(true);
    return result.text;
  }

  async function storedBoardBytes(): Promise<string> {
    const read = await engine.files.read(songId, BOARD_FILE);
    if (!read.ok) throw new Error(read.error.message);
    return read.value.toString("utf8");
  }

  async function audioAsset(label: string): Promise<string> {
    const created = await engine.artifacts.create("audio", label);
    if (!created.ok) throw new Error(created.error.message);
    const wav = join(tempDir, `${created.value.artifactId}.wav`);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=44100:duration=8", wav]);
    const written = await engine.files.write(created.value.artifactId, "original.wav", await readFile(wav));
    if (!written.ok) throw new Error(written.error.message);
    return created.value.artifactId;
  }

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videobook-lyric-video-tool-"));
    client = await createTestClient(tempDir);
    engine = createEngineForTest(tempDir);
    await client.callTool({ name: "create_project", arguments: { book_id: BOOK } });
    songId = await audioAsset("Demo song");
    bareSongId = await audioAsset("Unanalysed song");
    const analysis = await engine.files.write(songId, SONG_ANALYSIS_FILE, JSON.stringify(demoSongAnalysisDocument(songId)));
    if (!analysis.ok) throw new Error(analysis.error.message);
    const image = await engine.artifacts.create("image", "Blue plate");
    if (!image.ok) throw new Error(image.error.message);
    imageId = image.value.artifactId;
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 40, b: 200 } } }).png().toBuffer();
    const pngWritten = await engine.files.write(imageId, "original.png", png);
    if (!pngWritten.ok) throw new Error(pngWritten.error.message);
  }, testBudget(60_000));

  afterAll(async () => {
    await client?.close();
    if (tempDir) await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("is listed among the tools", async () => {
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toContain("lyric_video");
  });

  it("reads an empty storyboard and says whether the song's analysis is ready", async () => {
    await expect(ok<BoardRead>({})).resolves.toMatchObject({ asset_id: songId, revision: 0, board: null, analysis: { ready: true, duration: 8 }, render: null });
    const bare = await ok<BoardRead>({ asset_id: bareSongId });
    expect(bare.analysis.ready).toBe(false);
    expect(bare.analysis.problem).toContain("has no lyric analysis");
    expect(await refused({ asset_id: bareSongId, op: "draft" })).toContain("has no lyric analysis");
    expect(await refused({ op: "status" })).toBe("This song has no lyric video render yet.");
    expect(await refused({ op: "render" })).toBe("This song has no lyric video board yet: draft one first.");
  });

  it("drafts a storyboard on beats, refuses to overwrite it without its revision and audits it", async () => {
    const drafted = await ok<Saved>({ op: "draft", pace: "studio" });
    expect(drafted.revision).toBe(1);
    expect(drafted.board.songArtifactId).toBe(songId);
    expect(drafted.board.shots.length).toBeGreaterThan(1);
    expect(drafted.board.shots[0]!.t0).toBe(0);
    expect(drafted.board.shots.at(-1)!.t1).toBe(8);

    expect(await refused({ op: "draft" })).toContain("Nothing was saved");
    expect((await ok<BoardRead>({})).revision).toBe(1);

    const audit = await ok<AuditRead>({ op: "audit" });
    expect(audit.revision).toBe(1);
    expect(Object.fromEntries(audit.gates.map((gate) => [gate.gate, gate.ok]))).toMatchObject({ tile: true, cuts: true, words_typed: true, todo: true, sources: false });
  });

  it("changes nothing on a stale revision, an unknown or invalid shot, or a bad document", async () => {
    const before = await storedBoardBytes();
    const { revision, board } = await ok<BoardRead>({});
    const firstShot = board!.shots[0]!.id;

    expect(await refused({ op: "update", expected_revision: revision - 1, edits: [{ op: "set_shot", shot: firstShot, fields: { camera: "static" } }] }))
      .toContain("Nothing was saved");
    expect(await refused({ op: "update", expected_revision: revision, edits: [{ op: "set_shot", shot: "nope", fields: { camera: "static" } }] }))
      .toBe("Nothing was saved: edit 0: there is no shot nope");
    expect(await refused({ op: "update", expected_revision: revision, edits: [
      { op: "set_shot", shot: firstShot, fields: { camera: "static" } },
      { op: "set_shot", shot: firstShot, fields: { t1: -2 } },
    ] })).toContain("Nothing was saved");
    expect(await refused({ op: "update", expected_revision: revision, document: { ...board!, version: 2 } })).toContain("Nothing was saved");
    expect(await refused({ op: "update", expected_revision: revision })).toBe("update needs either edits or document, not both.");
    expect(await refused({ op: "update", edits: [{ op: "set_shot", shot: firstShot, fields: { camera: "static" } }] })).toBe("update needs expected_revision from get.");

    expect(await storedBoardBytes()).toBe(before);
  });

  it("saves edits and a whole document against the revision, and a source the audit then accepts", async () => {
    const { revision, board } = await ok<BoardRead>({});
    const shots = board!.shots.map((shot) => shot.id);
    const saved = await ok<Saved>({
      op: "update",
      expected_revision: revision,
      edits: [
        ...shots.map((shot) => ({ op: "set_source", shot, source: { kind: "image", artifactId: imageId } })),
        { op: "set_shot", shot: shots[0], fields: { camera: "static" } },
      ],
    });
    expect(saved.revision).toBe(revision + 1);
    expect(saved.board.shots[0]).toMatchObject({ camera: "static", source: { kind: "image", artifactId: imageId } });
    const audit = await ok<AuditRead>({ op: "audit" });
    expect(audit.gates.find((gate) => gate.gate === "sources")).toMatchObject({ ok: true, shots: [] });

    const replaced = await ok<Saved>({ op: "update", expected_revision: saved.revision, document: { ...saved.board, size: { width: 360, height: 640 }, fps: 24 } });
    expect(replaced.revision).toBe(saved.revision + 1);
    expect((await ok<BoardRead>({})).board).toMatchObject({ size: { width: 360, height: 640 }, fps: 24 });
  });

  it("refuses a render of a stale revision or a frame size the encoder cannot take, and queues nothing", async () => {
    const { revision } = await ok<BoardRead>({});
    expect(await refused({ op: "render", expected_revision: revision - 1 })).toContain(`The board is at revision ${revision}`);
    expect(await refused({ op: "render", size: { width: 361, height: 640 } })).toContain("render size or fps is not valid");
    expect(await refused({ op: "status" })).toBe("This song has no lyric video render yet.");
    expect(engine.jobs.queue.list({ type: "render_lyric_video", limit: 10 })).toEqual([]);
  });

  it("refuses a check with no storyboard, no shots or no analysis, before queueing anything", async () => {
    expect(await refused({ asset_id: bareSongId, op: "check" })).toBe("This song has no storyboard yet: draft one first.");
    const empty = { version: 1, songArtifactId: bareSongId, fps: 24, size: { width: 360, height: 640 }, look: {}, shots: [] };
    const saved = await ok<Saved>({ asset_id: bareSongId, op: "update", expected_revision: 0, document: empty });
    expect(await refused({ asset_id: bareSongId, op: "check" })).toBe("The storyboard has no shots to check.");
    await ok<Saved>({ asset_id: bareSongId, op: "update", expected_revision: saved.revision, document: { ...empty, shots: [{ id: "s001", t0: 0, t1: 8 }] } });
    expect(await refused({ asset_id: bareSongId, op: "check" })).toContain("has no lyric analysis");
    expect(engine.jobs.queue.list({ type: "check_lyric_video", limit: 10 })).toEqual([]);
  });
});
