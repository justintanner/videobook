import { generationModeInputTarget, type GenerationInputKind as InputKind } from "./generation-input-targets.js";
import type { InputLimit } from "./media/types.js";

interface ModeInput {
  kind: InputKind;
  target: string;
}

interface InputSlot {
  field: string;
  kind: InputKind;
  targets: string[];
  min: number;
  max: number | null;
}

interface InputMode {
  id: string;
  slots: InputSlot[];
  requiredGroups: string[][];
  limits?: readonly InputLimit[];
}

interface InputIssue {
  summary: string;
  message: string;
  unsupported?: boolean;
}

function unmetRequirement(mode: InputMode, counts: ReadonlyMap<string, number>): InputIssue | null {
  const limit = (mode.limits ?? []).find((candidate) => candidate.kind === "requires"
    && (counts.get(candidate.role) ?? 0) > 0
    && (counts.get(candidate.requires) ?? 0) === 0);
  return limit ? { summary: limit.message, message: `${limit.message}. Add it or change the type.` } : null;
}

function modeInputs(mode: InputMode, inputs: readonly ModeInput[]): ModeInput[] {
  const normalized = inputs.map((input) => ({
    ...input,
    target: generationModeInputTarget(mode.id, input.kind, input.target),
  }));
  if (mode.id !== "i2v" || mode.slots.some((slot) => slot.targets.includes("image"))) {
    return normalized;
  }
  const available = mode.slots.flatMap((slot) => slot.targets)
    .filter((target) => target === "first_frame" || target === "last_frame")
    .filter((target) => !inputs.some((input) => input.target === target));
  let index = 0;
  return normalized.map((input) => {
    if (input.kind !== "image" || input.target !== "image") return input;
    const target = available[index++];
    return target ? { ...input, target } : input;
  });
}

function inputLabel(target: string): string {
  if (target.startsWith("slot:")) return target.slice(5).replaceAll("_", " ");
  if (target === "replace_audio") return "replacement audio";
  if (target === "first_frame") return "first frame";
  if (target === "last_frame") return "last frame";
  if (target === "loop") return "loop frame";
  if (target === "keyframe") return "keyframe";
  return `${target} reference`;
}

function modeInputIssue(mode: InputMode, inputs: readonly ModeInput[], mapping: "notebook" | "exact"): InputIssue | null {
  const name = mode.id === "default" || mode.id === "text" ? "this model" : mode.id.toUpperCase();
  const subject = name === "this model" ? "This model" : name;
  const counts = new Map(mode.slots.map((slot) => [slot.field, 0]));
  const sorted = (mapping === "notebook" ? modeInputs(mode, inputs) : [...inputs]).sort((left, right) =>
    Number(right.target !== right.kind) - Number(left.target !== left.kind));
  for (const input of sorted) {
    const matching = mode.slots.filter((slot) =>
      slot.kind === input.kind && slot.targets.includes(input.target));
    if (matching.length === 0) {
      return {
        summary: `unsupported ${inputLabel(input.target)}`,
        message: `${subject} does not accept ${inputLabel(input.target)} inputs. Change the type or remove that input.`,
        unsupported: true,
      };
    }
    const available = matching.filter((slot) =>
      slot.max === null || (counts.get(slot.field) ?? 0) < slot.max)
      .sort((left, right) => {
        const leftRequired = Number((counts.get(left.field) ?? 0) < left.min);
        const rightRequired = Number((counts.get(right.field) ?? 0) < right.min);
        return rightRequired - leftRequired || left.targets.length - right.targets.length;
      });
    const slot = available[0];
    if (!slot) {
      const maximum = matching.reduce((total, candidate) => total + (candidate.max ?? 0), 0);
      return {
        summary: `at most ${maximum} ${inputLabel(input.target)}${maximum === 1 ? "" : "s"}`,
        message: `${subject} accepts at most ${maximum} ${inputLabel(input.target)} input${maximum === 1 ? "" : "s"}. Remove an input or change the model.`,
      };
    }
    counts.set(slot.field, (counts.get(slot.field) ?? 0) + 1);
  }
  const missing = mode.slots.find((slot) => (counts.get(slot.field) ?? 0) < slot.min);
  if (missing) {
    const label = inputLabel(missing.targets[0] ?? missing.kind);
    return {
      summary: `needs ${missing.min} ${label}${missing.min === 1 ? "" : "s"}`,
      message: `Add at least ${missing.min} ${label} input${missing.min === 1 ? "" : "s"} for ${name}.`,
    };
  }
  const requirement = unmetRequirement(mode, counts);
  if (requirement) return requirement;
  const group = mode.requiredGroups.find((fields) =>
    !fields.some((field) => (counts.get(field) ?? 0) > 0));
  if (!group) return null;
  const labels = [...new Set(mode.slots.filter((slot) => group.includes(slot.field))
    .flatMap((slot) => slot.targets).map(inputLabel))];
  return {
    summary: `needs ${labels.join(" or ")}`,
    message: `Add at least one ${labels.join(" or ")} input for ${name}.`,
  };
}

export function generationModeInputError(mode: InputMode, inputs: readonly ModeInput[]): string | null {
  return modeInputIssue(mode, inputs, "notebook")?.message ?? null;
}

export function generationInputMismatch(
  modes: readonly InputMode[],
  inputs: readonly ModeInput[],
  mapping: "notebook" | "exact" = "notebook",
): string | null {
  if (!modes.length) return "unsupported generation type";
  const issues: InputIssue[] = [];
  for (const mode of modes) {
    const issue = modeInputIssue(mode, inputs, mapping);
    if (!issue) return null;
    issues.push(issue);
  }
  const requirement = issues.find((issue) => !issue.unsupported);
  if (requirement) return requirement.summary;
  const first = issues[0]!.summary;
  return issues.every((issue) => issue.summary === first) ? first : "unsupported combination of inputs";
}
