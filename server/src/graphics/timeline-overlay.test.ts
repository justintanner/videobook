import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FFMPEG } from "../ffmpeg.js";
import { burnWatermarkInputArgs, burnWatermarkLoopSeconds } from "./burn.js";
import type { RenderedGraphicsStill } from "./render-stills.js";
import type { GraphicsOverlay } from "./timeline-overlay.js";
import { graphicsOverlay } from "./timeline-overlay.js";

const execFileAsync = promisify(execFile);
const frame = { width: 64, height: 48 };
const frameBytes = frame.width * frame.height * 3;
let root: string;
let red: string;
let green: string;
let blank: string;

async function image(name: string, left: number, color: string): Promise<string> {
  const path = join(root, name);
  const plate = await sharp({ create: { width: 24, height: 16, channels: 4, background: color } }).png().toBuffer();
  await sharp({ create: { ...frame, channels: 4, background: "#00000000" } })
    .composite([{ input: plate, left, top: 16 }]).png().toFile(path);
  return path;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "videobook-overlay-"));
  red = await image("red.png", 8, "#ff0000");
  green = await image("green.png", 20, "#00ff00");
  blank = await image("blank.png", 0, "#00000000");
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

function cue(path: string, first: number, end: number, fps: number, fade = 0): RenderedGraphicsStill {
  return {
    path, layerIds: [],
    timing: { start: first / fps, end: end / fps, fadeIn: fade, fadeOut: fade, enter: "fade", exit: "fade" },
  };
}

async function burn(stills: RenderedGraphicsStill[], fps: number, frames: number, inputs: number) {
  const overlay = await graphicsOverlay({
    stills, frame, frameRate: { numerator: fps, denominator: 1 }, signal: new AbortController().signal,
    firstInput: 1, base: "0:v", output: "out", outputDir: root,
  });
  if (!overlay) throw new Error("Missing graphics overlay");
  expect(overlay.inputArgs.filter((arg) => arg === "-i")).toHaveLength(inputs);
  expect(overlay.inputArgs).not.toContain("-loop");
  const { stdout } = await execFileAsync(FFMPEG, [
    "-v", "error", "-filter_complex_threads", "1", "-f", "lavfi", "-i", `color=c=black:s=${frame.width}x${frame.height}:r=${fps}`,
    ...overlay.inputArgs, "-filter_complex", overlay.filters.join(";"),
    "-map", "[out]", "-frames:v", String(frames), "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
  ], { encoding: "buffer", maxBuffer: frameBytes * (frames + 1) });
  expect(stdout.length).toBe(frames * frameBytes);
  return (index: number, x = 26) => {
    const offset = index * frameBytes + (22 * frame.width + x) * 3;
    return Array.from(stdout.subarray(offset, offset + 3));
  };
}

const film = { width: 180, height: 320 };
const frameRate = { numerator: 30, denominator: 1 };
const subtitleWindows = [[5, 21], [23, 39], [39, 55]];

