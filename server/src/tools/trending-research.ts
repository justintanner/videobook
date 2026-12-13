import { v7 as uuidv7 } from "uuid";
import { BOOK_AUTOMATION_PAUSED_KEY } from "videobook-engine";
import { z } from "zod";
import { getApiKey } from "../api-key.js";
import type { BookManager, ManagedBook } from "../book-manager.js";
import { FLOW2API_DEFAULT_IMAGE_MODEL, flow2apiBaseURL } from "../media/flow2api-config.js";
import { MAX_FLOW_VIDEOS_PER_NIGHT, usesFlow } from "../trending/remake-flow.js";
import { queue } from "../queue.js";
import { lastExitCheck } from "../research-exit.js";
import { resolveCriteria } from "../trending/authenticity.js";
import { ensureControlBook } from "../trending/control-book.js";
import { defaultTrendingSources, omkarSourceAvailability } from "../trending/default-sources.js";
import {
  controlBookSlug, localDate, readHistory, readLedger, readPostScan, readRetention, readRuns, readSchedule, readSourceHealth, writeSchedule,
} from "../trending/ledger.js";
import { postScanHandle } from "../jobs/trending-post-scan.js";
import { TIKTOK_PROFILE_SCAN_LIMIT } from "../posts/tiktok-post-scan.js";
import {
  checkRemakeCharacter,
  MAX_REMAKE_CANDIDATES_CHECKED,
  mergeRemakeConfig,
  REMAKE_MODEL_IDS,
  resolveRemakeConfig,
  resolveRemakeModels,
  validateRemakeConfig,
} from "../trending/remake-config.js";
import { hasUnsettledDownloads, nextTrendingEvents, trendingCutTime } from "../trending/scheduler.js";
import { generationReceipts, keyframeReceipt, remakeSpendUsd } from "../trending/remake-spend.js";
import { resolveEventContext } from "../trending/thai-events.js";
import type { TrendingRemakeConfig, TrendingRemakeModelId, TrendingRunRecord, TrendingSchedule } from "../trending/types.js";
import { researchProxySetting } from "../ytdlp-binary.js";
import type { ToolDef, ToolResult } from "./tool-def.js";

