import { FLOW2API_DEFAULT_VIDEO_MODEL } from "../media/flow2api-config.js";
import { usesFlow } from "./remake-flow.js";
import { localDate } from "./ledger.js";
import type { BookManager } from "../book-manager.js";
import { normalizeHandle } from "../watermark-config.js";
import type {
  TrendingRemakeCharacterRef,
  TrendingRemakeConfig,
  TrendingRemakeModelId,
  TrendingRemakeRecord,
  TrendingRemakeStage,
  TrendingRemakeTakeStage,
  TrendingRunRecord,
  TrendingSchedule,
} from "./types.js";

export const NANO_BANANA_3_MODEL = "kie:nano-banana-3" as const;
export const NANO_BANANA_3_API_ID = "nano-banana-3";
export const NANO_BANANA_3_OPTIONS = {
  aspect_ratio: "9:16",
  resolution: "2K",
} as const;
export const GEMINI_OMNI_12_MODEL: TrendingRemakeModelId = "kie:google/gemini-omni-flash-1-2";
export const H3_R2V_MODEL: TrendingRemakeModelId = "kie:minimax-h3/reference-to-video";
export const WAN_R2V_MODEL: TrendingRemakeModelId = "kie:wan/3-0-video";
export const HEYGEN_R2V_MODEL: TrendingRemakeModelId = "fal:heygen/heygen-video/reference-to-video";
export const HEYGEN_R2V_ENDPOINT = "heygen/heygen-video/reference-to-video";
const HEYGEN_R2V_NAMESPACE = "heygen/heygen-video";
export const HEYGEN_R2V_MIN_DURATION_SECONDS = 5;
export const HEYGEN_R2V_MAX_DURATION_SECONDS = 15;
const HEYGEN_R2V_OPTIONS = {
  prompt_enhancement: "ultraquality",
  enable_safety_checker: false,
  resolution: "2k",
} as const;
export const DEFAULT_REMAKE_CHARACTER_DESCRIPTION = "the man in the green shirt";
export const MAX_REMAKE_CANDIDATES_CHECKED = 12;

export const REMAKE_MODEL_IDS: readonly TrendingRemakeModelId[] = [
  FLOW2API_DEFAULT_VIDEO_MODEL,
  GEMINI_OMNI_12_MODEL,
  H3_R2V_MODEL,
  WAN_R2V_MODEL,
  HEYGEN_R2V_MODEL,
];

export const DEFAULT_REMAKE_MODELS: readonly TrendingRemakeModelId[] = [
  GEMINI_OMNI_12_MODEL,
];

export interface RemakeModelSpec {
  id: TrendingRemakeModelId;
  label: string;
  provider: "kie" | "fal" | "flow2api";
  apiId: string;
  namespace?: string;
  mode?: string;
  dialect: "natural" | "seedance" | "gemini_omni";
  envKey: "KIE_API_KEY" | "FAL_API_KEY" | "FLOW2API_API_KEY";
  supportsHistoryLookup: boolean;
  requiresKeyframeSwap?: boolean;
  minDurationSeconds: number;
  maxDurationSeconds: number;
  options: (duration: number) => Record<string, unknown>;
}

const MODEL_SPECS: Record<TrendingRemakeModelId, RemakeModelSpec> = {
  [FLOW2API_DEFAULT_VIDEO_MODEL]: {
    id: FLOW2API_DEFAULT_VIDEO_MODEL,
    label: "Gemini Omni 1.2 Flash (Flow2API)",
    provider: "flow2api",
    apiId: "omni-1.2-flash",
    mode: "v2v",
    dialect: "natural",
    envKey: "FLOW2API_API_KEY",
    supportsHistoryLookup: false,
    requiresKeyframeSwap: true,
    minDurationSeconds: 3,
    maxDurationSeconds: 15,
    options: () => ({ aspect_ratio: "9:16" }),
  },
  "kie:google/gemini-omni-flash-1-2": {
    id: "kie:google/gemini-omni-flash-1-2",
    label: "Gemini Omni 1.2 Flash",
    provider: "kie",
    apiId: "google/gemini-omni-flash-1-2",
    mode: "v2v",
    dialect: "gemini_omni",
    envKey: "KIE_API_KEY",
    supportsHistoryLookup: false,
    requiresKeyframeSwap: true,
    minDurationSeconds: 5,
    maxDurationSeconds: 15,
    options: () => ({
      aspect_ratio: "auto",
      resolution: "1080p",
    }),
  },
  "kie:minimax-h3/reference-to-video": {
    id: "kie:minimax-h3/reference-to-video",
    label: "MiniMax H3",
    provider: "kie",
    apiId: "minimax-h3/reference-to-video",
    mode: undefined,
    dialect: "natural",
    envKey: "KIE_API_KEY",
    supportsHistoryLookup: false,
    minDurationSeconds: 5,
    maxDurationSeconds: 15,
    options: (duration: number) => ({
      aspect_ratio: "9:16",
      duration,
      resolution: "2K",
    }),
  },
  "kie:wan/3-0-video": {
    id: "kie:wan/3-0-video",
    label: "Wan 3.0",
    provider: "kie",
    apiId: "wan/3-0-video",
    mode: "r2v",
    dialect: "seedance",
    envKey: "KIE_API_KEY",
    supportsHistoryLookup: false,
    minDurationSeconds: 5,
    maxDurationSeconds: 15,
    options: (duration: number) => ({
      aspect_ratio: "9:16",
      duration,
      resolution: "1080P",
      audio: false,
      nsfw_checker: false,
    }),
  },
  "fal:heygen/heygen-video/reference-to-video": {
    id: "fal:heygen/heygen-video/reference-to-video",
    label: "HeyGen",
    provider: "fal",
    apiId: HEYGEN_R2V_ENDPOINT,
    namespace: HEYGEN_R2V_NAMESPACE,
    mode: "r2v",
    dialect: "natural",
    envKey: "FAL_API_KEY",
    supportsHistoryLookup: true,
    minDurationSeconds: HEYGEN_R2V_MIN_DURATION_SECONDS,
    maxDurationSeconds: HEYGEN_R2V_MAX_DURATION_SECONDS,
    options: (duration: number) => ({
      ...HEYGEN_R2V_OPTIONS,
      duration,
      aspect_ratio: "9:16",
    }),
  },
};

