import { localDate } from "./ledger.js";
import type { BookManager } from "../book-manager.js";
import { normalizeHandle } from "../watermark-config.js";
import type {
  TrendingRemakeCharacterRef,
  TrendingRemakeConfig,
  TrendingRemakeRecord,
  TrendingRemakeStage,
  TrendingSchedule,
  TrendingRunRecord,
} from "./types.js";

export const HEYGEN_R2V_MODEL = "fal:heygen/heygen-video/reference-to-video";
export const HEYGEN_R2V_ENDPOINT = "heygen/heygen-video/reference-to-video";
export const HEYGEN_R2V_NAMESPACE = "heygen/heygen-video";
export const HEYGEN_R2V_MIN_DURATION_SECONDS = 5;
export const HEYGEN_R2V_MAX_DURATION_SECONDS = 15;
export const HEYGEN_R2V_OPTIONS = {
  prompt_enhancement: "ultraquality",
  enable_safety_checker: false,
  resolution: "2k",
} as const;
export const DEFAULT_REMAKE_CHARACTER_DESCRIPTION = "the man in the green shirt";
export const MAX_REMAKE_CANDIDATES_CHECKED = 8;

export interface RemakePatch {
  enabled?: boolean;
  nightlyBudgetUsd?: number;
  character?: TrendingRemakeCharacterRef | null;
  ownHandle?: string | null;
}

export function resolveRemakeConfig(schedule: Pick<TrendingSchedule, "remake">): TrendingRemakeConfig {
  const stored = schedule.remake;
  if (!stored) return { enabled: false };
  return {
    enabled: Boolean(stored.enabled),
    ...(stored.enabledAt ? { enabledAt: stored.enabledAt } : {}),
    ...(stored.nightlyBudgetUsd !== undefined ? { nightlyBudgetUsd: stored.nightlyBudgetUsd } : {}),
    ...(stored.character ? { character: { ...stored.character } } : {}),
    ...(stored.ownHandle ? { ownHandle: stored.ownHandle } : {}),
  };
}

export function isPaidAutomaticCut(schedule: TrendingSchedule, run: TrendingRunRecord, runs: TrendingRunRecord[], now: Date): boolean {
  const enabledAt = schedule.remake?.enabledAt;
  return enabledAt !== undefined && run.cutCompletedAt !== undefined && Date.parse(run.cutCompletedAt) > Date.parse(enabledAt)
    && run.date === localDate(now, schedule.timezone)
    && !runs.some((other) => other.completed && other.date > run.date);
}

export function isRemakeTerminal(stage: TrendingRemakeStage): boolean {
  return stage === "completed" || stage === "skipped" || stage === "failed" || stage === "stopped";
}

export function isRemakeTakeCollected(record: TrendingRemakeRecord): boolean {
  return record.stage === "rendering" || record.stage === "drafting" || record.stage === "completed";
}

export function isRemakeResumable(remake: TrendingRemakeRecord | undefined): boolean {
  return remake !== undefined && !isRemakeTerminal(remake.stage);
}

export function mergeRemakeConfig(
  previous: TrendingRemakeConfig | undefined,
  patch: RemakePatch | undefined,
): TrendingRemakeConfig | undefined {
  if (!patch) return previous;
  const enabled = patch.enabled ?? previous?.enabled ?? false;
  const nightlyBudgetUsd = patch.nightlyBudgetUsd ?? previous?.nightlyBudgetUsd;
  const character = patch.character === null
    ? undefined
    : patch.character !== undefined
      ? {
          bookId: patch.character.bookId.trim(),
          artifactId: patch.character.artifactId.trim(),
          ...(patch.character.description?.trim() ? { description: patch.character.description.trim() } : {}),
        }
      : previous?.character;
  const rawHandle = patch.ownHandle === null
    ? undefined
    : patch.ownHandle !== undefined
      ? normalizeHandle(patch.ownHandle) ?? undefined
      : previous?.ownHandle;
  if (patch.ownHandle !== undefined && patch.ownHandle !== null && !rawHandle) {
    throw new Error("remake.ownHandle must be a non-empty handle");
  }
  return {
    enabled,
    ...(nightlyBudgetUsd !== undefined ? { nightlyBudgetUsd } : {}),
    ...(character ? { character } : {}),
    ...(rawHandle ? { ownHandle: rawHandle } : {}),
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
  if (config.nightlyBudgetUsd === undefined || !Number.isFinite(config.nightlyBudgetUsd) || config.nightlyBudgetUsd <= 0) {
    throw new Error("remake.nightlyBudgetUsd must be a positive number when remake.enabled is true");
  }
  if (!config.character) {
    throw new Error("remake.character (bookId and image artifactId) is required when remake.enabled is true");
  }
  const check = await checkRemakeCharacter(books, config.character);
  if (!check.ok) throw new Error(`Invalid remake.character: ${check.reason}`);
}
