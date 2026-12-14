import { createHash } from "node:crypto";
import type { Engine } from "videobook-engine";
import { normalizeBookSlug } from "videobook-engine/book-slug";
import { researchSpendSettings } from "./research-spend.js";
import type {
  RankedVideo, SourceHealth, TrendingHistoryEntry, TrendingLedger, TrendingPostScanState, TrendingRetentionState,
  TrendingRunRecord, TrendingSchedule, TrendingVerdictStore,
} from "./types.js";

const chains = new WeakMap<Engine, Promise<unknown>>();

function serialize<T>(engine: Engine, update: () => T): Promise<T> {
  const next = (chains.get(engine) ?? Promise.resolve()).then(update);
  chains.set(engine, next.catch(() => {}));
  return next;
}

function write(engine: Engine, key: string, value: unknown): void {
  const result = engine.settings.set(key, value);
  if (!result.ok) throw new Error(result.error.message);
}

function validateLocalDate(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(Date.parse(date))
    || new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error(`Invalid local date: ${date}`);
  }
  return date;
}

function countrySlug(country: string): string {
  if (!/^[a-z]{2}$/i.test(country)) throw new Error("Country must be an ISO alpha-2 code");
  return country.toLowerCase();
}

export function controlBookSlug(country: string): string {
  return normalizeBookSlug(`tiktok-${countrySlug(country)}-research`);
}

export function dayBookSlug(country: string, date: string): string {
  return normalizeBookSlug(`tiktok-${countrySlug(country)}-${validateLocalDate(date)}`);
}

export function localDate(at: string | Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(at));
  const part = (type: string): string => parts.find((value) => value.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function retentionStart(date: string, retentionDays: number): string | undefined {
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) return undefined;
  return new Date(Date.parse(validateLocalDate(date)) - retentionDays * 86_400_000).toISOString().slice(0, 10);
}

export function readSchedule(engine: Engine): TrendingSchedule | undefined {
  return engine.settings.get<TrendingSchedule>("trending.schedule.v1") ?? undefined;
}

export function writeSchedule(engine: Engine, schedule: TrendingSchedule): Promise<void> {
  return serialize(engine, () => {
    const previous = readSchedule(engine);
    if (schedule.remake?.enabled) {
      const enabledAt = previous?.scheduleId === schedule.scheduleId && previous.remake?.enabled && previous.enabled ? previous.remake.enabledAt : undefined;
      schedule = { ...schedule, remake: { ...schedule.remake, enabledAt: enabledAt ?? schedule.remake.enabledAt ?? new Date().toISOString() } };
    }
    write(engine, "trending.schedule.v1", researchSpendSettings(schedule));
  });
}

export function initializeRemakeEnabledAt(engine: Engine, now: Date): Promise<TrendingSchedule | undefined> {
  return serialize(engine, () => {
    const current = readSchedule(engine);
    if (!current?.enabled || !current.remake?.enabled || current.remake.enabledAt) return current;
    const updated = { ...current, remake: { ...current.remake, enabledAt: now.toISOString() } };
    write(engine, "trending.schedule.v1", updated);
    return updated;
  });
}

export function cutLedgerDates(schedule: TrendingSchedule, cutAt: string): string[] {
  const dates = new Set<string>();
  const window = Math.max(48, schedule.windowHours);
  for (let hour = 0; hour <= Math.max(window + 24, 8 * 24); hour += 1) {
    dates.add(localDate(new Date(Date.parse(cutAt) - hour * 3_600_000), schedule.timezone));
  }
  return [...dates];
}

function ledgerKey(date: string): string {
  return `trending.ledger.${validateLocalDate(date)}`;
}

function readLedgerDates(engine: Engine): string[] {
  return engine.settings.get<string[]>("trending.ledgers.v1") ?? [];
}

export function readLedger(engine: Engine, date: string): TrendingLedger {
  return engine.settings.get<TrendingLedger>(ledgerKey(date))
    ?? { sightings: [], sourceHealth: {}, completedSlots: [] };
}

export function updateLedger(
  engine: Engine, date: string, update: (ledger: TrendingLedger) => TrendingLedger,
): Promise<void> {
  return serialize(engine, () => {
    const ledger = update(readLedger(engine, date));
    const dates = readLedgerDates(engine);
    if (!dates.includes(date)) write(engine, "trending.ledgers.v1", [...dates, date].sort());
    write(engine, ledgerKey(date), ledger);
  });
}

export function pruneLedgers(engine: Engine, before: string): Promise<string[]> {
  return serialize(engine, () => {
    validateLocalDate(before);
    const dates = readLedgerDates(engine);
    const expired = dates.filter((date) => date < before);
    for (const date of expired) {
      const deleted = engine.settings.delete(ledgerKey(date));
      if (!deleted.ok) throw new Error(deleted.error.message);
    }
    if (expired.length > 0) write(engine, "trending.ledgers.v1", dates.filter((date) => date >= before));
    return expired;
  });
}

export function readRuns(engine: Engine): TrendingRunRecord[] {
  return engine.settings.get<TrendingRunRecord[]>("trending.runs.v1") ?? [];
}

export function writeRun(engine: Engine, run: TrendingRunRecord): Promise<void> {
  return updateRun(engine, run.date, (current) => ({ ...run, ...(current?.remake ? { remake: current.remake } : {}) }));
}

