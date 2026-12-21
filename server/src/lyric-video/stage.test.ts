import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runFfmpeg } from "../ffmpeg.js";
import { testBudget } from "../test-budget.js";
import { COMMON_VIDEO_FIXTURES, materializeVideoFixture } from "../test-media-fixtures.js";
import type { EngineAnalysis, EngineSource } from "./export.js";
import type { BoardDocument, BoardShot } from "./model.js";
import { boardDocumentSchema } from "./model.js";
import type { StagedLyricProject } from "./stage.js";
import { clipFrameIndices, withStagedLyricProject } from "./stage.js";
import { demoBoard, demoDisplay, demoEngineAnalysis, demoPlateSources } from "./test-analysis.js";

type Rgb = [number, number, number];

interface CropBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const SCENES = "0199b000-0000-7000-8000-000000000001";
const QUADRANTS = "0199b000-0000-7000-8000-000000000002";
const WIDE = "0199b000-0000-7000-8000-000000000003";
const BIG_IMAGE = "0199b000-0000-7000-8000-000000000004";
const SMALL_IMAGE = "0199b000-0000-7000-8000-000000000005";
const TOLERANCE = 10;

let root = "";
let bundleDir = "";
const paths = new Map<string, string>();

function analysis(duration: number): EngineAnalysis {
  return {
    beats: { duration, beats: [0, 0.5, 1, 1.5, 2], downbeats: [0, 2], sections: [{ name: "verse1", t0: 0, t1: duration }] },
    words: { words: [], lines: [] },
  };
}

function board(fps: number, shots: unknown[], size = { width: 1080, height: 1920 }): BoardDocument {
  return boardDocumentSchema.parse({ version: 1, songArtifactId: "song", fps, size, look: {}, shots });
}

function sources(): Map<string, EngineSource> {
  return new Map<string, EngineSource>([
    [SCENES, { kind: "video", path: paths.get(SCENES)! }],
    [QUADRANTS, { kind: "video", path: paths.get(QUADRANTS)! }],
    [WIDE, { kind: "video", path: paths.get(WIDE)! }],
    [BIG_IMAGE, { kind: "image", path: paths.get(BIG_IMAGE)! }],
    [SMALL_IMAGE, { kind: "image", path: paths.get(SMALL_IMAGE)! }],
  ]);
}

function stage<T>(document: BoardDocument, songAnalysis: EngineAnalysis, run: (project: StagedLyricProject) => Promise<T>, sourceMap = sources(), frames?: number[]): Promise<T> {
  return withStagedLyricProject(document, songAnalysis, sourceMap, { bundleDir, requestId: randomUUID(), signal: new AbortController().signal, ...(frames ? { frames } : {}) }, run);
}

async function clipFiles(project: StagedLyricProject): Promise<Map<string, Array<{ name: string; ino: number; bytes: Buffer }>>> {
  const clips = new Map<string, Array<{ name: string; ino: number; bytes: Buffer }>>();
  for (const job of project.exported.media.clips) {
    const dir = join(project.dir, "engine", job.dir);
    const names = (await readdir(dir)).sort();
    clips.set(job.name, await Promise.all(names.map(async (name) => ({ name, ino: (await stat(join(dir, name))).ino, bytes: await readFile(join(dir, name)) }))));
  }
  return clips;
}

async function pixelAt(file: string, u: number, v: number): Promise<Rgb> {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const x = Math.min(info.width - 1, Math.floor(u * info.width));
  const y = Math.min(info.height - 1, Math.floor(v * info.height));
  const at = (y * info.width + x) * info.channels;
  return [data[at]!, data[at + 1]!, data[at + 2]!];
}

async function sourcePixel(video: string, seconds: number, u: number, v: number): Promise<Rgb> {
  const out = join(root, `ref-${randomUUID()}.png`);
  await runFfmpeg(["-y", "-ss", seconds.toFixed(6), "-i", video, "-frames:v", "1", out]);
  try {
    return await pixelAt(out, u, v);
  } finally {
    await rm(out, { force: true });
  }
}

function expectClose(actual: Rgb, expected: Rgb): void {
  expect(Math.max(...actual.map((value, i) => Math.abs(value - expected[i]!))), `${actual.join(",")} vs ${expected.join(",")}`).toBeLessThanOrEqual(TOLERANCE);
}

async function frameNames(dir: string): Promise<string[]> {
  return (await readdir(dir)).filter((name) => /^f\d{5}\.jpg$/.test(name)).sort();
}

