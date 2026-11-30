import { z } from "zod";
import { BUILTIN_SOUND_IDS, builtinSound } from "../sound-effects/catalog.js";
import { SEGMENT_LOOK_IDS } from "./looks.js";
import {
  frameToSeconds,
  secondsToFrame,
  segmentOutputFrames,
  segmentOutputStartFrames,
  type PlanSegment,
  type SegmentPlan,
  type SegmentSource,
} from "./plan.js";

const MIN_KEEP_SECONDS = 1;
const MIN_START_TO_PEAK_SECONDS = 0.2;
const MAX_START_TO_PEAK_SECONDS = 0.8;
const MIN_PEAK_TO_END_SECONDS = 0.3;
const MAX_PEAK_TO_END_SECONDS = 2;
const MIN_HOOK_SECONDS = 1.5;
const MAX_HOOK_SECONDS = 5;

export const AUTO_EDIT_ANCHOR_LIMITS = {
  minStartToPeakSeconds: MIN_START_TO_PEAK_SECONDS,
  maxStartToPeakSeconds: MAX_START_TO_PEAK_SECONDS,
  minPeakToEndSeconds: MIN_PEAK_TO_END_SECONDS,
  maxPeakToEndSeconds: MAX_PEAK_TO_END_SECONDS,
  minHookSeconds: MIN_HOOK_SECONDS,
  maxHookSeconds: MAX_HOOK_SECONDS,
  minKeepSeconds: MIN_KEEP_SECONDS,
} as const;

const MIN_CUT_SECONDS = 0.3;
const MAX_CUTS = 3;
const DEFAULT_HOOK_SECONDS = 2.5;
const DEFAULT_HOOK_MIN_CLIP_SECONDS = 5;
const DEFAULT_MOMENT_SECONDS = 1;
const DEFAULT_PEAK_OFFSET_SECONDS = 0.4;
const DEFAULT_FOCUS = { x: 0.5, y: 0.45 } as const;
const MIN_BODY_FRAMES = 2;
const MAX_CUES = 16;
const MAX_STYLE_BEATS = 12;
const MAX_STYLE_NAME_LENGTH = 80;

const autoEditPointSchema = z.object({
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
}).strict();

const autoEditRangeSchema = z.object({
  start: z.number().finite(),
  end: z.number().finite(),
}).strict();

export const autoEditAnchorsSchema = z.object({
  hook: autoEditRangeSchema.nullable(),
  moment: z.object({
    start: z.number().finite(),
    peak: z.number().finite(),
    end: z.number().finite(),
  }).strict(),
  focus: z.object({
    start: autoEditPointSchema,
    peak: autoEditPointSchema,
    end: autoEditPointSchema,
  }).strict(),
  keep: autoEditRangeSchema,
  cuts: z.array(autoEditRangeSchema).max(MAX_CUTS).default([]),
}).strict();

export const autoEditSectionsSchema = z.object({
  coldOpen: z.boolean().default(true),
  replays: z.boolean().default(true),
  pushIn: z.boolean().default(true),
  crash: z.boolean().default(true),
  sounds: z.boolean().default(true),
}).strict();

export const autoEditCueSchema = z.object({
  sound: z.enum(BUILTIN_SOUND_IDS),
  startSeconds: z.number().finite().nonnegative(),
  volume: z.number().finite().min(0).max(100).default(70),
}).strict();

export const autoEditCuesSchema = z.array(autoEditCueSchema).max(MAX_CUES);

export type AutoEditAnchors = z.infer<typeof autoEditAnchorsSchema>;
export type AutoEditSections = z.infer<typeof autoEditSectionsSchema>;
export type AutoEditCue = z.infer<typeof autoEditCueSchema>;

export const DEFAULT_AUTO_EDIT_SECTIONS: AutoEditSections = {
  coldOpen: true,
  replays: true,
  pushIn: true,
  crash: true,
  sounds: true,
};

