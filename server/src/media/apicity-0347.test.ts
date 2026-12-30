import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import { FRONTIER, frontier, type CostHints } from "@apicity/cost";
import { FAL_ENDPOINT_REQUEST_SCHEMAS } from "@apicity/fal/zod";
import {
  WaveSpeedMurekaAiMurekaV9p5GenerateBgmRequestSchema,
  WaveSpeedMurekaAiMurekaV9p5GenerateSongRequestSchema,
  WaveSpeedMurekaAiMurekaV9p5PromptToSongRequestSchema,
  WaveSpeedMurekaAiMurekaV9p6GenerateBgmRequestSchema,
  WaveSpeedMurekaAiMurekaV9p6GenerateSongRequestSchema,
} from "@apicity/wavespeed/zod";
import type { Engine } from "videobook-engine";
import { usageModelMeta } from "../apicity-rates.js";
import { createEngineForTest } from "../engine.js";
import { listNotebookActions } from "../notebook-action-catalog.js";
import { runOpenAiImage } from "./adapters/openai.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { configureProviderEndpoints } from "./endpoints.js";
import { frontierCatalogId } from "./frontier.js";
import { listModels } from "./listing.js";
import { modelFamily } from "./model-family.js";
import { OPENAI_IMAGE_MODEL_ENTRIES } from "./openai.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";

const PROMPT = "Slow piano over a rainy harbor";
const LYRICS = "[Verse]\nLanterns over calm water";
const IMAGE = "https://example.test/lantern.png";

const SONG_96 = "wavespeed:mureka-ai/mureka-v9.6/generate-song";
const INSTRUMENTAL_96 = "wavespeed:mureka-ai/mureka-v9.6/generate-bgm";
const SONG_95 = "wavespeed:mureka-ai/mureka-v9.5/generate-song";
const INSTRUMENTAL_95 = "wavespeed:mureka-ai/mureka-v9.5/generate-bgm";
const PROMPT_TO_SONG_95 = "wavespeed:mureka-ai/mureka-v9.5/prompt-to-song";
const FAL_SONG_96 = "fal:mureka/v9.6/generate/song";
const FAL_INSTRUMENTAL_96 = "fal:mureka/v9.6/generate/instrumental";
const FAL_GPT_IMAGE_26_EDITS = ["openai/gpt-image-2.6/sunburst/edit", "openai/gpt-image-2.6/flare/edit"] as const;
const EDIT_STATE_FIELDS = ["return_edit_state", "encrypted_edit_state"] as const;

const FAL_SCHEMAS = FAL_ENDPOINT_REQUEST_SCHEMAS as unknown as Record<string, ZodType | undefined>;

function build(id: string, call: Partial<WireRequestInput> = {}) {
  return buildWireRequest(resolveModel(id), { prompt: PROMPT, ...call });
}

function wire(id: string, call: Partial<WireRequestInput> = {}): Record<string, unknown> {
  const built = build(id, call);
  if (!built.ok) throw new Error(`${id}: ${built.error}`);
  return built.request;
}

function refusal(id: string, call: Partial<WireRequestInput>): string {
  const built = build(id, call);
  return built.ok ? "" : built.error;
}

function option(id: string, name: string) {
  return resolveModel(id).options.find((candidate) => candidate.name === name);
}

async function quote(id: string, call: Partial<WireRequestInput> = {}, hints: CostHints = {}): Promise<number> {
  const result = await estimateGeneration(resolveModel(id), { prompt: PROMPT, ...call }, hints);
  if (!result.ok) throw new Error(`${id}: ${result.error}`);
  expect(result.estimate.warnings, id).toEqual([]);
  return result.estimate.usd;
}

function catalogRank(type: "tts" | "tts-clone" | "music-vocal" | "music-instrumental", id: string): number | undefined {
  return frontier(type).find((row) => frontierCatalogId(row) === id)?.rank;
}

