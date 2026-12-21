import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createSocket } from "node:dgram";
import type { Socket } from "node:dgram";
import type { OpenAiLiveClientEvent, OpenAiLiveServerEvent } from "@apicity/openai";
import { MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters, useAbsSendTime as absSendTime, useSdesMid as sdesMid, useTransportWideCC as transportWideCc } from "werift";
import type { PeerConfig } from "werift";
import { FFMPEG, summarizeFfmpegStderr, withQuietFfmpegArgs } from "./ffmpeg.js";

const EVENT_CHANNEL = "oai-events";
const VIDEO_LONG_SIDE = 1280;
const VIDEO_SHORT_SIDE = 720;
const VIDEO_BITRATE = "1800k";
const AUDIO_BITRATE = "64k";
const RTP_PACKET_BYTES = 1200;
const GATHERING_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 20_000;
const FIRST_PACKET_TIMEOUT_MS = 20_000;
const STDERR_TAIL_CHARS = 4_000;

const LIVE_STREAM_MAX_FPS = 30;

export interface LiveStreamSource {
  path: string;
  startSeconds: number;
  durationSeconds: number;
  tailSeconds: number;
  fps: number;
  hasAudio: boolean;
}

export interface LiveStreamPorts {
  video: number;
  audio: number;
}

export interface LivePlayback {
  clipEnded: Promise<void>;
  failed: Promise<never>;
  stop(): void;
}

export interface LivePeer {
  offerSdp: string;
  failed: Promise<never>;
  accept(answerSdp: string): Promise<void>;
  send(event: OpenAiLiveClientEvent): void;
  play(source: LiveStreamSource, signal: AbortSignal): Promise<LivePlayback>;
  close(): Promise<void>;
}

interface UdpReceiver {
  socket: Socket;
  port: number;
}

interface Rejection {
  promise: Promise<never>;
  reject(error: Error): void;
}

function rejection(): Rejection {
  let reject!: (error: Error) => void;
  const promise = new Promise<never>((_resolve, fail) => { reject = fail; });
  promise.catch(() => undefined);
  return { promise, reject };
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("Live playback was cancelled")); }, { once: true });
  });
}

function timeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const expired = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

export function liveStreamFps(sourceFps: number): number {
  if (!Number.isFinite(sourceFps) || sourceFps <= 0) return LIVE_STREAM_MAX_FPS;
  return Math.max(1, Math.min(LIVE_STREAM_MAX_FPS, Math.round(sourceFps)));
}

function videoFilter(source: LiveStreamSource): string {
  const box = `w='if(gt(a,1),${VIDEO_LONG_SIDE},${VIDEO_SHORT_SIDE})':h='if(gt(a,1),${VIDEO_SHORT_SIDE},${VIDEO_LONG_SIDE})'`;
  return [
    `[0:v:0]scale=${box}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
    `fps=${source.fps}`,
    "format=yuv420p",
    `tpad=stop_mode=add:stop_duration=${source.tailSeconds}:color=black`,
    "realtime[v]",
  ].join(",");
}

function audioFilter(source: LiveStreamSource): string {
  if (!source.hasAudio) return `anullsrc=r=48000:cl=stereo,atrim=duration=${source.durationSeconds + source.tailSeconds},arealtime[a]`;
  return `[0:a:0]aresample=48000,apad=pad_dur=${source.tailSeconds},arealtime[a]`;
}

export function liveStreamArgs(source: LiveStreamSource, ports: LiveStreamPorts): string[] {
  const gop = String(source.fps);
  return [
    "-ss", String(source.startSeconds), "-t", String(source.durationSeconds), "-i", source.path,
    "-filter_complex", `${videoFilter(source)};${audioFilter(source)}`,
    "-map", "[v]", "-c:v", "libx264", "-profile:v", "baseline", "-level", "3.1", "-preset", "veryfast", "-tune", "zerolatency",
    "-x264-params", `repeat-headers=1:keyint=${gop}:min-keyint=${gop}:scenecut=0`,
    "-b:v", VIDEO_BITRATE, "-maxrate", VIDEO_BITRATE, "-bufsize", VIDEO_BITRATE,
    "-f", "rtp", `rtp://127.0.0.1:${ports.video}?pkt_size=${RTP_PACKET_BYTES}`,
    "-map", "[a]", "-c:a", "libopus", "-b:a", AUDIO_BITRATE, "-ac", "2", "-frame_duration", "20", "-application", "audio",
    "-f", "rtp", `rtp://127.0.0.1:${ports.audio}?pkt_size=${RTP_PACKET_BYTES}`,
  ];
}

async function udpReceiver(onPacket: (packet: Buffer) => void): Promise<UdpReceiver> {
  const socket = createSocket("udp4");
  socket.on("message", onPacket);
  socket.on("error", () => undefined);
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.bind(0, "127.0.0.1", resolve);
  });
  return { socket, port: socket.address().port };
}

