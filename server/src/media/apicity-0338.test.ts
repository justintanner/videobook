import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/client";
import { extractActual, FRONTIER, type CostHints } from "@apicity/cost";
import { AlibabaSpeechSynthesizerRequestSchema, AlibabaVideoSynthesisRequestSchema } from "@apicity/alibaba/zod";
import { FAL_ENDPOINT_REQUEST_SCHEMAS } from "@apicity/fal/zod";
import { GoogleGenerateContentRequestSchema } from "@apicity/google/zod";
import { MediaGenerationRequestSchema } from "@apicity/kie/zod";
import { MachGenGenerateRequestSchema } from "@apicity/machgen";
import type { Engine } from "videobook-engine";
import { createTestClient } from "../test-client.js";
import { createEngineForTest } from "../engine.js";
import { runFfmpeg } from "../ffmpeg.js";
import { waitForJob } from "../queue.js";
import { testBudget } from "../test-budget.js";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { configureProviderEndpoints } from "./endpoints.js";
import { FRONTIER_CATALOG_GAPS } from "./frontier-gaps.js";
import { modelFrontierRankings } from "./frontier.js";
import { machgenTaskUrl } from "./machgen.js";
import { modelFamily } from "./model-family.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";

const PROMPT = "A red lantern drifts across a twilight harbor";
const IMAGE = "https://example.test/lantern.png";
const VIDEO = "https://example.test/harbor.mp4";
const AUDIO = "https://example.test/chime.mp3";
const IMG_ID = "01890f1c-0000-7000-8000-000000000101";
const VID_ID = "01890f1c-0000-7000-8000-000000000102";
const AUD_ID = "01890f1c-0000-7000-8000-000000000103";

function wire(id: string, input: WireRequestInput) {
  const built = buildWireRequest(resolveModel(id), input);
  if (!built.ok) throw new Error(`${id}: ${built.error}`);
  return built;
}

function refusal(id: string, input: WireRequestInput): string {
  const built = buildWireRequest(resolveModel(id), input);
  return built.ok ? "" : built.error;
}

async function priced(id: string, input: WireRequestInput, hints: CostHints = {}) {
  const result = await estimateGeneration(resolveModel(id), input, hints);
  if (!result.ok) throw new Error(`${id}: ${result.error}`);
  return result.estimate;
}

function boards(id: string): Array<[string, number]> {
  return modelFrontierRankings(id).map(({ type, rank }) => [type, rank]);
}

function optionDefault(id: string, name: string): unknown {
  return resolveModel(id).options.find((option) => option.name === name)?.defaultValue;
}

