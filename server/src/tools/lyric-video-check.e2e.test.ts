import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import sharp from "sharp";
import type { Engine } from "videobook-engine";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createEngineForTest } from "../engine.js";
import { probeVideo, runFfmpeg } from "../ffmpeg.js";
import { BOARD_FILE } from "../lyric-video/board-store.js";
import type { BoardDocument } from "../lyric-video/model.js";
import { SONG_ANALYSIS_FILE } from "../lyric-video/song-analysis.js";
import { demoBoard, demoSongAnalysisDocument } from "../lyric-video/test-analysis.js";
import { registerMediaProbe } from "../notebook-media-ops.js";
import { queue, waitForBookQueuesIdleForTests } from "../queue.js";
import { createTestClient } from "../test-client.js";
import { testBudget } from "../test-budget.js";

const WIDTH = 360;
const HEIGHT = 640;
const FPS = 24;
const SECONDS = 8;
const BOOK = "lyric-video-check-book";

type Content = Array<{ type: string; text?: string; data?: string; mimeType?: string }>;

interface Called {
  text: string;
  images: Array<{ data: string; mimeType: string }>;
}

interface DevicesRead {
  vendored_commit: string;
  cached: boolean;
  count: number;
  kinds: Array<{ kind: string; aliases: string[]; role: string; timing_keys: string[]; params: Record<string, unknown>; example: Record<string, unknown> | null; doc: string | null }>;
}

interface CheckRead {
  asset_id: string;
  revision: number;
  ok: boolean;
  lyric_gate: string;
  not_on_screen: Array<{ txt: string; line: number | null; t0: number }>;
  warnings: string[];
  errors: string[];
  missing_media: string[];
  fonts_failed: string[];
  layer_rule: number;
  shots: Array<{ id: string; t: number; layers: number; layer_names: string[] }>;
  frames_drawn: number;
  sheet: { columns: number; rows: number; tile_width: number; tile_height: number; width: number; height: number; reading: string };
}

interface BookState {
  artifacts: string[];
  songHistory: number;
  board: string;
  settings: string;
  songWork: string;
}

