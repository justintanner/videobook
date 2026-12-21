import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LyricFrameProbe } from "../remotion/lyric-video/types.js";
import type { LyricFrameStore, LyricFramesInputs } from "./frame-store.js";
import { lyricFramesFingerprint, lyricFramesRoot, removeLyricFrameStore, withLyricFrameStore } from "./frame-store.js";
import { LYRIC_INFO_FILE, lyricFrameName, lyricProbeName } from "./frames.js";

const INPUTS: LyricFramesInputs = {
  boardRevision: 3,
  analysisKey: "analysis-key",
  footage: { "clip-a": "a".repeat(64), "still-b": "b".repeat(64) },
  size: { width: 360, height: 640 },
  fps: 24,
  vendoredCommit: "c".repeat(40),
  title: "Demo song",
};

function probe(frame: number): LyricFrameProbe {
  return { frame, t: frame / 24, drawn: [`${(frame / 24).toFixed(2)}`], layers: { count: 3 }, missing: [] };
}

describe("lyric video frame store", () => {
  let songDir = "";

  beforeEach(async () => {
    songDir = await mkdtemp(join(tmpdir(), "videobook-lyric-frame-store-"));
  });

  afterEach(async () => {
    await rm(songDir, { recursive: true, force: true });
  });

  async function storeFrame(dir: string, frame: number, parts: { picture?: boolean; probe?: string } = {}): Promise<void> {
    if (parts.picture !== false) await writeFile(join(dir, lyricFrameName(frame)), "jpeg");
    await writeFile(join(dir, lyricProbeName(frame)), parts.probe ?? JSON.stringify(probe(frame)));
  }

  function open(inputs: LyricFramesInputs, total: number): Promise<LyricFrameStore> {
    return withLyricFrameStore(songDir, inputs, total, async (store) => store);
  }

  it("keys the frames by every input that changes a frame, ignoring the order of the footage", () => {
    const base = lyricFramesFingerprint(INPUTS);
    expect(base).toMatch(/^[0-9a-f]{32}$/);
    expect(lyricFramesFingerprint({ ...INPUTS, footage: { "still-b": "b".repeat(64), "clip-a": "a".repeat(64) } })).toBe(base);
    const changed: LyricFramesInputs[] = [
      { ...INPUTS, boardRevision: 4 },
      { ...INPUTS, analysisKey: "another-analysis" },
      { ...INPUTS, footage: { ...INPUTS.footage, "clip-a": "d".repeat(64) } },
      { ...INPUTS, footage: { ...INPUTS.footage, "clip-e": "e".repeat(64) } },
      { ...INPUTS, size: { width: 1080, height: 1920 } },
      { ...INPUTS, fps: 30 },
      { ...INPUTS, vendoredCommit: "f".repeat(40) },
      { ...INPUTS, title: "Another title" },
    ];
    const fingerprints = changed.map(lyricFramesFingerprint);
    expect(new Set([base, ...fingerprints]).size).toBe(changed.length + 1);
  });

  it("starts with every frame missing and records its inputs", async () => {
    const store = await open(INPUTS, 5);
    expect(store.dir).toBe(join(lyricFramesRoot(songDir), lyricFramesFingerprint(INPUTS)));
    expect(store).toMatchObject({ total: 5, missing: [0, 1, 2, 3, 4], probes: [], info: null });
    expect(JSON.parse(await readFile(join(store.dir, "inputs.json"), "utf8"))).toMatchObject({ format: 1, boardRevision: 3, fps: 24 });
  });

  it("counts a frame as drawn only when its picture and its probe are both stored", async () => {
    const { dir } = await open(INPUTS, 6);
    await writeFile(join(dir, LYRIC_INFO_FILE), JSON.stringify({ ready: true }));
    await storeFrame(dir, 0);
    await storeFrame(dir, 1, { picture: false });
    await writeFile(join(dir, lyricFrameName(2)), "jpeg");
    await storeFrame(dir, 3, { probe: "{not json" });
    await storeFrame(dir, 4, { probe: JSON.stringify(probe(9)) });
    await storeFrame(dir, 5);

    const store = await open(INPUTS, 6);
    expect(store.missing).toEqual([1, 2, 3, 4]);
    expect(store.probes).toEqual([probe(0), probe(5)]);
    expect(store.info).toEqual({ ready: true });
  });

  it("draws frame 0 again when every frame is stored but the engine's report is not", async () => {
    const { dir } = await open(INPUTS, 3);
    for (const frame of [0, 1, 2]) await storeFrame(dir, frame);
    const store = await open(INPUTS, 3);
    expect(store.missing).toEqual([0]);
    expect(store.probes.map((stored) => stored.frame)).toEqual([1, 2]);
  });

  it("discards the frames of other inputs, except those a running render holds", async () => {
    const first = await open(INPUTS, 2);
    await storeFrame(first.dir, 0);
    const held = { ...INPUTS, fps: 30 };
    await withLyricFrameStore(songDir, held, 2, async (heldStore) => {
      expect(existsSync(first.dir)).toBe(false);
      await storeFrame(heldStore.dir, 0);
      const other = await open({ ...INPUTS, title: "Renamed" }, 2);
      expect(existsSync(heldStore.dir)).toBe(true);
      expect((await readdir(lyricFramesRoot(songDir))).sort()).toEqual([heldStore.fingerprint, other.fingerprint].sort());
    });
    await open(INPUTS, 2);
    expect(await readdir(lyricFramesRoot(songDir))).toEqual([lyricFramesFingerprint(INPUTS)]);
  });

  it("keeps the frames for another render of the same inputs when one of them finishes", async () => {
    await withLyricFrameStore(songDir, INPUTS, 1, async (outer) => {
      await storeFrame(outer.dir, 0);
      await withLyricFrameStore(songDir, INPUTS, 1, async (inner) => {
        await removeLyricFrameStore(inner);
        expect(existsSync(inner.dir)).toBe(true);
      });
      await removeLyricFrameStore(outer);
      expect(existsSync(outer.dir)).toBe(false);
    });
  });
});