export const AUTO_EDIT_ANCHOR_NAMES = ["start", "peak", "end"] as const;
export const AUTO_EDIT_BEAT_ROLES = ["replay", "push_in", "crash"] as const;
const AUTO_EDIT_BEAT_MOTIONS = ["auto", "flow", "blend", "repeat"] as const;

export type AutoEditAnchorName = typeof AUTO_EDIT_ANCHOR_NAMES[number];
export type AutoEditBeatRole = typeof AUTO_EDIT_BEAT_ROLES[number];

const anchorNameSchema = z.enum(AUTO_EDIT_ANCHOR_NAMES);

const autoEditBeatZoomPointSchema = z.object({
  scale: z.number().finite().min(1).max(3),
  focus: anchorNameSchema,
}).strict();

const autoEditBeatSchema = z.object({
  id: z.string().min(1).max(40),
  role: z.enum(AUTO_EDIT_BEAT_ROLES),
  from: anchorNameSchema,
  to: anchorNameSchema,
  speed: z.number().finite().min(0.25).max(4),
  motion: z.enum(AUTO_EDIT_BEAT_MOTIONS),
  audio: z.enum(["source", "pitch", "mute"]),
  zoom: z.object({
    from: autoEditBeatZoomPointSchema,
    to: autoEditBeatZoomPointSchema,
    ease: z.enum(["hold", "linear", "smooth"]),
    rampFraction: z.number().finite().gt(0).max(1),
  }).strict().nullable(),
  look: z.enum(SEGMENT_LOOK_IDS),
}).strict().refine(
  (beat) => AUTO_EDIT_ANCHOR_NAMES.indexOf(beat.from) < AUTO_EDIT_ANCHOR_NAMES.indexOf(beat.to),
  { message: "A beat must run forward from one anchor to a later one." },
);

const autoEditStyleCueSpecSchema = z.object({
  sound: z.enum(BUILTIN_SOUND_IDS),
  beatId: z.string().min(1),
  align: z.enum(["start", "accent"]),
}).strict();

export const autoEditStyleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(MAX_STYLE_NAME_LENGTH),
  coldOpen: z.boolean(),
  bodyBreak: anchorNameSchema,
  bodyResume: anchorNameSchema,
  beats: z.array(autoEditBeatSchema).max(MAX_STYLE_BEATS),
  cueVolume: z.number().finite().min(0).max(100),
  cues: z.array(autoEditStyleCueSpecSchema).max(MAX_CUES),
  flowMaxSourceSeconds: z.number().finite().positive(),
}).strict().refine(
  (style) => new Set(style.beats.map((beat) => beat.id)).size === style.beats.length,
  { message: "Beat ids must be unique." },
);

export type AutoEditBeat = z.infer<typeof autoEditBeatSchema>;
export type AutoEditStyle = z.infer<typeof autoEditStyleSchema>;

export const CRASH_REPLAY: AutoEditStyle = {
  id: "crash_replay",
  name: "Crash replay",
  coldOpen: true,
  bodyBreak: "end",
  bodyResume: "end",
  beats: [
    { id: "replay-1", role: "replay", from: "start", to: "peak", speed: 1, motion: "repeat", audio: "source", zoom: null, look: "none" },
    {
      id: "replay-2",
      role: "replay",
      from: "start",
      to: "peak",
      speed: 1,
      motion: "repeat",
      audio: "source",
      zoom: { from: { scale: 1.9, focus: "start" }, to: { scale: 1.9, focus: "start" }, ease: "hold", rampFraction: 1 },
      look: "none",
    },
    {
      id: "push-in",
      role: "push_in",
      from: "start",
      to: "end",
      speed: 1,
      motion: "repeat",
      audio: "source",
      zoom: { from: { scale: 1, focus: "start" }, to: { scale: 2, focus: "end" }, ease: "linear", rampFraction: 1 },
      look: "none",
    },
    {
      id: "crash",
      role: "crash",
      from: "peak",
      to: "end",
      speed: 0.5,
      motion: "auto",
      audio: "pitch",
      zoom: { from: { scale: 1, focus: "peak" }, to: { scale: 2.7, focus: "peak" }, ease: "smooth", rampFraction: 0.55 },
      look: "crash",
    },
  ],
  cueVolume: 70,
  cues: [
    { sound: "riser", beatId: "replay-1", align: "accent" },
    { sound: "impact", beatId: "replay-1", align: "start" },
    { sound: "impact", beatId: "replay-2", align: "start" },
    { sound: "glitch", beatId: "crash", align: "start" },
    { sound: "shutdown", beatId: "crash", align: "start" },
  ],
  flowMaxSourceSeconds: 2,
};

