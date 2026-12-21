import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import type { Engine } from "videobook-engine";
import { findAudioFile } from "videobook-engine";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createEngineForTest } from "../engine.js";
import { runFfmpeg } from "../ffmpeg.js";
import { configureProviderEndpoints } from "../media/endpoints.js";
import { toolSpendsMoney } from "../paid-tools.js";
import { waitForBookQueuesIdleForTests } from "../queue.js";
import { scoreBeats } from "../song/score.js";
import { encodeTestWav, makeTestSong } from "../song/test-song.js";
import type { TestSongResult } from "../song/test-song.js";
import { writeTestZip } from "../song/test-zip.js";
import { testBudget } from "../test-budget.js";
import { createTestClient } from "../test-client.js";

type Section = { name: string; t0: number; t1: number; bar0: number; bar1: number; source: string; unconfirmed?: boolean };

type Summary = {
  asset_id: string;
  status?: string;
  revision: number;
  duration: number;
  mode: "stems" | "mix";
  low_confidence: boolean;
  tempo: { bpm: number; start: number; end: number };
  bars: { phase: number; method: string; kick_vote: number; vote_share: number; count: number };
  beats: number;
  sections: Section[];
  sections_from: string;
  words: null;
  ear_check: unknown[];
  hits: { kick: number; snare: number; hat: number };
  stems: Record<string, string> | null;
  stem_source: string | null;
  stem_lag_ms: number | null;
  lyrics_asset_id: string | null;
  notes: string[];
  analyzed_at: string;
  cost_usd: number | null;
  unpriced?: string[];
  missing?: boolean;
  stale?: string[];
  next_run?: { cached: boolean; paid: string[]; estimate_usd: number | null; mode: string };
  include?: { beats?: number[]; downbeats?: number[] };
};

type Call = { isError: boolean; text: string; images: Array<{ data: string; mimeType: string }> };

type StemRequest = { url: string; contentType: string; body: Buffer };

const STEM_ORDER = ["bass", "piano", "vocals", "guitar", "other", "drums"] as const;
const SHEET = "[Verse 1]\nwe were young and free\nrunning through the night\n[Chorus]\nhold on to the light\nhold on to the light\n";

function beatErrors(reference: readonly number[], detected: readonly number[]): { within30: number; median: number } {
  const inner = reference.filter((t) => t > 2 && t < 28);
  const score = scoreBeats(inner, detected, 0.03);
  return { within30: score.recall, median: (score.medianAbsErrorSeconds ?? 1) * 1000 };
}

