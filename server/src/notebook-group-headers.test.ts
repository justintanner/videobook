import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Engine, NotebookDocument } from "videobook-engine";
import type { ChainRunRecord } from "./chain-executor.js";
import { closeEngineForTest, createEngineForTest } from "./engine.js";
import { executeRelayoutNotebook } from "./jobs/relayout-notebook.js";
import { notebookGroupFacts, parseNotebookGroupHeaders, uuidv7Time } from "./notebook-group-facts.js";
import {
  groupNotebookHeaders,
  readNotebookGroupHeaders,
  saveNotebookGroupHeaders,
} from "./notebook-group-headers.js";

function chainRun(chainId: string, requestId: string | null, approvedBy: "chat" | null): ChainRunRecord {
  return {
    kind: "chain-run",
    chainId,
    bookId: "01a200f0-0dae-766e-b7d7-0d840a1fc3bc",
    notebookId: null,
    requestId,
    fingerprint: chainId,
    status: "completed",
    steps: approvedBy ? [approvedStep(approvedBy)] : [],
    createdAt: "2026-11-22T05:10:00.000Z",
    updatedAt: "2026-11-22T05:12:00.000Z",
    error: null,
    autoApply: false,
    effect: "generation",
    awaitingStepId: null,
  };
}

function approvedStep(actor: "chat"): ChainRunRecord["steps"][number] {
  return {
    id: "clip1",
    tool: "generate_video",
    params: {},
    status: "completed",
    outputs: null,
    error: null,
    childJobIds: [],
    pins: [],
    autoApply: false,
    effect: "generation",
    requiresApproval: true,
    approval: { approvedAt: "2026-11-22T05:11:00.000Z", actor, estimateUsd: null, estimateUnavailable: true },
    review: null,
  };
}

