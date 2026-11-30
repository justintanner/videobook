import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  BOOK_AUTOMATION_PAUSED_KEY,
  SCHEMA_VERSION,
  type Engine,
} from "videobook-engine";
import { normalizeBookSlug } from "videobook-engine/book-slug";

export interface BookActivityFlags {
  hasPendingWork: boolean;
  hasScheduledPosts: boolean;
  hasPendingScheduledPosts: boolean;
  hasPostMetrics: boolean;
  hasTrendingSchedule: boolean;
  hasEnabledTrendingSchedule: boolean;
  automationPaused: boolean;
}

export interface BookIndexEntry extends BookActivityFlags {
  bookId: string;
  name: string;
  createdAt: number;
  artifactCount: number;
  notebookCount: number;
  fingerprint: string;
}

type BookProbeResult =
  | { kind: "indexed"; entry: BookIndexEntry }
  | { kind: "needs-open" };

interface ProbeRow {
  schema_version: unknown;
  book_count: unknown;
  book_id: unknown;
  name: unknown;
  created_at: unknown;
  artifact_count: unknown;
  notebook_count: unknown;
  has_outbox: unknown;
  has_active_jobs: unknown;
  has_pending_tasks: unknown;
  has_working_artifacts: unknown;
  has_active_executions: unknown;
  has_queued_plans: unknown;
  has_pending_usage: unknown;
  has_analyzing_subjects: unknown;
  has_post_metrics: unknown;
  scheduled_posts_json: unknown;
  trending_schedule_json: unknown;
  chains_json: unknown;
  goals_v2_json: unknown;
  goals_v1_json: unknown;
  automation_paused_json: unknown;
}

interface ReadOnlyStatement {
  get(...params: unknown[]): unknown;
}

interface ReadOnlyDatabase {
  prepare(sql: string): ReadOnlyStatement;
  close(): void;
}

type DatabaseSyncConstructor = new (
  path: string,
  options?: { readOnly?: boolean },
) => ReadOnlyDatabase;

const require = createRequire(import.meta.url);
let cachedDatabaseSync: DatabaseSyncConstructor | null = null;

function databaseSyncCtor(): DatabaseSyncConstructor {
  if (!cachedDatabaseSync) {
    const engineRequire = createRequire(require.resolve("videobook-engine/package.json"));
    cachedDatabaseSync = (engineRequire("@dolthub/doltlite") as {
      DatabaseSync: DatabaseSyncConstructor;
    }).DatabaseSync;
  }
  return cachedDatabaseSync;
}

const TERMINAL_CHAIN_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "awaiting-approval",
]);

const PROBE_SQL = `SELECT
  (SELECT version FROM engine_schema WHERE singleton = 1) AS schema_version,
  (SELECT COUNT(*) FROM book) AS book_count,
  (SELECT book_id FROM book LIMIT 1) AS book_id,
  (SELECT name FROM book LIMIT 1) AS name,
  (SELECT created_at FROM book LIMIT 1) AS created_at,
  (SELECT COUNT(*) FROM artifacts) AS artifact_count,
  (SELECT COUNT(*) FROM notebooks) AS notebook_count,
  EXISTS(SELECT 1 FROM runtime_commit_outbox) AS has_outbox,
  EXISTS(SELECT 1 FROM runtime_jobs WHERE state IN ('queued','running','completing')) AS has_active_jobs,
  EXISTS(SELECT 1 FROM runtime_pending_tasks) AS has_pending_tasks,
  EXISTS(SELECT 1 FROM runtime_artifact_views WHERE status = 'working') AS has_working_artifacts,
  EXISTS(SELECT 1 FROM notebook_cell_executions WHERE status IN ('queued','running','awaiting-output')) AS has_active_executions,
  EXISTS(SELECT 1 FROM notebook_run_plans WHERE status IN ('queued','running')) AS has_queued_plans,
  EXISTS(SELECT 1 FROM runtime_usage WHERE status = 'pending' AND external_id IS NOT NULL) AS has_pending_usage,
  EXISTS(SELECT 1 FROM artifact_metadata WHERE key = 'image-subject-map.v1' AND value_json LIKE '%"analyzing"%') AS has_analyzing_subjects,
  EXISTS(SELECT 1 FROM runtime_settings WHERE key LIKE 'application.post.v1.%' AND json_extract(value_json, '$.nextMetricAt') IS NOT NULL) AS has_post_metrics,
  (SELECT value_json FROM runtime_settings WHERE key = 'application.scheduled_posts.v1') AS scheduled_posts_json,
  (SELECT value_json FROM runtime_settings WHERE key = 'trending.schedule.v1') AS trending_schedule_json,
  (SELECT value_json FROM runtime_settings WHERE key = 'application.chain-runs.v1') AS chains_json,
  (SELECT value_json FROM runtime_settings WHERE key = 'application.goals.v2') AS goals_v2_json,
  (SELECT value_json FROM runtime_settings WHERE key = 'application.goals.v1') AS goals_v1_json,
  (SELECT value_json FROM runtime_settings WHERE key = ?) AS automation_paused_json`;

