type Segment = "a" | "b" | "c" | "d" | "e" | "f" | "g";

type GlyphMetrics = {
  bar: number;
  leg: number;
  width: number;
  height: number;
  gap: number;
};

export type SegmentText = {
  svg: string;
  width: number;
  height: number;
};

type SegmentTextOptions = {
  x: number;
  y: number;
  height: number;
  fill: string;
};

const DIGIT_SEGMENTS: Readonly<Record<string, readonly Segment[]>> = {
  "0": ["a", "b", "c", "d", "e", "f"],
  "1": ["b", "c"],
  "2": ["a", "b", "g", "e", "d"],
  "3": ["a", "b", "g", "c", "d"],
  "4": ["f", "g", "b", "c"],
  "5": ["a", "f", "g", "c", "d"],
  "6": ["a", "f", "g", "e", "c", "d"],
  "7": ["a", "b", "c"],
  "8": ["a", "b", "c", "d", "e", "f", "g"],
  "9": ["a", "b", "c", "d", "f", "g"],
  "-": ["g"],
};

const NARROW_CHARACTERS: ReadonlySet<string> = new Set([".", ":", " "]);

function metricsFor(height: number): GlyphMetrics {
  if (!Number.isFinite(height) || height < 7) throw new Error("Segment text needs a height of at least 7 pixels");
  const bar = Math.max(1, Math.round(height * 0.14));
  const leg = Math.max(1, Math.floor((height - 3 * bar) / 2));
  return { bar, leg, width: leg + 2 * bar, height: 3 * bar + 2 * leg, gap: Math.max(1, bar) };
}

function rect(x: number, y: number, width: number, height: number, fill: string): string {
  return `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${fill}"/>`;
}

function segmentRect(segment: Segment, x: number, y: number, metrics: GlyphMetrics, fill: string): string {
  const { bar, leg, width } = metrics;
  const across = width - 2 * bar;
  const lower = y + 2 * bar + leg;
  switch (segment) {
    case "a": return rect(x + bar, y, across, bar, fill);
    case "b": return rect(x + width - bar, y + bar, bar, leg, fill);
    case "c": return rect(x + width - bar, lower, bar, leg, fill);
    case "d": return rect(x + bar, y + metrics.height - bar, across, bar, fill);
    case "e": return rect(x, lower, bar, leg, fill);
    case "f": return rect(x, y + bar, bar, leg, fill);
    case "g": return rect(x + bar, y + bar + leg, across, bar, fill);
  }
}

function dots(character: string, x: number, y: number, metrics: GlyphMetrics, fill: string): string {
  const { bar, leg, height } = metrics;
  if (character === ".") return rect(x, y + height - bar, bar, bar, fill);
  if (character === ":") return rect(x, y + bar + Math.floor(leg / 2), bar, bar, fill) + rect(x, y + height - bar - Math.floor(leg / 2) - bar, bar, bar, fill);
  return "";
}

function glyph(character: string, x: number, y: number, metrics: GlyphMetrics, fill: string): { svg: string; advance: number } {
  if (NARROW_CHARACTERS.has(character)) {
    return { svg: dots(character, x, y, metrics, fill), advance: metrics.bar + metrics.gap };
  }
  const segments = DIGIT_SEGMENTS[character];
  if (!segments) throw new Error(`Segment text cannot draw "${character}"; it draws digits, ".", ":", "-" and spaces`);
  return {
    svg: segments.map((segment) => segmentRect(segment, x, y, metrics, fill)).join(""),
    advance: metrics.width + metrics.gap,
  };
}

export function segmentText(text: string, options: SegmentTextOptions): SegmentText {
  const metrics = metricsFor(options.height);
  const parts: string[] = [];
  let cursor = options.x;
  for (const character of text) {
    const drawn = glyph(character, cursor, options.y, metrics, options.fill);
    parts.push(drawn.svg);
    cursor += drawn.advance;
  }
  const width = text.length === 0 ? 0 : cursor - options.x - metrics.gap;
  return { svg: parts.join(""), width, height: metrics.height };
}
