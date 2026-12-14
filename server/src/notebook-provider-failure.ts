import type { Engine, NotebookCell, NotebookDocument } from "videobook-engine";
import { parseModelId } from "./media/model-id.js";
import { sanitizeProviderFailureMessage } from "./sanitize-provider-failure.js";

interface NotebookProviderFailureReference {
  notebookId: string;
  cellId: string;
  providerArtifactId: string;
}

const PROVIDER_LABELS: Record<string, string> = {
  alibaba: "Alibaba",
  elevenlabs: "ElevenLabs",
  fal: "Fal",
  flow2api: "Flow2API",
  google: "Google",
  kie: "Kie",
  machgen: "MachGen",
  nunchux: "Nunchux",
  openai: "OpenAI",
  wavespeed: "WaveSpeed",
  workflow: "Workflow",
  xai: "xAI",
};

function providerCell(
  engine: Engine,
  reference: NotebookProviderFailureReference,
): NotebookCell | null {
  const notebook = engine.notebooks.read(reference.notebookId);
  if (!notebook.ok) return null;
  return notebook.value.cells.find((cell) => cell.id === reference.cellId) ?? null;
}

function providerLabel(cell: NotebookCell | null): string {
  const key = cell?.provider?.trim() || parseModelId(cell?.model ?? "")?.provider;
  if (!key) return "Provider";
  return PROVIDER_LABELS[key.toLowerCase()]
    ?? key.replaceAll("_", " ").replace(/^./, (character) => character.toUpperCase());
}

export function notebookProviderFailureMessage(
  engine: Engine,
  reference: NotebookProviderFailureReference,
): string {
  const fallback = `Provider output ${reference.providerArtifactId} failed`;
  const failure = engine.jobs.failures.read(reference.providerArtifactId);
  if (!failure.ok || !failure.value) return fallback;
  const message = sanitizeProviderFailureMessage(failure.value.message);
  const failCode = failure.value.failCode
    ? sanitizeProviderFailureMessage(failure.value.failCode).slice(0, 120)
    : "";
  if (!message && !failCode) return fallback;
  if (failCode === "content_policy_violation" && message) return message;
  const technical = message || failCode;
  const detail = failCode && !technical.toLowerCase().includes(failCode.toLowerCase())
    ? `${technical} (${failCode})`
    : technical;
  const prefix = `${providerLabel(providerCell(engine, reference))} failed: ${detail}`;
  return prefix;
}

export function hydrateNotebookProviderFailures(
  engine: Engine,
  document: NotebookDocument,
): NotebookDocument {
  const execution = document.execution ?? {};
  let changed = false;
  const hydrated = Object.fromEntries(Object.entries(execution).map(([cellId, state]) => {
    const providerArtifactId = state.providerArtifactId;
    if (
      state.status !== "error"
      || !providerArtifactId
      || state.error !== `Provider output ${providerArtifactId} failed`
    ) {
      return [cellId, state];
    }
    const error = notebookProviderFailureMessage(engine, {
      notebookId: document.id,
      cellId,
      providerArtifactId,
    });
    if (error === state.error) return [cellId, state];
    changed = true;
    return [cellId, { ...state, error }];
  }));
  return changed ? { ...document, execution: hydrated } : document;
}
