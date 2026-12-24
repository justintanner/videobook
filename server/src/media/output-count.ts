import type { OptionSpec, ResolvedModel } from "./types.js";

const COUNT_OPTIONS: ReadonlySet<string> = new Set([
  "count",
  "max_images",
  "n",
  "num_images",
  "num_outputs",
  "num_samples",
  "number_of_songs",
  "series_amount",
]);
const SERIES = "series";
const SERIES_OPTIONS: ReadonlySet<string> = new Set(["mode", "result_type"]);
const ONE_OUTPUT = "Number of outputs. A generation keeps one output, so only 1 is accepted; run the generation again for another.";
const NO_SERIES = "Kind of result. A generation keeps one image, so a series is not accepted.";

export function limitToOneOutput(option: OptionSpec): OptionSpec | null {
  if (COUNT_OPTIONS.has(option.name)) {
    return (option.minimum ?? 0) > 1 ? null : { ...option, maximum: 1, description: ONE_OUTPUT };
  }
  if (!SERIES_OPTIONS.has(option.name) || !option.enumValues.includes(SERIES)) return option;
  return { ...option, enumValues: option.enumValues.filter((value) => value !== SERIES), description: NO_SERIES };
}

function requestedCount(raw: unknown): number | null {
  const count = typeof raw === "number" || typeof raw === "string" ? Number(raw) : Number.NaN;
  return Number.isInteger(count) ? count : null;
}

export function outputCountError(model: ResolvedModel, options: Readonly<Record<string, unknown>> = {}): string | null {
  if (model.entry.operations.includes("layer_image")) {
    return `${model.title} bills every layer it returns, and a generation keeps one output. Nothing was sent. Use analyze_image_subjects: it splits an image into layers and keeps every one.`;
  }
  const names = model.options.map((option) => option.name);
  const series = names.find((name) => SERIES_OPTIONS.has(name) && options[name] === SERIES);
  if (series) {
    return `${model.title} keeps one output per generation, so ${series} ${SERIES} would pay for every image in the set and save one. Nothing was sent. Run the generation once for each image, without ${series}.`;
  }
  for (const name of names.filter((candidate) => COUNT_OPTIONS.has(candidate))) {
    const count = requestedCount(options[name]);
    if (count === null || count <= 1) continue;
    return `${model.title} keeps one output per generation, so ${name} ${count} would pay for ${count} and save one. Nothing was sent. Run the generation ${count} times, each with ${name} 1 or without it.`;
  }
  return null;
}
