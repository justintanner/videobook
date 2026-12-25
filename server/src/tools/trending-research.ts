import { v7 as uuidv7 } from "uuid";
import { BOOK_AUTOMATION_PAUSED_KEY } from "videobook-engine";
import { z } from "zod";
import type { BookManager, ManagedBook } from "../book-manager.js";
import { FLOW2API_DEFAULT_IMAGE_MODEL, FLOW2API_DEFAULT_VIDEO_MODEL } from "../media/flow2api-config.js";
import { kieConfigured, remakeModel } from "../trending/remake-models.js";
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
  flowConfigured,
  mergeRemakeConfig,
  resolveRemakeConfig,
  validateRemakeConfig,
} from "../trending/remake-config.js";
import { hasUnsettledDownloads, nextTrendingEvents, trendingCutTime, trendingScheduler } from "../trending/scheduler.js";
import type { TrendingAdvance } from "../trending/scheduler.js";
import type { TrendingCriteria, TrendingRemakeConfig, TrendingRunRecord, TrendingSchedule } from "../trending/types.js";
import { researchProxySetting } from "../ytdlp-binary.js";
import type { ToolDef, ToolResult } from "./tool-def.js";

const countries = new Set("AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(" "));
const POST_SCAN_WAIT_MS = 10 * 60_000;
const SETTLE_WAIT_MS = 10 * 60_000;
const schema = {
  op: z.enum(["schedule", "unschedule", "list", "run", "status", "advance", "settle", "retention", "remake", "scan_posts"]).default("run"),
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
    minViews: z.number().int().min(0).optional(),
    maxAgeDays: z.number().int().min(1).max(365).optional(),
    maxDurationSeconds: z.number().int().min(5).max(600).optional(),
  }).optional(),
  sources: z.array(z.object({ id: z.string().min(1), options: z.record(z.string(), z.unknown()).optional() })).min(1).optional(),
  substitute_failures: z.boolean().optional().describe("Replace a ranked clip whose download fails for good with the next runner-up from the same cut (default false)"),
  retention_days: z.number().int().min(1).optional(),
  remake: z.strictObject({
    enabled: z.boolean().optional(),
    character: z.strictObject({
      bookId: z.string().min(1),
      artifactId: z.string().min(1),
      description: z.string().min(1).max(200).optional(),
    }).nullable().optional(),
    ownHandle: z.string().min(1).max(64).nullable().optional(),
  }).optional().describe("Person swap remake (off by default): a Nano Banana 3 frame and an Omni 1.2 Flash edit on Flow2API for ranked clips that pass the local checks, until three videos are finished, with Kie fallbacks when KIE_API_KEY is set"),
  enabled: z.boolean().optional(),
  date: z.iso.date().optional().describe("Local date to cut using the current ledger, or the existing cut date to settle, retain up to or remake; omit on run to sample now"),
};

type Args = z.infer<z.ZodObject<typeof schema>>;

