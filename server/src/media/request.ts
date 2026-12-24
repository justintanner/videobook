import { isSeedanceEdit } from "./seedance-edit.js";
import type { ZodError } from "zod";
import { insertVideoTimingError, isInsertVideoModel } from "./insert-video-timing.js";
import { evenKeyframeSeconds } from "./item-param-defaults.js";
import { outputCountError } from "./output-count.js";
import type { FieldRefs, MediaRefs, ModeSpec, OptionSpec, RefRole, ResolvedModel, SlotField, SlotSpec } from "./types.js";

export type RefParams = Partial<Record<RefRole, ReadonlyArray<Readonly<Record<string, number>> | null>>>;

export interface WireRequestInput {
  prompt?: string;
  refUrls?: MediaRefs;
  fieldUrls?: FieldRefs;
  refParams?: RefParams;
  options?: Record<string, unknown>;
  mode?: string;
}

export type WireRequestResult =
  | { ok: true; request: Record<string, unknown>; input: Record<string, unknown> }
  | { ok: false; error: string };

type Container = Record<string, unknown> | unknown[];

function clone<T>(value: T): T {
  return value === undefined ? value : structuredClone(value);
}

function childContainer(current: Container, key: string, nextIsIndex: boolean): Container {
  const holder = current as Record<string, unknown>;
  const existing = holder[key];
  if (existing !== null && typeof existing === "object") return existing as Container;
  const created: Container = nextIsIndex ? [] : {};
  holder[key] = created;
  return created;
}

