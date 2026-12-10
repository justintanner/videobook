import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createEngine } from "videobook-engine";
import { AUDIO_OPTS, probeVideo, runFfmpeg, type ProbeResult } from "../ffmpeg.js";
import { configureProviderEndpoints } from "../media/endpoints.js";
import { testBudget } from "../test-budget.js";
import {
  analyzeRemakeCandidate,
  buildClipContext,
  buildInstructions,
  estimateUnderstandingPass,
  normalizeRemakeDecision,
  parseDecision,
  REMAKE_CANDIDATE_SCHEMA,
  understandingPromptBytes,
  type RawCandidateDecision,
} from "./remake-analysis.js";
import { MAX_REMAKE_CANDIDATES_CHECKED } from "./remake-config.js";
import {
  checkRemakeAspectRatio,
  checkRemakeSceneCutsForClip,
  checkRemakeSceneCutsForWindow,
  detectRemakeSceneCuts,
  estimateTranscriptionPass,
  extractRemakeSceneCuts,
  formatCandidateTranscript,
  MissingRemakeApiKeyError,
  readCachedCandidateTranscript,
  sceneCutsInWindow,
  transcribeRemakeCandidate,
  transcriptFromElevenLabsResponse,
  type CandidateTranscript,
} from "./remake-preflight.js";
import type { RankedVideo } from "./types.js";

function makeCandidateVideo(overrides: Partial<RankedVideo> = {}): RankedVideo {
  return {
    platform: "tiktok",
    videoId: "7712855322238422292",
    url: "https://www.tiktok.com/@shopcctv/video/7712855322238422292",
    author: { handle: "shopcctv" },
    caption: "เต้นหน้าตู้เติมน้ำมัน",
    createdAt: "2026-12-10T01:00:00.000Z",
    durationSeconds: 12,
    metrics: { views: 250_000, likes: 12_000 },
    source: "omkar",
    sourceRank: 1,
    observedAt: "2026-12-10T02:00:00.000Z",
    rank: 1,
    sources: ["omkar"],
    fallback: false,
    ...overrides,
  };
}

function passingDecision(overrides: Partial<RawCandidateDecision> = {}): RawCandidateDecision {
  return {
    usable: true,
    rejectReason: null,
    hasSingleAdultPerson: true,
    hasChildSubject: false,
    isAnimalSubject: false,
    hasObstructingText: false,
    subjectSpeaksOnScreen: false,
    jokeDependsOnSpeechOrLyrics: false,
    jokeDependsOnCostumePropOrIdentity: false,
    hasFaceCloseupOrImpactPunchline: false,
    hasWaterOrVehiclePhysics: false,
    isFixedCamera: true,
    hasWholeBodyInFrame: true,
    swapTarget: "the man dancing beside the coin-operated fuel pump",
    windowStartSeconds: 0,
    windowEndSeconds: 12,
    sourceTextPosition: "none",
    heygenPrompt: "exactly same as @video1 replace the man dancing beside the coin-operated fuel pump with the man in the green shirt @image1 no talking no osg",
    headlineTh: "",
    captionTh: "เติมน้ำมันมันต้องมีจังหวะ 😂⛽\n\n#fyp #bkk #เติมน้ำมัน #คลิปฮา",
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
      video: {
        width,
        height,
        rotationDegrees,
        pixelAspect: sar,
      },
    },
  };
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