export function updateRun(engine: Engine, date: string, update: (current: TrendingRunRecord | undefined) => TrendingRunRecord): Promise<void> {
  validateLocalDate(date);
  return serialize(engine, () => {
    const runs = readRuns(engine);
    const current = runs.find((entry) => entry.date === date);
    write(engine, "trending.runs.v1", [...runs.filter((entry) => entry.date !== date), update(current)]);
  });
}

function remakePoolKey(date: string): string {
  return `trending.remake-pool.${validateLocalDate(date)}`;
}

export function readRemakePool(engine: Engine, date: string): RankedVideo[] {
  return engine.settings.get<RankedVideo[]>(remakePoolKey(date)) ?? [];
}

export function writeRemakePool(engine: Engine, date: string, videos: readonly RankedVideo[]): Promise<void> {
  const key = remakePoolKey(date);
  return serialize(engine, () => {
    if (videos.length === 0) {
      const deleted = engine.settings.delete(key);
      if (!deleted.ok) throw new Error(deleted.error.message);
      return;
    }
    write(engine, key, [...videos]);
  });
}

export function removeRun(engine: Engine, date: string): Promise<void> {
  const poolKey = remakePoolKey(date);
  return serialize(engine, () => {
    write(engine, "trending.runs.v1", readRuns(engine).filter((entry) => entry.date !== date));
    const deleted = engine.settings.delete(poolKey);
    if (!deleted.ok) throw new Error(deleted.error.message);
  });
}

export function readHistory(engine: Engine): TrendingHistoryEntry[] {
  return engine.settings.get<TrendingHistoryEntry[]>("trending.history.v1") ?? [];
}

export function remadeVideoIds(engine: Engine, date: string): Set<string> {
  const remade = new Set<string>();
  for (const entry of [...readRuns(engine), ...readHistory(engine)]) {
    if (entry.date === date || !entry.remake) continue;
    if (entry.remake.selectedVideoId) remade.add(entry.remake.selectedVideoId);
    for (const clip of entry.remake.clips ?? []) remade.add(clip.videoId);
  }
  return remade;
}

export function writeHistory(engine: Engine, entry: TrendingHistoryEntry): Promise<void> {
  validateLocalDate(entry.date);
  return serialize(engine, () => write(engine, "trending.history.v1", [
    ...readHistory(engine).filter((previous) => previous.date !== entry.date), entry,
  ].sort((left, right) => left.date.localeCompare(right.date))));
}

export function readRetention(engine: Engine): TrendingRetentionState | undefined {
  return engine.settings.get<TrendingRetentionState>("trending.retention.v1") ?? undefined;
}

export function writeRetention(engine: Engine, state: TrendingRetentionState): Promise<void> {
  return serialize(engine, () => write(engine, "trending.retention.v1", state));
}

export function readPostScan(engine: Engine): TrendingPostScanState | undefined {
  return engine.settings.get<TrendingPostScanState>("trending.post-scan.v1") ?? undefined;
}

export function writePostScan(engine: Engine, state: TrendingPostScanState): Promise<void> {
  return serialize(engine, () => write(engine, "trending.post-scan.v1", state));
}

export function readSourceHealth(engine: Engine): Record<string, SourceHealth> {
  return engine.settings.get<Record<string, SourceHealth>>("trending.source-health.v1") ?? {};
}

export function writeSourceHealth(engine: Engine, source: string, health: SourceHealth): Promise<void> {
  return serialize(engine, () => write(engine, "trending.source-health.v1", {
    ...readSourceHealth(engine), [source]: health,
  }));
}

const VERDICTS_KEY = "trending.verdicts.v1";
const MS_PER_DAY = 86_400_000;

export function verdictCacheKey(brief: string, model: string, version: string): string {
  return createHash("sha256")
    .update(JSON.stringify([version, model, brief]))
    .digest("hex")
    .slice(0, 16);
}

export function readVerdicts(engine: Engine): TrendingVerdictStore {
  return engine.settings.get<TrendingVerdictStore>(VERDICTS_KEY) ?? {};
}

function pruneVerdicts(store: TrendingVerdictStore, maxAgeDays: number, nowMs: number): TrendingVerdictStore {
  const retentionDays = Math.max(0, maxAgeDays) + 2;
  const cutoffMs = nowMs - retentionDays * MS_PER_DAY;
  const kept: TrendingVerdictStore = {};
  for (const [videoId, entry] of Object.entries(store)) {
    const atMs = Date.parse(entry.at);
    if (Number.isFinite(atMs) && atMs >= cutoffMs) {
      kept[videoId] = entry;
    }
  }
  return kept;
}

export function updateVerdicts(
  engine: Engine,
  options: { maxAgeDays: number; now?: string | Date },
  update: (verdicts: TrendingVerdictStore) => TrendingVerdictStore,
): Promise<TrendingVerdictStore> {
  return serialize(engine, () => {
    const nowMs = options.now === undefined
      ? Date.now()
      : (options.now instanceof Date ? options.now.getTime() : Date.parse(options.now));
    if (!Number.isFinite(nowMs)) throw new Error("Invalid verdict timestamp");
    const next = pruneVerdicts(update(readVerdicts(engine)), options.maxAgeDays, nowMs);
    write(engine, VERDICTS_KEY, next);
    return next;
  });
}
