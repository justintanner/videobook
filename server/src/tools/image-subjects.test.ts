import { computeEstimate } from "@apicity/cost";
import type { Client } from "@modelcontextprotocol/client";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { v7 as uuidv7 } from "uuid";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import type { Engine } from "videobook-engine";
import { GrokImagineImage2ImageEditRequestSchema, MediaGenerationRequestSchema } from "@apicity/kie/zod";
import {
  IMAGE_SUBJECT_MAP_VERSION,
  applyGrokSegmentsToSubjects,
  exactEditMaskIndexes,
  grokMaskIndex,
  imageSubjectMapRecordSchema,
  parseGrokSegmentMapResult,
  persistSeedreamSubjectLayers,
  readImageSubjectMapRecord,
  resolveImageSubjectSource,
  subjectAnalysisProviderFailureMessage,
  writeCurrentImageSubjectAnalysisRecord,
  writeImageSubjectMapRecord,
  type ImageSubjectMapReadyV1,
} from "../image-subject-map.js";
import {
  grokImagineImage2EditRequest,
  persistExtraResultImages,
  imageSubjectAnalysisDeadline,
  imageSubjectEditRoute,
  parseSeedreamLayerResult,
  readGrokImagineImage2SourceTaskId,
  readStoredImageSubjectEditTask,
  reconcileImageSubjectJobFailures,
  regionReplacementPrompt,
  seedreamLayerDecompositionRequest,
  seedreamLayerDecompositionSize,
  SEEDREAM_LAYER_FALLBACK_PROMPT,
  SEEDREAM_TOO_COMPLEX_PATTERN,
  seedreamProImageUrlCapacityError,
  SEEDREAM_PRO_I2I_MAX_IMAGE_URLS,
} from "../jobs/image-subjects.js";
import { seedreamRegionReplacementRequest } from "../jobs/_image-edit-adapter.js";
import { runNotebookCell, reconcileAwaitingNotebookOutputs } from "../jobs/run-notebook.js";
import { closeEngineForTest, createEngineForTest } from "../engine.js";
import {
  DEFAULT_IMAGE_EDIT_MODEL_ID,
  IMAGE_EDIT_MODELS,
} from "../image-edit-models.js";
import {
  enqueueOptions,
  pauseBookQueueForTests,
  queue,
  recoverInterruptedSubjectEditArtifact,
  waitForJob,
  waitForBookQueuesIdleForTests,
} from "../queue.js";
import { createTestClient } from "../test-client.js";
import {
  imageSubjectAnalysisJobIsActive,
  imageSubjectAnalysisJobId,
  imageSubjectAnalysisResumeTaskId,
  reuseImageSubjectAnalysis,
} from "./image-subjects.js";
import { testBudget } from "../test-budget.js";

type TextContent = Array<{ type: string; text: string }>;

function resultJson(result: { content?: unknown }): Record<string, unknown> {
  return JSON.parse((result.content as TextContent)[0]!.text) as Record<string, unknown>;
}

async function solidPng(
  width: number,
  height: number,
  background: { r: number; g: number; b: number; alpha?: number },
): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: background.alpha === undefined ? 3 : 4,
      background,
    },
  }).png().toBuffer();
}

async function canvasLayer(
  width: number,
  height: number,
  placement: { left: number; top: number; width: number; height: number },
  color: { r: number; g: number; b: number },
): Promise<Buffer> {
  const subject = await solidPng(placement.width, placement.height, {
    ...color,
    alpha: 1,
  });
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  }).composite([{ input: subject, left: placement.left, top: placement.top }])
    .png()
    .toBuffer();
}

async function pixel(
  buffer: Buffer,
  x: number,
  y: number,
): Promise<[number, number, number, number]> {
  const { data, info } = await sharp(buffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const offset = (y * info.width + x) * info.channels;
  return [
    data[offset]!,
    data[offset + 1]!,
    data[offset + 2]!,
    data[offset + 3]!,
  ];
}

function asDataUrl(buffer: Buffer): string {
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

function stubSubjectProvider(original: Buffer, segmentMapFails = false) {
  const image = asDataUrl(original);
  const results: Record<string, unknown> = {
    "5-pro-layer-decomposition-id": { layers_data: [
      { url: image, z_index: 0 }, { url: image, z_index: 1, name: "Calico cat" },
    ] },
    "segment-map-id": { resultObject: { segments_count: 2, segments: [
      { name: "calico cat", index: 0, maskUrl: "https://cdn.example.test/seg_0.png" },
      { name: "white door", index: 1, maskUrl: "https://cdn.example.test/seg_1.png" },
    ] } },
    "segment-edit-id": { resultUrls: [image] },
  };
  const realFetch = globalThis.fetch;
  const originalKey = process.env.KIE_API_KEY;
  process.env.KIE_API_KEY = "kie-stub-key";
  const requests: unknown[] = [];
  let uploads = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.protocol === "data:" || url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      return realFetch(input, init);
    }
    if (url.pathname === "/api/file-stream-upload") {
      uploads++;
      return Response.json({ code: 200, msg: "success", data: { downloadUrl: "https://cdn.example.test/upload.png" } });
    }
    if (url.pathname === "/api/v1/jobs/createTask" && typeof init?.body === "string") {
      const request = JSON.parse(init.body) as { model: string };
      requests.push(request);
      const taskId = `${request.model.split("/").at(-1)}-id`;
      return Response.json({ code: 200, msg: "success", data: { taskId } });
    }
    const taskId = url.searchParams.get("taskId");
    if (url.pathname === "/api/v1/jobs/recordInfo" && taskId && Object.hasOwn(results, taskId)) {
      const result = segmentMapFails && taskId === "segment-map-id"
        ? { state: "fail", failMsg: "segment map unavailable" }
        : { state: "success", resultJson: JSON.stringify(results[taskId]) };
      return Response.json({ code: 200, msg: "success", data: { taskId, ...result } });
    }
    throw new Error(`Unexpected KIE request to ${url.pathname}`);
  };
  return {
    requests,
    uploadCount: () => uploads,
    restore() {
      globalThis.fetch = realFetch;
      if (originalKey) process.env.KIE_API_KEY = originalKey;
      else delete process.env.KIE_API_KEY;
    },
  };
}

const CATALOG_EDIT_KEYS = [
  "MACHGEN_API_KEY",
  "WAVESPEED_API_KEY",
  "NUNCHUX_API_KEY",
  "OPENAI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_FLOW_API_KEY",
] as const;

function setProviderKeys(keys: readonly string[], value: string): () => void {
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) process.env[key] = value;
  return () => {
    for (const [key, previous] of saved) {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  };
}

function stubCatalogEditProviders(edited: Buffer) {
  const realFetch = globalThis.fetch;
  const submits: Array<{ url: string; body: Record<string, unknown> }> = [];
  const unexpected: string[] = [];
  let uploads = 0;
  const image = () => new Response(new Uint8Array(edited), { headers: { "Content-Type": "image/png" } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (url.protocol === "data:" || url.hostname === "127.0.0.1" || url.hostname === "localhost") return realFetch(input, init);
    if (url.hostname === "litterbox.catbox.moe" || url.hostname === "uguu.se" || url.hostname === "tmpfile.link") {
      uploads += 1;
      const uploaded = `https://files.upload.test/upload-${uploads}.png`;
      if (url.hostname === "litterbox.catbox.moe") return new Response(uploaded);
      return Response.json(url.hostname === "uguu.se" ? { success: true, files: [{ url: uploaded }] } : { downloadLink: uploaded });
    }
    if (url.hostname === "api.useapi.net" && method === "POST" && url.pathname === "/v1/google-flow/assets") {
      uploads += 1;
      return Response.json({ mediaGenerationId: `gf-asset-${uploads}` });
    }
    if (url.href === "https://api.openai.com/v1/images/edits" && method === "POST" && init?.body instanceof FormData) {
      const form = init.body;
      const images = [...form.getAll("image[]"), ...form.getAll("image")];
      submits.push({ url: url.href, body: { model: form.get("model"), prompt: form.get("prompt"), images } });
      return Response.json({ created: 1795170000, data: [{ b64_json: edited.toString("base64") }] });
    }
    if (method === "POST" && typeof init?.body === "string") {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      submits.push({ url: url.href, body });
      const id = `edit-${submits.length}`;
      if (url.hostname === "api.wavespeed.ai") {
        return Response.json({ code: 200, message: "success", data: { id, model: url.pathname, status: "created", outputs: [] } });
      }
      if (url.href === "https://api.machgen.ai/api/v0/generate") return Response.json({ task_id: id });
      if (url.href === "https://api.nunchux.com/v1/google/v1beta/interactions" || url.href === "https://api.nunchux.com/v2/google/v1beta/interactions") {
        return Response.json({ id, object: "interaction", model: body.model, status: "completed",
          steps: [{ type: "model_output", content: [{ type: "image", mime_type: "image/png", data: edited.toString("base64") }] }] });
      }
      if (url.href === "https://api.nunchux.com/v2/openai/images/edits") {
        return Response.json({ created: 1795170000, output_format: "png", data: [{ b64_json: edited.toString("base64"), generation_id: id }] });
      }
      if (url.hostname === "aiplatform.googleapis.com" && url.pathname.endsWith(":generateContent")) {
        return Response.json({
          responseId: id,
          candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: edited.toString("base64") } }] } }],
        });
      }
      if (url.href === "https://api.useapi.net/v1/google-flow/images") {
        return Response.json({
          jobId: id,
          media: [{ image: { generatedImage: { fifeUrl: `https://cdn.edit.test/${id}.png` } } }],
        });
      }
    }
    const prediction = /^\/api\/v3\/predictions\/([^/]+)\/result$/u.exec(url.pathname);
    if (url.hostname === "api.wavespeed.ai" && prediction) {
      return Response.json({ code: 200, message: "success", data: {
        id: prediction[1], model: "edit", status: "completed", outputs: [`https://cdn.edit.test/${prediction[1]}.png`],
      } });
    }
    const task = /^\/api\/v0\/tasks\/([^/]+)$/u.exec(url.pathname);
    if (url.hostname === "api.machgen.ai" && task) {
      return Response.json({ task_id: task[1], status: "COMPLETED", metadata: {},
        task_output: { image: `https://api.machgen.ai/api/v0/assets/${task[1]}` } });
    }
    if (url.hostname === "cdn.edit.test" || (url.hostname === "api.machgen.ai" && url.pathname.startsWith("/api/v0/assets/"))) {
      return image();
    }
    unexpected.push(`${method} ${url.href}`);
    return new Response("unexpected provider call", { status: 418 });
  }) as typeof fetch;
  return {
    submits,
    unexpected,
    uploadCount: () => uploads,
    restore() {
      globalThis.fetch = realFetch;
    },
  };
}