function parseJson(raw: unknown): unknown {
  if (typeof raw !== "string") return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function hasPendingScheduledPostsValue(value: unknown): boolean {
  return Array.isArray(value)
    && value.some((entry) =>
      entry !== null
      && typeof entry === "object"
      && (entry as { status?: unknown }).status === "pending");
}

function hasEnabledTrendingScheduleValue(value: unknown): boolean {
  return value !== null
    && typeof value === "object"
    && (value as { enabled?: unknown }).enabled === true;
}

export function hasOpenChainsValue(value: unknown): boolean {
  if (!value || typeof value !== "object" || !("runs" in value)) return false;
  const runs = (value as { runs?: unknown }).runs;
  if (!runs || typeof runs !== "object") return false;
  for (const run of Object.values(runs as Record<string, unknown>)) {
    if (!run || typeof run !== "object") continue;
    const status = (run as { status?: unknown }).status;
    if (typeof status === "string" && !TERMINAL_CHAIN_STATUSES.has(status)) {
      return true;
    }
  }
  return false;
}

function hasRunningGoalAutomationValue(
  goalsV2: unknown,
  goalsV1?: unknown,
): boolean {
  for (const store of [goalsV2, goalsV1]) {
    if (!store || typeof store !== "object") continue;
    for (const goal of Object.values(store as Record<string, unknown>)) {
      if (!goal || typeof goal !== "object") continue;
      const automation = (goal as { automation?: { status?: unknown } }).automation;
      if (automation?.status === "running") return true;
    }
  }
  return false;
}

async function sidecarSize(path: string): Promise<bigint> {
  try {
    return (await stat(path, { bigint: true })).size;
  } catch {
    return 0n;
  }
}

export async function catalogFingerprint(rootDir: string): Promise<string | null> {
  const dbPath = join(rootDir, "data", "videobook.db");
  try {
    const [info, walSize, journalSize] = await Promise.all([
      stat(dbPath, { bigint: true }),
      sidecarSize(`${dbPath}-wal`),
      sidecarSize(`${dbPath}-journal`),
    ]);
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${walSize}:${journalSize}`;
  } catch {
    return null;
  }
}

export async function probeBookRoot(
  rootDir: string,
  expectedBookId: string,
  knownFingerprint?: string,
): Promise<BookProbeResult> {
  const fingerprint = knownFingerprint ?? await catalogFingerprint(rootDir);
  if (!fingerprint) return { kind: "needs-open" };
  const dbPath = join(rootDir, "data", "videobook.db");
  let db: ReadOnlyDatabase | undefined;
  try {
    const DatabaseSync = databaseSyncCtor();
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare(PROBE_SQL).get(BOOK_AUTOMATION_PAUSED_KEY) as ProbeRow | undefined;
    if (!row) return { kind: "needs-open" };
    if (
      row.schema_version !== SCHEMA_VERSION
      || row.book_count !== 1
      || row.book_id !== expectedBookId
      || typeof row.name !== "string"
      || normalizeBookSlug(row.name) !== row.name
      || typeof row.created_at !== "number"
      || Boolean(row.has_outbox)
    ) {
      return { kind: "needs-open" };
    }
    const scheduledPosts = parseJson(row.scheduled_posts_json);
    const trendingSchedule = parseJson(row.trending_schedule_json);
    const chains = parseJson(row.chains_json);
    const goalsV2 = parseJson(row.goals_v2_json);
    const goalsV1 = parseJson(row.goals_v1_json);
    const automationPaused = parseJson(row.automation_paused_json) === true;
    const hasPendingWork = Boolean(
      row.has_active_jobs
      || row.has_pending_tasks
      || row.has_working_artifacts
      || row.has_active_executions
      || row.has_queued_plans
      || row.has_pending_usage
      || row.has_analyzing_subjects
      || hasOpenChainsValue(chains)
      || hasRunningGoalAutomationValue(goalsV2, goalsV1),
    );
    return {
      kind: "indexed",
      entry: {
        bookId: row.book_id,
        name: row.name,
        createdAt: row.created_at,
        artifactCount: Number(row.artifact_count ?? 0),
        notebookCount: Number(row.notebook_count ?? 0),
        fingerprint,
        hasPendingWork,
        hasScheduledPosts: Array.isArray(scheduledPosts) && scheduledPosts.length > 0,
        hasPendingScheduledPosts: hasPendingScheduledPostsValue(scheduledPosts),
        hasPostMetrics: Boolean(row.has_post_metrics),
        hasTrendingSchedule: Boolean(trendingSchedule && typeof trendingSchedule === "object"),
        hasEnabledTrendingSchedule: hasEnabledTrendingScheduleValue(trendingSchedule),
        automationPaused,
      },
    };
  } catch {
    return { kind: "needs-open" };
  } finally {
    db?.close();
  }
}

export function engineHasActiveWork(engine: Engine): boolean {
  if (engine.jobs.queue.count({ states: ["queued", "running", "completing"] }) > 0) {
    return true;
  }
  const pending = engine.jobs.pending.findAll();
  if (pending.ok && pending.value.length > 0) return true;
  const views = engine.jobs.artifactWork.list();
  if (views.ok && views.value.some((view) => view.status === "working")) return true;
  if (hasOpenChainsValue(engine.settings.get("application.chain-runs.v1"))) return true;
  if (hasRunningGoalAutomationValue(
    engine.settings.get("application.goals.v2"),
    engine.settings.get("application.goals.v1"),
  )) {
    return true;
  }
  if (engine.usage.recent(200).some((entry) =>
    entry.status === "pending" && entry.externalId !== null && entry.artifactId !== null)) {
    return true;
  }
  return false;
}

function engineHasPendingNotebookWork(engine: Engine): boolean {
  for (const notebook of engine.notebooks.list()) {
    const execution = notebook.execution ?? {};
    for (const state of Object.values(execution)) {
      if (
        state?.status === "queued"
        || state?.status === "running"
        || state?.status === "awaiting-output"
      ) {
        return true;
      }
    }
    if (notebook.notebookRunPlans?.some((plan) =>
      plan.status === "queued" || plan.status === "running")) {
      return true;
    }
  }
  return false;
}

export function inspectOpenEngineActivity(engine: Engine): BookActivityFlags {
  const scheduledPosts = engine.settings.get<unknown>("application.scheduled_posts.v1");
  const postsIndex = engine.settings.get<unknown>("application.posts.index.v1");
  const trendingSchedule = engine.settings.get<unknown>("trending.schedule.v1");
  const hasPostMetrics = Array.isArray(postsIndex)
    && postsIndex.some((id) => {
      if (typeof id !== "string") return false;
      const runtime = engine.settings.get<{ nextMetricAt?: unknown }>(`application.post.v1.${id}`);
      return typeof runtime?.nextMetricAt === "string" && runtime.nextMetricAt.length > 0;
    });
  return {
    hasPendingWork: engineHasActiveWork(engine) || engineHasPendingNotebookWork(engine),
    hasScheduledPosts: Array.isArray(scheduledPosts) && scheduledPosts.length > 0,
    hasPendingScheduledPosts: hasPendingScheduledPostsValue(scheduledPosts),
    hasPostMetrics,
    hasTrendingSchedule: Boolean(trendingSchedule && typeof trendingSchedule === "object"),
    hasEnabledTrendingSchedule: hasEnabledTrendingScheduleValue(trendingSchedule),
    automationPaused: engine.settings.get(BOOK_AUTOMATION_PAUSED_KEY) === true,
  };
}
