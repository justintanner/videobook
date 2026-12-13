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

export type TrendingRemakeModelId =
  | "flow2api:omni-1.2-flash"
  | "kie:google/gemini-omni-flash-1-2"
  | "kie:minimax-h3/reference-to-video"
  | "kie:wan/3-0-video"
  | "fal:heygen/heygen-video/reference-to-video";

export interface TrendingRemakeCharacterRef {
  bookId: string;
  artifactId: string;
  description?: string;
}

export interface TrendingRemakeConfig {
  enabledAt?: string;
  enabled: boolean;
  nightlyBudgetUsd?: number;
  character?: TrendingRemakeCharacterRef;
  ownHandle?: string;
  models?: TrendingRemakeModelId[];
}

export type TrendingRemakeTakeStage =
  | "pending"
  | "generating"
  | "waiting"
  | "completed"
  | "failed"
  | "stopped";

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

export interface TrendingRemakeKeyframeRecord {
  model: "kie:nano-banana-3" | "flow2api:nano-banana-3";
  provider: "kie" | "flow2api";
  stage: TrendingRemakeTakeStage;
  sourceFrameArtifactId?: string;
  sourceFrameCellId?: string;
  generatorCellId?: string;
  artifactId?: string;
  cellId?: string;
  providerRequestId?: string;
  providerEndpointId?: string;
  startedAt?: string;
  completedAt?: string;
  pollAttempts?: number;
  nextPollAt?: string;
  attempted?: boolean;
  reason?: string;
}

export interface TrendingRemakeTakeRecord {
  model: TrendingRemakeModelId;
  provider: "kie" | "fal" | "flow2api";
  ordinal?: number;
  stage: TrendingRemakeTakeStage;
  generatorCellId?: string;
  artifactId?: string;
  cellId?: string;
  providerRequestId?: string;
  providerEndpointId?: string;
  startedAt?: string;
  completedAt?: string;
  pollAttempts?: number;
  nextPollAt?: string;
  attempted?: boolean;
  reason?: string;
  audio?: TrendingRemakeAudioRecord;
}

export type TrendingRemakeStage =
  | "pending"
  | "selecting"
  | "trimming"
  | "waiting"
  | "generating"
  | "rendering"
  | "drafting"
  | "completed"
  | "skipped"
  | "failed"
  | "stopped";

export interface TrendingRemakeCandidateRecord {
  videoId: string;
  rank: number;
  handle: string;
  source: "delivered" | "runner-up" | "ranked";
  outcome:
    | "selected"
    | "skipped-verdict"
    | "download-failed"
    | "rejected"
    | "budget-exceeded"
    | "error";
  reason: string;
  checkedAt: string;
  localCheck?: boolean;
  transcriptStatus?: "cached" | "transcribed" | "no-audio" | "error";
  trimWindow?: { startSeconds: number; endSeconds: number };
}

export type SourceTextPosition = "none" | "top" | "bottom";

export interface TrendingRemakePlan {
  swapTarget: string;
  prompt: string;
  headlineTh: string;
  sourceTextPosition?: SourceTextPosition;
  captionTh: string;
  trimStartSeconds?: number;
  trimEndSeconds?: number;
  durationSeconds: number;
}

export interface TrendingRemakeRecord {
  stage: TrendingRemakeStage;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  nightlyBudgetUsd: number;
  spendUsd: number;
  remakeSpendUsd?: { understanding: number; keyframe?: number; generation: number };
  pendingEstimateUsd: number;
  reason?: string;
  candidates: TrendingRemakeCandidateRecord[];
  selectedVideoId?: string;
  selectedRank?: number;
  selectedHandle?: string;
  selectedReason?: string;
  sourceArtifactId?: string;
  sourceCellId?: string;
  workingArtifactId?: string;
  workingCellId?: string;
  characterArtifactId?: string;
  characterCellId?: string;
  sourceFrameArtifactId?: string;
  sourceFrameCellId?: string;
  keyframe?: TrendingRemakeKeyframeRecord;
  plan?: TrendingRemakePlan;
  generatorCellId?: string;
  generationArtifactId?: string;
  generationCellId?: string;
  providerRequestId?: string;
  providerEndpointId?: string;
  generationStartedAt?: string;
  pollAttempts?: number;
  nextPollAt?: string;
  generationAttempted?: boolean;
  freeStepFailures?: number;
  trimArtifactId?: string;
  graphicsArtifactId?: string;
  graphicsRequestId?: string;
  finishedArtifactId?: string;
  finishedCellId?: string;
  postCellId?: string;
  postAddress?: string;
  takes?: TrendingRemakeTakeRecord[];
  selectedTakeModel?: TrendingRemakeModelId;
  audio?: TrendingRemakeAudioRecord;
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
