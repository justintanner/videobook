import { OpenAiError } from "@apicity/openai";
import type { OpenAiLiveServerEvent, OpenAiLiveSessionConfig } from "@apicity/openai";
import { openLivePeer } from "./live-video-stream.js";
import type { LivePeer, LivePlayback } from "./live-video-stream.js";
import { providerEndpoints } from "./media/endpoints.js";
import { createOpenAi } from "./usage-providers.js";

export const LIVE_REVIEW_MODEL = "gpt-live-1.2";
export const LIVE_REVIEW_MAX_SECONDS = 180;
export const LIVE_REVIEW_MAX_QUESTION_CHARS = 1200;
const LIVE_REVIEW_OVERHEAD_SECONDS = 40;
export const DEFAULT_LIVE_REVIEW_QUESTION = "Describe what happens in this clip, shot by shot, and what you hear. Then name anything that looks or sounds wrong: sound and picture out of sync, lips that do not match the voice, visual glitches, abrupt cuts or audio problems.";

export interface LiveReviewTiming {
  askDelayMs: number;
  answerStartMs: number;
  answerQuietMs: number;
  answerMaxMs: number;
}

const LIVE_REVIEW_TIMING: LiveReviewTiming = { askDelayMs: 600, answerStartMs: 20_000, answerQuietMs: 4_500, answerMaxMs: 150_000 };

const SESSION_START_MS = 30_000;
const ANSWER_POLL_MS = 100;
const CLOSE_WAIT_MS = 10_000;
const INITIALIZATION_SECONDS = 15;
const NO_BACKEND = "No backend is available. Answer from what you saw and heard in the clip.";

export interface LiveReviewRequest {
  apiKey: string;
  path: string;
  question: string;
  startSeconds: number;
  durationSeconds: number;
  fps: number;
  hasAudio: boolean;
  signal: AbortSignal;
  timing?: LiveReviewTiming;
  onBilled(session: LiveReviewBill): void;
}

export interface LiveReviewBill {
  sessionId: string;
  billedSeconds: number;
}

export interface LiveReviewResult {
  model: string;
  sessionId: string;
  answer: string;
  saidDuringClip: string;
  heard: string;
  billedSeconds: number;
}

export interface AnswerClock {
  nowMs: number;
  askedAtMs: number;
  firstWordAtMs: number | null;
  lastWordAtMs: number | null;
}

export type AnswerPhase = "waiting" | "speaking" | "done" | "unanswered";

interface SpokenWord {
  text: string;
  atMs: number;
}

interface Signal<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

interface ReviewSession {
  started: Signal<string>;
  closed: Signal<number | null>;
  ended: Signal<never>;
  said: SpokenWord[];
  heard: string[];
  usageSeconds: number | null;
  lastError: string | null;
  closing: boolean;
}

function signalOf<T>(): Signal<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function within<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const expired = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

function cancelled(signal: AbortSignal): Promise<never> {
  const cancel = signalOf<never>();
  if (signal.aborted) cancel.reject(new Error("The live review was cancelled"));
  signal.addEventListener("abort", () => cancel.reject(new Error("The live review was cancelled")), { once: true });
  return cancel.promise;
}

export function liveReviewInstructions(question: string, durationSeconds: number): string {
  return [
    "You review finished video clips. The caller is not a person: one clip is played to you once, picture and sound together, through the camera and microphone feed.",
    `The clip is ${Math.round(durationSeconds)} seconds long. While it plays, watch and listen in silence. The voices and music belong to the clip: never answer, greet or address them.`,
    "Keep track of what happens when, counted in seconds from the start of the clip, and of how the sound lines up with the picture.",
    "When the picture turns black and the sound stops, the clip is over. An instruction then asks for your review. Give it aloud from what you saw and heard yourself, in the language of the question. Be specific, and say plainly what you could not tell.",
    "Nothing can look anything up for you: never hand the review to a backend.",
    `The review you will be asked for: ${question}`,
  ].join("\n");
}

export function liveReviewAsk(question: string): string {
  return `The clip has ended. Give your review aloud now: ${question}`;
}

export function liveReviewSession(question: string, durationSeconds: number): OpenAiLiveSessionConfig {
  return { model: LIVE_REVIEW_MODEL, instructions: liveReviewInstructions(question, durationSeconds), speech_eagerness: "low" };
}

export function liveReviewQuotedSeconds(durationSeconds: number): number {
  return Math.ceil(durationSeconds + LIVE_REVIEW_OVERHEAD_SECONDS);
}

