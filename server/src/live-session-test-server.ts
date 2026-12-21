import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { RTCPeerConnection } from "werift";
import type { RTCDataChannel } from "werift";
import { livePeerConfig } from "./live-video-stream.js";

export interface LiveTestScript {
  answer: readonly string[];
  heard?: string;
  billedSeconds: number;
  ignoredAsks?: number;
  refuseWith?: { status: number; code: string; message: string };
}

export interface LiveTestSession {
  id: string;
  authorization: string | undefined;
  config: Record<string, unknown>;
  offerSdp: string;
  clientEvents: Record<string, unknown>[];
  videoPackets: number;
  audioPackets: number;
  videoPacketsAtFirstAsk: number;
}

export interface LiveTestServer {
  baseURL: string;
  sessions: LiveTestSession[];
  close(): Promise<void>;
}

const WORD_GAP_MS = 60;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createAnswerer(): RTCPeerConnection {
  return new RTCPeerConnection({ ...livePeerConfig(), iceAdditionalHostAddresses: ["127.0.0.1"] });
}

function gathered(connection: RTCPeerConnection): Promise<void> {
  if (connection.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    connection.iceGatheringStateChange.subscribe((state) => { if (state === "complete") resolve(); });
  });
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
  return JSON.parse(Buffer.concat(chunks).toString() || "{}") as Record<string, unknown>;
}

function send(channel: RTCDataChannel, event: Record<string, unknown>): void {
  if (channel.readyState === "open") channel.send(JSON.stringify(event));
}

async function speak(channel: RTCDataChannel, script: LiveTestScript): Promise<void> {
  for (const word of script.heard ? [script.heard] : []) send(channel, { type: "session.input_transcript.delta", delta: word });
  for (const delta of script.answer) {
    await sleep(WORD_GAP_MS);
    send(channel, { type: "session.output_transcript.delta", delta });
  }
}

function answerAsk(channel: RTCDataChannel, session: LiveTestSession, script: LiveTestScript, event: Record<string, unknown>): void {
  const asks = session.clientEvents.filter((entry) => entry.type === "session.instructions.append").length;
  if (asks === 1) session.videoPacketsAtFirstAsk = session.videoPackets;
  send(channel, { type: "session.instructions.appended", client_event_id: event.event_id });
  if (asks > (script.ignoredAsks ?? 0)) void speak(channel, script);
}

function handleClientEvent(channel: RTCDataChannel, session: LiveTestSession, script: LiveTestScript, data: string | Buffer): void {
  const event = JSON.parse(data.toString()) as Record<string, unknown>;
  session.clientEvents.push(event);
  if (event.type === "session.instructions.append") return answerAsk(channel, session, script, event);
  if (event.type !== "session.close") return;
  send(channel, { type: "session.closed", reason: "close_requested", session: { id: session.id }, usage: { seconds: script.billedSeconds, active_seconds: script.billedSeconds, paused_seconds: 0 } });
}

function watchSession(connection: RTCPeerConnection, session: LiveTestSession, script: LiveTestScript): void {
  connection.onRemoteTransceiverAdded.subscribe((transceiver) => {
    transceiver.onTrack.subscribe((track) => {
      track.onReceiveRtp.subscribe(() => {
        if (track.kind === "video") session.videoPackets += 1;
        else session.audioPackets += 1;
      });
    });
  });
  connection.onDataChannel.subscribe((channel) => {
    channel.onMessage.subscribe((data) => handleClientEvent(channel, session, script, data));
    const greet = (): void => send(channel, { type: "session.started", session: { id: session.id, model: session.config.model, status: "active" } });
    channel.stateChanged.subscribe((state) => { if (state === "open") greet(); });
    greet();
  });
}

async function createSession(
  request: IncomingMessage,
  response: ServerResponse,
  script: LiveTestScript,
  sessions: LiveTestSession[],
  connections: RTCPeerConnection[],
): Promise<void> {
  const body = await readJson(request);
  if (script.refuseWith) {
    response.writeHead(script.refuseWith.status, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { code: script.refuseWith.code, message: script.refuseWith.message, type: "invalid_request_error" } }));
    return;
  }
  const transport = body.transport as { type: string; sdp: string };
  const session: LiveTestSession = {
    id: `live_test_${sessions.length + 1}`, authorization: request.headers.authorization, config: body.session as Record<string, unknown>,
    offerSdp: transport.sdp, clientEvents: [], videoPackets: 0, audioPackets: 0, videoPacketsAtFirstAsk: 0,
  };
  sessions.push(session);
  const connection = createAnswerer();
  connections.push(connection);
  watchSession(connection, session, script);
  await connection.setRemoteDescription({ type: "offer", sdp: transport.sdp });
  await connection.setLocalDescription(await connection.createAnswer());
  await gathered(connection);
  response.writeHead(201, { "content-type": "application/json" });
  response.end(JSON.stringify({ session: { id: session.id }, transport: { type: "webrtc", sdp: connection.localDescription?.sdp } }));
}

function route(script: LiveTestScript, sessions: LiveTestSession[], connections: RTCPeerConnection[]): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response) => {
    if (request.method !== "POST" || !request.url?.endsWith("/live/sessions")) {
      response.writeHead(404).end();
      return;
    }
    createSession(request, response, script, sessions, connections).catch((error: unknown) => {
      if (!response.headersSent) response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: error instanceof Error ? error.message : String(error) } }));
    });
  };
}

async function closeServer(server: Server, connections: RTCPeerConnection[]): Promise<void> {
  await Promise.all(connections.map((connection) => connection.close().catch(() => undefined)));
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

export async function startLiveTestServer(script: LiveTestScript): Promise<LiveTestServer> {
  const sessions: LiveTestSession[] = [];
  const connections: RTCPeerConnection[] = [];
  const server = createServer(route(script, sessions, connections));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    sessions,
    close: () => closeServer(server, connections),
  };
}
