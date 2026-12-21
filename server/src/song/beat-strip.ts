import sharp from "sharp";
import { pixelText } from "../pixel-text.js";
import { segmentText } from "../segment-digits.js";
import type { SongAnalysisDocument } from "./analyze.js";
import type { HitsEnvelopes } from "./hits.js";
import type { SummaryWindow } from "./summary.js";

const WIDTH = 1600;
const GUTTER = 104;
const PAD = 8;
const GAP = 4;
const LABEL_HEIGHT = 14;
const DIGIT_HEIGHT = 12;
const BAR_ROW = 16;
const SECTION_ROW = 24;
const ENVELOPE_ROW = 36;
const HIT_ROW = 14;
const WORD_ROW = 24;
const RULER_ROW = 16;
const MIN_LABEL_SPACING = 30;
const RULER_STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120];

const BACKGROUND = "#030907";
const LABEL = "#6f9a82";
const TEXT = "#e1ffed";
const BEAT_LINE = "rgba(101, 190, 145, 0.2)";
const DOWNBEAT_LINE = "rgba(120, 232, 174, 0.48)";
const SECTION_HUES = ["99, 199, 216", "183, 148, 255", "244, 183, 64", "229, 138, 194"];
const ENVELOPES: ReadonlyArray<readonly [keyof HitsEnvelopes, string]> = [
  ["mix", "#c6f2d8"],
  ["drums", "#f4b740"],
  ["bass", "#b794ff"],
  ["other", "#63c7d8"],
  ["vocals", "#e58ac2"],
];
const HITS: ReadonlyArray<readonly ["kick" | "snare" | "hat", string]> = [
  ["kick", "#f4b740"],
  ["snare", "#e58ac2"],
  ["hat", "#63c7d8"],
];
const WORD_FILL = "rgba(114, 231, 170, 0.16)";
const WORD_STROKE = "#72e7aa";

interface Layout {
  window: SummaryWindow;
  x: (t: number) => number;
}

function number(value: number): string {
  return Number(value.toFixed(1)).toString();
}

function drawable(text: string): string {
  return text.replace(/[^A-Za-z0-9\-_.: ]/gu, "");
}

function label(text: string, y: number, height: number): string {
  const drawn = pixelText(drawable(text).toUpperCase(), { x: PAD, y: y + Math.max(0, (height - LABEL_HEIGHT) / 2), height: LABEL_HEIGHT, fill: LABEL });
  return drawn.svg;
}

function inside(layout: Layout, t: number): boolean {
  return t >= layout.window.start && t <= layout.window.end;
}

function verticalLines(layout: Layout, times: readonly number[], stroke: string, y0: number, y1: number): string {
  return times.filter((t) => inside(layout, t)).map((t) => {
    const x = number(layout.x(t));
    return `<line x1="${x}" y1="${y0}" x2="${x}" y2="${y1}" stroke="${stroke}" stroke-width="1"/>`;
  }).join("");
}

function spacedLabels(layout: Layout, items: ReadonlyArray<readonly [number, string]>, y: number): string {
  let last = -Infinity;
  return items.filter(([t]) => inside(layout, t)).map(([t, text]) => {
    const x = layout.x(t);
    if (x - last < MIN_LABEL_SPACING) return "";
    last = x;
    return segmentText(text, { x: x + 2, y, height: DIGIT_HEIGHT, fill: TEXT }).svg;
  }).join("");
}

function sectionBand(layout: Layout, document: SongAnalysisDocument, y: number): string {
  return document.beats.sections.map((section, index) => {
    const x0 = layout.x(Math.max(section.t0, layout.window.start));
    const x1 = layout.x(Math.min(section.t1, layout.window.end));
    if (x1 <= x0) return "";
    const hue = SECTION_HUES[index % SECTION_HUES.length]!;
    const name = pixelText(drawable(section.name), { x: x0 + 4, y: y + 5, height: LABEL_HEIGHT, fill: TEXT });
    const text = name.width + 8 <= x1 - x0 ? name.svg : "";
    return `<rect x="${number(x0)}" y="${y}" width="${number(x1 - x0)}" height="${SECTION_ROW}" fill="rgba(${hue}, 0.22)" stroke="rgba(${hue}, 0.9)" stroke-width="1"/>${text}`;
  }).join("");
}

