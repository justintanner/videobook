import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/client";
import { computeEstimate, type CostHints } from "@apicity/cost";
import { MACHGEN_IMAGE_MODELS, MACHGEN_VIDEO_GRIDS, MACHGEN_VIDEO_MODEL_TASK_TYPES, MachGenGenerateRequestSchema } from "@apicity/machgen";
import type { Engine } from "videobook-engine";
import { createTestClient } from "../test-client.js";
import { createEngineForTest } from "../engine.js";
import { pauseBookQueueForTests, resumeBookQueueForTests, waitForJob } from "../queue.js";
import { probeVideo, runFfmpeg } from "../ffmpeg.js";
import { prepareNotebookGeneration } from "../jobs/run-notebook.js";
import { resolvedInitialGenerationPrompt, seedInitialGenerationPrompt } from "../notebook-initial-generation-prompt.js";
import { pollPendingProviderTasks } from "../tools/reconcile-project-work.js";
import { readProviderTaskStatus } from "../provider-task-status.js";
import { MODEL_ENTRIES } from "./catalog.js";
import { resolveModel } from "./descriptor.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";
import { estimateGeneration } from "./cost.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { configureProviderEndpoints } from "./endpoints.js";
import { adapterFor } from "./adapters/index.js";
import { resetMachGenUpscaleQuotesForTests } from "./adapters/machgen.js";
import { sourcedGenerationInput } from "./generation-source.js";
import { MACHGEN_ADAPTER_MODELS, MACHGEN_GEMINI_UPSCALE, MACHGEN_IMAGE_SPECS, MACHGEN_MODELS, MACHGEN_RECAST, MACHGEN_SPEECH_MODELS, MACHGEN_TOPAZ_MODELS, machgenTaskUrl } from "./machgen.js";
import { previewGeneration } from "./preview.js";
import type { Operation } from "./types.js";
import { testBudget } from "../test-budget.js";
import { contentHash } from "../upload.js";

const FRAME = "https://example.test/first.png";
const LAST = "https://example.test/last.png";
const CLIP = "https://example.test/clip.mp4";
const SONG = "https://example.test/song.mp3";
const UPSCALE = "machgen:MiniMax-H3/upscale";
const SHARPEN = "machgen:MiniMax-H3/sharpen";

const OPERATION_BY_TASK: Record<string, Operation> = {
  T2V: "text_to_video",
  I2V: "image_to_video",
  R2V: "reference_to_video",
};

const HIDDEN = ["Vidu-Q3", "Vidu-Q3-Pro", "Vidu-Q3-Pro-Fast", "Vidu-Q3-Turbo", "Vidu-Q4-Preview", "Wan2.2-A14B"];
const DEFERRED_IMAGE_MODELS = ["Muse-Image-2.0"] as const;
const DEFERRED_VIDEO_MODELS = ["Kling-v4.5-preview"] as const;
const TOKEN_BILLED_IMAGE_MODELS: ReadonlySet<string> = new Set(["MAI-Image-2.7", "MAI-Image-2.7-Flash"]);

function request(id: string, call: WireRequestInput): Record<string, unknown> {
  const built = buildWireRequest(resolveModel(id), call);
  if (!built.ok) throw new Error(built.error);
  return built.request;
}

function options(id: string): Record<string, { enumValues: Array<string | number>; minimum?: number; maximum?: number; defaultValue?: unknown; valueType: string }> {
  return Object.fromEntries(resolveModel(id).options.map((option) => [option.name, option]));
}

function images(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `https://example.test/source-${index + 1}.png`);
}

