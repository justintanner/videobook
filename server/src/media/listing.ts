import { modelFrontierRankings, type ModelFrontierRanking } from "./frontier.js";
import { providerEnvKey } from "./adapters/index.js";
import { isProviderAvailable } from "./flow2api-config.js";
import { MODEL_ENTRIES } from "./catalog.js";
import { resolveEntry } from "./descriptor.js";
import { modelFamily, type ModelFamily } from "./model-family.js";
import { registerDiagnosticName } from "../diagnostics.js";
import { logger } from "../logger.js";
import type { InputLimit, ItemParamSpec, Media, ModelEntry, ModeSpec, Operation, OptionSpec, ResolvedModel, SlotField, SlotSpec } from "./types.js";

export interface ModelListing {
  id: string;
  title: string;
  family: ModelFamily;
  variant?: string;
  provider: string;
  media: Media;
  operations: readonly Operation[];
  description?: string;
  prompt: { field: string; required: boolean } | null;
  refs: Array<Pick<SlotSpec, "role" | "min" | "max">>;
  inputs: Array<Pick<SlotSpec, "role" | "kind" | "label" | "min" | "max"> & {
    fields: Array<Pick<SlotField, "path" | "label" | "max">>;
    itemParams: readonly ItemParamSpec[];
  }>;
  limits: readonly InputLimit[];
  modes: ModeSpec[];
  options: OptionSpec[];
  hidden: boolean;
  available: boolean;
  frontier: readonly ModelFrontierRanking[];
}

export interface ListingFilter {
  media?: Media;
  operation?: Operation;
  includeHidden?: boolean;
}

export function modelIsHidden(entry: ModelEntry): boolean {
  return entry.retired !== undefined || (entry.hidden === true && modelFrontierRankings(entry.id).length === 0);
}

export function modelListing(model: ResolvedModel): ModelListing {
  return {
    id: model.id,
    title: model.title,
    ...modelFamily(model),
    provider: model.provider,
    media: model.media,
    operations: model.entry.operations,
    ...(model.entry.description ? { description: model.entry.description } : {}),
    prompt: model.promptField ? { field: model.promptField, required: model.promptRequired } : null,
    refs: model.slots.map(({ role, min, max }) => ({ role, min, max })),
    inputs: model.slots.map(({ role, kind, label, fields, min, max, itemParams }) => ({
      role,
      kind,
      label,
      fields: fields.map(({ path, label: fieldLabel, max: fieldMax }) => ({ path, label: fieldLabel, max: fieldMax })),
      min,
      max,
      itemParams,
    })),
    limits: model.entry.inputLimits ?? [],
    modes: model.modes,
    options: model.options,
    hidden: modelIsHidden(model.entry),
    available: isProviderAvailable(model.provider, providerEnvKey(model)),
    frontier: modelFrontierRankings(model.id),
  };
}

for (const entry of MODEL_ENTRIES) registerDiagnosticName("model", entry.id);

const unresolvableReported = new Set<string>();

function reportUnresolvable(entry: ModelEntry, error: unknown): void {
  if (unresolvableReported.has(entry.id)) return;
  unresolvableReported.add(entry.id);
  logger.warn("model-unresolvable", { model: entry.id, error });
}

function resolveOrSkip(entry: ModelEntry): ResolvedModel[] {
  try {
    return [resolveEntry(entry)];
  } catch (error) {
    reportUnresolvable(entry, error);
    return [];
  }
}

export function resolvableModels(entries: readonly ModelEntry[]): ResolvedModel[] {
  return entries.flatMap(resolveOrSkip);
}

export function listModels(filter: ListingFilter = {}): ResolvedModel[] {
  return resolvableModels(MODEL_ENTRIES
    .filter((entry) => filter.includeHidden || !modelIsHidden(entry))
    .filter((entry) => !filter.media || entry.media === filter.media)
    .filter((entry) => !filter.operation || entry.operations.includes(filter.operation)));
}