describe("analyze_song tool", () => {
  let dir = "";
  let client: Client;
  let engine: Engine;
  let bookId = "";
  let song: TestSongResult;
  let mixWav: Buffer;
  let stemArchive: Buffer;
  let stemRequests: StemRequest[] = [];
  let restoreEndpoints: () => void = () => undefined;
  const savedKey = process.env.ELEVENLABS_API_KEY;

  const stub = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      stemRequests.push({ url: request.url ?? "", contentType: String(request.headers["content-type"] ?? ""), body: Buffer.concat(chunks) });
      if (request.method !== "POST" || request.url !== "/v1/music/stem-separation") {
        response.statusCode = 404;
        response.end();
        return;
      }
      response.setHeader("Content-Type", "application/zip");
      response.setHeader("Content-Disposition", "attachment; filename=stems.zip");
      response.end(stemArchive);
    });
  });

  async function addFile(kind: "audio" | "script", label: string, filename: string, data: Buffer | string): Promise<string> {
    const asset = await engine.artifacts.create(kind, label);
    if (!asset.ok) throw new Error(asset.error.message);
    const written = await engine.files.write(asset.value.artifactId, filename, data);
    if (!written.ok) throw new Error(written.error.message);
    return asset.value.artifactId;
  }

  async function stemAssets(): Promise<Record<string, string>> {
    return {
      drums: await addFile("audio", "drums", "original.wav", encodeTestWav(song.stems.drums)),
      bass: await addFile("audio", "bass", "original.wav", encodeTestWav(song.stems.bass)),
      other: await addFile("audio", "other", "original.wav", encodeTestWav(song.stems.other)),
      vocals: await addFile("audio", "vocals", "original.wav", encodeTestWav(song.stems.vocals)),
    };
  }

  async function call(args: Record<string, unknown>): Promise<Call> {
    const result = await client.callTool({ name: "analyze_song", arguments: { book_id: bookId, ...args } });
    const content = result.content as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
    return {
      isError: result.isError === true,
      text: content.find((part) => part.type === "text")?.text ?? "",
      images: content.filter((part) => part.type === "image").map((part) => ({ data: part.data ?? "", mimeType: part.mimeType ?? "" })),
    };
  }

  async function analysed(args: Record<string, unknown>): Promise<Summary> {
    const result = await call(args);
    expect(result.isError, result.text).toBe(false);
    return JSON.parse(result.text) as Summary;
  }

  async function mp3Stem(name: string, samples: Float32Array): Promise<Buffer> {
    const wav = join(dir, `${name}.wav`);
    const mp3 = join(dir, `${name}.mp3`);
    await writeFile(wav, encodeTestWav(samples));
    await runFfmpeg(["-y", "-i", wav, "-c:a", "libmp3lame", "-b:a", "128k", "-write_xing", "0", mp3]);
    return readFile(mp3);
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "videobook-analyze-song-"));
    song = makeTestSong({ duration: 30, bpm0: 120, bpm1: 122, phase: 1, dropAt: 12 });
    mixWav = encodeTestWav(song.mix);
    const silence = new Float32Array(song.mix.length);
    const stems: Record<(typeof STEM_ORDER)[number], Float32Array> = { ...song.stems, piano: silence, guitar: silence };
    const entries = [];
    for (const name of STEM_ORDER) entries.push({ name: `${name}.mp3`, data: await mp3Stem(name, stems[name]) });
    stemArchive = writeTestZip(entries);
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
    engine = createEngineForTest(dir);
    bookId = engine.book.get().bookId;
    client = await createTestClient(dir);
  }, testBudget(120_000));

  beforeEach(() => {
    stemRequests = [];
    delete process.env.ELEVENLABS_API_KEY;
    restoreEndpoints = configureProviderEndpoints({ elevenlabsBaseURL: `http://127.0.0.1:${(stub.address() as AddressInfo).port}` });
  });

  afterEach(async () => {
    await waitForBookQueuesIdleForTests();
    restoreEndpoints();
    if (savedKey === undefined) delete process.env.ELEVENLABS_API_KEY;
    else process.env.ELEVENLABS_API_KEY = savedKey;
  });

  afterAll(async () => {
    await client?.close();
    await new Promise<void>((resolve) => stub.close(() => resolve()));
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("is listed and charges only for run", async () => {
    const tool = (await client.listTools()).tools.find((entry) => entry.name === "analyze_song");
    expect(tool?.description).toContain("publishes no price");
    expect(toolSpendsMoney("analyze_song", { op: "run" })).toBe(true);
    expect(toolSpendsMoney("analyze_song", { op: "get" })).toBe(false);
    expect(toolSpendsMoney("analyze_song", { op: "set_bars" })).toBe(false);
  });

  it("analyses a song from stem assets, caches it, recomputes on force and draws a beat strip", async () => {
    const songId = await addFile("audio", "Song", "original.wav", mixWav);
    const stems = await stemAssets();
    const lyrics = await addFile("script", "Lyrics", "original.md", SHEET);

    const first = await analysed({ op: "run", asset_id: songId, stems, lyrics_asset_id: lyrics });

    expect(first).toMatchObject({
      status: "completed", asset_id: songId, revision: 0, mode: "stems", low_confidence: false,
      bars: { phase: 1, method: "kick", vote_share: 1 }, stems, stem_source: "supplied", lyrics_asset_id: lyrics, words: null, ear_check: [], cost_usd: 0,
    });
    expect(first.stem_lag_ms).toBeCloseTo(0, 1);
    expect(first.duration).toBeCloseTo(30, 2);
    expect(first.tempo.bpm).toBeGreaterThan(119);
    expect(first.tempo.bpm).toBeLessThan(123);
    expect(first.hits.kick).toBeGreaterThan(40);
    expect(first.hits.snare).toBeGreaterThan(0);
    expect(first.hits.hat).toBeGreaterThan(0);
    expect(first.sections).toEqual([expect.objectContaining({ t0: 0, t1: first.duration, source: "heuristic", unconfirmed: true })]);
    expect(first.notes).toContain("the sheet has section tags but no word timing yet: one unconfirmed section until the lyrics are aligned");

    const again = await analysed({ op: "run", asset_id: songId });
    expect(again).toMatchObject({ status: "cached", analyzed_at: first.analyzed_at, lyrics_asset_id: lyrics, stems, cost_usd: 0 });

    const forced = await analysed({ op: "run", asset_id: songId, force: true });
    expect(forced.status).toBe("completed");
    expect(forced.analyzed_at).not.toBe(first.analyzed_at);

    const read = await call({ op: "get", asset_id: songId, picture: true, include: ["beats", "downbeats"] });
    expect(read.isError, read.text).toBe(false);
    const got = JSON.parse(read.text) as Summary;
    const { status: _forcedStatus, cost_usd: _forcedCost, ...forcedSummary } = forced;
    expect(got).toMatchObject({ ...forcedSummary, missing: false, stale: [], next_run: { cached: true, paid: [], estimate_usd: 0, mode: "stems" } });
    expect(got.include?.downbeats).toEqual(got.include?.beats?.filter((_, index) => index % 4 === 1));
    const accuracy = beatErrors(song.beats, got.include?.beats ?? []);
    expect(accuracy.within30).toBeGreaterThan(0.95);
    expect(accuracy.median).toBeLessThan(12);
    expect(read.images).toHaveLength(1);
    expect(read.images[0]!.mimeType).toBe("image/png");
    expect(Buffer.from(read.images[0]!.data, "base64").subarray(1, 4).toString("ascii")).toBe("PNG");

    const part = await call({ op: "get", asset_id: songId, picture: true, start: 10, end: 14, include: ["beats"] });
    expect((JSON.parse(part.text) as Summary).include?.beats?.every((t) => t >= 10 && t <= 14)).toBe(true);
    expect(part.images).toHaveLength(1);
  }, testBudget(180_000));

  it("moves the bars with set_bars against the corrections revision", async () => {
    const songId = await addFile("audio", "Song", "original.wav", mixWav);
    const first = await analysed({ op: "run", asset_id: songId, stems: await stemAssets() });
    expect(first.bars.phase).toBe(1);

    const moved = await analysed({ op: "set_bars", asset_id: songId, expected_revision: 0, phase: 3 });
    const read = await analysed({ op: "get", asset_id: songId, include: ["beats", "downbeats"] });

    expect(moved).toMatchObject({ status: "completed", revision: 1, bars: { phase: 3, method: "manual", kick_vote: 1 } });
    expect(read.include?.downbeats).toEqual(read.include?.beats?.filter((_, index) => index % 4 === 3));
    expect(read.sections[0]!.bar1).toBe((read.include?.downbeats?.length ?? 0) - 1);
    expect(read).toMatchObject({ revision: 1, stale: [], next_run: { cached: true } });
    expect(moved.notes).toContain("downbeat phase 3 from config (kick vote said 1)");

    const refused = await call({ op: "set_bars", asset_id: songId, expected_revision: 0, phase: 2 });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/revision 1, not 0/u);
    expect((await analysed({ op: "get", asset_id: songId })).bars.phase).toBe(3);

    const restored = await analysed({ op: "set_bars", asset_id: songId, expected_revision: 1, phase: null });
    expect(restored).toMatchObject({ revision: 2, bars: { phase: 1, method: "kick" } });
  }, testBudget(180_000));

  it("separates stems through ElevenLabs into separate audio assets and records an unpriced usage row", async () => {
    process.env.ELEVENLABS_API_KEY = "offline-elevenlabs-key";
    const songId = await addFile("audio", "Green Song", "original.wav", mixWav);

    const before = await analysed({ op: "get", asset_id: songId });
    expect(before).toMatchObject({ missing: true, next_run: { cached: false, paid: ["stem separation"], estimate_usd: null, mode: "stems" } });

    const result = await analysed({ op: "run", asset_id: songId });

    expect(stemRequests.map((request) => request.url)).toEqual(["/v1/music/stem-separation"]);
    const form = await new Response(new Uint8Array(stemRequests[0]!.body), { headers: { "content-type": stemRequests[0]!.contentType } }).formData();
    expect(form.get("stem_variation_id")).toBe("six_stems_v1");
    expect(Buffer.from(await (form.get("file") as File).arrayBuffer()).equals(mixWav)).toBe(true);
    expect(result).toMatchObject({ status: "completed", mode: "stems", stem_source: "elevenlabs", low_confidence: false, cost_usd: null, unpriced: ["stem separation"] });
    expect(Object.keys(result.stems ?? {})).toEqual(["drums", "bass", "vocals", "other", "piano", "guitar"]);
    expect(result.stem_lag_ms).toBeCloseTo((1105 / 44100) * 1000, 0);
    for (const [name, stemId] of Object.entries(result.stems ?? {})) {
      expect(stemId).not.toBe(songId);
      const artifact = engine.artifacts.get(stemId);
      expect(artifact.ok && artifact.value.kind).toBe("audio");
      const files = await engine.files.manifest(stemId);
      if (!files.ok) throw new Error(files.error.message);
      expect(findAudioFile(files.value.files, "audio")?.name).toBe("original.mp3");
      const original = await engine.metadata.artifacts.read<{ stem: string; source_asset: string }>(stemId, "original");
      expect(original.ok && original.value).toMatchObject({ stem: name, source_asset: songId });
    }
    const songFiles = await engine.files.manifest(songId);
    if (!songFiles.ok) throw new Error(songFiles.error.message);
    expect(songFiles.value.files.map((file) => file.name)).toEqual(["original.wav"]);
    expect(findAudioFile(songFiles.value.files, "audio")?.name).toBe("original.wav");

    const usage = engine.usage.recent(20).filter((row) => row.provider === "elevenlabs");
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ status: "completed", artifactId: songId, costUsd: null });

    const read = await analysed({ op: "get", asset_id: songId, include: ["beats"] });
    const accuracy = beatErrors(song.beats, read.include?.beats ?? []);
    expect(accuracy.within30).toBeGreaterThan(0.95);
    expect(accuracy.median).toBeLessThan(12);
    expect(read.next_run).toMatchObject({ cached: true, paid: [], estimate_usd: 0 });
    const twinId = await addFile("audio", "Green Song twin", "original.wav", mixWav);
    await analysed({ op: "run", asset_id: twinId, stems: await stemAssets() });
    const twin = await analysed({ op: "get", asset_id: twinId, include: ["beats"] });
    expect(read.include?.beats).toHaveLength(twin.include?.beats?.length ?? 0);
    expect(Math.max(...(read.include?.beats ?? []).map((t, index) => Math.abs(t - twin.include!.beats![index]!)))).toBeLessThan(0.002);

    const again = await analysed({ op: "run", asset_id: songId, force: true });
    expect(again).toMatchObject({ status: "completed", stems: result.stems, cost_usd: 0 });
    expect(stemRequests).toHaveLength(1);
  }, testBudget(180_000));

  it("analyses the mix with no stems and no key, charging nothing", async () => {
    const songId = await addFile("audio", "Mix only", "original.wav", mixWav);

    const result = await analysed({ op: "run", asset_id: songId });

    expect(result).toMatchObject({
      status: "completed", mode: "mix", low_confidence: true, stems: null, stem_lag_ms: null, cost_usd: 0,
      hits: { kick: 0, snare: 0, hat: 0 },
    });
    expect(result.notes).toEqual(expect.arrayContaining(["no drum stem provided: analysed from mix", "no drum stem: kick, snare and hat lists left empty"]));
    expect(stemRequests).toEqual([]);
    expect(engine.usage.recent(50).filter((row) => row.artifactId === songId)).toEqual([]);
    expect((await analysed({ op: "get", asset_id: songId })).next_run).toMatchObject({ cached: true, paid: [], mode: "mix" });

    const lyrics = await addFile("script", "Lyrics", "original.md", SHEET);
    expect(await analysed({ op: "run", asset_id: songId, lyrics_asset_id: lyrics })).toMatchObject({ status: "completed", lyrics_asset_id: lyrics });
    const edited = await engine.files.write(lyrics, "original.md", `${SHEET}[Outro]\nfade away\n`);
    if (!edited.ok) throw new Error(edited.error.message);
    expect(await analysed({ op: "get", asset_id: songId })).toMatchObject({ stale: ["the lyrics sheet changed"], next_run: { cached: false } });
    expect(await analysed({ op: "run", asset_id: songId, lyrics_asset_id: null })).toMatchObject({ status: "completed", lyrics_asset_id: null, sections_from: "heuristic" });
  }, testBudget(120_000));

  it("fails a silent song without marking the song asset failed", async () => {
    const songId = await addFile("audio", "Silence", "original.wav", encodeTestWav(new Float32Array(44100 * 5)));

    const result = await call({ op: "run", asset_id: songId });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Song analysis failed: .*silent/u);
    const jobs = engine.jobs.queue.list({ type: "analyze_song", limit: 100 }).filter((job) => job.payload.sourceAssetId === songId);
    expect(jobs).toEqual([expect.objectContaining({ state: "failed", artifactId: null })]);
    expect(engine.jobs.queue.list({ limit: 500 }).filter((job) => job.artifactId === songId)).toEqual([]);
    expect(await analysed({ op: "get", asset_id: songId })).toMatchObject({ missing: true });
  }, testBudget(60_000));

  it("refuses bad input before any work", async () => {
    const songId = await addFile("audio", "Song", "original.wav", mixWav);
    const lyrics = await addFile("script", "Lyrics", "original.md", SHEET);

    expect((await call({ op: "run", asset_id: songId, stems: { drums: lyrics } })).text).toMatch(/drums stem must be an audio asset/u);
    expect((await call({ op: "run", asset_id: songId, lyrics_asset_id: songId })).text).toMatch(/lyrics sheet must be a script asset/u);
    expect((await call({ op: "set_bars", asset_id: songId, expected_revision: 0, phase: 1 })).text).toMatch(/has no analysis yet/u);
    expect((await call({ op: "run", asset_id: lyrics })).text).toMatch(/lyric video needs a song/u);
    expect(engine.jobs.queue.list({ type: "analyze_song", limit: 100 }).filter((job) => job.payload.sourceAssetId === songId)).toEqual([]);
  });
});