describe("MachGen catalog", () => {
  it("catalogs every MachGen generation model apicity publishes and hides the ones MachGen keeps out of its picker", () => {
    const published: Record<string, readonly string[]> = MACHGEN_VIDEO_MODEL_TASK_TYPES;
    expect(Object.keys(published).filter((apiId) => !(apiId in MACHGEN_MODELS)).sort()).toEqual([
      ...DEFERRED_VIDEO_MODELS, "Topaz-Video-Generative", "Topaz-Video-Generative-Fast", "Topaz-Video-Precision", "Topaz-Video-Precision-Animation",
    ]);
    for (const apiId of Object.keys(MACHGEN_MODELS)) {
      const tasks = (published[apiId] ?? []).filter((task) => task !== "UPSCALE" && task !== "SHARPEN" && task !== "RECAST");
      const model = resolveModel(`machgen:${apiId}`);
      expect(model).toMatchObject({ provider: "machgen", apiId, media: "video" });
      expect(model.title).toMatch(/\(MachGen\)$/u);
      expect(model.entry.hidden ?? false, apiId).toBe(HIDDEN.includes(apiId));
      expect(model.entry.operations).toEqual(tasks.map((task) => OPERATION_BY_TASK[task]));
      expect(MACHGEN_MODELS[apiId]!.taskTypes).toEqual(tasks);
      for (const task of tasks) expect(MACHGEN_VIDEO_GRIDS[apiId]?.[task as "T2V" | "I2V" | "R2V"], `${apiId} ${task}`).toBeDefined();
    }
    const adoptedImageModels = MACHGEN_IMAGE_MODELS.filter((apiId) => !(DEFERRED_IMAGE_MODELS as readonly string[]).includes(apiId));
    expect(MACHGEN_IMAGE_MODELS.filter((apiId) => !adoptedImageModels.includes(apiId)).sort()).toEqual([...DEFERRED_IMAGE_MODELS].sort());
    expect(MODEL_ENTRIES.filter((entry) => entry.id.startsWith("machgen:")).map((entry) => entry.id.slice("machgen:".length)).sort())
      .toEqual([...Object.keys(MACHGEN_MODELS), ...MACHGEN_ADAPTER_MODELS, ...adoptedImageModels, ...MACHGEN_SPEECH_MODELS, ...MACHGEN_TOPAZ_MODELS, MACHGEN_GEMINI_UPSCALE, MACHGEN_RECAST, "MiniMax-H3/upscale", "MiniMax-H3/sharpen"].sort());
  });

  it("takes the frame and reference inputs each model's MachGen grids accept", () => {
    const caps = { image: "images", video: "videos", audio: "audios" } as const;
    for (const [apiId, spec] of Object.entries(MACHGEN_MODELS)) {
      const model = resolveModel(`machgen:${apiId}`);
      const grids = MACHGEN_VIDEO_GRIDS[apiId]!;
      const roles = model.slots.map((slot) => slot.role);
      expect(roles.includes("first_frame"), apiId).toBe(grids.I2V !== undefined);
      expect(roles.includes("last_frame"), apiId).toBe(grids.I2V?.endFrame === true);
      if (grids.I2V?.loneEndFrame) expect(model.modes.find((mode) => mode.id === "i2v")?.requireAny).toEqual(["first_frame", "last_frame"]);
      expect(model.modes.find((mode) => mode.id === "r2v")?.roles ?? [], apiId).toEqual(spec.references);
      for (const kind of spec.references) {
        const cap = grids.R2V?.references?.[caps[kind]];
        expect(model.slots.find((slot) => slot.role === kind)?.max, `${apiId} ${kind}`).toBe(cap ?? (kind === "image" ? 9 : 3));
      }
    }
  });

  it("lets Seedance 2.5 edit or extend its reference video and keeps the option off models that only reference", () => {
    expect(options("machgen:Seedance-2.5").reference_video_operation?.enumValues).toEqual(["reference", "edit", "extend"]);
    expect(options("machgen:MiniMax-H3").reference_video_operation).toBeUndefined();
    expect(request("machgen:Seedance-2.5", {
      prompt: "keep going down the street",
      refUrls: { video: [CLIP] },
      options: { reference_video_operation: "extend", duration: 8 },
      mode: "r2v",
    })).toMatchObject({ task_type: "R2V", src_video_urls: [CLIP], reference_video_operation: "extend" });
    expect(request("machgen:Seedance-2.5", {
      prompt: "a red boat",
      refUrls: { image: ["https://example.test/a.png"] },
      options: { reference_video_operation: "extend" },
      mode: "r2v",
    })).not.toHaveProperty("reference_video_operation");
  });

  it("offers each model's resolutions, durations and defaults as options", () => {
    expect(options("machgen:MiniMax-H3")).toMatchObject({
      resolution: { enumValues: ["480p", "768p", "1440p"], defaultValue: "1440p" },
      duration: { minimum: 1, maximum: 30, defaultValue: 12 },
      aspect_ratio: { enumValues: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], defaultValue: "9:16" },
      generate_audio: { valueType: "boolean", defaultValue: true },
      seed: { valueType: "integer" },
    });
    expect(options("machgen:MiniMax-H3-Turbo")).toMatchObject({
      resolution: { enumValues: ["480p", "768p"], defaultValue: "768p" },
      duration: { minimum: 1, maximum: 15, defaultValue: 12 },
    });
    expect(options("machgen:Seedance-2.5").aspect_ratio).toMatchObject({ defaultValue: "9:16" });
    expect(options("machgen:Seedance-2.5").seed).toBeUndefined();
    expect(options("machgen:Seedance-2.0").resolution).toMatchObject({ enumValues: ["480p", "720p", "1080p", "2160p"] });
    expect(options("machgen:Seedance-2.0-Mini").resolution).toMatchObject({ enumValues: ["480p", "720p"], defaultValue: "720p" });
    expect(Object.keys(options("machgen:Alibaba-Wan-3.0")).sort()).toEqual(["duration", "resolution", "seed"]);
    expect(options("machgen:HappyHorse-1.1")).toMatchObject({ resolution: { enumValues: ["720p", "1080p"] }, duration: { minimum: 3, maximum: 15 } });
    expect(Object.keys(options("machgen:Grok-Imagine-Video-1.5")).sort()).toEqual(["duration", "resolution"]);
    expect(resolveModel("machgen:Grok-Imagine-Video-1.5").slots).toEqual([expect.objectContaining({ role: "first_frame", min: 1, max: 1 })]);
    expect(options("machgen:LTX-2.3-Pro")).toMatchObject({
      duration: { enumValues: [6, 8, 10], defaultValue: 10 },
      resolution: { enumValues: ["1080p", "1440p", "2160p"], defaultValue: "2160p" },
      aspect_ratio: { enumValues: ["16:9"], defaultValue: "16:9" },
    });
    expect(options("machgen:Veo-3.1")).toMatchObject({
      duration: { enumValues: [4, 6, 8], defaultValue: 8 },
      aspect_ratio: { enumValues: ["16:9", "9:16"], defaultValue: "9:16" },
    });
    expect(Object.keys(options("machgen:Veo-3.1")).sort()).toEqual(["aspect_ratio", "duration", "resolution", "seed"]);
    expect(options("machgen:Wan2.2-A14B")).toMatchObject({ duration: { enumValues: [5], defaultValue: 5 }, resolution: { enumValues: ["480p", "720p"] } });
    expect(Object.keys(options("machgen:Kling-v3")).sort()).toEqual(["aspect_ratio", "duration", "generate_audio", "resolution"]);
    expect(Object.keys(options("machgen:Kling-o3")).sort()).toEqual(["aspect_ratio", "duration", "generate_audio", "multi_prompt", "resolution", "shot_durations", "shot_type"]);
    expect(options("machgen:Kling-o3").shot_type).toMatchObject({ enumValues: ["intelligence", "customize"] });
    expect(options("machgen:Vidu-Q4-Preview").aspect_ratio).toMatchObject({ enumValues: ["16:9", "9:16", "1:1", "4:3", "3:4"] });
    expect(options("machgen:Pixverse-C1").resolution).toMatchObject({ enumValues: ["360p", "540p", "720p", "1080p"] });
    expect(Object.keys(options("machgen:Grok-Imagine-Video")).sort()).toEqual(["aspect_ratio", "duration", "resolution"]);
    expect(Object.keys(options(UPSCALE))).toEqual([]);
    expect(resolveModel(UPSCALE).slots).toEqual([expect.objectContaining({ role: "video", min: 1, max: 1 })]);
  });

  it("builds a request MachGen's schema accepts and prices for every offered combination the input guards let through", () => {
    const refused: Record<string, number> = {};
    const failures: string[] = [];
    let accepted = 0;
    for (const apiId of Object.keys(MACHGEN_MODELS)) {
      const model = resolveModel(`machgen:${apiId}`);
      const settings = options(`machgen:${apiId}`);
      for (const variant of sweepVariants(apiId)) {
        for (const resolution of settings.resolution!.enumValues) {
          for (const aspect of settings.aspect_ratio?.enumValues ?? [undefined]) {
            for (const duration of MACHGEN_MODELS[apiId]!.durations) {
              for (const audio of settings.generate_audio ? [true, false] : [undefined]) {
                const value = {
                  prompt: "a red boat drifts",
                  ...variant.fields,
                  resolution,
                  duration,
                  ...(aspect === undefined ? {} : { aspect_ratio: aspect }),
                  ...(audio === undefined ? {} : { generate_audio: audio }),
                };
                const input = model.wire.input.safeParse(value);
                if (!input.success) {
                  refused[apiId] = (refused[apiId] ?? 0) + 1;
                  continue;
                }
                const parsed = MachGenGenerateRequestSchema.safeParse(model.wire.wrap(input.data as Record<string, unknown>));
                if (!parsed.success) {
                  failures.push(`${apiId} ${JSON.stringify(value)}: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
                  continue;
                }
                accepted += 1;
                if (duration === -1) continue;
                const estimate = computeEstimate({ provider: "machgen", payload: parsed.data as Record<string, unknown>, costHints: variant.hints });
                if (!(estimate.usd > 0) || estimate.warnings.length > 0) failures.push(`${apiId} ${JSON.stringify(value)} priced ${estimate.usd}: ${estimate.warnings.join("; ")}`);
              }
            }
          }
        }
      }
    }
    expect(failures).toEqual([]);
    expect(accepted).toBe(52_382);
    expect(refused).toEqual(EXPECTED_REFUSALS);
  });

  it.each([
    ["machgen:MiniMax-H3", { prompt: "a red boat" }, {
      model: "MiniMax-H3", task_type: "T2V", prompt: "a red boat",
      video_config: { height: 1440, duration_secs: 12, aspect_ratio: "9:16", audio: true },
    }],
    ["machgen:MiniMax-H3", { prompt: "end on the cat", refUrls: { last_frame: [LAST] }, options: { resolution: "480p", seed: 7 } }, {
      task_type: "I2V", seed: 7, src_image_urls: [LAST], keyframe_indices: [-1],
      video_config: { height: 480, duration_secs: 12, aspect_ratio: "9:16", audio: true },
    }],
    ["machgen:Seedance-2.5", { prompt: "the cat turns", refUrls: { first_frame: [FRAME], last_frame: [LAST] }, options: { aspect_ratio: "16:9", generate_audio: false } }, {
      model: "Seedance-2.5", task_type: "I2V", src_image_urls: [FRAME, LAST],
      video_config: { height: 2160, duration_secs: 12, aspect_ratio: "adaptive", audio: false },
    }],
    ["machgen:Seedance-2.0", { prompt: "dance", refUrls: { image: [FRAME], video: [CLIP], audio: [SONG] }, options: { duration: -1, resolution: "2160p" } }, {
      task_type: "R2V", src_image_urls: [FRAME], src_video_urls: [CLIP], src_audio_urls: [SONG],
      video_config: { height: 2160, duration_secs: -1, aspect_ratio: "9:16", audio: true },
    }],
    ["machgen:Alibaba-Wan-3.0", { prompt: "a slow pan", options: { duration: 2, resolution: "480p" } }, {
      model: "Alibaba-Wan-3.0", task_type: "T2V",
      video_config: { height: 480, duration_secs: 2, aspect_ratio: "adaptive", fps: 30, audio: true },
    }],
    ["machgen:HappyHorse-1.1", { prompt: "the cat blinks", refUrls: { first_frame: [FRAME] }, options: { resolution: "1080p", duration: 3 } }, {
      task_type: "I2V", src_image_urls: [FRAME], video_config: { height: 1080, duration_secs: 3 },
    }],
    ["machgen:Grok-Imagine-Video-1.5", { refUrls: { first_frame: [FRAME] }, options: { resolution: "480p", duration: 1 } }, {
      model: "Grok-Imagine-Video-1.5", task_type: "I2V", prompt: "", src_image_urls: [FRAME],
      video_config: { height: 480, duration_secs: 1 },
    }],
    ["machgen:MiniMax-H3-Turbo", { prompt: "a fast car", refUrls: { first_frame: [FRAME], last_frame: [LAST] } }, {
      model: "MiniMax-H3-Turbo", task_type: "I2V", src_image_urls: [FRAME, LAST],
      video_config: { height: 768, duration_secs: 12, aspect_ratio: "9:16", audio: true },
    }],
    ["machgen:MiniMax-H3-Turbo", { prompt: "a quick blink", options: { resolution: "480p", duration: 1 } }, {
      model: "MiniMax-H3-Turbo", task_type: "T2V", video_config: { height: 480, duration_secs: 1 },
    }],
    ["machgen:Seedance-2.0-Fast", { prompt: "rally", refUrls: { first_frame: [FRAME] }, options: { aspect_ratio: "16:9" } }, {
      model: "Seedance-2.0-Fast", task_type: "I2V", src_image_urls: [FRAME],
      video_config: { height: 720, duration_secs: 12, aspect_ratio: "16:9", audio: true },
    }],
    ["machgen:LTX-2.3-Pro", { prompt: "a cinematic pan" }, {
      model: "LTX-2.3-Pro", task_type: "T2V", video_config: { height: 2160, duration_secs: 10, aspect_ratio: "16:9", audio: true },
    }],
    ["machgen:Kling-v3", { prompt: "the cat jumps", refUrls: { first_frame: [FRAME], last_frame: [LAST] }, options: { generate_audio: false } }, {
      model: "Kling-v3", task_type: "I2V", src_image_urls: [FRAME, LAST], video_config: { height: 2160, duration_secs: 12, audio: false },
    }],
    ["machgen:Kling-o3", {
      prompt: "a short story",
      refUrls: { image: [FRAME] },
      options: { duration: 9, shot_type: "customize", multi_prompt: ["the cat wakes", "the cat leaves"], shot_durations: [4, 5] },
    }, {
      model: "Kling-o3", task_type: "R2V", src_image_urls: [FRAME],
      video_config: {
        height: 2160, duration_secs: 9, aspect_ratio: "9:16", audio: true,
        shot_type: "customize", multi_prompt: ["the cat wakes", "the cat leaves"], shot_durations: [4, 5],
      },
    }],
    ["machgen:Kling-o3", { prompt: "a short story", options: { shot_type: "intelligence" } }, {
      task_type: "T2V", video_config: { height: 2160, duration_secs: 12, aspect_ratio: "9:16", audio: true, shot_type: "intelligence" },
    }],
    ["machgen:Veo-3.1", { prompt: "a lighthouse at dusk" }, {
      model: "Veo-3.1", task_type: "T2V", video_config: { height: 2160, duration_secs: 8, aspect_ratio: "9:16" },
    }],
    ["machgen:Vidu-Q3-Pro", { prompt: "the fox runs", refUrls: { image: [FRAME] } }, {
      model: "Vidu-Q3-Pro", task_type: "R2V", src_image_urls: [FRAME], video_config: { height: 720, duration_secs: 12, aspect_ratio: "9:16", audio: true },
    }],
    ["machgen:Vidu-Q3-Pro", { prompt: "the fox runs" }, {
      task_type: "T2V", video_config: { height: 1080, duration_secs: 12, aspect_ratio: "9:16", audio: true },
    }],
    ["machgen:Vidu-Q4-Preview", { prompt: "a duet", refUrls: { image: [FRAME], audio: [SONG] } }, {
      model: "Vidu-Q4-Preview", task_type: "R2V", src_image_urls: [FRAME], src_audio_urls: [SONG],
      video_config: { height: 2160, duration_secs: 12, aspect_ratio: "9:16", audio: true },
    }],
    ["machgen:Pixverse-V6", { prompt: "a neon street", refUrls: { first_frame: [FRAME] }, options: { resolution: "360p" } }, {
      model: "Pixverse-V6", task_type: "I2V", src_image_urls: [FRAME], video_config: { height: 360, duration_secs: 12, audio: true },
    }],
    ["machgen:Wan2.2-A14B", { prompt: "a quick draft" }, {
      model: "Wan2.2-A14B", task_type: "T2V", video_config: { height: 720, duration_secs: 5, aspect_ratio: "16:9" },
    }],
  ] as const)("%s builds the documented MachGen request", (id, call, expected) => {
    const built = request(id, call as WireRequestInput);
    expect(built).toMatchObject(expected);
    if (!("keyframe_indices" in expected)) expect(built).not.toHaveProperty("keyframe_indices");
    if (id === "machgen:HappyHorse-1.1" || id === "machgen:Kling-v3" || id === "machgen:Pixverse-V6") {
      expect(built.video_config).not.toHaveProperty("aspect_ratio");
    }
  });

  it.each([
    ["machgen:Seedance-2.5", { prompt: "x", refUrls: { first_frame: [FRAME], image: [LAST] } }, /Reference image urls: cannot be combined with first_frame_url/],
    ["machgen:Seedance-2.5", { prompt: "x", refUrls: { last_frame: [LAST] } }, /last_frame_url requires first_frame_url/],
    ["machgen:MiniMax-H3", { prompt: "x", refUrls: { first_frame: [FRAME], last_frame: [LAST] }, options: { duration: 16 } }, /Duration: a first and last frame allow at most 15 seconds/],
    ["machgen:MiniMax-H3", { prompt: "x", options: { resolution: "1440p", duration: 16 } }, /Duration: 1440p allows at most 15 seconds/],
    ["machgen:MiniMax-H3", { refUrls: { first_frame: [FRAME] } }, /requires a prompt/],
    ["machgen:Seedance-2.5", { prompt: "x", refUrls: { video: [CLIP] }, options: { duration: -1, aspect_ratio: "16:9" } }, /Aspect ratio: -1 duration with a reference video/],
    ["machgen:Seedance-2.0", { prompt: "x", refUrls: { audio: [SONG] } }, /needs at least one reference image or video/],
    ["machgen:Seedance-2.0", {}, /Prompt: Required/],
    ["machgen:Seedance-2.0", { prompt: "x", options: { duration: 16 } }, /Duration:/],
    ["machgen:Alibaba-Wan-3.0", { prompt: "x", options: { aspect_ratio: "16:9" } }, /not an option of machgen:Alibaba-Wan-3.0/],
    ["machgen:HappyHorse-1.1", { prompt: "x", refUrls: { video: [CLIP] } }, /does not accept video refs/],
    ["machgen:Grok-Imagine-Video-1.5", { prompt: "x" }, /requires at least 1 first_frame ref/],
    ["machgen:Vidu-Q3-Pro", { prompt: "x", refUrls: { image: [FRAME] }, options: { resolution: "1080p" } }, /Resolution: Reference to video offers 540p, 720p/],
    ["machgen:Vidu-Q3", { prompt: "x" }, /needs one of: image/],
    ["machgen:Vidu-Q4-Preview", { prompt: "x", refUrls: { audio: [SONG] } }, /needs at least one reference image$/],
    ["machgen:Vidu-Q4-Preview", { refUrls: { image: [FRAME] } }, /Prompt: Required/],
    ["machgen:Kling-o3", { prompt: "x", refUrls: { image: Array.from({ length: 8 }, () => FRAME) } }, /accepts at most 7 image refs/],
    ["machgen:Kling-o3", { prompt: "x", options: { shot_type: "customize" } }, /Multi prompt: Required with shot_type customize/],
    ["machgen:Kling-o3", { prompt: "x", options: { shot_type: "customize", multi_prompt: ["a", "b"], shot_durations: [4] } }, /Shot durations: needs one entry for each of the 2 shots/],
    ["machgen:Kling-o3", { prompt: "x", options: { duration: 12, shot_type: "customize", multi_prompt: ["a", "b"], shot_durations: [4, 5] } }, /Shot durations: add up to 9 seconds; set duration to 9/],
    ["machgen:Kling-o3", { prompt: "x", options: { multi_prompt: ["a"] } }, /Shot type: multi_prompt and shot_durations need shot_type customize/],
    ["machgen:Seedance-2.0-Mini", { prompt: "x", refUrls: { image: Array.from({ length: 9 }, () => FRAME), video: [CLIP, CLIP], audio: [SONG, SONG] } }, /at most 12 references in all/],
    ["machgen:Seedance-2.0-Mini", { refUrls: { first_frame: [FRAME] } }, /requires a prompt/],
    ["machgen:Veo-3.1", { prompt: "x", options: { duration: 5 } }, /Duration:/],
    ["machgen:Veo-3.1", { prompt: "x", options: { generate_audio: false } }, /not an option of machgen:Veo-3.1/],
    ["machgen:MiniMax-H3-Turbo", { prompt: "x", options: { resolution: "1080p" } }, /Resolution:/],
    ["machgen:Seedance-2.5", { prompt: "x", refUrls: { image: images(10) } }, /accepts at most 9 image refs/],
    [UPSCALE, { refUrls: { video: [CLIP] } }, /Video url: connect a video from this book; MachGen re-renders only its own MiniMax-H3 768p videos of 5-15 s/],
    [UPSCALE, { refUrls: { video: [machgenTaskUrl("task-1", 20)] } }, /Video url: the source is 20 s/],
    [SHARPEN, { refUrls: { video: [CLIP] } }, /Video url: connect a video from this book; MachGen sharpens only its own MiniMax-H3 480p or 768p videos of 1-30 s/],
    [SHARPEN, { refUrls: { video: [machgenTaskUrl("task-1", 31)] } }, /Video url: the source is 31 s/],
    [SHARPEN, { refUrls: { video: [machgenTaskUrl("task-1", 5)] }, options: { source_height: 1080 } }, /SHARPEN height=1080/],
  ] as const)("%s rejects a request MachGen would refuse", (id, call, error) => {
    const built = buildWireRequest(resolveModel(id), call as WireRequestInput);
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.error).toMatch(error);
  });

  it.each([
    ["machgen:MiniMax-H3", { prompt: "x", options: { resolution: "768p", duration: 5 } }, {}, 0.2],
    ["machgen:MiniMax-H3", { prompt: "x", options: { resolution: "480p", duration: 20 } }, {}, 0.6125],
    ["machgen:MiniMax-H3", { prompt: "x", refUrls: { video: [CLIP] }, options: { resolution: "768p", duration: 5 } }, { inputDurationSeconds: 4 }, 0.54],
    ["machgen:Seedance-2.5", { prompt: "x", options: { resolution: "720p", duration: 5 } }, {}, 1.1556],
    ["machgen:Seedance-2.5", { prompt: "x", refUrls: { video: [CLIP] }, options: { resolution: "720p", duration: 5 } }, { inputDurationSeconds: 4 }, 1.24416],
    ["machgen:Seedance-2.0", { prompt: "x", options: { resolution: "2160p", duration: 5 } }, {}, 3.888],
    ["machgen:Alibaba-Wan-3.0", { prompt: "x", options: { resolution: "1080p", duration: 10 } }, {}, 1.91],
    ["machgen:HappyHorse-1.1", { prompt: "x", options: { resolution: "1080p", duration: 5 } }, {}, 0.85],
    ["machgen:Grok-Imagine-Video-1.5", { refUrls: { first_frame: [FRAME] }, options: { resolution: "480p", duration: 5 } }, {}, 0.475],
    ["machgen:MiniMax-H3-Turbo", { prompt: "x", options: { resolution: "768p", duration: 10 } }, {}, 0.15],
    ["machgen:MiniMax-H3-Turbo", { prompt: "x", options: { resolution: "480p", duration: 1 } }, {}, 0.015],
    ["machgen:Seedance-2.0-Fast", { prompt: "x", options: { resolution: "720p", duration: 5 } }, {}, 0.6],
    ["machgen:Seedance-2.0-Fast", { prompt: "x", refUrls: { video: [CLIP] }, options: { resolution: "720p", duration: 5 } }, { inputDurationSeconds: 4 }, 0.63],
    ["machgen:Seedance-2.0-Mini", { prompt: "x", options: { resolution: "480p", duration: 5 } }, {}, 0.165],
    ["machgen:LTX-2.3-Pro", { prompt: "x", options: { resolution: "2160p", duration: 10 } }, {}, 1],
    ["machgen:Kling-v3", { prompt: "x", options: { resolution: "1080p", duration: 5 } }, {}, 0.795],
    ["machgen:Kling-v3", { prompt: "x", options: { resolution: "1080p", duration: 5, generate_audio: false } }, {}, 0.53],
    ["machgen:Kling-o3", { prompt: "x", refUrls: { image: [FRAME] }, options: { resolution: "720p", duration: 10 } }, {}, 1.06],
    ["machgen:Veo-3.1", { prompt: "x", options: { resolution: "1080p", duration: 8 } }, {}, 3.768],
    ["machgen:Veo-3.1-Fast", { prompt: "x", options: { resolution: "720p", duration: 4 } }, {}, 0.472],
    ["machgen:Pixverse-V6", { prompt: "x", options: { resolution: "1080p", duration: 5 } }, {}, 0.545],
    ["machgen:Pixverse-C1", { prompt: "x", options: { resolution: "360p", duration: 5, generate_audio: false } }, {}, 0.145],
    ["machgen:HappyHorse-1.0", { prompt: "x", options: { resolution: "1080p", duration: 5 } }, {}, 1.32],
    ["machgen:Grok-Imagine-Video", { prompt: "x", options: { resolution: "720p", duration: 5 } }, {}, 0.415],
    ["machgen:Wan2.2-A14B", { prompt: "x", options: { resolution: "720p" } }, {}, 0.18],
    ["machgen:Vidu-Q3-Turbo", { prompt: "x", options: { resolution: "540p", duration: 10 } }, {}, 0.165],
    ["machgen:Vidu-Q3-Pro", { prompt: "x", options: { resolution: "1080p", duration: 5 } }, {}, 0.71],
    ["machgen:Vidu-Q3", { prompt: "x", refUrls: { image: [FRAME] }, options: { resolution: "720p", duration: 5 } }, {}, 0.355],
    ["machgen:Vidu-Q3-Pro-Fast", { refUrls: { first_frame: [FRAME] }, options: { resolution: "1080p", duration: 5 } }, {}, 0.74],
    ["machgen:Vidu-Q4-Preview", { refUrls: { first_frame: [FRAME] }, options: { resolution: "2160p", duration: 5 } }, {}, 1.95],
    [UPSCALE, { refUrls: { video: [machgenTaskUrl("task-1", 10)] } }, { inputDurationSeconds: 10 }, 1],
    [SHARPEN, { refUrls: { video: [machgenTaskUrl("task-1", 5)] }, options: { source_height: 768 } }, { inputDurationSeconds: 5 }, 0.33],
    [SHARPEN, { refUrls: { video: [machgenTaskUrl("task-1", 4)] }, options: { source_height: 480 } }, { inputDurationSeconds: 4 }, 0.06],
  ] as const)("%s is priced from the @apicity/cost machgen rows", async (id, call, hints, usd) => {
    const result = await estimateGeneration(resolveModel(id), call as WireRequestInput, hints);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.estimate.usd).toBeCloseTo(usd, 6);
    expect(result.estimate.warnings).toEqual([]);
  });

  it("explains a -1 duration estimate MachGen bills by the generated length", async () => {
    const result = await estimateGeneration(resolveModel("machgen:Seedance-2.5"), { prompt: "x", options: { duration: -1 } });
    expect(result.ok && result.estimate).toMatchObject({ usd: 0, warnings: [expect.stringContaining("duration_secs -1")] });
  });

  it("names references in plain words and drops frame mentions", () => {
    const refs = {
      first_frame: ["11111111-1111-4111-8111-111111111111"],
      image: ["22222222-2222-4222-8222-222222222222"],
      audio: ["33333333-3333-4333-8333-333333333333"],
    };
    expect(applyPromptDialect("natural_strip_frames", "Open on @firstframe, then @image1 dances to @audio1", refs))
      .toBe("Open on, then reference image 1 dances to reference audio 1");
  });
});

const EXPECTED_REFUSALS: Record<string, number> = { "MiniMax-H3": 1620, "Seedance-2.5": 48, "Seedance-2.6": 36, "Vidu-Q3-Pro": 128, "Gemini-Omni-1.2-Flash": 64 };

type SweepVariant = { fields: Record<string, unknown>; hints: CostHints };

function sweepVariants(apiId: string): SweepVariant[] {
  const spec = MACHGEN_MODELS[apiId]!;
  const accepts = (kind: "image" | "video" | "audio") => spec.references.includes(kind);
  return [
    ...(spec.taskTypes.includes("T2V") ? [{ fields: {}, hints: {} }] : []),
    ...(spec.taskTypes.includes("I2V") ? [
      { fields: { first_frame_url: FRAME }, hints: {} },
      ...(spec.lastFrame === "none" ? [] : [{ fields: { first_frame_url: FRAME, last_frame_url: LAST }, hints: {} }]),
      ...(spec.lastFrame === "alone" ? [{ fields: { last_frame_url: LAST }, hints: {} }] : []),
    ] : []),
    ...(spec.taskTypes.includes("R2V") ? [
      ...(accepts("image") ? [{ fields: { reference_image_urls: [FRAME] }, hints: {} }] : []),
      ...(accepts("video") ? [{ fields: { reference_video_urls: [CLIP] }, hints: { inputDurationSeconds: 4 } }] : []),
      ...(accepts("audio") ? [{ fields: { reference_image_urls: [FRAME], reference_audio_urls: [SONG] }, hints: {} }] : []),
    ] : []),
  ];
}

describe("MachGen image catalog", () => {
  it("catalogs every MachGen image model for text-to-image and edits of up to 16 GPT Image or 14 Nano Banana images", () => {
    const maxImages: Record<string, number> = {
      "GPT-Image-2": 16, "GPT-Image-2.5-Sunburst": 16, "GPT-Image-2.5-Flare": 16, "GPT-Image-2.6-Sunburst": 16, "GPT-Image-2.6-Flare": 16,
      "Nano-Banana-2": 14, "Nano-Banana-2.1": 14, "Seedream-5.5": 10, "MAI-Image-2.7": 5, "MAI-Image-2.7-Flash": 5,
    };
    expect(MACHGEN_IMAGE_MODELS.filter((apiId) => !(apiId in MACHGEN_IMAGE_SPECS)).sort()).toEqual([...DEFERRED_IMAGE_MODELS].sort());
    for (const apiId of Object.keys(MACHGEN_IMAGE_SPECS)) {
      const model = resolveModel(`machgen:${apiId}`);
      expect(model).toMatchObject({ provider: "machgen", apiId, media: "image", promptField: "prompt", promptRequired: true });
      expect(model.title).toMatch(/\(MachGen\)$/u);
      expect(model.entry.hidden ?? false, apiId).toBe(false);
      expect(model.entry.operations).toEqual(["text_to_image", "edit_image"]);
      expect(model.slots, apiId).toEqual([expect.objectContaining({ role: "image", min: 0, max: maxImages[apiId] })]);
    }
  });

  it("offers MachGen's aspect ratios, resolution tiers, quality and seed per model", () => {
    expect(options("machgen:GPT-Image-2")).toMatchObject({
      aspect_ratio: { enumValues: ["1:1", "16:9", "21:9", "9:16", "4:3", "3:4", "3:2", "2:3"], defaultValue: "9:16" },
      resolution: { enumValues: ["1024p", "1080p", "2048p", "4096p"], defaultValue: "2048p" },
      quality: { enumValues: ["high", "low"], defaultValue: "high" },
    });
    expect(Object.keys(options("machgen:GPT-Image-2.5-Sunburst")).sort()).toEqual(["aspect_ratio", "resolution"]);
    for (const id of ["machgen:GPT-Image-2.6-Sunburst", "machgen:GPT-Image-2.6-Flare"]) {
      expect(options(id)).toMatchObject({
        aspect_ratio: { enumValues: ["1:1", "16:9", "21:9", "9:16", "4:3", "3:4", "3:2", "2:3"], defaultValue: "9:16" },
        resolution: { enumValues: ["1024p", "1080p", "2048p", "4096p"], defaultValue: "2048p" },
        quality: { enumValues: ["low", "medium", "high", "xhigh", "max"], defaultValue: "high" },
      });
    }
    expect(options("machgen:Nano-Banana-2")).toMatchObject({
      aspect_ratio: { enumValues: ["16:9", "21:9", "3:2", "4:3", "1:1", "4:5", "3:4", "2:3", "9:16"], defaultValue: "9:16" },
      resolution: { enumValues: ["1K", "2K", "4K"], defaultValue: "2K" },
      seed: { valueType: "integer", minimum: 0, maximum: 2_147_483_647 },
    });
    expect(Object.keys(options("machgen:Nano-Banana-2.1")).sort()).toEqual(["aspect_ratio", "resolution"]);
  });

  it("builds a request MachGen's schema accepts and prices for every offered image combination", () => {
    const refused: Record<string, number> = {};
    const failures: string[] = [];
    let accepted = 0;
    for (const apiId of Object.keys(MACHGEN_IMAGE_SPECS)) {
      const model = resolveModel(`machgen:${apiId}`);
      const settings = options(`machgen:${apiId}`);
      for (const sources of [[], [FRAME]]) {
        for (const aspect of settings.aspect_ratio!.enumValues) {
          for (const resolution of settings.resolution!.enumValues) {
            for (const quality of settings.quality?.enumValues ?? [undefined]) {
              const value = { prompt: "a red kite", image_urls: sources, aspect_ratio: aspect, resolution, ...(quality === undefined ? {} : { quality }) };
              const input = model.wire.input.safeParse(value);
              if (!input.success) {
                refused[apiId] = (refused[apiId] ?? 0) + 1;
                continue;
              }
              const parsed = MachGenGenerateRequestSchema.safeParse(model.wire.wrap(input.data as Record<string, unknown>));
              if (!parsed.success) {
                failures.push(`${apiId} ${JSON.stringify(value)}: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
                continue;
              }
              accepted += 1;
              const hints: CostHints | undefined = TOKEN_BILLED_IMAGE_MODELS.has(apiId)
                ? { inputTokens: sources.length > 0 ? 600 : 100, imageInputTokens: sources.length > 0 ? 500 : 0, imageOutputTokens: 1000 }
                : undefined;
              const estimate = computeEstimate({
                provider: "machgen",
                payload: parsed.data as Record<string, unknown>,
                ...(hints ? { costHints: hints } : {}),
              });
              if (!(estimate.usd > 0) || estimate.warnings.length > 0) failures.push(`${apiId} ${JSON.stringify(value)} priced ${estimate.usd}: ${estimate.warnings.join("; ")}`);
            }
          }
        }
      }
    }
    expect(failures).toEqual([]);
    expect(accepted).toBe(820);
    expect(refused).toEqual({
      "GPT-Image-2": 40, "GPT-Image-2.5-Sunburst": 20, "GPT-Image-2.5-Flare": 20, "GPT-Image-2.6-Sunburst": 100, "GPT-Image-2.6-Flare": 100,
    });
  });

  it.each([
    ["machgen:GPT-Image-2", { prompt: "a red kite" }, {
      model: "GPT-Image-2", task_type: "T2I", prompt: "a red kite", image_config: { width: 1152, height: 2048 }, optimization_level: "STANDARD",
    }],
    ["machgen:GPT-Image-2", { prompt: "A small red circle.", options: { aspect_ratio: "21:9", resolution: "1024p", quality: "low" } }, {
      model: "GPT-Image-2", task_type: "T2I", prompt: "A small red circle.", image_config: { width: 1280, height: 544 }, optimization_level: "EXPRESS",
    }],
    ["machgen:GPT-Image-2.5-Flare", { prompt: "make it night", refUrls: { image: [FRAME, LAST] }, options: { aspect_ratio: "16:9", resolution: "4096p" } }, {
      model: "GPT-Image-2.5-Flare", task_type: "I2I", prompt: "make it night", image_config: { width: 3840, height: 2160 }, src_image_urls: [FRAME, LAST],
    }],
    ["machgen:GPT-Image-2.6-Sunburst", { prompt: "a red kite" }, {
      model: "GPT-Image-2.6-Sunburst", task_type: "T2I", prompt: "a red kite", image_config: { width: 1152, height: 2048 }, image_output: { quality: "high" },
    }],
    ["machgen:GPT-Image-2.6-Flare", { prompt: "make it night", refUrls: { image: [FRAME] }, options: { aspect_ratio: "16:9", resolution: "1024p", quality: "low" } }, {
      model: "GPT-Image-2.6-Flare", task_type: "I2I", prompt: "make it night", image_config: { width: 1280, height: 720 }, image_output: { quality: "low" }, src_image_urls: [FRAME],
    }],
    ["machgen:Nano-Banana-2", { prompt: "a lighthouse", options: { aspect_ratio: "4:5", resolution: "4K", seed: 7 } }, {
      model: "Nano-Banana-2", task_type: "T2I", prompt: "a lighthouse", image_config: { height: 4096, aspect_ratio: "4:5" }, seed: 7,
    }],
    ["machgen:Nano-Banana-2.1", { prompt: "paint the boat blue", refUrls: { image: [FRAME] } }, {
      model: "Nano-Banana-2.1", task_type: "I2I", prompt: "paint the boat blue", image_config: { height: 2048, aspect_ratio: "9:16" }, src_image_urls: [FRAME],
    }],
    ["machgen:GPT-Image-2.5-Sunburst", { prompt: "one collage", refUrls: { image: images(16) } }, {
      model: "GPT-Image-2.5-Sunburst", task_type: "I2I", prompt: "one collage", image_config: { width: 1152, height: 2048 }, src_image_urls: images(16),
    }],
    ["machgen:Nano-Banana-2", { prompt: "one collage", refUrls: { image: images(14) } }, {
      model: "Nano-Banana-2", task_type: "I2I", prompt: "one collage", image_config: { height: 2048, aspect_ratio: "9:16" }, src_image_urls: images(14),
    }],
  ] as const)("%s builds the documented MachGen image request", (id, call, expected) => {
    expect(request(id, call as WireRequestInput)).toEqual(expected);
  });

  it.each([
    ["machgen:GPT-Image-2", { prompt: "x", options: { aspect_ratio: "1:1", resolution: "4096p" } }, /^Resolution: 1:1 offers 1024p, 2048p$/],
    ["machgen:GPT-Image-2.5-Sunburst", { prompt: "x", options: { aspect_ratio: "3:2", resolution: "1080p" } }, /^Resolution: 3:2 offers 1024p, 2048p$/],
    ["machgen:GPT-Image-2.5-Flare", { prompt: "x", options: { aspect_ratio: "4:5" } }, /^Aspect ratio: Invalid option/],
    ["machgen:GPT-Image-2.5-Flare", { prompt: "x", options: { quality: "low" } }, /not an option of machgen:GPT-Image-2.5-Flare/],
    ["machgen:GPT-Image-2.6-Flare", { prompt: "x", options: { quality: "auto" } }, /^Quality: Invalid option/],
    ["machgen:GPT-Image-2.6-Sunburst", { prompt: "x", options: { aspect_ratio: "4:3", resolution: "4096p" } }, /^Resolution: 4:3 offers 1024p, 2048p$/],
    ["machgen:GPT-Image-2.6-Sunburst", { prompt: "x", refUrls: { image: images(17) } }, /accepts at most 16 image refs/],
    ["machgen:Nano-Banana-2.1", { prompt: "x", options: { seed: 7 } }, /not an option of machgen:Nano-Banana-2.1/],
    ["machgen:Nano-Banana-2.1", { refUrls: { image: [FRAME] } }, /requires a prompt/],
    ["machgen:Nano-Banana-2", { prompt: "x", refUrls: { image: images(15) } }, /accepts at most 14 image refs/],
    ["machgen:GPT-Image-2", { prompt: "x", refUrls: { image: images(17) } }, /accepts at most 16 image refs/],
  ] as const)("%s rejects an image request MachGen would refuse", (id, call, error) => {
    const built = buildWireRequest(resolveModel(id), call as WireRequestInput);
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.error).toMatch(error);
  });

  it.each([
    ["machgen:GPT-Image-2", { prompt: "x" }, 0.1],
    ["machgen:GPT-Image-2", { prompt: "x", options: { aspect_ratio: "21:9", resolution: "1024p", quality: "low" } }, 0.001385],
    ["machgen:GPT-Image-2.5-Sunburst", { prompt: "x", options: { aspect_ratio: "1:1", resolution: "2048p" } }, 0.353],
    ["machgen:GPT-Image-2.5-Flare", { prompt: "x", refUrls: { image: [FRAME] }, options: { aspect_ratio: "16:9", resolution: "4096p" } }, 0.33],
    ["machgen:GPT-Image-2.6-Sunburst", { prompt: "x", options: { aspect_ratio: "16:9", resolution: "1024p", quality: "low" } }, 0.009345],
    ["machgen:GPT-Image-2.6-Flare", { prompt: "x", refUrls: { image: [FRAME] }, options: { aspect_ratio: "9:16", resolution: "1024p", quality: "low" } }, 0.156849],
    ["machgen:Nano-Banana-2", { prompt: "x", options: { resolution: "4K" } }, 0.089],
    ["machgen:Nano-Banana-2.1", { prompt: "x", refUrls: { image: [FRAME] }, options: { resolution: "1K" } }, 0.04],
  ] as const)("%s is priced per image from the @apicity/cost machgen rows", async (id, call, usd) => {
    const result = await estimateGeneration(resolveModel(id), call as WireRequestInput);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.estimate.usd).toBeCloseTo(usd, 6);
    expect(result.estimate.warnings).toEqual([]);
  });
});

