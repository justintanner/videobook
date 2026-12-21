import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import type { Engine } from "videobook-engine";
import { findAudioFile } from "videobook-engine";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { decodeMonoSamples } from "../audio-samples.js";
import { createEngineForTest } from "../engine.js";
import { probeVideo, runFfmpeg } from "../ffmpeg.js";
import { configureProviderEndpoints } from "../media/endpoints.js";
import { toolSpendsMoney } from "../paid-tools.js";
import { waitForBookQueuesIdleForTests } from "../queue.js";
import { scoreBeats } from "../song/score.js";
import { measureStemLag } from "../song/stem-lag.js";
import type { ScriptedWord } from "../song/test-alignment.js";
import { forcedAlignmentResponse } from "../song/test-alignment.js";
import { encodeTestWav, makeTestSong } from "../song/test-song.js";
import type { TestSongResult } from "../song/test-song.js";
import { writeTestZip } from "../song/test-zip.js";
import { testBudget } from "../test-budget.js";
import { createTestClient } from "../test-client.js";

type Section = { name: string; t0: number; t1: number; bar0: number; bar1: number; source: string; unconfirmed?: boolean };

type EarCheckLine = { line: number; kinds: string[]; msgs: string[] };

type Impact = { t: number; score: number };

type Corrections = {
  bars: unknown;
  sections: Array<{ name: string; t0?: number; bar?: number; line?: number }> | null;
  hits: { add: Impact[]; drop: number[] } | null;
  word_fixes: number;
  orphaned_fixes: Array<{ line: number; word: string; line_text: string; t0: number; t1: number; note: string | null }>;
};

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
  words: { count: number; timed: number; interpolated: number; lines: number; gaps: number } | null;
  alignment: { audio: string; mapped_by: string; lag_ms: number } | null;
  ear_check: EarCheckLine[];
  corrections: Corrections;
  fixed?: Array<{ line: number; word: string; t0: number; t1: number }>;
  sung_check: { audio: string; heard_words: number; lines_sung_differently: number; lines: unknown[] } | null;
  hits: { kick: number; snare: number; hat: number };
  stems: Record<string, string> | null;
  stem_source: string | null;
  stem_lag_ms: number | null;
  lyrics_asset_id: string | null;
  notes: string[];
  analyzed_at: string;
  cost_usd: number | null;
  paid?: string[];
  priced_usd?: number;
  unpriced?: string[];
  missing?: boolean;
  stale?: string[];
  next_run?: { cached: boolean; paid: string[]; estimate_usd: number | null; mode: string };
  include?: {
    beats?: number[];
    downbeats?: number[];
    words?: Array<{ w: string; line: number; t0: number; t1: number; src: string }>;
    display?: Array<{ line: number; text: string; t0: number }>;
    hits?: { impacts: Array<{ t: number; score: number }> };
  };
};

type Call = { isError: boolean; text: string; images: Array<{ data: string; mimeType: string }> };

type StubRequest = { url: string; contentType: string; body: Buffer };

type HeardWord = { text: string; start: number; end: number };

const STEM_ORDER = ["bass", "piano", "vocals", "guitar", "other", "drums"] as const;
const SHEET = "[Verse 1]\nwe were young and free\nrunning through the night\n[Chorus]\nhold on to the light\nhold on to the light\n";
const SUNG_TEXT = "we were young and free\nrunning through the night\nhold on to the light\nhold on to the light";
const ALIGNMENT_USD_PER_SECOND = 0.2 / 3600;

function scripted(index: number): ScriptedWord {
  const start = 2 + index * 1.2;
  return { start, end: start + 0.5 };
}

function startOf(index: number): number {
  return Math.round(scripted(index).start * 1000) / 1000;
}

