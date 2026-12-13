import { createHash } from "node:crypto";
import { ENGINE_ERROR_CODES, type Engine } from "videobook-engine";

const EVENTS = [
  "mcp", "server-listening", "shutdown-complete", "shutdown-failed", "startup-failed",
  "book-open", "book-open-slow", "book-open-failed", "book-cleanup-failed", "book-catalog-gc", "provider-poll-failed", "machgen-billing-failed",
  "ace-server-exited", "scheduled-post-failed", "scheduled-post-rearm-failed",
  "generation-record-failed", "generation-update-failed", "generation-list-failed",
  "provider-task-record-failed", "har-capture-failed",
  "prompt-record-failed",
  "waveform-empty", "waveform-failed", "heartbeat-failed",
  "overlay-skipped", "kie-upload-fallback",
  "kie-upload-unconfigured", "fal-upload-fallback", "fal-upload-unconfigured",
  "alibaba-upload-fallback", "alibaba-upload-unconfigured", "suggest-cuts-dropped",
  "suggest-sfx-dropped", "transcribe-soft-fail", "render-transcript-copy-failed", "post-record-failed", "post-cell-failed",
  "process-video-enqueue-failed", "waveform-write-failed", "timeline-reencode",
  "pad-video-started", "video-analysis-failed", "description-truncated",
  "description-cache-failed", "watermark-placement-fallback", "waveform-enqueue-failed",
  "poster-enqueue-failed", "proxy-assessment-enqueue-failed", "duration-backfill-enqueue-failed",
  "watermark-probe-fallback", "generation-error-clear-failed", "generation-model-memory-write-failed",
  "timeline-orientation-failed",
  "generation-cost-estimate", "job-error", "semantic-index-deferred",
  "tag-asset-failed", "voice-session-closed",
  "caption-preparation-continue-failed", "caption-transcript-publish-failed",
  "model-unresolvable", "trending-sample-failed", "trending-cut-failed",
  "trending-judge-failed", "trending-retention-failed", "trending-post-scan-failed", "trending-remake-failed", "remake-history-marker-write-failed",
] as const;
export type DiagnosticEvent = typeof EVENTS[number];
const events = new Set<string>(EVENTS);
const errorCodes = new Set<string>([
  ...ENGINE_ERROR_CODES, "UNKNOWN", "ENOENT", "EACCES", "EPERM", "ENOSPC",
  "EIO", "EMFILE", "ENFILE", "ENOMEM", "ECONNREFUSED", "ECONNRESET",
  "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EADDRINUSE", "EADDRNOTAVAIL", "ABORT_ERR",
]);
const names = { tool: new Set<string>(), jobType: new Set<string>(), model: new Set<string>() };
const NAME_PATTERNS: Record<keyof typeof names, RegExp> = {
  tool: /^[a-z][a-z0-9_]{0,95}$/,
  jobType: /^[a-z][a-z0-9_]{0,95}$/,
  model: /^[a-z][a-z0-9-]{0,31}:[a-z0-9][a-z0-9._/-]{0,159}$/,
};

export function registerDiagnosticName(kind: keyof typeof names, name: string): void {
  if (typeof name === "string" && NAME_PATTERNS[kind].test(name)) names[kind].add(name);
}

export interface DiagnosticFields {
  cleanupKey?: string;
  error?: unknown;
  errorCode?: string;
  bookId?: string;
  assetId?: string;
  artifactId?: string;
  notebookId?: string;
  cellId?: string;
  outputCellId?: string;
  generationId?: string;
  scheduleId?: string;
  operationId?: string;
  runId?: string;
  jobId?: string | number;
  tool?: string;
  jobType?: string;
  model?: string;
  durationMs?: number;
  bytesBefore?: number;
  bytesAfter?: number;
  count?: number;
  limit?: number;
  warningCount?: number;
  targetFps?: number;
  exitCode?: number | null;
  signal?: string | null;
  port?: number;
  status?: "ok" | "error";
  modality?: "visual" | "audio" | "metadata";
  available?: boolean;
  detached?: boolean;
  rolledBack?: boolean;
  reason?: string;
  provider?: string;
  stage?: string;
  voiceModel?: string;
  inputTokens?: number;
  outputTokens?: number;
}

function ownValue(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  try { return Object.getOwnPropertyDescriptor(value, key)?.value; }
  catch { return undefined; }
}

