import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { probeVideo, runFfmpeg, type ProbeResult } from "../ffmpeg.js";
import { testBudget } from "../test-budget.js";
import { planRemakeClip, remakeEditPrompt, remakeFramePrompt, remakeReferencePrompt, remakeTrimArgs, trimWithinPlan } from "./remake-plan.js";
import { checkRemakeAspectRatio } from "./remake-preflight.js";
import type { RankedVideo } from "./types.js";

function makeCandidateVideo(overrides: Partial<RankedVideo> = {}): RankedVideo {
  return {
    platform: "tiktok",
    videoId: "7712855322238422292",
    url: "https://www.tiktok.com/@shopcctv/video/7712855322238422292",
    author: { handle: "shopcctv" },
    caption: "เต้นหน้าตู้เติมน้ำมัน #เติมน้ำมัน",
    createdAt: "2026-12-10T01:00:00.000Z",
    durationSeconds: 12,
    metrics: { views: 250_000, likes: 12_000 },
    source: "endless",
    sourceRank: 1,
    observedAt: "2026-12-10T02:00:00.000Z",
    rank: 1,
    sources: ["endless"],
    fallback: false,
    ...overrides,
  };
}

function fakeProbe(width: number, height: number, rotationDegrees = 0, sar = { numerator: 1, denominator: 1 }): Pick<ProbeResult, "width" | "height" | "videoStream"> {
  return {
    width,
    height,
    videoStream: {
      index: 0,
      timeBase: { numerator: 1, denominator: 30 },
      durationTicks: 300,
      codec: "h264",
      video: { width, height, rotationDegrees, pixelAspect: sar },
    },
  };
}

describe("nightly remake local checks", () => {
  let scratch = "";

  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), "videobook-remake-selection-"));
  });

  afterAll(async () => {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  });

  describe("aspect ratio (near 9:16)", () => {
    it("rejects the 10 Dec 1:1 square source (720x720) using real ffprobe", async () => {
      const squarePath = join(scratch, "d10-square-720x720.mp4");
      await runFfmpeg([
        "-y",
        "-f", "lavfi", "-i", "color=c=navy:s=720x720:r=12:d=6",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        squarePath,
      ]);
      const check = checkRemakeAspectRatio(await probeVideo(squarePath));
      expect(check.ok).toBe(false);
      if (!check.ok) {
        expect(check.reason).toContain("720x720");
        expect(check.reason).toContain("1:1");
        expect(check.reason).toContain("9:16");
      }
    }, testBudget(30_000));

    it("accepts portrait 9:16, near-9:16, and rotated 9:16 while rejecting 16:9, 4:5, 3:4, and 2:3", () => {
      expect(checkRemakeAspectRatio(fakeProbe(1080, 1920)).ok).toBe(true);
      expect(checkRemakeAspectRatio(fakeProbe(768, 1344)).ok).toBe(true);
      expect(checkRemakeAspectRatio(fakeProbe(144, 256)).ok).toBe(true);
      expect(checkRemakeAspectRatio(fakeProbe(1080, 2160)).ok).toBe(true);
      expect(checkRemakeAspectRatio(fakeProbe(1920, 1080, 90)).ok).toBe(true);
      for (const [w, h, label] of [
        [720, 720, "1:1"],
        [1920, 1080, "16:9"],
        [720, 960, "3:4"],
        [1080, 1350, "4:5"],
        [720, 1080, "2:3"],
      ] as const) {
        const result = checkRemakeAspectRatio(fakeProbe(w, h));
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.reason).toContain(`${w}x${h}`);
          expect(result.reason).toContain(label);
        }
      }
    });
  });

  describe("the clip window", () => {
    it("takes the first 15 s of a clip, or all of a shorter one, and skips clips under 5 s", () => {
      expect(planRemakeClip(makeCandidateVideo(), 12)).toMatchObject({
        ok: true, plan: { durationSeconds: 12, trimStartSeconds: 0, trimEndSeconds: 12 },
      });
      expect(planRemakeClip(makeCandidateVideo(), 24.37)).toMatchObject({
        ok: true, plan: { durationSeconds: 15, trimStartSeconds: 0, trimEndSeconds: 15 },
      });
      expect(planRemakeClip(makeCandidateVideo(), 7.126)).toMatchObject({ ok: true, plan: { durationSeconds: 7.13, trimEndSeconds: 7.13 } });
      expect(planRemakeClip(makeCandidateVideo(), 4)).toMatchObject({ ok: false, reason: "Shorter than 5s" });
    });

    it("cuts a silent clip of at most 15 s from a longer clip with sound, at 23.976, 29.97 and 30 fps (real ffmpeg)", async () => {
      for (const rate of ["24000/1001", "30000/1001", "30"]) {
        const name = rate.replace("/", "_");
        const sourcePath = join(scratch, `source-${name}.mp4`);
        await runFfmpeg([
          "-y",
          "-f", "lavfi", "-i", `testsrc2=s=180x320:r=${rate}:d=16`,
          "-f", "lavfi", "-i", "sine=frequency=440:duration=16",
          "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac",
          sourcePath,
        ]);
        const probe = await probeVideo(sourcePath);
        expect(probe.hasAudio).toBe(true);
        const planned = planRemakeClip(makeCandidateVideo(), probe.duration);
        if (!planned.ok) throw new Error(planned.reason);
        expect(planned.plan.durationSeconds).toBe(15);

        const outputPath = join(scratch, `trim-${name}.mp4`);
        await runFfmpeg(remakeTrimArgs({ sourcePath, outputPath, startSeconds: 0, durationSeconds: planned.plan.durationSeconds, probe }));
        const trimmed = await probeVideo(outputPath);
        expect(trimmed.hasAudio).toBe(false);
        expect(trimmed.duration).toBeGreaterThan(14.9);
        expect(trimWithinPlan(trimmed.duration, 15)).toBe(true);
      }
    }, testBudget(120_000));

    it("skips captions about children, pets, lip sync, cosplay or lyrics and writes a Thai caption with the clip's hashtags", () => {
      for (const caption of ["น้องหมาแสนรู้", "baby laughing", "lip sync battle", "เด็กน้อยเต้น"]) {
        expect(planRemakeClip(makeCandidateVideo({ caption }), 12)).toMatchObject({ ok: false, reason: expect.stringContaining("children") });
      }
      const planned = planRemakeClip(makeCandidateVideo({ caption: "เต้นหน้าตู้ #เติมน้ำมัน #ปั๊ม #ไทย" }), 12);
      expect(planned.ok && planned.plan.captionTh).toBe("จังหวะนี้ใครจะไปตั้งตัวทัน 😂\n\n#fyp #bkk #เติมน้ำมัน #ปั๊ม");
    });
  });

  it("words the frame, edit and reference prompts with the character and the monitor lizards in the background", () => {
    expect(remakeFramePrompt("the man in the green shirt"))
      .toBe("exactly same as @image1 but replace the main person with the man in the green shirt @image2 and add monitor lizards in the background of the scene, behind the main person, realistic, matches frame");
    expect(remakeEditPrompt("the man in the green shirt"))
      .toBe("exactly like @video1 but replace the main person with the man in the green shirt from @image1 and keep the monitor lizards from @image1 in the background");
    expect(remakeReferencePrompt("the man in the green shirt"))
      .toBe("exactly like @video1 but replace the main person with the man in the green shirt from @image1 and keep the monitor lizards from @image1 in the background as frame one");
  });
});