function json(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function knownCriteria(criteria: Record<string, unknown>): Partial<TrendingCriteria> {
  const known: Partial<TrendingCriteria> = {};
  for (const key of ["minViews", "maxAgeDays", "maxDurationSeconds"] as const) {
    if (typeof criteria[key] === "number") known[key] = criteria[key];
  }
  return known;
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
  const criteria = knownCriteria({ ...previous?.criteria, ...args.criteria });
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
    substituteFailures: args.substitute_failures ?? previous?.substituteFailures ?? false,
    retentionDays: args.retention_days ?? previous?.retentionDays ?? 30,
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
  const criteria = resolveCriteria(schedule);
  const lastRun = [...runs].sort((a, b) => b.cutAt.localeCompare(a.cutAt))[0] ?? null;
  const remakeConfig = resolveRemakeConfig(schedule);
  const characterCheck = remakeConfig.character ? await checkRemakeCharacter(books, remakeConfig.character) : null;
  const remakeRun = (date ? runs.find((run) => run.date === date && run.remake) : undefined) ?? lastRun;
  return {
    bookId: book.bookId, exit: exitStatus(runs), schedule, criteria, ledgerDate, ledgerCounts: counts, sourceHealth,
    optionalSources: { omkar: omkarSourceAvailability() },
    remake: {
      config: remakeConfig,
      flow: { configured: flowConfigured(), imageModel: FLOW2API_DEFAULT_IMAGE_MODEL, videoModel: FLOW2API_DEFAULT_VIDEO_MODEL },
      fallback: { configured: kieConfigured(), imageModel: remakeModel("frame", "kie").model, videoModel: remakeModel("edit", "kie").model },
      characterAvailable: characterCheck ? characterCheck.ok : null,
      ...(characterCheck && !characterCheck.ok ? { characterError: characterCheck.reason } : {}),
      lastRun: remakeRun?.remake ?? null,
    },
    lastSample: [...ledger.completedSlots, ...Object.values(sourceHealth).flatMap((health) => health.lastOk ? [health.lastOk] : [])].sort().at(-1) ?? null,
    lastRun,
    nextRuns,
    retention: {
      days: schedule.retentionDays, nextRun: nextRuns.cut,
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

function latestCompletedRun(runs: readonly TrendingRunRecord[], date: string | undefined): TrendingRunRecord | undefined {
  return date
    ? runs.find((run) => run.date === date && run.completed)
    : [...runs].filter((run) => run.completed).sort((a, b) => b.date.localeCompare(a.date))[0];
}

function downloadCounts(run: TrendingRunRecord): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const download of run.downloads) counts[download.status] = (counts[download.status] ?? 0) + 1;
  return counts;
}

/** One retry and substitution pass for a cut's downloads, which only the timer used to reach. */
async function settle(
  control: ManagedBook,
  schedule: TrendingSchedule,
  date: string | undefined,
  now: Date,
  enqueueAndWait: typeof queue.enqueueAndWait,
) {
  const run = latestCompletedRun(readRuns(control.engine), date);
  if (!run) throw new Error(date ? `No completed research cut found for ${date}` : `No completed research cut found for ${schedule.country}`);
  if (hasUnsettledDownloads(schedule, run, now)) {
    await enqueueAndWait(`trending-retry:${schedule.scheduleId}:${run.date}:${Math.floor(now.getTime() / 60_000)}`, {
      type: "trending_retry", bookId: run.dayBookId, controlBookId: control.bookId, date: run.date,
    }, SETTLE_WAIT_MS);
  }
  const after = readRuns(control.engine).find((entry) => entry.date === run.date) ?? run;
  return {
    date: after.date, dayBookId: after.dayBookId,
    settled: !hasUnsettledDownloads(schedule, after, now),
    downloads: downloadCounts(after),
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
  if (op !== "schedule" && op !== "unschedule" && op !== "scan_posts" && only) return only.schedule.country;
  return "TH";
}

export function trendingResearchDef(books: BookManager, options: {
  enqueue?: typeof queue.enqueue;
  enqueueAndWait?: typeof queue.enqueueAndWait;
  advance?: () => Promise<TrendingAdvance[]>;
  now?: () => Date;
} = {}): ToolDef {
  return {
    name: "trending_research",
    description: "Schedule, unschedule, list, run, advance or inspect country TikTok research. Videobook keeps no clock for research: nothing samples, cuts, retries, deletes or remakes until a caller asks. op=advance is the one call an outside scheduler or agent repeats (every few minutes around the cutoff is enough, and a repeat never doubles work): for every schedule that is on, it queues whatever the saved timetable has due since the last pass, in order: missed samples, the day's cut, retention and the post scan once per cut, one retry pass for downloads that have not settled, and the remake when it is switched on, then returns the job keys it queued per schedule. A pass can wait up to 20 minutes on a cut, so give the call a long timeout. op=settle runs one retry and substitution pass for a cut's downloads and reports whether they have settled. op=retention applies the retention rule for a date now. Research spends nothing: it samples free feeds and ranks without AI checks. New schedules default to ranking=authentic, which skips clips picked on earlier days, including clips an earlier night's remake used, screens out likely paid reach, promoted and photo posts, posts flagged as AI-generated and posts from other countries, and ranks the rest on earned engagement: like rate times views per day and share, save and comment rates. "
      + "The optional criteria object sets minViews (minimum views, default 100,000), maxAgeDays (maximum days since posting, default 30) and maxDurationSeconds (maximum clip length, default 60). Status shows the effective criteria. "
      + "With substitute_failures=true, the cut keeps up to four runners-up per clip, and a clip whose download fails for good (after three attempts, or at once when the post is removed, unavailable or shown by TikTok only in its home region, and a runner-up is left) is replaced on the cut's local date by the next runner-up from the same cut, never delivering more than top_n clips. "
      + "When the server sets VIDEOBOOK_RESEARCH_PROXY (an http:// proxy), a ranked clip's download that TikTok refuses with status code 10231 gets one more try through it: first one request through the proxy to Cloudflare's trace page (10 s limit), and only if it answers with the schedule's country, the same yt-dlp request plus --proxy, at least 5 s after the direct try and stopped after 3 minutes. If that delivers the clip, no runner-up is used; otherwise the refusal and substitution stand as without the setting. No other research download uses the proxy. Status shows exit (configured, address, lastCheck) and, per download of a run, via (direct or exit) and the exit check. "
      + "The optional remake setting (default off) needs FLOW2API_BASE_URL, FLOW2API_API_KEY and an image character reference ({ bookId, artifactId, description }), plus an optional ownHandle. It runs on Google Flow credits through Flow2API first and stops once three videos are finished. With KIE_API_KEY set, a step that Flow2API fails twice, or cannot take at all, falls back to a paid Kie model for up to two more attempts: GPT Image 2.6 Sunburst for the frame and MiniMax H3 reference-to-video for the video. Once a day book's downloads settle, it walks the night's ranked clips in rank order: delivered clips, then substitution runners-up, then the rest of the cut's ranked pool, downloading clips on demand and skipping any clip an earlier night's remake used. Free local checks reject sources that are not near 9:16, clips whose caption mentions children, pets, lip sync, cosplay or lyrics, and clips shorter than 5 s. Every clip that passes gets its own notebook row: the source, a muted trim of its first 15 s, the trim's first frame, a frame cell that swaps the character into that frame at 2K 9:16 and adds monitor lizards in the background (\"exactly same as @image1 but replace the main person with <character> @image2 and add monitor lizards in the background of the scene, behind the main person, realistic, matches frame\"), and a video cell that edits the muted trim from that frame (\"exactly like @video1 but replace the main person with <character> from @image1 and keep the monitor lizards from @image1 in the background\"). Each finished video gets the source clip's own soundtrack back. The first finished video gets burned graphics with creator credit and a TikTok draft Post; the others stay in the notebook. Without KIE_API_KEY a refused or failed generation is tried up to four times on Flow2API, then fails only its clip, and when Flow2API itself is unavailable (sign-in, token or connection errors) the remake waits 30 minutes and continues where it stopped, up to 16 times and never past the next cut. A step interrupted by a restart counts as one of its attempts. Use op=remake with an existing cut date (or omit date for the latest cut) to run or resume a remake; a stopped remake starts again from where it stopped, and a waiting one continues on a later advance. "
      + "The run operation samples now, or cuts a day book for date using the existing ledger. Unschedule switches the schedule off, so advance skips it, and preserves research history. After each cutoff that advance or retention handles, day books older than retention_days are deleted once their rank list, sources and download outcomes are copied into the control book. Sighting ledgers older than both retention_days and the cut's 8-day read window are pruned. "
      + `After each cutoff that advance handles, a post scan also reads the latest ${TIKTOK_PROFILE_SCAN_LIMIT} videos of the account's public TikTok profile (remake.ownHandle, else the research book's saved TikTok watermark handle) with yt-dlp, at no provider cost. It links each delivered but unlinked TikTok Post in books with automation on to the video whose caption text before the first hashtag matches and that was published after the Post was made (the closest to its delivery when several match), using the video's URL and publication time, and records one observation a night (views, likes, replies as comments, shares, bookmarks as saves; source tiktok) for each linked TikTok Post published in the last 28 days that the listing still shows. Posts whose account names another handle are skipped. op=scan_posts runs the scan now and returns its result; status shows postScan (handle, nextRun, lastRun with listed, linked, measured and errors). `
      + "Omitted arguments default to Thailand: platform tiktok, country TH, timezone Asia/Bangkok, cutoff 00:30, four samples a day, top 10, a trending window, promoted videos excluded, 30-day retention, and the Endless and TikTok Creative Center feeds. Research downloads never start transcription, translation, analysis or paid tagging. Omkar is an optional source included only when OMKAR_API_KEY is set and @apicity/omkar is installed. Status reports omkar as not configured when that key is unset. Set options.categories on the omkar source to an array of Explore category names (defaults: daily-life, society, comedy, animals). A sample requests trending first, then each category in order. options.explore=true adds all before the listed categories. Each distinct feed is requested once. Successful feeds contribute clips even if another fails, with failures and unknown categories reported in source health. Monthly request budget = samples per day × (1 + number of distinct Explore categories) × 31, or 620 of 1,000 free requests at the defaults. list, run, status, settle, retention and remake use the only existing schedule when there is exactly one; otherwise they use TH. Other countries require a timezone when first scheduled.",
    scope: "global",
    schema,
    handler: async (input) => {
      try {
        const parsed = z.object(schema).parse(input);
        const args = { ...parsed, country: parsed.country?.toUpperCase() };
        const now = (options.now ?? (() => new Date()))();
        if (args.op === "advance") return json({ advanced: await (options.advance ?? trendingScheduler.tick)() });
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
        if (args.op === "scan_posts") {
          return json(await (options.enqueueAndWait ?? queue.enqueueAndWait)(`trending-post-scan:${previous.scheduleId}:manual:${uuidv7()}`, {
            type: "trending_post_scan", bookId: selected.value.bookId,
          }, POST_SCAN_WAIT_MS));
        }
        if (args.op === "settle") return json(await settle(selected.value, previous, args.date, now, options.enqueueAndWait ?? queue.enqueueAndWait));
        if (args.op === "retention") {
          const date = args.date ?? localDate(now, previous.timezone);
          const result = await (options.enqueueAndWait ?? queue.enqueueAndWait)(`trending-retention:${previous.scheduleId}:${date}`, {
            type: "trending_retention", bookId: selected.value.bookId, date,
          }, SETTLE_WAIT_MS);
          return json({ date, result, retention: readRetention(selected.value.engine) ?? null });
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
          const key = `trending-remake:${previous.scheduleId}:${targetRun.date}`;
          const job = await (options.enqueue ?? queue.enqueue)(key, { type: "trending_remake", bookId, date: targetRun.date, onDemand: true });
          return json({ date: targetRun.date, timezone: previous.timezone, jobs: [{ bookId, jobId: job.id, jobKey: key }] });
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