export function autoEditStyleBeat(style: AutoEditStyle, beatId: string): AutoEditBeat | null {
  return style.beats.find((beat) => beat.id === beatId) ?? null;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(1, Math.max(0, value));
}

function clampFrame(seconds: number, fps: number, totalFrames: number): { frame: number; clamped: boolean } {
  const duration = frameToSeconds(totalFrames, fps);
  const tolerance = 0.5 / fps;
  const clamped = seconds < -tolerance || seconds > duration + tolerance;
  const rawFrame = secondsToFrame(seconds, fps);
  const frame = Math.min(totalFrames, Math.max(0, rawFrame));
  return { frame, clamped };
}

function pushUnique(list: string[], message: string): void {
  if (!list.includes(message)) list.push(message);
}

export function defaultAnchors(source: Pick<SegmentSource, "fps" | "frames">): AutoEditAnchors {
  const duration = frameToSeconds(source.frames, source.fps);
  const half = duration / 2;
  const momentStart = Math.max(0, half - DEFAULT_MOMENT_SECONDS / 2);
  const momentEnd = Math.min(duration, momentStart + DEFAULT_MOMENT_SECONDS);
  const momentPeak = Math.min(momentEnd, momentStart + DEFAULT_PEAK_OFFSET_SECONDS);
  const snap = (sec: number): number => frameToSeconds(
    Math.min(source.frames, Math.max(0, secondsToFrame(sec, source.fps))),
    source.fps,
  );
  return {
    hook: duration < DEFAULT_HOOK_MIN_CLIP_SECONDS
      ? null
      : { start: 0, end: snap(Math.min(DEFAULT_HOOK_SECONDS, duration)) },
    moment: {
      start: snap(momentStart),
      peak: snap(momentPeak),
      end: snap(momentEnd),
    },
    focus: {
      start: { ...DEFAULT_FOCUS },
      peak: { ...DEFAULT_FOCUS },
      end: { ...DEFAULT_FOCUS },
    },
    keep: { start: 0, end: duration },
    cuts: [],
  };
}

interface NormalizedFrameAnchors {
  hook: { start: number; end: number } | null;
  moment: { start: number; peak: number; end: number };
  focus: AutoEditAnchors["focus"];
  keep: { start: number; end: number };
  cuts: Array<{ start: number; end: number }>;
  changes: string[];
}

export function autoEditFrameLimits(source: Pick<SegmentSource, "fps" | "frames">) {
  const frames = (seconds: number) => Math.max(MIN_BODY_FRAMES, secondsToFrame(seconds, source.fps));
  return {
    minBodyFrames: MIN_BODY_FRAMES,
    minKeepFrames: Math.min(source.frames, frames(MIN_KEEP_SECONDS)),
    minLeadFrames: frames(MIN_START_TO_PEAK_SECONDS),
    maxLeadFrames: frames(MAX_START_TO_PEAK_SECONDS),
    minTailFrames: frames(MIN_PEAK_TO_END_SECONDS),
    maxTailFrames: frames(MAX_PEAK_TO_END_SECONDS),
    minHookFrames: frames(MIN_HOOK_SECONDS),
    maxHookFrames: frames(MAX_HOOK_SECONDS),
  };
}

