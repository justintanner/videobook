import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Engine } from "videobook-engine";
import { closeEngineForTest, createEngineForTest } from "../engine.js";
import { readFileAtCommitDef } from "../tools/read-file-at-commit.js";
import { BOARD_FILE, readBoard, writeBoard } from "./board-store.js";
import { draftBoard } from "./draft.js";
import type { BoardDocument } from "./model.js";
import { demoAnalysis } from "./test-analysis.js";

describe("lyric video board store", () => {
  let root: string;
  let engine: Engine;
  let songId: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-lyric-board-"));
    engine = createEngineForTest(root);
    const song = await engine.artifacts.create("audio", "song");
    if (!song.ok) throw new Error(song.error.message);
    songId = song.value.artifactId;
  });

  afterEach(async () => {
    closeEngineForTest(root, engine);
    await rm(root, { recursive: true, force: true });
  });

  function board(): BoardDocument {
    return draftBoard(demoAnalysis(), { songArtifactId: songId, pace: "quick", size: { width: 640, height: 360 } });
  }

  async function readAtCommit(commit: string): Promise<unknown> {
    const result = await readFileAtCommitDef(engine).handler({ asset_id: songId, filename: BOARD_FILE, commit_hash: commit, book_id: "test-book" });
    if (result.isError) throw new Error(JSON.stringify(result.content));
    const [content] = result.content;
    if (content?.type !== "text") throw new Error("read_file_at_commit returned no text");
    return JSON.parse(content.text) as unknown;
  }

  it("reads an empty board before the first write", async () => {
    expect(await readBoard(engine, songId)).toEqual({ revision: 0, updatedAt: null, document: null });
  });

  it("round-trips the board through the song asset and keeps every version", async () => {
    const first = board();
    const written = await writeBoard(engine, songId, first, 0);
    if (!written.ok) throw new Error(written.message);
    expect(written).toMatchObject({ ok: true, revision: 1 });
    expect(written.commit).toEqual(expect.any(String));
    expect(await readBoard(engine, songId)).toEqual({ revision: 1, updatedAt: written.updatedAt, document: first });

    const second = { ...first, look: { accent: "#1F6FEB" } };
    const rewritten = await writeBoard(engine, songId, second, 1);
    expect(rewritten).toMatchObject({ ok: true, revision: 2 });
    expect((await readBoard(engine, songId)).document).toEqual(second);
    expect(await readAtCommit(written.commit!)).toEqual({ revision: 1, updatedAt: written.updatedAt, document: first });
  });

  it("refuses a second writer that holds an old revision", async () => {
    expect(await writeBoard(engine, songId, board(), 0)).toMatchObject({ ok: true, revision: 1 });
    expect(await writeBoard(engine, songId, { ...board(), fps: 24 }, 1)).toMatchObject({ ok: true, revision: 2 });
    expect(await writeBoard(engine, songId, { ...board(), fps: 25 }, 1)).toEqual({
      ok: false,
      code: "conflict",
      revision: 2,
      message: "The board is at revision 2, not 1: read it again, then apply the change",
    });
    expect((await readBoard(engine, songId)).document?.fps).toBe(24);
  });

  it("lets only one of two writers that start together win", async () => {
    const results = await Promise.all([24, 25].map((fps) => writeBoard(engine, songId, { ...board(), fps }, 0)));
    expect(results.map((r) => (r.ok ? "ok" : r.code)).sort()).toEqual(["conflict", "ok"]);
    expect((await readBoard(engine, songId)).revision).toBe(1);
  });

  it("changes nothing when the board is invalid or names another song", async () => {
    const negative = board();
    negative.shots[0]!.t0 = -1;
    expect(await writeBoard(engine, songId, negative, 0)).toMatchObject({ ok: false, code: "invalid" });
    expect(await writeBoard(engine, songId, { ...board(), songArtifactId: "another-song" }, 0)).toMatchObject({
      ok: false,
      code: "invalid",
      message: `The board names song another-song, not ${songId}`,
    });
    expect((await readBoard(engine, songId)).revision).toBe(0);
  });

  it("reports a song that does not exist", async () => {
    const missing = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    await expect(readBoard(engine, missing)).rejects.toThrow(`Song ${missing} not found`);
    expect(await writeBoard(engine, missing, { ...board(), songArtifactId: missing }, 0)).toMatchObject({ ok: false, code: "not_found" });
  });

  it("refuses to read a board file that is not a board", async () => {
    const written = await engine.files.write(songId, BOARD_FILE, JSON.stringify({ revision: 1, document: {} }));
    expect(written.ok).toBe(true);
    await expect(readBoard(engine, songId)).rejects.toThrow(`${BOARD_FILE} on ${songId} is not a lyric video board`);
  });
});