describe("apicity 0.34.7 adoption", () => {
  let restoreFal: () => void;

  beforeAll(() => {
    restoreFal = installFalDynamicEstimator(null);
  });

  afterAll(() => {
    restoreFal();
  });

  describe("OpenAI image edits", () => {
    let server: Server;
    let baseURL: string;
    let root: string;
    let engine: Engine;
    let forms: FormData[];
    let output: string;
    let savedKey: string | undefined;
    let restoreEndpoints: () => void;

    beforeAll(async () => {
      output = (await picture("#ffffff")).toString("base64");
      server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          void new Response(Buffer.concat(chunks), { headers: { "content-type": request.headers["content-type"] ?? "" } })
            .formData()
            .then((form) => {
              forms.push(form);
              response.writeHead(200, { "content-type": "application/json" });
              response.end(JSON.stringify({ created: 1_798_600_000, data: [{ b64_json: output }] }));
            })
            .catch((error: unknown) => {
              response.writeHead(400, { "content-type": "application/json" });
              response.end(JSON.stringify({ error: { message: String(error) } }));
            });
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    beforeEach(async () => {
      forms = [];
      savedKey = process.env.OPENAI_API_KEY;
      process.env.OPENAI_API_KEY = "offline-openai-key";
      restoreEndpoints = configureProviderEndpoints({ openaiBaseURL: baseURL });
      root = await mkdtemp(join(tmpdir(), "videobook-0347-"));
      engine = createEngineForTest(root);
      await engine.ready;
    });

    afterEach(async () => {
      restoreEndpoints();
      if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = savedKey;
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    });

    function picture(background: string): Promise<Buffer> {
      return sharp({ create: { width: 8, height: 8, channels: 3, background } }).png().toBuffer();
    }

    async function storePicture(filename: string, background: string): Promise<{ ref: string; bytes: Buffer }> {
      const created = await engine.artifacts.create({ kind: "image", label: filename });
      if (!created.ok) throw new Error(created.error.message);
      const bytes = await picture(background);
      const written = await engine.files.write(created.value.artifactId, filename, bytes);
      if (!written.ok) throw new Error(written.error.message);
      return { ref: `asset://${created.value.artifactId}/${filename}`, bytes };
    }

    async function partBytes(form: FormData, name: string): Promise<Buffer[]> {
      return Promise.all(form.getAll(name).map(async (part) => {
        if (typeof part === "string") throw new Error(`${name} is a text field`);
        return Buffer.from(await part.arrayBuffer());
      }));
    }

    it("covers all five OpenAI image models", () => {
      expect(OPENAI_IMAGE_MODEL_ENTRIES.map((entry) => entry.id)).toEqual([
        "openai:gpt-image-2.6-sunburst",
        "openai:gpt-image-2.6-flare",
        "openai:gpt-image-2.5-sunburst",
        "openai:gpt-image-2.5-flare",
        "openai:gpt-image-2",
      ]);
    });

    it.each(OPENAI_IMAGE_MODEL_ENTRIES.map((entry) => entry.id))("%s sends two pictures as two image[] parts in request order and the mask as its own field", async (id) => {
      const first = await storePicture("first.png", "#ff0000");
      const second = await storePicture("second.png", "#00ff00");
      const mask = await storePicture("mask.png", "#0000ff");
      const request = wire(id, { refUrls: { image: [second.ref, first.ref] }, options: { mask: mask.ref } });
      const { apiId } = resolveModel(id);
      const result = await runOpenAiImage(engine, apiId, request);
      expect(result.outputs).toHaveLength(1);
      expect(forms).toHaveLength(1);
      const form = forms[0]!;
      expect(await partBytes(form, "image[]")).toEqual([second.bytes, first.bytes]);
      expect(form.has("image")).toBe(false);
      expect(await partBytes(form, "mask")).toEqual([mask.bytes]);
      expect(form.get("model")).toBe(apiId);
      expect(form.get("prompt")).toBe(PROMPT);
      expect(form.has("encrypted_edit_state")).toBe(false);
    });
  });

  describe("fal GPT Image 2.6 edit state", () => {
    it.each(FAL_GPT_IMAGE_26_EDITS)("%s offers and sends neither edit-state field", (apiId) => {
      const id = `fal:${apiId}`;
      const published = FAL_SCHEMAS[apiId]!.safeParse({ prompt: PROMPT, image_urls: [IMAGE], encrypted_edit_state: "state" });
      expect(published.data).toMatchObject({ return_edit_state: false, encrypted_edit_state: "state" });
      const request = wire(id, { refUrls: { image: [IMAGE] } });
      for (const field of EDIT_STATE_FIELDS) {
        expect(option(id, field), field).toBeUndefined();
        expect(request, field).not.toHaveProperty(field);
      }
      expect(refusal(id, { refUrls: { image: [IMAGE] }, options: { return_edit_state: true } })).toMatch(/not an option/u);
      expect(refusal(id, { refUrls: { image: [IMAGE] }, options: { encrypted_edit_state: "state" } })).toMatch(/not an option/u);
    });
  });

  describe("WaveSpeed Mureka V9.5 duration", () => {
    it.each([
      [INSTRUMENTAL_95, WaveSpeedMurekaAiMurekaV9p5GenerateBgmRequestSchema, 0.225],
      [SONG_95, WaveSpeedMurekaAiMurekaV9p5GenerateSongRequestSchema, 0.225],
      [PROMPT_TO_SONG_95, WaveSpeedMurekaAiMurekaV9p5PromptToSongRequestSchema, 0.75],
    ] as const)("%s takes an optional 120-300 s duration without moving its price", async (id, schema, usd) => {
      expect(option(id, "duration")).toMatchObject({ valueType: "integer", required: false, minimum: 120, maximum: 300 });
      expect(wire(id)).not.toHaveProperty("duration");
      expect(await quote(id)).toBeCloseTo(usd, 9);
      for (const duration of [120, 300]) {
        const request = wire(id, { options: { duration } });
        expect(request).toMatchObject({ duration });
        expect(schema.safeParse(request).success).toBe(true);
        expect(await quote(id, { options: { duration } }), String(duration)).toBeCloseTo(usd, 9);
      }
      for (const duration of [119, 301, 150.5]) {
        expect(refusal(id, { options: { duration } }), String(duration)).toMatch(/^Duration: /u);
      }
    });

    it.each([
      [SONG_95, "reference_id", "reference_id, vocal_id or melody_id"],
      [SONG_95, "vocal_id", "reference_id, vocal_id or melody_id"],
      [SONG_95, "melody_id", "reference_id, vocal_id or melody_id"],
      [PROMPT_TO_SONG_95, "reference_id", "reference_id or vocal_id"],
      [PROMPT_TO_SONG_95, "vocal_id", "reference_id or vocal_id"],
    ] as const)("%s refuses duration together with %s before anything is sent", async (id, fileId, named) => {
      expect(wire(id, { options: { [fileId]: "file-1" } })).toMatchObject({ [fileId]: "file-1" });
      const call = { options: { duration: 180, [fileId]: "file-1" } };
      expect(refusal(id, call)).toBe(`Duration: Duration cannot be combined with ${named}.`);
      expect(await estimateGeneration(resolveModel(id), { prompt: PROMPT, ...call }, {})).toMatchObject({ ok: false });
    });
  });

  describe("speech boards", () => {
    it("reads the 2026-12-29 boards, moves the served models down one place and has no route for Qwen-Audio-4-TTS", () => {
      for (const type of ["tts", "tts-clone"] as const) {
        expect(FRONTIER[type].capturedOn, type).toBe("2026-12-29");
        expect(FRONTIER[type].entries[0], type).toMatchObject({ rank: 1, model: "Qwen-Audio-4-TTS", endpoints: [] });
        expect(frontier(type).some((row) => row.rank === 1), type).toBe(false);
      }
      expect(FRONTIER.tts.entries.some((entry) => entry.model.startsWith("Lightning V3.1 Pro"))).toBe(false);
      expect(catalogRank("tts", "fal:alibaba/qwen-audio-3.1-tts/plus")).toBe(2);
      expect(catalogRank("tts", "fal:elevenlabs/tts/eleven-v4-turbo")).toBe(5);
      expect(catalogRank("tts", "fal:elevenlabs/tts/eleven-v4")).toBe(6);
    });
  });

  describe("Mureka V9.6 on WaveSpeed", () => {
    it.each([
      [SONG_96, "Mureka V9.6 Song (WaveSpeed)"],
      [INSTRUMENTAL_96, "Mureka V9.6 Instrumental (WaveSpeed)"],
    ] as const)("lists %s as a music model without media inputs", (id, title) => {
      const model = resolveModel(id);
      expect(model).toMatchObject({ title, media: "audio", slots: [], entry: { operations: ["music"] } });
      expect(listModels().some((listed) => listed.id === id)).toBe(true);
      expect(listNotebookActions().some((action) => action.model === id)).toBe(true);
    });

    it("ranks the song #1 on vocal music and the instrumental #3 on instrumental music", () => {
      expect(catalogRank("music-vocal", SONG_96)).toBe(1);
      expect(catalogRank("music-instrumental", INSTRUMENTAL_96)).toBe(3);
    });

    it("shares the instrumental's family with fal and keeps the song apart, whose text is sung here and is the style there", () => {
      const familyId = (id: string) => modelFamily(resolveModel(id)).family.id;
      expect(familyId(INSTRUMENTAL_96)).toBe("audio:mureka-v9-6-instrumental");
      expect(familyId(FAL_INSTRUMENTAL_96)).toBe(familyId(INSTRUMENTAL_96));
      expect(familyId(SONG_96)).toBe("audio:mureka-v9-6-song");
      expect(familyId(FAL_SONG_96)).toBe("audio:mureka-v9-6");
      expect(resolveModel(SONG_96).promptField).toBe("lyrics");
      expect(resolveModel(FAL_SONG_96).promptField).toBe("prompt");
    });

    it("sings the text of the cell as lyrics and takes the style as an option", () => {
      const plain = wire(SONG_96, { prompt: LYRICS });
      expect(plain).toEqual({ lyrics: LYRICS });
      const styled = wire(SONG_96, {
        prompt: LYRICS,
        options: { prompt: "warm folk", duration: 180, gender: "female", output_format: "flac" },
      });
      expect(styled).toEqual({ lyrics: LYRICS, prompt: "warm folk", duration: 180, gender: "female", output_format: "flac" });
      expect(WaveSpeedMurekaAiMurekaV9p6GenerateSongRequestSchema.safeParse(styled).success).toBe(true);
      expect(option(SONG_96, "gender")).toMatchObject({ enumValues: ["female", "male"] });
      expect(refusal(SONG_96, { prompt: " " })).toMatch(/requires a prompt/u);
      expect(wire(SONG_96, { prompt: "x".repeat(5_000) })).toHaveProperty("lyrics");
      expect(refusal(SONG_96, { prompt: "x".repeat(5_001) })).toMatch(/^Lyrics: /u);
      expect(refusal(SONG_96, { options: { prompt: "x".repeat(1_025) } })).toMatch(/^Prompt: /u);
    });

    it.each(["reference_id", "vocal_id", "melody_id"] as const)("shows the package's refusal of duration together with %s", (fileId) => {
      expect(wire(SONG_96, { options: { [fileId]: "file-1" } })).toMatchObject({ [fileId]: "file-1" });
      expect(refusal(SONG_96, { options: { duration: 180, [fileId]: "file-1" } }))
        .toBe("Duration: duration cannot be combined with reference_id, vocal_id or melody_id.");
    });

    it("wires the instrumental from a prompt of up to 1,024 characters", () => {
      expect(wire(INSTRUMENTAL_96)).toEqual({ prompt: PROMPT });
      const timed = wire(INSTRUMENTAL_96, { options: { duration: 240, output_format: "wav" } });
      expect(timed).toEqual({ prompt: PROMPT, duration: 240, output_format: "wav" });
      expect(WaveSpeedMurekaAiMurekaV9p6GenerateBgmRequestSchema.safeParse(timed).success).toBe(true);
      expect(refusal(INSTRUMENTAL_96, { prompt: "" })).toMatch(/requires a prompt/u);
      expect(wire(INSTRUMENTAL_96, { prompt: "x".repeat(1_024) })).toHaveProperty("prompt");
      expect(refusal(INSTRUMENTAL_96, { prompt: "x".repeat(1_025) })).toMatch(/^Prompt: /u);
    });

    it.each([SONG_96, INSTRUMENTAL_96])("%s bounds duration, offers three formats and costs 0.225 USD at any length", async (id) => {
      expect(option(id, "duration")).toMatchObject({ valueType: "integer", required: false, minimum: 120, maximum: 300 });
      expect(option(id, "output_format")).toMatchObject({ enumValues: ["mp3", "wav", "flac"] });
      for (const duration of [119, 301]) {
        expect(refusal(id, { options: { duration } }), String(duration)).toMatch(/^Duration: /u);
      }
      for (const options of [{}, { duration: 120 }, { duration: 300, output_format: "wav" }]) {
        expect(await quote(id, { options })).toBeCloseTo(0.225, 9);
      }
      expect(usageModelMeta("wavespeed", id.slice("wavespeed:".length)).rate).toMatchObject({ kind: "perUnit", unit: "generations", minUsd: 0.225, maxUsd: 0.225 });
    });

    it("keeps fal's price for the same two models at 0.15 USD", async () => {
      expect(await quote(FAL_SONG_96, { options: { lyrics: LYRICS } })).toBeCloseTo(0.15, 9);
      expect(await quote(FAL_INSTRUMENTAL_96)).toBeCloseTo(0.15, 9);
    });
  });
});
