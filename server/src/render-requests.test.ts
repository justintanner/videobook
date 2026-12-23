import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine } from "videobook-engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeEngineForTest, createEngineForTest } from "./engine.js";
import { renderResultPlace } from "./render-requests.js";

function value<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe("renderResultPlace", () => {
  let tempDir: string;
  let engine: Engine;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videobook-render-place-"));
    engine = createEngineForTest(tempDir);
  });

  afterAll(async () => {
    closeEngineForTest(tempDir, engine);
    await rm(tempDir, { recursive: true, force: true });
  });

  it("names the notebook and the cell the render will land in, when it already has one", async () => {
    const notebook = value(await engine.notebooks.create("Renders"));
    const copy = engine.notebooks.createCell({ type: "video", slot: { row: 0, column: 1 }, inputs: { language: "fr" } });
    value(await engine.notebooks.write({ ...notebook, cells: [copy] }));
    const target = { notebookId: notebook.id };
    expect(renderResultPlace(engine, target, "source-1", (cell) => cell.inputs?.language === "fr"))
      .toEqual({ sourceArtifactId: "source-1", notebookId: notebook.id, cellId: copy.id });
    expect(renderResultPlace(engine, target, "source-1", (cell) => cell.inputs?.language === "de"))
      .toEqual({ sourceArtifactId: "source-1", notebookId: notebook.id });
  });

  it("keeps only the source when no notebook takes the result", () => {
    expect(renderResultPlace(engine, { notebookId: null, placementWarning: "none" }, "source-1", () => true))
      .toEqual({ sourceArtifactId: "source-1" });
  });
});
