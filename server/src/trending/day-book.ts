import type { Engine, NotebookCell, NotebookDocument, NotebookGridSlot } from "videobook-engine";
import type { BookManager } from "../book-manager.js";
import { mutateNotebook } from "../notebook-mutations.js";
import { dayBookSlug } from "./ledger.js";
import type {
  RankedVideo,
  TrendingFunnel,
  TrendingRemakeRecord,
  TrendingRunRecord,
  TrendingSchedule,
  TrendingSubstitution,
} from "./types.js";

export interface DayBookResult {
  bookId: string;
  notebookId: string;
  ranks: { rank: number; videoId: string; videoCellId: string; notesCellId: string; artifactId: string }[];
}

export interface DayBookOptions {
  cutAt: string;
  ranking?: TrendingSchedule["ranking"];
  funnel?: TrendingFunnel;
  createVideoArtifact: (rank: number, video: RankedVideo, engine: Engine) => Promise<string>;
}

interface SummaryContext {
  cutAt: string;
  ranking?: TrendingSchedule["ranking"];
  funnel?: TrendingFunnel;
  substitutions?: readonly TrendingSubstitution[];
  remake?: TrendingRemakeRecord;
}

type CellInput = Parameters<Engine["notebooks"]["createCell"]>[0];

const builds = new WeakMap<BookManager, Map<string, Promise<unknown>>>();

function owned(cell: NotebookCell, scheduleId: string): boolean {
  return cell.inputs?.trendingScheduleId === scheduleId;
}