describe("lyric_video devices and check", () => {
  let client: Client;
  let engine: Engine;
  let tempDir = "";
  let songId = "";
  let videoId = "";
  let imageId = "";
  let revision = 0;

  async function callRaw(args: Record<string, unknown>): Promise<Called> {
    const result = await client.callTool({ name: "lyric_video", arguments: { book_id: BOOK, asset_id: songId, ...args } });
    const content = result.content as Content;
    const text = content.find((part) => part.type === "text")?.text ?? "";
    if (result.isError) throw new Error(text);
    return { text, images: content.filter((part) => part.type === "image").map((part) => ({ data: part.data!, mimeType: part.mimeType! })) };
  }

  async function call<T>(args: Record<string, unknown>): Promise<T> {
    return JSON.parse((await callRaw(args)).text) as T;
  }

  async function asset(kind: "audio" | "video" | "image", label: string, name: string, bytes: Buffer): Promise<string> {
    const created = await engine.artifacts.create(kind, label);
    if (!created.ok) throw new Error(created.error.message);
    const written = await engine.files.write(created.value.artifactId, name, bytes);
    if (!written.ok) throw new Error(written.error.message);
    return created.value.artifactId;
  }

  function cleanBoard(): BoardDocument {
    const document = demoBoard({ width: WIDTH, height: HEIGHT }, FPS);
    document.songArtifactId = songId;
    document.shots = document.shots.map((shot) => ({ ...shot, transition_in: "cut", subject_uv: [0.3, 0.2, 0.4, 0.6], devices: [] }));
    document.shots[2]!.devices = [{ kind: "stamp", key: "B", anchor: { slot: "center" }, params: { text: "DONE", size: 40 } }];
    document.shots[0]!.source = { kind: "video", segments: [{ at: 0, artifactId: videoId, inSeconds: 0 }] };
    document.shots[1]!.source = { kind: "image", artifactId: imageId };
    document.shots[2]!.source = { kind: "none" };
    return document;
  }

  async function save(document: BoardDocument): Promise<void> {
    const saved = await call<{ revision: number }>({ op: "update", expected_revision: revision, document });
    revision = saved.revision;
  }

  async function bookState(): Promise<BookState> {
    const board = await engine.files.read(songId, BOARD_FILE);
    if (!board.ok) throw new Error(board.error.message);
    const work = engine.jobs.artifactWork.read(songId);
    return {
      artifacts: engine.artifacts.list().map((artifact) => artifact.artifactId).sort(),
      songHistory: engine.history.artifact(songId, 1_000).length,
      board: board.value.toString("utf8"),
      settings: JSON.stringify([engine.settings.get(`lyric-video.render.${songId}`), engine.settings.get(`lyric-video.requests.${songId}`)]),
      songWork: JSON.stringify(work.ok ? work.value : work.error.message),
    };
  }

  beforeAll(async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ELEVENLABS_API_KEY", "");
    tempDir = await mkdtemp(join(tmpdir(), "videobook-lyric-video-check-"));
    await queue.start();
    client = await createTestClient(tempDir);
    engine = createEngineForTest(tempDir);
    await client.callTool({ name: "create_project", arguments: { book_id: BOOK } });

    const song = join(tempDir, "song.wav");
    await runFfmpeg(["-y", "-f", "lavfi", "-i", `sine=frequency=220:sample_rate=44100:duration=${SECONDS}`, song]);
    songId = await asset("audio", "Demo song", "original.wav", await readFile(song));
    const analysis = await engine.files.write(songId, SONG_ANALYSIS_FILE, JSON.stringify(demoSongAnalysisDocument(songId)));
    if (!analysis.ok) throw new Error(analysis.error.message);

    const footage = join(tempDir, "red.mp4");
    await runFfmpeg(["-y", "-f", "lavfi", "-i", `testsrc2=s=${WIDTH}x${HEIGHT}:r=${FPS}:d=${SECONDS}`, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", footage]);
    videoId = await asset("video", "Footage", "original.mp4", await readFile(footage));
    await registerMediaProbe(engine, videoId, "original.mp4", await probeVideo(footage));
    imageId = await asset("image", "Blue still", "original.png", await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: { r: 30, g: 60, b: 210 } } }).png().toBuffer());
    await save(cleanBoard());
  }, testBudget(300_000));

  afterAll(async () => {
    vi.unstubAllEnvs();
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(60_000) }).catch(() => undefined);
    await client?.close();
    await queue.stop();
    if (tempDir) await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("lists the engine's device kinds with their params and an example, booting the engine once", async () => {
    const first = await call<DevicesRead>({ op: "devices" });
    expect(first.cached).toBe(false);
    expect(first.vendored_commit).toMatch(/^[0-9a-f]{40}$/);
    expect(first.count).toBe(first.kinds.length);
    const kinds = new Map(first.kinds.map((device) => [device.kind, device]));
    for (const kind of ["callout", "counter", "stamp", "ui.chip", "cv.lock", "title.card"]) {
      const device = kinds.get(kind);
      expect(device, kind).toBeDefined();
      expect(typeof device!.params).toBe("object");
      expect(device!.example).toMatchObject({ kind });
      expect(device!.timing_keys.length).toBeGreaterThan(0);
    }
    expect(kinds.get("stamp")).toMatchObject({ role: "hero", aliases: ["rubber.stamp", "slap"], params: { text: "APPROVED" } });

    const started = Date.now();
    const second = await call<DevicesRead>({ op: "devices" });
    expect(second.cached).toBe(true);
    expect(second.kinds).toEqual(first.kinds);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(engine.jobs.queue.list({ type: "lyric_video_devices", limit: 10 })).toHaveLength(1);
  }, testBudget(300_000));

  it("checks a clean storyboard: no warnings, every token on screen and a tile per shot, saving nothing", async () => {
    const before = await bookState();
    const { text, images } = await callRaw({ op: "check" });
    const result = JSON.parse(text) as CheckRead;

    expect(result).toMatchObject({ asset_id: songId, revision, ok: true, lyric_gate: "6/6", not_on_screen: [], warnings: [], errors: [], missing_media: [], fonts_failed: [] });
    expect(result.shots.map((shot) => shot.id)).toEqual(["s001", "s002", "s003"]);
    expect(result.shots.map((shot) => shot.t)).toEqual([1.5, 4.5, 7]);
    expect(result.shots.every((shot) => shot.layers >= result.layer_rule)).toBe(true);
    expect(result.frames_drawn).toBeLessThan(SECONDS * FPS);
    expect(images).toHaveLength(1);
    expect(images[0]!.mimeType).toBe("image/jpeg");
    const sheet = await sharp(Buffer.from(images[0]!.data, "base64")).metadata();
    expect([sheet.width, sheet.height]).toEqual([result.sheet.width, result.sheet.height]);
    expect([result.sheet.columns, result.sheet.rows]).toEqual([3, 1]);

    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(60_000) });
    expect(await bookState()).toEqual(before);
  }, testBudget(300_000));

  it("names an unknown device, a word not sung in its shot and a missing image, and still returns the picture", async () => {
    const document = cleanBoard();
    document.shots[0]!.devices = [{ kind: "stamp", key: "W", anchor: { slot: "center" }, params: { word: "Render", text: "LATE" } }];
    document.shots[1]!.source = { kind: "image", artifactId: randomUUID() };
    document.shots[2]!.devices = [{ kind: "demo-not-registered", anchor: "subject", params: {}, key: "B" }];
    await save(document);
    const before = await bookState();

    const { text, images } = await callRaw({ op: "check" });
    const result = JSON.parse(text) as CheckRead;

    expect(result.ok).toBe(false);
    expect(result.revision).toBe(revision);
    expect(result.warnings).toEqual(expect.arrayContaining([
      "s003: unknown device kind 'demo-not-registered' (see engine/DEVICES.md for the list)",
      expect.stringMatching(/^s001: stamp: word "?Render"? is sung at 4\.00 s, outside the shot \(0\.00–3\.00 s\)/u),
      expect.stringMatching(/^s002: .* has no image file to stage$/u),
    ]));
    expect(result.missing_media).toEqual([expect.stringMatching(/^plates\/img-1\.jpg/u)]);
    expect(images).toHaveLength(1);

    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(60_000) });
    expect(await bookState()).toEqual(before);
  }, testBudget(300_000));
});
