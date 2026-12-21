import { randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { BrowserLog, HeadlessBrowser } from "@remotion/renderer";
import { openBrowser, renderFrames, selectComposition } from "@remotion/renderer";
import { withRemotionCancellation } from "../remotion-cancellation.js";
import { renderBrowserExecutable } from "../remotion/browser.js";
import type { LyricFrameProbe, LyricVideoProps } from "../remotion/lyric-video/types.js";
import { getSharedBundleLocation } from "../remotion/shared-bundle.js";

const LYRIC_CHUNK_FRAMES = 240;
export const LYRIC_INFO_FILE = "info.json";
const CONCURRENCY = 2;
const FRAME_TIMEOUT_MS = 180_000;
const CACHE_MIB = 320;
const JPEG_QUALITY = 95;
const COMPOSITION_ID = "lyric-video";
const CHROMIUM_OPTIONS = { gl: "swangle" } as const;

type Composition = Awaited<ReturnType<typeof selectComposition>>;

export interface LyricRenderSize {
  width: number;
  height: number;
  fps: number;
}

export interface LyricTimesOptions extends LyricRenderSize {
  catalogue?: boolean;
}

export interface LyricFramesOptions extends LyricRenderSize {
  outputDir: string;
  durationInFrames: number;
  frames?: readonly number[];
  chunkFrames?: number;
  concurrency?: number;
  onProgress?: (framesDone: number, total: number) => void;
  onChunk?: (framesDrawn: number, framesToDraw: number) => void;
}

export interface LyricConsoleLine {
  type: string;
  text: string;
}

export interface LyricRenderReport {
  probes: LyricFrameProbe[];
  info: Record<string, unknown> | null;
  console: LyricConsoleLine[];
}

export interface LyricFramesResult extends LyricRenderReport {
  drawn: number;
  outputDir: string;
}

export interface LyricTimeFrame {
  t: number;
  jpeg: Buffer;
  probe: LyricFrameProbe | null;
}

export interface LyricTimesResult extends LyricRenderReport {
  frames: LyricTimeFrame[];
}

interface RenderPass {
  bundleDir: string;
  props: LyricVideoProps;
  concurrency: number;
  signal: AbortSignal;
  report: LyricRenderReport;
  onFrame: (buffer: Buffer, frame: number) => void;
  onProbe: (probe: LyricFrameProbe) => void;
}

let chunkFramesSetting = LYRIC_CHUNK_FRAMES;

export function configureLyricChunkFramesForTests(frames: number | null): void {
  chunkFramesSetting = frames ?? LYRIC_CHUNK_FRAMES;
}

export function lyricFrameName(frame: number): string {
  return `f${String(frame).padStart(5, "0")}.jpg`;
}

export function lyricProbeName(frame: number): string {
  return `p${String(frame).padStart(5, "0")}.json`;
}

function bundleRelative(bundleDir: string, projectDir: string): string {
  const path = relative(bundleDir, projectDir);
  if (!path || path.startsWith("..") || isAbsolute(path)) throw new Error(`the lyric video project ${projectDir} is not inside the render bundle ${bundleDir}`);
  return path.split(sep).join("/");
}

function emptyReport(): LyricRenderReport {
  return { probes: [], info: null, console: [] };
}

function collectArtifact(pass: RenderPass, content: string | Uint8Array): void {
  const text = typeof content === "string" ? content : Buffer.from(content).toString("utf8");
  const probe = JSON.parse(text) as LyricFrameProbe;
  const { info, ...frameProbe } = probe;
  if (info) pass.report.info = info;
  pass.report.probes.push(frameProbe);
  pass.onProbe(probe);
}

function collectLog(report: LyricRenderReport, log: BrowserLog): void {
  if (log.type === "error" || log.type === "warning") report.console.push({ type: log.type, text: log.text });
}

async function openRenderBrowser(): Promise<HeadlessBrowser> {
  const browserExecutable = await renderBrowserExecutable();
  return openBrowser("chrome", {
    chromeMode: "headless-shell",
    chromiumOptions: CHROMIUM_OPTIONS,
    ...(browserExecutable ? { browserExecutable } : {}),
  });
}

async function pickComposition(pass: RenderPass, browser: HeadlessBrowser): Promise<Composition> {
  const composition = await selectComposition({
    serveUrl: pass.bundleDir,
    id: COMPOSITION_ID,
    inputProps: pass.props,
    puppeteerInstance: browser,
    chromiumOptions: CHROMIUM_OPTIONS,
    timeoutInMilliseconds: FRAME_TIMEOUT_MS,
    logLevel: "error",
  });
  return { ...composition, props: pass.props };
}

async function renderRange(pass: RenderPass, range: [number, number], known: Composition | null): Promise<Composition> {
  pass.signal.throwIfAborted();
  const browser = await openRenderBrowser();
  try {
    const composition = known ?? (await pickComposition(pass, browser));
    await withRemotionCancellation(pass.signal, (cancelSignal) => renderFrames({
      composition,
      serveUrl: pass.bundleDir,
      inputProps: pass.props,
      frameRange: range,
      imageFormat: "jpeg",
      jpegQuality: JPEG_QUALITY,
      outputDir: null,
      onStart: () => undefined,
      onFrameUpdate: () => undefined,
      onFrameBuffer: pass.onFrame,
      onArtifact: (artifact) => collectArtifact(pass, artifact.content),
      onBrowserLog: (log) => collectLog(pass.report, log),
      puppeteerInstance: browser,
      concurrency: pass.concurrency,
      timeoutInMilliseconds: FRAME_TIMEOUT_MS,
      chromiumOptions: CHROMIUM_OPTIONS,
      cancelSignal,
      logLevel: "error",
    }));
    return composition;
  } finally {
    await browser.close({ silent: true });
  }
}

export function frameChunks(frames: readonly number[], size: number): Array<[number, number]> {
  const chunks: Array<[number, number]> = [];
  for (const frame of frames) {
    const last = chunks.at(-1);
    if (last && frame === last[1] + 1 && frame - last[0] < size) last[1] = frame;
    else chunks.push([frame, frame]);
  }
  return chunks;
}

function allFrames(total: number): number[] {
  return Array.from({ length: total }, (_, frame) => frame);
}

function props(projectDir: string, size: LyricTimesOptions, durationInFrames: number, times: number[] | null, infoFrame = 0): LyricVideoProps {
  return {
    projectDir,
    width: size.width,
    height: size.height,
    fps: size.fps,
    durationInFrames,
    times,
    infoFrame,
    catalogue: size.catalogue === true,
    cacheMiB: CACHE_MIB,
    frameTimeoutMs: FRAME_TIMEOUT_MS,
  };
}

async function writeAtomically(path: string, data: Buffer | string): Promise<void> {
  const partial = `${path}.${randomUUID()}.tmp`;
  await writeFile(partial, data);
  await rename(partial, path);
}

async function writeProbe(dir: string, probe: LyricFrameProbe): Promise<void> {
  const { info, ...frameProbe } = probe;
  if (info) await writeAtomically(join(dir, LYRIC_INFO_FILE), JSON.stringify(info));
  await writeAtomically(join(dir, lyricProbeName(probe.frame)), JSON.stringify(frameProbe));
}

export async function renderLyricFrames(projectDir: string, options: LyricFramesOptions, signal: AbortSignal): Promise<LyricFramesResult> {
  signal.throwIfAborted();
  const wanted = options.frames ? [...new Set(options.frames)].sort((a, b) => a - b) : allFrames(options.durationInFrames);
  await mkdir(options.outputDir, { recursive: true });
  const report = emptyReport();
  if (wanted.length === 0) return { ...report, drawn: 0, outputDir: options.outputDir };
  const bundleDir = await getSharedBundleLocation();
  const writes: Array<Promise<void>> = [];
  let done = 0;
  const pass: RenderPass = {
    bundleDir,
    props: props(bundleRelative(bundleDir, projectDir), options, options.durationInFrames, null, wanted[0]),
    concurrency: options.concurrency ?? CONCURRENCY,
    signal,
    report,
    onFrame: (buffer, frame) => {
      writes.push(writeAtomically(join(options.outputDir, lyricFrameName(frame)), buffer));
      done += 1;
      options.onProgress?.(done, wanted.length);
    },
    onProbe: (probe) => {
      writes.push(writeProbe(options.outputDir, probe));
    },
  };
  let composition: Composition | null = null;
  let drawn = 0;
  try {
    for (const chunk of frameChunks(wanted, options.chunkFrames ?? chunkFramesSetting)) {
      composition = await renderRange(pass, chunk, composition);
      await Promise.all(writes);
      drawn += chunk[1] - chunk[0] + 1;
      options.onChunk?.(drawn, wanted.length);
    }
  } finally {
    await Promise.allSettled(writes);
  }
  await Promise.all(writes);
  report.probes.sort((a, b) => a.frame - b.frame);
  return { ...report, drawn: report.probes.length, outputDir: options.outputDir };
}

export async function renderLyricTimes(projectDir: string, times: readonly number[], size: LyricTimesOptions, signal: AbortSignal): Promise<LyricTimesResult> {
  signal.throwIfAborted();
  if (times.length === 0) return { ...emptyReport(), frames: [] };
  const bundleDir = await getSharedBundleLocation();
  const report = emptyReport();
  const buffers = new Map<number, Buffer>();
  const pass: RenderPass = {
    bundleDir,
    props: props(bundleRelative(bundleDir, projectDir), size, times.length, [...times]),
    concurrency: Math.min(CONCURRENCY, times.length),
    signal,
    report,
    onFrame: (buffer, frame) => {
      buffers.set(frame, buffer);
    },
    onProbe: () => undefined,
  };
  await renderRange(pass, [0, times.length - 1], null);
  const byFrame = new Map(report.probes.map((probe) => [probe.frame, probe]));
  report.probes.sort((a, b) => a.frame - b.frame);
  const frames = times.map((t, frame) => {
    const jpeg = buffers.get(frame);
    if (!jpeg) throw new Error(`the lyric engine returned no picture for ${t.toFixed(3)} s`);
    return { t, jpeg, probe: byFrame.get(frame) ?? null };
  });
  return { ...report, frames };
}
