import type { Engine } from "videobook-engine";
import { notebookGridTag } from "videobook-engine/notebook-grid";
import {
  notebookDocumentsEqual,
  relayoutNotebookDocument,
} from "../notebook-relayout.js";
import { withNotebookMutation } from "../notebook-mutations.js";
import { groupNotebookHeaders } from "../notebook-group-headers.js";
import { getApiKey } from "../api-key.js";
import { registerJobHandler, resolveBookEngine } from "../queue.js";

export type RelayoutNotebookOp = "arrange" | "group";

interface RelayoutNotebookPayload {
  type: "relayout_notebook";
  bookId: string;
  notebookId: string;
  expectedRevision?: string;
  op?: RelayoutNotebookOp;
}

export async function executeRelayoutNotebook(
  engine: Engine,
  payload: RelayoutNotebookPayload,
  apiKey: string | null = getApiKey("OPENAI_API_KEY"),
) {
  const arranged = await withNotebookMutation(payload.notebookId, async () => {
    if (payload.expectedRevision && payload.expectedRevision !== engine.head) {
      throw new Error(`Stale notebook revision: expected ${payload.expectedRevision}`);
    }
    return await relayoutNotebook(engine, payload);
  });
  if (payload.op !== "group") return arranged;
  const document = engine.notebooks.read(payload.notebookId);
  if (!document.ok) throw new Error(document.error.message);
  return { ...arranged, headers: await groupNotebookHeaders(engine, document.value, apiKey) };
}

async function relayoutNotebook(
  engine: Engine,
  payload: RelayoutNotebookPayload,
) {
  const before = engine.notebooks.read(payload.notebookId);
  if (!before.ok) throw new Error(before.error.message);
  const next = relayoutNotebookDocument(engine, before.value);
  if (notebookDocumentsEqual(before.value, next)) {
    return {
      changed: false,
      notebook_id: payload.notebookId,
      cell_count: next.cells.length,
      edge_count: next.edges.length,
      revision: engine.head,
      cells: next.cells.map((cell) => ({
        id: cell.id,
        type: cell.type,
        address: notebookGridTag(cell.slot),
        slot: cell.slot,
        output_artifact_id: cell.outputArtifactId ?? null,
      })),
    };
  }
  const write = await engine.notebooks.write(next, {
    operation: "relayout_notebook",
    details: { notebookId: payload.notebookId },
  });
  if (!write.ok) throw new Error(write.error.message);
  const after = engine.notebooks.read(payload.notebookId);
  if (!after.ok) throw new Error(after.error.message);
  return {
    changed: true,
    notebook_id: payload.notebookId,
    cell_count: after.value.cells.length,
    edge_count: after.value.edges.length,
    revision: write.value.hash,
    cells: after.value.cells.map((cell) => ({
      id: cell.id,
      type: cell.type,
      address: notebookGridTag(cell.slot),
      slot: cell.slot,
      output_artifact_id: cell.outputArtifactId ?? null,
    })),
  };
}

export function registerRelayoutNotebookJob(_fs: Engine): void {
  registerJobHandler("relayout_notebook", async (payload) => {
    const notebookId = typeof payload.notebookId === "string"
      ? payload.notebookId
      : "";
    const bookId = typeof payload.bookId === "string" ? payload.bookId : "";
    if (!notebookId) throw new Error("relayout_notebook requires notebookId");
    if (!bookId) throw new Error("relayout_notebook requires bookId");
    const engine = await resolveBookEngine(bookId);
    return executeRelayoutNotebook(engine, {
      type: "relayout_notebook",
      bookId,
      notebookId,
      ...(typeof payload.expectedRevision === "string"
        ? { expectedRevision: payload.expectedRevision }
        : {}),
      ...(payload.op === "group" ? { op: "group" as const } : {}),
    });
  });
}
