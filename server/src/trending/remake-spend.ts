import { BOOK_AUTOMATION_PAUSED_KEY, type Engine } from "videobook-engine";
import type { CostEstimate } from "@apicity/cost";
import { FLOW2API_DEFAULT_IMAGE_MODEL, FLOW2API_DEFAULT_VIDEO_MODEL } from "../media/flow2api-config.js";
import { MAX_FLOW_VIDEOS_PER_NIGHT, usesFlow } from "./remake-flow.js";
import { localDate, readRuns, readSchedule } from "./ledger.js";
import {
  HEYGEN_R2V_MODEL,
  isPaidAutomaticCut,
  MAX_REMAKE_CANDIDATES_CHECKED,
  remakeModelLabel,
  remakeModelSpec,
  resolveRemakeModels,
} from "./remake-config.js";
import type { TrendingRemakeModelId, TrendingRunRecord } from "./types.js";

export interface RemakeAttempt {
  night: string;
  usageId: string;
  artifactId: string;
  kind: "generation" | "keyframe" | "understanding" | "transcription" | "screening";
  model?: TrendingRemakeModelId;
  ordinal?: number;
  imageModel?: typeof FLOW2API_DEFAULT_IMAGE_MODEL;
  candidate?: string;
  at: string;
  estimateUsd: number;
  chargedUsd?: number;
  truncated?: boolean;
  requestId?: string;
}

function legacyGenerationKey(scheduleId: string, date: string): string {
  return `trending.remake.generation.${scheduleId}.${date}`;
}

function generationsMapKey(scheduleId: string, date: string): string {
  return `trending.remake.generations.${scheduleId}.${date}`;
}

function keyframeReceiptKey(scheduleId: string, date: string): string {
  return `trending.remake.keyframe.${scheduleId}.${date}`;
}

function modelOf(attempt: RemakeAttempt): TrendingRemakeModelId {
  return attempt.model ?? HEYGEN_R2V_MODEL;
}

function receiptKey(entry: RemakeAttempt): string {
  return entry.ordinal ? `${modelOf(entry)}#${entry.ordinal}` : modelOf(entry);
}

export function generationReceipts(control: Engine, scheduleId: string, date: string): RemakeAttempt[] {
  const map = control.settings.get<Record<string, RemakeAttempt>>(generationsMapKey(scheduleId, date));
  const legacy = control.settings.get<RemakeAttempt>(legacyGenerationKey(scheduleId, date));
  const merged = new Map<string, RemakeAttempt>();
  if (legacy) {
    const model = modelOf(legacy);
    merged.set(model, { ...legacy, model });
  }
  if (map && typeof map === "object") {
    for (const [key, entry] of Object.entries(map)) {
      if (!entry) continue;
      const model = (entry.model ?? key) as TrendingRemakeModelId;
      merged.set(receiptKey({ ...entry, model }), { ...entry, model });
    }
  }
  return [...merged.values()];
}

export function generationReceipt(
  control: Engine,
  scheduleId: string,
  date: string,
  model?: TrendingRemakeModelId,
  ordinal?: number,
): RemakeAttempt | undefined {
  const all = generationReceipts(control, scheduleId, date);
  if (model) return all.find((entry) => modelOf(entry) === model && (ordinal === undefined || entry.ordinal === ordinal));
  return all.find((entry) => modelOf(entry) === HEYGEN_R2V_MODEL) ?? (all.length === 1 ? all[0] : undefined);
}

export function hasGenerationReceipt(control: Engine, scheduleId: string, date: string): boolean {
  return generationReceipts(control, scheduleId, date).length > 0;
}

export function keyframeReceipt(control: Engine, scheduleId: string, date: string): RemakeAttempt | undefined {
  return control.settings.get<RemakeAttempt>(keyframeReceiptKey(scheduleId, date)) ?? undefined;
}

export function hasPaidRemakeWorkReceipt(control: Engine, scheduleId: string, date: string): boolean {
  return hasGenerationReceipt(control, scheduleId, date) || keyframeReceipt(control, scheduleId, date) !== undefined;
}

function attemptsForDate(control: Engine, scheduleId: string, date: string): RemakeAttempt[] {
  const candidates = control.settings.get<RemakeAttempt[]>(`trending.remake.attempts.${scheduleId}.${date}`) ?? [];
  const keyframe = keyframeReceipt(control, scheduleId, date);
  return [...candidates, ...(keyframe ? [keyframe] : []), ...generationReceipts(control, scheduleId, date)];
}

