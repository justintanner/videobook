import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getSharedBundleLocation } from "../remotion/shared-bundle.js";
import { testBudget } from "../test-budget.js";
import { COMMON_VIDEO_FIXTURES, materializeVideoFixture } from "../test-media-fixtures.js";
import type { EngineSource } from "./export.js";
import { lyricFrameName, renderLyricFrames } from "./frames.js";
import { engineInfo, lyricGate, missingMedia } from "./probes.js";
import { withStagedLyricProject } from "./stage.js";
import { demoBoard, demoDisplay, demoEngineAnalysis, demoPlateSources } from "./test-analysis.js";

const SIZE = { width: 640, height: 360, fps: 24 } as const;
const FRAMES = 8 * SIZE.fps;
const FOOTAGE = "0199c000-0000-7000-8000-000000000001";

async function meanLevel(file: string): Promise<number> {
  const stats = await sharp(file).stats();
  return stats.channels.slice(0, 3).reduce((sum, channel) => sum + channel.mean, 0) / 3;
}

describe("staged lyric video project", () => {
  let bundleDir = "";
  let outputDir = "";

  beforeAll(async () => {
    bundleDir = await getSharedBundleLocation();
    outputDir = await mkdtemp(join(tmpdir(), "videobook-lyric-stage-frames-"));
  }, testBudget(300_000));

  afterAll(async () => {
    await rm(outputDir, { recursive: true, force: true });
  });

  it("renders the staged demo board with footage, plates and a covering font, and no missing media or page error", async () => {
    const board = demoBoard(SIZE, SIZE.fps);
    board.shots[1]!.transition_in = "cut";
    board.shots[1]!.source = {
      kind: "video",
      segments: [
        { at: 3, artifactId: FOOTAGE, inSeconds: 0.5 },
        { at: 3.5, artifactId: FOOTAGE, inSeconds: 2.5 },
        { at: 4, artifactId: FOOTAGE, inSeconds: 2.6, crop: { x: 0.25, y: 0, w: 0.5, h: 1 } },
      ],
    };
    const display = demoDisplay();
    display[1]!.tokens[1]!.txt = "ทุก";
    const analysis = { ...demoEngineAnalysis(), display };
    const sources = new Map<string, EngineSource>([...demoPlateSources(), [FOOTAGE, { kind: "video", path: await materializeVideoFixture(COMMON_VIDEO_FIXTURES.sceneCuts) }]]);
    const requestId = randomUUID();

    const result = await withStagedLyricProject(board, analysis, sources, { bundleDir, requestId, title: "Demo", signal: new AbortController().signal }, async (project) => {
      expect(project.exported.unresolved).toEqual([]);
      expect(project.exported.media.clips.map((job) => job.name)).toEqual(["s002-1", "s002-2", "s002-3"]);
      expect(project.exported.media.fonts).toHaveLength(4);
      expect(project.shortClips).toEqual([]);
      return renderLyricFrames(project.dir, { ...SIZE, outputDir, durationInFrames: FRAMES }, new AbortController().signal);
    });

    expect(existsSync(join(bundleDir, `lyric-video-${requestId}`))).toBe(false);
    expect(readdirSync(outputDir).filter((name) => name.endsWith(".jpg"))).toHaveLength(FRAMES);
    expect(missingMedia(result.probes, result.info)).toEqual({ files: [], frames: [] });
    expect(engineInfo(result.info)).toMatchObject({ ready: true, fontsFailed: [], missingMedia: [], pageMissing: [], lyrics: 2, tokens: 6, shots: 3 });
    expect(result.console.filter((line) => line.type === "error")).toEqual([]);
    expect(lyricGate(display, result.probes, SIZE.fps)).toMatchObject({ gate: "6/6", ok: true });
    const dark = await meanLevel(join(outputDir, lyricFrameName(Math.round(3.4 * SIZE.fps))));
    const light = await meanLevel(join(outputDir, lyricFrameName(Math.round(3.9 * SIZE.fps))));
    expect(light - dark).toBeGreaterThan(60);
  }, testBudget(600_000));
});
