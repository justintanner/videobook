import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Client } from "@modelcontextprotocol/client";
import sharp from "sharp";
import type { Engine } from "videobook-engine";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createEngineForTest } from "../engine.js";
import { FFMPEG, probeVideo, runFfmpeg } from "../ffmpeg.js";
import { lyricFramesRoot } from "../lyric-video/frame-store.js";
import { configureLyricChunkFramesForTests, lyricFrameName, lyricProbeName } from "../lyric-video/frames.js";
import type { BoardDocument } from "../lyric-video/model.js";
import { demoBoard, writeDemoSongAnalysis } from "../lyric-video/test-analysis.js";
import { registerMediaProbe } from "../notebook-media-ops.js";
import { SONG_ANALYSIS_FILE } from "../song/components.js";
import { queue, waitForBookQueuesIdleForTests } from "../queue.js";
import { getSharedBundleLocation } from "../remotion/shared-bundle.js";
import { createTestClient } from "../test-client.js";
import { testBudget } from "../test-budget.js";

const execFileAsync = promisify(execFile);
const WIDTH = 360;
const HEIGHT = 640;
const FPS = 24;
const SECONDS = 8;
const TOTAL = SECONDS * FPS;
const CHUNK = 48;
const MAX_FRAMES = 1000;
const BOOK = "lyric-video-render-book";
const RED: Rgb = [200, 40, 40];
const BLUE: Rgb = [30, 60, 210];
const GREEN: Rgb = [40, 190, 70];
const STAGES = ["queued", "staging", "frames", "encoding", "checking", "saving", "completed"];

type Rgb = [number, number, number];
type TextContent = Array<{ type: string; text: string }>;

interface RenderStatus {
  request_id: string;
  status: "queued" | "running" | "completed" | "failed";
  stage: string;
  job_id: number;
  output_asset_id: string;
  cell_id: string | null;
  address: string | null;
  frames_done: number;
  frames_total: number;
  frames_reused: number;
  seconds_left: number | null;
  error: string | null;
  result: {
    draft: boolean;
    failures: string[];
    lyric_gate: string;
    missing_media: string[];
    flashes: number;
    encode_verified: boolean;
    frames: number;
    frames_drawn: number;
    frames_reused: number;
  } | null;
}

interface Observed {
  final: RenderStatus;
  stages: string[];
  framesSeenRunning: number;
  drawing: RenderStatus[];
}