describe("image subject tools", () => {
  const it = test.extend("withSubjectMap", true);
  const emptyBookTest = test.extend("withSubjectMap", false);
  let templateDir: string;
  let preparedSource: Awaited<ReturnType<typeof seedSource>>;
  let tempDir: string;
  let client: Client;
  let engine: Engine;
  let bookId: string;

  beforeAll(async () => {
    templateDir = await mkdtemp(join(tmpdir(), "videobook-image-subjects-template-"));
    const template = createEngineForTest(templateDir);
    try {
      await template.ready;
      preparedSource = await seedSource(template);
    } finally {
      closeEngineForTest(templateDir, template);
    }
  });

  afterAll(() => rm(templateDir, { recursive: true, force: true, maxRetries: 3 }));

  it.beforeEach(async ({ withSubjectMap }) => {
    tempDir = await mkdtemp(join(tmpdir(), "videobook-image-subjects-"));
    if (withSubjectMap) await cp(templateDir, tempDir, { recursive: true });
    client = await createTestClient(tempDir);
    engine = createEngineForTest(tempDir);
    await engine.ready;
    bookId = engine.book.get().bookId;
  });

  afterEach(async () => {
    await client.close();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  function copySource() {
    return { ...preparedSource, map: structuredClone(preparedSource.map), original: Buffer.from(preparedSource.original) };
  }

  async function seedSource(engine: Engine): Promise<{
    artifactId: string;
    objectHash: string;
    map: ImageSubjectMapReadyV1;
    sourceCellId: string;
    notebookId: string;
    original: Buffer;
  }> {
    const base = await solidPng(100, 100, { r: 20, g: 40, b: 180 });
    const person = await canvasLayer(
      100,
      100,
      { left: 10, top: 10, width: 20, height: 30 },
      { r: 230, g: 20, b: 20 },
    );
    const object = await canvasLayer(
      100,
      100,
      { left: 60, top: 60, width: 25, height: 20 },
      { r: 20, g: 220, b: 40 },
    );
    const original = await sharp(base)
      .composite([{ input: person }, { input: object }])
      .png()
      .toBuffer();
    const artifact = await engine.artifacts.create({ kind: "image", label: "Subjects" });
    if (!artifact.ok) throw new Error(artifact.error.message);
    const artifactId = artifact.value.artifactId;
    const sourceWrite = await engine.files.write(artifactId, "original.png", original);
    if (!sourceWrite.ok) throw new Error(sourceWrite.error.message);
    const originalMetadata = await engine.metadata.artifacts.write(
      artifactId,
      "original",
      { origin: "test", width: 100, height: 100 },
    );
    if (!originalMetadata.ok) throw new Error(originalMetadata.error.message);
    const source = await resolveImageSubjectSource(engine, artifactId);
    const root = `.image-subjects/${source.objectHash}/test-analysis`;
    const baseFile = `${root}/base.png`;
    const personFile = `${root}/person.png`;
    const objectFile = `${root}/object.png`;
    const writes = await Promise.all([
      engine.files.write(artifactId, baseFile, base),
      engine.files.write(artifactId, personFile, person),
      engine.files.write(artifactId, objectFile, object),
    ]);
    for (const write of writes) {
      if (!write.ok) throw new Error(write.error.message);
    }
    const map: ImageSubjectMapReadyV1 = {
      version: IMAGE_SUBJECT_MAP_VERSION,
      status: "ready",
      artifactId,
      objectHash: source.objectHash,
      width: 100,
      height: 100,
      jobId: "analysis-job",
      provider: "kie",
      model: "seedream/5-pro-layer-decomposition",
      analysisId: "test-analysis",
      analyzedAt: new Date().toISOString(),
      taskId: "task-1",
      baseFile,
      subjects: [
        {
          id: "person",
          label: "Person",
          description: "Standing person",
          color: "#ef4444",
          normalizedBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 },
          layerFile: personFile,
          thumbnailFile: personFile,
          zIndex: 1,
          exactEdit: false,
        },
        {
          id: "object",
          label: "Green object",
          description: "Object on the right",
          color: "#3b82f6",
          normalizedBox: { x: 0.6, y: 0.6, width: 0.25, height: 0.2 },
          layerFile: objectFile,
          thumbnailFile: objectFile,
          zIndex: 2,
          exactEdit: false,
        },
      ],
    };
    await writeImageSubjectMapRecord(engine, map);
    let notebook = engine.notebooks.list()[0];
    if (!notebook) {
      const created = await engine.notebooks.create("Main");
      if (!created.ok) throw new Error(created.error.message);
      notebook = created.value;
    }
    const read = engine.notebooks.read(notebook.id);
    if (!read.ok) throw new Error(read.error.message);
    const sourceCell = engine.notebooks.createCell({
      type: "image",
      label: "Subjects",
      slot: { row: 0, column: 0 },
      outputArtifactId: artifactId,
      inputs: { state: "completed", objectHash: source.objectHash },
    });
    const written = await engine.notebooks.write({
      ...read.value,
      cells: [...read.value.cells, sourceCell],
    });
    if (!written.ok) throw new Error(written.error.message);
    return {
      artifactId,
      objectHash: source.objectHash,
      map,
      sourceCellId: sourceCell.id,
      notebookId: notebook.id,
      original,
    };
  }

  it.each(["upload", "grok-generation"] as const)("analyzes a %s and submits the matched mask to segment-edit", async (origin) => {
    const source = copySource();
    if (origin === "grok-generation") {
      await engine.metadata.artifacts.write(source.artifactId, "generation-payload", {
        model: "grok-imagine-image-2-0/text-to-image",
      });
      await engine.metadata.artifacts.write(source.artifactId, "kie-task-id", { taskId: "generation-id" });
    }
    const imageUrl = "https://cdn.example.test/upload.png";
    const segmentInput = origin === "upload" ? { image_url: imageUrl } : { task_id: "generation-id" };
    const segments = { model: "grok-imagine-image-2-0/segment-map", input: segmentInput };
    const layers = seedreamLayerDecompositionRequest(imageUrl, 100, 100);
    const analysisArgs = { book_id: bookId, artifact_id: source.artifactId, object_hash: source.objectHash };
    const estimate = async (force: boolean) => resultJson(await client.callTool({
      name: "estimate_cost",
      arguments: { calls: [{ tool_name: "analyze_image_subjects", input: { ...analysisArgs, force } }] },
    })).estimate;
    expect(await estimate(false)).toMatchObject({ usd: 0, source: "free" });
    const segmentUsd = computeEstimate({ provider: "kie", payload: segments }).usd;
    const layerUsd = computeEstimate({ provider: "kie", payload: layers, costHints: { outputImages: 1 } }).usd;
    expect(await estimate(true)).toMatchObject({
      usd: layerUsd + segmentUsd,
      notes: [`Includes one Grok segment map at ${segmentUsd} USD.`],
      warnings: [expect.stringContaining("Lower bound")],
    });

    const stub = stubSubjectProvider(source.original);
    try {
      const analysis = await client.callTool({ name: "analyze_image_subjects", arguments: { ...analysisArgs, force: true } });
      expect(analysis.isError, JSON.stringify(analysis.content)).not.toBe(true);
      await waitForJob(String(resultJson(analysis).job_id), testBudget(30_000));
      const presented = resultJson(await client.callTool({ name: "get_image_subject_map", arguments: analysisArgs }));
      expect(presented).toMatchObject({
        status: "ready", subjects: [{ capabilities: { exact_edit: true }, label: "Calico cat" }],
      });
      const [{ id }] = presented.subjects as Array<{ id: string }>;
      const edit = await client.callTool({
        name: "edit_image_subjects",
        arguments: {
          ...analysisArgs, notebook_id: source.notebookId, source_cell_id: source.sourceCellId,
          operation: "edit", subject_ids: [id], prompt: "Give the cat a red collar",
        },
      });
      expect(edit.isError, JSON.stringify(edit.content)).not.toBe(true);
      await waitForJob(String(resultJson(edit).job_id), testBudget(30_000));
      expect(stub.uploadCount()).toBe(1);
      expect(stub.requests).toEqual([layers, segments, {
        model: "grok-imagine-image-2-0/segment-edit",
        input: { task_id: origin === "upload" ? "segment-map-id" : "generation-id", mask_indexs: [0], prompt: "Give the cat a red collar" },
      }]);
    } finally {
      stub.restore();
    }
  });

  it.each([false, true])("resumes a submitted URL-based map when the segment task fails = %s", async (fails) => {
    const source = copySource();
    const jobId = `resume-segment-map-${source.artifactId}`;
    await writeImageSubjectMapRecord(engine, {
      version: 1, status: "analyzing", artifactId: source.artifactId, objectHash: source.objectHash,
      width: 100, height: 100, jobId, startedAt: new Date().toISOString(),
      taskId: "5-pro-layer-decomposition-id",
      segmentMap: { taskId: "segment-map-id", editSourceTaskId: "segment-map-id" },
    });
    const stub = stubSubjectProvider(source.original, fails);
    try {
      await queue.enqueue(jobId, {
        type: "analyze_image_subjects", bookId, jobId,
        sourceArtifactId: source.artifactId, sourceObjectHash: source.objectHash,
      });
      await waitForJob(jobId, testBudget(30_000));
      const map = await readImageSubjectMapRecord(engine, source.artifactId);
      expect(map).toMatchObject({
        status: "ready", subjects: [{ label: "Calico cat", exactEdit: !fails }],
      });
      expect(stub.requests).toEqual([]);
      expect(stub.uploadCount()).toBe(0);
    } finally {
      stub.restore();
    }
  });

  it("routes selected exact_edit subjects to Grok segment-edit and otherwise Seedream", async () => {
    const source = copySource();
    expect(imageSubjectEditRoute(source.map, ["person"])).toBe("semantic");
    const exactMap: ImageSubjectMapReadyV1 = {
      ...source.map,
      grokSourceTaskId: "grok-source-task",
      subjects: applyGrokSegmentsToSubjects(source.map.subjects, [
        { index: 0, name: "background" },
        { index: 1, name: "Person" },
      ]),
    };
    await writeImageSubjectMapRecord(engine, exactMap);
    const stored = await readImageSubjectMapRecord(engine, source.artifactId);
    expect(stored?.status).toBe("ready");
    if (stored?.status !== "ready") return;
    expect(imageSubjectEditRoute(stored, ["person"])).toBe("exact");
    expect(imageSubjectEditRoute(stored, ["object"])).toBe("semantic");
    const presented = await client.callTool({
      name: "get_image_subject_map",
      arguments: {
        book_id: bookId,
        artifact_id: source.artifactId,
        object_hash: source.objectHash,
      },
    });
    expect(presented.isError).not.toBe(true);
    const parsed = resultJson(presented) as {
      subjects: Array<{ id: string; capabilities: { exact_edit: boolean } }>;
    };
    expect(parsed.subjects).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "person",
        capabilities: { remove: true, exact_edit: true },
      }),
      expect.objectContaining({
        id: "object",
        capabilities: { remove: true, exact_edit: false },
      }),
    ]));
    await engine.metadata.artifacts.write(source.artifactId, "generation-payload", {
      model: "grok-imagine-image-2-0/text-to-image",
      input: { prompt: "A cat", aspect_ratio: "1:1" },
    });
    await engine.metadata.artifacts.write(source.artifactId, "kie-task-id", {
      taskId: "grok-source-task",
    });
    await expect(readGrokImagineImage2SourceTaskId(engine, source.artifactId))
      .resolves.toBe("grok-source-task");
    await engine.metadata.artifacts.write(source.artifactId, "generation-payload", {
      model: "seedream/5-pro-image-to-image",
      input: { prompt: "not grok" },
    });
    await expect(readGrokImagineImage2SourceTaskId(engine, source.artifactId))
      .resolves.toBeNull();
    for (const model of ["grok-imagine-image-2-0/segment-edit", "grok-imagine-image-2-0/image-edit"]) {
      await engine.metadata.artifacts.write(source.artifactId, "generation-payload", {
        model,
        input: { prompt: "Recolor", task_id: "grok-source-task", mask_indexs: [0] },
      });
      await expect(readGrokImagineImage2SourceTaskId(engine, source.artifactId))
        .resolves.toBeNull();
    }
    const extraA = await solidPng(8, 8, { r: 1, g: 2, b: 3 });
    const extraB = await solidPng(8, 8, { r: 4, g: 5, b: 6 });
    await persistExtraResultImages(engine, source.artifactId, [extraA, extraB]);
    const second = await engine.files.read(source.artifactId, "result-2.png");
    const third = await engine.files.read(source.artifactId, "result-3.png");
    expect(second.ok).toBe(true);
    expect(third.ok).toBe(true);
    if (second.ok && third.ok) {
      expect(Buffer.from(second.value).equals(extraA)).toBe(true);
      expect(Buffer.from(third.value).equals(extraB)).toBe(true);
    }
  });

  emptyBookTest("rejects cropped layers that have no valid placement box", async () => {
    const artifact = await engine.artifacts.create({ kind: "image", label: "Malformed" });
    if (!artifact.ok) throw new Error(artifact.error.message);
    const sourceImage = await solidPng(100, 100, { r: 0, g: 0, b: 0 });
    const write = await engine.files.write(artifact.value.artifactId, "original.png", sourceImage);
    if (!write.ok) throw new Error(write.error.message);
    const source = await resolveImageSubjectSource(engine, artifact.value.artifactId);
    const croppedLayer = await solidPng(20, 30, { r: 255, g: 0, b: 0, alpha: 1 });
    await expect(persistSeedreamSubjectLayers(engine, source, {
      jobId: "malformed-job",
      taskId: "malformed-task",
      baseUrl: asDataUrl(sourceImage),
      layers: [{ url: asDataUrl(croppedLayer), zIndex: 1, name: "Person" }],
    })).rejects.toThrow("have no valid bounding box");

    const malformedBox = parseSeedreamLayerResult(JSON.stringify({
      layers_data: [
        { url: "https://example.test/base.png", z_index: 4 },
        {
          url: "https://example.test/person.png",
          z_index: 5,
          name: "Person",
          bounding_box: { normalized: [-10, 0, 400, 900] },
        },
      ],
    }));
    expect(malformedBox.layers[0]?.normalizedBox).toBeUndefined();
    const ambiguousBox = parseSeedreamLayerResult(JSON.stringify({
      layers_data: [
        { url: "https://example.test/base.png", z_index: 0 },
        {
          url: "https://example.test/person.png",
          z_index: 1,
          name: "Person",
          bounding_box: { normalized: [1.1, 0, 400, 900] },
        },
      ],
    }));
    expect(ambiguousBox.layers[0]?.normalizedBox).toBeUndefined();

    const transparent = await solidPng(100, 100, {
      r: 0,
      g: 0,
      b: 0,
      alpha: 0,
    });
    await expect(persistSeedreamSubjectLayers(engine, source, {
      jobId: "transparent-job",
      taskId: "transparent-task",
      baseUrl: asDataUrl(sourceImage),
      layers: [{ url: asDataUrl(transparent), zIndex: 1, name: "Nothing" }],
    })).rejects.toThrow("all-transparent subject layer");
  });

  it("rejects duplicate subject identifiers and z-indexes", async () => {
    const source = copySource();
    const duplicate = {
      ...source.map,
      subjects: [
        source.map.subjects[0]!,
        {
          ...source.map.subjects[1]!,
          id: source.map.subjects[0]!.id,
          zIndex: source.map.subjects[0]!.zIndex,
        },
      ],
    };
    const parsed = imageSubjectMapRecordSchema.safeParse(duplicate);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.map((issue) => issue.message)).toEqual(expect.arrayContaining([
        expect.stringContaining("duplicate subject id"),
        expect.stringContaining("duplicate subject z-index"),
      ]));
    }
  });

  it("reuses cached and in-flight analysis but force-retries a ready or failed map", async () => {
    const source = copySource();
    expect(reuseImageSubjectAnalysis(source.map, source.objectHash, false, false)).toBe(true);
    expect(reuseImageSubjectAnalysis(source.map, source.objectHash, true, false)).toBe(false);
    const analyzing = {
      version: 1 as const,
      status: "analyzing" as const,
      artifactId: source.artifactId,
      objectHash: source.objectHash,
      width: 100,
      height: 100,
      jobId: "running-job",
      startedAt: new Date().toISOString(),
      taskId: "running-provider-task",
    };
    expect(reuseImageSubjectAnalysis(
      analyzing,
      source.objectHash,
      true,
      false,
    )).toBe(false);
    expect(imageSubjectAnalysisResumeTaskId(
      analyzing,
      source.objectHash,
      false,
    )).toBeUndefined();
    expect(imageSubjectAnalysisResumeTaskId(
      analyzing,
      "changed-object-hash",
      true,
    )).toBeUndefined();
    expect(imageSubjectAnalysisResumeTaskId(
      analyzing,
      source.objectHash,
      true,
    )).toBe(
      "running-provider-task",
    );
    engine.jobs.queue.enqueue({
      type: "analyze_image_subjects",
      initialState: "running",
      dedupeKey: "running-analysis-regression",
      payload: {
        type: "analyze_image_subjects",
        sourceArtifactId: source.artifactId,
        sourceObjectHash: source.objectHash,
        bookId,
        jobId: analyzing.jobId,
      },
    });
    expect(imageSubjectAnalysisJobIsActive(engine, analyzing.jobId)).toBe(true);
    expect(reuseImageSubjectAnalysis(
      analyzing,
      source.objectHash,
      true,
      true,
    )).toBe(true);
    expect(reuseImageSubjectAnalysis({
      version: 1,
      status: "failed",
      artifactId: source.artifactId,
      objectHash: source.objectHash,
      width: 100,
      height: 100,
      jobId: "failed-job",
      error: "provider failed",
      failedAt: new Date().toISOString(),
    }, source.objectHash, false, false)).toBe(false);
    const first = imageSubjectAnalysisJobId(
      source.artifactId,
      source.objectHash,
      null,
      false,
    );
    expect(imageSubjectAnalysisJobId(
      source.artifactId,
      source.objectHash,
      null,
      false,
    )).toBe(first);
    const retry = imageSubjectAnalysisJobId(
      source.artifactId,
      source.objectHash,
      first,
      true,
    );
    expect(retry).not.toBe(first);
    expect(imageSubjectAnalysisJobId(
      source.artifactId,
      source.objectHash,
      first,
      true,
    )).toBe(retry);
  });

  it("exposes the persisted start time while the matching analysis job is active", async () => {
    const source = copySource();
    const jobId = "active-subject-analysis";
    const startedAt = "2026-08-17T07:10:00.000Z";
    await writeImageSubjectMapRecord(engine, {
      version: IMAGE_SUBJECT_MAP_VERSION,
      status: "analyzing",
      artifactId: source.artifactId,
      objectHash: source.objectHash,
      width: 100,
      height: 100,
      jobId,
      startedAt,
    });
    engine.jobs.queue.enqueue({
      type: "analyze_image_subjects",
      initialState: "running",
      dedupeKey: jobId,
      payload: {
        type: "analyze_image_subjects",
        sourceArtifactId: source.artifactId,
        sourceObjectHash: source.objectHash,
        bookId,
        jobId,
      },
    });

    const result = await client.callTool({
      name: "get_image_subject_map",
      arguments: {
        book_id: bookId,
        artifact_id: source.artifactId,
        object_hash: source.objectHash,
      },
    });
    expect(resultJson(result)).toMatchObject({
      status: "analyzing",
      job_id: jobId,
      started_at: startedAt,
    });
  });

  it("projects orphaned and terminal analysis records without mutating metadata", async () => {
    const source = copySource();
    const getMap = async () => resultJson(await client.callTool({
      name: "get_image_subject_map",
      arguments: {
        book_id: bookId,
        artifact_id: source.artifactId,
        object_hash: source.objectHash,
      },
    }));
    const marker = (jobId: string) => ({
      version: IMAGE_SUBJECT_MAP_VERSION,
      status: "analyzing" as const,
      artifactId: source.artifactId,
      objectHash: source.objectHash,
      width: 100,
      height: 100,
      jobId,
      startedAt: "2026-08-17T07:20:00.000Z",
    });

    await writeImageSubjectMapRecord(engine, marker("orphan-analysis"));
    expect(await getMap()).toMatchObject({
      status: "failed",
      error: "Subject analysis is no longer active. Retry the analysis.",
    });
    expect(await readImageSubjectMapRecord(engine, source.artifactId)).toMatchObject({
      status: "analyzing",
      jobId: "orphan-analysis",
    });

    const doneJobId = "done-without-map-analysis";
    await writeImageSubjectMapRecord(engine, marker(doneJobId));
    const done = engine.jobs.queue.enqueue({
      type: "analyze_image_subjects",
      initialState: "running",
      dedupeKey: doneJobId,
      payload: {
        type: "analyze_image_subjects",
        sourceArtifactId: source.artifactId,
        sourceObjectHash: source.objectHash,
        bookId,
        jobId: doneJobId,
      },
    });
    await engine.jobs.queue.complete(done.job.id, { result: { success: true } });
    expect(await getMap()).toMatchObject({
      status: "failed",
      error: "Subject analysis completed without publishing subjects. Retry the analysis.",
    });
    expect(await reconcileImageSubjectJobFailures(engine, bookId)).toEqual({
      analysesFailed: 1,
      editsFailed: 0,
    });
    expect(await readImageSubjectMapRecord(engine, source.artifactId)).toMatchObject({
      status: "failed",
      jobId: doneJobId,
      error: "Subject analysis completed without publishing subjects. Retry the analysis.",
    });

    const failedJobId = "failed-provider-analysis";
    await writeImageSubjectMapRecord(engine, marker(failedJobId));
    const failed = engine.jobs.queue.enqueue({
      type: "analyze_image_subjects",
      initialState: "running",
      dedupeKey: failedJobId,
      maxAttempts: 1,
      payload: {
        type: "analyze_image_subjects",
        sourceArtifactId: source.artifactId,
        sourceObjectHash: source.objectHash,
        bookId,
        jobId: failedJobId,
      },
    });
    await engine.jobs.queue.fail(failed.job.id, {
      error: { message: "Internal Error" },
      allowRetry: false,
    });
    expect(await getMap()).toMatchObject({
      status: "failed",
      error: "Subject analysis provider failed: Internal Error. Retry in a moment.",
    });

    await writeImageSubjectMapRecord(engine, {
      version: IMAGE_SUBJECT_MAP_VERSION,
      status: "failed",
      artifactId: source.artifactId,
      objectHash: source.objectHash,
      width: 100,
      height: 100,
      jobId: "cached-provider-failure",
      error: "Internal Error",
      failedAt: new Date().toISOString(),
    });
    expect(await getMap()).toMatchObject({
      status: "failed",
      error: "Subject analysis provider failed: Internal Error. Retry in a moment.",
    });
    expect(await readImageSubjectMapRecord(engine, source.artifactId)).toMatchObject({
      status: "failed",
      error: "Internal Error",
    });
  });

  it("prevents stale analysis handlers from publishing over a newer marker", async () => {
    const source = copySource();
    const staleJobId = "stale-analysis";
    const currentJobId = "current-analysis";
    await writeImageSubjectMapRecord(engine, {
      version: IMAGE_SUBJECT_MAP_VERSION,
      status: "analyzing",
      artifactId: source.artifactId,
      objectHash: source.objectHash,
      width: 100,
      height: 100,
      jobId: staleJobId,
      startedAt: new Date().toISOString(),
    });
    const staleReady = writeCurrentImageSubjectAnalysisRecord(engine, {
      ...source.map,
      jobId: staleJobId,
    });
    const newerMarker = writeImageSubjectMapRecord(engine, {
      version: IMAGE_SUBJECT_MAP_VERSION,
      status: "analyzing",
      artifactId: source.artifactId,
      objectHash: source.objectHash,
      width: 100,
      height: 100,
      jobId: currentJobId,
      startedAt: new Date().toISOString(),
    });
    await expect(staleReady).resolves.toBe(true);
    await newerMarker;
    expect(await writeCurrentImageSubjectAnalysisRecord(engine, {
      version: IMAGE_SUBJECT_MAP_VERSION,
      status: "failed",
      artifactId: source.artifactId,
      objectHash: source.objectHash,
      width: 100,
      height: 100,
      jobId: staleJobId,
      error: "stale failure",
      failedAt: new Date().toISOString(),
    })).toBe(false);
    expect(await readImageSubjectMapRecord(engine, source.artifactId)).toMatchObject({
      status: "analyzing",
      jobId: currentJobId,
    });
  });

  it("marks lease-expired analysis records failed so a deterministic retry can start", async () => {
    const source = copySource();
    const jobId = "expired-subject-analysis";
    await writeImageSubjectMapRecord(engine, {
      version: IMAGE_SUBJECT_MAP_VERSION,
      status: "analyzing",
      artifactId: source.artifactId,
      objectHash: source.objectHash,
      width: 100,
      height: 100,
      jobId,
      startedAt: new Date().toISOString(),
      taskId: "persisted-analysis-task",
    });
    const enqueued = engine.jobs.queue.enqueue({
      type: "analyze_image_subjects",
      dedupeKey: jobId,
      maxAttempts: 1,
      payload: {
        type: "analyze_image_subjects",
        sourceArtifactId: source.artifactId,
        sourceObjectHash: source.objectHash,
        bookId,
        jobId,
      },
    });
    const claimed = engine.jobs.queue.dequeue(process.pid, 1);
    expect(claimed?.id).toBe(enqueued.job.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await engine.jobs.queue.reap();

    const projected = resultJson(await client.callTool({
      name: "get_image_subject_map",
      arguments: {
        book_id: bookId,
        artifact_id: source.artifactId,
        object_hash: source.objectHash,
      },
    }));
    expect(projected).toMatchObject({
      status: "failed",
      error: "Job lease expired. Retry the analysis.",
    });

    const reconciled = await reconcileImageSubjectJobFailures(engine, bookId);
    expect(reconciled).toEqual({ analysesFailed: 1, editsFailed: 0 });
    const failed = await engine.metadata.artifacts.read<Record<string, unknown>>(
      source.artifactId,
      "image-subject-map.v1",
    );
    expect(failed.ok).toBe(true);
    if (!failed.ok) return;
    expect(failed.value).toMatchObject({
      status: "failed",
      jobId,
      taskId: "persisted-analysis-task",
      error: "Job lease expired",
    });
    const retry = imageSubjectAnalysisJobId(
      source.artifactId,
      source.objectHash,
      jobId,
      true,
    );
    expect(retry).not.toBe(jobId);
    expect(retry).toBe(imageSubjectAnalysisJobId(
      source.artifactId,
      source.objectHash,
      jobId,
      true,
    ));
  });

  emptyBookTest("persists semantic edit tasks while analysis jobs do not replay", async () => {
    const output = await engine.artifacts.create({ kind: "image", label: "Replay" });
    if (!output.ok) throw new Error(output.error.message);
    const request = {
      model: "seedream/5-pro-image-to-image" as const,
      input: {
        image_urls: ["https://example.test/source.png"],
        prompt: "Edit the selected person",
        aspect_ratio: "1:1" as const,
        quality: "basic" as const,
        output_format: "png" as const,
        nsfw_checker: false,
      },
    };
    const requestWrite = await engine.metadata.artifacts.write(
      output.value.artifactId,
      "generation-payload",
      request,
    );
    if (!requestWrite.ok) throw new Error(requestWrite.error.message);
    const taskWrite = await engine.metadata.artifacts.write(
      output.value.artifactId,
      "kie-task-id",
      { taskId: "billed-kie-task" },
    );
    if (!taskWrite.ok) throw new Error(taskWrite.error.message);

    await expect(readStoredImageSubjectEditTask(
      engine,
      output.value.artifactId,
    )).resolves.toEqual({
      adapterId: "seedream/5-pro-image-to-image",
      request,
      taskId: "billed-kie-task",
    });
    expect(enqueueOptions("analysis-replay", {
      type: "analyze_image_subjects",
      bookId,
    }).maxAttempts).toBe(1);
    expect(enqueueOptions("edit-replay", {
      type: "generate_image_subject_edit",
      bookId,
      imageAssetId: output.value.artifactId,
    }).maxAttempts).toBe(2);
    const interrupted = engine.jobs.artifactWork.begin(output.value.artifactId, {
      kind: "generate",
      ownerKind: "job",
      durationMs: 15 * 60_000,
    });
    expect(interrupted).not.toBeNull();
    expect(engine.jobs.artifactWork.begin(output.value.artifactId, {
      kind: "generate",
      ownerKind: "job",
      durationMs: 15 * 60_000,
    })).toBeNull();
    await recoverInterruptedSubjectEditArtifact(engine, output.value.artifactId);
    const reacquired = engine.jobs.artifactWork.begin(output.value.artifactId, {
      kind: "generate",
      ownerKind: "job",
      durationMs: 15 * 60_000,
    });
    expect(reacquired).not.toBeNull();
    if (reacquired) {
      expect(engine.jobs.artifactWork.complete(
        output.value.artifactId,
        reacquired.ownerId,
      )).toBe(true);
    }
  });

  emptyBookTest("resumes an exact edit task stored under segment-edit or the old image-edit id", async () => {
    const output = await engine.artifacts.create({ kind: "image", label: "Exact replay" });
    if (!output.ok) throw new Error(output.error.message);
    const input = {
      prompt: "Recolor the selected area bright blue.",
      task_id: "6c042098e0b5df56c0fc79702b7672ad",
      mask_indexs: [0],
    };
    const current = { model: "grok-imagine-image-2-0/segment-edit", input };
    const taskWrite = await engine.metadata.artifacts.write(
      output.value.artifactId,
      "kie-task-id",
      { taskId: "213fa0107ab8f266d4a71c2c839eaf64" },
    );
    if (!taskWrite.ok) throw new Error(taskWrite.error.message);
    for (const model of ["grok-imagine-image-2-0/segment-edit", "grok-imagine-image-2-0/image-edit"]) {
      const requestWrite = await engine.metadata.artifacts.write(
        output.value.artifactId,
        "generation-payload",
        { model, input },
      );
      if (!requestWrite.ok) throw new Error(requestWrite.error.message);
      await expect(readStoredImageSubjectEditTask(engine, output.value.artifactId)).resolves.toEqual({
        adapterId: "grok-imagine-image-2-0/segment-edit",
        request: current,
        taskId: "213fa0107ab8f266d4a71c2c839eaf64",
      });
    }
    const newImageEdit = await engine.metadata.artifacts.write(
      output.value.artifactId,
      "generation-payload",
      { model: "grok-imagine-image-2-0/image-edit", input: { prompt: "x", aspect_ratio: "auto", image_urls: ["https://example.test/a.png"] } },
    );
    if (!newImageEdit.ok) throw new Error(newImageEdit.error.message);
    await expect(readStoredImageSubjectEditTask(engine, output.value.artifactId))
      .rejects.toThrow("Stored Kie subject edit task has no valid generation payload");
  });

  it("terminalizes notebook edit cells when a replayable job exhausts its lease", async () => {
    const source = copySource();
    const output = await engine.artifacts.create({ kind: "image", label: "Interrupted edit" });
    if (!output.ok) throw new Error(output.error.message);
    const jobId = "expired-subject-edit";
    const notebook = engine.notebooks.read(source.notebookId);
    if (!notebook.ok) throw new Error(notebook.error.message);
    const producer = engine.notebooks.createCell({
      type: "generate_image",
      label: "Interrupted edit",
      slot: { row: 1, column: 0 },
      prompt: "Edit person",
      provider: "kie",
      model: "seedream/5-pro-image-to-image",
      operation: "image_to_image",
      tool: "edit_image_subjects",
      inputs: { state: "awaiting-output" },
    });
    const outputCell = engine.notebooks.createCell({
      type: "image",
      label: "Interrupted output",
      slot: { row: 1, column: 1 },
      outputArtifactId: output.value.artifactId,
      inputs: { state: "awaiting-output" },
    });
    const notebookWrite = await engine.notebooks.write({
      ...notebook.value,
      cells: [...notebook.value.cells, producer, outputCell],
      execution: {
        ...(notebook.value.execution ?? {}),
        [producer.id]: {
          status: "awaiting_provider",
          outputArtifactId: output.value.artifactId,
          providerArtifactId: output.value.artifactId,
          runId: jobId,
          updatedAt: new Date().toISOString(),
          tool: "edit_image_subjects",
        },
        [outputCell.id]: {
          status: "awaiting_provider",
          outputArtifactId: output.value.artifactId,
          runId: jobId,
          updatedAt: new Date().toISOString(),
          tool: "edit_image_subjects",
        },
      },
    });
    if (!notebookWrite.ok) throw new Error(notebookWrite.error.message);
    const generation = await engine.generations.record({
      notebookId: source.notebookId,
      cellId: producer.id,
      outputCellId: outputCell.id,
      runId: jobId,
      status: "awaiting_provider",
      tool: "edit_image_subjects",
      provider: "kie",
      model: "seedream/5-pro-image-to-image",
      prompt: "Edit person",
      providerArtifactId: output.value.artifactId,
    });
    if (!generation.ok) throw new Error(generation.error.message);
    const payload = {
      type: "generate_image_subject_edit",
      imageAssetId: output.value.artifactId,
      sourceArtifactId: source.artifactId,
      sourceObjectHash: source.objectHash,
      subjectIds: ["person"],
      operation: "edit",
      prompt: "Edit person",
      bookId,
      notebookId: source.notebookId,
      producerCellId: producer.id,
      outputCellId: outputCell.id,
      generationId: generation.value.generationId,
      jobId,
    };
    const enqueued = engine.jobs.queue.enqueue({
      type: "generate_image_subject_edit",
      artifactId: output.value.artifactId,
      dedupeKey: jobId,
      maxAttempts: 1,
      payload,
    });
    const claimed = engine.jobs.queue.dequeue(process.pid, 1);
    expect(claimed?.id).toBe(enqueued.job.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await engine.jobs.queue.reap();

    const reconciled = await reconcileImageSubjectJobFailures(engine, bookId);
    expect(reconciled).toEqual({ analysesFailed: 0, editsFailed: 1 });
    const terminal = engine.notebooks.read(source.notebookId);
    if (!terminal.ok) throw new Error(terminal.error.message);
    expect(terminal.value.execution?.[producer.id]).toMatchObject({
      status: "error",
      runId: jobId,
      error: "Job lease expired",
    });
    expect(terminal.value.execution?.[outputCell.id]).toMatchObject({
      status: "error",
      runId: jobId,
      error: "Job lease expired",
    });
    expect(terminal.value.cells.find((cell) => cell.id === outputCell.id)?.inputs)
      .toMatchObject({ state: "error", error: "Job lease expired" });
    const generations = engine.generations.listForCell(source.notebookId, producer.id);
    if (!generations.ok) throw new Error(generations.error.message);
    expect(generations.value[0]).toMatchObject({
      status: "failed",
      error: "Job lease expired",
    });
    const awaiting = await engine.generations.update(
      generation.value.generationId,
      { status: "awaiting_provider", error: null },
    );
    if (!awaiting.ok) throw new Error(awaiting.error.message);
    expect(awaiting.value.status).toBe("awaiting_provider");
    expect(awaiting.value).not.toHaveProperty("error");

    await queue.enqueue(jobId, {
      ...payload,
      operation: "remove",
      prompt: "Remove person",
    });
    await waitForJob(jobId, testBudget(30_000));
    const completed = engine.notebooks.read(source.notebookId);
    if (!completed.ok) throw new Error(completed.error.message);
    expect(completed.value.execution?.[producer.id]).toMatchObject({
      status: "completed",
      runId: jobId,
    });
    expect(completed.value.execution?.[producer.id]).not.toHaveProperty("error");
    expect(completed.value.execution?.[outputCell.id]).toMatchObject({
      status: "completed",
      runId: jobId,
    });
    expect(completed.value.execution?.[outputCell.id]).not.toHaveProperty("error");
    for (const cellId of [producer.id, outputCell.id]) {
      const cell = completed.value.cells.find((candidate) => candidate.id === cellId);
      expect(cell?.inputs).toMatchObject({ state: "completed" });
      expect(cell?.inputs).not.toHaveProperty("error");
    }
    const completedGenerations = engine.generations.listForCell(
      source.notebookId,
      producer.id,
    );
    if (!completedGenerations.ok) {
      throw new Error(completedGenerations.error.message);
    }
    expect(completedGenerations.value[0]).toMatchObject({
      status: "completed",
      outputArtifactId: output.value.artifactId,
    });
    expect(completedGenerations.value[0]).not.toHaveProperty("error");
  });

  it("returns the cached map and rejects stale source hashes", async () => {
    const source = copySource();
    const result = await client.callTool({
      name: "get_image_subject_map",
      arguments: {
        book_id: bookId,
        artifact_id: source.artifactId,
        object_hash: source.objectHash,
      },
    });
    expect(result.isError).not.toBe(true);
    const parsed = resultJson(result);
    expect(parsed.status).toBe("ready");
    expect(parsed.base_url).toContain("/.image-subjects/");
    expect(parsed.subjects).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "person",
        label: "Person",
        capabilities: { remove: true, exact_edit: false },
      }),
    ]));

    const stale = await client.callTool({
      name: "get_image_subject_map",
      arguments: {
        book_id: bookId,
        artifact_id: source.artifactId,
        object_hash: "stale-object-hash",
      },
    });
    expect(stale.isError).toBe(true);
  });

  it("removes selected subjects into a connected non-destructive image output", async () => {
    const source = copySource();
    const result = await client.callTool({
      name: "edit_image_subjects",
      arguments: {
        book_id: bookId,
        notebook_id: source.notebookId,
        source_cell_id: source.sourceCellId,
        artifact_id: source.artifactId,
        object_hash: source.objectHash,
        subject_ids: ["person"],
        operation: "remove",
      },
    });
    expect(result.isError).not.toBe(true);
    const parsed = resultJson(result) as {
      job_id: string;
      output_artifact_id: string;
      producer_cell_id: string;
      output_cell_id: string;
    };
    await waitForJob(parsed.job_id, testBudget(30_000));

    expect(engine.jobs.queue.list({ type: "semantic_index" })).toEqual(expect.arrayContaining([
      expect.objectContaining({ artifactId: null, payload: expect.objectContaining({ assetId: parsed.output_artifact_id, prepareVisualMedia: true }) }),
    ]));

    const outputRead = await engine.files.read(parsed.output_artifact_id, "original.png");
    expect(outputRead.ok).toBe(true);
    if (!outputRead.ok) return;
    const output = Buffer.from(outputRead.value);
    expect(await pixel(output, 15, 15)).toEqual([20, 40, 180, 255]);
    expect(await pixel(output, 65, 65)).toEqual([20, 220, 40, 255]);

    const sourceRead = await engine.files.read(source.artifactId, "original.png");
    expect(sourceRead.ok).toBe(true);
    if (!sourceRead.ok) return;
    expect(Buffer.from(sourceRead.value).equals(source.original)).toBe(true);

    const notebook = engine.notebooks.read(source.notebookId);
    expect(notebook.ok).toBe(true);
    if (!notebook.ok) return;
    expect(notebook.value.cells.find((cell) => cell.id === parsed.producer_cell_id)).toMatchObject({
      type: "generate_image",
      tool: "edit_image_subjects",
      slot: { row: 0, column: 1 },
      inputs: expect.objectContaining({ state: "completed" }),
    });
    expect(notebook.value.cells.find((cell) => cell.id === parsed.output_cell_id)).toMatchObject({
      type: "image",
      slot: { row: 0, column: 2 },
      outputArtifactId: parsed.output_artifact_id,
      inputs: expect.objectContaining({ state: "completed" }),
    });
    expect(notebook.value.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({
        source: source.sourceCellId,
        target: parsed.producer_cell_id,
        targetInput: "image",
      }),
      expect.objectContaining({
        source: parsed.producer_cell_id,
        target: parsed.output_cell_id,
        targetInput: "media",
      }),
    ]));

    const producer = notebook.value.cells.find((cell) => cell.id === parsed.producer_cell_id)!;
    const preview = await client.callTool({ name: "preview_notebook_generation", arguments: {
      book_id: bookId, notebook_id: source.notebookId, cell_id: producer.id,
    } });
    expect(preview.isError).not.toBe(true);
    expect(resultJson(preview)).toMatchObject({ provider: "local", estimate: { usd: 0, warnings: [] } });
    const rerun = await runNotebookCell(engine, bookId, source.notebookId, notebook.value, producer, { runId: uuidv7() });
    expect(rerun.outputArtifactId).not.toBe(parsed.output_artifact_id);
    await waitForBookQueuesIdleForTests();
    await reconcileAwaitingNotebookOutputs(engine, bookId);
    await waitForBookQueuesIdleForTests();
    const rerunRead = await engine.files.read(rerun.outputArtifactId, "original.png");
    if (!rerunRead.ok) throw new Error(rerunRead.error.message);
    expect(await pixel(Buffer.from(rerunRead.value), 15, 15)).toEqual([20, 40, 180, 255]);
    const rerunNotebook = engine.notebooks.read(source.notebookId);
    if (!rerunNotebook.ok) throw new Error(rerunNotebook.error.message);
    expect(rerunNotebook.value.cells.filter((cell) => cell.type === "generate_image")).toHaveLength(1);
    expect(rerunNotebook.value.cells.find((cell) => cell.id === parsed.output_cell_id)?.outputArtifactId)
      .toBe(parsed.output_artifact_id);
  });

  it("refuses to treat a published-post tile as the image-subject source cell", async () => {
    const source = copySource();
    const notebook = engine.notebooks.read(source.notebookId);
    if (!notebook.ok) throw new Error(notebook.error.message);
    const published = engine.notebooks.createCell({
      type: "image",
      slot: { row: 0, column: 1 },
      outputArtifactId: source.artifactId,
      inputs: {
        sourceOperation: "post_to_x",
        tweetId: "TWEET",
        tweetUrl: "https://x.com/i/web/status/TWEET",
        postedAt: "2026-09-04T00:00:00.000Z",
        status: "posted",
        sourceCellId: source.sourceCellId,
      },
    });
    const written = await engine.notebooks.write({
      ...notebook.value,
      cells: [...notebook.value.cells, published],
    });
    if (!written.ok) throw new Error(written.error.message);

    const result = await client.callTool({
      name: "edit_image_subjects",
      arguments: {
        book_id: bookId,
        notebook_id: source.notebookId,
        source_cell_id: published.id,
        artifact_id: source.artifactId,
        object_hash: source.objectHash,
        subject_ids: ["person"],
        operation: "remove",
      },
    });
    expect(result.isError).toBe(true);
    expect((result.content as TextContent)[0]?.text).toContain(
      "The pinned source cell does not contain the requested image version",
    );
  });

  it("replaces two regions with two reference artifacts via Nano Banana 2.1", async () => {
    await pauseBookQueueForTests(bookId);
    const originalKey = process.env.KIE_API_KEY;
    process.env.KIE_API_KEY = "test-key";
    try {
      const source = copySource();
      const left = await engine.artifacts.create({ kind: "image", label: "Actor A" });
      const right = await engine.artifacts.create({ kind: "image", label: "Actor B" });
      if (!left.ok || !right.ok) throw new Error("Failed to create replacement artifacts");
      const leftPng = await solidPng(32, 32, { r: 12, g: 34, b: 56 });
      const rightPng = await solidPng(32, 32, { r: 210, g: 20, b: 40 });
      const leftWrite = await engine.files.write(left.value.artifactId, "original.png", leftPng);
      const rightWrite = await engine.files.write(right.value.artifactId, "original.png", rightPng);
      if (!leftWrite.ok || !rightWrite.ok) throw new Error("Failed to write replacement images");

      const result = await client.callTool({
        name: "edit_image_subjects",
        arguments: {
          book_id: bookId,
          notebook_id: source.notebookId,
          source_cell_id: source.sourceCellId,
          artifact_id: source.artifactId,
          object_hash: source.objectHash,
          operation: "replace",
          model: "nano-banana-2-1",
          regions: [
            {
              box: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 },
              subject_id: "person",
              replacement_artifact_id: left.value.artifactId,
            },
            {
              box: { x: 0.6, y: 0.6, width: 0.25, height: 0.2 },
              replacement_artifact_id: right.value.artifactId,
            },
          ],
        },
      });
      expect(result.isError).not.toBe(true);
      const parsed = resultJson(result) as {
        job_id: string;
        output_artifact_id: string;
        producer_cell_id: string;
        output_cell_id: string;
      };
      const output = engine.artifacts.get(parsed.output_artifact_id);
      expect(output.ok).toBe(true);
      if (output.ok) expect(output.value.kind).toBe("image");
      const provenance = await engine.metadata.artifacts.read<Record<string, unknown>>(
        parsed.output_artifact_id,
        "original",
      );
      expect(provenance.ok).toBe(true);
      if (provenance.ok) {
        expect(provenance.value.origin).toBe("image_subject_replace");
        expect(provenance.value.replacement_artifact_ids).toEqual([
          left.value.artifactId,
          right.value.artifactId,
        ]);
        expect(provenance.value.model).toBe("nano-banana-2-1");
      }
      const jobs = engine.jobs.queue.list({
        type: "generate_image_subject_edit",
      });
      const job = jobs.find((entry) => entry.payload.jobId === parsed.job_id)
        ?? jobs.find((entry) => entry.payload.imageAssetId === parsed.output_artifact_id);
      expect(job).toBeTruthy();
      expect(job?.payload).toMatchObject({
        operation: "replace",
        sourceArtifactId: source.artifactId,
        orderedImageRefs: [
          { role: "base", artifactId: source.artifactId },
          { role: "replacement", artifactId: left.value.artifactId },
          { role: "replacement", artifactId: right.value.artifactId },
        ],
      });
      const orderedRefs = job?.payload.orderedImageRefs as
        | Array<{ role: string; artifactId: string }>
        | undefined;
      expect(orderedRefs?.[0]).toEqual({
        role: "base",
        artifactId: source.artifactId,
      });
      const preview = await client.callTool({ name: "preview_notebook_generation", arguments: {
        book_id: bookId, notebook_id: source.notebookId, cell_id: parsed.producer_cell_id,
      } });
      expect(preview.isError, JSON.stringify(preview.content)).not.toBe(true);
      expect(resultJson(preview)).toMatchObject({ payload: { input: {
        prompt: expect.stringContaining("reference image 3"),
        image_input: [source.artifactId, left.value.artifactId, right.value.artifactId]
          .map((id) => `http://url.resolved.later.for/${id}`),
      } } });
    } finally {
      if (originalKey) process.env.KIE_API_KEY = originalKey;
      else delete process.env.KIE_API_KEY;
    }
  });

  it("rejects a replacement that exceeds Seedream 5 Pro image_urls capacity", async () => {
    const originalKey = process.env.KIE_API_KEY;
    process.env.KIE_API_KEY = "test-key";
    try {
      const source = copySource();
      const tooMany = Array.from(
        { length: SEEDREAM_PRO_I2I_MAX_IMAGE_URLS },
        (_, index) => ({
          box: { x: 0.01, y: 0.01, width: 0.1, height: 0.1 },
          replacement_artifact_id: `replacement-${index + 1}`,
        }),
      );
      const result = await client.callTool({
        name: "edit_image_subjects",
        arguments: {
          book_id: bookId,
          notebook_id: source.notebookId,
          source_cell_id: source.sourceCellId,
          artifact_id: source.artifactId,
          object_hash: source.objectHash,
          operation: "replace",
          regions: tooMany,
          model: "seedream/5-pro-image-to-image",
        },
      });
      expect(result.isError).toBe(true);
      const text = (result.content as TextContent)[0]!.text;
      expect(text).toBe(seedreamProImageUrlCapacityError(SEEDREAM_PRO_I2I_MAX_IMAGE_URLS));
      expect(text).toContain(String(SEEDREAM_PRO_I2I_MAX_IMAGE_URLS));
    } finally {
      if (originalKey) process.env.KIE_API_KEY = originalKey;
      else delete process.env.KIE_API_KEY;
    }
  });

  it("rejects model selection on subject removal", async () => {
    const source = copySource();
    const result = await client.callTool({
      name: "edit_image_subjects",
      arguments: {
        book_id: bookId,
        notebook_id: source.notebookId,
        source_cell_id: source.sourceCellId,
        artifact_id: source.artifactId,
        object_hash: source.objectHash,
        operation: "remove",
        subject_ids: ["person"],
        model: "fal-ai/nano-banana-2/edit",
      },
    });
    expect(result.isError).toBe(true);
    expect((result.content as TextContent)[0]!.text).toBe(
      "Model selection applies only to edit and replace operations",
    );
  });

  it("rejects unknown models as isError content", async () => {
    const source = copySource();
    const result = await client.callTool({
      name: "edit_image_subjects",
      arguments: {
        book_id: bookId,
        notebook_id: source.notebookId,
        source_cell_id: source.sourceCellId,
        artifact_id: source.artifactId,
        object_hash: source.objectHash,
        operation: "edit",
        subject_ids: ["person"],
        prompt: "Make the person smile",
        model: "does-not-exist",
      },
    });
    expect(result.isError).toBe(true);
  });

  it("rejects a model whose provider key is missing", async () => {
    const originalFalKey = process.env.FAL_API_KEY;
    delete process.env.FAL_API_KEY;
    try {
      const source = copySource();
      const result = await client.callTool({
        name: "edit_image_subjects",
        arguments: {
          book_id: bookId,
          notebook_id: source.notebookId,
          source_cell_id: source.sourceCellId,
          artifact_id: source.artifactId,
          object_hash: source.objectHash,
          operation: "edit",
          subject_ids: ["person"],
          prompt: "Make the person smile",
          model: "fal-ai/nano-banana-2/edit",
        },
      });
      expect(result.isError).toBe(true);
      expect((result.content as TextContent)[0]!.text).toBe(
        "FAL_API_KEY environment variable is not set",
      );
    } finally {
      if (originalFalKey) process.env.FAL_API_KEY = originalFalKey;
      else delete process.env.FAL_API_KEY;
    }
  });

  it("fails edit jobs on a placeholder or missing provider key before uploading the source", async () => {
    const originalKieKey = process.env.KIE_API_KEY;
    const originalFalKey = process.env.FAL_API_KEY;
    process.env.KIE_API_KEY = "test-key";
    process.env.FAL_API_KEY = "test-key";
    const guardedFetch = globalThis.fetch;
    const requestedUrls: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrls.push(input instanceof Request ? input.url : String(input));
      return guardedFetch(input, init);
    }) as typeof fetch;
    try {
      const source = copySource();
      const edit = async (model?: string) => {
        const result = await client.callTool({
          name: "edit_image_subjects",
          arguments: {
            book_id: bookId,
            notebook_id: source.notebookId,
            source_cell_id: source.sourceCellId,
            artifact_id: source.artifactId,
            object_hash: source.objectHash,
            operation: "edit",
            subject_ids: ["person"],
            prompt: "Make the person smile",
            ...(model ? { model } : {}),
          },
        });
        expect(result.isError).not.toBe(true);
        return resultJson(result) as { job_id: string; producer_cell_id: string };
      };
      const kie = await edit();
      await expect(waitForJob(kie.job_id, testBudget(30_000)))
        .rejects.toThrow('KIE_API_KEY is a placeholder ("test-key")');
      const fal = await edit("fal-ai/nano-banana-2/edit");
      await expect(waitForJob(fal.job_id, testBudget(30_000)))
        .rejects.toThrow('FAL_API_KEY is a placeholder ("test-key")');

      const rerun = async () => {
        const notebook = engine.notebooks.read(source.notebookId);
        if (!notebook.ok) throw new Error(notebook.error.message);
        const producer = notebook.value.cells.find((cell) => cell.id === kie.producer_cell_id)!;
        const run = await runNotebookCell(engine, bookId, source.notebookId, notebook.value, producer,
          { confirmPaid: true, runId: uuidv7() });
        return waitForJob(`notebook-image-edit-${run.outputArtifactId}`, testBudget(30_000));
      };
      await expect(rerun()).rejects.toThrow('KIE_API_KEY is a placeholder ("test-key")');
      delete process.env.KIE_API_KEY;
      await expect(rerun()).rejects.toThrow("KIE_API_KEY environment variable is not set");

      expect(requestedUrls).toEqual([]);
    } finally {
      globalThis.fetch = guardedFetch;
      if (originalKieKey) process.env.KIE_API_KEY = originalKieKey;
      else delete process.env.KIE_API_KEY;
      if (originalFalKey) process.env.FAL_API_KEY = originalFalKey;
      else delete process.env.FAL_API_KEY;
    }
  });

  it("rejects region replacements beyond a capped model's image inputs", async () => {
    const originalFalKey = process.env.FAL_API_KEY;
    process.env.FAL_API_KEY = "test-key";
    try {
      const source = copySource();
      const result = await client.callTool({
        name: "edit_image_subjects",
        arguments: {
          book_id: bookId,
          notebook_id: source.notebookId,
          source_cell_id: source.sourceCellId,
          artifact_id: source.artifactId,
          object_hash: source.objectHash,
          operation: "replace",
          model: "alibaba/qwen-image-3/edit",
          regions: [0, 1, 2].map((index) => ({
            box: { x: 0.05 * index + 0.01, y: 0.4, width: 0.1, height: 0.1 },
            replacement_artifact_id: `replacement-${index + 1}`,
          })),
        },
      });
      expect(result.isError).toBe(true);
      expect((result.content as TextContent)[0]!.text).toBe(
        "Qwen 3.0 Edit accepts at most 3 image inputs (1 base + 2 replacements). This request needs 1 base + 3 replacements.",
      );
    } finally {
      if (originalFalKey) process.env.FAL_API_KEY = originalFalKey;
      else delete process.env.FAL_API_KEY;
    }
  });

  const PERSISTENCE_REPRESENTATIVE_MODEL_IDS = new Set([
    DEFAULT_IMAGE_EDIT_MODEL_ID,
    "gpt-image-2-6/sunburst-image-to-image",
    "google/nano-banana-3/edit",
    "openai/gpt-image-2.6/sunburst/edit",
    "fal-ai/wan/v2.7/edit",
    "wavespeed:openai/gpt-image-2.6-sunburst/edit",
    "wavespeed:google/nano-banana-3/edit",
    "machgen:GPT-Image-2.6-Sunburst",
    "machgen:GPT-Image-2",
    "machgen:Nano-Banana-2.1",
    "nunchux:gpt-image-2.6-sunburst",
    "nunchux:gemini-nano-banana-3",
    "google:gemini-nano-banana-3",
    "googleflow:nano-banana-2",
    "openai:gpt-image-2.6-sunburst",
  ]);

  for (const entry of IMAGE_EDIT_MODELS.filter((model) => PERSISTENCE_REPRESENTATIVE_MODEL_IDS.has(model.id))) {
    it(`persists ${entry.id} on the job payload and producer cell`, async () => {
      await pauseBookQueueForTests(bookId);
      const originalKieKey = process.env.KIE_API_KEY;
      const originalFalKey = process.env.FAL_API_KEY;
      process.env.KIE_API_KEY = "test-key";
      process.env.FAL_API_KEY = "test-key";
      const restoreCatalogKeys = setProviderKeys(CATALOG_EDIT_KEYS, "test-key");
      try {
        const source = copySource();
        const result = await client.callTool({
          name: "edit_image_subjects",
          arguments: {
            book_id: bookId,
            notebook_id: source.notebookId,
            source_cell_id: source.sourceCellId,
            artifact_id: source.artifactId,
            object_hash: source.objectHash,
            operation: "edit",
            subject_ids: ["person"],
            prompt: "Make the person smile",
            ...(entry.id === DEFAULT_IMAGE_EDIT_MODEL_ID ? {} : { model: entry.id }),
          },
        });
        expect(result.isError, `${entry.id}: ${JSON.stringify(result.content)}`).not.toBe(true);
        const parsed = resultJson(result) as { job_id: string; producer_cell_id: string };
        const job = engine.jobs.queue.list({ type: "generate_image_subject_edit" })
          .find((candidate) => candidate.payload.jobId === parsed.job_id);
        expect(job?.payload).toMatchObject({ modelId: entry.id });
        const notebook = engine.notebooks.read(source.notebookId);
        if (!notebook.ok) throw new Error(notebook.error.message);
        const producer = notebook.value.cells.find((cell) => cell.id === parsed.producer_cell_id);
        expect(producer?.provider).toBe(entry.provider);
        expect(producer?.model).toBe(entry.id);
        const preview = await client.callTool({ name: "preview_notebook_generation", arguments: {
          book_id: bookId, notebook_id: source.notebookId, cell_id: parsed.producer_cell_id,
        } });
        expect(preview.isError, JSON.stringify(preview.content)).not.toBe(true);
        const previewBody = resultJson(preview) as {
          provider: string;
          model: string;
          payload: { input: Record<string, unknown> };
        };
        expect(previewBody).toMatchObject({
          provider: entry.provider,
          model: entry.id,
        });
        const submittedText = previewBody.payload.input.prompt ?? previewBody.payload.input.instruction;
        expect(submittedText).toEqual(expect.stringContaining("Modify only these selected subjects"));
      } finally {
        restoreCatalogKeys();
        if (originalKieKey) process.env.KIE_API_KEY = originalKieKey;
        else delete process.env.KIE_API_KEY;
        if (originalFalKey) process.env.FAL_API_KEY = originalFalKey;
        else delete process.env.FAL_API_KEY;
      }
    });
  }

  it("runs a Nano Banana 2.1 edit through the Fal endpoint when Fal is the provider", async () => {
    const originalFalKey = process.env.FAL_API_KEY;
    process.env.FAL_API_KEY = "fal-stub-key";
    const realFetch = globalThis.fetch;
    const edited = await solidPng(100, 100, { r: 240, g: 200, b: 10 });
    const calls: Array<{ method: string; url: string; body: unknown }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return realFetch(input, init);
      calls.push({ method, url: url.href, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      if (url.href.startsWith("https://rest.fal.ai/storage/upload/initiate")) {
        return Response.json({ upload_url: "https://upload.fal.test/source", file_url: "https://v3.fal.media/files/source.png" });
      }
      if (url.href === "https://upload.fal.test/source") return new Response(null, { status: 200 });
      if (url.href === "https://queue.fal.run/google/nano-banana-2.1/edit" && method === "POST") {
        return Response.json({ request_id: "fal-edit-1", status: "IN_QUEUE" });
      }
      if (url.href === "https://queue.fal.run/google/nano-banana-2.1/requests/fal-edit-1/status") {
        return Response.json({ status: "COMPLETED", request_id: "fal-edit-1" });
      }
      if (url.href === "https://queue.fal.run/google/nano-banana-2.1/requests/fal-edit-1") {
        return Response.json({ images: [{ url: "https://v3.fal.media/files/edited.png" }] });
      }
      if (url.href === "https://v3.fal.media/files/edited.png") {
        return new Response(new Uint8Array(edited), { headers: { "Content-Type": "image/png" } });
      }
      return new Response("unexpected provider call", { status: 418 });
    }) as typeof fetch;
    try {
      const source = copySource();
      const result = await client.callTool({
        name: "edit_image_subjects",
        arguments: {
          book_id: bookId,
          notebook_id: source.notebookId,
          source_cell_id: source.sourceCellId,
          artifact_id: source.artifactId,
          object_hash: source.objectHash,
          operation: "edit",
          subject_ids: ["person"],
          prompt: "Make the person yellow",
          model: "google/nano-banana-2.1/edit",
        },
      });
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
      const parsed = resultJson(result) as { job_id: string; output_artifact_id: string; producer_cell_id: string };
      await waitForJob(parsed.job_id, testBudget(30_000));

      expect(calls[2]?.body).toMatchObject({
        prompt: expect.stringContaining("Modify only these selected subjects"),
        image_urls: ["https://v3.fal.media/files/source.png"],
        output_format: "png",
      });
      expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
        "POST https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3",
        "PUT https://upload.fal.test/source",
        "POST https://queue.fal.run/google/nano-banana-2.1/edit",
        "GET https://queue.fal.run/google/nano-banana-2.1/requests/fal-edit-1/status",
        "GET https://queue.fal.run/google/nano-banana-2.1/requests/fal-edit-1",
        "GET https://v3.fal.media/files/edited.png",
      ]);
      const payload = await engine.metadata.artifacts.read(parsed.output_artifact_id, "generation-payload");
      expect(payload.ok && payload.value).toMatchObject({ endpoint_id: "google/nano-banana-2.1/edit" });
      const output = await engine.files.read(parsed.output_artifact_id, "original.png");
      expect(output.ok).toBe(true);
      const notebook = engine.notebooks.read(source.notebookId);
      if (!notebook.ok) throw new Error(notebook.error.message);
      expect(notebook.value.cells.find((cell) => cell.id === parsed.producer_cell_id)).toMatchObject({
        provider: "fal",
        model: "google/nano-banana-2.1/edit",
        inputs: expect.objectContaining({ state: "completed" }),
      });
    } finally {
      globalThis.fetch = realFetch;
      if (originalFalKey) process.env.FAL_API_KEY = originalFalKey;
      else delete process.env.FAL_API_KEY;
    }
  });

  it("stores original.png when the default Nano Banana 3 edit answers with a JPEG", async () => {
    const originalKey = process.env.KIE_API_KEY;
    process.env.KIE_API_KEY = "kie-stub-key";
    const realFetch = globalThis.fetch;
    const edited = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 240, g: 200, b: 10 } },
    }).jpeg().toBuffer();
    const submitted: Array<{ model: string; input: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.protocol === "data:" || url.hostname === "127.0.0.1" || url.hostname === "localhost") return realFetch(input, init);
      if (url.pathname === "/api/file-stream-upload") {
        return Response.json({ code: 200, msg: "success", data: { downloadUrl: "https://cdn.example.test/upload.png" } });
      }
      if (url.pathname === "/api/v1/jobs/createTask" && typeof init?.body === "string") {
        submitted.push(JSON.parse(init.body) as { model: string; input: Record<string, unknown> });
        return Response.json({ code: 200, msg: "success", data: { taskId: "nb3-edit-id" } });
      }
      if (url.pathname === "/api/v1/jobs/recordInfo" && url.searchParams.get("taskId") === "nb3-edit-id") {
        return Response.json({ code: 200, msg: "success", data: {
          taskId: "nb3-edit-id",
          state: "success",
          resultJson: JSON.stringify({ resultUrls: ["https://cdn.edit.test/nb3-edit.jpg"] }),
        } });
      }
      if (url.href === "https://cdn.edit.test/nb3-edit.jpg") {
        return new Response(new Uint8Array(edited), { headers: { "Content-Type": "image/jpeg" } });
      }
      return new Response("unexpected provider call", { status: 418 });
    }) as typeof fetch;
    try {
      const source = copySource();
      const result = await client.callTool({
        name: "edit_image_subjects",
        arguments: {
          book_id: bookId,
          notebook_id: source.notebookId,
          source_cell_id: source.sourceCellId,
          artifact_id: source.artifactId,
          object_hash: source.objectHash,
          operation: "edit",
          subject_ids: ["person"],
          prompt: "Make the person yellow",
        },
      });
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
      const parsed = resultJson(result) as { job_id: string; output_artifact_id: string; producer_cell_id: string };
      await waitForJob(parsed.job_id, testBudget(30_000));

      expect(submitted).toHaveLength(1);
      expect(submitted[0]).toMatchObject({
        model: "nano-banana-3",
        input: {
          prompt: expect.stringContaining("Modify only these selected subjects"),
          image_input: ["https://cdn.example.test/upload.png"],
          aspect_ratio: "1:1",
          resolution: "2K",
          background: "auto",
        },
      });
      expect(submitted[0]?.input).not.toHaveProperty("output_format");
      const output = await engine.files.read(parsed.output_artifact_id, "original.png");
      if (!output.ok) throw new Error(output.error.message);
      expect(await sharp(Buffer.from(output.value)).metadata()).toMatchObject({ format: "png", width: 100, height: 100 });
      const provenance = await engine.metadata.artifacts.read<Record<string, unknown>>(parsed.output_artifact_id, "original");
      expect(provenance.ok && provenance.value.model).toBe("nano-banana-3");
      const notebook = engine.notebooks.read(source.notebookId);
      if (!notebook.ok) throw new Error(notebook.error.message);
      expect(notebook.value.cells.find((cell) => cell.id === parsed.producer_cell_id)).toMatchObject({
        provider: "kie",
        model: "nano-banana-3",
        inputs: expect.objectContaining({ state: "completed" }),
      });
    } finally {
      globalThis.fetch = realFetch;
      if (originalKey) process.env.KIE_API_KEY = originalKey;
      else delete process.env.KIE_API_KEY;
    }
  });

  const EXECUTION_REPRESENTATIVE_MODEL_IDS = new Set([
    "machgen:GPT-Image-2.6-Sunburst",
    "machgen:GPT-Image-2",
    "nunchux:gpt-image-2.6-sunburst",
    "nunchux:gemini-nano-banana-3",
    "nunchux:gemini-nano-banana-2.1",
    "google:gemini-nano-banana-3",
    "googleflow:nano-banana-2",
    "openai:gpt-image-2.6-sunburst",
    "wavespeed:openai/gpt-image-2.6-sunburst/edit",
  ]);

  for (const entry of IMAGE_EDIT_MODELS.filter((model) => EXECUTION_REPRESENTATIVE_MODEL_IDS.has(model.id))) {
    it(`runs subject, region replacement and whole-image edits through ${entry.id}`, async () => {
      const restoreKeys = setProviderKeys(CATALOG_EDIT_KEYS, "stub-key");
      const edited = await solidPng(100, 100, { r: 240, g: 200, b: 10 });
      const stub = stubCatalogEditProviders(edited);
      try {
        const source = copySource();
        const replacement = await engine.artifacts.create({ kind: "image", label: "Actor" });
        if (!replacement.ok) throw new Error(replacement.error.message);
        const replacementWrite = await engine.files.write(replacement.value.artifactId, "original.png",
          await solidPng(32, 32, { r: 12, g: 34, b: 56 }));
        if (!replacementWrite.ok) throw new Error(replacementWrite.error.message);
        const edit = async (args: Record<string, unknown>) => {
          const result = await client.callTool({ name: "edit_image_subjects", arguments: {
            book_id: bookId,
            notebook_id: source.notebookId,
            source_cell_id: source.sourceCellId,
            artifact_id: source.artifactId,
            object_hash: source.objectHash,
            model: entry.id,
            ...args,
          } });
          expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
          const parsed = resultJson(result) as { job_id: string; output_artifact_id: string; producer_cell_id: string };
          await waitForJob(parsed.job_id, testBudget(30_000));
          return parsed;
        };
        const runs = [
          { origin: "image_subject_edit", images: 1, run: await edit({ operation: "edit", subject_ids: ["person"], prompt: "Make the person smile" }) },
          { origin: "image_subject_replace", images: 2, run: await edit({ operation: "replace", regions: [{
            box: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 }, replacement_artifact_id: replacement.value.artifactId,
          }] }) },
          { origin: "image_whole_edit", images: 1, run: await edit({ operation: "whole_image", prompt: "Turn the scene to dusk" }) },
        ];
        expect(stub.unexpected).toEqual([]);
        expect(stub.submits).toHaveLength(3);
        const notebook = engine.notebooks.read(source.notebookId);
        if (!notebook.ok) throw new Error(notebook.error.message);
        for (const [index, { origin, images, run }] of runs.entries()) {
          const submitted = stub.submits[index]!.body;
          const googleParts = Array.isArray(submitted.contents)
            ? ((submitted.contents as Array<{ parts?: Array<{ inlineData?: unknown }> }>)[0]?.parts ?? []).filter((part) => part.inlineData)
            : undefined;
          const googleFlowRefs = Object.keys(submitted).filter((key) => /^reference_\d+$/u.test(key));
          const sent = submitted.images ?? submitted.src_image_urls ?? (Array.isArray(submitted.input)
            ? submitted.input.filter((part: { type: string }) => part.type === "image")
            : googleParts ?? (googleFlowRefs.length > 0 ? googleFlowRefs : undefined));
          expect(sent, `${entry.id} ${origin}`).toHaveLength(images);
          const original = await engine.metadata.artifacts.read<Record<string, unknown>>(run.output_artifact_id, "original");
          const expectedTaskId = entry.provider === "openai"
            ? `${entry.catalogModel.slice("openai:".length)}-1795170000`
            : `edit-${index + 1}`;
          expect(original.ok && original.value).toMatchObject({ origin, model: entry.id, kie_task_id: expectedTaskId });
          const payload = await engine.metadata.artifacts.read<Record<string, unknown>>(run.output_artifact_id, "generation-payload");
          expect(payload.ok && payload.value).toMatchObject({ model: entry.id, input: expect.any(Object) });
          expect((await engine.files.read(run.output_artifact_id, "original.png")).ok).toBe(true);
          expect(notebook.value.cells.find((cell) => cell.id === run.producer_cell_id)).toMatchObject({
            provider: entry.provider,
            model: entry.id,
            inputs: expect.objectContaining({ state: "completed" }),
          });
        }
        const inlineProvider = entry.provider === "nunchux" || entry.provider === "openai" || entry.provider === "google";
        expect(stub.uploadCount()).toBe(inlineProvider ? 0 : 4);
      } finally {
        stub.restore();
        restoreKeys();
      }
    });
  }

  it.each(["edit", "remove"] as const)("enqueues a drawn-region %s without analysis or a replacement image", async (operation) => {
    await pauseBookQueueForTests(bookId);
    const originalKey = process.env.KIE_API_KEY;
    process.env.KIE_API_KEY = "test-key";
    try {
      const source = copySource();
      await writeImageSubjectMapRecord(engine, {
        version: IMAGE_SUBJECT_MAP_VERSION,
        artifactId: source.artifactId,
        objectHash: source.objectHash,
        width: source.map.width,
        height: source.map.height,
        jobId: "failed-analysis",
        status: "failed",
        error: "No analysis available",
        failedAt: new Date().toISOString(),
      });
      const regions = [{ x: 0.5, y: 0.1, width: 0.4, height: 0.3 }];
      const result = await client.callTool({
        name: "edit_image_subjects",
        arguments: {
          book_id: bookId,
          notebook_id: source.notebookId,
          source_cell_id: source.sourceCellId,
          artifact_id: source.artifactId,
          object_hash: source.objectHash,
          operation,
          ...(operation === "edit" ? { prompt: "Remove the glass door" } : {}),
          edit_regions: regions,
          model: DEFAULT_IMAGE_EDIT_MODEL_ID,
        },
      });
      expect(result.isError).not.toBe(true);
      const parsed = resultJson(result);
      const job = engine.jobs.queue.list({ type: "generate_image_subject_edit" })
        .find((candidate) => candidate.payload.jobId === parsed.job_id);
      expect(job?.payload).toMatchObject({
        operation,
        editRegions: regions,
        subjectIds: [],
        modelId: DEFAULT_IMAGE_EDIT_MODEL_ID,
      });
      expect(job?.payload).not.toHaveProperty("replacementRefs");
      const notebook = engine.notebooks.read(source.notebookId);
      if (!notebook.ok) throw new Error(notebook.error.message);
      const producer = notebook.value.cells.find((cell) => cell.id === parsed.producer_cell_id);
      expect(producer).toMatchObject({
        provider: "kie",
        model: DEFAULT_IMAGE_EDIT_MODEL_ID,
        inputs: { editRegions: regions, generationMode: `region-${operation}` },
      });
      const preview = await client.callTool({ name: "preview_notebook_generation", arguments: {
        book_id: bookId, notebook_id: source.notebookId, cell_id: parsed.producer_cell_id,
      } });
      expect(preview.isError, JSON.stringify(preview.content)).not.toBe(true);
      expect(resultJson(preview)).toMatchObject({ payload: { input: {
        prompt: expect.stringContaining("0.5000"),
      } } });
      const unchanged = await resolveImageSubjectSource(engine, source.artifactId);
      expect(unchanged.objectHash).toBe(source.objectHash);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(engine.jobs.queue.get(job!.id)?.state).toBe("queued");
    } finally {
      if (originalKey) process.env.KIE_API_KEY = originalKey;
      else delete process.env.KIE_API_KEY;
    }
  });

  it("rejects region boxes outside the image and incompatible operations before enqueueing", async () => {
    const source = copySource();
    const args = {
      book_id: bookId,
      notebook_id: source.notebookId,
      source_cell_id: source.sourceCellId,
      artifact_id: source.artifactId,
      object_hash: source.objectHash,
      prompt: "Change the selected region",
    };
    for (const invalid of [
      { operation: "edit", edit_regions: [{ x: 0.9, y: 0, width: 0.2, height: 0.2 }] },
      { operation: "whole_image", edit_regions: [{ x: 0, y: 0, width: 0.2, height: 0.2 }] },
      { operation: "replace", edit_regions: [{ x: 0, y: 0, width: 0.2, height: 0.2 }] },
    ]) {
      const result = await client.callTool({ name: "edit_image_subjects", arguments: { ...args, ...invalid } });
      expect(result.isError).toBe(true);
    }
    expect(engine.jobs.queue.list({ type: "generate_image_subject_edit" })).toEqual([]);
  });

  it("enqueues a whole-image edit without a subject map", async () => {
    await pauseBookQueueForTests(bookId);
    const originalKey = process.env.KIE_API_KEY;
    process.env.KIE_API_KEY = "test-key";
    try {
      const source = copySource();
      await writeImageSubjectMapRecord(engine, {
        version: IMAGE_SUBJECT_MAP_VERSION,
        artifactId: source.artifactId,
        objectHash: source.objectHash,
        width: source.map.width,
        height: source.map.height,
        jobId: "whole-image-test-job",
        status: "failed",
        error: "superseded for whole-image test",
        failedAt: new Date().toISOString(),
      });

      const result = await client.callTool({
        name: "edit_image_subjects",
        arguments: {
          book_id: bookId,
          notebook_id: source.notebookId,
          source_cell_id: source.sourceCellId,
          artifact_id: source.artifactId,
          object_hash: source.objectHash,
          operation: "whole_image",
          prompt: "Make it look like a snowy night",
        },
      });
      expect(result.isError).not.toBe(true);
      const parsed = resultJson(result) as { job_id: string; producer_cell_id: string };
      const job = engine.jobs.queue.list({ type: "generate_image_subject_edit" })
        .find((candidate) => candidate.payload.jobId === parsed.job_id);
      expect(job?.payload).toMatchObject({
        operation: "whole_image",
        modelId: "nano-banana-3",
        subjectIds: [],
        prompt: "Make it look like a snowy night",
      });
      const notebook = engine.notebooks.read(source.notebookId);
      if (!notebook.ok) throw new Error(notebook.error.message);
      const producer = notebook.value.cells.find((cell) => cell.id === parsed.producer_cell_id);
      expect(producer?.model).toBe("nano-banana-3");
      expect(producer?.inputs?.generationMode).toBe("whole-image");
      const draft = {
        prompt: "Turn the white square into a spider portal",
        provider: "fal", model: "fal-ai/nano-banana-pro/edit",
        operation: "image_to_image", tool: "edit_image_subjects", inputs: producer!.inputs,
      };
      const preview = await client.callTool({ name: "preview_notebook_generation", arguments: {
        book_id: bookId, notebook_id: source.notebookId, cell_id: parsed.producer_cell_id, draft,
      } });
      expect(preview.isError, JSON.stringify(preview.content)).not.toBe(true);
      expect(resultJson(preview)).toMatchObject({ provider: "fal", payload: {
        endpoint_id: "fal-ai/nano-banana-pro/edit", input: { prompt: draft.prompt },
      } });
      const rerun = await runNotebookCell(engine, bookId, source.notebookId, notebook.value,
        { ...producer!, ...draft }, { confirmPaid: true, runId: uuidv7() });
      const rerunJob = engine.jobs.queue.list({ type: "generate_image_subject_edit" })
        .find((candidate) => candidate.payload.imageAssetId === rerun.outputArtifactId);
      expect(rerunJob?.payload).toMatchObject({ operation: "whole_image", managedByNotebook: true,
        sourceArtifactId: source.artifactId, sourceObjectHash: source.objectHash });
      const stale = await client.callTool({ name: "preview_notebook_generation", arguments: {
        book_id: bookId, notebook_id: source.notebookId, cell_id: parsed.producer_cell_id,
        draft: { ...draft, inputs: { ...draft.inputs, sourceObjectHash: "stale" } },
      } });
      expect(stale.isError).toBe(true);
      expect((stale.content as TextContent)[0]!.text).toContain("stale");
    } finally {
      if (originalKey) process.env.KIE_API_KEY = originalKey;
      else delete process.env.KIE_API_KEY;
    }
  });

  it("rejects a whole-image edit without a prompt", async () => {
    const originalKey = process.env.KIE_API_KEY;
    process.env.KIE_API_KEY = "test-key";
    try {
      const source = copySource();
      const result = await client.callTool({
        name: "edit_image_subjects",
        arguments: {
          book_id: bookId,
          notebook_id: source.notebookId,
          source_cell_id: source.sourceCellId,
          artifact_id: source.artifactId,
          object_hash: source.objectHash,
          operation: "whole_image",
        },
      });
      expect(result.isError).toBe(true);
      expect((result.content as TextContent)[0]!.text).toBe(
        "A prompt is required to edit selected subjects",
      );
    } finally {
      if (originalKey) process.env.KIE_API_KEY = originalKey;
      else delete process.env.KIE_API_KEY;
    }
  });

  it("lists the edit catalog and remembers the last used model for the book", async () => {
    await pauseBookQueueForTests(bookId);
    const originalKieKey = process.env.KIE_API_KEY;
    const originalFalKey = process.env.FAL_API_KEY;
    process.env.KIE_API_KEY = "test-key";
    delete process.env.FAL_API_KEY;
    const restoreCatalogKeys = setProviderKeys(CATALOG_EDIT_KEYS, "test-key");
    delete process.env.MACHGEN_API_KEY;
    try {
      const listed = await client.callTool({
        name: "list_image_edit_models",
        arguments: { book_id: bookId },
      });
      expect(listed.isError).not.toBe(true);
      const catalog = resultJson(listed) as {
        models: Array<{
          id: string;
          label: string;
          family: { id: string; title: string };
          provider: string;
          available: boolean;
          max_input_images: number | null;
          frontier: unknown[];
        }>;
        default_model: string;
        last_used_model: string | null;
      };
      expect(catalog.models).toHaveLength(49);
      expect(catalog.models.find((model) => model.id === "flux-3/klein-edit-image")).toMatchObject({
        label: "FLUX 3 Klein Edit", provider: "kie", available: true, max_input_images: 10,
      });
      expect(catalog.models.find((model) => model.id === "bria/fibo-2/edit")).toMatchObject({
        label: "Fibo 2 Edit", provider: "fal", available: false, max_input_images: 4,
      });
      expect(catalog.models[0]).toMatchObject({
        id: "nano-banana-3",
        label: "Nano Banana 3 Edit",
        provider: "kie",
        available: true,
      });
      expect(catalog.default_model).toBe("nano-banana-3");
      expect(catalog.last_used_model).toBeNull();
      expect(catalog.models.filter((model) => model.family.id === "image:nano-banana-2-1")).toEqual([
        expect.objectContaining({ id: "nano-banana-2-1", provider: "kie", available: true }),
        expect.objectContaining({ id: "google/nano-banana-2.1/edit", provider: "fal", available: false }),
        expect.objectContaining({ id: "wavespeed:google/nano-banana-2.1/edit", provider: "wavespeed", available: true, max_input_images: 14 }),
        expect.objectContaining({ id: "machgen:Nano-Banana-2.1", provider: "machgen", available: false, max_input_images: 14 }),
        expect.objectContaining({ id: "nunchux:gemini-nano-banana-2.1", provider: "nunchux", available: true, max_input_images: 14 }),
        expect.objectContaining({ id: "google:gemini-nano-banana-2.1", provider: "google", available: true, max_input_images: 14 }),
        expect.objectContaining({ id: "googleflow:nano-banana-2", provider: "googleflow", available: true, max_input_images: 10 }),
      ]);
      expect(catalog.models[0]).toMatchObject({
        family: { id: "image:nano-banana-3", title: "Nano Banana 3" },
      });
      expect(catalog.models.find((model) => model.id === "nano-banana-2-1")).toMatchObject({
        label: "Nano Banana 2.1 Edit",
        family: { id: "image:nano-banana-2-1", title: "Nano Banana 2.1" },
        frontier: [],
      });
      expect(catalog.models.filter((model) => model.family.id === "image:nano-banana-3").map((model) => [model.id, model.provider, model.frontier])).toEqual([
        ["nano-banana-3", "kie", [expect.objectContaining({ type: "t2i", rank: 4 }), expect.objectContaining({ type: "i2i", rank: 5 })]],
        ["google/nano-banana-3/edit", "fal", [expect.objectContaining({ type: "i2i", rank: 5 })]],
        ["wavespeed:google/nano-banana-3/edit", "wavespeed", [expect.objectContaining({ type: "i2i", rank: 5 })]],
        ["nunchux:gemini-nano-banana-3", "nunchux", [expect.objectContaining({ type: "t2i", rank: 4 }), expect.objectContaining({ type: "i2i", rank: 5 })]],
        ["google:gemini-nano-banana-3", "google", [expect.objectContaining({ type: "t2i", rank: 4 }), expect.objectContaining({ type: "i2i", rank: 5 })]],
      ]);
      expect(catalog.models.find((model) => model.id === "gpt-image-2-6/sunburst-image-to-image")).toMatchObject({
        family: { id: "image:gpt-image-2-6-sunburst" },
        frontier: [expect.objectContaining({ type: "i2i", rank: 2, elo: expect.any(Number) })],
      });
      for (const [family, providers] of [
        ["image:gpt-image-2-6-sunburst", ["kie", "fal", "wavespeed", "machgen", "nunchux", "openai"]],
        ["image:gpt-image-2-6-flare", ["kie", "fal", "wavespeed", "machgen", "nunchux", "openai"]],
        ["image:gpt-image-2-5-flare", ["kie", "wavespeed", "machgen", "nunchux", "openai"]],
        ["image:gpt-image-2-5-sunburst", ["kie", "wavespeed", "machgen", "nunchux", "openai"]],
        ["image:gpt-image-2", ["kie", "fal", "wavespeed", "machgen", "nunchux", "openai"]],
        ["image:nano-banana-pro", ["kie", "fal"]],
        ["image:nano-banana-2", ["fal", "machgen"]],
      ] as const) {
        expect(catalog.models.filter((model) => model.family.id === family).map((model) => model.provider), family)
          .toEqual(providers);
      }
      const falEntry = catalog.models.find((model) => model.id === "fal-ai/nano-banana-2/edit");
      expect(falEntry?.available).toBe(false);
      const qwenEntry = catalog.models.find((model) => model.id === "alibaba/qwen-image-3/edit");
      expect(qwenEntry?.max_input_images).toBe(3);

      const source = copySource();
      const edit = await client.callTool({
        name: "edit_image_subjects",
        arguments: {
          book_id: bookId,
          notebook_id: source.notebookId,
          source_cell_id: source.sourceCellId,
          artifact_id: source.artifactId,
          object_hash: source.objectHash,
          operation: "edit",
          subject_ids: ["person"],
          prompt: "Make the person smile",
          model: "fal-ai/nano-banana-2/edit",
        },
      });
      expect(edit.isError).toBe(true); // no FAL key
      process.env.FAL_API_KEY = "test-key";
      const queued = await client.callTool({
        name: "edit_image_subjects",
        arguments: {
          book_id: bookId,
          notebook_id: source.notebookId,
          source_cell_id: source.sourceCellId,
          artifact_id: source.artifactId,
          object_hash: source.objectHash,
          operation: "edit",
          subject_ids: ["person"],
          prompt: "Make the person smile",
          model: "fal-ai/nano-banana-2/edit",
        },
      });
      expect(queued.isError).not.toBe(true);
      const after = resultJson(await client.callTool({
        name: "list_image_edit_models",
        arguments: { book_id: bookId },
      })) as { last_used_model: string | null };
      expect(after.last_used_model).toBe("fal-ai/nano-banana-2/edit");
    } finally {
      restoreCatalogKeys();
      if (originalKieKey) process.env.KIE_API_KEY = originalKieKey;
      else delete process.env.KIE_API_KEY;
      if (originalFalKey) process.env.FAL_API_KEY = originalFalKey;
      else delete process.env.FAL_API_KEY;
    }
  });
});


