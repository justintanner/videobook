import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Client } from "@modelcontextprotocol/client";
import type { Engine } from "videobook-engine";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createEngineForTest } from "../engine.js";
import { FFMPEG, probeVideo, runFfmpeg } from "../ffmpeg.js";
import type { BoardDocument } from "../lyric-video/model.js";
import { configureProviderEndpoints } from "../media/endpoints.js";
import { registerMediaProbe } from "../notebook-media-ops.js";
import { queue, waitForBookQueuesIdleForTests } from "../queue.js";
import { SONG_ANALYSIS_FILE } from "../song/components.js";
import type { ScriptedWord } from "../song/test-alignment.js";
import { forcedAlignmentResponse } from "../song/test-alignment.js";
import type { TestSongResult } from "../song/test-song.js";
import { beatTimes, encodeTestWav, makeTestSong } from "../song/test-song.js";
import { createTestClient } from "../test-client.js";
import { testBudget } from "../test-budget.js";

const execFileAsync = promisify(execFile);
const BOOK = "song-to-lyric-video-book";
const WIDTH = 360;
const HEIGHT = 640;
const FPS = 24;
const SECONDS = 30;
const BPM0 = 120;
const BPM1 = 122;
const BEATS = beatTimes(SECONDS, BPM0, BPM1);
const SHEET = "[Verse]\nwe were young and free\n[Chorus]\nhold on to the light\n";
const EDITED_SHEET = SHEET.replace("young and free", "wild and free");
const LINE_BEATS = [[6, 7, 8, 9, 10], [30, 31, 32, 33, 34]] as const;
const WORD_DELAY = 0.1;
const WORD_LENGTH = 0.3;
const SAMPLE_WIDTH = 36;
const SAMPLE_HEIGHT = 64;
const RED = "0xc82828";
const BLUE = "0x1e3cd2";

type Content = Array<{ type: string; text?: string; data?: string; mimeType?: string }>;

interface Called {
  isError: boolean;
  text: string;
  images: Array<{ data: string; mimeType: string }>;
}

interface Section {
  name: string;
  t0: number;
  t1: number;
  source: string;
}

interface SongRead {
  status?: string;
  revision: number;
  mode: string;
  bars: { phase: number };
  sections: Section[];
  sections_from: string;
  words: { count: number; timed: number; interpolated: number; lines: number } | null;
  alignment: { audio: string; mapped_by: string } | null;
  stale?: string[];
  include?: {
    beats?: number[];
    downbeats?: number[];
    words?: Array<{ w: string; line: number; t0: number; t1: number }>;
  };
}

interface BoardSaved {
  revision: number;
  board: BoardDocument;
}

interface AuditRead {
  revision: number;
  ok: boolean;
  gates: Array<{ gate: string; ok: boolean; issues: Array<{ problem: string }> }>;
  warnings: string[];
}

interface CheckRead {
  lyric_gate: string;
  not_on_screen: unknown[];
  warnings: string[];
  errors: string[];
  missing_media: string[];
  fonts_failed: string[];
  shots: Array<{ id: string }>;
}

interface RenderStatus {
  request_id: string;
  status: "queued" | "running" | "completed" | "failed";
  job_id: number;
  output_asset_id: string;
  address: string | null;
  error: string | null;
  result: {
    draft: boolean;
    failures: string[];
    lyric_gate: string;
    missing_media: string[];
    flashes: number;
    worst_flashes_per_second: number;
    encode_verified: boolean;
    frames: number;
  } | null;
}

interface RenderChecks {
  lyricOnsets: Array<{ line: number | null; index: number; txt: string; t0: number; frame: number | null }>;
}

function wordTime(index: number): ScriptedWord {
  const frame = Math.round((BEATS[LINE_BEATS.flat()[index]!]! + WORD_DELAY) * FPS);
  const start = (frame + 0.5) / FPS;
  return { start, end: start + WORD_LENGTH };
}

