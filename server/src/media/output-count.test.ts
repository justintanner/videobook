import { describe, expect, it } from "vitest";
import { listNotebookActions } from "../notebook-action-catalog.js";
import { controlsForModel } from "../notebook-generation-controls.js";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration } from "./cost.js";
import { resolveEntry, resolveModel } from "./descriptor.js";
import { enumValues, numberBounds, schemaTypes, toJsonSchema, type JsonSchema } from "./json-schema.js";
import { listModels } from "./listing.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";
import type { MediaRefs, ResolvedModel } from "./types.js";

const COUNT_NAME = /^(?:n|count|batch|samples|variations|candidates)$|^num_|^number_of_|_count$|outputs|samples|batch|variation|candidate|max_images|series_amount|songs/u;
const COUNT_TEXT = /\bnumber of (?:[\w-]+ ){0,3}(?:images|videos|outputs|songs|samples|variations|tracks|clips|generations)\b|\b(?:images|videos|songs|tracks) to (?:generate|return)\b/iu;
const NOT_OUTPUT_COUNTS: Readonly<Record<string, string>> = {
  agentic_samples_per_iteration: "candidates judged on the way to one video",
  max_generated_reference_images: "views made on the way to one video",
  num_frames: "length of one video",
  num_inference_steps: "steps of one generation",
};

const MODELS = MODEL_ENTRIES.filter((entry) => !entry.retired).map(resolveEntry);
const LAYER_MODELS = [
  "fal:bytedance/seedream/v5/flash/layerize",
  "kie:seedream/5-5-layer-decomposition",
  "kie:seedream/5-flash-layer-decomposition",
];

function providerFields(model: ResolvedModel): Array<[string, JsonSchema]> {
  return Object.entries(toJsonSchema(model.wire.input).properties ?? {});
}

function isCount([name, schema]: [string, JsonSchema]): boolean {
  if (name in NOT_OUTPUT_COUNTS) return false;
  if (!schemaTypes(schema).some((type) => type === "integer" || type === "number")) return false;
  return COUNT_NAME.test(name) || COUNT_TEXT.test(schema.description ?? "");
}

function allowsSeveral([, schema]: [string, JsonSchema]): boolean {
  return (numberBounds(schema).maximum ?? Number.POSITIVE_INFINITY) > 1;
}

function countFields(model: ResolvedModel): string[] {
  return providerFields(model).filter((field) => isCount(field) && allowsSeveral(field)).map(([name]) => name);
}

function sampleCall(model: ResolvedModel, options: Record<string, unknown> = {}): WireRequestInput {
  const refUrls: MediaRefs = Object.fromEntries(model.slots.map((slot) => [slot.role, [`https://example.test/${slot.role}`]]));
  return { prompt: "a red fox in snow", refUrls, options };
}

function refusal(model: ResolvedModel, options: Record<string, unknown>): string {
  const built = buildWireRequest(model, sampleCall(model, options));
  return built.ok ? "" : built.error;
}

const COUNTED = MODELS.flatMap((model) => countFields(model).map((name) => ({ id: model.id, name })));
const ACCEPTED = COUNTED.filter(({ id, name }) => resolveModel(id).options.some((option) => option.name === name));

describe("one output per generation", () => {
  it("finds the providers' output counts and no longer offers any of them above one", () => {
    expect([...new Set(COUNTED.map(({ name }) => name))].sort())
      .toEqual(["count", "max_images", "n", "num_images", "num_outputs", "num_samples", "number_of_songs", "series_amount"]);
    for (const { id, name } of COUNTED) {
      const model = resolveModel(id);
      const option = model.options.find((candidate) => candidate.name === name);
      expect(option?.maximum ?? 1, `${id} ${name}`).toBe(1);
      expect(option?.defaultValue ?? 1, `${id} ${name}`).toBe(1);
      expect(refusal(model, { [name]: 2 }), `${id} ${name}`).not.toBe("");
      const control = controlsForModel(model).find((candidate) => candidate.name === name);
      expect(control?.maximum ?? 1, `${id} ${name} control`).toBe(1);
    }
  });

  it("offers no image series, whose images are all billed", () => {
    const series = MODELS.flatMap((model) => providerFields(model)
      .filter(([, schema]) => enumValues(schema).includes("series"))
      .map(([name]) => ({ model, name })));
    expect(series.map(({ model, name }) => `${model.id} ${name}`).sort())
      .toEqual(["fal:kling/v4/image-to-image result_type", "fal:kling/v4/text-to-image result_type", "kie:kling-4-0/image mode"]);
    for (const { model, name } of series) {
      expect(model.options.find((option) => option.name === name)?.enumValues, model.id).toHaveLength(1);
      expect(controlsForModel(model).find((control) => control.name === name)?.options, model.id).toHaveLength(1);
      expect(refusal(model, { [name]: "series", ...(name === "mode" ? { count: 4 } : {}) }), model.id)
        .toMatch(/keeps one output per generation, so (?:mode|result_type) series would pay for every image.*Nothing was sent\. Run the generation once for each image/u);
    }
  });

  it.each(ACCEPTED)("$id takes $name 1 as before and refuses more with the way to get them", async ({ id, name }) => {
    const model = resolveModel(id);
    const plain = buildWireRequest(model, sampleCall(model));
    expect(plain).toMatchObject({ ok: true });
    if (!plain.ok) return;
    for (const one of [1, "1"]) {
      expect(buildWireRequest(model, sampleCall(model, { [name]: one }))).toMatchObject({ ok: true, input: { ...plain.input, [name]: 1 } });
    }
    for (const several of [3, "3"]) {
      const call = sampleCall(model, { [name]: several });
      const error = `${model.title} keeps one output per generation, so ${name} 3 would pay for 3 and save one. Nothing was sent. Run the generation 3 times, each with ${name} 1 or without it.`;
      expect(buildWireRequest(model, call)).toEqual({ ok: false, error });
      expect(await estimateGeneration(model, call)).toEqual({ ok: false, error });
    }
  });

  it("refuses the layer models, which bill every layer, and keeps them out of the pickers", () => {
    expect(MODELS.filter((model) => model.entry.operations.includes("layer_image")).map((model) => model.id).sort()).toEqual(LAYER_MODELS);
    const actions = listNotebookActions().map((action) => action.model);
    for (const id of LAYER_MODELS) {
      expect(refusal(resolveModel(id), {}), id).toMatch(/bills every layer it returns.*Nothing was sent\. Use analyze_image_subjects/u);
      expect(listModels().some((model) => model.id === id), id).toBe(false);
      expect(actions, id).not.toContain(id);
    }
  });
});