function normalizeFrameAnchors(
  source: Pick<SegmentSource, "fps" | "frames">,
  anchors: AutoEditAnchors,
): NormalizedFrameAnchors {
  const fps = source.fps;
  const total = source.frames;
  const changes: string[] = [];

  const snap = (seconds: number): number => {
    const result = clampFrame(seconds, fps, total);
    if (result.clamped) pushUnique(changes, "Clamped anchors to the clip length.");
    return result.frame;
  };

  const clampPoint = (point: { x: number; y: number }): { x: number; y: number } => {
    const x = clampUnit(point.x);
    const y = clampUnit(point.y);
    if (x !== point.x || y !== point.y) pushUnique(changes, "Clamped subject focus inside the frame.");
    return { x, y };
  };

  const focus: AutoEditAnchors["focus"] = {
    start: clampPoint(anchors.focus.start),
    peak: clampPoint(anchors.focus.peak),
    end: clampPoint(anchors.focus.end),
  };

  let keepStart = snap(anchors.keep.start);
  let keepEnd = snap(anchors.keep.end);
  if (keepStart > keepEnd) {
    [keepStart, keepEnd] = [keepEnd, keepStart];
    pushUnique(changes, "Swapped kept range start and end into order.");
  }
  const { minKeepFrames, minLeadFrames, maxLeadFrames, minTailFrames, maxTailFrames, minHookFrames, maxHookFrames } = autoEditFrameLimits(source);
  if (keepEnd - keepStart < minKeepFrames) {
    keepEnd = Math.min(total, keepStart + minKeepFrames);
    if (keepEnd - keepStart < minKeepFrames) {
      keepStart = Math.max(0, keepEnd - minKeepFrames);
    }
    pushUnique(changes, "Extended the kept range to at least 1 s.");
  }

  let momentStart = snap(anchors.moment.start);
  let momentPeak = snap(anchors.moment.peak);
  let momentEnd = snap(anchors.moment.end);

  const clampedStart = Math.min(keepEnd, Math.max(keepStart, momentStart));
  const clampedPeak = Math.min(keepEnd, Math.max(keepStart, momentPeak));
  const clampedEnd = Math.min(keepEnd, Math.max(keepStart, momentEnd));
  if (clampedStart !== momentStart || clampedPeak !== momentPeak || clampedEnd !== momentEnd) {
    momentStart = clampedStart;
    momentPeak = clampedPeak;
    momentEnd = clampedEnd;
    pushUnique(changes, "Moved the moment inside the kept range.");
  }

  if (momentStart > momentPeak || momentPeak > momentEnd) {
    const sorted = [momentStart, momentPeak, momentEnd].sort((a, b) => a - b);
    momentStart = sorted[0]!;
    momentPeak = sorted[1]!;
    momentEnd = sorted[2]!;
    pushUnique(changes, "Ordered moment start, peak and end.");
  }

  const minAllowedPeak = Math.min(keepEnd - minTailFrames, keepStart + minLeadFrames);
  const maxAllowedPeak = Math.max(minAllowedPeak, keepEnd - minTailFrames);
  if (momentPeak < minAllowedPeak) {
    momentPeak = minAllowedPeak;
    pushUnique(changes, "Shifted the moment peak inside the kept range so lead-in and tail fit.");
  } else if (momentPeak > maxAllowedPeak) {
    momentPeak = maxAllowedPeak;
    pushUnique(changes, "Shifted the moment peak inside the kept range so lead-in and tail fit.");
  }

  if (momentPeak - momentStart > maxLeadFrames) {
    momentStart = momentPeak - maxLeadFrames;
    pushUnique(changes, "Moved moment start closer to the peak (at most 0.8 s before).");
  } else if (momentPeak - momentStart < minLeadFrames) {
    momentStart = Math.max(keepStart, momentPeak - minLeadFrames);
    pushUnique(changes, "Widened moment start to at least 0.2 s before the peak.");
  }

  if (momentEnd - momentPeak > maxTailFrames) {
    momentEnd = momentPeak + maxTailFrames;
    pushUnique(changes, "Moved moment end closer to the peak (at most 2 s after).");
  } else if (momentEnd - momentPeak < minTailFrames) {
    momentEnd = Math.min(keepEnd, momentPeak + minTailFrames);
    pushUnique(changes, "Widened moment end to at least 0.3 s after the peak.");
  }

  let hook: { start: number; end: number } | null = null;
  if (anchors.hook !== null) {
    let hookStart = snap(anchors.hook.start);
    let hookEnd = snap(anchors.hook.end);
    if (hookStart > hookEnd) {
      [hookStart, hookEnd] = [hookEnd, hookStart];
      pushUnique(changes, "Swapped cold-open hook start and end into order.");
    }
    const clampedHookStart = Math.min(keepEnd, Math.max(keepStart, hookStart));
    const clampedHookEnd = Math.min(keepEnd, Math.max(keepStart, hookEnd));
    if (clampedHookStart !== hookStart || clampedHookEnd !== hookEnd) {
      hookStart = clampedHookStart;
      hookEnd = clampedHookEnd;
      pushUnique(changes, "Moved the cold-open hook inside the kept range.");
    }

    let hookClearedPeak = false;
    if (hookStart <= momentPeak && momentPeak < hookEnd) {
      const targetLen = Math.min(maxHookFrames, Math.max(minHookFrames, hookEnd - hookStart));
      hookEnd = momentPeak;
      if (hookEnd - hookStart < minHookFrames) {
        hookStart = Math.max(keepStart, hookEnd - targetLen);
      }
      if (hookEnd - hookStart < minHookFrames) {
        hook = null;
        pushUnique(changes, "Removed the cold-open hook because it covered the moment peak.");
        hookClearedPeak = true;
      } else {
        pushUnique(changes, "Trimmed the cold-open hook to end before the moment peak.");
      }
    }

    if (!hookClearedPeak) {
      const upperBound = hookEnd <= momentPeak ? momentPeak : keepEnd;
      if (hookEnd - hookStart > maxHookFrames) {
        hookEnd = hookStart + maxHookFrames;
        pushUnique(changes, "Shortened the cold-open hook to 5 s.");
      }
      if (hookEnd - hookStart < minHookFrames) {
        hookEnd = Math.min(upperBound, hookStart + minHookFrames);
        if (hookEnd - hookStart < minHookFrames) {
          hookStart = Math.max(keepStart, hookEnd - minHookFrames);
        }
        if (hookEnd - hookStart < minHookFrames) {
          hook = null;
          pushUnique(changes, "Removed the cold-open hook because it could not fit 1.5 s inside the kept range.");
        } else {
          hook = { start: hookStart, end: hookEnd };
          pushUnique(changes, "Extended the cold-open hook to 1.5 s.");
        }
      } else {
        hook = { start: hookStart, end: hookEnd };
      }
    }
  }

  const rawCuts = anchors.cuts.map((cut) => {
    let start = snap(cut.start);
    let end = snap(cut.end);
    if (start > end) {
      [start, end] = [end, start];
      pushUnique(changes, "Swapped a cut start and end into order.");
    }
    return { start, end };
  });
  rawCuts.sort((a, b) => a.start - b.start || a.end - b.end);

  const mergedCuts: Array<{ start: number; end: number }> = [];
  for (const cut of rawCuts) {
    const previous = mergedCuts.at(-1);
    if (previous && cut.start <= previous.end) {
      previous.end = Math.max(previous.end, cut.end);
      pushUnique(changes, "Merged overlapping cuts.");
    } else {
      mergedCuts.push({ ...cut });
    }
  }

  const minCutFrames = Math.max(1, secondsToFrame(MIN_CUT_SECONDS, fps));
  const cuts: Array<{ start: number; end: number }> = [];
  for (const cut of mergedCuts) {
    if (cut.start < keepStart || cut.end > keepEnd) {
      pushUnique(changes, "Dropped a cut outside the kept range.");
      continue;
    }
    if (cut.start <= momentEnd && cut.end >= momentStart) {
      pushUnique(changes, "Dropped a cut touching the moment.");
      continue;
    }
    if (cut.end - cut.start < minCutFrames) {
      pushUnique(changes, "Dropped a cut shorter than 0.3 s.");
      continue;
    }
    cuts.push(cut);
  }
  if (cuts.length > MAX_CUTS) {
    cuts.length = MAX_CUTS;
    pushUnique(changes, `Kept only the first ${MAX_CUTS} cuts.`);
  }

  return {
    hook,
    moment: { start: momentStart, peak: momentPeak, end: momentEnd },
    focus,
    keep: { start: keepStart, end: keepEnd },
    cuts,
    changes,
  };
}

