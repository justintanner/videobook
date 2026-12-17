import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import type { Engine } from "videobook-engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEngineForTest } from "../engine.js";
import { runFfmpeg } from "../ffmpeg.js";
import { toolSpendsMoney } from "../paid-tools.js";
import { waitForBookQueuesIdleForTests } from "../queue.js";
import { createTestClient } from "../test-client.js";
import { testBudget } from "../test-budget.js";

type Window = { start: number; rms_db: number; peak_db: number };

type AddedSpan = {
  start: number;
  end: number;
  rms_db: number;
  peak_db: number;
  bed_rms_db: number;
  against_bed_db: number | null;
  against_bed_ratio: number | null;
};

type LevelsAnswer = {
  asset_id: string;
  start_seconds: number;
  duration_seconds: number;
  overall: { rms_db: number; peak_db: number };
  loudest_window: Window;
  window_seconds: number;
  windows: Window[];
  compared_with?: { commit?: string; asset_id?: string; lag_seconds: number; compared_seconds: number; added_seconds: number; added: AddedSpan[] };
  reading: string;
};

function text(result: { content?: unknown }): string {
  return (result.content as Array<{ text: string }>)[0]!.text;
}

function answerOf(result: { content?: unknown }): LevelsAnswer {
  return JSON.parse(text(result)) as LevelsAnswer;
}