export function remakeSpendUsd(control: Engine, day: Engine, scheduleId: string, date: string): {
  understanding: number;
  keyframe?: number;
  generation: number;
} {
  let understanding = 0;
  let keyframe = 0;
  let hasKeyframe = false;
  let generation = 0;
  for (const attempt of attemptsForDate(control, scheduleId, date)) {
    const row = day.usage.read(attempt.usageId);
    const booked = row && row.status !== "pending" && (row.basis === "reported" || (row.basis === "estimated"
      && (row.status === "completed" || row.inputTokens !== null || row.outputTokens !== null)));
    const amount = (booked ? row.costUsd : null) ?? attempt.chargedUsd ?? 0;
    if (attempt.kind === "generation") {
      generation += amount;
    } else if (attempt.kind === "keyframe") {
      hasKeyframe = true;
      keyframe += amount;
    } else {
      understanding += amount;
    }
  }
  return hasKeyframe ? { understanding, keyframe, generation } : { understanding, generation };
}

export function pricedEstimate(quote: Pick<CostEstimate, "usd" | "warnings">): quote is typeof quote & { usd: number } {
  return typeof quote.usd === "number" && Number.isFinite(quote.usd) && quote.usd > 0 && !quote.warnings?.length;
}

function write(engine: Engine, key: string, value: unknown): void {
  const saved = engine.settings.set(key, value);
  if (!saved.ok) throw new Error(saved.error.message);
}