function frameAnchorsToSeconds(
  frames: NormalizedFrameAnchors,
  fps: number,
): AutoEditAnchors {
  return {
    hook: frames.hook
      ? { start: frameToSeconds(frames.hook.start, fps), end: frameToSeconds(frames.hook.end, fps) }
      : null,
    moment: {
      start: frameToSeconds(frames.moment.start, fps),
      peak: frameToSeconds(frames.moment.peak, fps),
      end: frameToSeconds(frames.moment.end, fps),
    },
    focus: {
      start: { ...frames.focus.start },
      peak: { ...frames.focus.peak },
      end: { ...frames.focus.end },
    },
    keep: {
      start: frameToSeconds(frames.keep.start, fps),
      end: frameToSeconds(frames.keep.end, fps),
    },
    cuts: frames.cuts.map((cut) => ({
      start: frameToSeconds(cut.start, fps),
      end: frameToSeconds(cut.end, fps),
    })),
  };
}

export function normalizeAnchors(
  source: Pick<SegmentSource, "fps" | "frames">,
  anchors: AutoEditAnchors,
): { anchors: AutoEditAnchors; changes: string[] } {
  const normalized = normalizeFrameAnchors(source, anchors);
  return {
    anchors: frameAnchorsToSeconds(normalized, source.fps),
    changes: normalized.changes,
  };
}