function envelopeRow(layout: Layout, values: readonly number[], fps: number, peak: number, y: number, color: string): string {
  const first = Math.max(0, Math.floor(layout.window.start * fps));
  const last = Math.min(values.length - 1, Math.ceil(layout.window.end * fps));
  if (last <= first || peak <= 0) return "";
  const base = y + ENVELOPE_ROW;
  const points: string[] = [`${number(layout.x(first / fps))},${base}`];
  for (let i = first; i <= last; i += 1) {
    points.push(`${number(layout.x(i / fps))},${number(base - (Math.max(0, values[i]!) / peak) * (ENVELOPE_ROW - 2))}`);
  }
  points.push(`${number(layout.x(last / fps))},${base}`);
  return `<polygon points="${points.join(" ")}" fill="${color}" fill-opacity="0.55" stroke="${color}" stroke-width="1"/>`;
}

function hitRow(layout: Layout, times: readonly number[], y: number, color: string): string {
  return verticalLines(layout, times, color, y + 2, y + HIT_ROW - 2);
}

function wordRow(layout: Layout, document: SongAnalysisDocument, y: number): string {
  const words = document.words?.words ?? [];
  return words.filter((word) => word.t0 !== null && word.t1 !== null && word.t1 >= layout.window.start && word.t0 <= layout.window.end).map((word) => {
    const x0 = layout.x(Math.max(word.t0!, layout.window.start));
    const x1 = layout.x(Math.min(word.t1!, layout.window.end));
    const text = pixelText(drawable(word.w), { x: x0 + 2, y: y + 8, height: 7, fill: TEXT });
    return `<rect x="${number(x0)}" y="${y + 3}" width="${number(Math.max(1, x1 - x0))}" height="${WORD_ROW - 6}" fill="${WORD_FILL}" stroke="${WORD_STROKE}" stroke-width="1"/>${text.width + 4 <= x1 - x0 ? text.svg : ""}`;
  }).join("");
}

function rulerTimes(window: SummaryWindow, plotWidth: number): number[] {
  const span = window.end - window.start;
  const step = RULER_STEPS.find((candidate) => (candidate / span) * plotWidth >= 64) ?? RULER_STEPS[RULER_STEPS.length - 1]!;
  const times: number[] = [];
  for (let t = Math.ceil(window.start / step) * step; t <= window.end; t += step) times.push(Number(t.toFixed(3)));
  return times;
}

export async function beatStrip(document: SongAnalysisDocument, window: SummaryWindow): Promise<Buffer> {
  const plotWidth = WIDTH - GUTTER - PAD;
  const span = Math.max(window.end - window.start, 1e-3);
  const layout: Layout = { window, x: (t) => GUTTER + ((t - window.start) / span) * plotWidth };
  const parts: string[] = [];
  let y = PAD;
  const barItems = document.beats.downbeats.map((t, bar) => [t, String(bar)] as const);
  parts.push(label("bars", y, BAR_ROW), spacedLabels(layout, barItems, y + 2));
  y += BAR_ROW + GAP;
  const gridTop = y;
  parts.push(label("sections", y, SECTION_ROW), sectionBand(layout, document, y));
  y += SECTION_ROW + GAP;
  const env = document.hits.env24;
  const peak = ENVELOPES.reduce((most, [name]) => env[name].reduce((top, value) => Math.max(top, value), most), 0);
  for (const [name, color] of ENVELOPES) {
    parts.push(label(name, y, ENVELOPE_ROW), envelopeRow(layout, env[name], document.hits.fps, peak, y, color));
    y += ENVELOPE_ROW + GAP;
  }
  for (const [name, color] of HITS) {
    parts.push(label(name, y, HIT_ROW), hitRow(layout, document.hits[name], y, color));
    y += HIT_ROW + GAP;
  }
  parts.push(label("words", y, WORD_ROW), wordRow(layout, document, y));
  y += WORD_ROW + GAP;
  const gridBottom = y - GAP;
  parts.push(label("sec", y, RULER_ROW), spacedLabels(layout, rulerTimes(window, plotWidth).map((t) => [t, String(t)] as const), y + 2));
  y += RULER_ROW + PAD;
  const grid = verticalLines(layout, document.beats.beats, BEAT_LINE, gridTop, gridBottom)
    + verticalLines(layout, document.beats.downbeats, DOWNBEAT_LINE, gridTop - BAR_ROW - GAP, gridBottom);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${y}"><rect width="${WIDTH}" height="${y}" fill="${BACKGROUND}"/>${grid}${parts.join("")}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
