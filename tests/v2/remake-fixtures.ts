import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { AUDIO_OPTS, runFfmpeg } from "../../server/src/ffmpeg.js";

export interface FlowPart {
  inlineData?: { mimeType: string; data: string };
  text?: string;
}

export interface FlowRequest {
  path: string;
  body: { contents: Array<{ parts: FlowPart[] }>; generationConfig: Record<string, unknown> };
}

export interface FlowAnswer {
  status: number;
  message: string;
}

export interface FlowHold {
  number: number;
  arrived: () => void;
  released: Promise<void>;
}

export interface FlowStub {
  baseURL: string;
  requests: FlowRequest[];
  answers: Map<number, FlowAnswer>;
  hold: FlowHold | null;
  reset(): void;
  close(): Promise<void>;
}

export const NB3_PATH = "/v1beta/models/nano-banana-3:generateContent";
export const OMNI_PATH = "/v1beta/models/omni-1.2-flash:generateContent";
export const FRAME_TEXT = "exactly same as reference image 1 but replace the main person with the man in the green shirt reference image 2 and add monitor lizards in the background of the scene, behind the main person, realistic, matches frame";
export const EDIT_TEXT = "exactly like the source video but replace the main person with the man in the green shirt from reference image 1 and keep the monitor lizards from reference image 1 in the background";

export function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

export function sendJson(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

export async function startFlowStub(frame: Buffer, edit: Buffer): Promise<FlowStub> {
  const stub: FlowStub = {
    baseURL: "",
    requests: [],
    answers: new Map(),
    hold: null,
    reset() {
      this.requests.length = 0;
      this.answers.clear();
      this.hold = null;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  const server: Server = createServer(async (request, response) => {
    const body = await readBody(request);
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (request.method === "GET" && path === "/files/edit.mp4") {
      response.writeHead(200, { "content-type": "video/mp4" });
      response.end(edit);
      return;
    }
    if (request.method !== "POST" || !path.startsWith("/v1beta/models/")) {
      response.writeHead(404).end();
      return;
    }
    stub.requests.push({ path, body: JSON.parse(body.toString()) as FlowRequest["body"] });
    const number = stub.requests.length;
    if (stub.hold?.number === number) {
      stub.hold.arrived();
      await stub.hold.released;
    }
    const answer = stub.answers.get(number);
    if (answer) return sendJson(response, { error: { message: answer.message } }, answer.status);
    const part = path === NB3_PATH
      ? { inlineData: { data: frame.toString("base64"), mimeType: "image/png" } }
      : { fileData: { fileUri: "/files/edit.mp4", mimeType: "video/mp4" } };
    return sendJson(response, { responseId: `flow-${number}`, candidates: [{ content: { parts: [part] } }] });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stub.baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return stub;
}

export async function makeClip(path: string, seconds: number, size: string, color: string, audio: string | null): Promise<Buffer> {
  await runFfmpeg([
    "-y",
    "-f", "lavfi", "-i", `color=c=${color}:s=${size}:r=12:d=${seconds}`,
    ...(audio ? ["-f", "lavfi", "-i", audio] : []),
    "-map", "0:v:0",
    ...(audio ? ["-map", "1:a:0"] : []),
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    ...(audio ? AUDIO_OPTS : ["-an"]),
    "-t", String(seconds),
    "-movflags", "+faststart",
    path,
  ]);
  return readFile(path);
}