const countries = new Set("AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(" "));
const POST_SCAN_WAIT_MS = 10 * 60_000;
const remakeModelEnum = z.enum(REMAKE_MODEL_IDS as [TrendingRemakeModelId, ...TrendingRemakeModelId[]]);
const schema = {
  op: z.enum(["schedule", "unschedule", "list", "run", "status", "remake", "remake_history", "scan_posts"]).default("run"),
  platform: z.literal("tiktok").optional(),
  country: z.string().refine((value) => countries.has(value.toUpperCase()), "Country must be an ISO alpha-2 code").optional(),
  timezone: z.string().refine((value) => {
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
  }, "Invalid timezone").optional(),
  cutoff_local_time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(),
  samples_per_day: z.number().int().min(1).max(24).optional(),
  top_n: z.number().int().min(1).max(63).optional(),
  window: z.enum(["trending", "posted"]).optional(),
  window_hours: z.number().int().min(1).max(168).optional(),
  exclude_promoted: z.boolean().optional(),
  ranking: z.enum(["views", "consensus", "authentic"]).optional(),
  criteria: z.strictObject({
    brief: z.string().min(1).max(2000).optional(),
    eventFocus: z.string().min(1).max(500).optional(),
    minViews: z.number().int().min(0).optional(),
    maxAgeDays: z.number().int().min(1).max(365).optional(),
    maxDurationSeconds: z.number().int().min(5).max(600).optional(),
    judgeLimit: z.number().int().min(0).max(500).optional(),
  }).optional(),
  sources: z.array(z.object({ id: z.string().min(1), options: z.record(z.string(), z.unknown()).optional() })).min(1).optional(),
  downstream: z.object({ transcribe: z.boolean().optional(), translateTo: z.array(z.string().min(1)).optional(), analyze: z.boolean().optional() }).optional(),
  substitute_failures: z.boolean().optional().describe("Replace a ranked clip whose download fails for good with the next runner-up from the same cut (default false)"),
  retention_days: z.number().int().min(1).optional(),
  archive_top_clips: z.boolean().optional().describe("Archive completed ranked clips through archive_clip before retention deletes a day book"),
  remake: z.strictObject({
    enabled: z.boolean().optional(),
    nightlyBudgetUsd: z.number().finite().min(0).max(100).optional(),
    character: z.strictObject({
      bookId: z.string().min(1),
      artifactId: z.string().min(1),
      description: z.string().min(1).max(200).optional(),
    }).nullable().optional(),
    ownHandle: z.string().min(1).max(64).nullable().optional(),
    models: z.array(remakeModelEnum).min(1).nullable().optional(),
  }).optional().describe("Nightly person swap (off by default). Set models to [\"flow2api:omni-1.2-flash\"] for Flow credits only, up to four Omni attempts and uncapped Flow2API Nano Banana 3 images."),
  finish_model: remakeModelEnum.optional().describe("On op=remake, render graphics and stage a TikTok draft Post for this completed take from a multi-model comparison run"),
  enabled: z.boolean().optional(),
  date: z.iso.date().optional().describe("Local date to cut using the current ledger, or existing cut date to remake; omit on run to sample now"),
};

type Args = z.infer<z.ZodObject<typeof schema>>;

function json(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function makeSchedule(
  args: Args,
  previous: TrendingSchedule | undefined,
  remake: TrendingRemakeConfig | undefined,
  now: Date,
): TrendingSchedule {
  const country = args.country ?? "TH";
  const timezone = args.timezone ?? previous?.timezone ?? (country === "TH" ? "Asia/Bangkok" : undefined);
  if (!timezone) throw new Error("timezone is required when creating a schedule outside TH");
  const criteria = { ...previous?.criteria, ...args.criteria };
  return {
    scheduleId: previous?.scheduleId ?? uuidv7(), platform: "tiktok", country, timezone,
    cutoffLocalTime: args.cutoff_local_time ?? previous?.cutoffLocalTime ?? "00:30",
    samplesPerDay: args.samples_per_day ?? previous?.samplesPerDay ?? 4,
    topN: args.top_n ?? previous?.topN ?? 10,
    window: args.window ?? previous?.window ?? "trending",
    windowHours: args.window_hours ?? previous?.windowHours ?? 24,
    excludePromoted: args.exclude_promoted ?? previous?.excludePromoted ?? true,
    ranking: args.ranking ?? previous?.ranking ?? "authentic",
    ...(Object.keys(criteria).length > 0 && { criteria }),
    sources: args.sources ?? previous?.sources ?? defaultTrendingSources(),
    downstream: { transcribe: false, translateTo: [], analyze: false, ...previous?.downstream, ...args.downstream },
    substituteFailures: args.substitute_failures ?? previous?.substituteFailures ?? false,
    retentionDays: args.retention_days ?? previous?.retentionDays ?? 30,
    archiveTopClips: args.archive_top_clips ?? previous?.archiveTopClips ?? false,
    ...(remake !== undefined ? { remake } : {}),
    enabled: args.enabled ?? previous?.enabled ?? true,
    createdAt: previous?.createdAt ?? now.toISOString(),
  };
}

function exitStatus(runs: readonly TrendingRunRecord[]) {
  const proxy = researchProxySetting();
  return {
    configured: proxy !== null,
    ...(proxy ? { address: proxy.address } : {}),
    ...(proxy && !proxy.usable ? { error: "VIDEOBOOK_RESEARCH_PROXY is not an http:// address; research downloads stay direct" } : {}),
    lastCheck: lastExitCheck(runs),
  };
}

async function status(
  books: BookManager,
  book: ManagedBook,
  schedule: TrendingSchedule,
  date: string | undefined,
  now: Date,
) {
  const ledgerDate = date ?? localDate(now, schedule.timezone);
  const ledger = readLedger(book.engine, ledgerDate);
  const runs = readRuns(book.engine);
  const sourceHealth = readSourceHealth(book.engine);
  const counts: Record<string, number> = Object.fromEntries(schedule.sources.map(({ id }) => [id, 0]));
  for (const sighting of ledger.sightings) counts[sighting.source] = (counts[sighting.source] ?? 0) + 1;
  const nextRuns = schedule.enabled ? nextTrendingEvents(schedule, now) : { sample: null, cut: null };
  const statusAt = date ? `${date}T12:00:00.000Z` : now;
  const eventContext = resolveEventContext({
    country: schedule.country,
    at: statusAt,
    timezone: schedule.timezone,
    sightings: ledger.sightings,
    sourceDetails: [ledger.sourceDetails],
    manualFocus: schedule.criteria?.eventFocus,
  });
  const criteria = resolveCriteria(schedule, { eventContext });
  const lastRun = [...runs].sort((a, b) => b.cutAt.localeCompare(a.cutAt))[0] ?? null;
  const remakeConfig = resolveRemakeConfig(schedule);
  const characterCheck = remakeConfig.character ? await checkRemakeCharacter(books, remakeConfig.character) : null;
  const remakeRun = (date ? runs.find((run) => run.date === date && run.remake) : undefined) ?? lastRun;
  let remake = remakeRun?.remake ?? null;
  if (remakeRun && remake && !remake.remakeSpendUsd) {
    const day = await books.ensure(remakeRun.dayBookId);
    if (day.ok) remake = { ...remake, remakeSpendUsd: remakeSpendUsd(book.engine, day.value.engine, schedule.scheduleId, remakeRun.date) };
  }
  return {
    bookId: book.bookId, exit: exitStatus(runs), schedule, criteria, ...(eventContext ? { eventContext } : {}), ledgerDate, ledgerCounts: counts, sourceHealth,
    judge: { available: Boolean(getApiKey("OPENAI_API_KEY")), limit: criteria.judgeLimit },
    optionalSources: { omkar: omkarSourceAvailability() },
    remake: {
      config: remakeConfig,
      models: resolveRemakeModels(remakeConfig),
      ...(usesFlow(remakeConfig) ? {
        flow: {
          configured: Boolean(getApiKey("FLOW2API_API_KEY") && flow2apiBaseURL()),
          imageModel: FLOW2API_DEFAULT_IMAGE_MODEL,
          nightlyVideoLimit: MAX_FLOW_VIDEOS_PER_NIGHT,
          nightlyImageLimit: null,
        },
      } : {}),
      characterAvailable: characterCheck ? characterCheck.ok : null,
      ...(characterCheck && !characterCheck.ok ? { characterError: characterCheck.reason } : {}),
      lastRun: remake,
    },
    lastSample: [...ledger.completedSlots, ...Object.values(sourceHealth).flatMap((health) => health.lastOk ? [health.lastOk] : [])].sort().at(-1) ?? null,
    lastRun,
    nextRuns,
    retention: {
      days: schedule.retentionDays, archiveTopClips: schedule.archiveTopClips ?? false, nextRun: nextRuns.cut,
      lastRun: readRetention(book.engine) ?? null,
      recentDeletions: readHistory(book.engine).filter((entry) => entry.deletedAt).slice(-10)
        .map(({ date, dayBookId, dayBookName, deletedAt, spend }) => ({ date, dayBookId, dayBookName, deletedAt, spend })),
    },
    postScan: {
      handle: await postScanHandle(book.engine, schedule), nextRun: nextRuns.cut, lastRun: readPostScan(book.engine) ?? null,
    },
    recentFailures: {
      sources: Object.entries(sourceHealth).filter(([, health]) => health.lastError).map(([source, health]) => ({ source, error: health.lastError })),
      runs: runs.filter((run) => run.errors.length || run.downloads.some((download) => download.error)).slice(-10),
      jobs: book.engine.jobs.queue.list({ states: ["failed", "aborted"] }).filter((job) => job.type.startsWith("trending_")).slice(-10),
    },
  };
}

async function listSchedules(books: BookManager): Promise<Array<{ book: ManagedBook; schedule: TrendingSchedule }>> {
  const candidates = await books.ensureMatching((flags) => flags.hasTrendingSchedule);
  return candidates.flatMap((book) => {
    const schedule = readSchedule(book.engine);
    return schedule ? [{ book, schedule }] : [];
  });
}

function countryFor(op: Args["op"], country: string | undefined, schedules: Array<{ schedule: TrendingSchedule }>): string {
  if (country) return country;
  const only = schedules.length === 1 ? schedules[0] : undefined;
  if ((op === "list" || op === "run" || op === "status" || op === "remake" || op === "remake_history") && only) return only.schedule.country;
  return "TH";
}

export function trendingResearchDef(books: BookManager, options: {
  enqueue?: typeof queue.enqueue;
  enqueueAndWait?: typeof queue.enqueueAndWait;
  now?: () => Date;
} = {}): ToolDef {
  return {
    name: "trending_research",
    description: "Schedule, unschedule, list, run or inspect country TikTok research. New schedules default to ranking=authentic. This skips clips picked on earlier days, including clips an earlier night's remake used, and screens out likely paid reach, photo posts, posts flagged as AI-generated, and clips outside the view, age or duration limits. For Thailand (TH), the default brief focuses on realistic phone-filmed videos tied to current or approaching Thai holidays/festivals (within 21 days from the built-in Thai calendar), live trending Thai TikTok signals extracted from the day's sampled feed, and any optional criteria.eventFocus override, while keeping realistic everyday Thailand clips as a quiet-week fallback. At the cut, a vision model checks screened candidates against the brief using the post and its cover when available. Clips scoring at least 6/10 for fit are ranked by fit and earned engagement. "
      + "The optional criteria object sets minViews (minimum views), maxAgeDays (maximum days since posting), maxDurationSeconds (maximum clip length), brief (custom brief), eventFocus (optional manual holiday/big-event priority) and judgeLimit (maximum new checks per cut, default 40). Each gpt-5.6-sol check records usage on the control book and costs about $0.0072 at the Standard rates in force since 2026-12-01, using the token counts measured in Thailand research on 2026-11-27. The cut reuses cached verdicts for the same brief. With judgeLimit=0, a missing OPENAI_API_KEY, or no usable verdicts, the cut ranks on earned engagement alone. Status shows the effective criteria, active eventContext, and the judge's availability and limit. "
      + "With substitute_failures=true, the cut keeps up to four runners-up per clip, and a clip whose download fails for good (after three attempts, or at once when the post is removed, unavailable or shown by TikTok only in its home region, and a runner-up is left) is replaced on the cut's local date by the next runner-up from the same cut, never delivering more than top_n clips; authentic cuts substitute only runners-up whose check scored at least 6/10. "
      + "When the server sets VIDEOBOOK_RESEARCH_PROXY (an http:// proxy), a ranked clip's download that TikTok refuses with status code 10231 gets one more try through it: first one request through the proxy to Cloudflare's trace page (10 s limit), and only if it answers with the schedule's country, the same yt-dlp request plus --proxy, at least 5 s after the direct try and stopped after 3 minutes. If that delivers the clip, no runner-up is used; otherwise the refusal and substitution stand as without the setting. No other download uses the proxy. Status shows exit (configured, address, lastCheck) and, per download of a run, via (direct or exit) and the exit check. "
      + `Set remake.models to ["flow2api:omni-1.2-flash"] alone to use only Google Flow credits. This sets nightlyBudgetUsd and judgeLimit to zero, restricts feeds to free sources, and disables paid tagging, transcription, analysis, translation and archival. Flow2API Nano Banana 3 screens sampled frames and swaps the character into a 2K first frame with no nightly image cap. Up to ${MAX_FLOW_VIDEOS_PER_NIGHT} Omni video edits share that frame. Failed submits count against the local night. The first completed take gets graphics and a draft Post. Missing Flow configuration stops generation without fallback. `
      + `For paid providers the optional remake setting (default off) runs one nightly person-swap remake on a single selected clip after a day book's downloads settle, guarded by nightlyBudgetUsd, a validated image character reference ({ bookId, artifactId, description }), optional ownHandle, and optional models (defaults to a single-take path using kie:google/gemini-omni-flash-1-2 in video-edit mode after a Nano Banana 3 2K first-frame character swap on Kie, with no comparison; legacy models kie:minimax-h3/reference-to-video, kie:wan/3-0-video, and fal:heygen/heygen-video/reference-to-video remain supported when configured). It walks the night's ranked candidate pool in rank order — delivered clips first, then substitution runners-up, then every remaining ranked fit clip from the cut (all clips scoring at least 6/10 for fit on authentic cuts, or up to 63 ranked clips when ranking without verdicts), skipping any clip an earlier night's remake selected — and runs at most ${MAX_REMAKE_CANDIDATES_CHECKED} paid checks: free local checks reject non-9:16 sources and clips or windows with scene cuts, then each remaining candidate with audio is transcribed with ElevenLabs scribe_v2 and passed with frames into the vision check, which rejects clips where the swapped person speaks on screen, the joke depends on words/lyrics or a costume/prop/identity, the subject is an animal or child, there is a face close-up or impact punchline, or there is water/vehicle physics (preferring a fixed camera with the whole body in frame). When no candidate passes, the run reports no suitable clip and makes no take. For a selected clip it trims over 15 s, extracts the source window's first frame and runs one Nano Banana 3 (2K) character swap when a configured model uses keyframe swap, submits at most one request per configured model with no paid retries (calling Wan 3.0 with audio off when configured), and replaces every completed take's soundtrack locally via FFmpeg with the trimmed source window's audio (cut or silence-padded without stretching, or silent when the source has no audio track). In single-model mode the take finishes automatically (burning graphics with inherited creator credit and staging a TikTok draft Post for iCloud hand-off); in multi-model comparison mode all takes are placed side-by-side on the notebook and graphics/draft Post creation is skipped until you pick a winner with op=remake finish_model=<model>. Use op=remake with an existing cut date (or omit date for the latest cut) to run, resume, or finish a remake under the same guards. Generation submits count against the local date in the schedule timezone at dispatch. The answer includes spendNight (projected until submission). Use op=remake_history with a run date for a free check of a saved fal HeyGen request against provider history. `
      + "The run operation samples now, or cuts a day book for date using the existing ledger. Unschedule disables future automatic runs and preserves research history. After each cutoff, day books older than retention_days are deleted once their rank list, sources and download outcomes are copied into the control book; archive_top_clips archives their completed clips first, and the archiving's provider usage is copied into the control book too. Sighting ledgers older than both retention_days and the cut's 8-day read window are pruned. "
      + `After each cutoff a post scan also reads the latest ${TIKTOK_PROFILE_SCAN_LIMIT} videos of the account's public TikTok profile (remake.ownHandle, else the research book's saved TikTok watermark handle) with yt-dlp, at no provider cost. It links each delivered but unlinked TikTok Post in books with automation on to the video whose caption text before the first hashtag matches and that was published after the Post was made (the closest to its delivery when several match), using the video's URL and publication time, and records one observation a night (views, likes, replies as comments, shares, bookmarks as saves; source tiktok) for each linked TikTok Post published in the last 28 days that the listing still shows. Posts whose account names another handle are skipped. op=scan_posts runs the scan now and returns its result; status shows postScan (handle, nextRun, lastRun with listed, linked, measured and errors). `
      + "Omitted arguments default to Thailand: platform tiktok, country TH, timezone Asia/Bangkok, cutoff 00:30, four samples a day, top 10, a trending window, promoted videos excluded, 30-day retention, Endless and TikTok Creative Center, and transcription off. Omkar is an optional source included only when OMKAR_API_KEY is set and @apicity/omkar is installed. Status reports omkar as not configured when that key is unset. Set options.categories on the omkar source to an array of Explore category names (defaults: daily-life, society, comedy, animals). A sample requests trending first, then each category in order. options.explore=true adds all before the listed categories. Each distinct feed is requested once. Successful feeds contribute clips even if another fails, with failures and unknown categories reported in source health. Monthly request budget = samples per day × (1 + number of distinct Explore categories) × 31, or 620 of 1,000 free requests at the defaults. list, run, and status use the only existing schedule when there is exactly one; otherwise they use TH. Other countries require a timezone when first scheduled.",
    scope: "global",
    schema,
    handler: async (input) => {
      try {
        const parsed = z.object(schema).parse(input);
        const args = { ...parsed, country: parsed.country?.toUpperCase() };
        const now = (options.now ?? (() => new Date()))();
        const schedules = await listSchedules(books);
        const country = countryFor(args.op, args.country, schedules);
        if (args.op === "list" || args.op === "status") {
          const matching = schedules.filter((entry) => entry.schedule.country === country);
          const rows = await Promise.all(matching.map(async (entry) => (
            args.op === "status" ? await status(books, entry.book, entry.schedule, args.date, now) : { bookId: entry.book.bookId, schedule: entry.schedule }
          )));
          return json({ schedules: rows });
        }
        const selected = await books.ensureByName(controlBookSlug(country));
        const previous = selected.ok ? readSchedule(selected.value.engine) : undefined;
        if (args.op === "schedule") {
          const remake = mergeRemakeConfig(previous?.remake, args.remake);
          if (remake?.enabled) remake.enabledAt = previous?.enabled && previous.remake?.enabled ? previous.remake.enabledAt ?? now.toISOString() : now.toISOString();
          await validateRemakeConfig(books, remake, args.remake);
          const schedule = makeSchedule({ ...args, country }, previous, remake, now);
          const book = await ensureControlBook(books, schedule);
          return json({ bookId: book.bookId, schedule: readSchedule(book.engine) });
        }
        if (!selected.ok || !previous) throw new Error(`No research schedule for ${country}; create one with op=schedule`);
        if (args.op === "remake_history") {
          if (!args.date) throw new Error("A run date is required for remake_history");
          return json(await queue.enqueueAndWait(`trending-remake-history:${uuidv7()}`, {
            type: "trending_remake_history", bookId: selected.value.bookId, date: args.date,
          }));
        }
        if (args.op === "scan_posts") {
          return json(await (options.enqueueAndWait ?? queue.enqueueAndWait)(`trending-post-scan:${previous.scheduleId}:manual:${uuidv7()}`, {
            type: "trending_post_scan", bookId: selected.value.bookId,
          }, POST_SCAN_WAIT_MS));
        }
        if (args.op === "unschedule") {
          const schedule = { ...previous, enabled: false };
          await writeSchedule(selected.value.engine, schedule);
          return json({ bookId: selected.value.bookId, schedule });
        }
        if (args.op === "remake") {
          const remakeConfig = resolveRemakeConfig(previous);
          if (!remakeConfig.enabled) throw new Error("Remake is disabled on this schedule; enable it with op=schedule remake={...} before running");
          if (selected.value.engine.settings.get(BOOK_AUTOMATION_PAUSED_KEY) === true) {
            throw new Error("Book automation is paused for this research schedule");
          }
          const runs = readRuns(selected.value.engine);
          const targetRun = args.date
            ? runs.find((run) => run.date === args.date)
            : [...runs].filter((run) => run.completed).sort((a, b) => b.date.localeCompare(a.date))[0];
          if (!targetRun || !targetRun.completed) {
            throw new Error(args.date ? `No completed research cut found for ${args.date}` : `No completed research cut found for ${country}`);
          }
          const dayBook = await books.ensure(targetRun.dayBookId);
          if (dayBook.ok && dayBook.value.engine.settings.get(BOOK_AUTOMATION_PAUSED_KEY) === true) {
            throw new Error(`Book automation is paused for day book ${dayBook.value.name}`);
          }
          if (!dayBook.ok) throw new Error(dayBook.error.message);
          if (hasUnsettledDownloads(previous, targetRun, now) || dayBook.value.engine.jobs.queue.list({
            type: "trending_retry", states: ["queued", "running", "completing"], limit: Number.MAX_SAFE_INTEGER,
          }).some((job) => job.payload.date === targetRun.date)) throw new Error("Research downloads or retry are unsettled");
          const bookId = selected.value.bookId;
          const key = args.finish_model
            ? `trending-remake-finish:${previous.scheduleId}:${targetRun.date}:${args.finish_model}`
            : `trending-remake:${previous.scheduleId}:${targetRun.date}`;
          const payload = {
            type: "trending_remake",
            bookId,
            date: targetRun.date,
            onDemand: true,
            ...(args.finish_model ? { finishModel: args.finish_model } : {}),
          };
          const job = await (options.enqueue ?? queue.enqueue)(key, payload);
          const receipts = generationReceipts(selected.value.engine, previous.scheduleId, targetRun.date);
          const kfReceipt = keyframeReceipt(selected.value.engine, previous.scheduleId, targetRun.date);
          const spendNight = kfReceipt?.night ?? receipts[0]?.night ?? localDate(now, previous.timezone);
          return json({
            date: targetRun.date,
            spendNight,
            timezone: previous.timezone,
            ...(args.finish_model ? { finishModel: args.finish_model } : {}),
            jobs: [{ bookId, jobId: job.id, jobKey: key }],
          });
        }
        if (!previous.enabled) throw new Error("Research schedule is disabled; enable it with op=schedule enabled=true before running");
        const bookId = selected.value.bookId;
        const slot = now.toISOString();
        const key = args.date ? `trending-cut:${previous.scheduleId}:${args.date}` : `trending-sample:${previous.scheduleId}:${slot}`;
        const payload = args.date
          ? { type: "trending_cut", bookId, date: args.date, cutAt: trendingCutTime(previous, args.date) }
          : { type: "trending_sample", bookId, slot };
        const job = await (options.enqueue ?? queue.enqueue)(key, payload);
        return json({ jobs: [{ bookId, jobId: job.id, jobKey: key }] });
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
      }
    },
  };
}
