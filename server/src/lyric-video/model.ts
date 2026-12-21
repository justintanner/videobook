import { z } from "zod";
import type { SongSection } from "../song/beat-map.js";
import type { SongWord } from "../song/lyric-sheet.js";

export const DEFAULT_BOARD_FPS = 30;
export const DEFAULT_BOARD_SIZE: BoardSize = { width: 1080, height: 1920 };
export const SHOT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const cropSchema = z.strictObject({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().positive().max(1),
  h: z.number().positive().max(1),
}).refine((crop) => crop.x + crop.w <= 1.001 && crop.y + crop.h <= 1.001, { message: "crop extends beyond the frame" });

const segmentSchema = z.strictObject({
  at: z.number().min(0),
  artifactId: z.string().min(1),
  inSeconds: z.number().min(0),
  crop: cropSchema.optional(),
});

const sourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("video"), segments: z.array(segmentSchema).min(1) }),
  z.strictObject({ kind: z.literal("image"), artifactId: z.string().min(1) }),
  z.strictObject({ kind: z.literal("none") }),
]);

const typeEntrySchema = z.looseObject({
  line: z.number().int().min(0),
  mode: z.string().optional(),
  text: z.string().optional(),
  placement: z.string().optional(),
});

const deviceSchema = z.looseObject({
  kind: z.string().min(1),
  line: z.number().int().min(0).optional(),
});

const shotSchema = z.looseObject({
  id: z.string().regex(SHOT_ID_PATTERN, "a shot id is 1 to 64 letters, digits, - or _, starting with a letter or digit"),
  t0: z.number().min(0),
  t1: z.number().min(0),
  section: z.string().optional(),
  lines: z.array(z.number().int().min(0)).optional(),
  lead_on_screen: z.boolean().optional(),
  framing: z.string().optional(),
  camera: z.string().optional(),
  type: z.array(typeEntrySchema).optional(),
  devices: z.array(deviceSchema).optional(),
  treatment: z.unknown().optional(),
  transition_in: z.unknown().optional(),
  chrome: z.union([z.boolean(), z.string()]).optional(),
  accent: z.string().optional(),
  subject_uv: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  notes: z.string().optional(),
  source: sourceSchema.optional(),
});

const sizeSchema = z.strictObject({
  width: z.number().int().positive().max(4096).multipleOf(2),
  height: z.number().int().positive().max(4096).multipleOf(2),
});

export const boardDocumentSchema = z.strictObject({
  version: z.literal(1),
  songArtifactId: z.string().min(1),
  fps: z.number().int().min(12).max(60),
  size: sizeSchema,
  look: z.looseObject({
    accent: z.string().optional(),
    fonts: z.looseObject({
      lyric: z.string().optional(),
      micro: z.string().optional(),
      display: z.string().optional(),
    }).optional(),
  }),
  shots: z.array(shotSchema),
});

export type BoardDocument = z.infer<typeof boardDocumentSchema>;
export type BoardShot = z.infer<typeof shotSchema>;
export type VideoSegment = z.infer<typeof segmentSchema>;
export type BoardSize = z.infer<typeof sizeSchema>;

export type BoardWord = Pick<SongWord, "w" | "line" | "t0" | "t1">;

export interface BoardLine {
  line: number;
  text: string;
}

export interface BoardAnalysis {
  beats: {
    duration: number;
    beats: readonly number[];
    downbeats: readonly number[];
    sections: ReadonlyArray<Pick<SongSection, "name" | "t0" | "t1">>;
  };
  words: {
    words: readonly BoardWord[];
    lines: readonly BoardLine[];
  };
}

export interface TimedWord {
  w: string;
  line: number;
  t0: number;
  t1: number;
}

export function timedWords(analysis: BoardAnalysis): TimedWord[] {
  return analysis.words.words.flatMap((word) =>
    word.t0 === null || word.t1 === null ? [] : [{ w: word.w, line: word.line, t0: word.t0, t1: word.t1 }],
  );
}

export function lineTexts(analysis: BoardAnalysis): Map<number, string> {
  return new Map(analysis.words.lines.map((line) => [line.line, line.text]));
}

export function isCodeDrawn(shot: BoardShot): boolean {
  return shot.source?.kind === "none";
}

export function isCameraDevice(kind: string): boolean {
  return kind.startsWith("cam.");
}
