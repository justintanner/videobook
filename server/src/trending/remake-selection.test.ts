import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { probeVideo, runFfmpeg, type ProbeResult } from "../ffmpeg.js";
import { testBudget } from "../test-budget.js";
import { planRemakeClip, remakeEditPrompt, remakeFramePrompt } from "./remake-plan.js";
import { checkRemakeAspectRatio, detectRemakeSceneCuts, extractRemakeSceneCuts } from "./remake-preflight.js";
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

  describe("scene cuts and the clip window", () => {
    it("finds the cuts of an edited three-shot skit and none in a continuous shot", async () => {
      const cutClipPath = join(scratch, "d08-skit-cuts.mp4");
      await runFfmpeg([
        "-y",
        "-f", "lavfi", "-i", "color=c=0x203040:s=144x256:r=15:d=1.6,drawbox=x=20:y=40:w=80:h=160:color=0xd0d0d0:t=fill",
        "-f", "lavfi", "-i", "color=c=0x101018:s=144x256:r=15:d=1.8,drawbox=x=10:y=10:w=120:h=220:color=0x906040:t=fill",
        "-f", "lavfi", "-i", "color=c=0x050508:s=144x256:r=15:d=1.8,drawbox=x=50:y=120:w=40:h=80:color=0x3080ff:t=fill",
        "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
        "-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        cutClipPath,
      ]);
      const cutProbe = await probeVideo(cutClipPath);
      const cuts = await detectRemakeSceneCuts(cutClipPath, cutProbe.duration);
      expect(cuts.length).toBeGreaterThanOrEqual(2);
      const skit = planRemakeClip(makeCandidateVideo(), cutProbe.duration, cuts);
      expect(skit).toMatchObject({ ok: false, reason: expect.stringMatching(/cut-free stretch of 5s/) });

      const continuousPath = join(scratch, "continuous-shot.mp4");
      await runFfmpeg([
        "-y",
        "-f", "lavfi", "-i", "color=c=0x304050:s=144x256:r=15:d=6",
        "-vf", "drawbox=x=mod(t*20\\,80):y=80:w=40:h=100:color=orange:t=fill",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        continuousPath,
      ]);
      const smoothProbe = await probeVideo(continuousPath);
      const smoothCuts = await detectRemakeSceneCuts(continuousPath, smoothProbe.duration);
      expect(smoothCuts).toEqual([]);
      const whole = planRemakeClip(makeCandidateVideo(), smoothProbe.duration, smoothCuts);
      expect(whole.ok).toBe(true);
      if (whole.ok) expect(whole.plan.trimStartSeconds).toBeUndefined();
    }, testBudget(45_000));

    it("keeps a whole cut-free clip up to 15 s and trims longer or cut clips to their longest stretch", () => {
      expect(planRemakeClip(makeCandidateVideo(), 12, [])).toMatchObject({ ok: true, plan: { durationSeconds: 12 } });
      expect(planRemakeClip(makeCandidateVideo(), 24, [])).toMatchObject({
        ok: true, plan: { durationSeconds: 15, trimStartSeconds: 0, trimEndSeconds: 15 },
      });
      expect(planRemakeClip(makeCandidateVideo(), 14, [3.3])).toMatchObject({
        ok: true, plan: { durationSeconds: 10.7, trimStartSeconds: 3.3, trimEndSeconds: 14 },
      });
      expect(planRemakeClip(makeCandidateVideo(), 30, [4, 26])).toMatchObject({
        ok: true, plan: { durationSeconds: 15, trimStartSeconds: 4, trimEndSeconds: 19 },
      });
      expect(planRemakeClip(makeCandidateVideo(), 21, [3, 6, 9, 12, 15, 18])).toMatchObject({
        ok: false, reason: "No cut-free stretch of 5s or more (scene cuts at 3.0s, 6.0s, 9.0s, 12.0s, 15.0s, 18.0s)",
      });
      expect(planRemakeClip(makeCandidateVideo(), 4, [])).toMatchObject({ ok: false, reason: "No cut-free stretch of 5s or more" });
    });

    it("skips captions about children, pets, lip sync, cosplay or lyrics and writes a Thai caption with the clip's hashtags", () => {
      for (const caption of ["น้องหมาแสนรู้", "baby laughing", "lip sync battle", "เด็กน้อยเต้น"]) {
        expect(planRemakeClip(makeCandidateVideo({ caption }), 12, [])).toMatchObject({ ok: false, reason: expect.stringContaining("children") });
      }
      const planned = planRemakeClip(makeCandidateVideo({ caption: "เต้นหน้าตู้ #เติมน้ำมัน #ปั๊ม #ไทย" }), 12, []);
      expect(planned.ok && planned.plan.captionTh).toBe("จังหวะนี้ใครจะไปตั้งตัวทัน 😂\n\n#fyp #bkk #เติมน้ำมัน #ปั๊ม");
    });

    it("detects high-score hard cuts even against noisy handheld baselines", () => {
      const samples = Array.from({ length: 60 }, (_, index) => ({ t: index / 10, score: index === 25 ? 16 : 4 }));
      expect(extractRemakeSceneCuts(samples, 6)).toEqual([2.5]);
    });
  });

  it("words the frame and edit prompts the way the dog-umbrella book did", () => {
    expect(remakeFramePrompt("the man in the green shirt"))
      .toBe("exactly same as @image1 but replace the main person with the man in the green shirt @image2, realistic, matches frame");
    expect(remakeEditPrompt("the man in the green shirt"))
      .toBe("exactly like @video1 but replace the main person with the man in the green shirt from @image1");
  });
});
