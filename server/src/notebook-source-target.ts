import type { NotebookCell, NotebookDocument } from "videobook-engine";
import { resolveNotebookCellArtifactId } from "videobook-engine";

export type NotebookSourceTarget = {
  notebookId: string;
  sourceCellId: string;
  sourceCellLabel?: string;
};

export function findNotebookSourceCell(
  document: NotebookDocument,
  artifactId: string,
  preferredCellId?: string,
): NotebookCell | null {
  if (preferredCellId) {
    const preferred = document.cells.find((cell) => cell.id === preferredCellId);
    if (preferred && preferred.outputArtifactId === artifactId) return preferred;
  }
  const direct = document.cells.find((cell) => cell.outputArtifactId === artifactId);
  if (direct) return direct;
  if (preferredCellId) {
    const preferred = document.cells.find((cell) =>
      cell.id === preferredCellId && resolveNotebookCellArtifactId(document, cell) === artifactId);
    if (preferred) return preferred;
  }
  return document.cells.find((cell) => resolveNotebookCellArtifactId(document, cell) === artifactId) ?? null;
}

export function resolveNotebookSourceTarget(
  documents: readonly NotebookDocument[],
  artifactId: string,
  options: { activeNotebookId?: string; preferredCellId?: string } = {},
): NotebookSourceTarget | "missing" | "ambiguous" {
  const matches = documents.flatMap((document) => {
    const source = findNotebookSourceCell(document, artifactId, options.preferredCellId);
    return source ? [{ notebookId: document.id, sourceCellId: source.id, sourceCellLabel: source.label }] : [];
  });
  const active = matches.find((match) => match.notebookId === options.activeNotebookId);
  if (active) return active;
  if (matches.length > 1) return "ambiguous";
  return matches[0] ?? "missing";
}