function sungWords(text: string): HeardWord[] {
  return text.split(/\s+/u).map((word, index) => ({ text: word, ...scripted(index) }));
}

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
  let stemRequests: StubRequest[] = [];
  let alignmentStatus = 200;
  let heard: HeardWord[] = [];
  let timing: (index: number) => ScriptedWord = scripted;
  let restoreEndpoints: () => void = () => undefined;
  const savedKey = process.env.ELEVENLABS_API_KEY;

  function formOf(request: StubRequest): Promise<FormData> {
    return new Response(new Uint8Array(request.body), { headers: { "content-type": request.contentType } }).formData();
  }

  function sendJson(response: ServerResponse, status: number, body: unknown): void {
    response.statusCode = status;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(body));
  }

  async function answer(request: StubRequest, response: ServerResponse): Promise<void> {
    if (request.url === "/v1/music/stem-separation") {
      response.setHeader("Content-Type", "application/zip");
      response.setHeader("Content-Disposition", "attachment; filename=stems.zip");
      response.end(stemArchive);
      return;
    }
    if (request.url === "/v1/forced-alignment") {
      if (alignmentStatus !== 200) return sendJson(response, alignmentStatus, { detail: { status: "invalid_text", message: "The text could not be aligned to the audio" } });
      return sendJson(response, 200, forcedAlignmentResponse(String((await formOf(request)).get("text")).replaceAll("\r\n", "\n"), timing));
    }
    if (request.url === "/v1/speech-to-text") {
      const words = heard.flatMap((word, index) => [
        ...(index > 0 ? [{ text: " ", start: heard[index - 1]!.end, end: word.start, type: "spacing", speaker_id: null }] : []),
        { ...word, type: "word", speaker_id: null, logprob: -0.1 },
      ]);
      return sendJson(response, 200, { language_code: "en", language_probability: 0.98, text: heard.map((word) => word.text).join(" "), words, channel_index: 0, transcription_id: null, audio_duration_secs: 30 });
    }
    response.statusCode = 404;
    response.end();
  }

  const stub = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const received = { url: request.url ?? "", contentType: String(request.headers["content-type"] ?? ""), body: Buffer.concat(chunks) };
      stemRequests.push(received);
      if (request.method !== "POST") {
        response.statusCode = 404;
        response.end();
        return;
      }
      void answer(received, response);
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
    alignmentStatus = 200;
    heard = sungWords(SUNG_TEXT);
    timing = scripted;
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
    for (const op of ["set_bars", "fix_words", "set_sections", "fix_hits"]) expect(toolSpendsMoney("analyze_song", { op })).toBe(false);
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
    const { status: _forcedStatus, cost_usd: _forcedCost, paid: _forcedPaid, ...forcedSummary } = forced;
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
    const form = await formOf(stemRequests[0]!);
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
    expect((await call({ op: "fix_words", asset_id: songId, expected_revision: 0, word: 0, shift: 0.1 })).text).toMatch(/has no analysis yet/u);
    expect((await call({ op: "set_sections", asset_id: songId, expected_revision: 0, sections: null })).text).toMatch(/has no analysis yet/u);
    expect((await call({ op: "fix_hits", asset_id: songId, expected_revision: 0, drop_hits: [1] })).text).toMatch(/has no analysis yet/u);
    expect((await call({ op: "fix_words", asset_id: songId, word: 0, shift: 0.1 })).text).toMatch(/fix_words needs expected_revision/u);
    expect((await call({ op: "run", asset_id: lyrics })).text).toMatch(/lyric video needs a song/u);
    expect(engine.jobs.queue.list({ type: "analyze_song", limit: 100 }).filter((job) => job.payload.sourceAssetId === songId)).toEqual([]);
  });

  async function sidecarJson(artifactId: string, name: string): Promise<unknown> {
    const read = await engine.files.read(artifactId, name);
    if (!read.ok) throw new Error(read.error.message);
    return JSON.parse(read.value.toString("utf8")) as unknown;
  }

  async function dotfiles(artifactId: string): Promise<string[]> {
    const manifest = await engine.files.manifest(artifactId, { includeDotfiles: true });
    if (!manifest.ok) throw new Error(manifest.error.message);
    return manifest.value.files.map((file) => file.name).filter((name) => name.startsWith("."));
  }

  it("aligns the sheet on the trimmed vocal stem through a stand-in for forced alignment and prices it per second", async () => {
    process.env.ELEVENLABS_API_KEY = "offline-elevenlabs-key";
    const songId = await addFile("audio", "Aligned Song", "original.wav", mixWav);
    const lyrics = await addFile("script", "Lyrics", "original.md", SHEET);

    const result = await analysed({ op: "run", asset_id: songId, lyrics_asset_id: lyrics });

    expect(stemRequests.map((request) => request.url)).toEqual(["/v1/music/stem-separation", "/v1/forced-alignment"]);
    const form = await formOf(stemRequests[1]!);
    expect(form.get("text")).toBe(SUNG_TEXT.replaceAll("\n", "\r\n"));
    const flacPath = join(dir, "aligned-upload.flac");
    await writeFile(flacPath, Buffer.from(await (form.get("file") as File).arrayBuffer()));
    const flac = await probeVideo(flacPath);
    expect(flac).toMatchObject({ audioCodec: "flac", audioStream: { audio: { sampleRateHz: 16000, channels: 1 } } });
    expect(flac.audioDuration).toBeCloseTo(30, 1);
    const vocalsPath = join(dir, "vocals-reference.wav");
    await writeFile(vocalsPath, encodeTestWav(song.stems.vocals));
    const sent = await decodeMonoSamples(flacPath, { sampleRate: 11025, maxSeconds: 40 });
    const reference = await decodeMonoSamples(vocalsPath, { sampleRate: 11025, maxSeconds: 40 });
    expect(Math.abs(measureStemLag(reference, sent, 11025)?.seconds ?? 1)).toBeLessThan(0.002);

    expect(result).toMatchObject({
      status: "completed", sections_from: "lyrics tags", cost_usd: null, unpriced: ["stem separation"], paid: ["stem separation", "forced alignment"],
      words: { count: 19, timed: 19, interpolated: 0, lines: 4, gaps: 0 },
      alignment: { audio: "vocals", mapped_by: "words" },
    });
    expect(result.priced_usd).toBeCloseTo(30 * ALIGNMENT_USD_PER_SECOND, 6);
    expect(result.alignment?.lag_ms).toBeCloseTo((1105 / 44100) * 1000, 0);
    expect(result.notes).not.toContain("the sheet has section tags but no word timing yet: one unconfirmed section until the lyrics are aligned");
    const chorus = result.sections.find((section) => section.name.startsWith("chorus"));
    expect(chorus?.source).toBe("lyrics-tag");
    expect(chorus?.t0).toBeLessThanOrEqual(scripted(9).start);
    expect(chorus?.t0).toBeGreaterThan(scripted(9).start - 2.05);

    const stored = await sidecarJson(songId, ".song-alignment.json") as { text: string; audio: { source: string }; response: { words: Array<{ text: string; start: number }> } };
    expect(stored).toMatchObject({ text: SUNG_TEXT, audio: { source: "vocals" } });
    expect(stored.response.words.filter((word) => word.text.trim()).map((word) => word.start)).toEqual(Array.from({ length: 19 }, (_, k) => scripted(k).start));
    const read = await analysed({ op: "get", asset_id: songId, include: ["words", "display", "downbeats"] });
    expect(read.include?.downbeats?.some((downbeat) => Math.abs(downbeat - (chorus?.t0 ?? 0)) < 0.06)).toBe(true);
    expect(read.include?.words?.map((word) => word.t0)).toEqual(Array.from({ length: 19 }, (_, k) => startOf(k)));
    expect(read.include?.words?.map((word) => word.line)).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3]);
    expect(read.include?.display?.map((line) => [line.line, line.text, line.t0])).toEqual([
      [0, "we were young and free", startOf(0)],
      [1, "running through the night", startOf(5)],
      [2, "hold on to the light", startOf(9)],
      [3, "hold on to the light", startOf(14)],
    ]);

    const rows = engine.usage.recent(20).filter((row) => row.provider === "elevenlabs" && row.artifactId === songId);
    expect(rows).toHaveLength(2);
    const aligned = rows.find((row) => row.costUsd !== null);
    expect(aligned).toMatchObject({ status: "completed" });
    expect(aligned?.costUsd).toBeCloseTo(30 * ALIGNMENT_USD_PER_SECOND, 9);
    expect(rows.filter((row) => row.costUsd === null)).toHaveLength(1);

    expect(await analysed({ op: "run", asset_id: songId })).toMatchObject({ status: "cached", cost_usd: 0 });
    expect(await analysed({ op: "run", asset_id: songId, force: true })).toMatchObject({ status: "completed", cost_usd: 0, paid: [] });
    expect(stemRequests).toHaveLength(2);

    const edited = await engine.files.write(lyrics, "original.md", SHEET.replace("young and free", "young and wild"));
    if (!edited.ok) throw new Error(edited.error.message);
    expect(await analysed({ op: "get", asset_id: songId })).toMatchObject({
      stale: ["the lyrics sheet changed"], next_run: { cached: false, paid: ["forced alignment"], estimate_usd: expect.closeTo(30 * ALIGNMENT_USD_PER_SECOND, 6) },
    });
    const realigned = await analysed({ op: "run", asset_id: songId });
    expect(stemRequests.map((request) => request.url).slice(2)).toEqual(["/v1/forced-alignment"]);
    expect((await formOf(stemRequests[2]!)).get("text")).toBe(SUNG_TEXT.replace("young and free", "young and wild").replaceAll("\n", "\r\n"));
    expect(realigned).toMatchObject({ status: "completed", paid: ["forced alignment"] });
    expect(realigned.cost_usd).toBeCloseTo(30 * ALIGNMENT_USD_PER_SECOND, 6);
  }, testBudget(240_000));

  it("returns isError and keeps no alignment when the service answers 422", async () => {
    process.env.ELEVENLABS_API_KEY = "offline-elevenlabs-key";
    alignmentStatus = 422;
    const songId = await addFile("audio", "Unalignable", "original.wav", mixWav);
    const lyrics = await addFile("script", "Lyrics", "original.md", SHEET);

    const result = await call({ op: "run", asset_id: songId, lyrics_asset_id: lyrics, stems: await stemAssets() });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Song analysis failed: .*(422|could not be aligned)/u);
    expect(stemRequests.map((request) => request.url)).toEqual(["/v1/forced-alignment"]);
    expect(await dotfiles(songId)).not.toContain(".song-alignment.json");
    expect(await dotfiles(songId)).not.toContain(".song-analysis.json");
  }, testBudget(120_000));

  it("refuses a display sheet that consumes the wrong words, and a sheet with digits, before any paid call", async () => {
    process.env.ELEVENLABS_API_KEY = "offline-elevenlabs-key";
    const songId = await addFile("audio", "Refused", "original.wav", mixWav);
    const lyrics = await addFile("script", "Lyrics", "original.md", SHEET);
    const display = await addFile("script", "Display", "original.md", "[Verse 1]\nWE'RE|2 young\nrunning through the night\n[Chorus]\nhold on to the light\nhold on to the light\n");
    const digits = await addFile("script", "Digits", "original.md", "[Verse]\nwe were 22\n");

    const wrong = await call({ op: "run", asset_id: songId, lyrics_asset_id: lyrics, display_asset_id: display });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toMatch(/^The display sheet .*line 0: display consumes 3 of 5 sung words/u);
    expect((await call({ op: "run", asset_id: songId, lyrics_asset_id: digits })).text).toMatch(/must be spelled as sung before it is aligned: line 0 "we were 22": digits are not aligned/u);
    expect((await call({ op: "run", asset_id: songId, display_asset_id: display, lyrics_asset_id: null })).text).toMatch(/display_asset_id needs lyrics_asset_id/u);
    expect(stemRequests).toEqual([]);
    expect(engine.jobs.queue.list({ type: "analyze_song", limit: 100 }).filter((job) => job.payload.sourceAssetId === songId)).toEqual([]);
  }, testBudget(60_000));

  it("lists the lines sung with other words with check_sung and keeps the check on later runs", async () => {
    process.env.ELEVENLABS_API_KEY = "offline-elevenlabs-key";
    heard = sungWords(SUNG_TEXT.replace("the night", "the day"));
    const songId = await addFile("audio", "Sung", "original.wav", mixWav);
    const lyrics = await addFile("script", "Lyrics", "original.md", SHEET);
    const display = await addFile("script", "Display", "original.md", "[Verse 1]\nWE'RE|2 young and free\nrunning through the night\n[Chorus]\nhold on to the light\n*HOLD* ON to the light\n");
    const stems = await stemAssets();

    const result = await analysed({ op: "run", asset_id: songId, lyrics_asset_id: lyrics, display_asset_id: display, stems, check_sung: true });

    expect(stemRequests.map((request) => request.url)).toEqual(["/v1/forced-alignment", "/v1/speech-to-text"]);
    const scribe = await formOf(stemRequests[1]!);
    expect(scribe.get("model_id")).toBe("scribe_v2");
    expect(Buffer.from(await (scribe.get("file") as File).arrayBuffer()).equals(encodeTestWav(song.stems.vocals))).toBe(true);
    expect(result).toMatchObject({
      status: "completed", paid: ["forced alignment", "sung check"],
      sung_check: { audio: "vocals", heard_words: 19, lines_sung_differently: 1, lines: [{ line: 1, sheet: "running through the night", heard: "running through the day", similarity: 0.75 }] },
    });
    expect(result.cost_usd).toBeCloseTo(2 * 30 * ALIGNMENT_USD_PER_SECOND, 6);
    const read = await analysed({ op: "get", asset_id: songId, include: ["display"] });
    expect(read.include?.display?.map((line) => line.text)).toEqual(["WE'RE young and free", "running through the night", "hold on to the light", "HOLD ON to the light"]);

    expect(await analysed({ op: "run", asset_id: songId })).toMatchObject({ status: "cached", sung_check: { lines_sung_differently: 1 } });
    const rebarred = await analysed({ op: "set_bars", asset_id: songId, expected_revision: 0, phase: 2 });
    expect(rebarred).toMatchObject({ status: "completed", paid: [], cost_usd: 0, sung_check: { lines_sung_differently: 1 } });
    expect(stemRequests).toHaveLength(2);
    expect(await analysed({ op: "run", asset_id: songId, check_sung: false })).toMatchObject({ status: "completed", sung_check: null, cost_usd: 0 });
    expect(stemRequests).toHaveLength(2);
  }, testBudget(180_000));

  async function alignedSong(label: string, sheet: string = SHEET): Promise<{ songId: string; lyrics: string; first: Summary }> {
    process.env.ELEVENLABS_API_KEY = "offline-elevenlabs-key";
    const songId = await addFile("audio", label, "original.wav", mixWav);
    const lyrics = await addFile("script", "Lyrics", "original.md", sheet);
    const first = await analysed({ op: "run", asset_id: songId, lyrics_asset_id: lyrics, stems: await stemAssets() });
    return { songId, lyrics, first };
  }

  it("fixes a word and shifts a line against the corrections revision, and both survive force", async () => {
    timing = (index) => {
      const word = scripted(index);
      if (index === 3) return { start: word.start, end: word.start + 1.6 };
      if (index >= 9 && index <= 13) return { start: word.start - 3, end: word.end - 3 };
      return word;
    };
    const { songId, first } = await alignedSong("Fixed Song");
    expect(first.ear_check.map((line) => [line.line, line.kinds])).toEqual([[2, ["order"]], [0, ["length"]]]);
    expect(first.ear_check[0]!.msgs).toEqual([`word 9 "hold" starts at 9.80 s, before word 8 "night" (11.60 s)`]);
    const chorusBefore = first.sections.find((section) => section.name.startsWith("chorus"))!;

    const wordFixed = await analysed({ op: "fix_words", asset_id: songId, expected_revision: 0, word: 3, t1: 6.1, note: "the held note ends on the snare" });
    expect(wordFixed).toMatchObject({
      status: "completed", revision: 1, paid: [], cost_usd: 0,
      fixed: [{ line: 0, word: "and", t0: startOf(3), t1: 6.1 }], corrections: { word_fixes: 1, orphaned_fixes: [] },
    });
    expect(wordFixed.ear_check.map((line) => line.line)).toEqual([2]);

    const lineShifted = await analysed({ op: "fix_words", asset_id: songId, expected_revision: 1, line: 2, shift: 3 });
    expect(lineShifted).toMatchObject({ revision: 2, ear_check: [], corrections: { word_fixes: 6 } });
    const chorus = lineShifted.sections.find((section) => section.name.startsWith("chorus"))!;
    expect(chorus.t0).toBeGreaterThan(chorusBefore.t0);
    expect(chorus.t0).toBeLessThanOrEqual(startOf(9));
    expect(chorus.t0).toBeGreaterThan(startOf(9) - 2.05);

    const read = await analysed({ op: "get", asset_id: songId, include: ["words", "display"] });
    expect(read).toMatchObject({ stale: [], next_run: { cached: true, paid: [] } });
    expect(read.include?.words?.filter((word) => word.src === "manual").map((word) => [word.w, word.t0, word.t1])).toEqual([
      ["and", startOf(3), 6.1], ...["hold", "on", "to", "the", "light"].map((w, k) => [w, startOf(9 + k), startOf(9 + k) + 0.5]),
    ]);
    expect(read.include?.display?.[2]).toMatchObject({ line: 2, t0: startOf(9) });

    const forced = await analysed({ op: "run", asset_id: songId, force: true });
    expect(forced).toMatchObject({ status: "completed", revision: 2, paid: [], cost_usd: 0, ear_check: [], corrections: { word_fixes: 6 } });
    expect((await analysed({ op: "get", asset_id: songId, include: ["words"] })).include?.words).toEqual(read.include?.words);
    expect(stemRequests.map((request) => request.url)).toEqual(["/v1/forced-alignment"]);

    const refused = await call({ op: "fix_words", asset_id: songId, expected_revision: 1, word: 0, shift: 0.1 });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/revision 2, not 1/u);
    expect((await call({ op: "fix_words", asset_id: songId, expected_revision: 2, word: 0, t0: 29.8, t1: 31 })).text).toMatch(/bad times for word 0 "we": 29.8 to 31 s/u);
    expect((await analysed({ op: "get", asset_id: songId })).revision).toBe(2);
  }, testBudget(240_000));

  it("keeps a fix whose word left the sheet as orphaned, follows a fixed line to its new place and clears fixes", async () => {
    const { songId, lyrics } = await alignedSong("Edited Song");
    await analysed({ op: "fix_words", asset_id: songId, expected_revision: 0, word: 2, t0: 4.3, t1: 5 });
    await analysed({ op: "fix_words", asset_id: songId, expected_revision: 1, word: 16, t0: 21.5, t1: 22.1, note: "late" });

    const edited = await engine.files.write(lyrics, "original.md", `[Intro]\noh oh\n${SHEET.replace("young and free", "wild and free")}`);
    if (!edited.ok) throw new Error(edited.error.message);
    const stale = await call({ op: "fix_words", asset_id: songId, expected_revision: 2, word: 0, shift: 0.1 });
    expect(stale.text).toMatch(/^fix_words is free and only re-derives the analysis from what is cached, but the lyrics sheet changed: call analyze_song op=run first/u);

    const realigned = await analysed({ op: "run", asset_id: songId });
    const orphaned = [{ line: 0, word: "young", line_text: "we were young and free", t0: 4.3, t1: 5, note: null }];
    expect(realigned).toMatchObject({ status: "completed", paid: ["forced alignment"], revision: 2, corrections: { word_fixes: 1, orphaned_fixes: orphaned } });
    const read = await analysed({ op: "get", asset_id: songId, include: ["words"] });
    expect(read.corrections.orphaned_fixes).toEqual(orphaned);
    expect(read.include?.words?.filter((word) => word.src === "manual").map((word) => [word.line, word.w, word.t0, word.t1])).toEqual([[4, "to", 21.5, 22.1]]);
    expect(read.include?.words?.filter((word) => word.w === "to").map((word) => word.line)).toEqual([3, 4]);

    const cleared = await analysed({ op: "fix_words", asset_id: songId, expected_revision: 2, line: 4, clear: true });
    expect(cleared).toMatchObject({ revision: 3, corrections: { word_fixes: 0, orphaned_fixes: orphaned } });
    expect((await analysed({ op: "get", asset_id: songId, include: ["words"] })).include?.words?.some((word) => word.src === "manual")).toBe(false);
    expect(stemRequests.filter((request) => request.url === "/v1/forced-alignment")).toHaveLength(2);
  }, testBudget(240_000));

  it("replaces every section with set_sections, names them from the tags again with null, and adds and drops impacts", async () => {
    const { songId, first } = await alignedSong("Sectioned Song");
    expect(first.sections_from).toBe("lyrics tags");
    const downbeats = (await analysed({ op: "get", asset_id: songId, include: ["downbeats"] })).include?.downbeats ?? [];
    const sections = [{ name: "verse1", bar: 1 }, { name: "chorus1", line: 2 }, { name: "outro", t0: 25.1 }];

    const set = await analysed({ op: "set_sections", asset_id: songId, expected_revision: 0, sections });
    expect(set).toMatchObject({ status: "completed", revision: 1, paid: [], sections_from: "override", corrections: { sections } });
    expect(set.sections.map((section) => [section.name, section.source])).toEqual([["intro", "set"], ["verse1", "set"], ["chorus1", "set"], ["outro", "set"]]);
    expect(set.sections[1]!.t0).toBeCloseTo(downbeats[1]!, 3);
    expect(set.sections[2]!.t0).toBeLessThanOrEqual(startOf(9));
    expect(set.sections[2]!.t0).toBeGreaterThan(startOf(9) - 2.05);
    const nearest = downbeats.reduce((best, d) => (Math.abs(d - 25.1) < Math.abs(best - 25.1) ? d : best));
    expect(set.sections[3]!.t0).toBeCloseTo(nearest, 3);
    expect((await analysed({ op: "run", asset_id: songId, force: true })).sections).toEqual(set.sections);

    expect((await call({ op: "set_sections", asset_id: songId, expected_revision: 1, sections: [{ name: "x", bar: 999 }] })).text).toMatch(/bar 999 is outside/u);
    expect((await call({ op: "set_sections", asset_id: songId, expected_revision: 1, sections: [{ name: "x" }] })).text).toMatch(/section 0 \("x"\) needs exactly one of t0/u);
    expect((await call({ op: "set_sections", asset_id: songId, expected_revision: 1, sections: [] })).text).toMatch(/at least one section/u);
    expect((await call({ op: "set_sections", asset_id: songId, expected_revision: 1 })).text).toMatch(/set_sections needs sections/u);
    expect((await call({ op: "set_sections", asset_id: songId, expected_revision: 0, sections: null })).text).toMatch(/revision 1, not 0/u);

    const restored = await analysed({ op: "set_sections", asset_id: songId, expected_revision: 1, sections: null });
    expect(restored).toMatchObject({ revision: 2, sections_from: "lyrics tags", sections: first.sections, corrections: { sections: null } });

    const impacts = (await analysed({ op: "get", asset_id: songId, include: ["hits"] })).include?.hits?.impacts ?? [];
    expect(impacts.length).toBeGreaterThan(0);
    const free = [4, 8, 16, 20, 24, 27].find((t) => impacts.every((hit) => Math.abs(hit.t - t) > 2.5))!;
    const fixed = await analysed({ op: "fix_hits", asset_id: songId, expected_revision: 2, add_hits: [{ t: free, strength: 0.9 }], drop_hits: [impacts[0]!.t] });
    expect(fixed).toMatchObject({ revision: 3, corrections: { hits: { add: [{ t: free, strength: 0.9 }], drop: [impacts[0]!.t] } } });
    const after = (await analysed({ op: "get", asset_id: songId, include: ["hits"] })).include?.hits?.impacts ?? [];
    expect(after).toContainEqual({ t: free, score: 0.9 });
    expect(after.some((hit) => Math.abs(hit.t - impacts[0]!.t) < 0.3)).toBe(false);
    expect((await call({ op: "fix_hits", asset_id: songId, expected_revision: 3, add_hits: [{ t: 31, strength: 0.5 }] })).text).toMatch(/inside the song/u);
    const cleared = await analysed({ op: "fix_hits", asset_id: songId, expected_revision: 3, add_hits: null, drop_hits: null });
    expect(cleared).toMatchObject({ revision: 4, corrections: { hits: null } });
    expect((await analysed({ op: "get", asset_id: songId, include: ["hits"] })).include?.hits?.impacts).toEqual(impacts);
    expect(stemRequests.map((request) => request.url)).toEqual(["/v1/forced-alignment"]);
  }, testBudget(240_000));
});