describe("apicity 0.33.8 catalog adoption", () => {
  let restoreFal: () => void;

  beforeAll(() => {
    restoreFal = installFalDynamicEstimator(null);
  });

  afterAll(() => {
    restoreFal();
  });

  it("adopts Meta Muse Video 2 on fal and WaveSpeed at #1 on t2v/v2v/r2v and #3 on i2v, plus Meta Muse Image", async () => {
    const museVideoCases: ReadonlyArray<readonly [string, WireRequestInput, CostHints, Array<[string, number]>]> = [
      ["fal:meta/muse-video-2/text-to-video", { prompt: PROMPT }, {}, [["t2v", 1]]],
      ["fal:meta/muse-video-2/image-to-video", { prompt: PROMPT, refUrls: { first_frame: [IMAGE] } }, {}, [["i2v", 3]]],
      ["fal:meta/muse-video-2/reference-to-video", { prompt: PROMPT, refUrls: { image: [IMAGE], audio: [AUDIO] } }, {}, [["r2v", 1]]],
      ["fal:meta/muse-video-2/video-to-video", { prompt: PROMPT, refUrls: { video: [VIDEO], image: [IMAGE], audio: [AUDIO] } }, { inputDurationSeconds: 5 }, [["v2v", 1]]],
      ["fal:meta/muse-video-2/continue-video", { prompt: PROMPT, refUrls: { video: [VIDEO], image: [IMAGE] } }, { inputDurationSeconds: 5 }, [["v2v", 1]]],
      ["wavespeed:meta/muse-video-2/text-to-video", { prompt: PROMPT }, {}, [["t2v", 1]]],
      ["wavespeed:meta/muse-video-2/reference-to-video", { prompt: PROMPT, refUrls: { image: [IMAGE], audio: [AUDIO] } }, {}, [["r2v", 1]]],
      ["wavespeed:meta/muse-video-2/video-edit", { prompt: PROMPT, refUrls: { video: [VIDEO], image: [IMAGE], audio: [AUDIO] } }, { inputDurationSeconds: 5 }, [["v2v", 1]]],
    ];

    for (const [id, input, hints, expectedBoards] of museVideoCases) {
      const model = resolveModel(id);
      expect(modelFamily(model), id).toEqual({ family: { id: "video:muse-video-2", title: "Muse Video 2" } });
      expect(boards(id), id).toEqual(expectedBoards);
      const built = wire(id, input);
      if (model.provider === "fal") {
        const schema = (FAL_ENDPOINT_REQUEST_SCHEMAS as Record<string, { safeParse: (v: unknown) => { success: boolean } }>)[model.apiId]!;
        expect(schema.safeParse(built.input).success, id).toBe(true);
      }
      const estimate = await priced(id, input, hints);
      expect(estimate.usd, id).toBeGreaterThan(0);
      expect(estimate.warnings, id).toEqual([]);
    }

    for (const id of ["fal:meta/muse-video-2/reference-to-video", "wavespeed:meta/muse-video-2/reference-to-video"]) {
      const dialect = resolveModel(id).entry.dialect;
      expect(applyPromptDialect(dialect, `@${IMG_ID} enters @${VID_ID} with @${AUD_ID}`, {
        image: [IMG_ID],
        video: [VID_ID],
        audio: [AUD_ID],
      }), id).toBe("@Image1 enters @Video1 with @Audio1");
    }

    const museImageCases: ReadonlyArray<readonly [string, WireRequestInput]> = [
      ["fal:meta/muse-image/text-to-image", { prompt: PROMPT }],
      ["fal:meta/muse-image/edit", { prompt: PROMPT, refUrls: { image: [IMAGE] } }],
    ];
    for (const [id, input] of museImageCases) {
      const model = resolveModel(id);
      expect(modelFamily(model), id).toEqual({ family: { id: "image:muse-image", title: "Muse Image" } });
      const built = wire(id, input);
      const schema = (FAL_ENDPOINT_REQUEST_SCHEMAS as Record<string, { safeParse: (v: unknown) => { success: boolean } }>)[model.apiId]!;
      expect(schema.safeParse(built.input).success, id).toBe(true);
      const estimate = await priced(id, input);
      expect(estimate.usd, id).toBeGreaterThan(0);
    }
  });

  it("adopts PixVerse V7 on Kie, fal and WaveSpeed with auto ref_name, pixverse dialect and 1080p defaults", async () => {
    const cases: ReadonlyArray<readonly [string, WireRequestInput, CostHints, Array<[string, number]>]> = [
      ["kie:pixverse-v7/text-to-video", { prompt: PROMPT }, {}, [["t2v", 2]]],
      ["kie:pixverse-v7/image-to-video", { prompt: PROMPT, refUrls: { first_frame: [IMAGE] } }, {}, [["i2v", 2]]],
      ["kie:pixverse-v7/reference-to-video", { prompt: PROMPT, refUrls: { image: [IMAGE], video: [VIDEO], audio: [AUDIO] } }, { inputDurationSeconds: 5 }, [["r2v", 2]]],
      ["fal:pixverse/v7/text-to-video", { prompt: PROMPT }, {}, [["t2v", 2]]],
      ["fal:pixverse/v7/image-to-video", { prompt: PROMPT, refUrls: { first_frame: [IMAGE] } }, {}, [["i2v", 2]]],
      ["fal:pixverse/v7/reference-to-video", { prompt: PROMPT, refUrls: { image: [IMAGE], video: [VIDEO], audio: [AUDIO] } }, { inputDurationSeconds: 5 }, [["r2v", 2]]],
      ["wavespeed:pixverse/pixverse-v7/text-to-video", { prompt: PROMPT }, {}, [["t2v", 2]]],
      ["wavespeed:pixverse/pixverse-v7/image-to-video", { prompt: PROMPT, refUrls: { first_frame: [IMAGE] } }, {}, [["i2v", 2]]],
      ["wavespeed:pixverse/pixverse-v7/reference-to-video", { prompt: PROMPT, refUrls: { image: [IMAGE], video: [VIDEO], audio: [AUDIO] } }, { inputDurationSeconds: 5 }, [["r2v", 2]]],
    ];

    for (const [id, input, hints, expectedBoards] of cases) {
      const model = resolveModel(id);
      expect(modelFamily(model), id).toEqual({ family: { id: "video:pixverse-v7", title: "PixVerse V7" } });
      expect(boards(id), id).toEqual(expectedBoards);
      const resolutionOption = model.options.find((option) => option.name === "resolution" || option.name === "quality");
      expect(resolutionOption?.defaultValue, id).toBe("1080p");
      const estimate = await priced(id, input, hints);
      expect(estimate.usd, id).toBeGreaterThan(0);
    }

    const kieR2v = wire("kie:pixverse-v7/reference-to-video", {
      prompt: "hero @image1 dances like @video1 to @audio1",
      refUrls: { image: [IMAGE], video: [VIDEO], audio: [AUDIO] },
    }).request;
    expect(MediaGenerationRequestSchema.safeParse(kieR2v).success).toBe(true);
    expect((kieR2v.input as Record<string, unknown>).image_references).toEqual([{ image_url: IMAGE, ref_name: "image1" }]);
    expect((kieR2v.input as Record<string, unknown>).video_references).toEqual([{ video_url: VIDEO, ref_name: "video1" }]);
    expect((kieR2v.input as Record<string, unknown>).audio_references).toEqual([{ audio_url: AUDIO, ref_name: "audio1" }]);

    const falR2v = wire("fal:pixverse/v7/reference-to-video", {
      prompt: PROMPT,
      refUrls: { image: [IMAGE], video: [VIDEO], audio: [AUDIO] },
    }).request;
    expect(falR2v.image_references).toEqual([{ image_url: IMAGE, ref_name: "image1" }]);
    expect(falR2v.video_references).toEqual([{ video_url: VIDEO, ref_name: "video1" }]);
    expect(falR2v.audio_references).toEqual([{ audio_url: AUDIO, ref_name: "audio1" }]);

    const wsR2v = wire("wavespeed:pixverse/pixverse-v7/reference-to-video", {
      prompt: PROMPT,
      refUrls: { image: [IMAGE], video: [VIDEO], audio: [AUDIO] },
    }).request;
    expect(wsR2v.images).toEqual([{ image: IMAGE, ref_name: "image1" }]);
    expect(wsR2v.videos).toEqual([VIDEO]);
    expect(wsR2v.audios).toEqual([AUDIO]);

    for (const id of ["kie:pixverse-v7/reference-to-video", "fal:pixverse/v7/reference-to-video", "wavespeed:pixverse/pixverse-v7/reference-to-video"]) {
      expect(applyPromptDialect(resolveModel(id).entry.dialect, `@${IMG_ID} follows @${VID_ID} to @${AUD_ID}`, {
        image: [IMG_ID],
        video: [VID_ID],
        audio: [AUD_ID],
      }), id).toBe("@image1 follows @video1 to @audio1");
    }
  });

  it("adopts HappyWan and HappyWan Prime across Alibaba, fal and WaveSpeed with 1080p pinned defaults and extend/avatar rules", async () => {
    for (const id of ["alibaba:happywan", "alibaba:happywan-prime"]) {
      expect(optionDefault(id, "resolution"), id).toBe("1080P");
      expect(boards(id), id).toEqual([["t2v", 3], ["i2v", 1], ["v2v", 2], ["r2v", 3]]);
      const extend = wire(id, { prompt: PROMPT, refUrls: { video: [VIDEO] }, mode: "extend" }).request;
      expect(AlibabaVideoSynthesisRequestSchema.safeParse(extend).success, id).toBe(true);
      expect(extend).toMatchObject({
        input: { media: [{ type: "reference_video", url: VIDEO }] },
        parameters: { reference_task_type: "extend", ratio: "adaptive" },
      });
      expect(refusal(id, { prompt: PROMPT, refUrls: { video: [VIDEO], image: [IMAGE] }, mode: "extend" }), id)
        .toContain("does not accept image refs");
      const edit = wire(id, { prompt: PROMPT, refUrls: { video: [VIDEO], image: [IMAGE] }, mode: "v2v" }).request;
      expect(AlibabaVideoSynthesisRequestSchema.safeParse(edit).success, id).toBe(true);
      expect(edit).toMatchObject({ parameters: { reference_task_type: "edit", ratio: "adaptive", duration: -1 } });
      expect((await priced(id, { prompt: PROMPT, options: { duration: 5 } })).usd, id).toBeGreaterThan(0);
    }

    expect(modelFamily(resolveModel("fal:alibaba/happy-wan/us/prime/text-to-video"))).toEqual({
      family: { id: "video:happywan-prime", title: "HappyWan Prime" },
      variant: "US",
    });
    for (const id of [
      "fal:alibaba/happy-wan/prime/text-to-video",
      "fal:alibaba/happy-wan/us/prime/image-to-video",
      "wavespeed:alibaba/happywan-prime/text-to-video",
      "wavespeed:alibaba/happywan-prime/talking-avatar",
    ]) {
      expect(optionDefault(id, "resolution"), id).toBe("1080p");
    }

    expect(resolveModel("wavespeed:alibaba/happywan/talking-avatar").entry.outputLength).toBe("audio");
    expect(resolveModel("wavespeed:alibaba/happywan/motion-control").entry.outputLength).toBe("video");
    const avatarPrice = await priced(
      "wavespeed:alibaba/happywan/talking-avatar",
      { prompt: PROMPT, refUrls: { first_frame: [IMAGE], audio: [AUDIO] } },
      { durationSeconds: 5 },
    );
    expect(avatarPrice.usd).toBeCloseTo(1.0, 9);
    expect(avatarPrice.warnings).toEqual([]);

    expect(FRONTIER_CATALOG_GAPS["wavespeed:api.v3.alibaba.happywan.imageToVideoSpicy"]).toContain("Spicy");
    expect(FRONTIER_CATALOG_GAPS["wavespeed:api.v3.alibaba.happywanPrime.imageToVideoSpicy"]).toContain("Spicy");
    expect(MODEL_ENTRIES.some((entry) => entry.id.includes("spicy"))).toBe(false);
  });

  it("adopts FLUX 3.1 Video on fal and WaveSpeed, FLUX 3.1 Image on WaveSpeed, and fal MAGI-2", async () => {
    for (const id of [
      "fal:blackforestlabs/flux-3.1/text-to-video",
      "fal:blackforestlabs/flux-3.1/fast/text-to-video",
      "fal:blackforestlabs/flux-3.1/image-to-video",
      "fal:blackforestlabs/flux-3.1/fast/image-to-video",
      "fal:blackforestlabs/flux-3.1/reference-to-video",
      "fal:blackforestlabs/flux-3.1/fast/reference-to-video",
    ]) {
      expect(optionDefault(id, "resolution"), id).toBe("1080p");
      expect(optionDefault(id, "duration"), id).toBe(12);
    }
    const falFluxVideoPrice = await priced("fal:blackforestlabs/flux-3.1/text-to-video", { prompt: PROMPT });
    expect(falFluxVideoPrice.usd).toBeGreaterThan(0);
    expect(falFluxVideoPrice.warnings).toEqual([]);

    const wsFluxImageEdit = resolveModel("wavespeed:black-forest-labs/flux-3.1-image/edit");
    expect(wsFluxImageEdit.fieldSlots).toEqual([]);
    expect(wsFluxImageEdit.options.map((option) => option.name)).not.toContain("mask_image");
    expect(boards("wavespeed:black-forest-labs/flux-3.1-image/text-to-image")).toEqual([["t2i", 8]]);
    expect(boards("wavespeed:black-forest-labs/flux-3.1-image/edit")).toEqual([["i2i", 9]]);

    expect(boards("fal:sand-ai/magi-2/image-to-video")).toEqual([["i2v", 5]]);
    expect(boards("fal:sand-ai/magi-2/reference-to-video")).toEqual([["r2v", 8]]);
    expect((await priced("fal:sand-ai/magi-2/text-to-video", { prompt: PROMPT })).usd).toBeGreaterThan(0);
  });

  it("adopts MachGen Kling-v4, MiniMax-H3/recast and MAI-Image-2.7/Flash, WaveSpeed H3/Wan/Seedance additions, and Nano Banana 3 Upscale", async () => {
    expect(optionDefault("machgen:Kling-v4", "resolution")).toBe("1080p");
    expect(boards("machgen:Kling-v4")).toEqual([["i2v", 10], ["r2v", 10]]);
    expect(boards("machgen:MAI-Image-2.7")).toEqual([["t2i", 6], ["i2i", 1]]);
    expect(boards("machgen:MAI-Image-2.7-Flash")).toEqual([["i2i", 8]]);

    const recastFromTask = wire("machgen:MiniMax-H3/recast", {
      prompt: "replace the traveler with the painter",
      refUrls: { video: [machgenTaskUrl("task-recast-1", 6)], image: [IMAGE] },
      options: { source_seconds: 6, scope: "person", target: "traveler" },
    }).request;
    expect(MachGenGenerateRequestSchema.safeParse(recastFromTask).success).toBe(true);
    expect(recastFromTask).toEqual({
      model: "MiniMax-H3",
      task_type: "RECAST",
      prompt: "replace the traveler with the painter",
      video_config: { height: 768, duration_secs: 6 },
      edit_config: { scope: "person", target: "traveler" },
      src_task_ids: ["task-recast-1"],
      src_image_urls: [IMAGE],
    });
    const recastFromUpload = wire("machgen:MiniMax-H3/recast", {
      prompt: "replace the dog with the fox",
      refUrls: { video: ["@input/clip.mp4"], image: ["@input/fox.png"] },
      options: { source_seconds: 4, scope: "object" },
    }).request;
    expect(MachGenGenerateRequestSchema.safeParse(recastFromUpload).success).toBe(true);
    expect(recastFromUpload).toMatchObject({ src_video_urls: ["@input/clip.mp4"], src_image_urls: ["@input/fox.png"] });
    const recastPrice = await priced("machgen:MiniMax-H3/recast", {
      prompt: "replace the dog with the fox",
      refUrls: { video: [machgenTaskUrl("task-recast-1", 6)], image: [IMAGE] },
      options: { source_seconds: 6 },
    });
    expect(recastPrice.usd).toBeCloseTo(0.9, 9);
    expect(recastPrice.warnings).toEqual([]);

    for (const id of [
      "wavespeed:wavespeed-ai/minimax-h3/reference-to-video",
      "wavespeed:wavespeed-ai/minimax-h3-singularity/reference-to-video",
    ]) {
      expect(applyPromptDialect(resolveModel(id).entry.dialect, `@${IMG_ID} copies @${VID_ID} with @${AUD_ID}`, {
        image: [IMG_ID],
        video: [VID_ID],
        audio: [AUD_ID],
      }), id).toBe("<Picture 1> copies <Video 1> with <Audio 1>");
    }

    for (const id of ["kie:nano-banana-3-upscale", "wavespeed:google/nano-banana-3/upscale"]) {
      const model = resolveModel(id);
      expect(model.promptField, id).toBeNull();
      expect(refusal(id, { prompt: "upscale", refUrls: { image: [IMAGE] } }), id).toContain("takes no prompt");
      expect((await priced(id, { refUrls: { image: [IMAGE] } })).usd, id).toBeGreaterThan(0);
    }

    expect(FRONTIER.t2v.capturedOn).toBe("2026-12-17");
    expect(FRONTIER.i2i.capturedOn).toBe("2026-12-15");
  });

  it("adopts all new Kie, fal, WaveSpeed, Alibaba and Google audio generation models", async () => {
    const sunoStandard = await priced("kie:ai-music-api/generate", { prompt: "warm acoustic sunrise ballad" });
    expect(sunoStandard.usd).toBeCloseTo(0.06, 9);
    expect(sunoStandard.warnings).toEqual([]);
    const sunoMax = await priced("kie:ai-music-api/generate", {
      prompt: "warm acoustic sunrise ballad",
      options: { custom_mode: true, max_mode: true, style: "acoustic folk", title: "Sunrise" },
    });
    expect(sunoMax.usd).toBeCloseTo(0.12, 9);
    expect(sunoMax.warnings).toEqual([]);

    const audioModels = [
      "kie:elevenlabs/text-to-speech-v4",
      "kie:elevenlabs/text-to-speech-v4-turbo",
      "kie:ai-music-api/generate",
      "fal:elevenlabs/music/v2",
      "fal:fal-ai/elevenlabs/music",
      "fal:fal-ai/minimax-music/v2.5",
      "fal:google/lyria-3.5",
      "fal:fal-ai/lyria3/pro",
      "fal:mureka/api/generate/song",
      "fal:mureka/api/generate/instrumental",
      "fal:alibaba/qwen-audio-3.1-tts/plus",
      "fal:heygen/heygen-voice",
      "fal:heygen/heygen-voice/turbo",
      "wavespeed:elevenlabs/eleven-v4",
      "wavespeed:elevenlabs/eleven-v4-turbo",
      "wavespeed:google/gemini-3.8-flash/text-to-speech",
      "wavespeed:heygen/voice",
      "wavespeed:heygen/voice/turbo",
      "wavespeed:elevenlabs/music",
      "wavespeed:elevenlabs/music-v2",
      "wavespeed:google/lyria-3-pro/music",
      "wavespeed:google/lyria-3.5/music",
      "wavespeed:mureka-ai/mureka-v9/generate-bgm",
      "wavespeed:mureka-ai/mureka-v9/generate-song",
      "wavespeed:mureka-ai/mureka-v9.5/generate-bgm",
      "wavespeed:mureka-ai/mureka-v9.5/generate-song",
      "wavespeed:mureka-ai/mureka-v9.5/prompt-to-song",
      "alibaba:qwen-audio-3.1-tts-plus",
      "alibaba:qwen-audio-3.1-tts-flash",
      "google:gemini-3.8-flash-tts",
    ];

    for (const id of audioModels) {
      const model = resolveModel(id);
      expect(model.media, id).toBe("audio");
      const built = wire(id, { prompt: "Hello twilight harbor" });
      if (model.provider === "alibaba") {
        expect(AlibabaSpeechSynthesizerRequestSchema.safeParse(built.request).success, id).toBe(true);
      } else if (model.provider === "google") {
        expect(GoogleGenerateContentRequestSchema.safeParse(built.request).success, id).toBe(true);
      }
    }

    const aliPlus = await priced("alibaba:qwen-audio-3.1-tts-plus", { prompt: "Hello twilight harbor" });
    expect(aliPlus.usd).toBeCloseTo(21 * 0.00003, 9);
    expect(aliPlus.warnings).toEqual([]);
  });
});