async function subtitleFilms(fade: number) {
  const stills: RenderedGraphicsStill[] = [];
  const separate: GraphicsOverlay = { inputArgs: [], filters: [] };
  for (const [i, [first, end]] of subtitleWindows.entries()) {
    const plate = join(root, `subtitle-${i}.png`);
    const path = join(root, `full-${i}.png`);
    const left = 20 + i;
    const top = 60 + i;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="136" height="42">
      <rect width="136" height="42" rx="9" fill="#141414" opacity=".7"/>
      <g text-anchor="middle" fill="white" font-family="sans-serif">
        <text x="68" y="18" font-size="16">Subtitle ${i + 1}</text>
        <text x="68" y="33" font-size="10">Second line ${i + 1}</text>
      </g></svg>`;
    await sharp({ create: { ...film, channels: 4, background: "#00000000" } })
      .composite([{ input: Buffer.from(svg), left, top }]).png().toFile(path);
    await sharp(path).extract({ left, top, width: 136, height: 42 }).png().toFile(plate);
    const still = cue(path, first, end, 30, fade);
    stills.push(still);
    const loop = burnWatermarkLoopSeconds(still.timing, first / 30, end / 30, 2);
    separate.inputArgs.push("-threads", "1", ...burnWatermarkInputArgs(plate, loop, "30/1"));
    const alpha = fade ? `,fade=t=in:st=${first / 30}:d=${fade}:alpha=1,fade=t=out:st=${(end / 30 - fade).toFixed(3)}:d=${fade}:alpha=1` : "";
    const from = i === 0 ? "0:v" : `v${i}`;
    const to = i === subtitleWindows.length - 1 ? "out" : `v${i + 1}`;
    separate.filters.push(`[${i + 1}:v]format=rgba${alpha}[g${i}]`);
    separate.filters.push(`[${from}][g${i}]overlay=${left}:${top}:format=auto:enable='between(n,${first},${end - 1})'[${to}]`);
  }
  const shared = await graphicsOverlay({
    stills, frame: film, frameRate, firstInput: 1, base: "0:v", output: "out", outputDir: root, signal: new AbortController().signal,
  });
  if (!shared) throw new Error("Missing subtitle overlay");
  return { separate, shared };
}

async function filmFrames(overlay: GraphicsOverlay): Promise<Buffer> {
  const { stdout } = await execFileAsync(FFMPEG, [
    "-v", "error", "-filter_complex_threads", "1", "-f", "lavfi", "-i", `testsrc2=s=${film.width}x${film.height}:r=30:d=2`,
    ...overlay.inputArgs, "-filter_complex", overlay.filters.join(";"),
    "-map", "[out]", "-pix_fmt", "yuv420p", "-f", "rawvideo", "pipe:1",
  ], { encoding: "buffer", maxBuffer: film.width * film.height * 2 * 60 });
  return stdout;
}

describe("timeline graphics overlay", () => {
  it.each([0, 0.133, 0.15])("matches separate PNG inputs on every unencoded frame with %s s fades", async (fade) => {
    const { separate, shared } = await subtitleFilms(fade);
    const before = await filmFrames(separate);
    const after = await filmFrames(shared);
    const bytes = film.width * film.height * 3 / 2;
    expect(before.length).toBe(60 * bytes);
    expect(after.length).toBe(before.length);
    for (let i = 0; i < 60; i++) {
      const start = i * bytes;
      expect(after.subarray(start, start + bytes).equals(before.subarray(start, start + bytes)), `frame ${i}`).toBe(true);
    }
  });

  it.each([24, 25, 30])("fades late cues on the right frames and leaves the gaps empty at %i fps", async (fps) => {
    const first = 5 * fps + 1;
    const next = first + 17;
    const pixel = await burn([cue(green, next, next + 12, fps, 4 / fps), cue(red, first, first + 12, fps, 4 / fps)], fps, next + 13, 1);
    for (const [start, channel] of [[first, 0], [next, 1]]) {
      const expected = [0, 64, 128, 191, 255, 255, 255, 255, 255, 191, 128, 64];
      expect(pixel(start - 1)).toEqual([0, 0, 0]);
      for (const [i, level] of expected.entries()) {
        expect(Math.abs(pixel(start + i)[channel] - level), `frame ${start + i}`).toBeLessThan(4);
      }
      expect(pixel(start + 12)).toEqual([0, 0, 0]);
    }
    expect(pixel(first + 5, 12)[0]).toBeGreaterThan(250);
    expect(pixel(next + 5, 12)).toEqual([0, 0, 0]);
    expect(pixel(next + 5, 40)[1]).toBeGreaterThan(250);
    const playlist = await readFile(join(root, "track-0.ffconcat"), "utf8");
    const durations = [...playlist.matchAll(/^duration (.*)$/gmu)].map((match) => Math.round(Number(match[1]) * fps));
    expect(durations).toEqual([12, 12]);
  });

  it("uses one input for 200 back-to-back subtitles and switches on the exact boundary", async () => {
    const stills = Array.from({ length: 200 }, (_, i) => cue(i % 2 ? green : red, i * 2 + 1, i * 2 + 3, 30));
    const pixel = await burn(stills, 30, 402, 1);
    expect(pixel(0)).toEqual([0, 0, 0]);
    for (let i = 0; i < stills.length; i++) {
      expect(pixel(i * 2 + 1)[i % 2]).toBeGreaterThan(250);
      expect(pixel(i * 2 + 2)[i % 2]).toBeGreaterThan(250);
    }
    expect(pixel(401)).toEqual([0, 0, 0]);
  });

  it("uses one input for 200 fading subtitles and draws only their active frames", async () => {
    const stills = Array.from({ length: 200 }, (_, i) => cue(i % 2 ? green : red, i * 8 + 1, i * 8 + 7, 30, 0.067));
    const pixel = await burn(stills, 30, 1600, 1);
    for (let i = 0; i < stills.length; i++) {
      expect(Math.abs(pixel(i * 8 + 2)[i % 2] - 128)).toBeLessThan(5);
      expect(pixel(i * 8 + 4)[i % 2]).toBeGreaterThan(250);
      expect(Math.abs(pixel(i * 8 + 6)[i % 2] - 128)).toBeLessThan(5);
      expect(pixel(i * 8 + 7)).toEqual([0, 0, 0]);
    }
  });

  it("keeps overlapping graphics in layer order and plays motion frames around the settled still", async () => {
    const top = cue(green, 4, 12, 24, 2 / 24);
    top.transitions = [
      { paths: [blank, green], start: 4 / 24, end: 6 / 24, fps: 24 },
      { paths: [green, blank], start: 10 / 24, end: 12 / 24, fps: 24 },
    ];
    const pixel = await burn([cue(red, 2, 14, 24), top, cue(green, 14, 16, 24)], 24, 17, 2);
    expect(pixel(1)).toEqual([0, 0, 0]);
    for (const i of [2, 4, 11, 13]) expect(pixel(i)[0]).toBeGreaterThan(250);
    for (const i of [5, 6, 9, 10, 14, 15]) expect(pixel(i)[1]).toBeGreaterThan(250);
    expect(pixel(7, 12)[0]).toBeGreaterThan(250);
    expect(pixel(16)).toEqual([0, 0, 0]);
  });

  it("skips an invisible track without shifting the remaining input indices", async () => {
    const pixel = await burn([cue(blank, 0, 16, 25), cue(red, 2, 6, 25), cue(green, 10, 14, 25)], 25, 16, 1);
    expect(pixel(5)[0]).toBeGreaterThan(250);
    expect(pixel(6)).toEqual([0, 0, 0]);
    expect(pixel(10)[1]).toBeGreaterThan(250);
    expect(pixel(14)).toEqual([0, 0, 0]);
  });
});