async function quadrantVideo(path: string): Promise<void> {
  const tile = (color: string) => ["-f", "lavfi", "-i", `color=c=${color}:s=80x60:r=24:d=2`];
  await runFfmpeg([
    "-y", ...tile("red"), ...tile("lime"), ...tile("blue"), ...tile("white"),
    "-filter_complex", "[0][1]hstack[top];[2][3]hstack[bottom];[top][bottom]vstack,format=yuv420p",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", path,
  ]);
}

function videoShot(id: string, t0: number, t1: number, artifactId: string, inSeconds: number, crop?: CropBox): unknown {
  return { id, t0, t1, source: { kind: "video", segments: [{ at: t0, artifactId, inSeconds, ...(crop ? { crop } : {}) }] } };
}

describe("withStagedLyricProject", () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "videobook-lyric-stage-"));
    bundleDir = join(root, "bundle");
    await mkdir(bundleDir);
    paths.set(SCENES, await materializeVideoFixture(COMMON_VIDEO_FIXTURES.sceneCuts));
    paths.set(WIDE, await materializeVideoFixture(COMMON_VIDEO_FIXTURES.cropHd));
    paths.set(QUADRANTS, join(root, "quadrants.mp4"));
    await quadrantVideo(paths.get(QUADRANTS)!);
    paths.set(BIG_IMAGE, join(root, "big.png"));
    paths.set(SMALL_IMAGE, join(root, "small.png"));
    await sharp({ create: { width: 3000, height: 1500, channels: 3, background: { r: 200, g: 40, b: 40 } } }).png().toFile(paths.get(BIG_IMAGE)!);
    await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 40, g: 40, b: 200 } } }).png().toFile(paths.get(SMALL_IMAGE)!);
  }, testBudget(120_000));

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  for (const fps of [24, 30]) {
    for (const crop of [undefined, { x: 0.5, y: 0.25, w: 0.5, h: 0.5 }]) {
      it(`cuts the planned frames of a segment at ${fps} fps ${crop ? "with" : "without"} a crop, from its in point to its end`, async () => {
        const inSeconds = 2;
        const document = board(fps, [videoShot("s001", 0, 2, SCENES, inSeconds, crop), { id: "s002", t0: 2, t1: 6 }]);
        const { planned, short, names, first, last, size, projectDir } = await stage(document, analysis(6), async (project) => {
          const job = project.exported.media.clips[0]!;
          const dir = join(project.dir, "engine", job.dir);
          const names = await frameNames(dir);
          return {
            planned: job.frames,
            short: project.shortClips,
            names,
            first: await pixelAt(join(dir, names[0]!), 0.5, 0.5),
            last: await pixelAt(join(dir, names[names.length - 1]!), 0.5, 0.5),
            size: await sharp(join(dir, names[0]!)).metadata(),
            projectDir: project.dir,
          };
        });

        expect(planned).toBe(2 * fps + 2);
        expect(short).toEqual([]);
        expect(names).toHaveLength(planned);
        expect(names[0]).toBe("f00001.jpg");
        const u = crop ? crop.x + crop.w / 2 : 0.5;
        const v = crop ? crop.y + crop.h / 2 : 0.5;
        expectClose(first, await sourcePixel(paths.get(SCENES)!, inSeconds, u, v));
        expectClose(last, await sourcePixel(paths.get(SCENES)!, inSeconds + (planned - 1) / fps, u, v));
        expect(first[0]).toBeGreaterThan(180);
        expect(last[0]).toBeGreaterThan(180);
        expect([size.width, size.height]).toEqual(crop ? [80, 60] : [160, 120]);
        expect(existsSync(projectDir)).toBe(false);
      }, testBudget(60_000));
    }
  }

  it("ends a segment on the source frame at its in point plus its planned frames", async () => {
    const inSeconds = 59 / 24;
    const frames = await stage(board(24, [videoShot("s001", 0, 2, SCENES, inSeconds)]), analysis(2), async (project) => {
      const dir = join(project.dir, "engine", "clips", "s001-1");
      const names = await frameNames(dir);
      return Promise.all([names[0]!, names[names.length - 2]!, names[names.length - 1]!].map((name) => pixelAt(join(dir, name), 0.5, 0.5)));
    });

    expectClose(frames[0]!, await sourcePixel(paths.get(SCENES)!, inSeconds, 0.5, 0.5));
    expectClose(frames[1]!, [0xe0, 0xe0, 0xe0]);
    expectClose(frames[2]!, [0x20, 0x60, 0xa0]);
    expectClose(frames[2]!, await sourcePixel(paths.get(SCENES)!, 4.5, 0.5, 0.5));
  }, testBudget(60_000));

  it("crops the named part of the picture", async () => {
    const quarters: Array<[CropBox, Rgb]> = [
      [{ x: 0, y: 0, w: 0.5, h: 0.5 }, [255, 0, 0]],
      [{ x: 0.5, y: 0, w: 0.5, h: 0.5 }, [0, 255, 0]],
      [{ x: 0, y: 0.5, w: 0.5, h: 0.5 }, [0, 0, 255]],
      [{ x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, [255, 255, 255]],
    ];
    const shots = quarters.map(([crop], i) => videoShot(`q${i + 1}`, i * 0.5, (i + 1) * 0.5, QUADRANTS, 0.5, crop));
    const centres = await stage(board(24, shots), analysis(2), (project) => Promise.all(project.exported.media.clips.map(async (job) => {
      const dir = join(project.dir, "engine", job.dir);
      return pixelAt(join(dir, (await frameNames(dir))[0]!), 0.5, 0.5);
    })));

    for (const [i, [crop, colour]] of quarters.entries()) {
      expectClose(centres[i]!, await sourcePixel(paths.get(QUADRANTS)!, 0.5, crop.x + crop.w / 2, crop.y + crop.h / 2));
      expectClose(centres[i]!, colour);
    }
  }, testBudget(60_000));

  it("scales footage down to cover the frame and never up", async () => {
    const shots = [videoShot("s001", 0, 0.5, WIDE, 0.5), videoShot("s002", 0.5, 1, SCENES, 0.5)];
    const sizes = await stage(board(24, shots, { width: 640, height: 360 }), analysis(1), (project) => Promise.all(project.exported.media.clips.map(async (job) => {
      const dir = join(project.dir, "engine", job.dir);
      const meta = await sharp(join(dir, (await frameNames(dir))[0]!)).metadata();
      return [meta.width, meta.height];
    })));

    expect(sizes).toEqual([[640, 360], [160, 120]]);
  }, testBudget(60_000));

  it("holds the last frame when the source ends before the planned frames, and says so", async () => {
    const result = await stage(board(24, [videoShot("s001", 0, 1, SCENES, 5)]), analysis(1), async (project) => {
      const dir = join(project.dir, "engine", "clips", "s001-1");
      const names = await frameNames(dir);
      const short = project.shortClips[0]!;
      return {
        short: project.shortClips,
        names,
        last: await readFile(join(dir, names[short.extracted - 1]!)),
        held: await Promise.all(names.slice(short.extracted).map((name) => readFile(join(dir, name)))),
      };
    });

    expect(result.short).toHaveLength(1);
    expect(result.short[0]).toMatchObject({ clip: "s001-1", planned: 26 });
    expect(result.short[0]!.extracted).toBeGreaterThanOrEqual(23);
    expect(result.short[0]!.extracted).toBeLessThan(26);
    expect(result.names).toHaveLength(26);
    expect(result.held.length).toBeGreaterThan(0);
    expect(result.held.every((frame) => frame.equals(result.last))).toBe(true);
  }, testBudget(60_000));

  it("picks a clip's frames for the render frames asked for, plus its first and last", () => {
    expect(clipFrameIndices({ firstFrame: 0, frames: 50 }, [5, 30, 50, 200])).toEqual([0, 5, 30, 49]);
    expect(clipFrameIndices({ firstFrame: 48, frames: 26 }, [5, 30, 50, 73, 74])).toEqual([0, 2, 25]);
  });

  it("stages only the frames asked for, the same pictures a full staging cuts, and links every other frame to the one before it", async () => {
    const document = board(24, [videoShot("s001", 0, 2, SCENES, 1), videoShot("s002", 2, 3, SCENES, 0)]);
    const frames = [5, 30, 50, 200];
    const full = await stage(document, analysis(3), clipFiles);
    const picked = await stage(document, analysis(3), async (project) => ({ files: await clipFiles(project), short: project.shortClips }), sources(), frames);

    expect(picked.short).toEqual([]);
    for (const [clip, indices] of [["s001-1", [0, 5, 30, 49]], ["s002-1", [0, 2, 25]]] as const) {
      const all = full.get(clip)!;
      const some = picked.files.get(clip)!;
      expect(some.map((file) => file.name)).toEqual(all.map((file) => file.name));
      expect(new Set(some.map((file) => file.ino)).size).toBe(indices.length);
      for (const index of indices) expect(some[index]!.bytes.equals(all[index]!.bytes), `${clip} frame ${index}`).toBe(true);
      for (const [index, file] of some.entries()) {
        const source = [...indices].reverse().find((present) => present <= index)!;
        expect(file.ino, `${clip} frame ${index}`).toBe(some[source]!.ino);
      }
    }
  }, testBudget(60_000));

  it("says when footage ends before a picked clip's last frame, and links the frames it lacks", async () => {
    const result = await stage(board(24, [videoShot("s001", 0, 1, SCENES, 5)]), analysis(1), async (project) => ({
      short: project.shortClips,
      files: (await clipFiles(project)).get("s001-1")!,
    }), sources(), [3]);

    expect(result.short).toEqual([{ clip: "s001-1", planned: 26, extracted: 4 }]);
    expect(result.files).toHaveLength(26);
    expect(new Set(result.files.slice(3).map((file) => file.ino)).size).toBe(1);
  }, testBudget(60_000));

  it("turns an image into a plate of at most 2400 px with no depth, and gives a shot with no source no EDL entry", async () => {
    const shots: BoardShot[] = [
      { id: "s001", t0: 0, t1: 1, source: { kind: "image", artifactId: BIG_IMAGE } },
      { id: "s002", t0: 1, t1: 1.5, source: { kind: "image", artifactId: SMALL_IMAGE } },
      { id: "s003", t0: 1.5, t1: 2, source: { kind: "none" } },
      { id: "s004", t0: 2, t1: 2.5 },
    ];
    const staged = await stage(board(30, shots), analysis(2.5), async (project) => ({
      big: await sharp(join(project.dir, "engine", "plates", "img-1.jpg")).metadata(),
      small: await sharp(join(project.dir, "engine", "plates", "img-2.jpg")).metadata(),
      plates: await readFile(join(project.dir, "engine", "plates.js"), "utf8"),
      edl: await readFile(join(project.dir, "engine", "edl.js"), "utf8"),
      colour: await pixelAt(join(project.dir, "engine", "plates", "img-1.jpg"), 0.5, 0.5),
    }));

    expect([staged.big.format, staged.big.width, staged.big.height]).toEqual(["jpeg", 2400, 1200]);
    expect([staged.small.width, staged.small.height]).toEqual([800, 600]);
    expectClose(staged.colour, [200, 40, 40]);
    expect(staged.plates).toBe('window.PLATES = {"img-1":{"file":"plates/img-1.jpg","boxes":{},"depth":false},"img-2":{"file":"plates/img-2.jpg","boxes":{},"depth":false}};\n');
    expect(staged.edl).toBe('window.EDL = {"s001":{"plate":"img-1"},"s002":{"plate":"img-2"}};\n');
  }, testBudget(60_000));

  it("writes all 25 scripts and the covering fonts beside them", async () => {
    const display = demoDisplay();
    display[1]!.tokens[0]!.txt = "สวัสดี";
    const files = await stage(demoBoard(), { ...demoEngineAnalysis(), display }, async (project) => {
      const engine = join(project.dir, "engine");
      const listed = await readdir(engine, { recursive: true });
      return listed.map((name) => name.split("\\").join("/")).filter((name) => /\.(js|woff2|jpg)$/.test(name)).sort();
    }, demoPlateSources());

    expect(files.filter((name) => name.endsWith(".js"))).toHaveLength(25);
    expect(files.filter((name) => name.startsWith("fonts/"))).toEqual([
      "fonts/noto-sans-thai-500-latin.woff2",
      "fonts/noto-sans-thai-500-thai.woff2",
      "fonts/noto-sans-thai-800-latin.woff2",
      "fonts/noto-sans-thai-800-thai.woff2",
    ]);
    expect(files.filter((name) => name.startsWith("plates/"))).toEqual(["plates/img-1.jpg", "plates/img-2.jpg", "plates/img-3.jpg"]);
  }, testBudget(60_000));

  it("removes the folder when the run fails, when ffmpeg fails, and refuses a request id that is not a name", async () => {
    let seen = "";
    await expect(stage(board(24, [videoShot("s001", 0, 1, SCENES, 1)]), analysis(1), async (project) => {
      seen = project.dir;
      throw new Error("the render failed");
    })).rejects.toThrow("the render failed");
    expect(seen).not.toBe("");
    expect(existsSync(seen)).toBe(false);

    const broken = new Map<string, EngineSource>([[SCENES, { kind: "video", path: join(root, "missing.mp4") }]]);
    await expect(stage(board(24, [videoShot("s001", 0, 1, SCENES, 1)]), analysis(1), () => Promise.resolve(null), broken)).rejects.toThrow("ffmpeg failed");
    expect(await readdir(bundleDir)).toEqual([]);

    await expect(withStagedLyricProject(board(24, []), analysis(1), sources(), { bundleDir, requestId: "../x", signal: new AbortController().signal }, () => Promise.resolve(null)))
      .rejects.toThrow('request id "../x" cannot name a folder');
  }, testBudget(60_000));
});