describe("image subject request and parsing helpers", () => {

  test("parses Seedream layers and normalizes documented 0-1000 boxes", () => {
    const result = parseSeedreamLayerResult(JSON.stringify({
      layers_data: [
        { url: "https://example.test/base.png", z_index: 0 },
        {
          url: "https://example.test/person.png",
          z_index: 2,
          name: "Person",
          description: "A person",
          bounding_box: { normalized: [100, 200, 500, 800] },
        },
      ],
    }));
    expect(result.baseUrl).toBe("https://example.test/base.png");
    expect(result.layers).toHaveLength(1);
    expect(result.layers[0]).toMatchObject({
      url: "https://example.test/person.png",
      zIndex: 2,
      name: "Person",
      description: "A person",
    });
    expect(result.layers[0]!.normalizedBox?.x).toBeCloseTo(0.1);
    expect(result.layers[0]!.normalizedBox?.y).toBeCloseTo(0.2);
    expect(result.layers[0]!.normalizedBox?.width).toBeCloseTo(0.4);
    expect(result.layers[0]!.normalizedBox?.height).toBeCloseTo(0.6);
    expect(() => parseSeedreamLayerResult(JSON.stringify({
      resultObject: {
        layers_data: [{
          url: "https://example.test/person.png",
          z_index: 1,
          name: "Person",
          bounding_box: { normalized: [100, 200, 500, 800] },
        }],
      },
    }))).toThrow("no identifiable base layer");
  });

  test("preserves zero-based Grok segment indexes for exact edit", () => {
    expect(grokMaskIndex(0)).toBe(0);
    expect(grokMaskIndex(1)).toBe(1);
    expect(grokMaskIndex(-1)).toBeUndefined();
    const segments = parseGrokSegmentMapResult(JSON.stringify({
      resultObject: {
        segments: [
          { index: 0, name: "Person", normalizedBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 } },
          { index: 1, name: "Green object", normalizedBox: { x: 0.6, y: 0.6, width: 0.25, height: 0.2 } },
          { index: 2, name: "Hat", normalizedBox: { x: 0.2, y: 0.05, width: 0.1, height: 0.1 } },
        ],
      },
    }));
    expect(segments.map((segment) => segment.index)).toEqual([0, 1, 2]);
    const subjects = applyGrokSegmentsToSubjects([
      {
        id: "person",
        label: "Person",
        description: "Standing person",
        color: "#ef4444",
        normalizedBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 },
        layerFile: "person.png",
        thumbnailFile: "person.png",
        zIndex: 1,
        exactEdit: false,
      },
      {
        id: "object",
        label: "Green object",
        description: "Object on the right",
        color: "#3b82f6",
        normalizedBox: { x: 0.6, y: 0.6, width: 0.25, height: 0.2 },
        layerFile: "object.png",
        thumbnailFile: "object.png",
        zIndex: 2,
        exactEdit: false,
      },
    ], segments);
    expect(subjects).toEqual([
      expect.objectContaining({ id: "person", exactEdit: true, maskIndex: 0 }),
      expect.objectContaining({ id: "object", exactEdit: true, maskIndex: 1 }),
    ]);
    expect(exactEditMaskIndexes(subjects, ["person", "object"])).toEqual([0, 1]);
    expect(exactEditMaskIndexes(
      subjects.map((subject) => ({ ...subject, exactEdit: true, maskIndex: undefined })),
      ["person"],
    )).toBeNull();
    expect(grokImagineImage2EditRequest("src-task", "Give the cat a bow", [0, 1, 2]).input)
      .toEqual({
        prompt: "Give the cat a bow",
        task_id: "src-task",
        mask_indexs: [0, 1, 2],
      });
    const recorded = grokImagineImage2EditRequest(
      "6c042098e0b5df56c0fc79702b7672ad",
      "Recolor the selected area bright blue.",
      [0],
    );
    expect(recorded).toEqual({
      model: "grok-imagine-image-2-0/segment-edit",
      input: {
        prompt: "Recolor the selected area bright blue.",
        task_id: "6c042098e0b5df56c0fc79702b7672ad",
        mask_indexs: [0],
      },
    });
    expect(MediaGenerationRequestSchema.safeParse(recorded).success).toBe(true);
    expect(GrokImagineImage2ImageEditRequestSchema.safeParse({ ...recorded, model: "grok-imagine-image-2-0/image-edit" }).success)
      .toBe(false);
    expect(() => grokImagineImage2EditRequest("src-task", "no masks", [-1]))
      .toThrow("nonnegative mask indexes");
  });

  test("uses the JPEG layer request and a persisted absolute analysis deadline", () => {
    const startedAt = "2026-08-17T07:00:00.000Z";
    const request = seedreamLayerDecompositionRequest(
      "https://example.test/source.jpg",
      1920,
      1080,
    );
    expect(request.input.output_format).toBe("jpeg");
    expect(imageSubjectAnalysisDeadline(startedAt)).toBe(
      Date.parse(startedAt) + 25 * 60_000,
    );
    expect(subjectAnalysisProviderFailureMessage("Internal Error")).toBe(
      "Subject analysis provider failed: Internal Error. Retry in a moment.",
    );
  });

  test("retries with an element-selection prompt on Seedream too-complex rejections", () => {
    // Exact failMsg observed from Seedream (surfaced via
    // subjectAnalysisProviderFailureMessage) for busy scenes under automatic
    // element detection.
    const providerMessage = subjectAnalysisProviderFailureMessage(
      "The parameter `image` specified in the request are not valid: "
        + "the image content is too complex to decompose into layers.",
      "400",
    );
    expect(SEEDREAM_TOO_COMPLEX_PATTERN.test(providerMessage)).toBe(true);
    expect(SEEDREAM_TOO_COMPLEX_PATTERN.test(
      subjectAnalysisProviderFailureMessage("Internal Error"),
    )).toBe(false);

    const automatic = seedreamLayerDecompositionRequest(
      "https://example.test/source.jpg",
      1920,
      1080,
    );
    expect(automatic.input.prompt).toBeUndefined();
    const constrained = seedreamLayerDecompositionRequest(
      "https://example.test/source.jpg",
      1920,
      1080,
      SEEDREAM_LAYER_FALLBACK_PROMPT,
    );
    expect(constrained.input.prompt).toBe(SEEDREAM_LAYER_FALLBACK_PROMPT);
    expect(constrained.input.size).toBe("2K");
  });

  test("selects an explicit paygate-priced size tier from source dimensions", () => {
    // "auto" has no paygate rate; the request must always carry a priced tier.
    expect(seedreamLayerDecompositionSize(1024, 768)).toBe("1K");
    expect(seedreamLayerDecompositionSize(1280, 1280)).toBe("1K");
    expect(seedreamLayerDecompositionSize(768, 1536)).toBe("1.5K");
    expect(seedreamLayerDecompositionSize(1792, 1024)).toBe("1.5K");
    expect(seedreamLayerDecompositionSize(1920, 1080)).toBe("2K");
    expect(seedreamLayerDecompositionSize(4096, 4096)).toBe("2K");
    expect(seedreamLayerDecompositionRequest(
      "https://example.test/source.jpg",
      640,
      480,
    ).input.size).toBe("1K");
  });

  test("builds a Seedream 5 Pro replacement request with the base image first", () => {
    const request = seedreamRegionReplacementRequest({
      imageUrls: [
        "https://example.test/base.png",
        "https://example.test/actor-a.png",
        "https://example.test/actor-b.png",
      ],
      prompt: regionReplacementPrompt(
        null,
        [
          {
            box: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 },
            replacementArtifactId: "actor-a",
          },
          {
            box: { x: 0.6, y: 0.6, width: 0.25, height: 0.2 },
            replacementArtifactId: "actor-b",
          },
        ],
        [
          { role: "base", artifactId: "base" },
          { role: "replacement", artifactId: "actor-a" },
          { role: "replacement", artifactId: "actor-b" },
        ],
        "Replace the two actors",
      ),
      width: 1920,
      height: 1080,
    });
    expect(request.model).toBe("seedream/5-pro-image-to-image");
    expect(request.input.image_urls).toEqual([
      "https://example.test/base.png",
      "https://example.test/actor-a.png",
      "https://example.test/actor-b.png",
    ]);
    expect(request.input.prompt).toContain("Replace the two actors");
    expect(request.input.prompt).toContain("reference image 2");
    expect(request.input.prompt).toContain("reference image 3");
    expect(request.input.aspect_ratio).toBe("16:9");
  });
});
