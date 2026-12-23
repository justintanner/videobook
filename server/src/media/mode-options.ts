import { modelEntry } from "./catalog.js";
import type { ModeControlConstraint, ModeOptionValue, ModeSpec } from "./types.js";

interface ModeAdjustableControl {
  name: string;
  defaultValue?: ModeOptionValue;
  options?: readonly ModeOptionValue[];
  maximum?: number;
}

function findMode(model: string, mode: unknown): ModeSpec | undefined {
  if (typeof mode !== "string" || !mode) return undefined;
  return modelEntry(model)?.modes?.find((candidate) => candidate.id === mode);
}

function optionValue(value: unknown): ModeOptionValue | undefined {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? value
    : undefined;
}

function applyLimit<T extends ModeAdjustableControl>(control: T, limit: ModeControlConstraint): T {
  let next = control;
  if (limit.options !== undefined && next.options) {
    const allowed = new Set<ModeOptionValue>(limit.options);
    next = { ...next, options: next.options.filter((value) => allowed.has(value)) };
  }
  if (limit.maximum !== undefined) {
    const max = limit.maximum;
    if (next.options && next.options.length > 0) {
      next = { ...next, options: next.options.filter((value) => typeof value !== "number" || value <= max) };
    } else {
      const maximum = next.maximum === undefined ? max : Math.min(next.maximum, max);
      next = { ...next, maximum };
    }
    if (typeof next.defaultValue === "number" && next.defaultValue > max) {
      next = { ...next, defaultValue: max };
    }
  }
  return next;
}

export function fixedModeOptions(model: string, mode: unknown): ModeSpec["fixed"] {
  return findMode(model, mode)?.fixed;
}

export function omittedModeOptions(model: string, mode: unknown): readonly string[] | undefined {
  return findMode(model, mode)?.omit;
}

export function modeDefaultOptions(model: string, mode: unknown): Readonly<Record<string, ModeOptionValue>> | undefined {
  const defaults = findMode(model, mode)?.defaults;
  if (!defaults) return undefined;
  const entries = Object.entries(defaults).flatMap(([name, raw]) => {
    const value = optionValue(raw);
    return value === undefined ? [] : [[name, value] as const];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function controlsForMode<T extends ModeAdjustableControl>(
  model: string,
  mode: unknown,
  controls: readonly T[],
): T[] {
  const spec = findMode(model, mode);
  if (!spec || (!spec.defaults && !spec.controlLimits)) return [...controls];
  return controls.map((control) => {
    const modeDefault = optionValue(spec.defaults?.[control.name]);
    const withDefault = modeDefault === undefined ? control : { ...control, defaultValue: modeDefault };
    const limit = spec.controlLimits?.[control.name];
    return limit ? applyLimit(withDefault, limit) : withDefault;
  });
}
