import { BOOK_AUTOMATION_PAUSED_KEY, type Engine } from "videobook-engine";
import type { CostEstimate } from "@apicity/cost";
import { localDate, readRuns, readSchedule } from "./ledger.js";
import { isPaidAutomaticCut, MAX_REMAKE_CANDIDATES_CHECKED } from "./remake-config.js";
import type { TrendingRunRecord } from "./types.js";

interface Attempt {
  night: string;
  usageId: string;
  artifactId: string;
  kind: "generation" | "understanding";
  candidate?: string;
  at: string;
  estimateUsd: number;
  chargedUsd?: number;
  truncated?: boolean;
  requestId?: string;
}

export function generationReceipt(control: Engine, scheduleId: string, date: string): Attempt | undefined {
  return control.settings.get<Attempt>(`trending.remake.generation.${scheduleId}.${date}`) ?? undefined;
}

function attemptsForDate(control: Engine, scheduleId: string, date: string): Attempt[] {
  const candidates = control.settings.get<Attempt[]>(`trending.remake.attempts.${scheduleId}.${date}`) ?? [];
  const generation = generationReceipt(control, scheduleId, date);
  return generation ? [...candidates, generation] : candidates;
}

export function remakeSpendUsd(control: Engine, day: Engine, scheduleId: string, date: string) {
  const costs = { understanding: 0, generation: 0 };
  for (const attempt of attemptsForDate(control, scheduleId, date)) {
    const row = day.usage.read(attempt.usageId);
    const booked = row && row.status !== "pending" && (row.basis === "reported" || (row.basis === "estimated"
      && (row.status === "completed" || row.inputTokens !== null || row.outputTokens !== null)));
    costs[attempt.kind] += (booked ? row.costUsd : null) ?? attempt.chargedUsd ?? 0;
  }
  return costs;
}

export function pricedEstimate(quote: Pick<CostEstimate, "usd" | "warnings">): quote is typeof quote & { usd: number } {
  return typeof quote.usd === "number" && Number.isFinite(quote.usd) && quote.usd > 0 && !quote.warnings?.length;
}

function write(engine: Engine, key: string, value: unknown): void {
  const saved = engine.settings.set(key, value);
  if (!saved.ok) throw new Error(saved.error.message);
}

export function remakeSpend(control: Engine, day: Engine, scheduleId: string, run: TrendingRunRecord, now: () => Date, automatic: boolean) {
  const key = (date: string) => `trending.remake.attempts.${scheduleId}.${date}`;
  const generationKey = `trending.remake.generation.${scheduleId}.${run.date}`;
  const candidates = (date: string) => control.settings.get<Attempt[]>(key(date)) ?? [];
  const attempts = (date = run.date) => attemptsForDate(control, scheduleId, date);
  const settle = () => {
    const entries = attempts();
    let candidatesChanged = false;
    for (const entry of entries) {
      const usage = day.usage.read(entry.usageId);
      if (usage?.status !== "completed" || !(usage.costUsd && usage.costUsd > 0) || entry.chargedUsd === usage.costUsd) continue;
      entry.chargedUsd = usage.costUsd;
      if (entry.kind === "generation") write(control, generationKey, entry);
      else candidatesChanged = true;
    }
    if (candidatesChanged) write(control, key(run.date), entries.filter((entry) => entry.kind === "understanding"));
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
  const check = (kind: Attempt["kind"], quote: CostEstimate, candidate?: string, generationHeadroom?: number) => {
    const schedule = readSchedule(control);
    if (!schedule?.enabled || schedule.scheduleId !== scheduleId || !schedule.remake?.enabled) throw new Error("Remake is switched off");
    if ([control, day].some((engine) => engine.settings.get(BOOK_AUTOMATION_PAUSED_KEY) === true)) throw new Error("Book automation is paused");
    const at = now();
    if (automatic && !isPaidAutomaticCut(schedule, run, readRuns(control), at)) throw new Error("Older cuts require an on-demand remake for paid steps");
    if (!pricedEstimate(quote)) throw new Error("A positive, warning-free cost estimate is required");
    const night = localDate(at, schedule.timezone);
    const nightKey = `trending.remake.night.${scheduleId}.${night}`;
    const dates = control.settings.get<string[]>(nightKey) ?? [];
    const book = totals();
    const fromNight = (date: string) => attempts(date).filter((entry) => entry.night === night);
    const otherDates = dates.filter((date) => date !== run.date).flatMap(fromNight);
    const nightly = [...fromNight(run.date), ...otherDates];
    const legacy = readRuns(control).filter((entry) => entry.remake?.generationAttempted
      && !generationReceipt(control, scheduleId, entry.date)
      && localDate(entry.remake.generationStartedAt ?? entry.remake.startedAt, schedule.timezone) === night);
    if (legacy.length) throw new Error("A generation from before spend tracking already used this night");
    const cap = schedule.remake.nightlyBudgetUsd;
    const charges = (entries: Attempt[]) => entries.reduce((sum, entry) => sum + (entry.chargedUsd ?? entry.estimateUsd), 0);
    const committed = Math.max(book.recordedUsd + book.pendingUsd + charges(otherDates), charges(nightly));
    const remaining = (cap ?? 0) - committed;
    if (nightly.some((entry) => entry.truncated)) throw new Error("Candidate understanding was truncated this night");
    const required = quote.usd + (generationHeadroom ?? 0);
    if (!Number.isFinite(remaining) || required > remaining + 1e-9) {
      const label = kind === "generation" ? "HeyGen" : generationHeadroom ? "Candidate plus 15s HeyGen" : "Candidate";
      throw new Error(`${label} estimate ($${required.toFixed(2)}) exceeds remaining nightly budget ($${Math.max(0, remaining).toFixed(2)})`);
    }
    const entries = attempts();
    if ((kind === "generation" || generationHeadroom !== undefined) && [...nightly, ...entries].some((entry) => entry.kind === "generation")) {
      throw new Error("One HeyGen generation has already been attempted for this night or date");
    }
    if (kind === "understanding" && (nightly.filter((entry) => entry.kind === kind).length >= MAX_REMAKE_CANDIDATES_CHECKED
      || entries.filter((entry) => entry.kind === kind).length >= MAX_REMAKE_CANDIDATES_CHECKED
      || entries.some((entry) => entry.candidate === candidate))) throw new Error("Candidate check limit reached");
    return { at, night, nightKey, dates, estimateUsd: quote.usd };
  };
  const reserve = (kind: Attempt["kind"], quote: CostEstimate, usageId: string, artifactId: string, candidate?: string, generationHeadroom?: number) => {
    const { at, night, nightKey, dates, estimateUsd } = check(kind, quote, candidate, generationHeadroom);
    if (!dates.includes(run.date)) write(control, nightKey, [...dates, run.date]);
    const attempt: Attempt = { night, usageId, artifactId, kind, estimateUsd, at: at.toISOString(), ...(candidate ? { candidate } : {}) };
    if (kind === "generation") write(control, generationKey, attempt);
    else write(control, key(run.date), [...candidates(run.date), attempt]);
  };
  const accepted = (requestId: string) => {
    const generation = generationReceipt(control, scheduleId, run.date);
    if (generation && !generation.requestId) {
      generation.requestId = requestId;
      write(control, generationKey, generation);
    }
  };
  const truncated = (candidate: string) => write(control, key(run.date), candidates(run.date).map((entry) =>
    entry.candidate === candidate ? { ...entry, truncated: true } : entry));
  return { check, reserve, totals, accepted, truncated, generation: () => generationReceipt(control, scheduleId, run.date) };
}