interface RecordedRequest {
  method: string;
  path: string;
  body: string;
}

function readBody(incoming: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    incoming.on("error", reject);
  });
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

describe("Alibaba and Google TTS end-to-end audio adapters", () => {
  const recorded: RecordedRequest[] = [];
  let server: Server;
  let baseUrl = "";
  let mp3Bytes: Buffer;
  let pcmBase64 = "";
  let workDir = "";
  let engine: Engine;
  let client: Client;
  let restoreEndpoints: () => void = () => undefined;
  let bookId = "";
  let savedEnv: Partial<Record<string, string>>;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), "videobook-tts-fixture-"));
    try {
      const mp3Path = join(dir, "tone.mp3");
      await runFfmpeg(["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.3", "-c:a", "libmp3lame", mp3Path]);
      mp3Bytes = await readFile(mp3Path);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    pcmBase64 = Buffer.alloc(24_000 * 2 * 0.25).toString("base64");

    server = createServer(async (req, res) => {
      const body = await readBody(req);
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      recorded.push({ method: req.method ?? "GET", path: url.pathname, body });

      if (req.method === "POST" && url.pathname === "/api/v1/services/audio/tts/SpeechSynthesizer") {
        sendJson(res, 200, {
          request_id: "ali-tts-req-1",
          output: { audio: { data: mp3Bytes.toString("base64"), id: "audio-1" }, finish_reason: "stop" },
          usage: { characters: 21 },
        });
        return;
      }
      if (req.method === "POST" && url.pathname.endsWith("/models/gemini-3.8-flash-tts:generateContent")) {
        sendJson(res, 200, {
          candidates: [{
            content: {
              role: "model",
              parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: pcmBase64 } }],
            },
            finishReason: "STOP",
          }],
          usageMetadata: {
            promptTokenCount: 12,
            candidatesTokenCount: 450,
            totalTokenCount: 462,
            promptTokensDetails: [{ modality: "TEXT", tokenCount: 12 }],
            candidatesTokensDetails: [{ modality: "AUDIO", tokenCount: 450 }],
          },
        });
        return;
      }
      sendJson(res, 404, { error: `unexpected ${req.method} ${url.pathname}` });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, testBudget(30_000));

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(async () => {
    recorded.length = 0;
    savedEnv = {
      DASHSCOPE_API_KEY: process.env.DASHSCOPE_API_KEY,
      GOOGLE_API_KEY: process.env.GOOGLE_API_KEY,
      GOOGLE_CLOUD_PROJECT: process.env.GOOGLE_CLOUD_PROJECT,
    };
    process.env.DASHSCOPE_API_KEY = "stub-dashscope-key";
    process.env.GOOGLE_API_KEY = "stub-google-key";
    process.env.GOOGLE_CLOUD_PROJECT = "stub-project";
    restoreEndpoints = configureProviderEndpoints({
      alibabaBaseURL: `${baseUrl}/compatible-mode/v1`,
      googleBaseURL: `${baseUrl}/v1`,
    });
    workDir = await mkdtemp(join(tmpdir(), "videobook-tts-e2e-"));
    client = await createTestClient(workDir);
    engine = createEngineForTest(workDir);
    await engine.ready;
    bookId = engine.book.get().bookId;
  });

  afterEach(async () => {
    restoreEndpoints();
    await client.close();
    await rm(workDir, { recursive: true, force: true, maxRetries: 3 });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function parseTool(result: { content?: unknown; isError?: unknown }): Record<string, unknown> {
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    return JSON.parse((result.content as Array<{ type: string; text: string }>)[0]!.text) as Record<string, unknown>;
  }

  it("generates speech via alibaba:qwen-audio-3.1-tts-plus and records International audio usage", async () => {
    const start = parseTool(await client.callTool({
      name: "generate_audio",
      arguments: {
        book_id: bookId,
        model: "alibaba:qwen-audio-3.1-tts-plus",
        prompt: "Hello twilight harbor",
        options: { voice: "longanhuan_v3.1", format: "mp3" },
      },
    }));
    await waitForJob(String(start.job_id), testBudget(30_000));
    const assetId = String(start.asset_id);
    const stored = await engine.files.read(assetId, "original.mp3");
    expect(stored.ok).toBe(true);
    expect(recorded.some((req) => req.method === "POST" && req.path === "/api/v1/services/audio/tts/SpeechSynthesizer")).toBe(true);
    const usage = engine.usage.recent(10).find((entry) => entry.artifactId === assetId);
    expect(usage).toMatchObject({
      provider: "alibaba",
      model: "qwen-audio-3.1-tts-plus",
      activity: "audio",
      status: "completed",
      costUsd: expect.closeTo(21 * 0.00003, 9),
      warnings: [],
    });
  }, testBudget(30_000));

  it("generates speech via google:gemini-3.8-flash-tts, wraps PCM audio as WAV/MP3 and derives actual audio-token usage", async () => {
    const start = parseTool(await client.callTool({
      name: "generate_audio",
      arguments: {
        book_id: bookId,
        model: "google:gemini-3.8-flash-tts",
        prompt: "Hello twilight harbor",
        options: { voice: "Kore" },
      },
    }));
    await waitForJob(String(start.job_id), testBudget(30_000));
    const assetId = String(start.asset_id);
    const stored = await engine.files.read(assetId, "original.mp3");
    expect(stored.ok).toBe(true);
    const req = recorded.find((entry) => entry.path.endsWith("/models/gemini-3.8-flash-tts:generateContent"));
    expect(req).toBeDefined();
    expect(JSON.parse(req!.body)).toMatchObject({
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } },
      },
    });
    const usage = engine.usage.recent(10).find((entry) => entry.artifactId === assetId);
    expect(usage).toMatchObject({
      provider: "google",
      model: "gemini-3.8-flash-tts",
      activity: "audio",
      status: "completed",
    });
    const actual = extractActual({
      provider: "google",
      method: "POST",
      url: "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.8-flash-tts:generateContent",
      status: 200,
      requestBody: JSON.parse(req!.body),
      responseBody: {
        usageMetadata: {
          promptTokenCount: 12,
          candidatesTokenCount: 450,
          totalTokenCount: 462,
          promptTokensDetails: [{ modality: "TEXT", tokenCount: 12 }],
          candidatesTokensDetails: [{ modality: "AUDIO", tokenCount: 450 }],
        },
      },
      responseHeaders: {},
    });
    expect(actual.usd).toBeCloseTo(0.004056, 9);
    expect(actual.warnings).toEqual([]);
  }, testBudget(30_000));
});