describe("audio_levels tool", () => {
  let dir = "";
  let client: Client;
  let engine: Engine;
  let bookId = "";
  let toneVideo = "";
  let silentVideo = "";

  async function addAsset(kind: "video" | "audio", label: string, filename: string, fixture: string): Promise<string> {
    const asset = await engine.artifacts.create(kind, label);
    if (!asset.ok) throw new Error(asset.error.message);
    const written = await engine.files.write(asset.value.artifactId, filename, await readFile(fixture));
    if (!written.ok) throw new Error(written.error.message);
    return asset.value.artifactId;
  }

  async function levels(args: Record<string, unknown>): Promise<LevelsAnswer> {
    const result = await client.callTool({ name: "audio_levels", arguments: { book_id: bookId, ...args } });
    expect(result.isError, text(result)).toBeFalsy();
    return answerOf(result);
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "videobook-audio-levels-tool-"));
    toneVideo = join(dir, "tone.mp4");
    silentVideo = join(dir, "silent.mp4");
    await runFfmpeg([
      "-y", "-f", "lavfi", "-i", "color=black:size=160x90:rate=24:duration=4",
      "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=4",
      "-filter_complex", "[1:a]volume=volume='if(lt(t,2),0.1,0.5)':eval=frame[a]",
      "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-b:a", "192k", "-shortest", toneVideo,
    ]);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=black:size=160x90:rate=24:duration=3", "-c:v", "libx264", "-preset", "ultrafast", "-an", silentVideo]);
    engine = createEngineForTest(dir);
    bookId = engine.book.get().bookId;
    client = await createTestClient(dir);
  }, testBudget(60_000));

  afterAll(async () => {
    await client?.close();
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("is free and listed as read-only", async () => {
    expect(toolSpendsMoney("audio_levels")).toBe(false);
    const tool = (await client.listTools()).tools.find((entry) => entry.name === "audio_levels");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it("measures the overall level, the peak and each window of a video's sound", async () => {
    const assetId = await addAsset("video", "Tone", "original.mp4", toneVideo);
    await waitForBookQueuesIdleForTests();
    const names = (await engine.files.manifest(assetId)).ok ? engine.history.artifact(assetId, 1_000).length : 0;
    const answer = await levels({ asset_id: assetId, window_seconds: 1 });
    expect(answer).toMatchObject({ asset_id: assetId, start_seconds: 0, window_seconds: 1 });
    expect(answer.duration_seconds).toBeCloseTo(4, 0);
    expect(answer.windows.slice(0, 4).map((window) => window.start)).toEqual([0, 1, 2, 3]);
    expect(answer.windows[0]!.rms_db).toBeCloseTo(-41, 0);
    expect(answer.windows[3]!.rms_db).toBeCloseTo(-27, 0);
    expect(answer.windows[3]!.rms_db - answer.windows[0]!.rms_db).toBeCloseTo(14, 0);
    expect(answer.loudest_window.start).toBeGreaterThanOrEqual(2);
    expect(answer.overall.peak_db).toBeGreaterThan(answer.overall.rms_db);
    expect(answer.reading).toContain("dBFS");
    expect(answer).not.toHaveProperty("compared_with");
    await waitForBookQueuesIdleForTests();
    expect(engine.history.artifact(assetId, 1_000)).toHaveLength(names);
  }, testBudget(120_000));

  it("measures only the part between start and end, with times from the clip's start", async () => {
    const assetId = await addAsset("video", "Tone part", "original.mp4", toneVideo);
    const answer = await levels({ asset_id: `@${assetId}`, start: "2.5s", end: 3.5, window_seconds: 0.5 });
    expect(answer.start_seconds).toBe(2.5);
    expect(answer.duration_seconds).toBeCloseTo(1, 1);
    expect(answer.windows.map((window) => window.start)).toEqual([2.5, 3]);
    expect(answer.overall.rms_db).toBeCloseTo(-27, 0);
  }, testBudget(120_000));

  it("measures an audio asset", async () => {
    const mp3 = join(dir, "tone.mp3");
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=2", "-af", "volume=0.25", "-c:a", "libmp3lame", "-q:a", "2", mp3]);
    const assetId = await addAsset("audio", "Tone mp3", "original.mp3", mp3);
    const answer = await levels({ asset_id: assetId });
    expect(answer.overall.rms_db).toBeCloseTo(-33, 0);
    expect(answer.windows.length).toBeGreaterThanOrEqual(4);
  }, testBudget(120_000));

  it("lists the sound an output new mix added, against the source it was mixed into", async () => {
    const sourceId = await addAsset("video", "Bed", "original.mp4", toneVideo);
    await waitForBookQueuesIdleForTests();
    const mixed = await client.callTool({ name: "apply_builtin_sfx", arguments: { book_id: bookId, asset_id: sourceId, output: "new", sfx: [{ sound: "ding", timestamp: 2.5, volume: 60 }] } });
    expect(mixed.isError, text(mixed)).toBeFalsy();
    const copyId = (JSON.parse(text(mixed)) as { asset_id: string }).asset_id;
    await waitForBookQueuesIdleForTests();

    const answer = await levels({ asset_id: copyId, before_asset_id: sourceId });
    const compared = answer.compared_with!;
    expect(compared.asset_id).toBe(sourceId);
    expect(Math.abs(compared.lag_seconds)).toBeLessThan(0.1);
    expect(compared.added).toHaveLength(1);
    const [ding] = compared.added;
    expect(ding!.start).toBeGreaterThanOrEqual(2.4);
    expect(ding!.start).toBeLessThanOrEqual(2.65);
    expect(ding!.end).toBeLessThanOrEqual(3.6);
    expect(ding!.bed_rms_db).toBeCloseTo(-27, 0);
    expect(ding!.against_bed_ratio).toBeGreaterThan(0.25);
    expect(ding!.against_bed_db).toBeCloseTo(ding!.rms_db - ding!.bed_rms_db, 0);
    expect(compared.added_seconds).toBeCloseTo(ding!.end - ding!.start, 2);
    expect(answer.reading).toContain("against_bed_ratio");

    const same = await levels({ asset_id: sourceId, before_asset_id: sourceId });
    expect(same.compared_with).toMatchObject({ lag_seconds: 0, added: [], added_seconds: 0 });
  }, testBudget(180_000));

  it("compares an in-place edit with the commit before it", async () => {
    const assetId = await addAsset("video", "In place", "original.mp4", toneVideo);
    await waitForBookQueuesIdleForTests();
    const [before] = engine.history.artifact(assetId);
    const mixed = await client.callTool({ name: "apply_builtin_sfx", arguments: { book_id: bookId, asset_id: assetId, sfx: [{ sound: "pop", timestamp: 1, volume: 100 }] } });
    expect(mixed.isError, text(mixed)).toBeFalsy();
    await waitForBookQueuesIdleForTests();

    const answer = await levels({ asset_id: assetId, before_commit: before!.hash });
    expect(answer.compared_with!.commit).toBe(before!.hash);
    expect(answer.compared_with!.added).toHaveLength(1);
    const [pop] = answer.compared_with!.added;
    expect(pop!.start).toBeGreaterThanOrEqual(0.9);
    expect(pop!.start).toBeLessThanOrEqual(1.15);
    expect(pop!.against_bed_ratio).toBeGreaterThan(1);
  }, testBudget(180_000));

  it("has nothing to compare an added sound with when the earlier version was silent", async () => {
    const assetId = await addAsset("video", "Silent", "original.mp4", silentVideo);
    await waitForBookQueuesIdleForTests();
    const refused = await client.callTool({ name: "audio_levels", arguments: { book_id: bookId, asset_id: assetId } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toBe("Audio levels failed: The asset has no sound to measure");

    const zoomed = await client.callTool({ name: "zoom_video", arguments: { book_id: bookId, asset_id: assetId, output: "new", zooms: [{ start_seconds: 1, end_seconds: 2, sound: "ding", sound_volume: 100 }] } });
    expect(zoomed.isError, text(zoomed)).toBeFalsy();
    const copyId = (JSON.parse(text(zoomed)) as { asset_id: string }).asset_id;
    await waitForBookQueuesIdleForTests();
    const answer = await levels({ asset_id: copyId, before_asset_id: assetId });
    expect(answer.compared_with!.added.length).toBeGreaterThanOrEqual(1);
    expect(answer.compared_with!.added[0]).toMatchObject({ bed_rms_db: -120, against_bed_db: null, against_bed_ratio: null });
  }, testBudget(180_000));

  it.each([
    [{ before_commit: "abc", before_asset_id: "def" }, "Give before_commit or before_asset_id, not both"],
    [{ before_commit: "0000000000000000000000000000000000000000" }, "The earlier version could not be read"],
    [{ start: 3, end: 2 }, "end (2 s) must be after start (3 s)"],
    [{ start: 60 }, "No sound could be read in that range"],
    [{ before_asset_id: "01a00000-0000-7000-8000-000000000000" }, "Audio levels failed:"],
  ])("answers %j with what went wrong", async (request, message) => {
    const assetId = await addAsset("video", "Errors", "original.mp4", toneVideo);
    const result = await client.callTool({ name: "audio_levels", arguments: { book_id: bookId, asset_id: assetId, ...request } });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain(message);
  }, testBudget(120_000));
});
