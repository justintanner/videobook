import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import {
  createEngine,
  type Engine,
  type NotebookCell,
  type NotebookDocument,
} from "videobook-engine";
import { ORIGINAL_CAPTION_LANGUAGE } from "../../server/src/captions/model.js";
import {
  CAPTION_RENDER_JOB,
  CAPTION_SOURCE_OPERATION,
  captionRenderDestination,
  requestCaptionRender,
} from "../../server/src/captions/render.js";
import { prepareCaptions, readCaptions, updateCaptions } from "../../server/src/captions/service.js";
import { TIMED_TRANSCRIPT_FILENAME } from "../../server/src/captions/source.js";
import { FFMPEG, probeVideo } from "../../server/src/ffmpeg.js";
import { graphicsDocumentFromLayers } from "../../server/src/graphics/model.js";
import {
  GRAPHICS_RENDER_JOB,
  GRAPHICS_SOURCE_OPERATION,
  graphicsRenderDestination,
  requestGraphicsRender,
} from "../../server/src/graphics/render.js";
import { readGraphics, updateGraphics } from "../../server/src/graphics/service.js";
import { registerCaptionAnalysisJobs } from "../../server/src/jobs/caption-analysis.js";
import { placeRenderedCell } from "../../server/src/jobs/_render-output.js";
import type { GenerateMediaJob } from "../../server/src/jobs/generate-media.js";
import {
  registerRunNotebookJob,
  runNotebookCell,
} from "../../server/src/jobs/run-notebook.js";
import { resolveModel } from "../../server/src/media/descriptor.js";
import { applyPromptDialect } from "../../server/src/media/prompt-dialects.js";
import { buildWireRequest } from "../../server/src/media/request.js";
import {
  allocateGenerateImageResult,
  allocateGenerateVideoResult,
  listGenerateVideoOutputs,
} from "../../server/src/notebook-cell-outputs.js";
import { registerMediaProbe } from "../../server/src/notebook-media-ops.js";
import { arrangeNotebookRounds } from "../../server/src/notebook-rounds-arrange.js";
import {
  generatorRoundsOf,
  notebookRoundsModel,
} from "../../server/src/notebook-rounds.js";
import {
  queue,
  registerJobHandler,
  setEngineRoot,
  stopBookQueue,
  waitForJob,
} from "../../server/src/queue.js";
import { testBudget } from "../../server/src/test-budget.js";
import {
  notebookRoundHeaders,
  notebookRunDeltas,
} from "../../src/videobook/notebook-round-headers.js";

const execFileAsync = promisify(execFile);

const WAN_MODEL = "kie:wan/3-0-video";
const MINIMAX_MODEL = "kie:minimax-h3/reference-to-video";
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu;
const BIRTH_ADDRESS_LABEL = /^@(?:[a-z]|a[a-z]|b[a-l])[1-8]\b/iu;