export function isRemakeModelId(value: string): value is TrendingRemakeModelId {
  return Object.hasOwn(MODEL_SPECS, value);
}

export function remakeModelSpec(id: TrendingRemakeModelId): RemakeModelSpec {
  return MODEL_SPECS[id];
}

export function remakeModelLabel(id: TrendingRemakeModelId): string {
  return MODEL_SPECS[id]?.label ?? id;
}

export function resolveRemakeModels(config: Pick<TrendingRemakeConfig, "models"> | undefined): TrendingRemakeModelId[] {
  const configured = config?.models?.filter(isRemakeModelId);
  if (configured && configured.length > 0) {
    return [...new Set(configured)];
  }
  return [...DEFAULT_REMAKE_MODELS];
}

export function requiredRemakeEnvKeys(models: readonly TrendingRemakeModelId[]): Array<RemakeModelSpec["envKey"]> {
  const keys = new Set<RemakeModelSpec["envKey"]>();
  for (const id of models) keys.add(remakeModelSpec(id).envKey);
  return [...keys];
}

export interface RemakePatch {
  enabled?: boolean;
  nightlyBudgetUsd?: number;
  character?: TrendingRemakeCharacterRef | null;
  ownHandle?: string | null;
  models?: TrendingRemakeModelId[] | null;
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
    ...(stored.models?.length ? { models: [...stored.models] } : {}),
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

export function isRemakeTakeTerminal(stage: TrendingRemakeTakeStage): boolean {
  return stage === "completed" || stage === "failed" || stage === "stopped";
}

export function isRemakeTakeCollected(record: TrendingRemakeRecord): boolean {
  if (record.keyframe && !isRemakeTakeTerminal(record.keyframe.stage)) {
    return false;
  }
  if (record.takes && record.takes.length > 0) {
    return record.takes.every((take) => isRemakeTakeTerminal(take.stage))
      && (record.stage === "rendering" || record.stage === "drafting" || record.stage === "completed");
  }
  return record.stage === "rendering" || record.stage === "drafting" || record.stage === "completed"
    || (record.keyframe?.stage === "completed" && record.stage === "pending");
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
  let models: TrendingRemakeModelId[] | undefined;
  if (patch.models === null) {
    models = undefined;
  } else if (patch.models !== undefined) {
    models = [...new Set(patch.models)];
  } else if (previous?.models?.length) {
    models = [...previous.models];
  }
  return {
    enabled,
    ...(nightlyBudgetUsd !== undefined ? { nightlyBudgetUsd } : {}),
    ...(character ? { character } : {}),
    ...(rawHandle ? { ownHandle: rawHandle } : {}),
    ...(models !== undefined ? { models } : {}),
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
  if (patch?.models !== undefined && patch.models !== null) {
    if (patch.models.length === 0) {
      throw new Error("remake.models must include at least one supported model");
    }
    for (const model of patch.models) {
      if (!isRemakeModelId(model)) {
        throw new Error(`Unsupported remake model: ${String(model)}`);
      }
    }
  }
  if (usesFlow(config) && config.models?.length !== 1) {
    throw new Error("Flow2API remakes cannot be combined with paid models");
  }
  if (patch?.character) {
    const check = await checkRemakeCharacter(books, config.character!);
    if (!check.ok) throw new Error(`Invalid remake.character: ${check.reason}`);
  }
  if (!config.enabled) return;
  if (!usesFlow(config) && (config.nightlyBudgetUsd === undefined || !Number.isFinite(config.nightlyBudgetUsd) || config.nightlyBudgetUsd <= 0)) {
    throw new Error("remake.nightlyBudgetUsd must be a positive number when remake.enabled is true");
  }
  if (!config.character) {
    throw new Error("remake.character (bookId and image artifactId) is required when remake.enabled is true");
  }
  const check = await checkRemakeCharacter(books, config.character);
  if (!check.ok) throw new Error(`Invalid remake.character: ${check.reason}`);
}