export function livePeerConfig(): Partial<PeerConfig> {
  return {
    iceServers: [],
    iceUseDefaultStunServer: false,
    codecs: {
      audio: [new RTCRtpCodecParameters({ mimeType: "audio/opus", clockRate: 48000, channels: 2, payloadType: 111, parameters: "minptime=10;useinbandfec=1" })],
      video: [new RTCRtpCodecParameters({
        mimeType: "video/H264", clockRate: 90000, payloadType: 102,
        rtcpFeedback: [{ type: "transport-cc" }, { type: "nack" }, { type: "nack", parameter: "pli" }],
        parameters: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
      })],
    },
    headerExtensions: { audio: [sdesMid(), transportWideCc()], video: [sdesMid(), absSendTime(), transportWideCc()] },
  };
}

function gatheringComplete(connection: RTCPeerConnection): Promise<void> {
  if (connection.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    connection.iceGatheringStateChange.subscribe((state) => { if (state === "complete") resolve(); });
  });
}

function connected(connection: RTCPeerConnection): Promise<void> {
  if (connection.connectionState === "connected") return Promise.resolve();
  return new Promise((resolve) => {
    connection.connectionStateChange.subscribe((state) => { if (state === "connected") resolve(); });
  });
}

function isServerEvent(value: unknown): value is OpenAiLiveServerEvent {
  return value !== null && typeof value === "object" && "type" in value && typeof value.type === "string";
}

function parseEvent(data: string | Buffer): OpenAiLiveServerEvent | null {
  try {
    const event = JSON.parse(data.toString()) as unknown;
    return isServerEvent(event) ? event : null;
  } catch {
    return null;
  }
}

function stopProcess(child: ChildProcess): void {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

async function startPlayback(
  tracks: { video: MediaStreamTrack; audio: MediaStreamTrack },
  source: LiveStreamSource,
  signal: AbortSignal,
): Promise<LivePlayback> {
  const failure = rejection();
  let firstPacket!: () => void;
  const started = new Promise<void>((resolve) => { firstPacket = resolve; });
  const video = await udpReceiver((packet) => { firstPacket(); tracks.video.writeRtp(packet); });
  const audio = await udpReceiver((packet) => { tracks.audio.writeRtp(packet); });
  const child = spawn(FFMPEG, withQuietFfmpegArgs(liveStreamArgs(source, { video: video.port, audio: audio.port })), { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  let stopped = false;
  child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-STDERR_TAIL_CHARS); });
  child.on("error", (error) => failure.reject(new Error(`ffmpeg could not start: ${error.message}`)));
  child.on("exit", (code) => {
    if (stopped || code === 0) return;
    failure.reject(new Error(`ffmpeg stopped while streaming: ${summarizeFfmpegStderr(stderr) || `exit code ${code ?? "unknown"}`}`));
  });
  const stop = (): void => {
    stopped = true;
    stopProcess(child);
    video.socket.close();
    audio.socket.close();
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    await Promise.race([timeout(started, FIRST_PACKET_TIMEOUT_MS, "ffmpeg sent no video within 20 s"), failure.promise]);
  } catch (error) {
    stop();
    throw error;
  }
  const clipEnded = delay(source.durationSeconds * 1000, signal);
  clipEnded.catch(() => undefined);
  return { clipEnded, failed: failure.promise, stop };
}

export async function openLivePeer(onEvent: (event: OpenAiLiveServerEvent) => void): Promise<LivePeer> {
  const connection = new RTCPeerConnection(livePeerConfig());
  const failure = rejection();
  const tracks = { audio: new MediaStreamTrack({ kind: "audio" }), video: new MediaStreamTrack({ kind: "video" }) };
  connection.addTransceiver(tracks.audio, { direction: "sendrecv" });
  connection.addTransceiver(tracks.video, { direction: "sendonly" });
  const channel = connection.createDataChannel(EVENT_CHANNEL);
  let closing = false;
  channel.onMessage.subscribe((data) => {
    const event = parseEvent(data);
    if (event) onEvent(event);
  });
  connection.connectionStateChange.subscribe((state) => {
    if (closing || (state !== "failed" && state !== "disconnected" && state !== "closed")) return;
    failure.reject(new Error(`The live connection ${state === "closed" ? "closed" : state === "failed" ? "failed" : "dropped"}`));
  });
  await connection.setLocalDescription(await connection.createOffer());
  await timeout(gatheringComplete(connection), GATHERING_TIMEOUT_MS, "No network address was found for the live connection");
  const offer = connection.localDescription;
  if (!offer) throw new Error("The live connection produced no offer");
  return {
    offerSdp: offer.sdp,
    failed: failure.promise,
    accept: async (answerSdp) => {
      await connection.setRemoteDescription({ type: "answer", sdp: answerSdp });
      await Promise.race([timeout(connected(connection), CONNECT_TIMEOUT_MS, "The live connection did not open within 20 s. GPT-Live video needs outbound UDP from this server to OpenAI."), failure.promise]);
    },
    send: (event) => { channel.send(JSON.stringify(event)); },
    play: (source, signal) => startPlayback(tracks, source, signal),
    close: async () => {
      closing = true;
      await connection.close();
    },
  };
}
