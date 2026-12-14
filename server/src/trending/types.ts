import type { TikTokPostScan } from "../posts/tiktok-post-scan.js";

export type TrendingVerdictKind =
  | "candid"
  | "staged"
  | "ad"
  | "news"
  | "show"
  | "performance"
  | "edit"
  | "animation"
  | "other";

export interface TrendingVerdict {
  kind: TrendingVerdictKind;
  fit: number;
  why: string;
  cover: boolean;
}

export interface TrendingVerdictEntry {
  key: string;
  at: string;
  attempts: number;
  verdict?: TrendingVerdict;
}

export type TrendingVerdictStore = Record<string, TrendingVerdictEntry>;

export interface TrendingCriteria {
  brief?: string;
  eventFocus?: string;
  minViews: number;
  maxAgeDays: number;
  maxDurationSeconds: number;
  judgeLimit: number;
}

export type TrendingEventStatus = "current" | "recent" | "approaching";

export interface TrendingCalendarEvent {
  id: string;
  name: string;
  thaiName: string;
  startDate: string;
  endDate: string;
  status: TrendingEventStatus;
  daysUntil: number;
  cues: string;
}

export interface TrendingEventContext {
  localDate: string;
  calendarEvents: TrendingCalendarEvent[];
  liveSignals: string[];
  manualFocus?: string;
}

export interface TrendingFunnel {
  seen: number;
  screened: Record<string, number>;
  candidates: number;
  checked: number;
  fit: number;
}

export interface TrendingRemakeCharacterRef {
  bookId: string;
  artifactId: string;
  description?: string;
}

export interface TrendingRemakeConfig {
  enabledAt?: string;
  enabled: boolean;
  character?: TrendingRemakeCharacterRef;
  ownHandle?: string;
}

export type TrendingRemakeAudioFit = "exact" | "trimmed" | "padded-silence" | "silent-source";

export interface TrendingRemakeAudioRecord {
  source: "source-window";
  sourceArtifactId: string;
  hasAudio: boolean;
  fit: TrendingRemakeAudioFit;
  takeDurationSeconds: number;
  sourceAudioDurationSeconds: number | null;
  replacedAt: string;
}

export type TrendingRemakeStepStage = "pending" | "generating" | "completed" | "failed" | "skipped";

export interface TrendingRemakeStepRecord {
  stage: TrendingRemakeStepStage;
  generatorCellId: string;
  cellId: string;
  artifactId: string;
  attempts: number;
  startedAt?: string;
  completedAt?: string;
  reason?: string;
}

export interface TrendingRemakeEditRecord extends TrendingRemakeStepRecord {
  audio?: TrendingRemakeAudioRecord;
}

export type TrendingRemakeCandidateSource = "delivered" | "runner-up" | "ranked";

export interface TrendingRemakePlan {
  captionTh: string;
  durationSeconds: number;
  trimStartSeconds?: number;
  trimEndSeconds?: number;
}

export interface TrendingRemakeClipRecord {
  videoId: string;
  rank: number;
  handle: string;
  source: TrendingRemakeCandidateSource;
  plan: TrendingRemakePlan;
  prepared: boolean;
  sourceArtifactId: string;
  sourceCellId: string;
  newSourceCell: boolean;
  workingArtifactId: string;
  workingCellId: string;
  firstFrameArtifactId: string;
  firstFrameCellId: string;
  frame: TrendingRemakeStepRecord;
  edit: TrendingRemakeEditRecord;
}

export interface TrendingRemakeFinishRecord {
  videoId: string;
  takeArtifactId: string;
  graphicsRequestId: string;
  attempts: number;
  graphicsArtifactId?: string;
  finishedArtifactId?: string;
  finishedCellId?: string;
  postCellId?: string;
  postAddress?: string;
  reason?: string;
}

export type TrendingRemakeStage =
  | "selecting"
  | "generating"
  | "waiting"
  | "completed"
  | "skipped"
  | "failed"
  | "stopped";

export interface TrendingRemakeCandidateRecord {
  videoId: string;
  rank: number;
  handle: string;
  source: TrendingRemakeCandidateSource;
  outcome: "selected" | "download-failed" | "rejected" | "error";
  reason: string;
  checkedAt: string;
}