const P1 = "exactly like @video1 but replace the cat with @image1";
const P2 = "exactly like @video1 with @image1, add a cliff hanger ending";
const P3 = "exactly like @video1 with @image1, add a cliff hanger ending, rapping";

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe("notebook take provenance, canonical prompts, and clean labels", () => {
  let rootDir: string;
  let engine: Engine;
  let bookId: string;
  let previousKieKey: string | undefined;
  const dispatchedJobs: GenerateMediaJob[] = [];

  beforeEach(async () => {
    dispatchedJobs.length = 0;
    rootDir = await mkdtemp(join(tmpdir(), "videobook-take-provenance-"));
    engine = createEngine({
      durableWrites: false,
      rootDir,
      initialBookName: "tiktok-th-2026-12-01",
    });
    await engine.ready;
    bookId = engine.book.get().bookId;
    previousKieKey = process.env.KIE_API_KEY;
    process.env.KIE_API_KEY = "test-kie-key-provenance";
    await setEngineRoot(rootDir, engine);
    registerRunNotebookJob(engine);
    registerJobHandler("generate_media", async (payload) => {
      const job = payload as GenerateMediaJob;
      dispatchedJobs.push(job);
      const model = resolveModel(job.model);
      const wirePrompt = job.prompt === undefined
        ? undefined
        : applyPromptDialect(model.entry.dialect, job.prompt, job.refs);
      const refUrls = Object.fromEntries(
        Object.entries(job.refs).map(([role, refs]) => [
          role,
          (refs ?? []).map((ref) => `https://example.invalid/${ref}`),
        ]),
      );
      const built = buildWireRequest(model, {
        prompt: wirePrompt,
        refUrls,
        options: job.options,
        mode: job.mode,
      });
      if (!built.ok) throw new Error(built.error);
      await engine.files.write(job.assetId, "original.mp4", Buffer.from("stub-generated-video"));
      await engine.metadata.artifacts.write(job.assetId, "original", {
        name: "original.mp4",
        duration: 5,
        width: 720,
        height: 1280,
      });
      await engine.metadata.artifacts.write(job.assetId, "generation-payload", built.request);
      return { success: true, taskId: `stub-${job.assetId}` };
    });
  });

  afterEach(async () => {
    if (previousKieKey === undefined) delete process.env.KIE_API_KEY;
    else process.env.KIE_API_KEY = previousKieKey;
    await stopBookQueue(bookId);
    engine.close();
    await rm(rootDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });

  async function waitForDispatches(count: number): Promise<void> {
    const start = Date.now();
    while (dispatchedJobs.length < count) {
      if (Date.now() - start > testBudget(10_000)) {
        throw new Error(`expected ${count} generate_media jobs, saw ${dispatchedJobs.length}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  async function completeRun(notebookId: string, cellId: string, artifactId: string, runId: string): Promise<NotebookDocument> {
    const awaitJobId = `await-notebook-${runId}-${cellId}-${artifactId}`;
    await queue.enqueue(awaitJobId, {
      type: "await_notebook_output",
      bookId,
      notebookId,
      cellId,
      providerArtifactId: artifactId,
      runId,
    });
    await waitForJob(awaitJobId, testBudget(30_000));
    return unwrap(engine.notebooks.read(notebookId));
  }

  it("replays the tiktok-th-2026-12-01 @a6 4-take sequence with canonical prompts, run snapshots, and accurate deltas", async () => {
    const trimAsset = unwrap(await engine.artifacts.create("video", "Trim 15s"));
    unwrap(await engine.files.write(trimAsset.artifactId, "original.mp4", Buffer.from("trim-bytes")));
    unwrap(await engine.metadata.artifacts.write(trimAsset.artifactId, "original", {
      name: "original.mp4",
      duration: 6,
      width: 720,
      height: 1280,
    }));

    const charsheetAsset = unwrap(await engine.artifacts.create("image", "Charsheet"));
    unwrap(await engine.files.write(charsheetAsset.artifactId, "original.png", Buffer.from("char-bytes")));
    unwrap(await engine.metadata.artifacts.write(charsheetAsset.artifactId, "original", {
      name: "original.png",
      width: 720,
      height: 1280,
    }));

    const twistAsset = unwrap(await engine.artifacts.create("image", "Twist still"));
    unwrap(await engine.files.write(twistAsset.artifactId, "original.png", Buffer.from("twist-bytes")));
    unwrap(await engine.metadata.artifacts.write(twistAsset.artifactId, "original", {
      name: "original.png",
      width: 720,
      height: 1280,
    }));

    const notebook = unwrap(await engine.notebooks.create("Main"));
    const trimCell = engine.notebooks.createCell({
      type: "video",
      label: "Trim 15s",
      slot: { row: 0, column: 1 },
      outputArtifactId: trimAsset.artifactId,
    });
    const charsheetCell = engine.notebooks.createCell({
      type: "image",
      label: "Charsheet",
      slot: { row: 1, column: 1 },
      outputArtifactId: charsheetAsset.artifactId,
    });
    const twistCell = engine.notebooks.createCell({
      type: "image",
      label: "Twist still",
      slot: { row: 4, column: 2 },
      outputArtifactId: twistAsset.artifactId,
    });
    const generator = engine.notebooks.createCell({
      type: "generate_video",
      slot: { row: 0, column: 3 },
      prompt: P1,
      provider: "kie",
      model: WAN_MODEL,
      operation: "reference_to_video",
      tool: "generate_video",
      inputs: {
        generationMode: "r2v",
      },
    });
    const videoEdge = engine.notebooks.createEdge({
      source: trimCell.id,
      target: generator.id,
      targetInput: "video",
    });
    const charsheetEdge = engine.notebooks.createEdge({
      source: charsheetCell.id,
      target: generator.id,
      targetInput: "image",
    });

    unwrap(await engine.notebooks.write({
      ...notebook,
      cells: [trimCell, charsheetCell, twistCell, generator],
      edges: [videoEdge, charsheetEdge],
    }));

    const run1Id = uuidv7();
    let doc = unwrap(engine.notebooks.read(notebook.id));
    const gen1 = doc.cells.find((cell) => cell.id === generator.id)!;
    const res1 = await runNotebookCell(engine, bookId, notebook.id, doc, gen1, {
      confirmPaid: true,
      runId: run1Id,
    });
    await waitForDispatches(1);
    doc = await completeRun(notebook.id, generator.id, res1.outputArtifactId!, run1Id);

    const twistEdge = engine.notebooks.createEdge({
      source: twistCell.id,
      target: generator.id,
      targetInput: "image",
    });
    unwrap(await engine.notebooks.write({
      ...doc,
      cells: doc.cells.map((cell) =>
        cell.id === generator.id ? { ...cell, prompt: P2 } : cell),
      edges: [
        ...doc.edges.filter((edge) => !(edge.target === generator.id && edge.targetInput === "image")),
        twistEdge,
      ],
    }));

    const run2Id = uuidv7();
    doc = unwrap(engine.notebooks.read(notebook.id));
    const gen2 = doc.cells.find((cell) => cell.id === generator.id)!;
    const res2 = await runNotebookCell(engine, bookId, notebook.id, doc, gen2, {
      confirmPaid: true,
      runId: run2Id,
    });
    await waitForDispatches(2);
    doc = await completeRun(notebook.id, generator.id, res2.outputArtifactId!, run2Id);

    unwrap(await engine.notebooks.write({
      ...doc,
      cells: doc.cells.map((cell) =>
        cell.id === generator.id
          ? {
              ...cell,
              model: MINIMAX_MODEL,
              provider: "kie",
              inputs: {
                ...(cell.inputs ?? {}),
                generationMode: undefined,
              },
            }
          : cell),
    }));

    const run3Id = uuidv7();
    doc = unwrap(engine.notebooks.read(notebook.id));
    const gen3 = doc.cells.find((cell) => cell.id === generator.id)!;
    const res3 = await runNotebookCell(engine, bookId, notebook.id, doc, gen3, {
      confirmPaid: true,
      runId: run3Id,
    });
    await waitForDispatches(3);
    doc = await completeRun(notebook.id, generator.id, res3.outputArtifactId!, run3Id);

    unwrap(await engine.notebooks.write({
      ...doc,
      cells: doc.cells.map((cell) =>
        cell.id === generator.id ? { ...cell, prompt: P3 } : cell),
    }));

    const run4Id = uuidv7();
    doc = unwrap(engine.notebooks.read(notebook.id));
    const gen4 = doc.cells.find((cell) => cell.id === generator.id)!;
    const res4 = await runNotebookCell(engine, bookId, notebook.id, doc, gen4, {
      confirmPaid: true,
      runId: run4Id,
    });
    await waitForDispatches(4);
    doc = await completeRun(notebook.id, generator.id, res4.outputArtifactId!, run4Id);

    const takes = listGenerateVideoOutputs(doc, generator.id).map((entry) => entry.outputCell);
    expect(takes).toHaveLength(4);
    const [take1, take2, take3, take4] = takes as [NotebookCell, NotebookCell, NotebookCell, NotebookCell];

    expect(take1.prompt).toBe(P1);
    expect(take2.prompt).toBe(P2);
    expect(take3.prompt).toBe(P2);
    expect(take4.prompt).toBe(P3);

    expect(take1.inputs?.resolvedPrompt).toBe("exactly like @Video1 but replace the cat with @Image1");
    expect(take2.inputs?.resolvedPrompt).toBe("exactly like @Video1 with @Image1, add a cliff hanger ending");
    expect(take3.inputs?.resolvedPrompt).toBe("exactly like the source video with reference image 1, add a cliff hanger ending");
    expect(take4.inputs?.resolvedPrompt).toBe("exactly like the source video with reference image 1, add a cliff hanger ending, rapping");
    for (const take of takes) {
      expect(take.inputs?.dispatchedPayload).toBeDefined();
      expect(take.label ?? "").not.toMatch(BIRTH_ADDRESS_LABEL);
      expect(take.label ?? "").not.toMatch(UUID_PATTERN);
      const artifact = unwrap(engine.artifacts.get(take.outputArtifactId!));
      expect(artifact.label ?? "").not.toMatch(UUID_PATTERN);
    }

    expect(takes.map((take) => take.inputs?.runOrdinal)).toEqual([1, 2, 3, 4]);
    expect(takes.map((take) => ({ model: take.model, provider: take.provider }))).toEqual([
      { model: WAN_MODEL, provider: "kie" },
      { model: WAN_MODEL, provider: "kie" },
      { model: MINIMAX_MODEL, provider: "kie" },
      { model: MINIMAX_MODEL, provider: "kie" },
    ]);

    const trimRef = { cellId: trimCell.id, artifactId: trimAsset.artifactId };
    const charRef = { cellId: charsheetCell.id, artifactId: charsheetAsset.artifactId };
    const twistRef = { cellId: twistCell.id, artifactId: twistAsset.artifactId };
    expect(take1.inputs?.runInputs).toEqual({ video1: trimRef, image1: charRef });
    expect(take2.inputs?.runInputs).toEqual({ video1: trimRef, image1: twistRef });
    expect(take3.inputs?.runInputs).toEqual({ video1: trimRef, image1: twistRef });
    expect(take4.inputs?.runInputs).toEqual({ video1: trimRef, image1: twistRef });

    const model = notebookRoundsModel(doc);
    const rounds = generatorRoundsOf(model, generator.id)!;
    expect(rounds.rounds.map((round) => round.takeIds)).toEqual([
      [take1.id],
      [take2.id, take3.id],
      [take4.id],
    ]);
    expect(rounds.currentRound).toBe(2);

    const deltas = notebookRunDeltas(doc);
    expect(deltas.get(take1.id)).toEqual({
      takeId: take1.id,
      previousTakeId: null,
      runOrdinal: 1,
      promptChange: { kind: "first" },
      modelChange: null,
      inputChanges: [],
    });
    expect(deltas.get(take2.id)).toEqual({
      takeId: take2.id,
      previousTakeId: take1.id,
      runOrdinal: 2,
      promptChange: {
        kind: "edited",
        removed: ["but replace the cat"],
        added: ["add a cliff hanger ending"],
      },
      modelChange: null,
      inputChanges: [{
        slot: "image1",
        kind: "swapped",
        from: charRef,
        to: twistRef,
      }],
    });
    expect(deltas.get(take3.id)).toEqual({
      takeId: take3.id,
      previousTakeId: take2.id,
      runOrdinal: 3,
      promptChange: { kind: "unchanged" },
      modelChange: {
        fromModel: WAN_MODEL,
        toModel: MINIMAX_MODEL,
        fromProvider: "kie",
        toProvider: "kie",
      },
      inputChanges: [],
    });
    expect(deltas.get(take4.id)).toEqual({
      takeId: take4.id,
      previousTakeId: take3.id,
      runOrdinal: 4,
      promptChange: {
        kind: "edited",
        removed: [],
        added: ["rapping"],
      },
      modelChange: null,
      inputChanges: [],
    });

    const arranged = arrangeNotebookRounds(doc);
    expect(arranged.ok).toBe(true);
    if (arranged.ok) {
      const slots = new Map(arranged.slots.map(({ id, row, column }) => [id, { row, column }]));
      expect(slots.get(trimCell.id)).toEqual({ row: 0, column: 0 });
      expect(slots.get(charsheetCell.id)).toEqual({ row: 0, column: 1 });
      expect(slots.get(twistCell.id)).toEqual({ row: 0, column: 2 });
      expect(slots.get(generator.id)).toEqual({ row: 1, column: 0 });
      expect(slots.get(take1.id)).toEqual({ row: 1, column: 1 });
      expect(slots.get(take2.id)).toEqual({ row: 1, column: 2 });
      expect(slots.get(take3.id)).toEqual({ row: 1, column: 3 });
      expect(slots.get(take4.id)).toEqual({ row: 1, column: 4 });
      const cleanDoc = {
        ...doc,
        cells: doc.cells.map((cell) => ({ ...cell, slot: slots.get(cell.id) ?? cell.slot })),
      };
      expect(notebookRoundHeaders(cleanDoc)).toEqual([]);
      const legacyVerticalSlots = new Map([
        [generator.id, { row: 0, column: 4 }],
        [take1.id, { row: 1, column: 2 }],
        [take2.id, { row: 1, column: 3 }],
        [take3.id, { row: 2, column: 3 }],
        [take4.id, { row: 1, column: 4 }],
      ]);
      const legacyDoc = {
        ...doc,
        cells: doc.cells.map((cell) => ({ ...cell, slot: legacyVerticalSlots.get(cell.id) ?? cell.slot })),
      };
      const headers = notebookRoundHeaders(legacyDoc);
      expect(headers).toHaveLength(2);
      expect(headers.map((header) => header.version)).toEqual([1, 2]);
      expect(headers[1]?.takeCount).toBe(2);
    }

    const promptHistory = engine.prompts.list({ limit: 50 });
    expect(promptHistory.ok).toBe(true);
    if (promptHistory.ok) {
      for (const entry of promptHistory.value) {
        expect(entry.prompt).not.toMatch(UUID_PATTERN);
      }
    }
  }, testBudget(60_000));

  it("allocates monotonic ordinals without birth-address labels even when a producer has no label", async () => {
    const notebook = unwrap(await engine.notebooks.create("Main"));
    const imageProducer = engine.notebooks.createCell({
      type: "generate_image",
      slot: { row: 3, column: 3 },
      prompt: "a portrait",
      model: "kie:nano-banana-pro",
    });
    const videoProducer = engine.notebooks.createCell({
      type: "generate_video",
      slot: { row: 0, column: 3 },
      prompt: "animate @image1",
      model: WAN_MODEL,
    });
    let doc: NotebookDocument = {
      ...notebook,
      cells: [imageProducer, videoProducer],
      edges: [],
    };
    const img1 = allocateGenerateImageResult(engine, doc, imageProducer.id, {
      runId: "r-img-1",
      acceptedAt: "2026-12-03T00:00:01.000Z",
    });
    expect(img1.outputCell.label).not.toMatch(BIRTH_ADDRESS_LABEL);
    expect(img1.outputCell.inputs?.runOrdinal).toBe(1);
    expect(img1.outputCell.provider).toBe("kie");
    expect(img1.outputCell.model).toBe("kie:nano-banana-pro");
    expect(img1.outputCell.inputs?.runInputs).toEqual({});

    doc = img1.document;
    const vid1 = allocateGenerateVideoResult(engine, doc, videoProducer.id, {
      runId: "r-vid-1",
      acceptedAt: "2026-12-03T00:00:02.000Z",
    });
    const vid2 = allocateGenerateVideoResult(engine, vid1.document, videoProducer.id, {
      runId: "r-vid-2",
      acceptedAt: "2026-12-03T00:00:03.000Z",
    });
    expect(vid1.outputCell.label).not.toMatch(BIRTH_ADDRESS_LABEL);
    expect(vid2.outputCell.label).not.toMatch(BIRTH_ADDRESS_LABEL);
    expect(vid1.outputCell.inputs?.runOrdinal).toBe(1);
    expect(vid2.outputCell.inputs?.runOrdinal).toBe(2);
  });

  it("strips raw artifact UUIDs from caption_video and video_graphics derived render titles", async () => {
    const clipPath = join(rootDir, "sample.mp4");
    await execFileAsync(FFMPEG, [
      "-y", "-f", "lavfi", "-i", "testsrc=duration=2:size=360x640:rate=24",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=48000",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", clipPath,
    ]);

    const legacyUuid = "01a22f4f-a945-7515-a52e-a5a86f9f80c0";
    const sourceAsset = unwrap(await engine.artifacts.create("video", `MiniMax H3 — exactly like @${legacyUuid}`));
    unwrap(await engine.files.writeFromPath(sourceAsset.artifactId, "original.mp4", clipPath));
    await registerMediaProbe(engine, sourceAsset.artifactId, "original.mp4", await probeVideo(clipPath));
    unwrap(await engine.files.write(sourceAsset.artifactId, TIMED_TRANSCRIPT_FILENAME, JSON.stringify({
      language_code: "eng",
      words: [
        { text: "Hello", start: 0.2, end: 0.6, type: "word" },
        { text: "world", start: 0.7, end: 1.2, type: "word" },
      ],
    })));

    const notebook = unwrap(await engine.notebooks.create("Main"));
    const sourceCell = engine.notebooks.createCell({
      type: "video",
      label: "MiniMax H3 #3",
      slot: { row: 1, column: 2 },
      outputArtifactId: sourceAsset.artifactId,
    });
    unwrap(await engine.notebooks.write({
      ...notebook,
      cells: [sourceCell],
      edges: [],
    }));

    registerCaptionAnalysisJobs(engine);
    registerJobHandler(CAPTION_RENDER_JOB, async () => ({ skipped: true }));
    registerJobHandler(GRAPHICS_RENDER_JOB, async () => ({ skipped: true }));

    await prepareCaptions(engine, bookId, sourceAsset.artifactId, ORIGINAL_CAPTION_LANGUAGE, {
      regions: false,
      force: [],
      detail: "full",
    });
    await expect.poll(
      async () => (await readCaptions(engine, sourceAsset.artifactId, ORIGINAL_CAPTION_LANGUAGE, "summary")).status,
      { timeout: testBudget(20_000) },
    ).toBe("ready");
    const initialCaptions = await readCaptions(engine, sourceAsset.artifactId, ORIGINAL_CAPTION_LANGUAGE, "full");
    const captionDraft = await updateCaptions(engine, bookId, sourceAsset.artifactId, ORIGINAL_CAPTION_LANGUAGE, {
      expectedRevision: initialCaptions.draft!.revision,
      edits: [],
    });
    const captionStatus = await requestCaptionRender(engine, bookId, sourceAsset.artifactId, ORIGINAL_CAPTION_LANGUAGE, {
      requestId: uuidv7(),
      expectedRevision: captionDraft.revision,
      sourceHash: captionDraft.document!.source.mediaHash,
      notebookId: notebook.id,
      output: "new",
    });
    const captionArtifact = unwrap(engine.artifacts.get(captionStatus.output_asset_id!));
    expect(captionArtifact.label).toBe("MiniMax H3 — Subtitles");
    expect(captionArtifact.label).not.toMatch(UUID_PATTERN);

    const captionPlacement = await placeRenderedCell(engine, {
      notebookId: notebook.id,
      operation: CAPTION_RENDER_JOB,
      sourceArtifactId: sourceAsset.artifactId,
      outputArtifactId: captionStatus.output_asset_id!,
      fallbackLabel: "Subtitles",
      destination: (doc) => captionRenderDestination(doc, sourceAsset.artifactId, ORIGINAL_CAPTION_LANGUAGE),
      inputs: {
        sourceOperation: CAPTION_SOURCE_OPERATION,
        sourceArtifactId: sourceAsset.artifactId,
        language: ORIGINAL_CAPTION_LANGUAGE,
      },
    });
    expect(captionPlacement.cell_id).toBeTruthy();

    const initialGraphics = await readGraphics(engine, sourceAsset.artifactId, {
      notebookId: notebook.id,
      look: { platform: "tiktok", watermark: false },
    });
    const updatedGraphics = await updateGraphics(engine, sourceAsset.artifactId, {
      look: { platform: "tiktok", watermark: false },
      expectedRevision: initialGraphics.revision,
      document: graphicsDocumentFromLayers([{ kind: "text", items: [{ text: "Headline" }] }]),
    });
    const graphicsStatus = await requestGraphicsRender(engine, bookId, sourceAsset.artifactId, {
      requestId: uuidv7(),
      expectedRevision: updatedGraphics.revision,
      sourceHash: initialGraphics.source.source_hash,
      notebookId: notebook.id,
      output: "new",
      look: { platform: "tiktok", watermark: false },
    });
    const graphicsArtifact = unwrap(engine.artifacts.get(graphicsStatus.output_asset_id!));
    expect(graphicsArtifact.label).toBe("MiniMax H3 — Graphics");
    expect(graphicsArtifact.label).not.toMatch(UUID_PATTERN);

    const graphicsPlacement = await placeRenderedCell(engine, {
      notebookId: notebook.id,
      operation: GRAPHICS_RENDER_JOB,
      sourceArtifactId: sourceAsset.artifactId,
      outputArtifactId: graphicsStatus.output_asset_id!,
      fallbackLabel: "Graphics",
      destination: (doc) => graphicsRenderDestination(doc, sourceAsset.artifactId),
      inputs: {
        sourceOperation: GRAPHICS_SOURCE_OPERATION,
        sourceArtifactId: sourceAsset.artifactId,
      },
    });
    expect(graphicsPlacement.cell_id).toBeTruthy();

    const finalNotebook = unwrap(engine.notebooks.read(notebook.id));
    const captionCell = finalNotebook.cells.find((cell) => cell.id === captionPlacement.cell_id);
    const graphicsCell = finalNotebook.cells.find((cell) => cell.id === graphicsPlacement.cell_id);
    expect(captionCell?.label).toBe("MiniMax H3 — Subtitles");
    expect(graphicsCell?.label).toBe("MiniMax H3 — Graphics");
  }, testBudget(60_000));
});