type Recorded = { method: string; path: string; authorization: string | undefined; contentType: string | undefined; raw: Buffer; body: string };

function readBody(incoming: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => resolve(Buffer.concat(chunks)));
    incoming.on("error", reject);
  });
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

describe("MachGen provider tasks", () => {
  const TASK_ID = "a7b3c9d1-0000-4000-8000-000000000001";
  const UPSCALE_TASK_ID = "a7b3c9d1-0000-4000-8000-000000000002";
  const ARTIFACT_PATH = "uploads/7f3e2a/source.mp4";
  let fixtures: string;
  let mp4: Buffer;
  let mp3: Buffer;
  let wav: Buffer;
  let png: Buffer;
  let jpeg: Buffer;
  let asset: Buffer;
  let server: Server;
  let baseURL: string;
  let recorded: Recorded[];
  let taskIds: string[];
  let taskStatus: { code: number; body: Record<string, unknown> };
  let billingFailure: boolean;
  let uploadReply: { code: number; body: Record<string, unknown> };
  let quoteReply: { code: number; body: Record<string, unknown> };
  let root: string;
  let engine: Engine;
  let client: Client;
  let restoreEndpoints: () => void;
  let originalKey: string | undefined;

  function route(method: string, path: string, response: ServerResponse): void {
    if (method === "POST" && path === "/api/v0/upload") return sendJson(response, uploadReply.code, uploadReply.body);
    if (method === "POST" && path === "/api/v0/upscale/quote") return sendJson(response, quoteReply.code, quoteReply.body);
    if (method === "POST" && path === "/api/v0/generate") {
      return sendJson(response, 200, { task_id: taskIds.shift() ?? TASK_ID, metadata: { model: "Seedance-2.5", task_type: "I2V" }, task_output: null, moderation: null });
    }
    const billing = method === "GET" ? /^\/api\/v0\/tasks\/([^/]+)\/billing$/u.exec(path.split("?")[0] ?? path) : null;
    if (billing) {
      if (billingFailure) return sendJson(response, 503, { detail: "billing unavailable" });
      const taskId = decodeURIComponent(billing[1] ?? TASK_ID);
      return sendJson(response, 200, {
        task_id: taskId,
        generation_cost_micros: 6_823_440,
        generation_credit_micros: 0,
        net_cost_micros: 6_000_000,
      });
    }
    if (method === "GET" && path.startsWith("/api/v0/tasks/")) return sendJson(response, taskStatus.code, taskStatus.body);
    if (method === "GET" && path.startsWith("/api/v0/assets/")) {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(asset);
      return;
    }
    sendJson(response, 404, { detail: "Not Found" });
  }

  function status(state: string, extra: Record<string, unknown> = {}): { code: number; body: Record<string, unknown> } {
    return { code: 200, body: { task_id: TASK_ID, metadata: { model: "Seedance-2.5" }, task_output: null, status: state, error_msg: null, ...extra } };
  }

  beforeAll(async () => {
    fixtures = await mkdtemp(join(tmpdir(), "videobook-machgen-fixtures-"));
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=c=blue:s=64x64:d=1", "-pix_fmt", "yuv420p", join(fixtures, "clip.mp4")]);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "1", join(fixtures, "audio.wav")]);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-c:a", "libmp3lame", join(fixtures, "speech.mp3")]);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=c=red:s=64x64:d=1", "-frames:v", "1", join(fixtures, "still.png")]);
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=c=red:s=64x64:d=1", "-frames:v", "1", join(fixtures, "still.jpg")]);
    mp4 = await readFile(join(fixtures, "clip.mp4"));
    wav = await readFile(join(fixtures, "audio.wav"));
    mp3 = await readFile(join(fixtures, "speech.mp3"));
    png = await readFile(join(fixtures, "still.png"));
    jpeg = await readFile(join(fixtures, "still.jpg"));
    server = createServer((incoming, response) => {
      void readBody(incoming).then((raw) => {
        const { authorization, "content-type": contentType } = incoming.headers;
        recorded.push({ method: incoming.method ?? "", path: incoming.url ?? "", authorization, contentType, raw, body: raw.toString() });
        route(incoming.method ?? "", incoming.url ?? "", response);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(fixtures, { recursive: true, force: true });
  });

  beforeEach(async () => {
    recorded = [];
    taskIds = [];
    taskStatus = status("RUNNING");
    billingFailure = false;
    uploadReply = { code: 200, body: { artifact_path: ARTIFACT_PATH, duration_secs: 1, fps: 25, frame_count: 25 } };
    quoteReply = { code: 200, body: { cost_micros: 149_000 } };
    resetMachGenUpscaleQuotesForTests();
    asset = mp4;
    root = await mkdtemp(join(tmpdir(), "videobook-machgen-"));
    engine = createEngineForTest(root);
    client = await createTestClient(root);
    await pauseBookQueueForTests(engine.book.get().bookId);
    originalKey = process.env.MACHGEN_API_KEY;
    process.env.MACHGEN_API_KEY = "local-machgen-key";
    restoreEndpoints = configureProviderEndpoints({ machgenBaseURL: baseURL });
  });

  afterEach(async () => {
    restoreEndpoints();
    await client.close();
    if (originalKey === undefined) delete process.env.MACHGEN_API_KEY;
    else process.env.MACHGEN_API_KEY = originalKey;
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  function toolText(result: Awaited<ReturnType<Client["callTool"]>>): string {
    return (result.content as Array<{ text: string }>)[0]!.text;
  }

  async function generated(args: Record<string, unknown>, tool = "generate_video"): Promise<string> {
    const bookId = engine.book.get().bookId;
    const result = await client.callTool({ name: tool, arguments: { book_id: bookId, ...args } });
    expect(result.isError, toolText(result)).toBeFalsy();
    const enqueued = JSON.parse(toolText(result)) as { asset_id: string; job_id: string };
    await resumeBookQueueForTests(bookId);
    await waitForJob(enqueued.job_id, testBudget(30_000));
    return enqueued.asset_id;
  }

  function submitted(): Promise<string> {
    return generated({ model: "machgen:Seedance-2.5", prompt: "the cat blinks", refs: { first_frame: [FRAME] }, options: { resolution: "1080p" } });
  }

  async function completeTasks(output: "video" | "image" | "audio" = "video"): Promise<void> {
    taskStatus = status("COMPLETED", { task_output: { [output]: `${baseURL}/api/v0/assets/${TASK_ID}` } });
    const done = await pollPendingProviderTasks(engine, engine.book.get().bookId);
    expect(done.failed).toEqual([]);
    for (const completed of done.completed) await waitForJob(completed.jobId, testBudget(30_000));
  }

  async function seededVideo(payload: Record<string, unknown> | null): Promise<string> {
    const created = await engine.artifacts.create({ kind: "video", label: "source" });
    if (!created.ok) throw new Error(created.error.message);
    const artifactId = created.value.artifactId;
    const written = await engine.files.write(artifactId, "original.mp4", mp4);
    if (!written.ok) throw new Error(written.error.message);
    if (payload) {
      await engine.metadata.artifacts.write(artifactId, "generation-payload", payload);
      await engine.metadata.artifacts.write(artifactId, "provider-task", { taskId: "seeded-task", taskType: "machgen_media", createdAt: Date.now(), meta: {} });
    }
    return artifactId;
  }

  function h3Payload(height: number, seconds: number): Record<string, unknown> {
    return { model: "MiniMax-H3", task_type: "T2V", prompt: "a red boat", video_config: { height, duration_secs: seconds, aspect_ratio: "9:16", audio: true } };
  }

  it("submits, polls and downloads a MachGen video with the API key", async () => {
    const assetId = await submitted();
    const generate = recorded.find((entry) => entry.path === "/api/v0/generate")!;
    expect(generate.authorization).toBe("Bearer local-machgen-key");
    expect(JSON.parse(generate.body)).toEqual({
      model: "Seedance-2.5",
      task_type: "I2V",
      prompt: "the cat blinks",
      video_config: { height: 1080, duration_secs: 12, aspect_ratio: "adaptive", audio: true },
      src_image_urls: [FRAME],
    });
    const pending = engine.jobs.pending.read(assetId);
    expect(pending.ok && pending.value).toMatchObject({
      taskId: TASK_ID,
      taskType: "machgen_media",
      meta: { model: "machgen:Seedance-2.5", media: "video", machgenModel: "Seedance-2.5" },
    });
    const hints = await engine.metadata.artifacts.read(assetId, "generation-cost-hints");
    expect(hints.ok && hints.value).toEqual({ durationSeconds: 12 });
    expect(engine.usage.recent(10).find((entry) => entry.artifactId === assetId)).toMatchObject({
      provider: "machgen", model: "Seedance-2.5", activity: "video", status: "pending",
      externalId: TASK_ID, basis: "estimated", costUsd: expect.closeTo(6.82344, 6), warnings: [],
    });
    expect(await readProviderTaskStatus(engine, assetId)).toEqual({ provider: "machgen", model: "Seedance-2.5", taskId: TASK_ID });

    const bookId = engine.book.get().bookId;
    const running = await pollPendingProviderTasks(engine, bookId);
    expect(running.pending).toEqual([expect.objectContaining({ assetId, taskType: "machgen_media", state: "running" })]);
    expect(running.completed).toEqual([]);

    taskStatus = status("COMPLETED", { task_output: { video: `${baseURL}/api/v0/assets/${TASK_ID}` } });
    const done = await pollPendingProviderTasks(engine, bookId);
    expect(done.failed).toEqual([]);
    expect(done.completed).toEqual([expect.objectContaining({ assetId, taskType: "machgen_media" })]);
    await waitForJob(done.completed[0]!.jobId, testBudget(30_000));

    const download = recorded.find((entry) => entry.path === `/api/v0/assets/${TASK_ID}`);
    expect(download?.authorization).toBe("Bearer local-machgen-key");
    const manifest = await engine.files.manifest(assetId);
    expect(manifest.ok && manifest.value.files.map((file) => file.name)).toContain("original.mp4");
    expect(engine.jobs.pending.read(assetId)).toMatchObject({ ok: true, value: null });
    expect(engine.usage.recent(10).find((entry) => entry.artifactId === assetId)).toMatchObject({ status: "completed" });
  });

  it("records the MachGen billing receipt as the stated charge", async () => {
    const assetId = await submitted();
    await completeTasks();
    expect(recorded.some((entry) => entry.path === `/api/v0/tasks/${TASK_ID}/billing`)).toBe(true);
    expect(engine.usage.recent(10).find((entry) => entry.artifactId === assetId)).toMatchObject({
      status: "completed",
      basis: "reported",
      actualBasis: "stated",
      costUsd: 6,
      listUsd: expect.closeTo(6.82344, 6),
      estimateUsd: expect.closeTo(6.82344, 6),
    });
  });

  it("leaves the MachGen quote in place when the billing read fails", async () => {
    const assetId = await submitted();
    billingFailure = true;
    await completeTasks();
    const row = engine.usage.recent(10).find((entry) => entry.artifactId === assetId);
    expect(row).toMatchObject({
      status: "completed",
      basis: "estimated",
      costUsd: expect.closeTo(6.82344, 6),
    });
    expect(row?.actualBasis === "stated" || row?.actualBasis === "derived").toBe(false);
    expect(engine.logs.read("machgen-billing-failed")).toHaveLength(1);
  });

  async function storedFile(assetId: string, name: string): Promise<Buffer | null> {
    const read = await engine.files.read(assetId, name);
    return read.ok ? Buffer.from(read.value) : null;
  }

  it("submits, polls and stores a MachGen image as images usage", async () => {
    asset = png;
    const assetId = await generated({
      model: "machgen:GPT-Image-2",
      prompt: "a red kite",
      options: { aspect_ratio: "21:9", resolution: "1024p", quality: "low" },
    }, "generate_image");
    const generate = recorded.find((entry) => entry.path === "/api/v0/generate")!;
    expect(generate.authorization).toBe("Bearer local-machgen-key");
    expect(JSON.parse(generate.body)).toEqual({
      model: "GPT-Image-2",
      task_type: "T2I",
      prompt: "a red kite",
      image_config: { width: 1280, height: 544 },
      optimization_level: "EXPRESS",
    });
    const pending = engine.jobs.pending.read(assetId);
    expect(pending.ok && pending.value).toMatchObject({
      taskId: TASK_ID,
      taskType: "machgen_media",
      meta: { model: "machgen:GPT-Image-2", media: "image", machgenModel: "GPT-Image-2" },
    });
    expect(engine.usage.recent(10).find((entry) => entry.artifactId === assetId)).toMatchObject({
      provider: "machgen", model: "GPT-Image-2", activity: "images", status: "pending",
      externalId: TASK_ID, basis: "estimated", costUsd: expect.closeTo(0.001385, 6), warnings: [],
    });
    expect(await readProviderTaskStatus(engine, assetId)).toEqual({ provider: "machgen", model: "GPT-Image-2", taskId: TASK_ID });

    await completeTasks("image");
    const download = recorded.find((entry) => entry.path === `/api/v0/assets/${TASK_ID}`);
    expect(download?.authorization).toBe("Bearer local-machgen-key");
    expect(await storedFile(assetId, "original.png")).toEqual(png);
    expect(engine.jobs.pending.read(assetId)).toMatchObject({ ok: true, value: null });
    await expect.poll(async () => {
      const original = await engine.metadata.artifacts.read(assetId, "original");
      return original.ok ? original.value : null;
    }, { timeout: testBudget(30_000) }).toMatchObject({ model: "machgen:GPT-Image-2", download_url: `${baseURL}/api/v0/assets/${TASK_ID}`, width: 64, height: 64 });
  });

  it("edits connected images as an I2I task and keeps the JPEG MachGen returns", async () => {
    asset = jpeg;
    const assetId = await generated({ model: "machgen:Nano-Banana-2.1", prompt: "paint the boat blue", refs: { image: [FRAME] } }, "generate_image");
    expect(JSON.parse(recorded.find((entry) => entry.path === "/api/v0/generate")!.body)).toEqual({
      model: "Nano-Banana-2.1",
      task_type: "I2I",
      prompt: "paint the boat blue",
      image_config: { height: 2048, aspect_ratio: "9:16" },
      src_image_urls: [FRAME],
    });
    expect(engine.usage.recent(10).find((entry) => entry.artifactId === assetId)).toMatchObject({
      model: "Nano-Banana-2.1", activity: "images", costUsd: expect.closeTo(0.048, 6), warnings: [],
    });
    await completeTasks("image");
    expect(await storedFile(assetId, "original.jpg")).toEqual(jpeg);
    expect(await storedFile(assetId, "original.png")).toBeNull();
  });

  it("submits, polls and stores MachGen speech as an MP3 with audio usage", async () => {
    asset = mp3;
    const assetId = await generated({ model: "machgen:Eleven-v4", prompt: "Hello there.", options: { stability: 0.4 } }, "generate_audio");
    const generate = recorded.find((entry) => entry.path === "/api/v0/generate")!;
    expect(generate.authorization).toBe("Bearer local-machgen-key");
    expect(JSON.parse(generate.body)).toEqual({
      model: "Eleven-v4",
      task_type: "T2S",
      prompt: "Hello there.",
      audio_config: { voice_id: "JBFqnCBsd6RMkjVDRZzb", stability: 0.4, output_format: "mp3_44100_128" },
    });
    const pending = engine.jobs.pending.read(assetId);
    expect(pending.ok && pending.value).toMatchObject({
      taskId: TASK_ID,
      taskType: "machgen_media",
      meta: { model: "machgen:Eleven-v4", media: "audio", machgenModel: "Eleven-v4" },
    });
    expect(engine.usage.recent(10).find((entry) => entry.artifactId === assetId)).toMatchObject({
      provider: "machgen", model: "Eleven-v4", activity: "audio", status: "pending",
      externalId: TASK_ID, basis: "estimated", costUsd: expect.closeTo(12 * 0.00008, 9), warnings: [],
    });

    await completeTasks("audio");
    const download = recorded.find((entry) => entry.path === `/api/v0/assets/${TASK_ID}`);
    expect(download?.authorization).toBe("Bearer local-machgen-key");
    expect(await storedFile(assetId, "original.mp3")).toEqual(mp3);
    expect(engine.jobs.pending.read(assetId)).toMatchObject({ ok: true, value: null });
    expect(engine.usage.recent(10).find((entry) => entry.artifactId === assetId)).toMatchObject({ status: "completed", activity: "audio" });
  });

  it("speaks a MachGen dialogue from turns and stores the WAV it returns as an MP3", async () => {
    asset = wav;
    const turns = [{ voice_id: "voice-a", text: "Hi" }, { voice_id: "voice-b", text: "Hello" }];
    const assetId = await generated({ model: "machgen:Fish-Drama-3/dialogue", options: { turns } }, "generate_audio");
    expect(JSON.parse(recorded.find((entry) => entry.path === "/api/v0/generate")!.body)).toEqual({
      model: "Fish-Drama-3",
      task_type: "T2D",
      prompt: "",
      audio_config: { turns, output_format: "mp3_44100_128" },
    });
    await completeTasks("audio");
    const stored = await storedFile(assetId, "original.mp3");
    expect(stored?.subarray(0, 4).toString("latin1")).not.toBe("RIFF");
    expect(await storedFile(assetId, "original.wav")).toBeNull();
    const original = await engine.metadata.artifacts.read(assetId, "original");
    expect(original.ok && original.value).toMatchObject({ origin: "generate_audio", duration: expect.any(Number) });
  });

  it("fails a MachGen task the provider reports as failed", async () => {
    const assetId = await submitted();
    taskStatus = status("FAILED", { error_msg: "Request Rejected" });
    const polled = await pollPendingProviderTasks(engine, engine.book.get().bookId);
    expect(polled.failed).toEqual([expect.objectContaining({ assetId, failMsg: "Request Rejected" })]);
    const failure = engine.jobs.failures.read(assetId);
    expect(failure.ok && failure.value?.message).toBe("Request Rejected");
    expect(engine.jobs.pending.read(assetId)).toMatchObject({ ok: true, value: null });
  });

  it("keeps polling through MachGen rate limits but fails a task MachGen no longer knows", async () => {
    const assetId = await submitted();
    const bookId = engine.book.get().bookId;
    taskStatus = { code: 429, body: { detail: "Too Many Requests" } };
    const limited = await pollPendingProviderTasks(engine, bookId);
    expect(limited.failed).toEqual([expect.objectContaining({ assetId, failMsg: "MachGen API error 429: Too Many Requests" })]);
    expect(engine.jobs.pending.read(assetId)).toMatchObject({ ok: true, value: expect.objectContaining({ taskId: TASK_ID }) });
    expect(engine.jobs.failures.read(assetId)).toMatchObject({ ok: true, value: null });

    taskStatus = { code: 404, body: { detail: "Task not found" } };
    await pollPendingProviderTasks(engine, bookId);
    const failure = engine.jobs.failures.read(assetId);
    expect(failure.ok && failure.value?.message).toBe("MachGen API error 404: Task not found");
    expect(engine.jobs.pending.read(assetId)).toMatchObject({ ok: true, value: null });
  });

  it("refuses MachGen generation without MACHGEN_API_KEY and leaves its tasks unpolled", async () => {
    const assetId = await submitted();
    recorded = [];
    delete process.env.MACHGEN_API_KEY;
    const before = engine.artifacts.list().length;
    const refused = await client.callTool({
      name: "generate_video",
      arguments: { book_id: engine.book.get().bookId, model: "machgen:MiniMax-H3", prompt: "a red boat" },
    });
    expect(refused.isError).toBe(true);
    expect(toolText(refused)).toBe("MACHGEN_API_KEY environment variable is not set");
    expect(engine.artifacts.list()).toHaveLength(before);

    const polled = await pollPendingProviderTasks(engine, engine.book.get().bookId);
    expect(polled).toEqual({ pending: [], completed: [], failed: [] });
    expect(recorded).toEqual([]);
    expect(engine.jobs.pending.read(assetId)).toMatchObject({ ok: true, value: expect.objectContaining({ taskId: TASK_ID }) });
  });

  it("re-renders a MachGen MiniMax H3 768p video at 1440p from its task id", async () => {
    const bookId = engine.book.get().bookId;
    taskIds = [TASK_ID, UPSCALE_TASK_ID];
    const sourceId = await generated({ model: "machgen:MiniMax-H3", prompt: "a red boat", options: { resolution: "768p", duration: 10 } });
    await completeTasks();
    await pauseBookQueueForTests(bookId);
    recorded = [];

    const estimate = await client.callTool({
      name: "estimate_cost",
      arguments: { calls: [{ tool_name: "generate_video", input: { book_id: bookId, model: UPSCALE, refs: { video: [sourceId] } } }] },
    });
    expect(estimate.isError, toolText(estimate)).toBeFalsy();
    expect(JSON.parse(toolText(estimate))).toMatchObject({ estimate: { usd: expect.closeTo(1, 6), warnings: [] } });

    const upscaleId = await generated({ model: UPSCALE, refs: { video: [sourceId] } });
    expect(recorded.map((entry) => `${entry.method} ${entry.path}`)).toEqual(["POST /api/v0/generate"]);
    expect(JSON.parse(recorded[0]!.body)).toEqual({
      model: "MiniMax-H3",
      task_type: "UPSCALE",
      prompt: "",
      video_config: { height: 1440, duration_secs: 10 },
      src_task_ids: [TASK_ID],
    });
    const pending = engine.jobs.pending.read(upscaleId);
    expect(pending.ok && pending.value).toMatchObject({
      taskId: UPSCALE_TASK_ID,
      taskType: "machgen_media",
      meta: { model: UPSCALE, machgenModel: "MiniMax-H3", sourceVideoIds: [sourceId] },
    });
    const hints = await engine.metadata.artifacts.read(upscaleId, "generation-cost-hints");
    expect(hints.ok && hints.value).toEqual({ durationSeconds: 10, inputDurationSeconds: 10 });
    expect(engine.usage.recent(10).find((entry) => entry.artifactId === upscaleId)).toMatchObject({
      provider: "machgen", model: "MiniMax-H3", status: "pending", externalId: UPSCALE_TASK_ID, costUsd: expect.closeTo(1, 6), warnings: [],
    });
  });

  it("previews the upscale and sharpen payloads a notebook cell would send", async () => {
    const sourceId = await seededVideo(h3Payload(768, 12));
    const sourced = await sourcedGenerationInput(engine, { model: UPSCALE, refs: { video: [sourceId] } });
    expect(sourced.ok).toBe(true);
    if (!sourced.ok) return;
    const preview = previewGeneration(sourced.input);
    expect(preview.ok && preview.preview.payload).toEqual({
      model: "MiniMax-H3", task_type: "UPSCALE", prompt: "", video_config: { height: 1440, duration_secs: 12 }, src_task_ids: ["seeded-task"],
    });
    const sharpen = await sourcedGenerationInput(engine, { model: SHARPEN, refs: { video: [sourceId] } });
    expect(sharpen.ok).toBe(true);
    if (!sharpen.ok) return;
    const sharpenPreview = previewGeneration(sharpen.input);
    expect(sharpenPreview.ok && sharpenPreview.preview.payload).toEqual({
      model: "MiniMax-H3", task_type: "SHARPEN", prompt: "", video_config: { height: 768, duration_secs: 12 }, src_task_ids: ["seeded-task"],
    });
    const other = { model: "machgen:MiniMax-H3", prompt: "x", refs: { first_frame: [sourceId] } };
    expect(await sourcedGenerationInput(engine, other)).toEqual({ ok: true, input: other });
  });

  it("previews a Topaz upscale with its owned MachGen task and source length", async () => {
    const sourceId = await seededVideo(h3Payload(768, 8));
    await engine.metadata.artifacts.write(sourceId, "original", { duration: 7.2 });
    const input = { model: "machgen:Topaz-Video-Generative", refs: { video: [sourceId] }, options: { resolution: "1440p", engine: "starlight-sharp" } };
    const sourced = await sourcedGenerationInput(engine, input);
    expect(sourced).toEqual({ ok: true, input: { ...input, refs: { video: [machgenTaskUrl("seeded-task", 8)] }, options: { ...input.options, source_seconds: 8 } } });
    if (!sourced.ok) return;
    const preview = previewGeneration(sourced.input);
    expect(preview.ok && preview.preview.payload).toMatchObject({
      model: "Topaz-Video-Generative",
      task_type: "UPSCALE",
      prompt: "",
      video_config: { height: 1440, duration_secs: 8 },
      src_task_ids: ["seeded-task"],
      upscale_config: { engine: "starlight-sharp" },
    });
  });

  it("prepares promptless notebook upscales with replacement audio despite blank, inherited or saved prompts", async () => {
    const bookId = engine.book.get().bookId;
    const sourceId = await seededVideo(h3Payload(768, 1));
    const metadata = await probeVideo(join(fixtures, "clip.mp4"));
    await engine.metadata.artifacts.write(sourceId, "original", metadata);
    const audio = await engine.artifacts.create("audio", "replacement");
    if (!audio.ok) throw new Error(audio.error.message);
    expect((await engine.files.write(audio.value.artifactId, "original.wav", wav)).ok).toBe(true);
    const created = await engine.notebooks.create("Promptless");
    if (!created.ok) throw new Error(created.error.message);
    const source = engine.notebooks.createCell({ type: "video", slot: { row: 0, column: 0 }, outputArtifactId: sourceId });
    const replacement = engine.notebooks.createCell({ type: "audio", slot: { row: 0, column: 1 }, outputArtifactId: audio.value.artifactId });
    const upstream = engine.notebooks.createCell({ type: "prompt", slot: { row: 0, column: 2 }, prompt: "Old upstream instruction @image9" });
    const legacyPrompt = "Motion video @video1. Replacement audio. Match motion, timing. Sync action, timing. Render coherent video.";
    const generation = engine.notebooks.createCell({
      type: "generate_video", slot: { row: 1, column: 0 }, prompt: legacyPrompt,
      model: "machgen:Topaz-Video-Precision", provider: "machgen", operation: "upscale_video", tool: "generate_video",
      inputs: { generationSettings: { resolution: "1080p" }, initialGenerationPrompt: { prompt: legacyPrompt, version: 1 } },
    });
    const document = {
      ...created.value, cells: [source, replacement, upstream, generation], edges: [
        engine.notebooks.createEdge({ source: source.id, target: generation.id, targetInput: "video" }),
        engine.notebooks.createEdge({ source: replacement.id, target: generation.id, targetInput: "replace_audio" }),
        engine.notebooks.createEdge({ source: upstream.id, target: generation.id, targetInput: "prompt" }),
      ],
    };
    expect(seedInitialGenerationPrompt(document, generation.id).cells.find((cell) => cell.id === generation.id)?.prompt).toBe("");
    for (const prompt of ["", legacyPrompt, "My custom edit @image9"]) {
      const cell = { ...generation, prompt };
      const draft = { ...document, cells: document.cells.map((candidate) => candidate.id === cell.id ? cell : candidate) };
      expect(resolvedInitialGenerationPrompt(draft, cell)).toBe("");
      const prepared = await prepareNotebookGeneration(engine, draft, cell, bookId);
      expect(prepared.input).not.toHaveProperty("prompt");
      expect(prepared.input).toMatchObject({ refs: { video: [sourceId] }, replace_audio_with: audio.value.artifactId });
      expect(prepared.mentions.unresolved).toEqual([]);
      if (prompt.startsWith("My custom")) {
        expect(seedInitialGenerationPrompt(draft, cell.id)).toBe(draft);
        const switched = { ...cell, provider: "fal", model: "fal:minimax/h3-max/reframe-video", operation: "edit_video" };
        expect(resolvedInitialGenerationPrompt(draft, switched)).toBe(prompt);
      }
    }
    expect((await engine.notebooks.write(document)).ok).toBe(true);
    const preview = await client.callTool({ name: "preview_notebook_generation", arguments: { book_id: bookId, notebook_id: document.id, cell_id: generation.id } });
    expect(preview.isError, toolText(preview)).toBeFalsy();
    expect(JSON.parse(toolText(preview)).payload).toMatchObject({
      model: "Topaz-Video-Precision", task_type: "UPSCALE", prompt: "",
      video_config: { height: 1080, duration_secs: 1 }, src_task_ids: ["seeded-task"],
    });
    const plan = await client.callTool({ name: "plan_notebook_generation", arguments: { book_id: bookId, notebook_id: document.id, cell_id: generation.id, timeline_start_frame: 0, source_surface: "ui", actor: "user" } });
    expect(plan.isError, toolText(plan)).toBeFalsy();
    const direct = await client.callTool({ name: "generate_video", arguments: { book_id: bookId, model: generation.model, prompt: "Unsupported instruction", refs: { video: [sourceId] } } });
    expect(direct.isError).toBe(true);
    expect(toolText(direct)).toContain("takes no prompt");
    expect(JSON.parse(toolText(plan))).toMatchObject({ stages: [expect.objectContaining({ kind: "queued", estimatedCostUsd: expect.closeTo(0.149, 6) })] });
    expect(recorded.map((entry) => entry.path)).toEqual(["/api/v0/upscale/quote"]);
    expect(JSON.parse(recorded[0]!.body)).toMatchObject({ model: "Topaz-Video-Precision", task_type: "UPSCALE", src_task_ids: ["seeded-task"] });
  });

  it("refuses a Topaz upscale of a URL or a video without a known length before any MachGen call", async () => {
    const bookId = engine.book.get().bookId;
    const url = await client.callTool({ name: "generate_video", arguments: { book_id: bookId, model: "machgen:Topaz-Video-Precision", refs: { video: [CLIP] } } });
    expect(url.isError).toBe(true);
    expect(toolText(url)).toContain("needs a video from this book, not a URL");
    const sourceId = await seededVideo(null);
    const unknown = await client.callTool({ name: "generate_video", arguments: { book_id: bookId, model: "machgen:Topaz-Video-Precision", refs: { video: [sourceId] } } });
    expect(unknown.isError).toBe(true);
    expect(toolText(unknown)).toContain("has no known duration yet");
    expect(recorded).toEqual([]);
  });

  async function uploadedFile(entry: Recorded): Promise<File> {
    const form = await new Response(new Uint8Array(entry.raw), { headers: { "content-type": entry.contentType ?? "" } }).formData();
    return form.get("file") as File;
  }

  it("uploads a book video MachGen did not generate and upscales it as an @input source", async () => {
    const sourceId = await seededVideo(null);
    await engine.metadata.artifacts.write(sourceId, "original", { width: 1536, height: 2688, duration: 12.459 });
    const input = { book_id: engine.book.get().bookId, model: "machgen:Topaz-Video-Precision", refs: { video: [sourceId] }, options: { resolution: "2160p" } };
    const sourced = await sourcedGenerationInput(engine, input);
    expect(sourced).toEqual({ ok: true, input: { ...input, options: { resolution: "2160p", source_seconds: 13 } } });
    if (!sourced.ok) return;
    const preview = previewGeneration(sourced.input);
    expect(preview.ok && preview.preview.payload).toEqual({
      model: "Topaz-Video-Precision", task_type: "UPSCALE", prompt: "",
      video_config: { height: 2160, duration_secs: 13 }, src_video_urls: [expect.stringContaining(sourceId)],
    });
    expect(preview.ok && preview.preview.placeholders).toEqual([expect.objectContaining({ path: "src_video_urls[0]", reference: `@${sourceId}` })]);
    expect(recorded).toEqual([]);

    const assetId = await generated(input);
    expect(recorded.map((entry) => entry.path)).toEqual(["/api/v0/upload", "/api/v0/upscale/quote", "/api/v0/generate"]);
    const [upload, quote, generate] = recorded;
    expect(upload!.authorization).toBe("Bearer local-machgen-key");
    const file = await uploadedFile(upload!);
    expect(file.name).toBe(`${contentHash(mp4)}.mp4`);
    expect(file.type).toBe("video/mp4");
    expect(Buffer.from(await file.arrayBuffer())).toEqual(mp4);
    expect(JSON.parse(generate!.body)).toEqual({
      model: "Topaz-Video-Precision", task_type: "UPSCALE", prompt: "",
      video_config: { height: 2160, duration_secs: 13 }, src_video_urls: [`@input/${ARTIFACT_PATH}`],
    });
    expect(JSON.parse(quote!.body)).toEqual(JSON.parse(generate!.body));
    expect(engine.usage.recent(10).find((entry) => entry.artifactId === assetId)).toMatchObject({ estimateUsd: expect.closeTo(0.149, 6) });
    const pending = engine.jobs.pending.read(assetId);
    expect(pending.ok && pending.value).toMatchObject({ taskId: TASK_ID, meta: { model: "machgen:Topaz-Video-Precision", sourceVideoIds: [sourceId] } });
  });

  it("refuses a Topaz source too large for MachGen's upload before any MachGen call", async () => {
    const sourceId = await seededVideo(null);
    expect((await engine.files.write(sourceId, "original.mp4", Buffer.alloc(32 * 1024 * 1024))).ok).toBe(true);
    await engine.metadata.artifacts.write(sourceId, "original", { width: 1536, height: 2688, duration: 12 });
    const before = engine.artifacts.list().length;
    const result = await client.callTool({ name: "generate_video", arguments: {
      book_id: engine.book.get().bookId, model: "machgen:Topaz-Video-Precision", refs: { video: [sourceId] },
    } });
    expect(result.isError).toBe(true);
    expect(toolText(result)).toBe(`${sourceId} is 32.0 MiB; MachGen uploads take videos under 32 MiB, so use Topaz Video Precision via fal for it`);
    expect(engine.artifacts.list()).toHaveLength(before);
    expect(recorded).toEqual([]);
  });

  it("fails the upscale when MachGen refuses the upload, without generating or falling back to a public host", async () => {
    const sourceId = await seededVideo(null);
    await engine.metadata.artifacts.write(sourceId, "original", { width: 1536, height: 2688, duration: 12 });
    uploadReply = { code: 413, body: { detail: "File too large" } };
    const bookId = engine.book.get().bookId;
    const result = await client.callTool({ name: "generate_video", arguments: { book_id: bookId, model: "machgen:Topaz-Video-Precision", refs: { video: [sourceId] } } });
    expect(result.isError, toolText(result)).toBeFalsy();
    const { job_id: jobId } = JSON.parse(toolText(result)) as { job_id: string };
    await resumeBookQueueForTests(bookId);
    await expect(waitForJob(jobId, testBudget(30_000))).rejects.toThrow("MachGen API error 413: File too large");
    expect(recorded.map((entry) => entry.path)).toEqual(["/api/v0/upload"]);
  });

  it("stops a MachGen upload the job has already cancelled before reading or sending the video", async () => {
    const sourceId = await seededVideo(null);
    const upload = adapterFor(resolveModel("machgen:Topaz-Video-Precision")).upload(engine, sourceId, "original.mp4", AbortSignal.abort());
    await expect(upload).rejects.toThrow(/abort/iu);
    expect(recorded).toEqual([]);
  });

  it("validates Topaz target tiers against the 1536×2688 source's short edge", async () => {
    const sourceId = await seededVideo(h3Payload(1440, 13));
    await engine.metadata.artifacts.write(sourceId, "original", { width: 1536, height: 2688, duration: 12.459 });
    const input = { book_id: engine.book.get().bookId, model: "machgen:Topaz-Video-Precision", refs: { video: [sourceId] } };
    for (const resolution of ["1080p", "1440p"]) {
      const invalid = { ...input, options: { resolution } };
      expect(await sourcedGenerationInput(engine, invalid)).toMatchObject({ ok: false, error: expect.stringContaining("1536p short edge") });
      const result = await client.callTool({ name: "generate_video", arguments: invalid });
      expect(result.isError).toBe(true);
      expect(toolText(result)).toContain("1536p short edge");
    }
    const valid = await sourcedGenerationInput(engine, { ...input, options: { resolution: "2160p" } });
    expect(valid.ok).toBe(true);
    expect(recorded).toEqual([]);
  });

  it("submits Topaz by owned task id without uploading the source again", async () => {
    const sourceId = await seededVideo(h3Payload(768, 5));
    await engine.metadata.artifacts.write(sourceId, "original", { width: 768, height: 1344, duration: 5, download_url_content_hash: contentHash(mp4) });
    const assetId = await generated({ model: "machgen:Topaz-Video-Precision", refs: { video: [sourceId] }, options: { resolution: "1080p", engine: "proteus" } });
    const generate = recorded.find((entry) => entry.path === "/api/v0/generate")!;
    expect(JSON.parse(generate.body)).toEqual({
      model: "Topaz-Video-Precision", task_type: "UPSCALE", prompt: "",
      video_config: { height: 1080, duration_secs: 5 }, src_task_ids: ["seeded-task"], upscale_config: { engine: "proteus" },
    });
    expect(recorded.map((entry) => entry.path)).toEqual(["/api/v0/upscale/quote", "/api/v0/generate"]);
    expect(engine.usage.recent(10).find((entry) => entry.artifactId === assetId)).toMatchObject({ estimateUsd: expect.closeTo(0.149, 6) });
    const pending = engine.jobs.pending.read(assetId);
    expect(pending.ok && pending.value).toMatchObject({ meta: { sourceVideoIds: [sourceId] } });
  });

  it("prices an owned Topaz upscale with MachGen's quote and reuses it when the job submits", async () => {
    const bookId = engine.book.get().bookId;
    const sourceId = await seededVideo(h3Payload(768, 5));
    await engine.metadata.artifacts.write(sourceId, "original", { width: 768, height: 1344, duration: 5, download_url_content_hash: contentHash(mp4) });
    const input = { book_id: bookId, model: "machgen:Topaz-Video-Precision", refs: { video: [sourceId] }, options: { resolution: "1080p" } };
    const estimate = await client.callTool({ name: "estimate_cost", arguments: { calls: [{ tool_name: "generate_video", input }] } });
    expect(estimate.isError, toolText(estimate)).toBeFalsy();
    expect(JSON.parse(toolText(estimate))).toMatchObject({ estimate: { usd: expect.closeTo(0.149, 6), warnings: [] } });
    expect(recorded.map((entry) => entry.path)).toEqual(["/api/v0/upscale/quote"]);
    expect(recorded[0]!.authorization).toBe("Bearer local-machgen-key");
    expect(JSON.parse(recorded[0]!.body)).toEqual({
      model: "Topaz-Video-Precision", task_type: "UPSCALE", prompt: "",
      video_config: { height: 1080, duration_secs: 5 }, src_task_ids: ["seeded-task"],
    });

    const assetId = await generated(input);
    expect(recorded.map((entry) => entry.path)).toEqual(["/api/v0/upscale/quote", "/api/v0/generate"]);
    expect(engine.usage.recent(10).find((entry) => entry.artifactId === assetId)).toMatchObject({
      provider: "machgen", model: "Topaz-Video-Precision", estimateUsd: expect.closeTo(0.149, 6),
    });
  });

  it("keeps a Topaz estimate unpriced without a key, for an upload source or when the quote fails", async () => {
    const bookId = engine.book.get().bookId;
    const owned = await seededVideo(h3Payload(768, 5));
    await engine.metadata.artifacts.write(owned, "original", { width: 768, height: 1344, duration: 5, download_url_content_hash: contentHash(mp4) });
    const uploaded = await seededVideo(null);
    await engine.metadata.artifacts.write(uploaded, "original", { width: 768, height: 1344, duration: 5 });
    const estimateFor = async (sourceId: string): Promise<{ usd: number; warnings: string[] }> => {
      const result = await client.callTool({ name: "estimate_cost", arguments: { calls: [{ tool_name: "generate_video", input: { book_id: bookId, model: "machgen:Topaz-Video-Precision", refs: { video: [sourceId] } } }] } });
      expect(result.isError, toolText(result)).toBeFalsy();
      return (JSON.parse(toolText(result)) as { estimate: { usd: number; warnings: string[] } }).estimate;
    };
    const unpriced = expect.stringContaining("not found in pricing table");
    expect(await estimateFor(uploaded)).toMatchObject({ usd: 0, warnings: [unpriced] });
    delete process.env.MACHGEN_API_KEY;
    expect(await estimateFor(owned)).toMatchObject({ usd: 0, warnings: [unpriced] });
    expect(recorded).toEqual([]);

    process.env.MACHGEN_API_KEY = "local-machgen-key";
    quoteReply = { code: 503, body: { detail: "quote unavailable" } };
    expect(await estimateFor(owned)).toMatchObject({ usd: 0, warnings: [unpriced, expect.stringContaining("MachGen upscale quote failed")] });
    const assetId = await generated({ model: "machgen:Topaz-Video-Precision", refs: { video: [owned] } });
    expect(recorded.map((entry) => entry.path)).toEqual(["/api/v0/upscale/quote", "/api/v0/upscale/quote", "/api/v0/generate"]);
    expect(engine.usage.recent(10).find((entry) => entry.artifactId === assetId)).toMatchObject({ provider: "machgen", estimateUsd: null });
  });

  it("uploads an edited MachGen video instead of upscaling its old task", async () => {
    const sourceId = await seededVideo(h3Payload(768, 5));
    await engine.metadata.artifacts.write(sourceId, "original", { width: 768, height: 1344, duration: 5, download_url_content_hash: contentHash(mp4) });
    const edited = Buffer.concat([mp4, Buffer.from("edited")]);
    expect((await engine.files.write(sourceId, "original.mp4", edited)).ok).toBe(true);
    await generated({ model: "machgen:Topaz-Video-Precision", refs: { video: [sourceId] }, options: { resolution: "1080p" } });
    expect(recorded.map((entry) => entry.path)).toEqual(["/api/v0/upload", "/api/v0/upscale/quote", "/api/v0/generate"]);
    expect(Buffer.from(await (await uploadedFile(recorded[0]!)).arrayBuffer())).toEqual(edited);
    expect(JSON.parse(recorded[2]!.body)).toEqual({
      model: "Topaz-Video-Precision", task_type: "UPSCALE", prompt: "",
      video_config: { height: 1080, duration_secs: 5 }, src_video_urls: [`@input/${ARTIFACT_PATH}`],
    });
  });

  it.each([
    ["a video MachGen did not generate", null, /was not generated by MachGen/],
    ["a MachGen Seedance 2.5 video", { model: "Seedance-2.5", task_type: "T2V", prompt: "x", video_config: { height: 720, duration_secs: 10 } }, /is a MachGen Seedance-2\.5 video/],
    ["a 1440p MiniMax H3 video", h3Payload(1440, 10), /is 1440p/],
    ["a 20 s MiniMax H3 video", h3Payload(768, 20), /is 20 s/],
  ])("refuses to re-render %s before any MachGen call", async (_name, payload, error) => {
    const assetId = await seededVideo(payload);
    const bookId = engine.book.get().bookId;
    const before = engine.artifacts.list().length;
    const result = await client.callTool({ name: "generate_video", arguments: { book_id: bookId, model: UPSCALE, refs: { video: [assetId] } } });
    expect(result.isError).toBe(true);
    expect(toolText(result)).toMatch(error);
    expect(toolText(result)).toContain("MachGen re-renders only its own MiniMax-H3 768p videos of 5-15 s");
    const estimate = await client.callTool({
      name: "estimate_cost",
      arguments: { calls: [{ tool_name: "generate_video", input: { book_id: bookId, model: UPSCALE, refs: { video: [assetId] } } }] },
    });
    expect(JSON.parse(toolText(estimate))).toMatchObject({ estimate: { usd: 0, warnings: [expect.stringMatching(error)] } });
    expect(engine.artifacts.list()).toHaveLength(before);
    expect(recorded).toEqual([]);
  });

  it("refuses to re-render a URL or a video that is still generating", async () => {
    const bookId = engine.book.get().bookId;
    const url = await client.callTool({ name: "generate_video", arguments: { book_id: bookId, model: UPSCALE, refs: { video: [CLIP] } } });
    expect(url.isError).toBe(true);
    expect(toolText(url)).toContain("needs a video from this book, not a URL");
    const sourceId = await submitted();
    await pauseBookQueueForTests(bookId);
    recorded = [];
    const busy = await client.callTool({ name: "generate_video", arguments: { book_id: bookId, model: UPSCALE, refs: { video: [sourceId] } } });
    expect(busy.isError).toBe(true);
    expect(toolText(busy)).toMatch(/is still generating|No video file found/);
    expect(recorded).toEqual([]);
  });
});