export interface TrendingRemakeRecord {
  stage: TrendingRemakeStage;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  nextPollAt?: string;
  reason?: string;
  outageWaits?: number;
  freeStepFailures?: number;
  candidates: TrendingRemakeCandidateRecord[];
  characterArtifactId?: string;
  characterCellId?: string;
  clips?: TrendingRemakeClipRecord[];
  finished?: TrendingRemakeFinishRecord;
  selectedVideoId?: string;
}

export interface TrendingSchedule {
  scheduleId: string;
  platform: "tiktok";
  country: string;
  timezone: string;
  cutoffLocalTime: string;
  samplesPerDay: number;
  windowHours: number;
  topN: number;
  window: "trending" | "posted";
  excludePromoted: boolean;
  ranking: "views" | "consensus" | "authentic";
  criteria?: Partial<TrendingCriteria>;
  sources: { id: string; options?: Record<string, unknown> }[];
  downstream: { transcribe: boolean; translateTo: string[]; analyze: boolean };
  substituteFailures: boolean;
  retentionDays: number;
  archiveTopClips?: boolean;
  remake?: TrendingRemakeConfig;
  enabled: boolean;
  createdAt: string;
}

export interface Sighting {
  platform: "tiktok";
  videoId: string;
  url: string;
  author: { handle: string; id?: string; nickname?: string; followers?: number; verified?: boolean };
  caption: string;
  language?: string;
  originRegion?: string;
  createdAt: string;
  durationSeconds?: number;
  coverUrl?: string;
  kind?: "video" | "photo";
  aiGenerated?: boolean;
  feed?: string;
  metrics: { views: number; likes: number; comments?: number; shares?: number; saves?: number };
  windowViews?: number;
  fallback?: boolean;
  music?: { id?: string; title: string; author?: string; original?: boolean };
  isAd?: boolean;
  source: string;
  sourceRank: number;
  observedAt: string;
}

export interface SourceHealth {
  lastOk?: string;
  lastError?: string;
  lastCapturedAt?: string;
  retryAfter?: string;
}

export interface RankedVideo extends Sighting {
  rank: number;
  sources: string[];
  fallback: boolean;
  authentic?: {
    score: number;
    organic: number;
    verdict?: TrendingVerdict;
  };
}

export interface TrendingLedger {
  sightings: Sighting[];
  sourceHealth: Record<string, SourceHealth>;
  completedSlots: string[];
  sourceDetails?: Record<string, { capturedAt: string; longest: unknown[]; sounds: unknown[]; hashtags: unknown[] }>;
}

export interface TrendingSubstitution {
  videoId: string;
  substituteId?: string;
  at: string;
}

export type TrendingDownloadVia = "direct" | "exit";

export interface TrendingExitCheck {
  checkedAt: string;
  ok: boolean;
  country?: string;
  reason?: string;
}

export interface TrendingDownloadExit extends TrendingExitCheck {
  tried: boolean;
}

export interface TrendingDownloadRoute {
  via: TrendingDownloadVia;
  exit?: TrendingDownloadExit;
}

export interface TrendingRunRecord {
  date: string;
  cutAt: string;
  ranking?: TrendingSchedule["ranking"];
  funnel?: TrendingFunnel;
  eventContext?: TrendingEventContext;
  dayBookId: string;
  videos: RankedVideo[];
  runnersUp?: RankedVideo[];
  substitutions?: TrendingSubstitution[];
  completed?: boolean;
  cutCompletedAt?: string;
  notebookId?: string;
  downloads: {
    videoId: string;
    artifactId?: string;
    jobId?: string;
    queueJobId?: number;
    attempts?: number;
    nextRetryAt?: string;
    status: "pending" | "completed" | "failed";
    error?: string;
    via?: TrendingDownloadVia;
    exit?: TrendingDownloadExit;
    archivedAt?: string;
  }[];
  spend: number;
  errors: string[];
  remake?: TrendingRemakeRecord;
}

export interface TrendingHistoryEntry extends TrendingRunRecord {
  dayBookName: string;
  retainedAt: string;
  deletedAt?: string;
}

export interface TrendingRetentionState {
  lastDate: string;
  lastRunAt: string;
  deleted: { date: string; bookId: string; name: string }[];
  prunedLedgers: string[];
  errors: string[];
}

export interface TrendingPostScanState extends Omit<TikTokPostScan, "handle"> {
  lastDate: string | null;
  lastRunAt: string;
  handle: string | null;
}
