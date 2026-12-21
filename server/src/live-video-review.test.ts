import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { runFfmpeg } from "./ffmpeg.js";
import { startLiveTestServer } from "./live-session-test-server.js";
import type { LiveTestServer } from "./live-session-test-server.js";
import {
  LIVE_REVIEW_MODEL,
  answerPhase,
  answerStart,
  liveReviewAsk,
  liveReviewInstructions,
  liveReviewQuotedSeconds,
  liveReviewSession,
  reviewVideoLive,
} from "./live-video-review.js";
import type { LiveReviewBill, LiveReviewTiming } from "./live-video-review.js";
import { liveStreamArgs, liveStreamFps } from "./live-video-stream.js";
import type { LiveStreamSource } from "./live-video-stream.js";
import { configureProviderEndpoints } from "./media/endpoints.js";
import { testBudget } from "./test-budget.js";

const QUESTION = "Do the lips match the voice?";
const FAST: LiveReviewTiming = { askDelayMs: 100, answerStartMs: 1_500, answerQuietMs: 700, answerMaxMs: 10_000 };

function source(overrides: Partial<LiveStreamSource> = {}): LiveStreamSource {
  return { path: "/clips/take.mp4", startSeconds: 2, durationSeconds: 10, tailSeconds: 60, fps: 25, hasAudio: true, ...overrides };
}

describe("live stream ffmpeg arguments", () => {
  it("cuts the part, pads it with black and silence, paces it in real time and sends H.264 and Opus as RTP", () => {
    const args = liveStreamArgs(source(), { video: 5004, audio: 5006 });
    expect(args.slice(0, 6)).toEqual(["-ss", "2", "-t", "10", "-i", "/clips/take.mp4"]);
    const filter = args[args.indexOf("-filter_complex") + 1]!;
    expect(filter).toContain("fps=25,format=yuv420p,tpad=stop_mode=add:stop_duration=60:color=black,realtime[v]");
    expect(filter).toContain("[0:a:0]aresample=48000,apad=pad_dur=60,arealtime[a]");
    expect(args).toEqual(expect.arrayContaining(["-profile:v", "baseline", "-level", "3.1", "-c:a", "libopus"]));
    expect(args[args.indexOf("-x264-params") + 1]).toBe("repeat-headers=1:keyint=25:min-keyint=25:scenecut=0");
    expect(args).toContain("rtp://127.0.0.1:5004?pkt_size=1200");
    expect(args).toContain("rtp://127.0.0.1:5006?pkt_size=1200");
  });

  it("sends silence for a video without sound", () => {
    const args = liveStreamArgs(source({ hasAudio: false }), { video: 5004, audio: 5006 });
    expect(args[args.indexOf("-filter_complex") + 1]).toContain("anullsrc=r=48000:cl=stereo,atrim=duration=70,arealtime[a]");
  });

  it("keeps the source frame rate up to 30", () => {
    expect(liveStreamFps(25)).toBe(25);
    expect(liveStreamFps(59.94)).toBe(30);
    expect(liveStreamFps(0)).toBe(30);
    expect(liveStreamFps(Number.NaN)).toBe(30);
  });
});

describe("live review session", () => {
  it("asks GPT-Live-1.2 to watch in silence and names the question before and after the clip", () => {
    expect(liveReviewSession(QUESTION, 27.3)).toEqual({ model: "gpt-live-1.2", instructions: liveReviewInstructions(QUESTION, 27.3), speech_eagerness: "low" });
    expect(liveReviewInstructions(QUESTION, 27.3)).toContain(`The review you will be asked for: ${QUESTION}`);
    expect(liveReviewInstructions(QUESTION, 27.3)).toContain("The clip is 27 seconds long. While it plays, watch and listen in silence.");
    expect(liveReviewAsk(QUESTION)).toBe(`The clip has ended. Give your review aloud now: ${QUESTION}`);
  });

  it("takes the last unbroken stretch of speech as the answer, even when it began just before the clip ended", () => {
    expect(answerStart([], 10_000, 4_500)).toBe(0);
    expect(answerStart([3_000, 3_200], 10_000, 4_500)).toBe(2);
    expect(answerStart([10_400, 10_600, 12_000], 10_000, 4_500)).toBe(0);
    expect(answerStart([9_700, 9_900, 10_100, 10_300], 10_000, 4_500)).toBe(0);
    expect(answerStart([3_000, 3_200, 9_800, 10_000, 10_200], 10_000, 4_500)).toBe(2);
  });

  it("quotes the clip plus the time to connect and answer", () => {
    expect(liveReviewQuotedSeconds(27.3)).toBe(68);
  });

  it("waits for the first word, then for a pause, and gives up on silence", () => {
    expect(answerPhase({ nowMs: 5_000, askedAtMs: 0, firstWordAtMs: null, lastWordAtMs: null })).toBe("waiting");
    expect(answerPhase({ nowMs: 20_000, askedAtMs: 0, firstWordAtMs: null, lastWordAtMs: null })).toBe("unanswered");
    expect(answerPhase({ nowMs: 9_000, askedAtMs: 0, firstWordAtMs: 1_000, lastWordAtMs: 8_000 })).toBe("speaking");
    expect(answerPhase({ nowMs: 12_500, askedAtMs: 0, firstWordAtMs: 1_000, lastWordAtMs: 8_000 })).toBe("done");
    expect(answerPhase({ nowMs: 151_000, askedAtMs: 0, firstWordAtMs: 1_000, lastWordAtMs: 150_900 })).toBe("done");
    expect(answerPhase({ nowMs: 1_800, askedAtMs: 0, firstWordAtMs: 1_000, lastWordAtMs: 1_000 }, FAST)).toBe("done");
  });
});