function splitByCuts(
  startFrame: number,
  endFrame: number,
  cuts: ReadonlyArray<{ start: number; end: number }>,
): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let cursor = startFrame;
  for (const cut of cuts) {
    if (cut.end <= startFrame || cut.start >= endFrame) continue;
    const cutStart = Math.max(startFrame, cut.start);
    const cutEnd = Math.min(endFrame, cut.end);
    if (cutStart - cursor >= MIN_BODY_FRAMES) {
      ranges.push({ start: cursor, end: cutStart });
    }
    cursor = Math.max(cursor, cutEnd);
  }
  if (endFrame - cursor >= MIN_BODY_FRAMES) {
    ranges.push({ start: cursor, end: endFrame });
  }
  return ranges;
}

function beatEnabled(sections: AutoEditSections, role: AutoEditBeatRole): boolean {
  if (role === "replay") return sections.replays;
  if (role === "push_in") return sections.pushIn;
  return sections.crash;
}

function beatMotion(beat: AutoEditBeat, sourceSeconds: number, flowMaxSourceSeconds: number): PlanSegment["motion"] {
  if (beat.motion !== "auto") return beat.motion;
  if (beat.speed >= 1) return "repeat";
  return sourceSeconds <= flowMaxSourceSeconds ? "flow" : "blend";
}

