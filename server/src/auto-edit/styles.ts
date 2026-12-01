import { randomUUID } from "node:crypto";
import type { Engine } from "videobook-engine";
import { withNotebookMutation } from "../notebook-mutations.js";
import type { LearnedStyleBody, LearnedStylePreferences } from "./learn-style.js";
import { autoEditStyleSchema, CRASH_REPLAY, type AutoEditStyle } from "./style.js";

const STYLES_KEY = "auto-edit.styles.v1";
const MAX_AUTO_EDIT_STYLES = 50;
const MAX_STYLE_NAME_LENGTH = 80;

export interface AutoEditStyleOrigin {
  referenceArtifactId: string | null;
  referenceHash: string | null;
  sourceArtifactId: string | null;
  sourceHash: string | null;
}

export interface SavedAutoEditStyle {
  style: AutoEditStyle;
  learnedFrom: AutoEditStyleOrigin;
  preferences: LearnedStylePreferences | null;
  updatedAt: string;
}

export interface AutoEditStyleSummary {
  id: string;
  name: string;
  beats: string[];
}

export class AutoEditStyleError extends Error {
  readonly code: "invalid" | "not_found";

  constructor(code: "invalid" | "not_found", message: string) {
    super(message);
    this.name = "AutoEditStyleError";
    this.code = code;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function storedOrigin(value: unknown): AutoEditStyleOrigin {
  const entry = record(value) ?? {};
  return {
    referenceArtifactId: optionalString(entry.referenceArtifactId),
    referenceHash: optionalString(entry.referenceHash),
    sourceArtifactId: optionalString(entry.sourceArtifactId),
    sourceHash: optionalString(entry.sourceHash),
  };
}

function storedPreferences(value: unknown): LearnedStylePreferences | null {
  const entry = record(value);
  if (!entry) return null;
  const numbers = Array.isArray(entry.jumpCutSeconds)
    ? entry.jumpCutSeconds.filter((item): item is number => typeof item === "number" && Number.isFinite(item))
    : [];
  return {
    coldOpenSeconds: typeof entry.coldOpenSeconds === "number" ? entry.coldOpenSeconds : null,
    headTrimSeconds: typeof entry.headTrimSeconds === "number" ? entry.headTrimSeconds : 0,
    tailTrimSeconds: typeof entry.tailTrimSeconds === "number" ? entry.tailTrimSeconds : 0,
    jumpCutSeconds: numbers,
  };
}

function storedStyle(value: unknown): SavedAutoEditStyle | null {
  const entry = record(value);
  if (!entry || typeof entry.updatedAt !== "string") return null;
  const style = autoEditStyleSchema.safeParse(entry.style);
  if (!style.success) return null;
  return {
    style: style.data,
    learnedFrom: storedOrigin(entry.learnedFrom),
    preferences: storedPreferences(entry.preferences),
    updatedAt: entry.updatedAt,
  };
}

export function readAutoEditStyles(engine: Engine): SavedAutoEditStyle[] {
  const stored = record(engine.settings.get<unknown>(STYLES_KEY)) ?? {};
  const styles = (Array.isArray(stored.styles) ? stored.styles : []).flatMap((value) => storedStyle(value) ?? []);
  return styles.filter((entry, index) => styles.findIndex((other) => other.style.id === entry.style.id) === index);
}

function writeStyles(engine: Engine, styles: readonly SavedAutoEditStyle[]): void {
  const written = engine.settings.set(STYLES_KEY, { styles });
  if (!written.ok) throw new Error(written.error.message);
}

export function autoEditStyleSummaries(engine: Engine): AutoEditStyleSummary[] {
  return [CRASH_REPLAY, ...readAutoEditStyles(engine).map((entry) => entry.style)].map((style) => ({
    id: style.id,
    name: style.name,
    beats: style.beats.map((beat) => beat.id),
  }));
}

export function resolveAutoEditStyle(engine: Engine, styleId: string | null | undefined): AutoEditStyle {
  if (!styleId || styleId === CRASH_REPLAY.id) return CRASH_REPLAY;
  const saved = readAutoEditStyles(engine).find((entry) => entry.style.id === styleId);
  if (!saved) throw new AutoEditStyleError("not_found", `Edit preset ${styleId} is not saved in this book.`);
  return saved.style;
}

function styleName(value: string): string {
  const name = value.replace(/\s+/gu, " ").trim();
  if (!name) throw new AutoEditStyleError("invalid", "A learned preset needs a name.");
  if (name.length > MAX_STYLE_NAME_LENGTH) {
    throw new AutoEditStyleError("invalid", `Preset names are limited to ${MAX_STYLE_NAME_LENGTH} characters.`);
  }
  return name;
}

function checkFreeName(styles: readonly SavedAutoEditStyle[], name: string): void {
  const taken = [CRASH_REPLAY, ...styles.map((entry) => entry.style)]
    .find((style) => style.name.toLocaleLowerCase() === name.toLocaleLowerCase());
  if (taken) throw new AutoEditStyleError("invalid", `A preset named ${taken.name} already exists. Choose another name.`);
  if (styles.length >= MAX_AUTO_EDIT_STYLES) {
    throw new AutoEditStyleError("invalid", `A book holds at most ${MAX_AUTO_EDIT_STYLES} learned presets.`);
  }
}

export function checkAutoEditStyleName(engine: Engine, value: string): string {
  const name = styleName(value);
  checkFreeName(readAutoEditStyles(engine), name);
  return name;
}

export async function saveLearnedAutoEditStyle(
  engine: Engine,
  input: { name: string; style: LearnedStyleBody; learnedFrom: AutoEditStyleOrigin; preferences: LearnedStylePreferences },
): Promise<SavedAutoEditStyle> {
  const name = styleName(input.name);
  return withNotebookMutation(`auto-edit-styles:${engine.book.get().bookId}`, async () => {
    const styles = readAutoEditStyles(engine);
    checkFreeName(styles, name);
    const parsed = autoEditStyleSchema.safeParse({ id: randomUUID(), name, ...input.style });
    if (!parsed.success) throw new AutoEditStyleError("invalid", parsed.error.issues[0]?.message ?? "The learned style is not valid.");
    const saved: SavedAutoEditStyle = {
      style: parsed.data,
      learnedFrom: input.learnedFrom,
      preferences: input.preferences,
      updatedAt: new Date().toISOString(),
    };
    writeStyles(engine, [...styles, saved]);
    return saved;
  });
}

export async function forgetAutoEditStyleOrigins(engine: Engine, artifactId: string): Promise<void> {
  await withNotebookMutation(`auto-edit-styles:${engine.book.get().bookId}`, async () => {
    const styles = readAutoEditStyles(engine);
    let changed = false;
    const next = styles.map((entry) => {
      const origin = { ...entry.learnedFrom };
      if (origin.referenceArtifactId === artifactId) {
        origin.referenceArtifactId = null;
        origin.referenceHash = null;
        changed = true;
      }
      if (origin.sourceArtifactId === artifactId) {
        origin.sourceArtifactId = null;
        origin.sourceHash = null;
        changed = true;
      }
      return { ...entry, learnedFrom: origin };
    });
    if (changed) writeStyles(engine, next);
  });
}
