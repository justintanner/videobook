import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NotebookDocument } from "videobook-engine";
import { scopedBookEngine, withBookContext } from "../../server/src/book-context.js";
import { BookManager } from "../../server/src/book-manager.js";
import { MODEL_ENTRIES } from "../../server/src/media/catalog.js";
import { estimateGeneration } from "../../server/src/media/cost.js";
import { resolveModel, UnknownModelError } from "../../server/src/media/descriptor.js";
import { listModels, modelListing } from "../../server/src/media/listing.js";
import { buildWireRequest } from "../../server/src/media/request.js";
import { listNotebookActions } from "../../server/src/notebook-action-catalog.js";
import { videobookDomainDefs } from "../../server/src/tools/videobook-domain.js";
import type { ToolDef } from "../../server/src/tools/tool-def.js";
import { asNotebook } from "../../src/videobook/workspace-responses";

const RETIRED: ReadonlyArray<{ id: string; title: string; replacement: string; message: string }> = [
  {
    id: "kie:veo3",
    title: "Veo 3 (Kie)",
    replacement: "kie:veo3_lite",
    message: "Kie retired Veo 3 (Kie) on 2026-12-09; Veo 3.1 Lite (Kie) replaces it: use kie:veo3_lite.",
  },
  {
    id: "kie:veo3_fast",
    title: "Veo 3 Fast (Kie)",
    replacement: "kie:veo3_lite",
    message: "Kie retired Veo 3 Fast (Kie) on 2026-12-09; Veo 3.1 Lite (Kie) replaces it: use kie:veo3_lite.",
  },
];

const REMOVED_GOOGLE_FLOW = ["googleflow:omni-flash-1.2", "googleflow:omni-flash", "googleflow:nano-banana-2"] as const;

type Invoke = (name: string, args: Record<string, unknown>) => Promise<unknown>;

function resultJson(result: Awaited<ReturnType<ToolDef["handler"]>>): unknown {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]!.text) as unknown;
}

function videoCell(column: number, model: string): Record<string, unknown> {
  return {
    type: "generate_video",
    slot: { row: 0, column },
    prompt: "a lighthouse at dusk",
    provider: model.split(":")[0],
    model,
    operation: "text_to_video",
    tool: "generate_video",
  };
}

describe("retired generation models", () => {
  it("keeps the two retired ids in the catalog but out of every offer, and offers each replacement", () => {
    const offered = new Set(listModels().map((model) => model.id));
    const actions = new Set(listNotebookActions().map((action) => action.model));
    expect(MODEL_ENTRIES.filter((entry) => entry.retired).map((entry) => entry.id).sort()).toEqual(RETIRED.map(({ id }) => id).sort());
    for (const { id, title, replacement } of RETIRED) {
      expect(offered.has(id), id).toBe(false);
      expect(actions.has(id), id).toBe(false);
      expect(offered.has(replacement), replacement).toBe(true);
      expect(actions.has(replacement), replacement).toBe(true);
      expect(modelListing(resolveModel(id))).toMatchObject({ id, title, hidden: true });
      expect(listModels({ includeHidden: true }).some((model) => model.id === id), id).toBe(true);
    }
  });

  it.each(RETIRED.map((row) => [row.id, row] as const))("refuses a new %s request and its estimate with the retirement message", async (_id, { id, message }) => {
    const model = resolveModel(id);
    expect(model.retired).toBe(message);
    for (const mode of model.modes) {
      const call = { prompt: "a lighthouse at dusk", mode: mode.id };
      expect(buildWireRequest(model, call), mode.id).toEqual({ ok: false, error: message });
      expect(await estimateGeneration(model, call), mode.id).toEqual({ ok: false, error: message });
    }
  });

  it("drops every Google Flow model from the catalog and refuses one as an unknown model", () => {
    expect(MODEL_ENTRIES.filter((entry) => entry.id.startsWith("googleflow:"))).toEqual([]);
    expect(listModels({ includeHidden: true }).filter((model) => model.id.startsWith("googleflow:"))).toEqual([]);
    for (const id of REMOVED_GOOGLE_FLOW) expect(() => resolveModel(id), id).toThrow(UnknownModelError);
  });

  describe("a stored book", () => {
    let rootDir: string;
    let books: BookManager;
    let bookId: string;

    async function open(): Promise<Invoke> {
      const byName = new Map(videobookDomainDefs(scopedBookEngine, books).map((def) => [def.name, def]));
      const managed = books.get(bookId);
      if (!managed.ok) throw new Error(managed.error.message);
      return async (name, args) => resultJson(await withBookContext(
        { bookId, engine: managed.value.engine },
        () => byName.get(name)!.handler({ book_id: bookId, ...args }),
      ));
    }

    beforeEach(async () => {
      rootDir = await mkdtemp(join(tmpdir(), "videobook-retired-"));
      books = new BookManager({ libraryDir: join(rootDir, "books"), objectPrefix: "test-objects" });
      await books.ready();
      const byName = new Map(videobookDomainDefs(scopedBookEngine, books).map((def) => [def.name, def]));
      bookId = (resultJson(await byName.get("create_book")!.handler({ name: "retired" })) as { bookId: string }).bookId;
    });

    afterEach(async () => {
      await books.close();
      await rm(rootDir, { recursive: true, force: true, maxRetries: 3 });
    });

    it("that names a retired model still loads after a restart and shows each cell with its model", async () => {
      const before = await open();
      const notebooks = await before("list_notebooks", {}) as Array<{ id: string }>;
      const notebookId = notebooks[0]!.id;
      const created: Array<{ id: string }> = [];
      for (const [column, { id }] of RETIRED.entries()) {
        created.push(await before("create_notebook_cell", { notebook_id: notebookId, cell: videoCell(column, id) }) as { id: string });
      }
      await books.close();

      books = new BookManager({ libraryDir: join(rootDir, "books"), objectPrefix: "test-objects" });
      await books.ready();
      const after = await open();
      const document = await after("get_notebook", { notebook_id: notebookId }) as NotebookDocument;
      const notebook = asNotebook(document);
      expect(notebook).not.toBeNull();
      for (const [index, { id }] of RETIRED.entries()) {
        const cell = document.cells.find((candidate) => candidate.id === created[index]!.id);
        expect(cell, id).toMatchObject({ model: id, prompt: "a lighthouse at dusk" });
      }
    });

    it("that names a removed Google Flow model still loads after a restart and shows each cell with its model", async () => {
      const before = await open();
      const notebooks = await before("list_notebooks", {}) as Array<{ id: string }>;
      const notebookId = notebooks[0]!.id;
      const created: Array<{ id: string }> = [];
      for (const [column, id] of REMOVED_GOOGLE_FLOW.entries()) {
        created.push(await before("create_notebook_cell", { notebook_id: notebookId, cell: videoCell(column, id) }) as { id: string });
      }
      await books.close();

      books = new BookManager({ libraryDir: join(rootDir, "books"), objectPrefix: "test-objects" });
      await books.ready();
      const after = await open();
      const document = await after("get_notebook", { notebook_id: notebookId }) as NotebookDocument;
      expect(asNotebook(document)).not.toBeNull();
      for (const [index, id] of REMOVED_GOOGLE_FLOW.entries()) {
        const cell = document.cells.find((candidate) => candidate.id === created[index]!.id);
        expect(cell, id).toMatchObject({ model: id, prompt: "a lighthouse at dusk" });
      }
    });
  });
});
