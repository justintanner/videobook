import { mkdir, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { BrowserLog, HeadlessBrowser } from "@remotion/renderer";
import { openBrowser, renderFrames, selectComposition } from "@remotion/renderer";
import { withRemotionCancellation } from "../remotion-cancellation.js";
import { renderBrowserExecutable } from "../remotion/browser.js";
import type { LyricFrameProbe, LyricVideoProps } from "../remotion/lyric-video/types.js";
import { getSharedBundleLocation } from "../remotion/shared-bundle.js";

const LYRIC_CHUNK_FRAMES = 240;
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
  chunkFrames?: number;
  concurrency?: number;
  onProgress?: (framesDone: number, total: number) => void;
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
  frames: number;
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
}

export function lyricFrameName(frame: number): string {
  return `f${String(frame).padStart(5, "0")}.jpg`;
}

function bundleRelative(bundleDir: string, projectDir: string): string {
  const path = relative(bundleDir, projectDir);
  if (!path || path.startsWith("..") || isAbsolute(path)) throw new Error(`the lyric video project ${projectDir} is not inside the render bundle ${bundleDir}`);
  return path.split(sep).join("/");
}

function emptyReport(): LyricRenderReport {
  return { probes: [], info: null, console: [] };
}

function collectArtifact(report: LyricRenderReport, content: string | Uint8Array): void {
  const text = typeof content === "string" ? content : Buffer.from(content).toString("utf8");
  const probe = JSON.parse(text) as LyricFrameProbe;
  const { info, ...frameProbe } = probe;
  if (info) report.info = info;
  report.probes.push(frameProbe);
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
      onArtifact: (artifact) => collectArtifact(pass.report, artifact.content),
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

function chunkRanges(total: number, size: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (let start = 0; start < total; start += size) ranges.push([start, Math.min(total, start + size) - 1]);
  return ranges;
}

function props(projectDir: string, size: LyricTimesOptions, durationInFrames: number, times: number[] | null): LyricVideoProps {
  return {
    projectDir,
    width: size.width,
    height: size.height,
    fps: size.fps,
    durationInFrames,
    times,
    infoFrame: 0,
    catalogue: size.catalogue === true,
    cacheMiB: CACHE_MIB,
    frameTimeoutMs: FRAME_TIMEOUT_MS,
  };
}

async function writeFrame(dir: string, frame: number, buffer: Buffer): Promise<void> {
  const path = join(dir, lyricFrameName(frame));
  await writeFile(`${path}.tmp`, buffer);
  await rename(`${path}.tmp`, path);
}

export async function renderLyricFrames(projectDir: string, options: LyricFramesOptions, signal: AbortSignal): Promise<LyricFramesResult> {
  signal.throwIfAborted();
  const bundleDir = await getSharedBundleLocation();
  await mkdir(options.outputDir, { recursive: true });
  const report = emptyReport();
  const writes: Array<Promise<void>> = [];
  let done = 0;
  const pass: RenderPass = {
    bundleDir,
    props: props(bundleRelative(bundleDir, projectDir), options, options.durationInFrames, null),
    concurrency: options.concurrency ?? CONCURRENCY,
    signal,
    report,
    onFrame: (buffer, frame) => {
      writes.push(writeFrame(options.outputDir, frame, buffer));
      done += 1;
      options.onProgress?.(done, options.durationInFrames);
    },
  };
  let composition: Composition | null = null;
  try {
    for (const range of chunkRanges(options.durationInFrames, options.chunkFrames ?? LYRIC_CHUNK_FRAMES)) {
      composition = await renderRange(pass, range, composition);
    }
  } finally {
    await Promise.allSettled(writes);
  }
  await Promise.all(writes);
  report.probes.sort((a, b) => a.frame - b.frame);
  return { ...report, frames: options.durationInFrames, outputDir: options.outputDir };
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