describe("reviewVideoLive against a local WebRTC peer", () => {
  let dir = "";
  let clip = "";
  let silentClip = "";
  let server: LiveTestServer | null = null;
  let restoreEndpoints: (() => void) | null = null;

  async function serve(script: Parameters<typeof startLiveTestServer>[0]): Promise<LiveTestServer> {
    server = await startLiveTestServer(script);
    restoreEndpoints = configureProviderEndpoints({ openaiBaseURL: server.baseURL });
    return server;
  }

  function request(path: string, bills: LiveReviewBill[], hasAudio = true): Parameters<typeof reviewVideoLive>[0] {
    return {
      apiKey: "offline-live-key", path, question: QUESTION, startSeconds: 0, durationSeconds: 2, fps: 24, hasAudio,
      signal: new AbortController().signal, onBilled: (bill) => { bills.push(bill); },
    };
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "videobook-live-review-"));
    clip = join(dir, "clip.mp4");
    silentClip = join(dir, "silent.mp4");
    await runFfmpeg([
      "-y", "-f", "lavfi", "-i", "testsrc=size=320x568:rate=24:duration=2", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=2",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", clip,
    ]);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "testsrc=size=568x320:rate=24:duration=2", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-an", silentClip]);
  }, testBudget(60_000));

  afterEach(async () => {
    restoreEndpoints?.();
    restoreEndpoints = null;
    await server?.close();
    server = null;
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("streams picture and sound, asks when the clip ends and returns the spoken answer with the billed seconds", async () => {
    const live = await serve({ answer: ["The lips ", "match ", "the voice."], heard: "la la", billedSeconds: 21 });
    const bills: LiveReviewBill[] = [];
    const result = await reviewVideoLive(request(clip, bills));
    const session = live.sessions[0]!;
    expect(result).toEqual({ model: LIVE_REVIEW_MODEL, sessionId: session.id, answer: "The lips match the voice.", saidDuringClip: "", heard: "la la", billedSeconds: 21 });
    expect(bills).toEqual([{ sessionId: session.id, billedSeconds: 21 }]);
    expect(session.authorization).toBe("Bearer offline-live-key");
    expect(session.config).toEqual(liveReviewSession(QUESTION, 2));
    expect(session.offerSdp).toMatch(/m=audio .*\r\n[\s\S]*a=sendrecv/u);
    expect(session.offerSdp).toMatch(/m=video [\s\S]*a=sendonly[\s\S]*H264\/90000/u);
    expect(session.offerSdp).toContain("webrtc-datachannel");
    expect(session.offerSdp).not.toContain("typ srflx");
    expect(session.videoPacketsAtFirstAsk).toBeGreaterThan(40);
    expect(session.audioPackets).toBeGreaterThan(80);
    expect(session.clientEvents.map((event) => event.type)).toEqual(["session.instructions.append", "session.close"]);
    expect(session.clientEvents[0]).toMatchObject({ delegation_id: null, content: liveReviewAsk(QUESTION) });
  }, testBudget(90_000));

  it("streams a video that has no sound", async () => {
    const live = await serve({ answer: ["A test card."], billedSeconds: 18 });
    const result = await reviewVideoLive(request(silentClip, [], false));
    expect(result.answer).toBe("A test card.");
    expect(live.sessions[0]!.audioPackets).toBeGreaterThan(80);
    expect(live.sessions[0]!.videoPackets).toBeGreaterThan(40);
  }, testBudget(90_000));

  it("asks a second time when the first ask gets no answer", async () => {
    const live = await serve({ answer: ["Late, ", "but here."], billedSeconds: 25, ignoredAsks: 1 });
    const result = await reviewVideoLive({ ...request(clip, []), timing: FAST });
    expect(result.answer).toBe("Late, but here.");
    expect(live.sessions[0]!.clientEvents.map((event) => event.event_id ?? event.type)).toEqual(["review_1", "review_2", "session.close"]);
  }, testBudget(90_000));

  it("fails and still bills the session when two asks get no answer", async () => {
    const live = await serve({ answer: ["never said"], billedSeconds: 19, ignoredAsks: 2 });
    const bills: LiveReviewBill[] = [];
    await expect(reviewVideoLive({ ...request(clip, bills), timing: FAST })).rejects.toThrow("GPT-Live watched the clip but gave no answer");
    expect(bills).toEqual([{ sessionId: live.sessions[0]!.id, billedSeconds: 19 }]);
    expect(live.sessions[0]!.clientEvents.at(-1)).toMatchObject({ type: "session.close" });
  }, testBudget(90_000));

  it("reports OpenAI's refusal and bills nothing when no session was created", async () => {
    await serve({ answer: [], billedSeconds: 0, refuseWith: { status: 403, code: "model_not_found", message: "no access" } });
    const bills: LiveReviewBill[] = [];
    await expect(reviewVideoLive(request(clip, bills))).rejects.toThrow("OpenAI refused the GPT-Live session. Check OPENAI_API_KEY and access to gpt-live-1.2.");
    expect(bills).toEqual([]);
  }, testBudget(60_000));
});
