import { analysisRoute } from "./chat-models.js";
import { buildAnalysisResponses } from "./language-responses.js";
import type { Engine, NotebookDocument } from "videobook-engine";
import { getChainRun, type ChainRunRecord } from "./chain-executor.js";
import {
  notebookGroupFacts,
  parseNotebookGroupHeaders,
  storedNotebookGroupHeaders,
  type NotebookGroupActor,
  type NotebookGroupFact,
  type NotebookGroupHeaders,
} from "./notebook-group-facts.js";
import {
  firstResponseText,
  intelligenceRequest,
  type ResponsesFn,
} from "./openai-intelligence.js";

export type NotebookGroupHeaderOutcome =
  | { status: "written"; count: number }
  | { status: "skipped"; reason: string }
  | { status: "failed"; reason: string };

const SETTINGS_PREFIX = "notebook.group-headers.";
const HEADER_TIMEOUT_MS = 90_000;
const CHAIN_RUN_ID = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):[A-Za-z][\w-]*$/u;

const HEADER_INSTRUCTIONS = [
  "You label the steps on a video notebook board so a reader sees what happened, when and why.",
  "Each step is one generator cell with its inputs and takes, listed in the order it first ran.",
  "For every step write two short English phrases.",
  "what: what the step did, past tense, two to four words, sentence case, no model names, no cell addresses, no trailing period. Examples: \"Swapped him in\", \"Rebuilt the opening\".",
  "why: why the step was run, three to seven words, lowercase first letter, no trailing period. Examples: \"the quickest test\", \"to open like the original\".",
  "Use the prompt, the inputs and the steps before it. An input with takeOf continues the step at that address.",
  "Return every step id exactly once.",
].join("\n");

const HEADER_SCHEMA = {
  type: "object",
  properties: {
    headers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          what: { type: "string" },
          why: { type: "string" },
        },
        required: ["id", "what", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["headers"],
  additionalProperties: false,
};

function settingsKey(notebookId: string): string {
  return `${SETTINGS_PREFIX}${notebookId}`;
}

export function readNotebookGroupHeaders(engine: Engine, notebookId: string): NotebookGroupHeaders {
  return storedNotebookGroupHeaders(engine.settings.get<unknown>(settingsKey(notebookId)));
}

export function saveNotebookGroupHeaders(
  engine: Engine,
  notebookId: string,
  headers: NotebookGroupHeaders,
): void {
  const saved = engine.settings.set(settingsKey(notebookId), { version: 1, headers });
  if (!saved.ok) throw new Error(saved.error.message);
}

export async function writeNotebookGroupHeaders(
  facts: readonly NotebookGroupFact[],
  responses: ResponsesFn,
): Promise<NotebookGroupHeaders> {
  if (facts.length === 0) return {};
  const response = await responses(intelligenceRequest({
    instructions: HEADER_INSTRUCTIONS,
    input: [{ role: "user", content: JSON.stringify({ steps: facts }) }],
    text: {
      format: {
        type: "json_schema",
        name: "notebook_group_headers",
        schema: HEADER_SCHEMA,
        strict: true,
      },
    },
    max_output_tokens: 4096,
  }, { reasoningEffort: "low" }));
  return parseNotebookGroupHeaders(firstResponseText(response), facts);
}

function chainActor(run: ChainRunRecord): NotebookGroupActor | null {
  if (run.requestId?.startsWith("goal")) return "automation";
  const approvals = run.steps.flatMap((step) => step.approval ? [step.approval.actor] : []);
  if (approvals.some((actor) => actor === "chat" || actor === "voice")) return "astra";
  return approvals.includes("api") ? "automation" : null;
}

function chainTakeActors(engine: Engine, document: NotebookDocument): Map<string, NotebookGroupActor> {
  const byChain = new Map<string, NotebookGroupActor | null>();
  const actors = new Map<string, NotebookGroupActor>();
  for (const [cellId, execution] of Object.entries(document.execution ?? {})) {
    const chainId = execution.runId?.match(CHAIN_RUN_ID)?.[1];
    if (!chainId) continue;
    if (!byChain.has(chainId)) {
      const run = getChainRun(engine, chainId);
      byChain.set(chainId, run ? chainActor(run) : null);
    }
    const actor = byChain.get(chainId);
    if (actor) actors.set(cellId, actor);
  }
  return actors;
}

function withActors(headers: NotebookGroupHeaders, facts: readonly NotebookGroupFact[]): NotebookGroupHeaders {
  return Object.fromEntries(facts.flatMap((fact) => {
    const header = { ...headers[fact.id], ...(fact.ranBy ? { who: fact.ranBy } : {}) };
    return Object.keys(header).length > 0 ? [[fact.id, header]] : [];
  }));
}

export async function groupNotebookHeaders(
  engine: Engine,
  document: NotebookDocument,
  apiKey: string | null,
): Promise<NotebookGroupHeaderOutcome> {
  const facts = notebookGroupFacts(document, chainTakeActors(engine, document));
  const previous = readNotebookGroupHeaders(engine, document.id);
  if (facts.length === 0) {
    saveNotebookGroupHeaders(engine, document.id, {});
    return { status: "written", count: 0 };
  }
  if (!apiKey) {
    saveNotebookGroupHeaders(engine, document.id, withActors(previous, facts));
    return { status: "skipped", reason: `${analysisRoute().credential} is not set` };
  }
  try {
    const headers = await writeNotebookGroupHeaders(
      facts,
      buildAnalysisResponses(apiKey, { timeout: HEADER_TIMEOUT_MS }),
    );
    saveNotebookGroupHeaders(engine, document.id, withActors(headers, facts));
    return { status: "written", count: Object.keys(headers).length };
  } catch (cause) {
    saveNotebookGroupHeaders(engine, document.id, withActors(previous, facts));
    return { status: "failed", reason: cause instanceof Error ? cause.message : String(cause) };
  }
}
