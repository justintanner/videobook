import { mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "@dolthub/doltlite";
import { createEngine, type Engine, type NotebookCell, type NotebookEdge, type Result } from "videobook-engine";
import { expect, it, onTestFinished } from "vitest";
import { BookManager } from "../../server/src/book-manager.js";
import { configureLoggerForTests, resetLoggerForTests } from "../../server/src/logger.js";
import { testBudget } from "../../server/src/test-budget.js";

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

async function unmarkedBook() {
  const libraryDir = await mkdtemp(join(tmpdir(), "unmarked-book-"));
  const staged = join(libraryDir, ".seed");
  const seed = createEngine({ rootDir: staged, initialBookName: "old-book" });
  const books = new BookManager({ libraryDir });
  onTestFinished(async () => {
    seed.close();
    await books.close();
    await rm(libraryDir, { recursive: true, force: true, maxRetries: 3 });
  });
  await seed.ready;
  const bookId = seed.book.get().bookId;
  const root = join(libraryDir, bookId);
  async function stage() {
    seed.close();
    await rename(staged, root);
  }
  return { seed, books, bookId, root, stage };
}

it("opens an unmarked plain book and changes only its cleanup flag", async () => {
  const { seed, books, bookId, stage } = await unmarkedBook();
  const marker = "application.cleanups.goals-music.v2";
  expect(seed.settings.get(marker)).toBeNull();
  expect(seed.settings.get("application.goals.v1")).toBeNull();
  const notebook = value(await seed.notebooks.create("Ordinary notebook"));
  const cell = seed.notebooks.createCell({ type: "prompt", prompt: "Keep my notes", slot: { row: 1, column: 0 } });
  value(await seed.notebooks.insertCell(notebook.id, cell));
  const artifactId = value(await seed.artifacts.create("image")).artifactId;
  value(await seed.metadata.artifacts.write(artifactId, "description", { note: "saved" }));
  value(await seed.metadata.book.write("book.notes", ["ordinary"]));
  value(seed.settings.set("application.preferences", { enabled: false }));
  const notebooks = seed.notebooks.list();
  const head = seed.head;
  await stage();

  const { engine } = value(await books.ensure(bookId));
  expect(engine.settings.get(marker)).toBe(true);
  expect(engine.head).toBe(head);
  expect(engine.notebooks.list()).toEqual(notebooks);
  expect(value(await engine.metadata.artifacts.read(artifactId, "description"))).toEqual({ note: "saved" });
  expect(value(await engine.metadata.book.read("book.notes"))).toEqual(["ordinary"]);
  expect(engine.settings.get("application.preferences")).toEqual({ enabled: false });
}, testBudget(60_000));

async function seedOutputs(engine: Engine) {
  const notebook = value(await engine.notebooks.create("Current goal"));
  const goal = engine.notebooks.createCell({ type: "goal", slot: { row: 0, column: 0 } });
  const goalId = goal.id;
  goal.inputs = { goalId, revision: 1 };
  const origin = { version: 1, goalId, stage: "videos", index: 0, revision: 1, fingerprint: "take",
    basePrompt: "Bus stop", frameArtifactId: null, source: null };
  value(engine.settings.set("application.goals.v2", { [goalId]: {
    goalId, planVersion: 5, bookId: engine.book.get().bookId, notebookId: notebook.id, cellId: goal.id,
    stage: "videos", stages: {}, status: "completed", clipIds: [], requestId: goalId, chainId: null,
    planningJobId: null, trackId: null, assembly: null, dismissedAt: null, error: null,
    createdAt: notebook.createdAt, updatedAt: notebook.createdAt,
  } }));
  const cells = [goal];
  const outputs = [];
  for (const [index, sourceOperation] of ["goal_reference", "remove_video_graphics", "goal_finish"].entries()) {
    const kind = index === 0 ? "image" : "video";
    const artifact = value(await engine.artifacts.create(kind));
    const artifactId = artifact.artifactId;
    const filename = kind === "image" ? "original.png" : "original.mp4";
    const bytes = Buffer.from(`media-${artifactId}`);
    value(await engine.files.write(artifactId, filename, bytes));
    value(await engine.metadata.artifacts.write(artifactId, "goal-generation-lineage", { version: 1, origin, references: [] }));
    value(await engine.metadata.artifacts.write(artifactId, "goal-generation-lineage.other", { keep: index }));
    const keptInputs = { sourceArtifactId: artifactId, state: "completed",
      ...(sourceOperation === "remove_video_graphics" ? { sourceOperation } : {}) };
    const cell = engine.notebooks.createCell({ type: kind, outputArtifactId: artifactId, slot: { row: index + 2, column: 1 },
      inputs: { ...keptInputs, goalId, goalOrigin: origin, recoveredFromGoalId: goalId, sourceOperation } });
    cells.push(cell);
    outputs.push({ cell: { ...cell, inputs: keptInputs }, artifactId, filename, bytes, index });
  }
  const characterEdge = engine.notebooks.createEdge({ source: cells[1]!.id, target: goal.id, targetInput: "character" });
  const keptEdge = engine.notebooks.createEdge({ source: cells[2]!.id, target: cells[3]!.id, targetInput: "source" });
  value(await engine.notebooks.write({ ...notebook, cells, edges: [characterEdge, keptEdge] }));
  return { notebookId: notebook.id, outputs, keptEdge };
}

it.each([false, true])("cleans retired data once and preserves media, wires and slots (previous v1 cleanup: %s)", async (previouslyCleaned) => {
  const { seed, books, bookId, stage } = await unmarkedBook();
  if (previouslyCleaned) value(seed.settings.set("application.cleanups.goals-music.v1", true));
  const legacy = value(await seed.notebooks.create("Legacy"));
  const raw = await readFile(new URL("./fixtures/retired-goal-v1.json", import.meta.url), "utf8");
  const fixture = JSON.parse(raw) as {
    bookId: string; notebookId: string; artifacts: { kind: string; artifactId: string; label: string }[];
  };
  let mapped = raw.replaceAll(fixture.bookId, bookId).replaceAll(fixture.notebookId, legacy.id);
  for (const artifact of fixture.artifacts) {
    const { artifactId } = value(await seed.artifacts.create(artifact.kind, artifact.label));
    mapped = mapped.replaceAll(artifact.artifactId, artifactId);
  }
  const saved = JSON.parse(mapped) as {
    cells: NotebookCell[]; edges: NotebookEdge[]; store: string; goalId: string; record: unknown;
    chainRuns: Record<string, unknown>;
  };
  value(await seed.notebooks.write({ ...legacy, cells: saved.cells, edges: saved.edges }));
  value(seed.settings.set(saved.store, { [saved.goalId]: saved.record }));
  value(seed.settings.set("application.chain-runs.v1", { runs: saved.chainRuns, requestIndex: {} }));
  const before = value(seed.notebooks.read(legacy.id));
  const goalIds = new Set(before.cells.filter((cell) => cell.type === "goal").map((cell) => cell.id));
  expect(goalIds.size).toBeGreaterThan(0);
  const { notebookId, outputs, keptEdge } = await seedOutputs(seed);
  const retiredSettings = ["application.goal.remix-preferences.v1", "goal.assembly.first", "goal.assembly.orphan",
    "goal.reference.first", "goal.reference.orphan", "goal.quality.attempt.first", "goal.quality.attempt.orphan",
    "analysis.goal-source-evidence.unindexed", "analysis.goal-output-quality.unindexed"];
  const keptSettings = ["application.goal.remix-preferences.v10", "goal.assembly", "goal.reference2.first", "goal.quality.attempted.first",
    "analysis.goal-source-evidence", "analysis.goal-output-quality2.first", "analysis.indexed.first"];
  for (const key of [...retiredSettings, ...keptSettings]) value(seed.settings.set(key, { key }));
  const mixedIndex = `analysis.index.${outputs[0]!.artifactId}`;
  const goalOnlyIndex = `analysis.index.${outputs[1]!.artifactId}`;
  const ordinaryEntries = {
    captions: [{ key: "shared", at: 123, sourceHash: "source", extra: true }],
    "goal-output-quality-v2": [{ key: "other", at: 42 }],
    extension: { revision: 1 },
  };
  const quality = { "goal-output-quality": [{ key: "quality", at: 7 }] };
  value(seed.settings.set(mixedIndex, { ...ordinaryEntries, ...quality }));
  value(seed.settings.set(goalOnlyIndex, { ...quality, "goal-source-evidence": [{ key: "source", at: 5 }] }));
  const provenanceFiles = ["goal-reference.json", "goal-assembly.json", "goal-finish.json"];
  for (const output of outputs) {
    value(await seed.files.write(output.artifactId, provenanceFiles[output.index]!, output.bytes));
  }
  const audio = value(await seed.artifacts.create("audio")).artifactId;
  for (const key of ["music.analysis.old", "music.analysis.current", "music.sections.old", "music.sections.current", "music.analysis"]) {
    value(await seed.metadata.artifacts.write(audio, key, key));
  }
  value(await seed.metadata.waveforms.write(audio, [0.2, 0.6]));
  const waveform = value(await seed.metadata.waveforms.read(audio));
  const rhythmKey = `music.rhythm.${seed.sequences.getPrimary().sequenceId}`;
  value(await seed.metadata.book.write(rhythmKey, { snap: true }));
  value(await seed.metadata.book.write("music.rhythm.retired-sequence", { snap: true }));
  value(await seed.metadata.book.write("music.rhythm", { keep: true }));
  await stage();

  await books.prepare();
  expect(books.openCount()).toBe(0);
  const [opened, concurrent] = await Promise.all([books.ensure(bookId), books.ensure(bookId)]);
  const { engine } = value(opened);
  expect(value(concurrent).engine).toBe(engine);
  expect(engine.settings.get("application.goals.v1")).toBeNull();
  expect(engine.settings.get("application.goals.v2")).toBeNull();
  for (const key of retiredSettings) expect(engine.settings.get(key)).toBeNull();
  expect(engine.settings.get(mixedIndex)).toEqual(ordinaryEntries);
  expect(engine.settings.get(goalOnlyIndex)).toBeNull();
  for (const key of keptSettings) expect(engine.settings.get(key)).toEqual({ key });
  expect(engine.settings.get("application.cleanups.goals-music.v2")).toBe(true);

  const cleaned = value(engine.notebooks.read(legacy.id));
  expect(cleaned.cells).toEqual(before.cells.filter((cell) => !goalIds.has(cell.id)));
  expect(cleaned.edges).toEqual(before.edges.filter((edge) => !goalIds.has(edge.source) && !goalIds.has(edge.target)));
  const current = value(engine.notebooks.read(notebookId));
  expect(current.edges).toEqual([keptEdge]);
  expect(current.cells).toHaveLength(outputs.length);
  for (const output of outputs) {
    const surviving = current.cells.find((cell) => cell.id === output.cell.id);
    expect(surviving).toMatchObject(output.cell);
    expect(surviving?.inputs).toEqual(output.cell.inputs);
    expect(value(await engine.files.read(output.artifactId, output.filename))).toEqual(output.bytes);
    expect(value(await engine.files.read(output.artifactId, provenanceFiles[output.index]!))).toEqual(output.bytes);
    expect((await engine.metadata.artifacts.read(output.artifactId, "goal-generation-lineage")).ok).toBe(false);
    expect(value(await engine.metadata.artifacts.read(output.artifactId, "goal-generation-lineage.other"))).toEqual({ keep: output.index });
  }
  for (const key of ["music.analysis.old", "music.analysis.current", "music.sections.old", "music.sections.current"]) {
    expect((await engine.metadata.artifacts.read(audio, key)).ok).toBe(false);
  }
  expect(value(await engine.metadata.artifacts.read(audio, "music.analysis"))).toBe("music.analysis");
  expect(value(await engine.metadata.waveforms.read(audio))).toEqual(waveform);
  expect((await engine.metadata.book.read(rhythmKey)).ok).toBe(false);
  expect((await engine.metadata.book.read("music.rhythm.retired-sequence")).ok).toBe(false);
  expect(value(await engine.metadata.book.read("music.rhythm"))).toEqual({ keep: true });

  value(await engine.metadata.book.write(rhythmKey, { writtenAfterCleanup: true }));
  const head = engine.head;
  await books.close();
  const reopened = value(await books.ensure(bookId)).engine;
  expect(reopened.head).toBe(head);
  expect(value(await reopened.metadata.book.read(rhythmKey))).toEqual({ writtenAfterCleanup: true });
  expect(reopened.settings.get("application.cleanups.goals-music.v2")).toBe(true);
  expect(value(reopened.notebooks.read(notebookId))).toEqual(current);
}, testBudget(60_000));

function editCatalog(root: string, sql: string): void {
  const db = new DatabaseSync(join(root, "data", "videobook.db"));
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

it.each(["application.goals.v2", "application.goals.v1"])("keeps the book closed when %s cannot be deleted", async (key) => {
  const { seed, books, bookId, root, stage } = await unmarkedBook();
  const notebook = value(await seed.notebooks.create("Goal notebook"));
  const cell = seed.notebooks.createCell({ type: "goal", slot: { row: 0, column: 0 } });
  value(await seed.notebooks.insertCell(notebook.id, cell));
  const before = value(seed.notebooks.read(notebook.id));
  value(seed.settings.set("application.goals.v1", {}));
  value(seed.settings.set("application.goals.v2", {}));
  value(seed.settings.set("application.goal.remix-preferences.v1", { keepUntilRetry: true }));
  await stage();
  editCatalog(root, `CREATE TRIGGER refuse_store BEFORE DELETE ON runtime_settings
    WHEN OLD.key = '${key}' BEGIN SELECT RAISE(ABORT, 'store deletion refused'); END;`);

  const opened = await books.ensure(bookId);
  expect(opened).toMatchObject({ ok: false, error: { code: "IO_ERROR", message: expect.stringContaining(`Book ${bookId} could not remove ${key}`) } });
  expect(books.openCount()).toBe(0);
  const stored = createEngine({ rootDir: root });
  try {
    await stored.ready;
    expect(stored.settings.get(key)).toEqual({});
    expect(stored.settings.get("application.cleanups.goals-music.v2")).toBeNull();
    expect(stored.settings.get("application.goal.remix-preferences.v1")).toEqual({ keepUntilRetry: true });
    expect(value(stored.notebooks.read(notebook.id))).toEqual(before);
  } finally {
    stored.close();
  }
  editCatalog(root, "DROP TRIGGER refuse_store");
  const { engine } = value(await books.ensure(bookId));
  expect(engine.settings.get("application.cleanups.goals-music.v2")).toBe(true);
  expect(value(engine.notebooks.read(notebook.id)).cells).toEqual([]);
}, testBudget(60_000));

it("opens after a refused cell deletion and retries on reopen", async () => {
  const { seed, books, bookId, root, stage } = await unmarkedBook();
  const notebook = value(await seed.notebooks.create("Running automation"));
  const cell = seed.notebooks.createCell({ type: "goal", slot: { row: 0, column: 0 } });
  value(await seed.notebooks.insertCell(notebook.id, cell));
  const before = value(seed.notebooks.read(notebook.id));
  const goal = { goalId: cell.id, bookId, notebookId: notebook.id, cellId: cell.id, automation: { status: "running" } };
  value(seed.settings.set("application.goals.v2", { [cell.id]: goal }));
  value(seed.settings.set("application.goals.v1", {}));
  await stage();
  editCatalog(root, "CREATE TRIGGER refuse_cell BEFORE DELETE ON cells BEGIN SELECT RAISE(ABORT, 'cell deletion refused'); END;");

  const errors: string[] = [];
  configureLoggerForTests({ sink: { ...console, error: (line) => errors.push(String(line)) } });
  onTestFinished(resetLoggerForTests);
  const { engine } = value(await books.ensure(bookId));
  const prefix = "[book-cleanup-failed] ";
  const failures = errors.filter((line) => line.startsWith(prefix)).map((line) => JSON.parse(line.slice(prefix.length)));
  expect(failures).toEqual([expect.objectContaining({ bookId, cellId: cell.id, notebookId: notebook.id })]);
  expect(engine.settings.get("application.goals.v2")).toBeNull();
  expect(engine.settings.get("application.goals.v1")).toBeNull();
  expect(engine.settings.get("application.cleanups.goals-music.v2")).toBeNull();
  expect(value(engine.notebooks.read(notebook.id))).toEqual(before);
  expect(engine.jobs.queue.list()).toEqual([]);
  await books.close();

  editCatalog(root, "DROP TRIGGER refuse_cell");
  const reopened = value(await books.ensure(bookId)).engine;
  expect(value(reopened.notebooks.read(notebook.id)).cells).toEqual([]);
  expect(reopened.settings.get("application.cleanups.goals-music.v2")).toBe(true);
}, testBudget(60_000));