export function remakeSpend(
  control: Engine,
  day: Engine,
  scheduleId: string,
  run: TrendingRunRecord,
  now: () => Date,
  automatic: boolean,
) {
  const key = (date: string) => `trending.remake.attempts.${scheduleId}.${date}`;
  const legacyKey = legacyGenerationKey(scheduleId, run.date);
  const mapKey = generationsMapKey(scheduleId, run.date);
  const keyframeKey = keyframeReceiptKey(scheduleId, run.date);
  const candidates = (date: string) => control.settings.get<RemakeAttempt[]>(key(date)) ?? [];
  const attempts = (date = run.date) => attemptsForDate(control, scheduleId, date);

  const writeGenerationAttempt = (entry: RemakeAttempt) => {
    const model = modelOf(entry);
    const normalized: RemakeAttempt = { ...entry, model };
    const current = control.settings.get<Record<string, RemakeAttempt>>(mapKey) ?? {};
    write(control, mapKey, { ...current, [receiptKey(normalized)]: normalized });
    if (model === HEYGEN_R2V_MODEL) {
      write(control, legacyKey, normalized);
    }
  };

  const writeKeyframeAttempt = (entry: RemakeAttempt) => {
    write(control, keyframeKey, { ...entry, kind: "keyframe" });
  };

  const settle = () => {
    const entries = attempts();
    let candidatesChanged = false;
    for (const entry of entries) {
      const usage = day.usage.read(entry.usageId);
      if (usage?.status !== "completed" || !(usage.costUsd && usage.costUsd > 0) || entry.chargedUsd === usage.costUsd) continue;
      entry.chargedUsd = usage.costUsd;
      if (entry.kind === "generation") writeGenerationAttempt(entry);
      else if (entry.kind === "keyframe") writeKeyframeAttempt(entry);
      else candidatesChanged = true;
    }
    if (candidatesChanged) write(control, key(run.date), entries.filter((entry) => entry.kind !== "generation" && entry.kind !== "keyframe"));
    return entries;
  };

  const totals = () => {
    const entries = settle();
    const book = day.usage.rollup().totals;
    const booked = book.reportedUsd + book.estimatedUsd;
    let reserved = 0;
    let missingEstimates = 0;
    for (const entry of entries) {
      const row = day.usage.read(entry.usageId);
      if (row?.status === "completed" && row.costUsd && row.costUsd > 0) continue;
      reserved += entry.estimateUsd;
      if (!row?.estimateUsd) missingEstimates += entry.estimateUsd;
    }
    const accounted = book.actualUsd + book.estimateUsd - book.settledEstimateUsd + missingEstimates;
    return { recordedUsd: booked, pendingUsd: Math.max(reserved, book.pendingUsd, accounted - booked) };
  };

  const check = (
    kind: RemakeAttempt["kind"],
    quote: CostEstimate,
    candidate?: string,
    generationHeadroom?: number,
    model?: TrendingRemakeModelId | typeof FLOW2API_DEFAULT_IMAGE_MODEL,
    ordinal?: number,
  ) => {
    const schedule = readSchedule(control);
    if (!schedule?.enabled || schedule.scheduleId !== scheduleId || !schedule.remake?.enabled) throw new Error("Remake is switched off");
    if ([control, day].some((engine) => engine.settings.get(BOOK_AUTOMATION_PAUSED_KEY) === true)) throw new Error("Book automation is paused");
    const at = now();
    if (automatic && !isPaidAutomaticCut(schedule, run, readRuns(control), at)) throw new Error("Older cuts require an on-demand remake for paid steps");

    const night = localDate(at, schedule.timezone);
    const nightKey = `trending.remake.night.${scheduleId}.${night}`;
    const dates = control.settings.get<string[]>(nightKey) ?? [];
    const fromNight = (date: string) => attempts(date).filter((entry) => entry.night === night);
    const otherDates = dates.filter((date) => date !== run.date).flatMap(fromNight);
    const nightly = [...fromNight(run.date), ...otherDates];
    const flow = usesFlow(schedule.remake);
    if (flow || model === FLOW2API_DEFAULT_VIDEO_MODEL || model === FLOW2API_DEFAULT_IMAGE_MODEL) {
      const image = (kind === "keyframe" || kind === "screening") && model === FLOW2API_DEFAULT_IMAGE_MODEL;
      const video = kind === "generation" && model === FLOW2API_DEFAULT_VIDEO_MODEL;
      if (!flow || schedule.remake.models?.length !== 1 || (!image && !video)
        || quote.usd !== 0 || quote.source !== "free" || quote.warnings?.length) {
        throw new Error("Flow-only research permits only Flow2API Nano Banana 3 and Omni");
      }
      if (video) {
        if (!ordinal || !Number.isInteger(ordinal) || ordinal < 1 || ordinal > MAX_FLOW_VIDEOS_PER_NIGHT) {
          throw new Error("Invalid Flow2API take number");
        }
        if (nightly.filter((attempt) => attempt.model === model && attempt.kind === "generation").length >= MAX_FLOW_VIDEOS_PER_NIGHT) {
          throw new Error("Four Flow2API Omni videos have already been attempted this night");
        }
        if (generationReceipt(control, scheduleId, run.date, model, ordinal)) throw new Error("Flow2API take already attempted");
      }
      return { at, night, nightKey, dates, estimateUsd: 0 };
    }
    if (!pricedEstimate(quote)) throw new Error("A positive, warning-free cost estimate is required");
    const book = totals();
    const legacy = readRuns(control).filter((entry) => entry.remake?.generationAttempted
      && !hasGenerationReceipt(control, scheduleId, entry.date)
      && localDate(entry.remake.generationStartedAt ?? entry.remake.startedAt, schedule.timezone) === night);
    if (legacy.length) throw new Error("A generation from before spend tracking already used this night");
    const cap = schedule.remake.nightlyBudgetUsd;
    const charges = (entries: RemakeAttempt[]) => entries.reduce((sum, entry) => sum + (entry.chargedUsd ?? entry.estimateUsd), 0);
    const committed = Math.max(book.recordedUsd + book.pendingUsd + charges(otherDates), charges(nightly));
    const remaining = (cap ?? 0) - committed;
    if (nightly.some((entry) => entry.truncated)) throw new Error("Candidate understanding was truncated this night");
    const required = quote.usd + (generationHeadroom ?? 0);
    if (!Number.isFinite(remaining) || required > remaining + 1e-9) {
      const targetModel = model ?? HEYGEN_R2V_MODEL;
      const configuredModels = resolveRemakeModels(schedule.remake);
      const label = kind === "generation"
        ? remakeModelLabel(targetModel)
        : kind === "keyframe"
          ? generationHeadroom
            ? configuredModels.length > 1
              ? `Nano Banana 3 plus takes (${configuredModels.map(remakeModelLabel).join(" + ")})`
              : `Nano Banana 3 plus ${remakeModelLabel(configuredModels[0]!)}`
            : "Nano Banana 3"
          : generationHeadroom
            ? configuredModels.length > 1
              ? `Candidate plus 15s takes (${configuredModels.map(remakeModelLabel).join(" + ")})`
              : `Candidate plus 15s ${remakeModelLabel(configuredModels[0]!)}`
            : "Candidate";
      throw new Error(`${label} estimate ($${required.toFixed(2)}) exceeds remaining nightly budget ($${Math.max(0, remaining).toFixed(2)})`);
    }
    const entries = attempts();
    const allGenerations = [...nightly, ...entries].filter((entry) => entry.kind === "generation");
    const allKeyframes = [...nightly, ...entries].filter((entry) => entry.kind === "keyframe" && !entry.imageModel);
    if (kind === "generation") {
      const targetModel = model ?? HEYGEN_R2V_MODEL;
      if (allGenerations.some((entry) => modelOf(entry) === targetModel)) {
        throw new Error(`One ${remakeModelLabel(targetModel)} generation has already been attempted for this night or date`);
      }
    } else if (kind === "keyframe") {
      if (allKeyframes.length > 0) {
        throw new Error("One Nano Banana 3 keyframe generation has already been attempted for this night or date");
      }
    } else if (generationHeadroom !== undefined) {
      const configuredModels = resolveRemakeModels(schedule.remake);
      const blocked = configuredModels.find((configured) => allGenerations.some((entry) => modelOf(entry) === configured));
      if (blocked) {
        throw new Error(`One ${remakeModelLabel(blocked)} generation has already been attempted for this night or date`);
      }
      if (configuredModels.some((configured) => remakeModelSpec(configured).requiresKeyframeSwap) && allKeyframes.length > 0) {
        throw new Error("One Nano Banana 3 keyframe generation has already been attempted for this night or date");
      }
    }
    if ((kind === "understanding" || kind === "transcription") && (
      nightly.filter((entry) => entry.kind === kind).length >= MAX_REMAKE_CANDIDATES_CHECKED
      || entries.filter((entry) => entry.kind === kind).length >= MAX_REMAKE_CANDIDATES_CHECKED
      || entries.some((entry) => entry.kind === kind && entry.candidate === candidate)
    )) throw new Error("Candidate check limit reached");
    return { at, night, nightKey, dates, estimateUsd: quote.usd };
  };

  const reserve = (
    kind: RemakeAttempt["kind"],
    quote: CostEstimate,
    usageId: string,
    artifactId: string,
    candidate?: string,
    generationHeadroom?: number,
    model?: TrendingRemakeModelId | typeof FLOW2API_DEFAULT_IMAGE_MODEL,
    ordinal?: number,
  ) => {
    const { at, night, nightKey, dates, estimateUsd } = check(kind, quote, candidate, generationHeadroom, model, ordinal);
    if (!dates.includes(run.date)) write(control, nightKey, [...dates, run.date]);
    const targetModel = kind === "generation" && model !== FLOW2API_DEFAULT_IMAGE_MODEL ? (model ?? HEYGEN_R2V_MODEL) : undefined;
    const attempt: RemakeAttempt = {
      night,
      usageId,
      artifactId,
      kind,
      ...(targetModel ? { model: targetModel } : {}),
      ...(ordinal ? { ordinal } : {}),
      ...(model === FLOW2API_DEFAULT_IMAGE_MODEL ? { imageModel: model } : {}),
      estimateUsd,
      at: at.toISOString(),
      ...(candidate ? { candidate } : {}),
    };
    if (kind === "generation") writeGenerationAttempt(attempt);
    else if (kind === "keyframe") writeKeyframeAttempt(attempt);
    else write(control, key(run.date), [...candidates(run.date), attempt]);
  };

  const accepted = (requestId: string, model: TrendingRemakeModelId = HEYGEN_R2V_MODEL, ordinal?: number) => {
    const generation = generationReceipt(control, scheduleId, run.date, model, ordinal);
    if (generation && !generation.requestId) {
      writeGenerationAttempt({ ...generation, requestId });
    }
  };

  const keyframeAccepted = (requestId: string) => {
    const keyframe = keyframeReceipt(control, scheduleId, run.date);
    if (keyframe && !keyframe.requestId) {
      writeKeyframeAttempt({ ...keyframe, requestId });
    }
  };

  const truncated = (candidate: string) => write(control, key(run.date), candidates(run.date).map((entry) =>
    entry.kind === "understanding" && entry.candidate === candidate ? { ...entry, truncated: true } : entry));

  return {
    check,
    reserve,
    totals,
    accepted,
    keyframeAccepted,
    truncated,
    keyframe: () => keyframeReceipt(control, scheduleId, run.date),
    generation: (model?: TrendingRemakeModelId, ordinal?: number) => generationReceipt(control, scheduleId, run.date, model, ordinal),
    generations: () => generationReceipts(control, scheduleId, run.date),
  };
}
