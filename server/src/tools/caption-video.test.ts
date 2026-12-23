import { readCaptionRenderRequest } from "../captions/render.js";
import { readCaptionDraft, writeCaptionDraft } from "../captions/drafts.js";
import { writeGraphicsDraft } from "../graphics/drafts.js";
import { graphicsDocumentFromLayers } from "../graphics/model.js";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Client } from "@modelcontextprotocol/client";
import { randomUUID } from "node:crypto";
import type { Engine } from "videobook-engine";
import { NOTEBOOK_GRID_COLUMN_COUNT, NOTEBOOK_GRID_ROW_COUNT } from "videobook-engine";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { writeAnalysisComponent } from "../analysis-components.js";
import { CAPTION_TRANSLATION, translationComponentKey } from "../captions/analysis.js";
import { captionsToSubtitleFile } from "../captions/export.js";
import { LEGACY_ALIVE_SETTINGS_KEY } from "../captions/legacy.js";
import type { CaptionDocument } from "../captions/model.js";
import { joinCaptionWords } from "../captions/script.js";
import type { CaptionReadModel } from "../captions/service.js";
import { createEngineForTest } from "../engine.js";
import { FFMPEG, probeVideo } from "../ffmpeg.js";
import { configureProviderEndpoints } from "../media/endpoints.js";
import { synthesizeWordTimings } from "../jobs/_translate-transcript.js";
import { registerMediaProbe } from "../notebook-media-ops.js";
import { toolSpendsMoney } from "../paid-tools.js";
import { pauseBookQueueForTests, queue, resumeBookQueueForTests, waitForBookQueuesIdleForTests } from "../queue.js";
import { createTestClient } from "../test-client.js";
import { testBudget } from "../test-budget.js";
import { getAllToolDefs } from "./index.js";
import { buildRoutableTools } from "../chat-router.js";

const execFileAsync = promisify(execFile);
const BURSTS = "sin(2*PI*440*t)*(0.8*between(t,0.5,0.8)+0.8*between(t,1.0,1.7)+0.2*between(t,2.5,2.8))";

function transcript(third = "burning.") {
  return {
    language_code: "eng",
    words: [
      { text: "We", start: 0.5, end: 0.7, type: "word" },
      { text: " ", start: 0.7, end: 0.7, type: "spacing" },
      { text: "were", start: 0.7, end: 0.95, type: "word" },
      { text: third, start: 1.05, end: 1.7, type: "word" },
      { text: "quiet", start: 2.5, end: 2.8, type: "word" },
    ],
  };
}

function letters(texts: readonly string[], start: number, step: number) {
  return texts.map((text, index) => ({ text, start: start + index * step, end: start + (index + 1) * step, type: "word" }));
}

const THAI_CLAUSES = ["ฉันชอบกินข้าวมาก", "แมวนอนอยู่บนโต๊ะ"];

function thaiTranscript() {
  return {
    language_code: "tha",
    words: [
      ...letters(["ฉั", "น", "ช", "อ", "บ", "กิ", "น", "ข้", "า", "ว", "ม", "า", "ก"], 0.5, 0.1),
      { text: " ", start: 1.8, end: 1.8, type: "spacing" },
      ...letters(["แ", "ม", "ว", "น", "อ", "น", "อ", "ยู่", "บ", "น", "โ", "ต๊", "ะ"], 2, 0.08),
    ],
  };
}

type LineRequest = { name: string; instructions: string; lines: Array<{ i: number; text: string; translation?: string }> };

function responsesBody(text: string): string {
  return JSON.stringify({
    id: "resp_caption_lines", object: "response", created_at: 0, status: "completed", model: "gpt-5.6-sol",
    output: [{ type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }],
    instructions: null, previous_response_id: null, temperature: null, top_p: null, max_output_tokens: null,
    store: false, tools: [], reasoning: null, text: { format: { type: "text" } },
    usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 }, error: null, incomplete_details: null, metadata: {},
  });
}

function english(text: string): string {
  return `EN(${text})`;
}

function phraseTexts(document: CaptionDocument): string[] {
  return document.phrases.map((phrase) => joinCaptionWords(phrase.wordIds.map((id) => document.words.find((word) => word.id === id)!.text)));
}

type TextContent = Array<{ type: string; text: string }>;
type Read = CaptionReadModel & { document: CaptionDocument; draft: NonNullable<CaptionReadModel["draft"]> };
type Saved = { status: string; revision: string; saved: boolean; reseed: { kept: number; unplaced: number } | null; document?: CaptionDocument };
type Payload = Partial<Read> & Partial<Saved> & { message?: string; status?: string; revision?: string | null };