function getPath(target: Record<string, unknown>, path: string): unknown {
  let current: unknown = target;
  for (const segment of path.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const segments = path.split(".");
  let current: Container = target;
  segments.slice(0, -1).forEach((segment, index) => {
    current = childContainer(current, segment, /^\d+$/.test(segments[index + 1]!));
  });
  (current as Record<string, unknown>)[segments[segments.length - 1]!] = value;
}

function coerce(option: OptionSpec, value: unknown): unknown {
  if (typeof value !== "string") return value;
  if ((option.valueType === "number" || option.valueType === "integer") && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  if (option.valueType === "boolean" && (value === "true" || value === "false")) return value === "true";
  return value;
}

function refCount(refs: MediaRefs, role: RefRole): number {
  return refs[role]?.length ?? 0;
}

function soleMode(model: ResolvedModel): ModeSpec | undefined {
  return model.modes.length === 1 ? model.modes[0] : undefined;
}

function checkRefs(model: ResolvedModel, refs: MediaRefs, mode: string | undefined): string | null {
  const modeSpec = mode ? model.modes.find((candidate) => candidate.id === mode) : soleMode(model);
  if (mode && !modeSpec) return `${model.id} has no mode ${mode}; modes: ${model.modes.map((m) => m.id).join(", ")}`;
  for (const role of Object.keys(refs) as RefRole[]) {
    const count = refCount(refs, role);
    if (count === 0) continue;
    const slot = model.slots.find((candidate) => candidate.role === role);
    if (!slot) return `${model.id} does not accept ${role} refs`;
    if (modeSpec && !modeSpec.roles.includes(role)) return `${model.id} mode ${modeSpec.id} does not accept ${role} refs`;
    if (slot.max !== null && count > slot.max) return `${model.id} accepts at most ${slot.max} ${role} ref${slot.max === 1 ? "" : "s"}`;
  }
  for (const slot of model.slots) {
    if (modeSpec && !modeSpec.roles.includes(slot.role)) continue;
    if (refCount(refs, slot.role) < slot.min) return `${model.id} requires at least ${slot.min} ${slot.role} ref${slot.min === 1 ? "" : "s"}`;
  }
  const requireAny = modeSpec?.requireAny ?? [];
  if (requireAny.length > 0 && !requireAny.some((role) => refCount(refs, role) > 0)) {
    return `${model.id} mode ${modeSpec!.id} needs one of: ${requireAny.join(", ")}`;
  }
  return null;
}

type SlotParams = ReadonlyArray<Readonly<Record<string, number>> | null> | undefined;

type ExplicitFrames = Map<string, Set<number>>;

function refValue(field: SlotField, url: string, item: Record<string, unknown> | undefined, params: Record<string, number>): unknown {
  if (!field.urlObject) return url;
  const value: Record<string, unknown> = clone({ ...item, ...params });
  setPath(value, field.urlPath ?? "url", url);
  return value;
}

function requestDuration(value: Record<string, unknown>): number {
  const duration = Number(value.duration);
  return Number.isFinite(duration) && duration > 0 ? duration : 0;
}

function fillComputedItemParams(model: ResolvedModel, value: Record<string, unknown>): void {
  for (const slot of model.slots) {
    const computed = slot.itemParams.filter((spec) => spec.computedDefault === "even_seconds");
    if (computed.length === 0) continue;
    for (const field of slot.fields) {
      const items = field.urlObject && !field.keyframe ? getPath(value, field.path) : undefined;
      if (!Array.isArray(items)) continue;
      setPath(value, field.path, items.map((item, index) => {
        if (item === null || typeof item !== "object") return item;
        const missing = computed.filter((spec) => typeof (item as Record<string, unknown>)[spec.name] !== "number");
        return missing.length === 0 ? item : {
          ...item,
          ...Object.fromEntries(missing.map((spec) => [spec.name, evenKeyframeSeconds(requestDuration(value), items.length, index)])),
        };
      }));
    }
  }
}

function itemParams(slot: SlotSpec, params: SlotParams, index: number): Record<string, number> {
  const values = params?.[index];
  if (!values) return {};
  return Object.fromEntries(slot.itemParams.flatMap((spec) => {
    const value = values[spec.name];
    return typeof value === "number" && Number.isFinite(value) && !spec.legacyOptions?.[index] ? [[spec.name, value]] : [];
  }));
}

function legacyParamOptions(model: ResolvedModel, refParams: RefParams): Record<string, number> {
  const options: Record<string, number> = {};
  for (const slot of model.slots) {
    (refParams[slot.role] ?? []).forEach((values, index) => {
      for (const spec of slot.itemParams) {
        const value = values?.[spec.name];
        const option = spec.legacyOptions?.[index];
        if (option && typeof value === "number" && Number.isFinite(value)) options[option] = value;
      }
    });
  }
  return options;
}

function keyframeIndexes(count: number, lastFrame: number): number[] {
  if (count <= 1) return [0];
  return Array.from({ length: count }, (_, index) => Math.round((index * lastFrame) / (count - 1)));
}

function retimeKeyframeField(model: ResolvedModel, value: Record<string, unknown>, field: SlotField, explicit: ReadonlySet<number>): void {
  const fps = model.entry.keyframeFps;
  if (!fps) return;
  const current = getPath(value, field.path);
  if (!Array.isArray(current) || current.length === 0) return;
  const duration = typeof value.duration === "number" && Number.isFinite(value.duration) && value.duration > 0
    ? value.duration
    : 5;
  const indexes = keyframeIndexes(current.length, Math.round(duration * fps));
  setPath(value, field.path, current.map((frame, index) => {
    const imageUrl = typeof frame === "object" && frame !== null && "image_url" in frame
      ? (frame as { image_url: unknown }).image_url
      : frame;
    const kept = explicit.has(index) && typeof frame === "object" && frame !== null
      ? (frame as { frame_index?: unknown }).frame_index
      : undefined;
    return { image_url: imageUrl, frame_index: typeof kept === "number" ? kept : indexes[index] };
  }));
}

function retimeKeyframes(model: ResolvedModel, value: Record<string, unknown>, explicit: ExplicitFrames): void {
  if (!model.entry.keyframeFps) return;
  for (const slot of model.slots) {
    for (const field of slot.fields) {
      if (field.keyframe) retimeKeyframeField(model, value, field, explicit.get(field.path) ?? new Set());
    }
  }
}

function placeKeyframes(slot: SlotSpec, field: SlotField, urls: readonly string[], params: SlotParams, cursor: number, explicit: ExplicitFrames): unknown[] {
  const positions = new Set<number>();
  const frames = urls.map((url, offset) => {
    const index = itemParams(slot, params, cursor + offset).frame_index;
    if (index !== undefined) positions.add(offset);
    return { image_url: url, frame_index: index ?? 0 };
  });
  if (positions.size > 0) explicit.set(field.path, positions);
  return frames;
}

function placeSlot(model: ResolvedModel, slot: SlotSpec, value: Record<string, unknown>, urls: readonly string[], params: SlotParams, explicit: ExplicitFrames): void {
  const item = model.entry.refItem?.[slot.role];
  let cursor = 0;
  for (const field of slot.fields) {
    if (cursor >= urls.length) return;
    if (field.keyframe) {
      const taken = field.max === null ? urls.slice(cursor) : urls.slice(cursor, cursor + field.max);
      setPath(value, field.path, placeKeyframes(slot, field, taken, params, cursor, explicit));
      cursor += taken.length;
      continue;
    }
    if (!field.multi) {
      setPath(value, field.path, refValue(field, urls[cursor]!, item, itemParams(slot, params, cursor)));
      cursor += 1;
      continue;
    }
    const take = field.max === null ? urls.length - cursor : Math.min(field.max, urls.length - cursor);
    const start = cursor;
    setPath(value, field.path, urls.slice(start, start + take).map((url, offset) => refValue(field, url, item, itemParams(slot, params, start + offset))));
    cursor += take;
  }
}

function placeRefs(model: ResolvedModel, value: Record<string, unknown>, refs: MediaRefs, refParams: RefParams): ExplicitFrames {
  const explicit: ExplicitFrames = new Map();
  for (const slot of model.slots) {
    const urls = refs[slot.role] ?? [];
    if (urls.length > 0) placeSlot(model, slot, value, urls, refParams[slot.role], explicit);
  }
  return explicit;
}

function fieldRefError(model: ResolvedModel, fieldUrls: FieldRefs): string | null {
  for (const [field, urls] of Object.entries(fieldUrls)) {
    if (!urls || urls.length === 0) continue;
    const slot = model.fieldSlots.find((candidate) => candidate.field === field);
    if (!slot) return `${model.id} has no ${field} input`;
    if (slot.max !== null && urls.length > slot.max) return `${model.id} accepts at most ${slot.max} ${field} input${slot.max === 1 ? "" : "s"}`;
  }
  return null;
}

function placeFieldRefs(model: ResolvedModel, value: Record<string, unknown>, fieldUrls: FieldRefs): void {
  for (const slot of model.fieldSlots) {
    const urls = fieldUrls[slot.field] ?? [];
    const field = slot.fields[0];
    if (urls.length === 0 || !field) continue;
    setPath(value, field.path, field.multi ? [...urls] : urls[0]);
  }
}

function applyOptions(model: ResolvedModel, value: Record<string, unknown>, options: Record<string, unknown>): string | null {
  for (const [name, raw] of Object.entries(options)) {
    if (raw === undefined) continue;
    const option = model.options.find((candidate) => candidate.name === name);
    if (!option) {
      if (model.slots.some((slot) => slot.fields.some((field) => field.path.split(".")[0] === name))) return `options.${name}: pass media through refs`;
      if (model.promptField?.split(".")[0] === name) return `options.${name}: pass text through prompt`;
      return `options.${name}: not an option of ${model.id}; options: ${model.options.map((o) => o.name).join(", ")}`;
    }
    setPath(value, option.path, coerce(option, raw));
  }
  return null;
}

function activeMode(model: ResolvedModel, refs: MediaRefs, mode: string | undefined): ModeSpec | undefined {
  if (mode) return model.modes.find((candidate) => candidate.id === mode);
  const used = (Object.keys(refs) as RefRole[]).filter((role) => refCount(refs, role) > 0);
  return model.modes.find((candidate) => used.every((role) => candidate.roles.includes(role))
    && ((candidate.requireAny ?? []).length === 0 || (candidate.requireAny ?? []).some((role) => refCount(refs, role) > 0)));
}

function applyModeDefaults(model: ResolvedModel, value: Record<string, unknown>, refs: MediaRefs, mode: string | undefined): void {
  for (const [path, option] of Object.entries(activeMode(model, refs, mode)?.defaults ?? {})) setPath(value, path, clone(option));
}

function dropModeOmissions(model: ResolvedModel, value: Record<string, unknown>, refs: MediaRefs, mode: string | undefined): void {
  for (const field of activeMode(model, refs, mode)?.omit ?? []) delete value[field];
}

export function modeSendsNoDuration(model: ResolvedModel, refs: MediaRefs, mode: string | undefined): boolean {
  const active = activeMode(model, refs, mode);
  const duration = { ...active?.defaults, ...active?.fixed }.duration;
  return active?.omit?.includes("duration") === true || duration === -1 || duration === "auto";
}

function hasFrames(refs: MediaRefs): boolean {
  return refCount(refs, "first_frame") > 0 || refCount(refs, "last_frame") > 0;
}

function applyFrameOptions(model: ResolvedModel, value: Record<string, unknown>, refs: MediaRefs, mode: string | undefined): void {
  const frameOptions = model.entry.frameOptions;
  if (!frameOptions || !hasFrames(refs) || mode === "r2v") return;
  for (const [path, option] of Object.entries(frameOptions)) setPath(value, path, option);
}

function checkPrompt(model: ResolvedModel, prompt: string | undefined): string | null {
  const text = prompt?.trim() ?? "";
  if (model.promptField === null) return text === "" ? null : `${model.id} takes no prompt`;
  if (text === "" && model.promptRequired) return `${model.id} requires a prompt`;
  const max = model.entry.rules?.maxPromptChars;
  if (max !== undefined && text.length > max) return `${model.id} prompt is ${text.length} characters; the limit is ${max}`;
  return null;
}

function issueLabel(path: readonly PropertyKey[]): string {
  return path
    .filter((segment) => segment !== "input")
    .map(String)
    .join(" ")
    .replaceAll("_", " ")
    .replace(/^./u, (character) => character.toUpperCase());
}

function issueMessage(issue: ZodError["issues"][number]): string {
  const input = "input" in issue ? issue.input : undefined;
  const missing = issue.code === "invalid_type" && (input === undefined || input === null);
  return missing ? "Required" : issue.message;
}

function formatIssues(model: ResolvedModel, error: ZodError): string {
  const issues = error.issues.map((issue) => {
    const label = issueLabel(issue.path);
    return label ? `${label}: ${issueMessage(issue)}` : `${model.title}: ${issueMessage(issue)}`;
  });
  return issues.join("; ");
}

export function buildWireRequest(model: ResolvedModel, call: WireRequestInput): WireRequestResult {
  if (model.retired) return { ok: false, error: model.retired };
  const countError = outputCountError(model, call.options);
  if (countError) return { ok: false, error: countError };
  const refs = call.refUrls ?? {};
  const refError = checkRefs(model, refs, call.mode) ?? fieldRefError(model, call.fieldUrls ?? {});
  if (refError) return { ok: false, error: refError };
  if (isSeedanceEdit(model.id, call.mode) && refs.video?.length !== 1) return { ok: false, error: "Seedance Edit video requires exactly one source video (4–30 seconds)." };
  const promptError = checkPrompt(model, call.prompt);
  if (promptError) return { ok: false, error: promptError };
  const refParams = call.refParams ?? {};
  const value: Record<string, unknown> = clone(model.entry.defaults) ?? {};
  applyModeDefaults(model, value, refs, call.mode);
  const explicitFrames = placeRefs(model, value, refs, refParams);
  const optionError = applyOptions(model, value, { ...call.options, ...legacyParamOptions(model, refParams) });
  if (optionError) return { ok: false, error: optionError };
  placeFieldRefs(model, value, call.fieldUrls ?? {});
  applyFrameOptions(model, value, refs, call.mode);
  dropModeOmissions(model, value, refs, call.mode);
  retimeKeyframes(model, value, explicitFrames);
  fillComputedItemParams(model, value);
  Object.assign(value, activeMode(model, refs, call.mode)?.fixed);
  const prompt = call.prompt?.trim();
  if (model.promptField && prompt) setPath(value, model.promptField, prompt);
  const input = model.wire.input.safeParse(value);
  if (!input.success) return { ok: false, error: formatIssues(model, input.error) };
  const timingError = isInsertVideoModel(model.id) ? insertVideoTimingError(input.data as Record<string, unknown>) : null;
  if (timingError) return { ok: false, error: timingError };
  const parsed = model.wire.request.safeParse(model.wire.wrap(input.data as Record<string, unknown>, call.mode));
  if (!parsed.success) return { ok: false, error: formatIssues(model, parsed.error) };
  return { ok: true, request: parsed.data as Record<string, unknown>, input: input.data as Record<string, unknown> };
}