describe("lyric_video render", () => {
  let client: Client;
  let engine: Engine;
  let tempDir = "";
  let bundleDir = "";
  let songId = "";
  let videoId = "";
  let imageId = "";
  let notebookId = "";
  let analysisKey = "";

  async function call<T>(args: Record<string, unknown>): Promise<T> {
    const result = await client.callTool({ name: "lyric_video", arguments: { book_id: BOOK, asset_id: songId, notebook_id: notebookId, ...args } });
    const text = (result.content as TextContent)[0]!.text;
    if (result.isError) throw new Error(text);
    return JSON.parse(text) as T;
  }

  async function observe(requestId: string): Promise<Observed> {
    const stages: string[] = [];
    const drawing: RenderStatus[] = [];
    let framesSeenRunning = 0;
    const deadline = Date.now() + testBudget(300_000);
    for (;;) {
      const status = await call<RenderStatus>({ op: "status", request_id: requestId });
      if (stages.at(-1) !== status.stage) stages.push(status.stage);
      if (status.status === "running") framesSeenRunning = Math.max(framesSeenRunning, status.frames_done);
      if (status.status === "running" && status.stage === "frames" && drawing.at(-1)?.frames_done !== status.frames_done) drawing.push(status);
      if (status.status === "completed" || status.status === "failed") return { final: status, stages, framesSeenRunning, drawing };
      if (Date.now() > deadline) throw new Error(`render ${requestId} did not finish: ${JSON.stringify(status)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  async function stopAfterFirstChunk(requestId: string): Promise<RenderStatus> {
    const deadline = Date.now() + testBudget(120_000);
    let running = await call<RenderStatus>({ op: "status", request_id: requestId });
    while (!(running.status === "running" && running.frames_done >= CHUNK)) {
      if (Date.now() > deadline || running.status === "completed" || running.status === "failed") throw new Error(`no chunk drawn before stopping: ${JSON.stringify(running)}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
      running = await call<RenderStatus>({ op: "status", request_id: requestId });
    }
    const cancelled = await client.callTool({ name: "cancel_job", arguments: { book_id: BOOK, job_id: running.job_id } });
    expect(cancelled.isError).not.toBe(true);
    expect((await observe(requestId)).final.status).toBe("failed");
    await expect.poll(() => existsSync(join(bundleDir, `lyric-video-${requestId}`)), { timeout: testBudget(60_000), interval: 200 }).toBe(false);
    return running;
  }

  async function saveBoard(document: BoardDocument): Promise<number> {
    const { revision } = await call<{ revision: number }>({ op: "get" });
    return (await call<{ revision: number }>({ op: "update", expected_revision: revision, document })).revision;
  }

  async function framesRoot(): Promise<string> {
    const manifest = await engine.files.manifest(songId);
    if (!manifest.ok) throw new Error(manifest.error.message);
    return lyricFramesRoot(manifest.value.path);
  }

  async function storedFrameFolders(): Promise<Map<string, number>> {
    const root = await framesRoot();
    const names = existsSync(root) ? await readdir(root) : [];
    const folders = new Map<string, number>();
    for (const name of names) {
      const files = new Set(await readdir(join(root, name)));
      const frames = Array.from({ length: MAX_FRAMES }, (_, frame) => frame).filter((frame) => files.has(lyricFrameName(frame)) && files.has(lyricProbeName(frame)));
      folders.set(name, frames.length);
    }
    return folders;
  }

  async function checksFile(artifactId: string): Promise<{ frames: { total: number; drawn: number; reused: number } }> {
    const checks = await engine.files.read(artifactId, "lyric-video-checks.json");
    if (!checks.ok) throw new Error(checks.error.message);
    return JSON.parse(checks.value.toString()) as { frames: { total: number; drawn: number; reused: number } };
  }

  async function asset(kind: "audio" | "video" | "image", label: string, name: string, bytes: Buffer): Promise<string> {
    const created = await engine.artifacts.create(kind, label);
    if (!created.ok) throw new Error(created.error.message);
    const written = await engine.files.write(created.value.artifactId, name, bytes);
    if (!written.ok) throw new Error(written.error.message);
    return created.value.artifactId;
  }

  async function outputPath(artifactId: string): Promise<string> {
    const manifest = await engine.files.manifest(artifactId);
    if (!manifest.ok) throw new Error(manifest.error.message);
    return join(manifest.value.path, "original.mp4");
  }

  async function frameRgb(path: string, frame: number): Promise<Buffer> {
    const { stdout } = await execFileAsync(FFMPEG, [
      "-v", "error", "-i", path, "-vf", `select=eq(n\\,${frame})`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
    ], { encoding: "buffer", maxBuffer: WIDTH * HEIGHT * 4 });
    return stdout;
  }

  function regionColour(pixels: Buffer, x0: number, y0: number, size: number): Rgb {
    const sum: Rgb = [0, 0, 0];
    for (let y = y0; y < y0 + size; y += 1) {
      for (let x = x0; x < x0 + size; x += 1) {
        const at = (y * WIDTH + x) * 3;
        sum[0] += pixels[at]!;
        sum[1] += pixels[at + 1]!;
        sum[2] += pixels[at + 2]!;
      }
    }
    return sum.map((value) => Math.round(value / (size * size))) as Rgb;
  }

  function distance(a: Rgb, b: Rgb): number {
    return Math.max(...a.map((value, index) => Math.abs(value - b[index]!)));
  }

  function board(): BoardDocument {
    const document = demoBoard({ width: WIDTH, height: HEIGHT }, FPS);
    document.songArtifactId = songId;
    document.shots = document.shots.map((shot) => ({ ...shot, transition_in: "cut", camera: "static" }));
    document.shots[0]!.source = { kind: "video", segments: [{ at: 0, artifactId: videoId, inSeconds: 0 }] };
    document.shots[1]!.source = { kind: "image", artifactId: imageId };
    document.shots[2]!.source = { kind: "none" };
    return document;
  }

  beforeAll(async () => {
    configureLyricChunkFramesForTests(CHUNK);
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ELEVENLABS_API_KEY", "");
    tempDir = await mkdtemp(join(tmpdir(), "videobook-lyric-video-render-"));
    bundleDir = await getSharedBundleLocation();
    await queue.start();
    client = await createTestClient(tempDir);
    engine = createEngineForTest(tempDir);
    await client.callTool({ name: "create_project", arguments: { book_id: BOOK } });

    const song = join(tempDir, "song.wav");
    await runFfmpeg(["-y", "-f", "lavfi", "-i", `sine=frequency=220:sample_rate=44100:duration=${SECONDS}`, "-f", "lavfi", "-i", `sine=frequency=880:sample_rate=44100:duration=${SECONDS}:beep_factor=4`, "-filter_complex", "amix=inputs=2", song]);
    songId = await asset("audio", "Demo song", "original.wav", await readFile(song));
    analysisKey = (await writeDemoSongAnalysis(engine, songId)).key;

    const footage = join(tempDir, "red.mp4");
    await runFfmpeg(["-y", "-f", "lavfi", "-i", `color=c=0x${RED.map((v) => v.toString(16).padStart(2, "0")).join("")}:s=${WIDTH}x${HEIGHT}:r=${FPS}:d=${SECONDS}`, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", footage]);
    videoId = await asset("video", "Red footage", "original.mp4", await readFile(footage));
    await registerMediaProbe(engine, videoId, "original.mp4", await probeVideo(await outputPath(videoId)));
    imageId = await asset("image", "Blue still", "original.png", await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: { r: BLUE[0], g: BLUE[1], b: BLUE[2] } } }).png().toBuffer());

    const notebook = await engine.notebooks.create("Main");
    if (!notebook.ok) throw new Error(notebook.error.message);
    notebookId = notebook.value.id;
    const cell = engine.notebooks.createCell({ type: "audio", slot: { row: 0, column: 0 }, outputArtifactId: songId });
    const saved = await engine.notebooks.write({ ...notebook.value, cells: [cell] });
    if (!saved.ok) throw new Error(saved.error.message);
    await call({ op: "update", expected_revision: 0, document: board() });
  }, testBudget(300_000));

  afterAll(async () => {
    configureLyricChunkFramesForTests(null);
    vi.unstubAllEnvs();
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(60_000) }).catch(() => undefined);
    await client?.close();
    await queue.stop();
    if (tempDir) await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("renders the storyboard into a checked, tagged video beside the song, reporting its progress after every chunk", async () => {
    const queued = await call<RenderStatus>({ op: "render", request_id: "lyric-one", expected_revision: 1 });
    expect(queued).toMatchObject({ status: "queued", stage: "queued", frames_done: 0 });
    const reused = await call<RenderStatus>({ op: "render", request_id: "lyric-one" });
    expect(reused.job_id).toBe(queued.job_id);

    const { final, stages, framesSeenRunning, drawing } = await observe("lyric-one");
    expect(final.error).toBeNull();
    expect(final).toMatchObject({ status: "completed", address: "@a2", frames_total: SECONDS * FPS, frames_reused: 0, seconds_left: null });
    expect(stages.map((stage) => STAGES.indexOf(stage))).toEqual([...stages.map((stage) => STAGES.indexOf(stage))].sort((a, b) => a - b));
    expect(stages).toContain("frames");
    expect(stages.at(-1)).toBe("completed");
    expect(framesSeenRunning).toBeGreaterThan(0);
    const done = drawing.map((status) => status.frames_done);
    expect(done).toEqual([...done].sort((a, b) => a - b));
    expect(done.every((frames) => frames % CHUNK === 0)).toBe(true);
    expect(done).toContain(CHUNK);
    expect(new Set(done).size).toBeGreaterThanOrEqual(3);
    expect(drawing.filter((status) => status.frames_done === 0).every((status) => status.seconds_left === null)).toBe(true);
    expect(drawing.filter((status) => status.frames_done > 0).every((status) => typeof status.seconds_left === "number" && status.seconds_left >= 0)).toBe(true);
    expect(final.result).toMatchObject({ draft: false, failures: [], lyric_gate: "6/6", missing_media: [], flashes: 0, encode_verified: true, frames: TOTAL, frames_drawn: TOTAL, frames_reused: 0 });
    expect((await checksFile(final.output_asset_id)).frames).toEqual({ total: TOTAL, drawn: TOTAL, reused: 0 });
    expect(await storedFrameFolders()).toEqual(new Map());

    const path = await outputPath(final.output_asset_id);
    const probe = await probeVideo(path);
    expect(probe).toMatchObject({ width: WIDTH, height: HEIGHT, hasAudio: true });
    expect(Math.abs(probe.duration - SECONDS)).toBeLessThan(1 / FPS + 0.02);
    const first = regionColour(await frameRgb(path, 0), 250, 40, 40);
    const second = regionColour(await frameRgb(path, 3 * FPS), 250, 40, 40);
    const third = regionColour(await frameRgb(path, 6 * FPS), 250, 40, 40);
    expect(distance(first, RED)).toBeLessThan(40);
    expect(distance(second, BLUE)).toBeLessThan(40);
    expect(distance(third, RED)).toBeGreaterThan(60);
    expect(distance(third, BLUE)).toBeGreaterThan(60);

    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(120_000) });
    const manifest = await engine.files.manifest(final.output_asset_id);
    if (!manifest.ok) throw new Error(manifest.error.message);
    expect(manifest.value.files.map((file) => file.name)).toEqual(expect.arrayContaining(["original.mp4", "original.jpg", "lyric-video.json", "lyric-video-checks.json"]));
    const songManifest = await engine.files.manifest(songId, { includeDotfiles: true });
    if (!songManifest.ok) throw new Error(songManifest.error.message);
    const metadata = await engine.metadata.artifacts.read<Record<string, unknown>>(final.output_asset_id, "lyric-video");
    expect(metadata.ok && metadata.value).toMatchObject({
      requestId: "lyric-one",
      songArtifactId: songId,
      songHash: songManifest.value.files.find((file) => file.name === "original.wav")?.objectHash,
      analysisHash: songManifest.value.files.find((file) => file.name === SONG_ANALYSIS_FILE)?.objectHash,
      analysisKey,
      boardRevision: 1,
      vendoredCommit: expect.stringMatching(/^[0-9a-f]{40}$/),
      draft: false,
    });
    const snapshot = await engine.files.read(final.output_asset_id, "lyric-video.json");
    expect(snapshot.ok && (JSON.parse(snapshot.value.toString()) as BoardDocument).shots.map((shot) => shot.source?.kind)).toEqual(["video", "image", "none"]);
    const notebook = engine.notebooks.read(notebookId);
    expect(notebook.ok && notebook.value.cells.find((cell) => cell.outputArtifactId === final.output_asset_id)?.slot).toEqual({ row: 0, column: 1 });
  }, testBudget(600_000));

  it("fails a render when a sung word is never typed and names it, and keeps a draft with allow_failed", async () => {
    const card = { kind: "flash", key: "W", params: { kind: "card", line: 0, word: [1, 0] } };
    await call({ op: "update", expected_revision: 1, edits: [{ op: "add_device", shot: "s002", device: card }] });
    await call({ op: "render", request_id: "lyric-untyped" });
    const failed = (await observe("lyric-untyped")).final;
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain('the lyric gate drew 5/6 tokens; not on screen: "Render" (line 1, 4.00 s)');
    expect(failed.error).toContain("render with allow_failed to keep a draft");

    expect([...(await storedFrameFolders()).values()]).toEqual([TOTAL]);

    await call({ op: "render", request_id: "lyric-draft", allow_failed: true });
    const draft = (await observe("lyric-draft")).final;
    expect(draft.error).toBeNull();
    expect(draft.result).toMatchObject({ draft: true, lyric_gate: "5/6", encode_verified: true, frames_drawn: 0, frames_reused: TOTAL });
    expect(draft.result!.failures).toEqual(['the lyric gate drew 5/6 tokens; not on screen: "Render" (line 1, 4.00 s)']);
    const output = engine.artifacts.get(draft.output_asset_id);
    expect(output.ok && output.value.label).toBe("Demo song — Lyric video (draft)");
  }, testBudget(600_000));

  it("removes the staged project when the render is cancelled", async () => {
    await call({ op: "render", request_id: "lyric-cancel", allow_failed: true, fps: 30 });
    const deadline = Date.now() + testBudget(120_000);
    let running = await call<RenderStatus>({ op: "status", request_id: "lyric-cancel" });
    while (!(running.status === "running" && running.frames_done > 0)) {
      if (Date.now() > deadline || running.status === "completed" || running.status === "failed") throw new Error(`no frames before cancelling: ${JSON.stringify(running)}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
      running = await call<RenderStatus>({ op: "status", request_id: "lyric-cancel" });
    }
    expect(existsSync(join(bundleDir, "lyric-video-lyric-cancel"))).toBe(true);
    const cancelled = await client.callTool({ name: "cancel_job", arguments: { book_id: BOOK, job_id: running.job_id } });
    expect(cancelled.isError).not.toBe(true);
    expect((await observe("lyric-cancel")).final.status).toBe("failed");
    await expect.poll(() => existsSync(join(bundleDir, "lyric-video-lyric-cancel")), { timeout: testBudget(60_000), interval: 200 }).toBe(false);
  }, testBudget(600_000));

  it("resumes a stopped render when render is called again with its request id, drawing only the missing frames", async () => {
    const revision = await saveBoard(board());
    await call({ op: "render", request_id: "lyric-resume", expected_revision: revision });
    const stopped = await stopAfterFirstChunk("lyric-resume");
    const kept = [...(await storedFrameFolders()).values()];
    expect(kept).toHaveLength(1);
    expect(kept[0]).toBeGreaterThanOrEqual(CHUNK);
    expect(kept[0]).toBeLessThan(TOTAL);

    const resumed = await call<RenderStatus>({ op: "render", request_id: "lyric-resume" });
    expect(resumed.job_id).not.toBe(stopped.job_id);
    expect(resumed.output_asset_id).toBe(stopped.output_asset_id);
    const { final, drawing } = await observe("lyric-resume");
    expect(final.error).toBeNull();
    expect(final).toMatchObject({ status: "completed", frames_total: TOTAL, frames_reused: kept[0] });
    expect(final.result).toMatchObject({
      draft: false, lyric_gate: "6/6", missing_media: [], flashes: 0, encode_verified: true, frames: TOTAL,
      frames_reused: kept[0], frames_drawn: TOTAL - kept[0]!,
    });
    expect((await checksFile(final.output_asset_id)).frames).toEqual({ total: TOTAL, drawn: TOTAL - kept[0]!, reused: kept[0] });
    const done = drawing.map((status) => status.frames_done);
    expect(done[0]).toBe(kept[0]);
    expect(done).toEqual([...done].sort((a, b) => a - b));
    expect(drawing.every((status) => status.frames_reused === kept[0])).toBe(true);
    expect(await storedFrameFolders()).toEqual(new Map());

    const path = await outputPath(final.output_asset_id);
    expect(distance(regionColour(await frameRgb(path, 0), 250, 40, 40), RED)).toBeLessThan(40);
    expect(distance(regionColour(await frameRgb(path, 3 * FPS), 250, 40, 40), BLUE)).toBeLessThan(40);
    const failure = engine.jobs.failures.read(final.output_asset_id);
    expect(failure.ok && failure.value).toBeFalsy();
  }, testBudget(600_000));

  it("draws every frame again when a shot's source changes between the two calls", async () => {
    const revision = await saveBoard(board());
    await call({ op: "render", request_id: "lyric-switch", expected_revision: revision });
    await stopAfterFirstChunk("lyric-switch");
    const before = await storedFrameFolders();
    expect([...before.values()][0]).toBeGreaterThanOrEqual(CHUNK);

    const greenId = await asset("image", "Green still", "original.png", await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: { r: GREEN[0], g: GREEN[1], b: GREEN[2] } } }).png().toBuffer());
    await call({ op: "update", expected_revision: revision, edits: [{ op: "set_source", shot: "s002", source: { kind: "image", artifactId: greenId } }] });
    await expect(call({ op: "render", request_id: "lyric-switch" })).rejects.toThrow("belongs to a different render");

    await call({ op: "render", request_id: "lyric-switch-green" });
    const { final } = await observe("lyric-switch-green");
    expect(final.error).toBeNull();
    expect(final.result).toMatchObject({ draft: false, lyric_gate: "6/6", encode_verified: true, frames: TOTAL, frames_drawn: TOTAL, frames_reused: 0 });
    expect(await storedFrameFolders()).toEqual(new Map());
    const path = await outputPath(final.output_asset_id);
    expect(distance(regionColour(await frameRgb(path, 0), 250, 40, 40), RED)).toBeLessThan(40);
    expect(distance(regionColour(await frameRgb(path, 3 * FPS), 250, 40, 40), GREEN)).toBeLessThan(40);
  }, testBudget(600_000));
});