describe("caption_video", () => {
  let client: Client;
  let engine: Engine;
  let tempDir: string;
  let mediaCount = 0;
  const bookId = "caption-video-book";

  async function render(audio: boolean): Promise<Buffer> {
    mediaCount += 1;
    const output = join(tempDir, `clip-${mediaCount}.mp4`);
    await execFileAsync(FFMPEG, [
      "-y", "-f", "lavfi", "-i", `color=c=gray:s=320x180:r=24:d=3.2,drawbox=x=${mediaCount * 9}:y=8:w=24:h=24:c=white:t=fill`,
      ...(audio ? ["-f", "lavfi", "-i", `aevalsrc='${BURSTS}':s=44100:d=3.2`] : []),
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      ...(audio ? ["-c:a", "aac", "-shortest"] : ["-an"]),
      output,
    ]);
    return readFile(output);
  }

  async function writeVideo(artifactId: string, bytes: Buffer): Promise<void> {
    const written = await engine.files.write(artifactId, "original.mp4", bytes);
    if (!written.ok) throw new Error(written.error.message);
    const manifest = await engine.files.manifest(artifactId);
    if (!manifest.ok) throw new Error(manifest.error.message);
    await registerMediaProbe(engine, artifactId, "original.mp4", await probeVideo(join(manifest.value.path, "original.mp4")));
  }

  async function writeTranscript(artifactId: string, value: object): Promise<void> {
    const written = await engine.files.write(artifactId, "elevenlabs.json", JSON.stringify(value));
    if (!written.ok) throw new Error(written.error.message);
  }

  async function video(options: { audio?: boolean; transcript?: object | null } = {}): Promise<string> {
    const created = await engine.artifacts.create("video", "night drive");
    if (!created.ok) throw new Error(created.error.message);
    await writeVideo(created.value.artifactId, await render(options.audio ?? true));
    if (options.transcript !== null) await writeTranscript(created.value.artifactId, options.transcript ?? transcript());
    return created.value.artifactId;
  }

  async function fileHashes(artifactId: string): Promise<Record<string, string>> {
    const manifest = await engine.files.manifest(artifactId);
    if (!manifest.ok) throw new Error(manifest.error.message);
    return Object.fromEntries(manifest.value.files.map((file) => [file.name, file.objectHash]));
  }

  async function call(args: Record<string, unknown>): Promise<{ error: boolean; body: Payload }> {
    const result = await client.callTool({ name: "caption_video", arguments: { book_id: bookId, ...args } });
    const text = (result.content as TextContent)[0].text;
    try {
      return { error: result.isError === true, body: JSON.parse(text) as Payload };
    } catch {
      return { error: result.isError === true, body: { message: text } };
    }
  }

  async function ok<T = Read>(args: Record<string, unknown>): Promise<T> {
    const result = await call(args);
    if (result.error) throw new Error(JSON.stringify(result.body));
    return result.body as T;
  }

  async function save(args: Record<string, unknown>): Promise<Saved> {
    return ok<Saved>({ op: "update", ...args });
  }

  async function ready(assetId: string, language = "original"): Promise<Read> {
    await ok({ asset_id: assetId, op: "prepare", language });
    await expect.poll(async () => (await ok({ asset_id: assetId, language })).status, { timeout: testBudget(30_000) }).toBe("ready");
    return ok({ asset_id: assetId, language, detail: "full" });
  }

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videobook-caption-video-"));
    await queue.start();
    client = await createTestClient(tempDir);
    engine = createEngineForTest(tempDir);
    await client.callTool({ name: "create_project", arguments: { book_id: bookId } });
  });

  beforeEach(() => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ELEVENLABS_API_KEY", "");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(20_000) }).catch(() => undefined);
    await client?.close();
    await queue.stop();
    if (tempDir) await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("reads status without starting work, prepares free vocal timing, then serves a seeded draft", async () => {
    const assetId = await video();
    const first = await ok({ asset_id: assetId });
    expect(first).toMatchObject({ status: "needs_prepare", draft: null, components: { transcript: { status: "ready" }, vocal: { status: "missing" }, regions: { status: "unavailable" } } });
    expect(engine.jobs.queue.list({ type: "caption_vocal", limit: 50 }).filter((job) => job.payload.sourceArtifactId === assetId)).toHaveLength(0);
    const full = await ready(assetId);
    expect(full.draft).toMatchObject({ saved: false, stale_source: false, analysis_newer: false, word_count: 4, word_timing: "measured" });
    expect(full.draft.revision).toMatch(/^seed:/);
    expect(full.document.words.map((word) => word.text)).toEqual(["We", "were", "burning", "quiet"]);
    expect(full.document.style.preset).toBe("karaoke");
    expect(full.document.aspect).toBe("9:16");
    expect(full.source).toMatchObject({ width: 320, height: 180, fps: 24, has_audio: true });
    expect(full.envelope?.values.length).toBeGreaterThan(0);
    const summary = await ok({ asset_id: assetId });
    expect(summary.document).toBeUndefined();
    expect(summary.envelope).toBeUndefined();
  });

  it("captions Thai from ElevenLabs letters as whole words and keeps its clause space", async () => {
    const assetId = await video({ transcript: thaiTranscript() });
    const full = await ready(assetId);
    expect(full.document.words.map((word) => word.text)).toEqual(["ฉัน", "ชอบ", "กิน", "ข้าว", "มาก", "แมว", "นอน", "อยู่", "บน", "โต๊ะ"]);
    expect(full.document.words[1]).toMatchObject({ start: 0.7, end: 1 });
    expect(phraseTexts(full.document)).toEqual(THAI_CLAUSES);
    expect(full.draft).toMatchObject({ word_count: 10, phrase_count: 2 });
    expect(captionsToSubtitleFile(full.document, "srt")).toContain(`${THAI_CLAUSES[0]}\n`);
  });

  it("seeds Thai subtitles from a translation with one phrase per Thai clause", async () => {
    const assetId = await video();
    const text = THAI_CLAUSES.join(" ");
    const sidecar = { targetLanguage: "th", segments: [{ start: 0.5, end: 2.8, text, words: synthesizeWordTimings(text, 0.5, 2.8) }] };
    const written = await engine.files.write(assetId, "elevenlabs.th.json", JSON.stringify(sidecar));
    if (!written.ok) throw new Error(written.error.message);
    const hashes = await fileHashes(assetId);
    writeAnalysisComponent(engine, {
      component: CAPTION_TRANSLATION.component,
      key: translationComponentKey(hashes["original.mp4"], hashes["elevenlabs.json"], "th"),
      artifactId: assetId,
      sourceHash: hashes["original.mp4"],
      provenance: { analyzer: "test", version: CAPTION_TRANSLATION.version, provider: null, model: null, createdAt: new Date().toISOString() },
      value: { file: "elevenlabs.th.json", fileHash: hashes["elevenlabs.th.json"], language: "th", wordCount: 10 },
    });
    const full = await ready(assetId, "th");
    expect(full.document).toMatchObject({ language: "th", wordTiming: "estimated" });
    expect(phraseTexts(full.document)).toEqual(THAI_CLAUSES);
  });

  it("saves edits against the reviewed revision and refuses stale revisions", async () => {
    const assetId = await video();
    const full = await ready(assetId);
    const saved = await save({
      asset_id: assetId, expected_revision: full.draft.revision,
      edits: [{ op: "set_word_text", word_id: "w2", text: "are" }, { op: "set_position", y: 0.35 }],
    });
    expect(saved).toMatchObject({ status: "saved", saved: true });
    const after = await ok({ asset_id: assetId, detail: "full" });
    expect(after.draft).toMatchObject({ revision: saved.revision, saved: true, corrected_words: 1 });
    expect(after.document.positions).toEqual({ "9:16": 0.35 });
    const conflict = await call({ asset_id: assetId, op: "update", expected_revision: full.draft.revision, edits: [{ op: "hide_word", word_id: "w1", hidden: true }] });
    expect(conflict).toMatchObject({ error: true, body: { status: "conflict", revision: saved.revision } });
    const invalid = await call({ asset_id: assetId, op: "update", expected_revision: saved.revision, edits: [{ op: "set_word_timing", word_id: "w3", start: 0.1, end: 0.3 }] });
    expect(invalid).toMatchObject({ error: true, body: { status: "invalid" } });
    const replacement = { ...after.document, style: { ...after.document.style, preset: "stack" } };
    const replaced = await save({ asset_id: assetId, expected_revision: saved.revision, document: replacement });
    expect((await ok({ asset_id: assetId, detail: "full" })).document.style.preset).toBe("stack");
    const rebound = await call({ asset_id: assetId, op: "update", expected_revision: replaced.revision, document: { ...replacement, source: { ...replacement.source, durationSeconds: 99 } } });
    expect(rebound).toMatchObject({ error: true, body: { status: "invalid" } });
    const both = await call({ asset_id: assetId, op: "update", expected_revision: replaced.revision, edits: [], resolve: "discard" });
    expect(both).toMatchObject({ error: true, body: { status: "invalid" } });
  });

  it("ignores a draft saved by an earlier document version and serves the current seed", async () => {
    const assetId = await video({ transcript: thaiTranscript() });
    const full = await ready(assetId);
    const letters = thaiTranscript().words.filter((token) => token.type === "word").map((token, index) => ({
      ...full.document.words[0], id: `w${index + 1}`, text: token.text, start: token.start, end: token.end,
      analysed: { text: token.text, start: token.start, end: token.end, onset: token.start, energy: 0.5 },
    }));
    const stale = {
      revision: randomUUID(), updatedAt: new Date().toISOString(),
      document: { ...full.document, version: 1, words: letters, phrases: [{ id: "p99", wordIds: letters.map((item) => item.id), positions: {} }], nextId: 100 },
    };
    expect(engine.settings.set(`captions.draft.${assetId}.original`, stale).ok).toBe(true);
    const read = await ok({ asset_id: assetId, detail: "full" });
    expect(read.draft).toMatchObject({ saved: false, word_count: 10, phrase_count: 2 });
    expect(read.document.version).toBe(2);
    expect(phraseTexts(read.document)).toEqual(THAI_CLAUSES);
  });

  it("flags newer analysis and reseeds while keeping corrections", async () => {
    const assetId = await video();
    const full = await ready(assetId);
    const saved = await save({ asset_id: assetId, expected_revision: full.draft.revision, edits: [{ op: "set_word_text", word_id: "w3", text: "turning" }] });
    await writeTranscript(assetId, transcript("yearning."));
    const newer = await ready(assetId);
    expect(newer.draft).toMatchObject({ revision: saved.revision, analysis_newer: true, stale_source: false });
    const reseeded = await save({ asset_id: assetId, expected_revision: saved.revision, resolve: "reseed", detail: "full" });
    expect(reseeded.reseed).toMatchObject({ kept: 1, unplaced: 0 });
    expect(reseeded.document?.words.map((word) => word.text)).toEqual(["We", "were", "turning", "quiet"]);
    expect((await ok({ asset_id: assetId })).draft.analysis_newer).toBe(false);
  });

  it("refuses edits on a changed video until the user keeps the timings, realigns or discards", async () => {
    const assetId = await video();
    const full = await ready(assetId);
    const saved = await save({ asset_id: assetId, expected_revision: full.draft.revision, edits: [{ op: "set_word_text", word_id: "w1", text: "Us" }] });
    await writeVideo(assetId, await render(true));
    const stale = await ok({ asset_id: assetId });
    expect(stale.draft).toMatchObject({ stale_source: true, revision: saved.revision });
    const refused = await call({ asset_id: assetId, op: "update", expected_revision: saved.revision, edits: [{ op: "hide_word", word_id: "w2", hidden: true }] });
    expect(refused).toMatchObject({ error: true, body: { status: "stale_source" } });
    await ready(assetId);
    const kept = await save({ asset_id: assetId, expected_revision: saved.revision, resolve: "keep_timings", detail: "full" });
    expect(kept.document?.words[0]).toMatchObject({ text: "Us", textCorrected: true });
    const now = await ok({ asset_id: assetId });
    expect(now.draft).toMatchObject({ stale_source: false, corrected_words: 1 });
    const discarded = await save({ asset_id: assetId, expected_revision: now.draft.revision, resolve: "discard" });
    expect(discarded).toMatchObject({ saved: false });
    expect((await ok({ asset_id: assetId })).draft).toMatchObject({ saved: false, corrected_words: 0 });
  });

  it("reports silent videos, unavailable providers and translation needs without spending", async () => {
    const silent = await video({ audio: false, transcript: null });
    expect(await ok({ asset_id: silent, op: "prepare" })).toMatchObject({ status: "silent", draft: null });
    const untranscribed = await video({ transcript: null });
    expect(await ok({ asset_id: untranscribed })).toMatchObject({ status: "unavailable", message: expect.stringMatching(/ELEVENLABS_API_KEY/), paid_work: [] });
    const translated = await video();
    await ready(translated);
    expect(await ok({ asset_id: translated, language: "es", op: "prepare" })).toMatchObject({
      status: "unavailable",
      message: expect.stringMatching(/OPENAI_API_KEY/),
      components: { translation: { status: "unavailable" } },
    });
    const invalid = await call({ asset_id: translated, language: "spanish" });
    expect(invalid).toMatchObject({ error: true, body: { message: expect.stringMatching(/language/) } });
  });

  it("seeds the draft style from saved Alive settings", async () => {
    const assetId = await video();
    const written = await engine.metadata.artifacts.write(assetId, LEGACY_ALIVE_SETTINGS_KEY, { style: "punch", motion: "slam", hitColor: "#72e7aa" });
    if (!written.ok) throw new Error(written.error.message);
    const full = await ready(assetId);
    expect(full.document.style).toMatchObject({ preset: "punch", motion: "slam", highlightColor: "#72E7AA" });
  });

  async function notebookWith(assetId: string, fill = false): Promise<string> {
    const notebook = await engine.notebooks.create(`Captions ${randomUUID()}`);
    if (!notebook.ok) throw new Error(notebook.error.message);
    const cells = [engine.notebooks.createCell({ type: "video", slot: { row: 0, column: 0 }, outputArtifactId: assetId })];
    for (let row = 0; fill && row < NOTEBOOK_GRID_ROW_COUNT; row += 1) {
      for (let column = 0; column < NOTEBOOK_GRID_COLUMN_COUNT; column += 1) {
        if (row === 0 && column === 0) continue;
        cells.push(engine.notebooks.createCell({ type: "prompt", slot: { row, column }, prompt: "filler" }));
      }
    }
    const written = await engine.notebooks.write({ ...notebook.value, cells });
    if (!written.ok) throw new Error(written.error.message);
    return notebook.value.id;
  }

  it("validates render requests before queueing and reuses a request on retry", async () => {
    const assetId = await video();
    const full = await ready(assetId);
    const notebookId = await notebookWith(assetId);
    const realBookId = engine.book.get().bookId;
    const requestId = randomUUID();
    const base = { asset_id: assetId, op: "render", notebook_id: notebookId, source_hash: full.source.media_hash };
    await pauseBookQueueForTests(realBookId);
    try {
      const first = await ok<{ job_id: number; status: string; output_artifact_id: string; render: { status: string; job_id: number; output_asset_id: string } }>({ ...base, expected_revision: full.draft.revision, request_id: requestId });
      expect(first.render).toMatchObject({ status: "queued" });
      expect(first).toMatchObject({ job_id: first.render.job_id, status: "queued", output_artifact_id: first.render.output_asset_id });
      expect(first.render.output_asset_id).not.toBe(assetId);
      const persisted = await ok({ asset_id: assetId });
      expect(persisted.draft).toMatchObject({ saved: true });
      expect(persisted).toMatchObject({ render: { status: "queued", job_id: first.render.job_id } });
      const retried = await ok<{ render: { job_id: number; output_asset_id: string } }>({ ...base, expected_revision: full.draft.revision, request_id: requestId });
      expect(retried.render).toMatchObject({ job_id: first.render.job_id, output_asset_id: first.render.output_asset_id });
      const reused = await call({ ...base, expected_revision: persisted.draft.revision, request_id: requestId });
      expect(reused).toMatchObject({ error: true, body: { status: "invalid", message: expect.stringMatching(/different render/) } });
      const hidden = await save({
        asset_id: assetId, expected_revision: persisted.draft.revision,
        edits: ["w1", "w2", "w3", "w4"].map((id) => ({ op: "hide_word", word_id: id, hidden: true })),
      });
      const empty = await call({ ...base, expected_revision: hidden.revision, request_id: randomUUID() });
      expect(empty).toMatchObject({ error: true, body: { status: "invalid", message: expect.stringMatching(/no words/) } });
      for (const job of engine.jobs.queue.list({ type: "render_captions", limit: 50 }).filter((candidate) => candidate.state === "queued")) {
        await engine.jobs.queue.abort(job.id, "render validation test");
      }
    } finally {
      await resumeBookQueueForTests(realBookId);
    }
    const full2 = await ready(await video());
    const crowded = await notebookWith(full2.asset_id, true);
    const noRoom = await call({ asset_id: full2.asset_id, op: "render", notebook_id: crowded, source_hash: full2.source.media_hash, expected_revision: full2.draft.revision, request_id: randomUUID() });
    expect(noRoom).toMatchObject({ error: true, body: { status: "invalid", message: expect.stringMatching(/empty cell/) } });
  });

  it("snapshots both drafts, refuses missing or stale drafts and routes either tool to one caption job", async () => {
    const assetId = await video();
    const full = await ready(assetId);
    const base = { asset_id: assetId, op: "render", source_hash: full.source.media_hash, expected_revision: full.draft.revision, with_graphics: true };
    expect(await call({ ...base, request_id: randomUUID() })).toMatchObject({ error: true, body: { status: "not_ready" } });
    const document = graphicsDocumentFromLayers([{ kind: "text", items: [{ text: "Headline" }] }]);
    const graphics = writeGraphicsDraft(engine, assetId, document);
    expect(await call({ ...base, graphics_revision: "old", request_id: randomUUID() })).toMatchObject({ error: true, body: { status: "invalid" } });
    const realBookId = engine.book.get().bookId;
    await pauseBookQueueForTests(realBookId);
    try {
      const requestId = randomUUID();
      const first = await ok<{ job_id: number }>({ ...base, graphics_revision: graphics.revision, request_id: requestId });
      const request = readCaptionRenderRequest(engine, requestId)!;
      expect(request.graphics).toEqual({ revision: graphics.revision, document });
      expect(await ok({ ...base, graphics_revision: graphics.revision, request_id: requestId })).toMatchObject({ job_id: first.job_id });
      expect(engine.jobs.queue.get(first.job_id)?.payload.type).toBe("render_captions");
      const changed = writeGraphicsDraft(engine, assetId, document);
      expect(await call({ ...base, request_id: requestId })).toMatchObject({ error: true, body: { status: "invalid" } });
      const secondId = randomUUID();
      const saved = readCaptionDraft(engine, assetId, "original")!;
      const graphicsArgs = { book_id: bookId, asset_id: assetId, op: "render", expected_revision: changed.revision, source_hash: full.source.media_hash };
      const fromGraphics = async (extra: Record<string, unknown>) => {
        const result = await client.callTool({ name: "video_graphics", arguments: { ...graphicsArgs, request_id: randomUUID(), ...extra } });
        return { error: Boolean(result.isError), body: JSON.parse((result.content as TextContent)[0].text) as Record<string, unknown> };
      };
      expect(await fromGraphics({ with_subtitles: "th" })).toMatchObject({ error: true, body: { status: "not_ready" } });
      expect(await fromGraphics({ with_subtitles: "original", subtitles_revision: "old" })).toMatchObject({ error: true, body: { status: "invalid" } });
      expect(await fromGraphics({ with_subtitles: "original", subtitles_revision: saved.revision, request_id: secondId })).toMatchObject({ error: false, body: { status: "queued" } });
      expect(readCaptionRenderRequest(engine, secondId)?.graphics?.revision).toBe(changed.revision);
      expect(await fromGraphics({ op: "get" })).toMatchObject({ error: false, body: { render: { request_id: secondId, status: "queued" } } });
      expect(readCaptionRenderRequest(engine, secondId)?.fingerprint).not.toBe(request.fingerprint);
      writeCaptionDraft(engine, assetId, "original", { ...saved.document, source: { ...saved.document.source, mediaHash: "stale" } });
      expect(await fromGraphics({ with_subtitles: "original" })).toMatchObject({ error: true, body: { status: "stale_source" } });
    } finally {
      for (const job of engine.jobs.queue.list({ type: "render_captions", limit: 50 }).filter((candidate) => candidate.state === "queued")) {
        await engine.jobs.queue.abort(job.id, "stacked render validation test");
      }
      await resumeBookQueueForTests(realBookId);
    }
  });

  it("queues an in-place render into the source without an empty cell and keeps a request to one output", async () => {
    const full = await ready(await video());
    const crowded = await notebookWith(full.asset_id, true);
    const realBookId = engine.book.get().bookId;
    const base = {
      asset_id: full.asset_id, op: "render", notebook_id: crowded, source_hash: full.source.media_hash,
      expected_revision: full.draft.revision, request_id: randomUUID(),
    };
    await pauseBookQueueForTests(realBookId);
    try {
      const replaced = await ok<{ job_id: number; status: string; output_artifact_id: string; render: { job_id: number; output_asset_id: string } }>({ ...base, output: "replace" });
      expect(replaced).toMatchObject({
        status: "queued", job_id: replaced.render.job_id, output_artifact_id: full.asset_id, render: { output_asset_id: full.asset_id },
      });
      const job = engine.jobs.queue.get(replaced.job_id);
      expect(job?.payload).toMatchObject({
        type: "render_captions", assetId: full.asset_id, resultPlace: { sourceArtifactId: full.asset_id, notebookId: crowded },
      });
      const switched = await call({ ...base, output: "new" });
      expect(switched).toMatchObject({ error: true, body: { status: "invalid", message: expect.stringMatching(/different render/) } });
      const saved = await ok({ asset_id: full.asset_id });
      const newCopy = await call({ ...base, expected_revision: saved.draft.revision, request_id: randomUUID() });
      expect(newCopy).toMatchObject({ error: true, body: { status: "invalid", message: expect.stringMatching(/empty cell/) } });
      for (const queued of engine.jobs.queue.list({ type: "render_captions", limit: 50 }).filter((candidate) => candidate.state === "queued")) {
        await engine.jobs.queue.abort(queued.id, "in-place render validation test");
      }
    } finally {
      await resumeBookQueueForTests(realBookId);
    }
  });

  it("forgetting a video clears its drafts, cached analysis and render records", async () => {
    const assetId = await video();
    const full = await ready(assetId);
    await save({ asset_id: assetId, expected_revision: full.draft.revision, edits: [{ op: "set_word_text", word_id: "w1", text: "Us" }] });
    const keys = () => [`captions.draft.${assetId}.original`, `captions.drafts.${assetId}`, `analysis.index.${assetId}`].filter((key) => engine.settings.get(key) !== null);
    expect(keys()).toHaveLength(3);
    const forgotten = await client.callTool({ name: "delete_asset", arguments: { book_id: bookId, asset_id: assetId, forget: true } });
    expect(forgotten.isError).not.toBe(true);
    expect(keys()).toEqual([]);
  });

  it("without OpenAI, translated lines wait for hand-written text and never queue a translation", async () => {
    const assetId = await video({ transcript: thaiTranscript() });
    const full = await ready(assetId);
    const saved = await save({ asset_id: assetId, expected_revision: full.draft.revision, edits: [{ op: "set_translations", translations: [{ language: "en" }] }] });
    const read = await ok({ asset_id: assetId, op: "prepare" });
    expect(read).toMatchObject({ status: "ready", translations: [{ language: "en", status: "unavailable", available: false, job_id: null, missing_lines: 2, error: expect.stringMatching(/OPENAI_API_KEY/) }] });
    expect(read.paid_work.some((work) => work.component === "lines")).toBe(false);
    expect(engine.jobs.queue.list({ type: "caption_line_translation", limit: 50 }).filter((job) => job.payload.sourceArtifactId === assetId)).toEqual([]);
    const written = ["I really like eating rice.", "The cat sleeps on the table."];
    const own = await save({
      asset_id: assetId, expected_revision: saved.revision,
      edits: full.document.phrases.map((phrase, index) => ({ op: "set_phrase_translation", phrase_id: phrase.id, language: "en", text: written[index] })),
    });
    const done = await ok({ asset_id: assetId, op: "prepare", force: ["lines"], detail: "full" });
    expect(done.translations[0]).toMatchObject({ status: "ready", available: false, missing_lines: 0, lines: written.map((text) => ({ text, edited: true })) });
    expect(engine.jobs.queue.list({ type: "caption_line_translation", limit: 50 }).filter((job) => job.payload.sourceArtifactId === assetId)).toEqual([]);
    const same = await call({ asset_id: assetId, op: "update", expected_revision: own.revision, edits: [{ op: "set_translations", translations: [{ language: "th" }] }] });
    expect(same).toMatchObject({ error: true, body: { status: "invalid", message: expect.stringMatching(/already in th/) } });
  });

  describe("with OpenAI translating the lines", () => {
    let model: Server;
    let restoreEndpoints: () => void = () => undefined;
    let requests: LineRequest[] = [];

    function answer(body: string): string | null {
      const parsed = JSON.parse(body) as { instructions: string; input: Array<{ content: string }>; text: { format: { name: string } } };
      if (parsed.text.format.name !== "translated_subtitle_lines") return null;
      const content = parsed.input[0].content;
      const lines = JSON.parse(content.slice(content.indexOf("\n") + 1)) as LineRequest["lines"];
      requests.push({ name: parsed.text.format.name, instructions: parsed.instructions, lines });
      return responsesBody(JSON.stringify({ translations: lines.map((line) => line.translation ?? english(line.text)) }));
    }

    async function preparedWithoutRegions(assetId: string): Promise<Read> {
      await ok({ asset_id: assetId, op: "prepare", regions: false });
      await expect.poll(async () => (await ok({ asset_id: assetId })).status, { timeout: testBudget(30_000) }).toBe("ready");
      return ok({ asset_id: assetId, detail: "full" });
    }

    async function withEnglish(): Promise<{ assetId: string; full: Read }> {
      const assetId = await video({ transcript: thaiTranscript() });
      const full = await preparedWithoutRegions(assetId);
      await save({ asset_id: assetId, expected_revision: full.draft.revision, edits: [{ op: "set_translations", translations: [{ language: "en" }] }] });
      return { assetId, full };
    }

    async function translatedLines(assetId: string): Promise<Read> {
      await expect.poll(async () => (await ok({ asset_id: assetId })).translations[0]?.status, { timeout: testBudget(30_000) }).toBe("ready");
      return ok({ asset_id: assetId, detail: "full" });
    }

    beforeAll(async () => {
      model = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const body = answer(Buffer.concat(chunks).toString("utf8"));
          response.writeHead(body ? 200 : 400, { "content-type": "application/json" });
          response.end(body ?? JSON.stringify({ error: { message: "Only subtitle lines are answered here." } }));
        });
      });
      await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    });

    beforeEach(() => {
      requests = [];
      vi.stubEnv("OPENAI_API_KEY", "offline-openai-key");
      restoreEndpoints = configureProviderEndpoints({ openaiBaseURL: `http://127.0.0.1:${(model.address() as AddressInfo).port}` });
    });

    afterEach(() => restoreEndpoints());

    afterAll(async () => {
      await new Promise<void>((resolve) => {
        model.closeAllConnections();
        model.close(() => resolve());
      });
    });

    it("translates each Thai phrase into an English line under it and renders both from one snapshot", async () => {
      const { assetId, full } = await withEnglish();
      const pending = await ok({ asset_id: assetId });
      expect(pending.translations).toEqual([{ language: "en", status: "missing", available: true, job_id: null, error: null, missing_lines: 2 }]);
      expect(pending.paid_work).toContainEqual({ component: "lines", provider: "openai", description: "Translate 2 subtitle lines into English with OpenAI", usd: null });
      const refused = await call({ asset_id: assetId, op: "render", source_hash: full.source.media_hash, expected_revision: pending.draft.revision, request_id: randomUUID() });
      expect(refused).toMatchObject({ error: true, body: { status: "not_ready", message: expect.stringMatching(/2 English lines still missing/) } });

      await ok({ asset_id: assetId, op: "prepare", regions: false });
      const translated = await translatedLines(assetId);
      expect(requests).toHaveLength(1);
      expect(requests[0].lines).toEqual(THAI_CLAUSES.map((text, i) => ({ i, text })));
      expect(requests[0].instructions).toMatch(/from Thai into English/);
      expect(translated.translations[0]).toMatchObject({
        status: "ready",
        missing_lines: 0,
        lines: translated.document.phrases.map((phrase, index) => ({ phrase_id: phrase.id, text: english(THAI_CLAUSES[index]), edited: false })),
      });
      expect(translated.translation_memory).toEqual({ en: Object.fromEntries(THAI_CLAUSES.map((clause) => [clause, english(clause)])) });
      expect(translated.paid_work.some((work) => work.component === "lines")).toBe(false);
      expect(translated.document.phrases.some((phrase) => phrase.translations)).toBe(false);

      const realBookId = engine.book.get().bookId;
      await pauseBookQueueForTests(realBookId);
      try {
        const requestId = randomUUID();
        await ok({ asset_id: assetId, op: "render", source_hash: full.source.media_hash, expected_revision: translated.draft.revision, request_id: requestId });
        const request = readCaptionRenderRequest(engine, requestId);
        expect(request?.document.translations).toEqual([{ language: "en", color: "#FFFFFF", scale: 0.6 }]);
        expect(request?.document.phrases.map((phrase) => phrase.translations)).toEqual(THAI_CLAUSES.map((clause) => ({ en: english(clause) })));
        expect(readCaptionDraft(engine, assetId, "original")?.document.phrases.some((phrase) => phrase.translations)).toBe(false);
        for (const job of engine.jobs.queue.list({ type: "render_captions", limit: 50 }).filter((candidate) => candidate.state === "queued")) {
          await engine.jobs.queue.abort(job.id, "translated lines render test");
        }
      } finally {
        await resumeBookQueueForTests(realBookId);
      }
    });

    it("translates only lines whose Thai changed, keeps hand-written lines and can translate everything again", async () => {
      const { assetId } = await withEnglish();
      await ok({ asset_id: assetId, op: "prepare", regions: false });
      const first = await translatedLines(assetId);
      const [one, two] = first.document.phrases;
      const fixed = "เธอชอบกินข้าวมาก";
      const handWritten = "The cat sleeps on the table.";
      await save({
        asset_id: assetId, expected_revision: first.draft.revision,
        edits: [
          { op: "set_word_text", word_id: one.wordIds[0], text: "เธอ" },
          { op: "set_phrase_translation", phrase_id: two.id, language: "en", text: handWritten },
        ],
      });
      const changed = await ok({ asset_id: assetId, detail: "full" });
      expect(changed.translations[0]).toMatchObject({
        status: "missing",
        missing_lines: 1,
        lines: [{ phrase_id: one.id, text: null, edited: false }, { phrase_id: two.id, text: handWritten, edited: true }],
      });

      requests = [];
      await ok({ asset_id: assetId, op: "prepare", regions: false });
      const second = await translatedLines(assetId);
      expect(requests).toHaveLength(1);
      expect(requests[0].lines).toEqual([{ i: 0, text: fixed }, { i: 1, text: THAI_CLAUSES[1], translation: handWritten }]);
      expect(requests[0].instructions).toMatch(/already comes with a translation keeps it/);
      expect(second.translations[0].lines?.map((line) => line.text)).toEqual([english(fixed), handWritten]);

      requests = [];
      await save({ asset_id: assetId, expected_revision: second.draft.revision, edits: [{ op: "reset_word", word_id: one.wordIds[0] }] });
      const restored = await ok({ asset_id: assetId, detail: "full" });
      expect(restored.translations[0]).toMatchObject({ status: "ready", missing_lines: 0 });
      expect(restored.translations[0].lines?.[0].text).toBe(english(THAI_CLAUSES[0]));

      await ok({ asset_id: assetId, op: "prepare", regions: false, force: ["lines"] });
      await expect.poll(() => requests.length, { timeout: testBudget(30_000) }).toBe(1);
      await translatedLines(assetId);
      expect(requests[0].lines).toEqual([{ i: 0, text: THAI_CLAUSES[0] }, { i: 1, text: THAI_CLAUSES[1], translation: handWritten }]);
      expect(requests).toHaveLength(1);
    });
  });

  it("is billable only when preparing and stays out of chat routing", () => {
    expect(toolSpendsMoney("caption_video", { op: "prepare" })).toBe(true);
    expect(toolSpendsMoney("caption_video", { op: "get" })).toBe(false);
    expect(toolSpendsMoney("caption_video", {})).toBe(false);
    expect(toolSpendsMoney("caption_video")).toBe(true);
    const routable = buildRoutableTools(getAllToolDefs(engine)).map((tool) => tool.name);
    expect(routable).not.toContain("caption_video");
    expect(routable).toContain("trim_video");
  });
});
