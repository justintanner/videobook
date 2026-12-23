import { modelEntry } from "./catalog.js";
import type { ModeSpec } from "./types.js";

export function fixedModeOptions(model: string, mode: unknown): ModeSpec["fixed"] {
  return modelEntry(model)?.modes?.find((candidate) => candidate.id === mode)?.fixed;
}
