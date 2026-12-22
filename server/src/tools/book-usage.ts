import type { Engine, UsageEntry } from "videobook-engine";
import { z } from "zod";
import type { ToolDef } from "./tool-def.js";
import { usageModelMeta, type UsageModelMeta } from "../apicity-rates.js";
import { settleFinishedUsage, usageIncomplete } from "../provider-usage.js";

const SCOPE_CALLS = 200;

function scopeCalls(engine: Engine, matches: (entry: UsageEntry) => boolean): UsageEntry[] {
  return engine.usage.recent(SCOPE_CALLS).filter(matches).reverse();
}

function cellScope(engine: Engine, cellId: string) {
  const rollup = engine.usage.rollup({ cellId });
  return { totals: rollup.totals, runs: rollup.runs, calls: scopeCalls(engine, (entry) => entry.cellId === cellId) };
}

function runScope(engine: Engine, runId: string) {
  return { totals: engine.usage.rollup({ runId }).totals, calls: scopeCalls(engine, (entry) => entry.runId === runId) };
}

export function notBilledCallsByJob(engine: Engine): Map<string, UsageEntry[]> {
  const calls = new Map<string, UsageEntry[]>();
  for (const entry of engine.usage.recent(SCOPE_CALLS).reverse()) {
    if (!entry.jobId || entry.basis !== "free" || entry.status !== "failed") continue;
    calls.set(entry.jobId, [...(calls.get(entry.jobId) ?? []), entry]);
  }
  return calls;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function scopeArgs(value: unknown): { cellId?: string; runId?: string } {
  const scope = value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
  const cellId = text(scope.cell_id);
  const runId = text(scope.run_id);
  return { ...(cellId ? { cellId } : {}), ...(runId ? { runId } : {}) };
}

function usageModels(
  items: ReadonlyArray<{ provider: string; model: string }>,
): Record<string, UsageModelMeta> {
  const models: Record<string, UsageModelMeta> = {};
  for (const item of items) {
    const key = `${item.provider}:${item.model}`;
    if (!Object.hasOwn(models, key)) {
      models[key] = usageModelMeta(item.provider, item.model);
    }
  }
  return models;
}

export function bookUsageDef(engine: Engine): ToolDef {
  return {
    name: "get_book_usage",
    description: "Read recorded provider tokens and USD cost for this book, with estimated and unavailable prices, activity/model breakdowns, the latest 20 requests, and totals that set quoted estimates against actuals. Pass scope.cell_id or scope.run_id to add that notebook cell's or run's totals and its calls among the latest 200; a cell scope also lists its totals per run. Tracking starts when usage recording is enabled for this book.",
    schema: {
      book_id: z.string().uuid(),
      scope: z.object({
        cell_id: z.string().min(1).max(500).optional().describe("Notebook cell whose cost totals and calls to add"),
        run_id: z.string().min(1).max(500).optional().describe("Notebook run whose cost totals and calls to add"),
      }).optional().describe("Notebook cell or run to add cost totals and calls for"),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: async (args) => {
      await settleFinishedUsage(engine);
      const { cellId, runId } = scopeArgs(args.scope);
      const summary = engine.usage.summary();
      const recent = engine.usage.recent();
      const cell = cellId ? { id: cellId, ...cellScope(engine, cellId) } : undefined;
      const run = runId ? { id: runId, ...runScope(engine, runId) } : undefined;
      const models = usageModels([
        ...summary.groups,
        ...recent,
        ...(cell?.calls ?? []),
        ...(run?.calls ?? []),
      ]);
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            ...summary,
            rollup: engine.usage.rollup().totals,
            recent,
            models,
            incomplete: usageIncomplete(engine),
            ...(cell ? { cell } : {}),
            ...(run ? { run } : {}),
          }),
        }],
      };
    },
  };
}