export function diagnosticErrorCode(error: unknown): string {
  for (const value of [ownValue(error, "code"), ownValue(ownValue(error, "error"), "code")]) {
    if (typeof value === "string" && errorCodes.has(value)) return value;
  }
  return "UNKNOWN";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLEANUP_KEYS = new Set([
  "notebooks", "artifact_metadata", "book_metadata", "runtime_settings", "goal-generation-lineage",
  "application.goal.remix-preferences.v1", "application.cleanups.goals-music.v2",
]);
const CLEANUP_FAMILIES = new Set([
  "goal.assembly", "goal.reference", "goal.quality.attempt", "analysis.goal-source-evidence",
  "analysis.goal-output-quality", "analysis.index", "music.analysis", "music.sections", "music.rhythm",
]);

function diagnosticCleanupKey(key: string): string {
  if (CLEANUP_KEYS.has(key)) return key;
  const dot = key.lastIndexOf(".");
  const suffix = key.slice(dot + 1);
  const isId = (suffix.length === 36 && UUID.test(suffix)) || /^[0-9a-f]{64}$/.test(suffix);
  if (CLEANUP_FAMILIES.has(key.slice(0, dot)) && isId) return key;
  return `sha256:${createHash("sha256").update(key).digest("hex")}`;
}

const UUID_FIELDS = ["bookId", "assetId", "artifactId", "notebookId", "cellId", "outputCellId",
  "generationId", "scheduleId", "operationId", "runId"] as const;
const NUMBER_FIELDS = ["durationMs", "bytesBefore", "bytesAfter", "count", "limit", "warningCount", "targetFps", "inputTokens", "outputTokens"] as const;
const ENUM_FIELDS = {
  voiceModel: ["gpt-realtime-2.1-mini", "gpt-realtime-2.1", "gpt-realtime-mini", "gpt-realtime", "grok-voice-think-fast-2.0", "grok-voice-latest"],
  status: ["ok", "error"],
  modality: ["visual", "audio", "metadata"],
  reason: ["unbounded", "zero", "missing-adapter", "missing-rates", "missing-selector", "estimator-threw", "estimate-error"],
  provider: ["kie", "fal", "alibaba", "elevenlabs", "openai", "anthropic", "kimicoding", "xai", "acestep", "machgen", "wavespeed", "nunchux", "google", "flow2api"],
  stage: ["submit-kie", "submit-queued-kie", "submit-veo", "index-progressive"],
  signal: ["SIGTERM", "SIGKILL", "SIGINT", "SIGABRT", "SIGSEGV", "SIGBUS", "SIGILL", "SIGFPE", "SIGHUP"],
} as const;

export function diagnosticRecord(event: DiagnosticEvent, fields: DiagnosticFields = {}): Record<string, unknown> {
  const result: Record<string, unknown> = { event: events.has(event) ? event : "unknown-event" };
  const cleanupKey = ownValue(fields, "cleanupKey");
  if (event === "book-cleanup-failed" && typeof cleanupKey === "string") result.cleanupKey = diagnosticCleanupKey(cleanupKey);
  for (const key of UUID_FIELDS) {
    const value = ownValue(fields, key);
    if (typeof value === "string" && value.length === 36 && UUID.test(value)) result[key] = value;
  }
  for (const key of NUMBER_FIELDS) {
    const value = ownValue(fields, key);
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) result[key] = value;
  }
  for (const key of ["available", "detached", "rolledBack"] as const) {
    const value = ownValue(fields, key);
    if (typeof value === "boolean") result[key] = value;
  }
  for (const key of Object.keys(ENUM_FIELDS) as Array<keyof typeof ENUM_FIELDS>) {
    const value = ownValue(fields, key);
    if (typeof value === "string" && (ENUM_FIELDS[key] as readonly string[]).includes(value)) result[key] = value;
  }
  for (const key of ["tool", "jobType", "model"] as const) {
    const value = ownValue(fields, key);
    if (typeof value === "string" && names[key].has(value)) result[key] = value;
  }
  const jobId = ownValue(fields, "jobId");
  if ((typeof jobId === "number" && Number.isSafeInteger(jobId) && jobId >= 0)
    || (typeof jobId === "string" && jobId.length === 36 && UUID.test(jobId))) result.jobId = jobId;
  for (const [key, min, max] of [["exitCode", -255, 255], ["port", 1, 65535]] as const) {
    const value = ownValue(fields, key);
    if (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max) result[key] = value;
  }
  const error = ownValue(fields, "error");
  const code = ownValue(fields, "errorCode");
  if (error !== undefined || code !== undefined) {
    result.errorCode = typeof code === "string" && errorCodes.has(code) ? code : diagnosticErrorCode(error);
  }
  return result;
}

export async function appendDiagnostic(engine: Engine, event: DiagnosticEvent, fields: DiagnosticFields): Promise<void> {
  const record = diagnosticRecord(event, fields);
  await engine.logs.append(String(record.event), record);
}