function sungPhrases(): Array<[number, number]> {
  let first = 0;
  return LINE_BEATS.map((beats) => {
    const phrase: [number, number] = [wordTime(first).start, wordTime(first + beats.length - 1).end];
    first += beats.length;
    return phrase;
  });
}

function beatFrame(t: number): number {
  return Math.ceil(t * FPS - 1e-9);
}

function cutFrames(classes: readonly number[]): number[] {
  return classes.flatMap((value, frame) => (frame > 0 && value !== classes[frame - 1] ? [frame] : []));
}

function nearest(values: readonly number[], t: number): number {
  return values.reduce((best, value) => (Math.abs(value - t) < Math.abs(best - t) ? value : best));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

describe("from a song to a lyric video", () => {
  let client: Client;
  let engine: Engine;
  let tempDir = "";
  let song: TestSongResult;
  let songId = "";
  let sheetId = "";
  let notebookId = "";
  let stems: Record<string, string> = {};
  let clips: [string, string] = ["", ""];
  let revision = 0;
  const alignmentTexts: string[] = [];
  let restoreEndpoints: () => void = () => undefined;

  const standIn = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => void answer(request.url ?? "", String(request.headers["content-type"] ?? ""), Buffer.concat(chunks), response));
  });

  async function answer(url: string, contentType: string, body: Buffer, response: ServerResponse): Promise<void> {
    if (url !== "/v1/forced-alignment") {
      response.statusCode = 404;
      response.end();
      return;
    }
    const form = await new Response(new Uint8Array(body), { headers: { "content-type": contentType } }).formData();
    const text = String(form.get("text")).replaceAll("\r\n", "\n");
    alignmentTexts.push(text);
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(forcedAlignmentResponse(text, wordTime)));
  }

  async function callTool(name: string, args: Record<string, unknown>): Promise<Called> {
    const result = await client.callTool({ name, arguments: { book_id: BOOK, asset_id: songId, ...args } });
    const content = result.content as Content;
    return {
      isError: result.isError === true,
      text: content.find((part) => part.type === "text")?.text ?? "",
      images: content.filter((part) => part.type === "image").map((part) => ({ data: part.data ?? "", mimeType: part.mimeType ?? "" })),
    };
  }

  async function ok<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const result = await callTool(name, args);
    if (result.isError) throw new Error(result.text);
    return JSON.parse(result.text) as T;
  }

  async function lyricVideo<T>(args: Record<string, unknown>): Promise<T> {
    return ok<T>("lyric_video", { notebook_id: notebookId, ...args });
  }

  async function analyse(args: Record<string, unknown>): Promise<SongRead> {
    vi.stubEnv("ELEVENLABS_API_KEY", "offline-elevenlabs-key");
    try {
      return await ok<SongRead>("analyze_song", { op: "run", ...args });
    } finally {
      vi.stubEnv("ELEVENLABS_API_KEY", "");
    }
  }

  async function asset(kind: "audio" | "video" | "script", label: string, name: string, bytes: Buffer | string): Promise<string> {
    const created = await engine.artifacts.create(kind, label);
    if (!created.ok) throw new Error(created.error.message);
    const written = await engine.files.write(created.value.artifactId, name, bytes);
    if (!written.ok) throw new Error(written.error.message);
    return created.value.artifactId;
  }

  async function clip(label: string, colour: string): Promise<string> {
    const path = join(tempDir, `${label}.mp4`);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", `color=c=${colour}:s=${WIDTH}x${HEIGHT}:r=${FPS}:d=${SECONDS}`, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path]);
    const id = await asset("video", label, "original.mp4", await readFile(path));
    await registerMediaProbe(engine, id, "original.mp4", await probeVideo(path));
    return id;
  }

  async function observe(requestId: string): Promise<RenderStatus> {
    const deadline = Date.now() + testBudget(480_000);
    for (;;) {
      const status = await lyricVideo<RenderStatus>({ op: "status", request_id: requestId });
      if (status.status === "completed" || status.status === "failed") return status;
      if (Date.now() > deadline) throw new Error(`render ${requestId} did not finish: ${JSON.stringify(status)}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  async function frameClasses(path: string): Promise<number[]> {
    const { stdout } = await execFileAsync(FFMPEG, [
      "-v", "error", "-i", path, "-vf", `scale=${SAMPLE_WIDTH}:${SAMPLE_HEIGHT},format=rgb24`, "-f", "rawvideo", "pipe:1",
    ], { encoding: "buffer", maxBuffer: 256 * 1024 * 1024 });
    const size = SAMPLE_WIDTH * SAMPLE_HEIGHT * 3;
    return Array.from({ length: stdout.length / size }, (_, frame) => {
      const pixels = stdout.subarray(frame * size, (frame + 1) * size);
      const redness = Array.from({ length: SAMPLE_WIDTH * SAMPLE_HEIGHT }, (_, k) => pixels[k * 3]! - pixels[k * 3 + 2]!);
      return Math.sign(median(redness));
    });
  }

  async function outputFile(artifactId: string, name: string): Promise<Buffer> {
    const read = await engine.files.read(artifactId, name);
    if (!read.ok) throw new Error(read.error.message);
    return read.value;
  }

  beforeAll(async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ELEVENLABS_API_KEY", "");
    tempDir = await mkdtemp(join(tmpdir(), "videobook-song-lyric-video-"));
    await new Promise<void>((resolve) => standIn.listen(0, "127.0.0.1", resolve));
    restoreEndpoints = configureProviderEndpoints({ elevenlabsBaseURL: `http://127.0.0.1:${(standIn.address() as AddressInfo).port}` });
    await queue.start();
    client = await createTestClient(tempDir);
    engine = createEngineForTest(tempDir);
    await client.callTool({ name: "create_project", arguments: { book_id: BOOK } });

    song = makeTestSong({ duration: SECONDS, bpm0: BPM0, bpm1: BPM1, phase: 1, dropAt: 12, kitLevelBeforeDrop: 1, vocalPhrases: sungPhrases() });
    expect(song.beats).toEqual(BEATS);
    songId = await asset("audio", "Synthetic song", "original.wav", encodeTestWav(song.mix));
    stems = {
      drums: await asset("audio", "drums", "original.wav", encodeTestWav(song.stems.drums)),
      bass: await asset("audio", "bass", "original.wav", encodeTestWav(song.stems.bass)),
      other: await asset("audio", "other", "original.wav", encodeTestWav(song.stems.other)),
      vocals: await asset("audio", "vocals", "original.wav", encodeTestWav(song.stems.vocals)),
    };
    sheetId = await asset("script", "Lyric sheet", "original.md", SHEET);
    clips = [await clip("Red take", RED), await clip("Blue take", BLUE)];

    const notebook = await engine.notebooks.create("Main");
    if (!notebook.ok) throw new Error(notebook.error.message);
    notebookId = notebook.value.id;
    const cell = engine.notebooks.createCell({ type: "audio", slot: { row: 0, column: 0 }, outputArtifactId: songId });
    const saved = await engine.notebooks.write({ ...notebook.value, cells: [cell] });
    if (!saved.ok) throw new Error(saved.error.message);
  }, testBudget(300_000));

  afterAll(async () => {
    vi.unstubAllEnvs();
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(120_000) }).catch(() => undefined);
    restoreEndpoints();
    await client?.close();
    await queue.stop();
    await new Promise<void>((resolve) => standIn.close(() => resolve()));
    if (tempDir) await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("analyses the song from its stems and aligns the lyric sheet", async () => {
    const analysed = await analyse({ stems, lyrics_asset_id: sheetId });

    expect(alignmentTexts).toEqual(["we were young and free\nhold on to the light"]);
    expect(analysed).toMatchObject({
      status: "completed", mode: "stems",
      words: { count: 10, timed: 10, interpolated: 0, lines: 2 }, alignment: { audio: "vocals", mapped_by: "words" },
    });
    expect(analysed.sections.filter((section) => section.source === "lyrics-tag").map((section) => section.name)).toEqual(["verse1", "chorus1"]);
    expect(analysed.sections_from).toMatch(/^lyrics tags/u);
    const bars = await ok<SongRead>("analyze_song", { op: "get", include: ["downbeats"] });
    const inner = bars.include!.downbeats!.filter((t) => t > 2 && t < SECONDS - 2);
    expect(inner.length).toBeGreaterThan(8);
    for (const downbeat of inner) expect(Math.abs(nearest(song.downbeats, downbeat) - downbeat)).toBeLessThan(0.03);
  }, testBudget(300_000));

  it("drafts shots on the analysis's beats, takes sources and two devices, and passes the audit", async () => {
    const analysis = await ok<SongRead>("analyze_song", { op: "get", include: ["beats", "downbeats", "words"] });
    const words = analysis.include!.words!;
    expect(words.map((word) => word.t0)).toEqual(words.map((_, k) => Math.round(wordTime(k).start * 1000) / 1000));

    const drafted = await lyricVideo<BoardSaved>({ op: "draft" });
    const shots = drafted.board.shots;
    const grid = [...analysis.include!.beats!, ...analysis.include!.downbeats!];
    expect(shots.length).toBeGreaterThan(3);
    expect(shots[0]!.t0).toBe(0);
    for (const shot of shots.slice(1)) expect(Math.abs(nearest(grid, shot.t0) - shot.t0)).toBeLessThan(1e-3);
    expect(new Set(shots.map((shot) => shot.section))).toEqual(new Set(analysis.sections.map((section) => section.name)));
    expect(shots.flatMap((shot) => (shot.type ?? []).map((entry) => entry.line))).toEqual(expect.arrayContaining([0, 1]));

    const shotOf = (t: number) => shots.find((shot) => shot.t0 <= t && t < shot.t1)!.id;
    const free = words.find((word) => word.w === "free")!;
    const light = words.find((word) => word.w === "light")!;
    const saved = await lyricVideo<BoardSaved>({
      op: "update",
      expected_revision: drafted.revision,
      edits: [
        ...shots.map((shot, index) => ({ op: "set_source", shot: shot.id, source: { kind: "video", segments: [{ at: shot.t0, artifactId: clips[index % 2], inSeconds: 0 }] } })),
        { op: "add_device", shot: shotOf(free.t0), device: { kind: "stamp", line: 0, key: "W", anchor: { slot: "center" }, params: { word: "free", text: "FREE", size: 40 } } },
        { op: "add_device", shot: shotOf(light.t0), device: { kind: "arrow", line: 1, key: "W", params: { word: "light", dir: "up", label: "LIGHT" } } },
      ],
    });
    revision = saved.revision;

    const audit = await lyricVideo<AuditRead>({ op: "audit" });
    expect(audit.gates.filter((gate) => !gate.ok)).toEqual([]);
    expect(audit).toMatchObject({ revision, ok: true, warnings: [] });
  }, testBudget(120_000));

  it("checks the storyboard by booting the engine: every sung token on screen and no media missing", async () => {
    const checked = await callTool("lyric_video", { notebook_id: notebookId, op: "check" });
    expect(checked.isError, checked.text).toBe(false);
    const result = JSON.parse(checked.text) as CheckRead;

    expect(result).toMatchObject({ lyric_gate: "10/10", not_on_screen: [], errors: [], missing_media: [], fonts_failed: [] });
    expect(result.warnings.filter((warning) => !/^s\d{3}: 2 layers at its middle frame/u.test(warning))).toEqual([]);
    expect(result.shots).toHaveLength((await lyricVideo<{ board: BoardDocument }>({})).board.shots.length);
    expect(checked.images).toHaveLength(1);
  }, testBudget(300_000));

  it("renders a checked video whose cuts land on the song's beats and whose words appear on their sung times", async () => {
    const queued = await lyricVideo<RenderStatus>({ op: "render", request_id: "song-render", expected_revision: revision, size: { width: WIDTH, height: HEIGHT }, fps: FPS });
    expect(queued.status).toBe("queued");

    const final = await observe("song-render");
    expect(final.error).toBeNull();
    expect(final).toMatchObject({ status: "completed", address: "@a2" });
    expect(final.result).toMatchObject({ draft: false, failures: [], lyric_gate: "10/10", missing_media: [], encode_verified: true, frames: SECONDS * FPS });
    expect(final.result!.worst_flashes_per_second).toBeLessThanOrEqual(3);

    const output = final.output_asset_id;
    const manifest = await engine.files.manifest(output);
    if (!manifest.ok) throw new Error(manifest.error.message);
    const board = JSON.parse((await outputFile(output, "lyric-video.json")).toString("utf8")) as BoardDocument;
    const expectedCuts = board.shots.slice(1).map((shot) => beatFrame(shot.t0));
    const classes = await frameClasses(join(manifest.value.path, "original.mp4"));
    expect(classes).toHaveLength(SECONDS * FPS);
    expect(classes[0]).toBe(1);
    const cuts = cutFrames(classes);
    expect(cuts).toHaveLength(expectedCuts.length);
    cuts.forEach((cut, k) => expect(Math.abs(cut - expectedCuts[k]!)).toBeLessThanOrEqual(1));
    for (const cut of cuts) expect(Math.abs(cut - beatFrame(nearest(song.beats, cut / FPS)))).toBeLessThanOrEqual(1);

    const checks = JSON.parse((await outputFile(output, "lyric-video-checks.json")).toString("utf8")) as RenderChecks;
    expect(checks.lyricOnsets.map((onset) => onset.txt)).toEqual(SHEET.split("\n").filter((line) => line && !line.startsWith("[")).join(" ").split(" "));
    checks.lyricOnsets.forEach((onset, k) => {
      expect(onset.frame, onset.txt).not.toBeNull();
      expect(Math.abs(onset.frame! / FPS - wordTime(k).start), onset.txt).toBeLessThanOrEqual(1 / FPS);
    });

    const stored = JSON.parse((await outputFile(songId, SONG_ANALYSIS_FILE)).toString("utf8")) as { key: string };
    const metadata = await engine.metadata.artifacts.read<Record<string, unknown>>(output, "lyric-video");
    expect(metadata.ok && metadata.value).toMatchObject({ songArtifactId: songId, analysisKey: stored.key, boardRevision: revision, draft: false });
  }, testBudget(600_000));

  it("refuses to render after the lyric sheet changes until analyze_song runs again", async () => {
    const edited = await engine.files.write(sheetId, "original.md", EDITED_SHEET);
    if (!edited.ok) throw new Error(edited.error.message);

    const refused = await callTool("lyric_video", { notebook_id: notebookId, op: "render", request_id: "after-edit" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toBe(`The analysis of song ${songId} is stale (the lyrics sheet changed): call analyze_song op=run asset_id=${songId} again first.`);
    expect((await callTool("lyric_video", { notebook_id: notebookId, op: "draft", expected_revision: revision })).text).toBe(refused.text);
    expect(await ok<SongRead>("analyze_song", { op: "get" })).toMatchObject({ stale: ["the lyrics sheet changed"] });
    expect(engine.jobs.queue.list({ type: "render_lyric_video", limit: 10 })).toHaveLength(1);

    const again = await analyse({});
    expect(again).toMatchObject({ status: "completed", words: { count: 10, timed: 10 } });
    expect(alignmentTexts.at(-1)).toBe("we were wild and free\nhold on to the light");

    const accepted = await lyricVideo<RenderStatus>({ op: "render", request_id: "after-analysis", expected_revision: revision, size: { width: WIDTH, height: HEIGHT }, fps: FPS });
    expect(accepted.status).toBe("queued");
    const cancelled = await client.callTool({ name: "cancel_job", arguments: { book_id: BOOK, job_id: accepted.job_id } });
    expect(cancelled.isError).not.toBe(true);
    expect((await observe("after-analysis")).status).toBe("failed");
  }, testBudget(300_000));
});
