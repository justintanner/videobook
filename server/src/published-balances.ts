import { readFile } from "node:fs/promises";

/**
 * Provider balances another process already read. VIDEOBOOK_PROVIDER_BALANCES_FILE
 * names a JSON snapshot that a host's collector refreshes, so Videobook and the
 * host's other tools show one reading instead of each calling every provider.
 * Without the variable, or without a usable file, Videobook reads its own.
 */
export interface PublishedBalance {
  id: string;
  label: string;
  unit: "USD" | "credits" | "characters";
  remaining: number | null;
  limit: number | null;
  resetsAt: string | null;
  plan: string;
  state: "ok" | "stale" | "error";
  readAt: string | null;
}

/** Three missed hourly rounds: the collector has stopped, so its figures are not current. */
const MAX_AGE_MS = 3 * 60 * 60 * 1000;
const UNITS: ReadonlySet<unknown> = new Set(["USD", "credits", "characters"]);
const STATES: ReadonlySet<unknown> = new Set(["ok", "stale", "error"]);

function amount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function date(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}

function parseBalance(value: unknown): PublishedBalance[] {
  if (value === null || typeof value !== "object") return [];
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof row.label !== "string" || !UNITS.has(row.unit) || !STATES.has(row.state)) return [];
  return [{
    id: row.id,
    label: row.label,
    unit: row.unit as PublishedBalance["unit"],
    remaining: amount(row.remaining),
    limit: amount(row.limit),
    resetsAt: date(row.resets_at),
    plan: typeof row.plan === "string" ? row.plan : "",
    state: row.state as PublishedBalance["state"],
    readAt: date(row.read_at),
  }];
}

export async function readPublishedBalances(
  path = process.env.VIDEOBOOK_PROVIDER_BALANCES_FILE?.trim(),
): Promise<PublishedBalance[]> {
  if (!path) return [];
  try {
    const snapshot = JSON.parse(await readFile(path, "utf8")) as { version?: unknown; updated_at?: unknown; providers?: unknown };
    const updated = date(snapshot.updated_at);
    if (snapshot.version !== 1 || !updated || Date.now() - Date.parse(updated) >= MAX_AGE_MS) return [];
    return Array.isArray(snapshot.providers) ? snapshot.providers.flatMap(parseBalance) : [];
  } catch {
    return [];
  }
}
