import { localDate } from "./ledger.js";
import type { Sighting, TrendingCalendarEvent, TrendingEventContext, TrendingLedger } from "./types.js";

const MS_PER_DAY = 86_400_000;
const DEFAULT_LOOKBACK_DAYS = 3;
const DEFAULT_LOOKAHEAD_DAYS = 21;
const MAX_LIVE_SIGNALS = 8;

interface CalendarEventSpec {
  id: string;
  name: string;
  thaiName: string;
  cues: string;
  datesForYear: (year: number) => { startDate: string; endDate: string } | null;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function fixedRange(month: number, startDay: number, endDay = startDay) {
  return (year: number) => ({
    startDate: `${year}-${pad2(month)}-${pad2(startDay)}`,
    endDate: `${year}-${pad2(month)}-${pad2(endDay)}`,
  });
}

function nthWeekdayOfMonth(month: number, weekday: number, occurrence: number) {
  return (year: number) => {
    const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    const offset = (weekday - first + 7) % 7;
    const day = 1 + offset + (occurrence - 1) * 7;
    const date = `${year}-${pad2(month)}-${pad2(day)}`;
    return { startDate: date, endDate: date };
  };
}

function lunarTable(entries: Record<number, readonly [string, string?]>) {
  return (year: number) => {
    const entry = entries[year];
    if (!entry) return null;
    return { startDate: entry[0], endDate: entry[1] ?? entry[0] };
  };
}

const THAI_CALENDAR_SPECS: readonly CalendarEventSpec[] = [
  {
    id: "new-year",
    name: "New Year's Day",
    thaiName: "วันขึ้นปีใหม่",
    cues: "temples, merit-making, fireworks, family reunions, holiday road trips across Thailand",
    datesForYear: fixedRange(1, 1, 2),
  },
  {
    id: "childrens-day",
    name: "National Children's Day",
    thaiName: "วันเด็กแห่งชาติ",
    cues: "school fairs, air force and military open houses, family outings, kids activities",
    datesForYear: nthWeekdayOfMonth(1, 6, 2),
  },
  {
    id: "chinese-new-year",
    name: "Chinese New Year",
    thaiName: "ตรุษจีน",
    cues: "Yaowarat Chinatown crowds, red outfits, lion dances, ancestor offerings, ang pao envelopes, firecrackers",
    datesForYear: lunarTable({
      2025: ["2025-01-29"],
      2026: ["2026-02-17"],
      2027: ["2027-02-06"],
      2028: ["2028-01-26"],
      2029: ["2029-02-13"],
      2030: ["2030-02-03"],
      2031: ["2031-01-23"],
      2032: ["2032-02-11"],
    }),
  },
  {
    id: "valentines-day",
    name: "Valentine's Day",
    thaiName: "วันวาเลนไทน์",
    cues: "heart stickers on shirts and school uniforms, street flower stalls, couples, Bangkok night spots",
    datesForYear: fixedRange(2, 14),
  },
  {
    id: "makha-bucha",
    name: "Makha Bucha Day",
    thaiName: "วันมาฆบูชา",
    cues: "temple candlelight processions (wian tian), merit-making, lanterns, evening temple crowds",
    datesForYear: lunarTable({
      2025: ["2025-02-12"],
      2026: ["2026-03-03"],
      2027: ["2027-02-21"],
      2028: ["2028-02-10"],
      2029: ["2029-02-28"],
      2030: ["2030-02-17"],
      2031: ["2031-03-07"],
      2032: ["2032-02-25"],
    }),
  },
  {
    id: "chakri-day",
    name: "Chakri Memorial Day",
    thaiName: "วันจักรี",
    cues: "public holiday, royal ceremonies, long-weekend markets and outings",
    datesForYear: fixedRange(4, 6),
  },
  {
    id: "songkran",
    name: "Songkran (Thai New Year)",
    thaiName: "วันสงกรานต์",
    cues: "street water fights, pickup trucks with water drums, splashing crowds, temples, sand pagodas, pouring water on elders, holiday travel exodus",
    datesForYear: fixedRange(4, 13, 15),
  },
  {
    id: "labour-day",
    name: "National Labour Day",
    thaiName: "วันแรงงานแห่งชาติ",
    cues: "workers, holiday crowds, long-weekend scenes",
    datesForYear: fixedRange(5, 1),
  },
  {
    id: "coronation-day",
    name: "Coronation Day",
    thaiName: "วันฉัตรมงคล",
    cues: "royal ceremonies, yellow attire, holiday gatherings",
    datesForYear: fixedRange(5, 4),
  },
  {
    id: "visakha-bucha",
    name: "Visakha Bucha Day",
    thaiName: "วันวิสาขบูชา",
    cues: "temple merit-making, wian tian candlelight walks, almsgiving, Buddhist ceremonies",
    datesForYear: lunarTable({
      2025: ["2025-05-11"],
      2026: ["2026-05-31"],
      2027: ["2027-05-20"],
      2028: ["2028-05-09"],
      2029: ["2029-05-27"],
      2030: ["2030-05-16"],
      2031: ["2031-06-04"],
      2032: ["2032-05-24"],
    }),
  },
  {
    id: "queen-suthida-birthday",
    name: "Queen Suthida's Birthday",
    thaiName: "วันเฉลิมพระชนมพรรษาพระราชินี",
    cues: "purple attire, candle ceremonies, public holiday scenes",
    datesForYear: fixedRange(6, 3),
  },
  {
    id: "king-birthday",
    name: "King Maha Vajiralongkorn's Birthday",
    thaiName: "วันเฉลิมพระชนมพรรษาในหลวง",
    cues: "yellow attire, volunteer activities, public ceremonies, fireworks",
    datesForYear: fixedRange(7, 28),
  },
  {
    id: "asahna-khao-phansa",
    name: "Asahna Bucha & Khao Phansa",
    thaiName: "วันอาสาฬหบูชา / เข้าพรรษา",
    cues: "Ubon Ratchathani candle festival parade, carved wax floats, temple offerings, Buddhist Lent",
    datesForYear: lunarTable({
      2025: ["2025-07-10", "2025-07-11"],
      2026: ["2026-07-29", "2026-07-30"],
      2027: ["2027-07-18", "2027-07-19"],
      2028: ["2028-07-06", "2028-07-07"],
      2029: ["2029-07-25", "2029-07-26"],
      2030: ["2030-07-14", "2030-07-15"],
      2031: ["2031-08-02", "2031-08-03"],
      2032: ["2032-07-21", "2032-07-22"],
    }),
  },
  {
    id: "mothers-day",
    name: "Thai Mother's Day",
    thaiName: "วันแม่แห่งชาติ",
    cues: "jasmine garlands (malai), blue outfits, family and mother-child moments, school ceremonies",
    datesForYear: fixedRange(8, 12),
  },
  {
    id: "vegetarian-festival",
    name: "Vegetarian Festival",
    thaiName: "เทศกาลกินเจ",
    cues: "Phuket shrine processions, Yaowarat yellow flags, jay street food stalls, firecrackers, white outfits",
    datesForYear: lunarTable({
      2025: ["2025-10-21", "2025-10-29"],
      2026: ["2026-10-10", "2026-10-18"],
      2027: ["2027-09-30", "2027-10-08"],
      2028: ["2028-10-18", "2028-10-26"],
      2029: ["2029-10-08", "2029-10-16"],
      2030: ["2030-09-27", "2030-10-05"],
      2031: ["2031-10-16", "2031-10-24"],
      2032: ["2032-10-04", "2032-10-12"],
    }),
  },
  {
    id: "king-bhumibol-memorial",
    name: "King Bhumibol Memorial Day",
    thaiName: "วันนวมินทรมหาราช",
    cues: "almsgiving, merit-making, remembrance ceremonies, long-weekend outings",
    datesForYear: fixedRange(10, 13),
  },
  {
    id: "chulalongkorn-day",
    name: "Chulalongkorn Day",
    thaiName: "วันปิยมหาราช",
    cues: "commemorations, tributes, holiday travel",
    datesForYear: fixedRange(10, 23),
  },
  {
    id: "ok-phansa",
    name: "Ok Phansa & Naga Fireballs",
    thaiName: "วันออกพรรษา / บั้งไฟพญานาค",
    cues: "Mekong riverside crowds in Nong Khai, illuminated boat processions (lai ruea fai), Tak Bat Devo almsgiving",
    datesForYear: lunarTable({
      2025: ["2025-10-07"],
      2026: ["2026-10-26"],
      2027: ["2027-10-15"],
      2028: ["2028-10-03"],
      2029: ["2029-10-22"],
      2030: ["2030-10-11"],
      2031: ["2031-10-30"],
      2032: ["2032-10-18"],
    }),
  },
  {
    id: "halloween",
    name: "Halloween in Thailand",
    thaiName: "วันฮาโลวีน",
    cues: "Thai ghost folklore costumes, Khaosan Road and Bangkok street crowds, markets, playful scares",
    datesForYear: fixedRange(10, 31),
  },
  {
    id: "loy-krathong",
    name: "Loy Krathong & Yi Peng",
    thaiName: "วันลอยกระทง / ยี่เป็ง",
    cues: "floating banana-leaf krathongs on rivers and ponds, Chiang Mai Yi Peng sky lanterns, riverside fairs, traditional Thai dress",
    datesForYear: lunarTable({
      2025: ["2025-11-05"],
      2026: ["2026-11-24"],
      2027: ["2027-11-14"],
      2028: ["2028-11-01"],
      2029: ["2029-11-20"],
      2030: ["2030-11-10"],
      2031: ["2031-11-29"],
      2032: ["2032-11-17"],
    }),
  },
  {
    id: "fathers-day",
    name: "Thai Father's Day & National Day",
    thaiName: "วันพ่อแห่งชาติ / วันชาติ",
    cues: "yellow shirts, marigolds, family moments, fireworks, public ceremonies",
    datesForYear: fixedRange(12, 5),
  },
  {
    id: "constitution-day",
    name: "Constitution Day",
    thaiName: "วันรัฐธรรมนูญ",
    cues: "long-weekend holiday travel, winter fairs, night markets, cool-season outings",
    datesForYear: fixedRange(12, 10),
  },
  {
    id: "christmas",
    name: "Christmas & Year-End Lights",
    thaiName: "คริสต์มาส / ไฟปีใหม่",
    cues: "Bangkok mall light displays, winter fairs, festive street crowds, northern Thailand cool-season trips",
    datesForYear: fixedRange(12, 25),
  },
  {
    id: "new-year-countdown",
    name: "New Year's Eve Countdown",
    thaiName: "เคาท์ดาวน์ / ส่งท้ายปีเก่า",
    cues: "countdown crowds, riverfront fireworks, midnight temple chanting (suat mon kham pi), holiday traffic",
    datesForYear: fixedRange(12, 31),
  },
];

const GENERIC_HASHTAGS = new Set([
  "fyp",
  "fypシ",
  "fypage",
  "fypシ゚viral",
  "fy",
  "foryou",
  "foryoupage",
  "viral",
  "viralvideo",
  "trending",
  "trend",
  "tiktok",
  "tiktokthailand",
  "tiktokth",
  "tiktokuni",
  "tiktoknews",
  "thailand",
  "thai",
  "bkk",
  "bangkok",
  "capcut",
  "reels",
  "shorts",
  "video",
  "funny",
  "comedy",
  "cute",
  "love",
  "explore",
  "news",
  "ฟีด",
  "ฟีดดดシ",
  "ขึ้นฟีด",
  "ขึ้นฟีดเถอะ",
  "เทรนด์วันนี้",
  "เปิดการมองเห็น",
  "คลิปตลก",
  "ตลก",
  "ครีเอเตอร์",
  "ติ๊กต๊อก",
  "รีวิว",
  "ข่าว",
  "ข่าววันนี้",
  "ประเทศไทย",
  "ไทย",
]);

function dayNumber(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00.000Z`) / MS_PER_DAY);
}

const STATUS_ORDER: Record<TrendingCalendarEvent["status"], number> = {
  current: 0,
  approaching: 1,
  recent: 2,
};

export function resolveThaiCalendarEvents(
  date: string,
  options: { lookbackDays?: number; lookaheadDays?: number } = {},
): TrendingCalendarEvent[] {
  const year = Number(date.slice(0, 4));
  if (!Number.isInteger(year)) return [];
  const today = dayNumber(date);
  const lookbackDays = options.lookbackDays ?? DEFAULT_LOOKBACK_DAYS;
  const lookaheadDays = options.lookaheadDays ?? DEFAULT_LOOKAHEAD_DAYS;
  const found: TrendingCalendarEvent[] = [];

  for (const spec of THAI_CALENDAR_SPECS) {
    for (const candidateYear of [year - 1, year, year + 1]) {
      const range = spec.datesForYear(candidateYear);
      if (!range) continue;
      const start = dayNumber(range.startDate);
      const end = dayNumber(range.endDate);
      if (today >= start && today <= end) {
        found.push({
          id: spec.id,
          name: spec.name,
          thaiName: spec.thaiName,
          startDate: range.startDate,
          endDate: range.endDate,
          status: "current",
          daysUntil: 0,
          cues: spec.cues,
        });
      } else if (today < start && start - today <= lookaheadDays) {
        found.push({
          id: spec.id,
          name: spec.name,
          thaiName: spec.thaiName,
          startDate: range.startDate,
          endDate: range.endDate,
          status: "approaching",
          daysUntil: start - today,
          cues: spec.cues,
        });
      } else if (today > end && today - end <= lookbackDays) {
        found.push({
          id: spec.id,
          name: spec.name,
          thaiName: spec.thaiName,
          startDate: range.startDate,
          endDate: range.endDate,
          status: "recent",
          daysUntil: end - today,
          cues: spec.cues,
        });
      }
    }
  }

  found.sort((left, right) =>
    STATUS_ORDER[left.status] - STATUS_ORDER[right.status]
    || Math.abs(left.daysUntil) - Math.abs(right.daysUntil)
    || left.startDate.localeCompare(right.startDate)
    || left.id.localeCompare(right.id),
  );
  return found;
}

function normalizeTag(raw: string): { key: string; display: string } | null {
  const cleaned = raw.trim().replace(/^#+/u, "").replace(/[^\p{L}\p{M}\p{N}_]/gu, "");
  if (cleaned.length < 2 || cleaned.length > 40) return null;
  const key = cleaned.toLowerCase();
  if (GENERIC_HASHTAGS.has(key) || /^\d+$/u.test(key)) return null;
  return { key, display: `#${cleaned}` };
}

function sourceDetailTags(sourceDetails: readonly (TrendingLedger["sourceDetails"] | undefined)[]): string[] {
  const tags: string[] = [];
  for (const details of sourceDetails) {
    if (!details) continue;
    for (const source of Object.values(details)) {
      if (!Array.isArray(source?.hashtags)) continue;
      for (const item of source.hashtags) {
        if (typeof item === "string") {
          tags.push(item);
        } else if (item && typeof item === "object") {
          const record = item as Record<string, unknown>;
          const candidate = record.name ?? record.tag ?? record.hashtag ?? record.title;
          if (typeof candidate === "string") tags.push(candidate);
        }
      }
    }
  }
  return tags;
}

export function extractLiveTrendingSignals(
  sightings: readonly Sighting[],
  sourceDetails: readonly (TrendingLedger["sourceDetails"] | undefined)[] = [],
  limit = MAX_LIVE_SIGNALS,
): string[] {
  const byKey = new Map<string, { display: string; videos: Set<string>; views: number; fromDetails: boolean }>();

  for (const raw of sourceDetailTags(sourceDetails)) {
    const tag = normalizeTag(raw);
    if (!tag) continue;
    const entry = byKey.get(tag.key) ?? { display: tag.display, videos: new Set<string>(), views: 0, fromDetails: false };
    entry.fromDetails = true;
    byKey.set(tag.key, entry);
  }

  for (const row of sightings) {
    if (!row.caption) continue;
    const matches = row.caption.matchAll(/#([\p{L}\p{M}\p{N}_]{2,40})/gu);
    const seenInRow = new Set<string>();
    for (const match of matches) {
      const tag = normalizeTag(match[1] ?? "");
      if (!tag || seenInRow.has(tag.key)) continue;
      seenInRow.add(tag.key);
      const entry = byKey.get(tag.key) ?? { display: tag.display, videos: new Set<string>(), views: 0, fromDetails: false };
      entry.videos.add(row.videoId);
      entry.views += Math.max(0, row.metrics.views);
      byKey.set(tag.key, entry);
    }
  }

  return [...byKey.entries()]
    .filter(([, entry]) => entry.fromDetails || entry.videos.size >= 2)
    .map(([key, entry]) => ({
      key,
      display: entry.display,
      score: entry.videos.size * 3 + (entry.fromDetails ? 4 : 0) + (entry.views > 0 ? Math.log10(entry.views) * 0.25 : 0),
    }))
    .sort((left, right) => right.score - left.score || left.key.localeCompare(right.key))
    .slice(0, limit)
    .map((entry) => entry.display);
}

export function resolveEventContext(input: {
  country: string;
  at: string | Date;
  timezone: string;
  sightings?: readonly Sighting[];
  sourceDetails?: readonly (TrendingLedger["sourceDetails"] | undefined)[];
  manualFocus?: string;
}): TrendingEventContext | undefined {
  const country = input.country.trim().toUpperCase();
  const manualFocus = input.manualFocus?.trim() || undefined;
  const date = localDate(input.at, input.timezone);
  if (country !== "TH") {
    if (!manualFocus) return undefined;
    return { localDate: date, calendarEvents: [], liveSignals: [], manualFocus };
  }
  const calendarEvents = resolveThaiCalendarEvents(date);
  const liveSignals = extractLiveTrendingSignals(input.sightings ?? [], input.sourceDetails ?? []);
  return {
    localDate: date,
    calendarEvents,
    liveSignals,
    ...(manualFocus ? { manualFocus } : {}),
  };
}

function formatCalendarEvent(event: TrendingCalendarEvent): string {
  const timing = event.status === "current"
    ? "happening now"
    : event.status === "approaching"
      ? `in ${event.daysUntil} day${event.daysUntil === 1 ? "" : "s"} (${event.startDate})`
      : `${Math.abs(event.daysUntil)} day${Math.abs(event.daysUntil) === 1 ? "" : "s"} ago (${event.endDate})`;
  return `${event.name} (${event.thaiName}, ${timing}: ${event.cues})`;
}

export function eventContextCacheSignature(context: TrendingEventContext | undefined): string {
  if (!context) return "";
  const events = [...new Set(context.calendarEvents.map((event) => event.id))].sort();
  const signals = [...new Set(context.liveSignals.map((signal) => signal.toLowerCase()))].sort();
  const focus = context.manualFocus?.trim() ?? "";
  if (events.length === 0 && signals.length === 0 && !focus) return "";
  return JSON.stringify({ events, signals, focus });
}

export function formatEventContextBriefAddendum(context: TrendingEventContext | undefined): string {
  if (!context) return "";
  const lines: string[] = [];
  if (context.manualFocus) {
    lines.push(`Priority event focus (${context.localDate}): ${context.manualFocus}.`);
  }
  if (context.calendarEvents.length > 0) {
    lines.push(`Current or approaching Thai holidays/festivals around ${context.localDate}: ${context.calendarEvents.map(formatCalendarEvent).join("; ")}.`);
  }
  if (context.liveSignals.length > 0) {
    lines.push(`Live trending Thai TikTok signals today: ${context.liveSignals.join(", ")}.`);
  }
  if (lines.length === 0) {
    lines.push(`No major Thai calendar holiday falls within 21 days of ${context.localDate}; watch for any major live event in Thailand or fall back to strong realistic everyday Thailand scenes.`);
  }
  return lines.join(" ");
}

export function formatEventContextSummary(context: TrendingEventContext | undefined): string | undefined {
  if (!context) return undefined;
  const parts: string[] = [];
  if (context.manualFocus) parts.push(`manual focus: ${context.manualFocus}`);
  if (context.calendarEvents.length > 0) {
    parts.push(`holidays: ${context.calendarEvents.map((event) => {
      const tag = event.status === "current"
        ? "now"
        : event.status === "approaching"
          ? `in ${event.daysUntil}d`
          : `${Math.abs(event.daysUntil)}d ago`;
      return `${event.name} (${tag})`;
    }).join(", ")}`);
  }
  if (context.liveSignals.length > 0) {
    parts.push(`live signals: ${context.liveSignals.join(", ")}`);
  }
  if (parts.length === 0) return `Event focus (${context.localDate}): quiet period (fallback to realistic everyday Thailand scenes).`;
  return `Event focus (${context.localDate}): ${parts.join("; ")}.`;
}
