import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getSharedBundleLocation } from "../remotion/shared-bundle.js";
import { testBudget } from "../test-budget.js";
import { lyricFrameName, renderLyricFrames, renderLyricTimes } from "./frames.js";
import type { GateLine, GateShot } from "./probes.js";
import { engineInfo, layerCheck, lyricGate, missingMedia } from "./probes.js";
import type { StagedDemoProject } from "./test-demo-project.js";
import { DEMO_PROJECT_DIR, DEMO_SONG_SECONDS, stageDemoProject } from "./test-demo-project.js";

const SIZE = { width: 640, height: 360, fps: 24 } as const;
const FRAMES = DEMO_SONG_SECONDS * SIZE.fps;

async function demoLyrics(): Promise<GateLine[]> {
  const text = await readFile(join(DEMO_PROJECT_DIR, "engine", "lyrics.js"), "utf8");
  return JSON.parse(text.replace(/^window\.LYR\s*=\s*/, "").replace(/;\s*$/, "")) as GateLine[];
}

async function demoShots(): Promise<GateShot[]> {
  return (JSON.parse(await readFile(join(DEMO_PROJECT_DIR, "board", "shots.json"), "utf8")) as { shots: GateShot[] }).shots;
}

function remotionTempDirs(): string[] {
  return readdirSync(tmpdir()).filter((name) => name.startsWith("remotion-") && !name.startsWith("remotion-webpack-bundle-")).sort();
}

function childBrowsers(): string[] {
  try {
    return execFileSync("ps", ["-o", "pid=,args=", "--ppid", String(process.pid)], { encoding: "utf8" })
      .split("\n")
      .filter((line) => /headless/i.test(line));
  } catch {
    return [];
  }
}

describe("lyric video frames", () => {
  let bundleDir = "";
  const outputs: string[] = [];
  const staged: StagedDemoProject[] = [];

  beforeAll(async () => {
    bundleDir = await getSharedBundleLocation();
  }, testBudget(300_000));

  afterAll(async () => {
    await Promise.all([...outputs.map((dir) => rm(dir, { recursive: true, force: true })), ...staged.map((project) => project.remove())]);
  });

  async function stage(): Promise<StagedDemoProject> {
    const project = await stageDemoProject(bundleDir);
    staged.push(project);
    return project;
  }

  async function outputDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "videobook-lyric-frames-"));
    outputs.push(dir);
    return dir;
  }

  it("renders the demo project with every lyric drawn, no missing media and the engine's device warning", async () => {
    const project = await stage();
    const dir = await outputDir();
    const result = await renderLyricFrames(project.dir, { ...SIZE, outputDir: dir, durationInFrames: FRAMES }, new AbortController().signal);

    expect(readdirSync(dir).filter((name) => name.endsWith(".jpg"))).toHaveLength(FRAMES);
    expect(result.probes.map((probe) => probe.frame)).toEqual(Array.from({ length: FRAMES }, (_, frame) => frame));
    const chosen = await Promise.all([36, 108, 168].map((frame) => readFile(join(dir, lyricFrameName(frame)))));
    expect(chosen[0]!.equals(chosen[1]!)).toBe(false);
    expect(chosen[1]!.equals(chosen[2]!)).toBe(false);
    expect(chosen[0]!.equals(chosen[2]!)).toBe(false);

    const info = engineInfo(result.info);
    expect(info).toMatchObject({ ready: true, fontsFailed: [], missingMedia: [], pageMissing: [], lyrics: 2, tokens: 6, shots: 3 });
    expect(info.deviceWarnings).toContainEqual(expect.stringContaining("unknown device kind 'demo-not-registered'"));
    expect(missingMedia(result.probes, result.info)).toEqual({ files: [], frames: [] });
    expect(lyricGate(await demoLyrics(), result.probes, SIZE.fps)).toMatchObject({ gate: "6/6", ok: true });
    expect(layerCheck(await demoShots(), result.probes, SIZE.fps).failing).toEqual([]);
    expect(result.console.filter((line) => line.type === "error")).toEqual([]);
  }, testBudget(600_000));

  it("names a missing plate and the frames that need it", async () => {
    const project = await stage();
    await rm(join(project.dir, "plates", "grad-c.jpg"));
    const result = await renderLyricTimes(project.dir, [1.5, 4.5, 7.0], SIZE, new AbortController().signal);

    expect(result.frames.map((frame) => frame.t)).toEqual([1.5, 4.5, 7.0]);
    expect(result.frames.every((frame) => frame.jpeg.length > 0)).toBe(true);
    const report = missingMedia(result.probes, result.info);
    expect(report.files.map((file) => file.src)).toEqual([expect.stringMatching(/\/plates\/grad-c\.jpg$/)]);
    expect(report.frames.map((frame) => frame.t)).toEqual([7.0]);
    expect(report.frames[0]!.missing).toEqual([expect.stringMatching(/\/plates\/grad-c\.jpg$/)]);
  }, testBudget(300_000));

  it("stops the browser on cancel and leaves no staged folder or Remotion temp folder behind", async () => {
    const before = remotionTempDirs();
    const project = await stage();
    const dir = await outputDir();
    const controller = new AbortController();
    const render = renderLyricFrames(project.dir, {
      ...SIZE,
      outputDir: dir,
      durationInFrames: FRAMES,
      onProgress: (done) => {
        if (done >= 5) controller.abort();
      },
    }, controller.signal);

    await expect(render).rejects.toThrow();
    await project.remove();
    expect(existsSync(project.dir)).toBe(false);
    expect(readdirSync(dir).length).toBeLessThan(FRAMES);
    await expect.poll(childBrowsers, { timeout: testBudget(30_000), interval: 250 }).toEqual([]);
    expect(remotionTempDirs()).toEqual(before);
  }, testBudget(300_000));
});
