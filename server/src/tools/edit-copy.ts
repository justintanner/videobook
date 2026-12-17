import type { Engine } from "videobook-engine";
import { duplicateAssetDef } from "./duplicate-asset.js";

export type EditOutput = "in_place" | "new";

export type EditCopy = {
  assetId: string;
  sourceAssetId: string;
  notebookId: string | null;
  cellId: string | null;
  address: string | null;
};

type EditCopyRequest = {
  assetId: string;
  bookId: string;
  name?: string;
  suffix: string;
};

type DuplicateAnswer = {
  new_asset_id?: string;
  cell_id?: string;
  address?: string | null;
};

function notebookHolding(engine: Engine, assetId: string): string | null {
  const notebook = engine.notebooks.list().find((document) => document.cells.some((cell) => cell.outputArtifactId === assetId));
  return notebook?.id ?? null;
}

function copyName(engine: Engine, request: EditCopyRequest): string | null {
  if (request.name) return request.name;
  const source = engine.artifacts.get(request.assetId);
  return source.ok && source.value.label ? `${source.value.label} ${request.suffix}` : null;
}

export async function copyForEdit(engine: Engine, request: EditCopyRequest): Promise<EditCopy> {
  const notebookId = notebookHolding(engine, request.assetId);
  const name = copyName(engine, request);
  const duplicated = await duplicateAssetDef(engine).handler({
    asset_id: request.assetId,
    book_id: request.bookId,
    ...(name ? { new_name: name } : {}),
    ...(notebookId ? { notebook_id: notebookId } : {}),
  });
  const text = duplicated.content[0]?.text ?? "";
  if (duplicated.isError) throw new Error(`The copy could not be made: ${text}`);
  const answer = JSON.parse(text) as DuplicateAnswer;
  if (!answer.new_asset_id) throw new Error("The copy could not be made: no asset id came back");
  return {
    assetId: answer.new_asset_id,
    sourceAssetId: request.assetId,
    notebookId: answer.cell_id ? notebookId : null,
    cellId: answer.cell_id ?? null,
    address: answer.address ?? null,
  };
}

export async function discardEditCopy(engine: Engine, copy: EditCopy): Promise<void> {
  if (copy.notebookId && copy.cellId) await engine.notebooks.removeCell(copy.notebookId, copy.cellId);
  await engine.artifacts.delete(copy.assetId, { deleteOwnedMedia: true });
}

export function editCopyFields(copy: EditCopy | null): Record<string, unknown> {
  if (!copy) return {};
  return {
    output: "new",
    source_asset_id: copy.sourceAssetId,
    ...(copy.cellId ? { cell_id: copy.cellId, address: copy.address } : {}),
  };
}
