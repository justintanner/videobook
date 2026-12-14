import type { BookManager } from "../book-manager.js";
import { flow2apiBaseURL } from "../media/flow2api-config.js";
import { normalizeHandle } from "../watermark-config.js";
import { getApiKey } from "../api-key.js";
import { localDate } from "./ledger.js";
import type {
  TrendingRemakeCharacterRef,
  TrendingRemakeConfig,
  TrendingRemakeRecord,
  TrendingRemakeStage,
  TrendingRunRecord,
  TrendingSchedule,
} from "./types.js";

export interface RemakePatch {
  enabled?: boolean;
  character?: TrendingRemakeCharacterRef | null;
  ownHandle?: string | null;
}

export function flowConfigured(): boolean {
  return Boolean(getApiKey("FLOW2API_API_KEY") && flow2apiBaseURL());
}

export function resolveRemakeConfig(schedule: Pick<TrendingSchedule, "remake">): TrendingRemakeConfig {
  const stored = schedule.remake;
  if (!stored) return { enabled: false };
  return {
    enabled: Boolean(stored.enabled),
    ...(stored.enabledAt ? { enabledAt: stored.enabledAt } : {}),
    ...(stored.character ? { character: { ...stored.character } } : {}),
    ...(stored.ownHandle ? { ownHandle: stored.ownHandle } : {}),
  };
}

export function isAutomaticRemakeCut(schedule: TrendingSchedule, run: TrendingRunRecord, runs: TrendingRunRecord[], now: Date): boolean {
  const enabledAt = schedule.remake?.enabledAt;
  return enabledAt !== undefined && run.cutCompletedAt !== undefined && Date.parse(run.cutCompletedAt) > Date.parse(enabledAt)
    && run.date === localDate(now, schedule.timezone)
    && !runs.some((other) => other.completed && other.date > run.date);
}

export function isRemakeTerminal(stage: TrendingRemakeStage): boolean {
  return stage === "completed" || stage === "skipped" || stage === "failed" || stage === "stopped";
}

export function isLegacyRemake(remake: TrendingRemakeRecord): boolean {
  return remake.clips === undefined;
}

export function isRemakeResumable(remake: TrendingRemakeRecord | undefined): boolean {
  return remake !== undefined && !isLegacyRemake(remake) && !isRemakeTerminal(remake.stage);
}

function mergeCharacter(
  previous: TrendingRemakeCharacterRef | undefined,
  patch: TrendingRemakeCharacterRef | null | undefined,
): TrendingRemakeCharacterRef | undefined {
  if (patch === null) return undefined;
  if (patch === undefined) return previous;
  return {
    bookId: patch.bookId.trim(),
    artifactId: patch.artifactId.trim(),
    ...(patch.description?.trim() ? { description: patch.description.trim() } : {}),
  };
}

function mergeHandle(previous: string | undefined, patch: string | null | undefined): string | undefined {
  if (patch === null) return undefined;
  if (patch === undefined) return previous;
  const handle = normalizeHandle(patch);
  if (!handle) throw new Error("remake.ownHandle must be a non-empty handle");
  return handle;
}

export function mergeRemakeConfig(
  previous: TrendingRemakeConfig | undefined,
  patch: RemakePatch | undefined,
): TrendingRemakeConfig | undefined {
  if (!patch) return previous ? resolveRemakeConfig({ remake: previous }) : undefined;
  const character = mergeCharacter(previous?.character, patch.character);
  const ownHandle = mergeHandle(previous?.ownHandle, patch.ownHandle);
  return {
    enabled: patch.enabled ?? previous?.enabled ?? false,
    ...(character ? { character } : {}),
    ...(ownHandle ? { ownHandle } : {}),
  };
}

export async function checkRemakeCharacter(
  books: BookManager,
  character: TrendingRemakeCharacterRef,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const selected = await books.ensure(character.bookId);
  if (!selected.ok) {
    return { ok: false, reason: `Character book not found: ${character.bookId}` };
  }
  const artifact = selected.value.engine.artifacts.get(character.artifactId);
  if (!artifact.ok) {
    return { ok: false, reason: `Character artifact not found in book ${character.bookId}: ${character.artifactId}` };
  }
  if (artifact.value.kind !== "image") {
    return { ok: false, reason: `Character artifact ${character.artifactId} must be an image, got ${artifact.value.kind}` };
  }
  return { ok: true };
}

export async function validateRemakeConfig(
  books: BookManager,
  config: TrendingRemakeConfig | undefined,
  patch: RemakePatch | undefined,
): Promise<void> {
  if (!config) return;
  if (patch?.character) {
    const check = await checkRemakeCharacter(books, config.character!);
    if (!check.ok) throw new Error(`Invalid remake.character: ${check.reason}`);
  }
  if (!config.enabled) return;
  if (!config.character) {
    throw new Error("remake.character (bookId and image artifactId) is required when remake.enabled is true");
  }
  const check = await checkRemakeCharacter(books, config.character);
  if (!check.ok) throw new Error(`Invalid remake.character: ${check.reason}`);
}