function beatSegment(
  beat: AutoEditBeat,
  normalized: NormalizedFrameAnchors,
  fps: number,
  flowMaxSourceSeconds: number,
): PlanSegment {
  const startFrame = normalized.moment[beat.from];
  const endFrame = normalized.moment[beat.to];
  const segment: PlanSegment = {
    id: beat.id,
    role: beat.role,
    startFrame,
    endFrame,
    speed: beat.speed,
    motion: beatMotion(beat, (endFrame - startFrame) / fps, flowMaxSourceSeconds),
    audio: beat.audio,
    look: beat.look,
  };
  if (beat.zoom) {
    const from = normalized.focus[beat.zoom.from.focus];
    const to = normalized.focus[beat.zoom.to.focus];
    segment.zoom = {
      from: { scale: beat.zoom.from.scale, x: from.x, y: from.y },
      to: { scale: beat.zoom.to.scale, x: to.x, y: to.y },
      ease: beat.zoom.ease,
      rampFraction: beat.zoom.rampFraction,
    };
  }
  return segment;
}

export interface AutoEditBuildResult {
  plan: SegmentPlan;
  cues: AutoEditCue[];
  anchors: AutoEditAnchors;
  changes: string[];
}

export function buildAutoEditPlan(
  source: SegmentSource,
  anchors: AutoEditAnchors,
  sections: AutoEditSections = DEFAULT_AUTO_EDIT_SECTIONS,
  style: AutoEditStyle = CRASH_REPLAY,
): AutoEditBuildResult {
  const normalized = normalizeFrameAnchors(source, anchors);
  const segments: PlanSegment[] = [];
  let bodyIndex = 0;

  const pushBodyRanges = (startFrame: number, endFrame: number): void => {
    for (const range of splitByCuts(startFrame, endFrame, normalized.cuts)) {
      bodyIndex += 1;
      segments.push({
        id: `body-${bodyIndex}`,
        role: "body",
        startFrame: range.start,
        endFrame: range.end,
        speed: 1,
        motion: "repeat",
        audio: "source",
        look: "none",
      });
    }
  };

  if (style.coldOpen && sections.coldOpen && normalized.hook !== null && normalized.hook.end - normalized.hook.start >= MIN_BODY_FRAMES) {
    segments.push({
      id: "cold-open",
      role: "cold_open",
      startFrame: normalized.hook.start,
      endFrame: normalized.hook.end,
      speed: 1,
      motion: "repeat",
      audio: "source",
      look: "none",
    });
  }

  const beats = style.beats.filter((beat) => beatEnabled(sections, beat.role));
  if (beats.length === 0) {
    pushBodyRanges(normalized.keep.start, normalized.keep.end);
  } else {
    pushBodyRanges(normalized.keep.start, normalized.moment[style.bodyBreak]);
    for (const beat of beats) {
      const segment = beatSegment(beat, normalized, source.fps, style.flowMaxSourceSeconds);
      if (segmentOutputFrames(segment) >= MIN_BODY_FRAMES) segments.push(segment);
    }
    pushBodyRanges(normalized.moment[style.bodyResume], normalized.keep.end);
  }

  const plan: SegmentPlan = {
    version: 1,
    source,
    segments,
  };

  const cues: AutoEditCue[] = [];
  if (sections.sounds) {
    const startFrames = segmentOutputStartFrames(plan);
    const segmentStarts = new Map<string, number>();
    plan.segments.forEach((segment, index) => {
      segmentStarts.set(segment.id, frameToSeconds(startFrames[index]!, source.fps));
    });
    for (const cueSpec of style.cues) {
      const targetSeconds = segmentStarts.get(cueSpec.beatId);
      if (targetSeconds === undefined) continue;
      if (cueSpec.align === "accent") {
        const startSeconds = targetSeconds - builtinSound(cueSpec.sound).accentSeconds;
        if (startSeconds < 0) continue;
        cues.push({ sound: cueSpec.sound, startSeconds, volume: style.cueVolume });
      } else {
        cues.push({ sound: cueSpec.sound, startSeconds: targetSeconds, volume: style.cueVolume });
      }
    }
  }

  return {
    plan,
    cues,
    anchors: frameAnchorsToSeconds(normalized, source.fps),
    changes: normalized.changes,
  };
}