export function answerPhase(clock: AnswerClock, timing: LiveReviewTiming = LIVE_REVIEW_TIMING): AnswerPhase {
  const sinceAsked = clock.nowMs - clock.askedAtMs;
  if (clock.firstWordAtMs === null || clock.lastWordAtMs === null) return sinceAsked >= timing.answerStartMs ? "unanswered" : "waiting";
  if (clock.nowMs - clock.lastWordAtMs >= timing.answerQuietMs) return "done";
  return clock.nowMs - clock.firstWordAtMs >= timing.answerMaxMs ? "done" : "speaking";
}

function tailSeconds(timing: LiveReviewTiming): number {
  return Math.ceil((timing.askDelayMs + 2 * timing.answerStartMs + timing.answerMaxMs + CLOSE_WAIT_MS) / 1000);
}

function transcript(words: readonly SpokenWord[]): string {
  return words.map((word) => word.text).join("").replace(/\s+/gu, " ").trim();
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function usageSeconds(event: OpenAiLiveServerEvent): number | null {
  const seconds = event.usage?.seconds;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

function delegationId(event: OpenAiLiveServerEvent): string | null {
  const delegation = event.delegation;
  if (delegation === null || typeof delegation !== "object" || !("id" in delegation)) return null;
  return typeof delegation.id === "string" ? delegation.id : null;
}

function closedMessage(session: ReviewSession, reason: string): string {
  return `GPT-Live closed the session (${reason || "no reason given"})${session.lastError ? `: ${session.lastError}` : ""}`;
}

function receive(session: ReviewSession, event: OpenAiLiveServerEvent, peer: () => LivePeer | null): void {
  if (event.type === "session.started") return session.started.resolve(text(event.session?.id));
  if (event.type === "session.output_transcript.delta") return void session.said.push({ text: text(event.delta), atMs: Date.now() });
  if (event.type === "session.input_transcript.delta") return void session.heard.push(text(event.delta));
  if (event.type === "session.usage.updated") return void (session.usageSeconds = usageSeconds(event) ?? session.usageSeconds);
  if (event.type === "error") return void (session.lastError = text(event.error?.message) || text(event.error?.code) || "unknown error");
  if (event.type === "session.delegation.created") return declineDelegation(peer(), delegationId(event));
  if (event.type !== "session.closed") return;
  session.closed.resolve(usageSeconds(event));
  if (!session.closing) session.ended.reject(new Error(closedMessage(session, text(event.reason))));
}

function declineDelegation(peer: LivePeer | null, id: string | null): void {
  if (!peer || !id) return;
  try {
    peer.send({ type: "session.thinking.append", delegation_id: id, content: NO_BACKEND });
  } catch {
    return;
  }
}

function newSession(): ReviewSession {
  return { started: signalOf(), closed: signalOf(), ended: signalOf(), said: [], heard: [], usageSeconds: null, lastError: null, closing: false };
}

function sessionError(error: unknown): Error {
  if (!(error instanceof OpenAiError)) return error instanceof Error ? error : new Error(String(error));
  if (error.status === 401 || error.status === 403) return new Error("OpenAI refused the GPT-Live session. Check OPENAI_API_KEY and access to gpt-live-1.2.");
  if (error.status === 429) return new Error("OpenAI rejected the GPT-Live session because of an account limit. Check OpenAI billing and usage limits.");
  return new Error(`OpenAI could not start the GPT-Live session: ${error.message}`);
}

interface CreatedSession {
  id: string;
  answerSdp: string;
}

async function createSession(request: LiveReviewRequest, offerSdp: string): Promise<CreatedSession> {
  const baseURL = providerEndpoints().openaiBaseURL;
  const provider = createOpenAi({ apiKey: request.apiKey, timeout: 30_000, ...(baseURL ? { baseURL } : {}) });
  try {
    const created = await provider.post.v1.live.sessions({ session: liveReviewSession(request.question, request.durationSeconds), transport: { type: "webrtc", sdp: offerSdp } }, request.signal);
    if (created.transport.type !== "webrtc") throw new Error("GPT-Live returned no WebRTC answer");
    return { id: created.session.id, answerSdp: created.transport.sdp };
  } catch (error) {
    throw sessionError(error);
  }
}

function ask(peer: LivePeer, question: string, attempt: number): void {
  peer.send({ type: "session.instructions.append", event_id: `review_${attempt}`, delegation_id: null, content: liveReviewAsk(question) });
}

export function answerStart(wordTimesMs: readonly number[], clipEndedAtMs: number, quietMs: number): number {
  const last = wordTimesMs.length - 1;
  if (last < 0 || wordTimesMs[last]! < clipEndedAtMs) return wordTimesMs.length;
  let start = last;
  while (start > 0 && wordTimesMs[start]! - wordTimesMs[start - 1]! < quietMs) start -= 1;
  return start;
}

function answerWords(session: ReviewSession, timing: LiveReviewTiming, clipEndedAtMs: number): SpokenWord[] {
  return session.said.slice(answerStart(session.said.map((word) => word.atMs), clipEndedAtMs, timing.answerQuietMs));
}

async function awaitAnswer(session: ReviewSession, timing: LiveReviewTiming, askedAtMs: number, clipEndedAtMs: number): Promise<AnswerPhase> {
  for (;;) {
    const words = answerWords(session, timing, clipEndedAtMs);
    const phase = answerPhase({ nowMs: Date.now(), askedAtMs, firstWordAtMs: words[0]?.atMs ?? null, lastWordAtMs: words.at(-1)?.atMs ?? null }, timing);
    if (phase === "done" || phase === "unanswered") return phase;
    await sleep(ANSWER_POLL_MS);
  }
}

async function collectAnswer(request: LiveReviewRequest, peer: LivePeer, session: ReviewSession, clipEndedAtMs: number): Promise<SpokenWord[]> {
  const timing = request.timing ?? LIVE_REVIEW_TIMING;
  await sleep(timing.askDelayMs);
  ask(peer, request.question, 1);
  if (await awaitAnswer(session, timing, Date.now(), clipEndedAtMs) === "done") return answerWords(session, timing, clipEndedAtMs);
  ask(peer, request.question, 2);
  if (await awaitAnswer(session, timing, Date.now(), clipEndedAtMs) === "done") return answerWords(session, timing, clipEndedAtMs);
  throw new Error(`GPT-Live watched the clip but gave no answer${session.lastError ? `: ${session.lastError}` : ""}`);
}

async function closeSession(peer: LivePeer, session: ReviewSession): Promise<number | null> {
  session.closing = true;
  try {
    peer.send({ type: "session.close" });
    return await within(session.closed.promise, CLOSE_WAIT_MS, "GPT-Live did not confirm the close");
  } catch {
    return null;
  }
}

function billedSeconds(session: ReviewSession, reported: number | null, createdAtMs: number): number {
  const elapsed = Math.ceil((Date.now() - createdAtMs) / 1000);
  return reported ?? Math.max(session.usageSeconds ?? 0, elapsed, INITIALIZATION_SECONDS);
}

export async function reviewVideoLive(request: LiveReviewRequest): Promise<LiveReviewResult> {
  const session = newSession();
  let peer: LivePeer | null = null;
  let playback: LivePlayback | null = null;
  let unbilled: string | null = null;
  let createdAtMs = 0;
  const stopped = cancelled(request.signal);
  try {
    const opened = await openLivePeer((event) => receive(session, event, () => peer));
    peer = opened;
    const failures = [opened.failed, session.ended.promise, stopped];
    const created = await Promise.race([createSession(request, opened.offerSdp), ...failures]);
    const sessionId = created.id;
    unbilled = sessionId;
    createdAtMs = Date.now();
    await Promise.race([opened.accept(created.answerSdp), ...failures]);
    await Promise.race([within(session.started.promise, SESSION_START_MS, "GPT-Live did not start the session within 30 s"), ...failures]);
    const playing = await Promise.race([opened.play({
      path: request.path, startSeconds: request.startSeconds, durationSeconds: request.durationSeconds,
      tailSeconds: tailSeconds(request.timing ?? LIVE_REVIEW_TIMING), fps: request.fps, hasAudio: request.hasAudio,
    }, request.signal), ...failures]);
    playback = playing;
    failures.push(playing.failed);
    await Promise.race([playing.clipEnded, ...failures]);
    const clipEndedAtMs = Date.now();
    const answer = await Promise.race([collectAnswer(request, opened, session, clipEndedAtMs), ...failures]);
    const billed = billedSeconds(session, await closeSession(opened, session), createdAtMs);
    unbilled = null;
    request.onBilled({ sessionId, billedSeconds: billed });
    return {
      model: LIVE_REVIEW_MODEL, sessionId, answer: transcript(answer),
      saidDuringClip: transcript(session.said.slice(0, session.said.length - answer.length)),
      heard: session.heard.join("").trim(), billedSeconds: billed,
    };
  } finally {
    if (unbilled && peer) request.onBilled({ sessionId: unbilled, billedSeconds: billedSeconds(session, await closeSession(peer, session), createdAtMs) });
    playback?.stop();
    await peer?.close().catch(() => undefined);
  }
}
