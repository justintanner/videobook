import type { Engine, NotebookCell, Result } from "videobook-engine";
import { currentCatalogRows } from "./catalog-rows.js";
import type { DiagnosticFields } from "./diagnostics.js";
import { logger } from "./logger.js";

const COMPLETED = "application.cleanups.goals-music.v2";
const RETIRED_COMPONENTS = ["goal-source-evidence", "goal-output-quality"];
const RETIRED_SETTING_PREFIXES = [
  "goal.assembly.", "goal.reference.", "goal.quality.attempt.",
  ...RETIRED_COMPONENTS.map((component) => `analysis.${component}.`),
];

function requireSuccess(result: Result<unknown>): void {
  if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code });
}

function cleanCellInputs(cell: NotebookCell): NotebookCell | undefined {
  if (!cell.inputs) return;
  const inputs = cell.inputs;
  const retired = ["goalId", "goalOrigin", "recoveredFromGoalId"].filter((key) => Object.hasOwn(inputs, key));
  if (inputs.sourceOperation === "goal_finish" || inputs.sourceOperation === "goal_reference") retired.push("sourceOperation");
  if (!retired.length) return;
  const remaining = { ...inputs };
  for (const key of retired) delete remaining[key];
  return { ...cell, inputs: remaining };
}

function pruneAnalysisIndex(engine: Engine, key: string): void {
  const index = engine.settings.get<Record<string, unknown>>(key);
  if (!index || typeof index !== "object" || Array.isArray(index)) return;
  if (!RETIRED_COMPONENTS.some((component) => Object.hasOwn(index, component))) return;
  const kept = { ...index };
  for (const component of RETIRED_COMPONENTS) delete kept[component];
  requireSuccess(Object.keys(kept).length ? engine.settings.set(key, kept) : engine.settings.delete(key));
}

export function markGoalMusicCleanupComplete(engine: Engine): void {
  requireSuccess(engine.settings.set(COMPLETED, true));
}

export async function cleanRetiredGoalAndMusicData(engine: Engine): Promise<void> {
  if (engine.settings.get(COMPLETED) === true) return;
  const { bookId } = engine.book.get();
  for (const key of ["application.goals.v2", "application.goals.v1"]) {
    try {
      requireSuccess(engine.settings.delete(key));
    } catch (cause) {
      throw new Error(`Book ${bookId} could not remove ${key}`, { cause });
    }
  }

  let target: DiagnosticFields = { cleanupKey: "notebooks" };
  try {
    for (const notebook of engine.notebooks.list()) {
      for (const cell of notebook.cells) {
        target = { notebookId: notebook.id, cellId: cell.id };
        if (cell.type === "goal") {
          requireSuccess(await engine.notebooks.removeCell(notebook.id, cell.id));
          continue;
        }
        const cleaned = cleanCellInputs(cell);
        if (cleaned) requireSuccess(await engine.notebooks.updateCell(notebook.id, cleaned));
      }
    }
    target = { cleanupKey: "artifact_metadata" };
    for (const row of currentCatalogRows(engine, "artifact_metadata")) {
      const key = row.to_key;
      if (typeof key !== "string") continue;
      if (key !== "goal-generation-lineage" && !key.startsWith("music.analysis.") && !key.startsWith("music.sections.")) continue;
      target = { cleanupKey: key };
      if (typeof row.to_artifact_id !== "string") throw new Error(`Missing artifact ID for metadata key ${key}`);
      target.artifactId = row.to_artifact_id;
      requireSuccess(await engine.metadata.artifacts.delete(row.to_artifact_id, key));
    }
    target = { cleanupKey: "book_metadata" };
    for (const row of currentCatalogRows(engine, "book_metadata")) {
      const key = row.to_key;
      if (typeof key !== "string" || !key.startsWith("music.rhythm.")) continue;
      target = { cleanupKey: key };
      requireSuccess(await engine.metadata.book.delete(key));
    }
    target = { cleanupKey: "runtime_settings" };
    for (const row of currentCatalogRows(engine, "runtime_settings")) {
      const key = row.to_key;
      if (typeof key !== "string") continue;
      target = { cleanupKey: key };
      if (key === "application.goal.remix-preferences.v1" || RETIRED_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        requireSuccess(engine.settings.delete(key));
      } else if (key.startsWith("analysis.index.")) {
        pruneAnalysisIndex(engine, key);
      }
    }
    target = { cleanupKey: COMPLETED };
    markGoalMusicCleanupComplete(engine);
  } catch (error) {
    logger.error("book-cleanup-failed", { bookId, ...target, error });
  }
}