describe("notebook group headers", () => {
  let root: string;
  let engine: Engine;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-group-headers-"));
    engine = createEngineForTest(root);
  });

  afterEach(async () => {
    closeEngineForTest(root, engine);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  async function storyNotebook(): Promise<NotebookDocument> {
    const created = await engine.notebooks.create("Remake");
    if (!created.ok) throw new Error(created.error.message);
    const man = engine.notebooks.createCell({ type: "image", slot: { row: 0, column: 0 } });
    const trim = engine.notebooks.createCell({ type: "video", slot: { row: 0, column: 1 } });
    const swap = engine.notebooks.createCell({
      type: "generate_video",
      slot: { row: 1, column: 0 },
      prompt: "exactly same as @video1 but replace woman with @image1.",
      model: "seedance-2.5",
    });
    const take = engine.notebooks.createCell({ type: "video", slot: { row: 1, column: 1 }, inputs: { producerCellId: swap.id } });
    const lone = engine.notebooks.createCell({ type: "generate_image", slot: { row: 2, column: 0 } });
    const document: NotebookDocument = {
      ...created.value,
      cells: [man, trim, swap, take, lone],
      edges: [
        engine.notebooks.createEdge({ source: trim.id, target: swap.id, targetInput: "reference-video" }),
        engine.notebooks.createEdge({ source: man.id, target: swap.id, targetInput: "reference-image" }),
        engine.notebooks.createEdge({ source: swap.id, target: take.id, targetInput: "media" }),
      ],
    };
    const written = await engine.notebooks.write(document);
    if (!written.ok) throw new Error(written.error.message);
    const read = engine.notebooks.read(document.id);
    if (!read.ok) throw new Error(read.error.message);
    return read.value;
  }

  it("describes each generator group from its prompt, inputs, takes and first run", async () => {
    const document = await storyNotebook();
    const swap = document.cells.find((cell) => cell.type === "generate_video")!;
    const take = document.cells.find((cell) => cell.inputs?.producerCellId === swap.id)!;
    const facts = notebookGroupFacts(document);

    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      id: swap.id,
      address: "@b1",
      type: "generate_video",
      model: "seedance-2.5",
      prompt: "exactly same as @video1 but replace woman with @image1",
      takes: 1,
      ranBy: null,
      firstRunAt: new Date(uuidv7Time(take.id)!).toISOString(),
    });
    expect(facts[0]?.inputs.map((input) => input.address).sort()).toEqual(["@a1", "@a2"]);
    expect(facts[0]?.inputs.every((input) => input.takeOf === null)).toBe(true);
  });

  it("keeps only headers for known groups and trims what the model wrote", async () => {
    const document = await storyNotebook();
    const facts = notebookGroupFacts(document);
    const id = facts[0]!.id;
    const headers = parseNotebookGroupHeaders(JSON.stringify({
      headers: [
        { id, what: "Swapped him in.", why: `the quickest test ${"of the whole idea ".repeat(6)}` },
        { id: "unknown", what: "Made something", why: "for no reason" },
        { id, what: "", why: "missing what" },
      ],
    }), facts);

    expect(Object.keys(headers)).toEqual([id]);
    const header = headers[id];
    expect(header).toBeDefined();
    if (!header) {
      throw new Error("Expected parsed group header");
    }
    expect(header.what).toBe("Swapped him in");
    expect(header.why).toBeDefined();
    if (header.why === undefined) {
      throw new Error("Expected parsed group header to define why");
    }
    expect(header.why.length).toBeLessThanOrEqual(64);
    expect(header.why.endsWith("…")).toBe(true);
  });

  it("saves the headers per notebook in the book settings", async () => {
    const document = await storyNotebook();
    expect(readNotebookGroupHeaders(engine, document.id)).toEqual({});

    saveNotebookGroupHeaders(engine, document.id, { [document.cells[2]!.id]: { what: "Swapped him in", why: "the quickest test" } });
    expect(readNotebookGroupHeaders(engine, document.id)).toEqual({
      [document.cells[2]!.id]: { what: "Swapped him in", why: "the quickest test" },
    });
    expect(readNotebookGroupHeaders(engine, "another-notebook")).toEqual({});
  });

  it("skips the model call and keeps old headers of the groups still on the board when no OpenAI key is set", async () => {
    const document = await storyNotebook();
    const swap = document.cells.find((cell) => cell.type === "generate_video")!;
    saveNotebookGroupHeaders(engine, document.id, {
      [swap.id]: { what: "Kept", why: "from before" },
      deleted: { what: "Gone", why: "its generator was deleted" },
    });

    expect(await groupNotebookHeaders(engine, document, null)).toEqual({
      status: "skipped",
      reason: "OPENAI_API_KEY is not set",
    });
    expect(readNotebookGroupHeaders(engine, document.id)).toEqual({ [swap.id]: { what: "Kept", why: "from before" } });
  });

  it("names who ran a step from the chain that made its take", async () => {
    const created = await engine.notebooks.create("Chains");
    if (!created.ok) throw new Error(created.error.message);
    const goalChain = "01a201a9-ca08-734f-90ec-a2ac43770de6";
    const chatChain = "01a201b0-3dbd-7581-bcfe-c142bf6b5ebd";
    const place = engine.notebooks.createCell({ type: "generate_image", slot: { row: 0, column: 0 } });
    const placed = engine.notebooks.createCell({ type: "image", slot: { row: 0, column: 1 }, inputs: { producerCellId: place.id } });
    const animate = engine.notebooks.createCell({ type: "generate_video", slot: { row: 1, column: 0 } });
    const animated = engine.notebooks.createCell({ type: "video", slot: { row: 1, column: 1 }, inputs: { producerCellId: animate.id } });
    const runs: Record<string, ChainRunRecord> = {
      [goalChain]: chainRun(goalChain, "goal:01a200f0-d9fa-7772-bd8e-566b114c284a:replacement:0:8:approve:0", null),
      [chatChain]: chainRun(chatChain, null, "chat"),
    };
    const stored = engine.settings.set("application.chain-runs.v1", { runs, requestIndex: {} });
    if (!stored.ok) throw new Error(stored.error.message);
    const written = await engine.notebooks.write({
      ...created.value,
      cells: [place, placed, animate, animated],
      edges: [
        engine.notebooks.createEdge({ source: place.id, target: placed.id, targetInput: "media" }),
        engine.notebooks.createEdge({ source: animate.id, target: animated.id, targetInput: "media" }),
      ],
      execution: {
        [placed.id]: { status: "completed", runId: `${goalChain}:replacement`, tool: "generate_image" },
        [animated.id]: { status: "completed", runId: `${chatChain}:clip1`, tool: "generate_video" },
      },
    });
    if (!written.ok) throw new Error(written.error.message);
    const document = engine.notebooks.read(created.value.id);
    if (!document.ok) throw new Error(document.error.message);

    await groupNotebookHeaders(engine, document.value, null);
    expect(readNotebookGroupHeaders(engine, created.value.id)).toEqual({
      [place.id]: { who: "automation" },
      [animate.id]: { who: "chat" },
    });
    saveNotebookGroupHeaders(engine, created.value.id, {
      [animate.id]: { who: "astra" as unknown as "chat", what: "Legacy", why: "saved before chat rename" },
    });
    expect(readNotebookGroupHeaders(engine, created.value.id)).toEqual({
      [animate.id]: { who: "chat", what: "Legacy", why: "saved before chat rename" },
    });
  });

  it("clears the headers of a notebook with no generator groups without calling the model", async () => {
    const created = await engine.notebooks.create("Empty");
    if (!created.ok) throw new Error(created.error.message);
    saveNotebookGroupHeaders(engine, created.value.id, { stale: { what: "Stale", why: "from an old board" } });

    expect(await groupNotebookHeaders(engine, created.value, null)).toEqual({ status: "written", count: 0 });
    expect(readNotebookGroupHeaders(engine, created.value.id)).toEqual({});
  });

  it("arranges the board and reports the header outcome when Group runs", async () => {
    const document = await storyNotebook();
    const payload = { type: "relayout_notebook" as const, bookId: engine.book.get().bookId, notebookId: document.id };

    const grouped = await executeRelayoutNotebook(engine, { ...payload, op: "group" }, null);
    expect(grouped).toMatchObject({
      notebook_id: document.id,
      headers: { status: "skipped", reason: "OPENAI_API_KEY is not set" },
    });
    const arranged = await executeRelayoutNotebook(engine, payload, null);
    expect(arranged).not.toHaveProperty("headers");
    expect(arranged.changed).toBe(false);
  });
});