function text(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

function formatScore(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : "0.00";
}

function formatRate(count: number | undefined, views: number): string | undefined {
  if (count === undefined || !Number.isFinite(count) || !Number.isFinite(views) || views <= 0) {
    return undefined;
  }
  return `${((count / views) * 100).toFixed(2)}%`;
}

function formatFunnel(funnel: TrendingFunnel | undefined, rankedOnNumbers: boolean): string | undefined {
  if (!funnel && !rankedOnNumbers) return undefined;
  const parts: string[] = [];
  if (funnel) {
    const droppedEntries = Object.entries(funnel.screened)
      .filter(([, count]) => count > 0)
      .sort(([left], [right]) => left.localeCompare(right));
    const droppedTotal = droppedEntries.reduce((sum, [, count]) => sum + count, 0);
    const droppedText = droppedEntries.length > 0
      ? `${droppedTotal} dropped (${droppedEntries.map(([reason, count]) => `${text(reason)}: ${count}`).join(", ")})`
      : "0 dropped";
    parts.push(`${funnel.seen} seen; ${droppedText}; ${funnel.checked} checked; ${funnel.fit} fit the brief.`);
  }
  if (rankedOnNumbers) {
    parts.push("AI check did not run; ranked on numbers.");
  }
  return `Funnel: ${parts.join(" ")}`;
}

function substitutionMarks(videos: readonly RankedVideo[], substitutions: readonly TrendingSubstitution[]): Map<string, string[]> {
  const marks = new Map<string, string[]>();
  const mark = (videoId: string, value: string): void => {
    marks.set(videoId, [...(marks.get(videoId) ?? []), value]);
  };
  for (const entry of substitutions) {
    const failed = videos.find((video) => video.videoId === entry.videoId);
    if (!failed) continue;
    const substitute = videos.find((video) => video.videoId === entry.substituteId);
    if (substitute) {
      mark(failed.videoId, `Replaced by #${substitute.rank}.`);
      mark(substitute.videoId, `Substitute for #${failed.rank}.`);
    } else {
      mark(failed.videoId, "No runner-up left.");
    }
  }
  return marks;
}

function substitutionLines(videos: readonly RankedVideo[], substitutions: readonly TrendingSubstitution[]): string[] {
  return substitutions.flatMap((entry) => {
    const failed = videos.find((video) => video.videoId === entry.videoId);
    if (!failed) return [];
    const substitute = videos.find((video) => video.videoId === entry.substituteId);
    return [substitute
      ? `Substitute: #${substitute.rank} ${text(substitute.author.handle)} replaces #${failed.rank} ${text(failed.author.handle)}, whose download failed.`
      : `No eligible runner-up left to replace #${failed.rank} ${text(failed.author.handle)}, whose download failed.`];
  });
}

function formatUsd(value: number): string {
  return `$${(Number.isFinite(value) ? value : 0).toFixed(2)}`;
}

function remakeLines(remake: TrendingRemakeRecord | undefined): string[] {
  if (!remake) return [];
  const spend = `${formatUsd(remake.spendUsd)} / ${formatUsd(remake.nightlyBudgetUsd)}`;
  const pending = remake.pendingEstimateUsd > 0 ? ` (+${formatUsd(remake.pendingEstimateUsd)} pending)` : "";
  const headerParts = [`Remake: ${remake.stage}`, `day book spend ${spend}${pending}`];
  if (remake.remakeSpendUsd) {
    headerParts.push(`remake understanding ${formatUsd(remake.remakeSpendUsd.understanding)}, generation ${formatUsd(remake.remakeSpendUsd.generation)}`);
  }
  if (remake.selectedRank !== undefined && remake.selectedHandle) {
    headerParts.push(`picked #${remake.selectedRank} ${text(remake.selectedHandle)}`);
  }
  if (remake.selectedReason) {
    headerParts.push(text(remake.selectedReason));
  }
  if (remake.postAddress) {
    headerParts.push(`draft ${remake.postAddress}`);
  }
  if (remake.reason) {
    headerParts.push(`reason: ${text(remake.reason)}`);
  }
  const lines = [`${headerParts.join("; ")}.`];
  if (remake.candidates.length > 0) {
    const details = remake.candidates
      .map((candidate) => `#${candidate.rank} ${text(candidate.handle)} (${candidate.outcome}: ${text(candidate.reason)})`)
      .join("; ");
    lines.push(`Remake candidates: ${details}.`);
  }
  return lines;
}

function summary(
  videos: readonly RankedVideo[],
  schedule: TrendingSchedule,
  context: SummaryContext,
  cells: NotebookCell[],
): string {
  const sources = [...new Set(videos.flatMap((video) => video.sources))];
  const method = context.ranking ?? schedule.ranking;
  const hasAuthentic = videos.some((video) => video.authentic !== undefined);
  const hasVerdict = videos.some((video) => video.authentic?.verdict !== undefined);
  const funnelLine = formatFunnel(context.funnel, hasAuthentic && !hasVerdict);
  const substitutions = context.substitutions ?? [];
  const marks = substitutionMarks(videos, substitutions);
  const hasWhy = hasAuthentic || marks.size > 0;
  const columns = ["Rank", "Handle", "Views", "Likes", "Posted", "Sources", "Download status", "Fallback",
    ...(hasAuthentic ? ["Score", "Shares"] : []), ...(hasWhy ? ["Why"] : [])];
  return [
    `# Top ${schedule.topN} research`,
    `Method: ${method}; ${schedule.window} window: ${schedule.windowHours} hours; cutoff: ${context.cutAt} (${schedule.timezone}, ${schedule.cutoffLocalTime}).`,
    `Contributing sources: ${sources.join(", ") || "none"}.`,
    ...(funnelLine ? [funnelLine] : []),
    ...substitutionLines(videos, substitutions),
    ...remakeLines(context.remake),
    "",
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...videos.map((video) => {
      const cell = cells.find((candidate) => candidate.inputs?.workflowRole === `trending-video-${video.rank}`);
      const base = `| ${video.rank} | ${text(video.author.handle)} | ${video.metrics.views} | ${video.metrics.likes} | ${video.createdAt} | ${text(video.sources.join(", "))} | ${text(String(cell?.inputs?.state ?? "pending"))} | ${video.fallback ? "yes" : "no"} |`;
      const why = [...(marks.get(video.videoId) ?? []), ...(video.authentic?.verdict ? [text(video.authentic.verdict.why)] : [])].join(" ");
      if (!hasAuthentic) return hasWhy ? `${base} ${why} |` : base;
      const score = video.authentic ? formatScore(video.authentic.score) : "";
      const shares = formatRate(video.metrics.shares, video.metrics.views) ?? "";
      return `${base} ${score} | ${shares} | ${why} |`;
    }),
  ].join("\n");
}

function notes(video: RankedVideo, replaced?: RankedVideo): string {
  const lines = [
    `# Rank ${video.rank}: ${video.author.handle}`,
    ...(replaced ? [`Substitute for #${replaced.rank} ${replaced.author.handle}, whose download failed.`] : []),
    video.caption,
    `Author: ${JSON.stringify(video.author)}`,
    `Metrics: ${JSON.stringify(video.metrics)}`,
    `Posted: ${video.createdAt}`,
    `URL: ${video.url}`,
    `Sources: ${video.sources.join(", ")}`,
    `Music: ${JSON.stringify(video.music ?? null)}`,
  ];
  if (video.authentic) {
    const { score, organic, verdict } = video.authentic;
    if (verdict) {
      lines.push(`Verdict: ${verdict.kind}, fit ${verdict.fit}/10, cover ${verdict.cover ? "seen" : "not seen"} — ${verdict.why}`);
    } else {
      lines.push("Verdict: none (AI check did not run)");
    }
    lines.push(`Score: ${formatScore(score)} (organic: ${formatScore(organic)})`);
    lines.push(
      `Rates: likes ${formatRate(video.metrics.likes, video.metrics.views) ?? "unknown"}, shares ${formatRate(video.metrics.shares, video.metrics.views) ?? "unknown"}, comments ${formatRate(video.metrics.comments, video.metrics.views) ?? "unknown"}, saves ${formatRate(video.metrics.saves, video.metrics.views) ?? "unknown"}`,
    );
    lines.push(`Duration: ${video.durationSeconds !== undefined ? `${video.durationSeconds}s` : "unknown"}`);
  }
  return lines.join("\n\n");
}

function researchOf(video: RankedVideo, replaced?: RankedVideo): Record<string, unknown> {
  return {
    videoId: video.videoId, rank: video.rank, metrics: video.metrics,
    sources: video.sources, url: video.url, createdAt: video.createdAt, fallback: video.fallback,
    ...(video.authentic ? { authentic: video.authentic } : {}),
    ...(replaced ? { substituteFor: { videoId: replaced.videoId, rank: replaced.rank } } : {}),
  };
}

const RESEARCH_COLUMNS = 8;

function researchLayout(count: number) {
  const clipRows = Math.ceil(count / RESEARCH_COLUMNS);
  return {
    clip: (rank: number) => ({ row: Math.floor((rank - 1) / RESEARCH_COLUMNS), column: (rank - 1) % RESEARCH_COLUMNS }),
    summary: { row: clipRows, column: 0 },
    notes: (rank: number) => ({ row: clipRows + Math.floor(rank / RESEARCH_COLUMNS), column: rank % RESEARCH_COLUMNS }),
  };
}

function videoCellInput(
  schedule: TrendingSchedule, video: RankedVideo, artifactId: string,
  research: Record<string, unknown>, previous: NotebookCell | undefined, slot: NotebookGridSlot,
): CellInput {
  return {
    type: "video", label: `#${video.rank} ${video.author.handle}`,
    slot, outputArtifactId: artifactId,
    inputs: {
      ...previous?.inputs,
      trendingScheduleId: schedule.scheduleId, workflowRole: `trending-video-${video.rank}`,
      sourceOperation: "download_video", sourceUrl: video.url, research,
      state: previous?.inputs?.state ?? "pending",
    },
  };
}

function notesCellInput(
  schedule: TrendingSchedule, video: RankedVideo, research: Record<string, unknown>,
  slot: NotebookGridSlot, replaced?: RankedVideo,
): CellInput {
  return {
    type: "prompt", label: `#${video.rank} notes`, slot,
    prompt: notes(video, replaced), inputs: {
      trendingScheduleId: schedule.scheduleId, workflowRole: `trending-notes-${video.rank}`, research,
    },
  };
}

async function build(
  books: BookManager, schedule: TrendingSchedule, date: string,
  videos: readonly RankedVideo[], options: DayBookOptions,
): Promise<DayBookResult> {
  const slug = dayBookSlug(schedule.country, date);
  let selected = await books.ensureByName(slug);
  if (!selected.ok) {
    const created = await books.create(slug);
    if (!created.ok) throw new Error(created.error.message);
    selected = await books.ensureByName(slug);
  }
  if (!selected.ok) throw new Error(selected.error.message);
  const { engine, bookId } = selected.value;
  const notebook = engine.notebooks.list().find((entry) => {
    const record = entry.fixture?.trending as Record<string, unknown> | undefined;
    return record?.scheduleId === schedule.scheduleId && record?.date === date;
  }) ?? engine.notebooks.list().find((entry) => entry.name === "Main");
  if (!notebook) throw new Error("Day book has no Main or matching research notebook");
  const artifacts = new Map<number, string>();
  for (const video of videos) {
    const previous = notebook.cells.find((cell) => owned(cell, schedule.scheduleId)
      && cell.inputs?.workflowRole === `trending-video-${video.rank}`);
    const research = previous?.inputs?.research as Record<string, unknown> | undefined;
    const artifactId = research?.videoId === video.videoId && previous?.outputArtifactId
      && engine.artifacts.get(previous.outputArtifactId).ok
      ? previous.outputArtifactId
      : await options.createVideoArtifact(video.rank, video, engine);
    if (!engine.artifacts.get(artifactId).ok) throw new Error(`Missing video artifact: ${artifactId}`);
    artifacts.set(video.rank, artifactId);
  }
  const ranks: DayBookResult["ranks"] = [];
  const layout = researchLayout(videos.length);
  const written = await mutateNotebook(engine, notebook.id, "trending-day-book", (current) => {
    const cells = current.cells.filter((cell) => !owned(cell, schedule.scheduleId));
    const upsert = (role: string, input: CellInput): NotebookCell => {
      const previous = current.cells.find((cell) => owned(cell, schedule.scheduleId) && cell.inputs?.workflowRole === role);
      if (cells.some((cell) => cell.slot?.row === input.slot?.row && cell.slot?.column === input.slot?.column)) {
        throw new Error(`Research slot is occupied: ${role}`);
      }
      const cell = previous ? { ...previous, ...input } : engine.notebooks.createCell(input);
      cells.push(cell);
      return cell;
    };
    for (const video of videos) {
      const research = researchOf(video);
      const artifactId = artifacts.get(video.rank)!;
      const previous = current.cells.find((cell) => owned(cell, schedule.scheduleId)
        && cell.inputs?.workflowRole === `trending-video-${video.rank}`);
      const videoCell = upsert(`trending-video-${video.rank}`, videoCellInput(
        schedule, video, artifactId, research, previous?.outputArtifactId === artifactId ? previous : undefined,
        layout.clip(video.rank),
      ));
      const notesCell = upsert(`trending-notes-${video.rank}`, notesCellInput(schedule, video, research, layout.notes(video.rank)));
      ranks.push({ rank: video.rank, videoId: video.videoId, videoCellId: videoCell.id, notesCellId: notesCell.id, artifactId });
    }
    const method = options.ranking ?? schedule.ranking;
    upsert("trending-summary", {
      type: "prompt", label: "Trending summary", slot: layout.summary,
      prompt: summary(videos, schedule, { cutAt: options.cutAt, ranking: options.ranking, funnel: options.funnel }, cells),
      inputs: { trendingScheduleId: schedule.scheduleId, workflowRole: "trending-summary" },
    });
    const ids = new Set(cells.map((cell) => cell.id));
    const document: NotebookDocument = {
      ...current, name: `Top ${schedule.topN} · ${date}`,
      description: `${schedule.windowHours}h ${schedule.window} window; cutoff ${options.cutAt} (${schedule.cutoffLocalTime} ${schedule.timezone}); sources: ${schedule.sources.map((source) => source.id).join(", ")}; method: ${method}`,
      cells, edges: current.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
      execution: Object.fromEntries(Object.entries(current.execution ?? {}).filter(([id]) => {
        const cell = cells.find((candidate) => candidate.id === id);
        const previous = current.cells.find((candidate) => candidate.id === id);
        return cell && cell.outputArtifactId === previous?.outputArtifactId;
      })),
      fixture: { ...current.fixture, trending: {
        version: 1, scheduleId: schedule.scheduleId, date, cutAt: options.cutAt,
        sources: [...new Set(videos.flatMap((video) => video.sources))],
        window: schedule.window, windowHours: schedule.windowHours,
      } },
    };
    return document;
  });
  if (!written.ok) throw new Error(written.error.message);
  return { bookId, notebookId: notebook.id, ranks };
}

export async function syncDayBookDownloads(engine: Engine, schedule: TrendingSchedule, run: TrendingRunRecord): Promise<void> {
  if (!run.notebookId) return;
  const written = await mutateNotebook(engine, run.notebookId, "trending-download-status", (notebook) => {
    const cells = notebook.cells.map((cell) => {
      const download = owned(cell, schedule.scheduleId) && cell.outputArtifactId
        ? run.downloads.find((entry) => entry.artifactId === cell.outputArtifactId) : undefined;
      if (!download) return cell;
      const { error: _error, ...inputs } = cell.inputs ?? {};
      return {
        ...cell,
        inputs: { ...inputs, state: download.status, ...(download.status === "failed" ? { error: download.error ?? "Download failed" } : {}) },
      };
    });
    return {
      ...notebook,
      cells: cells.map((cell) => owned(cell, schedule.scheduleId) && cell.inputs?.workflowRole === "trending-summary"
        ? { ...cell, prompt: summary(run.videos, schedule, {
          cutAt: run.cutAt, ranking: run.ranking, funnel: run.funnel, substitutions: run.substitutions, remake: run.remake,
        }, cells) }
        : cell),
    };
  });
  if (!written.ok) throw new Error(written.error.message);
}

export async function buildDayBook(
  books: BookManager, schedule: TrendingSchedule, date: string,
  videos: readonly RankedVideo[], options: DayBookOptions,
): Promise<DayBookResult> {
  const slug = dayBookSlug(schedule.country, date);
  if (!Number.isFinite(Date.parse(options.cutAt))) throw new Error("Invalid cutoff");
  if (videos.length > schedule.topN || videos.some((video, index) => video.rank !== index + 1 || video.rank > 63)) {
    throw new Error("Research ranks must be consecutive and fit the notebook");
  }
  const pending = builds.get(books) ?? new Map<string, Promise<unknown>>();
  builds.set(books, pending);
  const next = (pending.get(slug) ?? Promise.resolve()).then(() => build(books, schedule, date, videos, options));
  const settled = next.catch(() => {});
  pending.set(slug, settled);
  try {
    return await next;
  } finally {
    if (pending.get(slug) === settled) pending.delete(slug);
  }
}

export async function addDayBookSubstitute(
  engine: Engine, schedule: TrendingSchedule, run: TrendingRunRecord,
  video: RankedVideo, replaced: RankedVideo, artifactId: string,
): Promise<void> {
  if (!run.notebookId) throw new Error("Day book has no research notebook");
  if (run.videos[video.rank - 1]?.videoId !== video.videoId || video.rank > 63) {
    throw new Error("Research ranks must be consecutive and fit the notebook");
  }
  const research = researchOf(video, replaced);
  const written = await mutateNotebook(engine, run.notebookId, "trending-substitute", (current) => {
    const cells = [...current.cells];
    const put = (role: string, input: CellInput): void => {
      const index = cells.findIndex((cell) => owned(cell, schedule.scheduleId) && cell.inputs?.workflowRole === role);
      if (index >= 0) {
        cells[index] = { ...cells[index], ...input };
        return;
      }
      if (cells.some((cell) => cell.slot?.row === input.slot?.row && cell.slot?.column === input.slot?.column)) {
        throw new Error(`Research slot is occupied: ${role}`);
      }
      cells.push(engine.notebooks.createCell(input));
    };
    const previous = cells.find((cell) => owned(cell, schedule.scheduleId)
      && cell.inputs?.workflowRole === `trending-video-${video.rank}` && cell.outputArtifactId === artifactId);
    const layout = researchLayout(run.videos.length);
    put(`trending-video-${video.rank}`, videoCellInput(schedule, video, artifactId, research, previous, layout.clip(video.rank)));
    put(`trending-notes-${video.rank}`, notesCellInput(schedule, video, research, layout.notes(video.rank), replaced));
    return { ...current, cells };
  });
  if (!written.ok) throw new Error(written.error.message);
}