describe("nightly remake candidate selection rules (steps B & C)", () => {
  let scratch = "";

  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), "videobook-remake-selection-"));
  });

  afterAll(async () => {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  });

  it("raises MAX_REMAKE_CANDIDATES_CHECKED to 12", () => {
    expect(MAX_REMAKE_CANDIDATES_CHECKED).toBe(12);
  });

  describe("free local aspect-ratio check (near 9:16)", () => {
    it("rejects the 10 Dec 1:1 square source (720x720) using real ffprobe", async () => {
      const squarePath = join(scratch, "d10-square-720x720.mp4");
      await runFfmpeg([
        "-y",
        "-f", "lavfi", "-i", "color=c=navy:s=720x720:r=12:d=6",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        squarePath,
      ]);
      const probe = await probeVideo(squarePath);
      const check = checkRemakeAspectRatio(probe);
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

  describe("free local scene-cut detection (ffmpeg scdet)", () => {
    it("rejects an edited multi-cut 5s skit (8 Dec pattern) and passes a continuous single-shot clip", async () => {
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
      const cutResult = checkRemakeSceneCutsForClip(cuts, cutProbe.duration);
      expect(cutResult.ok).toBe(false);
      if (!cutResult.ok) {
        expect(cutResult.reason).toMatch(/scene cut/i);
      }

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
      expect(checkRemakeSceneCutsForClip(smoothCuts, smoothProbe.duration).ok).toBe(true);
    }, testBudget(45_000));

    it("rejects long clips with no 5s+ cut-free window and rejects trim windows crossing a cut", () => {
      const rapidMontage = checkRemakeSceneCutsForClip([3, 6, 9, 12, 15, 18], 21);
      expect(rapidMontage.ok).toBe(false);
      if (!rapidMontage.ok) expect(rapidMontage.reason).toMatch(/cut-free 5s\+/i);

      const twoShot = checkRemakeSceneCutsForClip([12], 24);
      expect(twoShot.ok).toBe(true);
      expect(sceneCutsInWindow([12], 6, 18)).toEqual([12]);
      expect(checkRemakeSceneCutsForWindow([12], 6, 18).ok).toBe(false);
      expect(checkRemakeSceneCutsForWindow([12], 0, 11).ok).toBe(true);

      const crossing = normalizeRemakeDecision(
        passingDecision({ windowStartSeconds: 6, windowEndSeconds: 18 }),
        24,
        undefined,
        [12],
      );
      expect(crossing.usable).toBe(false);
      expect(crossing.reason).toMatch(/scene cut.*12\.0s/i);

      const cleanWindow = normalizeRemakeDecision(
        passingDecision({ windowStartSeconds: 0, windowEndSeconds: 11 }),
        24,
        undefined,
        [12],
      );
      expect(cleanWindow.usable).toBe(true);
    });

    it("detects high-score hard cuts even against noisy handheld baselines", () => {
      const samples = Array.from({ length: 60 }, (_, index) => ({
        t: index / 10,
        score: index === 25 ? 16 : 4,
      }));
      expect(extractRemakeSceneCuts(samples, 6)).toEqual([2.5]);
    });
  });

  describe("speech transcription (ElevenLabs scribe_v2) and prompt delivery", () => {
    let stubServer: Server;
    let stubBaseUrl = "";
    let elevenlabsRequests: Array<{ url: string; contentType: string; body: Buffer }> = [];
    let openaiRequests: Array<Record<string, unknown>> = [];
    let nextElevenLabsReply: unknown = { language_code: "tha", language_probability: 0.99, text: "", words: [] };
    let nextOpenAiDecision: RawCandidateDecision = passingDecision();
    let restoreEndpoints: (() => void) | undefined;
    const savedKeys = {
      ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    };

    beforeAll(async () => {
      stubServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
        const body = await readBody(req);
        const url = req.url ?? "/";
        if (req.method === "POST" && url === "/v1/speech-to-text") {
          elevenlabsRequests.push({
            url,
            contentType: String(req.headers["content-type"] ?? ""),
            body,
          });
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(nextElevenLabsReply));
          return;
        }
        if (req.method === "POST" && url.endsWith("/responses")) {
          openaiRequests.push(JSON.parse(body.toString("utf8")) as Record<string, unknown>);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({
            id: "resp_test_1",
            object: "response",
            created_at: 0,
            status: "completed",
            model: "gpt-5.6-sol",
            output: [{
              type: "message",
              id: "msg_1",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text: JSON.stringify(nextOpenAiDecision), annotations: [] }],
            }],
            usage: { input_tokens: 1400, output_tokens: 350, total_tokens: 1750 },
          }));
          return;
        }
        res.writeHead(404).end();
      });
      await new Promise<void>((resolve) => stubServer.listen(0, "127.0.0.1", resolve));
      stubBaseUrl = `http://127.0.0.1:${(stubServer.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => stubServer.close(() => resolve()));
    });

    beforeEach(() => {
      elevenlabsRequests = [];
      openaiRequests = [];
      process.env.ELEVENLABS_API_KEY = "offline-elevenlabs-test-key";
      process.env.OPENAI_API_KEY = "offline-openai-test-key";
      restoreEndpoints = configureProviderEndpoints({
        elevenlabsBaseURL: stubBaseUrl,
        openaiBaseURL: `${stubBaseUrl}/v1`,
      });
    });

    afterEach(() => {
      restoreEndpoints?.();
      if (savedKeys.ELEVENLABS_API_KEY === undefined) delete process.env.ELEVENLABS_API_KEY;
      else process.env.ELEVENLABS_API_KEY = savedKeys.ELEVENLABS_API_KEY;
      if (savedKeys.OPENAI_API_KEY === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = savedKeys.OPENAI_API_KEY;
    });

    it("prices ElevenLabs scribe_v2 at ~$0.001 per 15s and increases understanding bytes when transcript is passed", () => {
      const quote = estimateTranscriptionPass(15);
      expect(quote.warnings).toEqual([]);
      expect(quote.usd).toBeGreaterThan(0.0005);
      expect(quote.usd).toBeLessThan(0.002);

      const video = makeCandidateVideo();
      const frames = [{ timestampSeconds: 0.5 }, { timestampSeconds: 5.5 }, { timestampSeconds: 10.5 }];
      const noTranscriptBytes = understandingPromptBytes("the man in the green shirt", video, 12, frames);
      const canoTranscript: CandidateTranscript = {
        kind: "timed",
        languageCode: "tha",
        text: "ไม่ท่วมเลยครับ ที่นี่ไม่ท่วมครับ เดินทางสะดวกมาก ไม่มีปัญหาครับ",
        segments: [{
          startSeconds: 0.44,
          endSeconds: 11.2,
          speaker: "speaker_0",
          text: "ไม่ท่วมเลยครับ ที่นี่ไม่ท่วมครับ เดินทางสะดวกมาก ไม่มีปัญหาครับ",
        }],
        audioEvents: [],
      };
      const withTranscriptBytes = understandingPromptBytes("the man in the green shirt", video, 12, frames, canoTranscript);
      expect(withTranscriptBytes).toBeGreaterThan(noTranscriptBytes);
      expect(estimateUnderstandingPass(frames.length, withTranscriptBytes).usd!)
        .toBeGreaterThan(estimateUnderstandingPass(frames.length, noTranscriptBytes).usd!);
    });

    it("transcribes with ElevenLabs scribe_v2, caches elevenlabs.json, and delivers the transcript into analyzeRemakeCandidate", async () => {
      const bookDir = await mkdtemp(join(scratch, "book-"));
      const engine = createEngine({ rootDir: bookDir, initialBookName: "remake-selection-test" });
      try {
        const created = await engine.artifacts.create("video", "cano-source");
        if (!created.ok) throw new Error(created.error.message);
        const videoPath = join(scratch, "speech-clip.mp4");
        await runFfmpeg([
          "-y",
          "-f", "lavfi", "-i", "color=c=navy:s=144x256:r=12:d=6",
          "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
          "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
          ...AUDIO_OPTS,
          videoPath,
        ]);
        await engine.files.writeFromPath(created.value.artifactId, "original.mp4", videoPath);

        nextElevenLabsReply = {
          language_code: "tha",
          language_probability: 0.99,
          text: "ไม่ท่วมเลยครับ เดินทางสะดวกมาก ไม่มีปัญหาครับ",
          words: [
            { text: "ไม่", start: 0.44, end: 0.62, type: "word", speaker_id: "speaker_0" },
            { text: "ท่วม", start: 0.62, end: 0.86, type: "word", speaker_id: "speaker_0" },
            { text: "เลย", start: 0.86, end: 1.02, type: "word", speaker_id: "speaker_0" },
            { text: "ครับ", start: 1.02, end: 1.2, type: "word", speaker_id: "speaker_0" },
            { text: " ", start: 1.2, end: 1.4, type: "spacing" },
            { text: "เดินทาง", start: 1.4, end: 2.0, type: "word", speaker_id: "speaker_0" },
            { text: "สะดวก", start: 2.0, end: 2.5, type: "word", speaker_id: "speaker_0" },
            { text: "มาก", start: 2.5, end: 2.8, type: "word", speaker_id: "speaker_0" },
            { text: "(laughter)", start: 3.0, end: 3.4, type: "audio_event" },
          ],
        };

        const transcript = await transcribeRemakeCandidate({
          engine,
          bookId: engine.book.get().bookId,
          artifactId: created.value.artifactId,
          videoPath,
          durationSeconds: 6,
        });
        expect(elevenlabsRequests).toHaveLength(1);
        const form = await new Response(new Uint8Array(elevenlabsRequests[0]!.body), {
          headers: { "content-type": elevenlabsRequests[0]!.contentType },
        }).formData();
        expect(form.get("model_id")).toBe("scribe_v2");
        expect(form.get("tag_audio_events")).toBe("true");
        expect(form.get("diarize")).toBe("true");
        expect(transcript.kind).toBe("timed");
        expect(transcript.audioEvents).toEqual(["(laughter)"]);
        expect(transcript.text).toContain("ไม่ท่วมเลยครับ");

        const cached = await readCachedCandidateTranscript(engine, created.value.artifactId);
        expect(cached).toEqual(transcript);

        nextOpenAiDecision = passingDecision({
          usable: false,
          jokeDependsOnSpeechOrLyrics: true,
          rejectReason: "Clip joke relies on sarcastic Thai narration",
        });
        const outcome = await analyzeRemakeCandidate({
          engine,
          bookId: engine.book.get().bookId,
          artifactId: created.value.artifactId,
          video: makeCandidateVideo({ author: { handle: "snack_stou" } }),
          durationSeconds: 6,
          frames: [{ timestampSeconds: 1, base64: Buffer.from("jpg").toString("base64") }],
          transcript,
          sceneCuts: [],
        });
        expect(outcome).toEqual({
          usable: false,
          reason: "Clip joke relies on sarcastic Thai narration",
        });
        expect(openaiRequests).toHaveLength(1);
        const req = openaiRequests[0] as {
          instructions: string;
          input: Array<{ content: Array<{ type: string; text?: string }> }>;
          text: { format: { schema: { required: string[] } } };
        };
        const userText = req.input[0]!.content.find((item) => item.type === "input_text")?.text ?? "";
        expect(userText).toContain("audio_transcript:");
        expect(userText).toContain("ไม่ท่วมเลยครับ");
        expect(userText).toContain("(laughter)");
        expect(req.instructions).toContain("subjectSpeaksOnScreen");
        expect(req.instructions).toContain("jokeDependsOnSpeechOrLyrics");
        expect(req.instructions).toContain("jokeDependsOnCostumePropOrIdentity");
        expect(req.instructions).toContain("hasFaceCloseupOrImpactPunchline");
        expect(req.instructions).toContain("hasWaterOrVehiclePhysics");
        expect(req.instructions).toContain("fixed camera");
        expect(req.text.format.schema.required).toEqual(expect.arrayContaining(REMAKE_CANDIDATE_SCHEMA.required));

        delete process.env.ELEVENLABS_API_KEY;
        await expect(transcribeRemakeCandidate({
          engine,
          bookId: engine.book.get().bookId,
          artifactId: created.value.artifactId,
          videoPath,
          durationSeconds: 6,
        })).rejects.toThrow(MissingRemakeApiKeyError);
      } finally {
        engine.close();
      }
    }, testBudget(45_000));

    it("reads existing plain transcripts (7 Dec sung lyrics) and parses audio events cleanly", async () => {
      const bookDir = await mkdtemp(join(scratch, "plain-book-"));
      const engine = createEngine({ rootDir: bookDir, initialBookName: "remake-selection-test" });
      try {
        const created = await engine.artifacts.create("video", "d07-source");
        if (!created.ok) throw new Error(created.error.message);
        await engine.files.write(created.value.artifactId, ".analysis.gpt4otrans.json", JSON.stringify({
          text: "ก๊อก ก๊อก ก๊อก เปิดประตู เปิดออกดูว่าใครมา ก็อยู่สบายแล้วนี่นา แล้วใครจะมาเปิดประตูหัวใจ",
        }));
        const cached = await readCachedCandidateTranscript(engine, created.value.artifactId);
        expect(cached?.kind).toBe("plain");
        expect(cached?.text).toContain("ก๊อก ก๊อก ก๊อก เปิดประตู");
        expect(formatCandidateTranscript(cached ?? undefined)).toContain("แล้วใครจะมาเปิดประตูหัวใจ");

        const singingOnly = transcriptFromElevenLabsResponse({
          language_code: "tha",
          language_probability: 0.9,
          text: "",
          words: [{ text: "(singing)", start: 0.1, end: 4.5, type: "audio_event" }],
        });
        expect(singingOnly).toEqual({
          kind: "silence",
          languageCode: "tha",
          text: "",
          segments: [],
          audioEvents: ["(singing)"],
        });
        expect(formatCandidateTranscript(singingOnly ?? undefined)).toContain("(singing)");
      } finally {
        engine.close();
      }
    });
  });

  describe("each reject rule and all five rejected vb-3qg8o sources", () => {
    it("enforces every reject rule even if the model mistakenly returns usable=true", () => {
      const rules: Array<{ name: string; override: Partial<RawCandidateDecision>; expectedPattern: RegExp }> = [
        {
          name: "child subject",
          override: { hasChildSubject: true },
          expectedPattern: /child/i,
        },
        {
          name: "animal-to-person swap (7 Dec dog squeezing through door gap)",
          override: { isAnimalSubject: true, hasSingleAdultPerson: false },
          expectedPattern: /animal/i,
        },
        {
          name: "no single adult person",
          override: { hasSingleAdultPerson: false },
          expectedPattern: /single adult person/i,
        },
        {
          name: "obstructing burned-in text or stickers (7 Dec / 10 Dec)",
          override: { hasObstructingText: true },
          expectedPattern: /burned-in text|stickers/i,
        },
        {
          name: "swapped person speaks on screen (8 Dec selfie skit)",
          override: { subjectSpeaksOnScreen: true },
          expectedPattern: /speaks on screen/i,
        },
        {
          name: "joke in spoken words or sung lyrics (cano commentary / 7 Dec song)",
          override: { jokeDependsOnSpeechOrLyrics: true },
          expectedPattern: /dialogue|commentary|lyrics/i,
        },
        {
          name: "costume, prop, or identity joke (3 Dec Captain Jack)",
          override: { jokeDependsOnCostumePropOrIdentity: true },
          expectedPattern: /costume|prop|identity/i,
        },
        {
          name: "face close-up or impact punchline (10 Dec ball hit)",
          override: { hasFaceCloseupOrImpactPunchline: true },
          expectedPattern: /face close-up|impact/i,
        },
        {
          name: "water or vehicle physics (cano flooded street kayak)",
          override: { hasWaterOrVehiclePhysics: true },
          expectedPattern: /water or vehicle physics/i,
        },
      ];

      for (const rule of rules) {
        const parsed = parseDecision(JSON.stringify(passingDecision({
          usable: true,
          rejectReason: null,
          ...rule.override,
        })));
        const outcome = normalizeRemakeDecision(parsed, 12);
        expect(outcome.usable, rule.name).toBe(false);
        expect(outcome.reason, rule.name).toMatch(rule.expectedPattern);
      }
    });

    it("pins rejection of all five rejected sources from vb-3qg8o (covering all six rejected videos)", () => {
      const fiveRejectedCases: Array<{
        caseName: string;
        probe: Pick<ProbeResult, "width" | "height" | "videoStream">;
        durationSeconds: number;
        sceneCuts: number[];
        transcript: CandidateTranscript;
        decision: RawCandidateDecision;
        expectedReasonPattern: RegExp;
      }> = [
        {
          caseName: "10 Dec fairground ball game (@tun.love.khabib, 2 takes: H3 + Wan 3.0)",
          probe: fakeProbe(720, 720),
          durationSeconds: 5.93,
          sceneCuts: [],
          transcript: { kind: "silence", languageCode: "tha", text: "", segments: [], audioEvents: [] },
          decision: passingDecision({
            usable: false,
            hasFaceCloseupOrImpactPunchline: true,
            hasObstructingText: true,
            rejectReason: "Face close-up impact punchline with burned-in broken-heart sticker and LIVE comments",
          }),
          expectedReasonPattern: /9:16|1:1/,
        },
        {
          caseName: "3 Dec Captain Jack on Phuket pier (@poppular)",
          probe: fakeProbe(720, 1280),
          durationSeconds: 12,
          sceneCuts: [],
          transcript: { kind: "silence", languageCode: "tha", text: "", segments: [], audioEvents: ["(music)"] },
          decision: passingDecision({
            usable: false,
            jokeDependsOnCostumePropOrIdentity: true,
            rejectReason: "Joke depends on Jack Sparrow pirate costume and character identity",
          }),
          expectedReasonPattern: /costume|Jack Sparrow/i,
        },
        {
          caseName: "7 Dec dog squeezing through door gap (@user9476033616860)",
          probe: fakeProbe(768, 1344),
          durationSeconds: 15,
          sceneCuts: [],
          transcript: {
            kind: "plain",
            languageCode: "tha",
            text: "ก๊อก ก๊อก ก๊อก เปิดประตู เปิดออกดูว่าใครมา ก็อยู่สบายแล้วนี่นา แล้วใครจะมาเปิดประตูหัวใจ",
            segments: [],
            audioEvents: [],
          },
          decision: passingDecision({
            usable: false,
            hasSingleAdultPerson: false,
            isAnimalSubject: true,
            jokeDependsOnSpeechOrLyrics: true,
            hasObstructingText: true,
            rejectReason: "Main subject is a dog (animal-to-person swap) with sung Thai lyrics and burned-in caption",
          }),
          expectedReasonPattern: /dog|animal|lyrics/i,
        },
        {
          caseName: "8 Dec man leaving bar meets road race (@oat_the_content)",
          probe: fakeProbe(1080, 1920),
          durationSeconds: 5.17,
          sceneCuts: [1.4, 3.2],
          transcript: {
            kind: "timed",
            languageCode: "tha",
            text: "กูอยากข้ามไปแค่ฝั่งนั้นอะ",
            segments: [{ startSeconds: 1.0, endSeconds: 1.9, speaker: "speaker_0", text: "กูอยากข้ามไปแค่ฝั่งนั้นอะ" }],
            audioEvents: [],
          },
          decision: passingDecision({
            usable: false,
            subjectSpeaksOnScreen: true,
            jokeDependsOnSpeechOrLyrics: true,
            hasFaceCloseupOrImpactPunchline: true,
            rejectReason: "Edited selfie skit with scene cuts where the swapped person speaks on screen",
          }),
          expectedReasonPattern: /scene cut/i,
        },
        {
          caseName: "cano kayak in flooded street (@snack_stou)",
          probe: fakeProbe(1080, 1920),
          durationSeconds: 15,
          sceneCuts: [],
          transcript: {
            kind: "timed",
            languageCode: "tha",
            text: "ไม่ท่วมเลยครับ ที่นี่ไม่ท่วมครับ เดินทางสะดวกมาก ไม่มีปัญหาครับ",
            segments: [{ startSeconds: 0.44, endSeconds: 14.2, speaker: "speaker_0", text: "ไม่ท่วมเลยครับ ที่นี่ไม่ท่วมครับ เดินทางสะดวกมาก ไม่มีปัญหาครับ" }],
            audioEvents: [],
          },
          decision: passingDecision({
            usable: false,
            jokeDependsOnSpeechOrLyrics: true,
            hasWaterOrVehiclePhysics: true,
            isFixedCamera: false,
            rejectReason: "Flood water and kayak physics, and the joke relies on off-screen sarcastic Thai commentary",
          }),
          expectedReasonPattern: /water|kayak|commentary/i,
        },
      ];

      for (const item of fiveRejectedCases) {
        const aspect = checkRemakeAspectRatio(item.probe);
        const clipCuts = checkRemakeSceneCutsForClip(item.sceneCuts, item.durationSeconds);
        const context = buildClipContext(makeCandidateVideo(), item.durationSeconds, [0.5, 2.5, 4.5], item.transcript, item.sceneCuts);
        expect(context).toContain("audio_transcript:");
        const analysis = normalizeRemakeDecision(item.decision, item.durationSeconds, undefined, item.sceneCuts);

        const finalOutcome = !aspect.ok
          ? { usable: false, reason: aspect.reason }
          : !clipCuts.ok
            ? { usable: false, reason: clipCuts.reason }
            : analysis;

        expect(finalOutcome.usable, item.caseName).toBe(false);
        expect(finalOutcome.reason, item.caseName).toMatch(item.expectedReasonPattern);
      }

      const cleanFixedCamera = normalizeRemakeDecision(passingDecision(), 12, undefined, []);
      expect(cleanFixedCamera.usable).toBe(true);
      expect(cleanFixedCamera.reason).toContain("fixed camera");
      expect(cleanFixedCamera.reason).toContain("whole body in frame");
      expect(buildInstructions("the man in the green shirt")).toContain("fixed camera with the whole body in frame");
    });
  });
});
