import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import type { CostHints } from "@apicity/cost";
import { FAL_ENDPOINT_REQUEST_SCHEMAS } from "@apicity/fal/zod";
import { MediaGenerationRequestSchema } from "@apicity/kie/zod";
import { MachGenGenerateRequestSchema } from "@apicity/machgen/zod";
import { NunchuxBytedanceGenerationTasksRequestSchema, NunchuxBytedanceV2GenerationTasksRequestSchema } from "@apicity/nunchux/zod";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { modelFrontierRankings } from "./frontier.js";
import { listModels } from "./listing.js";
import { fixedModeOptions } from "./mode-options.js";
import { modelFamily } from "./model-family.js";
import { previewGeneration } from "./preview.js";
import { applyPromptDialect } from "./prompt-dialects.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";
import { isSeedanceEdit, seedanceEditFailure, seedanceModeDescription } from "./seedance-edit.js";
import type { MediaRefs, Operation } from "./types.js";
import { wavespeedWire } from "./wavespeed.js";

const PROMPT = "A red lantern drifts across a twilight harbor";
const IMAGE = "https://example.test/lantern.png";
const LAST = "https://example.test/harbor.png";
const VIDEO = "https://example.test/harbor.mp4";
const AUDIO = "https://example.test/chime.mp3";
const IMG_ID = "01890f1c-0000-7000-8000-000000000101";
const VID_ID = "01890f1c-0000-7000-8000-000000000102";
const AUD_ID = "01890f1c-0000-7000-8000-000000000103";

const TEXT: readonly Operation[] = ["text_to_video"];
const FRAMES: readonly Operation[] = ["image_to_video"];
const REFERENCES: readonly Operation[] = ["reference_to_video"];
const EDIT: readonly Operation[] = ["edit_video"];
const EXTEND: readonly Operation[] = ["extend_video"];
const REFERENCE_EDIT_EXTEND: readonly Operation[] = [...REFERENCES, ...EDIT, ...EXTEND];
const TEXT_FRAMES_REFERENCES: readonly Operation[] = [...TEXT, ...FRAMES, ...REFERENCES];

const PRO_REFERENCES = { image: 30, video: 10, audio: 10 };
const FLASH_REFERENCES = { image: 10, video: 5, audio: 5 };
const FRAME_SLOTS = { first_frame: 1, last_frame: 1 };

const HD: readonly string[] = ["720p", "1080p"];
const UHD: readonly string[] = [...HD, "4k"];

interface Endpoint {
  id: string;
  operations: readonly Operation[];
  resolutions: readonly string[];
  slots: Readonly<Record<string, number>>;
}

function wavespeedEndpoints(prefix: string, resolutions: readonly string[], references: typeof PRO_REFERENCES): Endpoint[] {
  const { image, audio } = references;
  return [
    { id: `${prefix}/text-to-video`, operations: TEXT, resolutions, slots: references },
    { id: `${prefix}/image-to-video`, operations: FRAMES, resolutions, slots: FRAME_SLOTS },
    { id: `${prefix}/reference-to-video`, operations: REFERENCES, resolutions, slots: references },
    { id: `${prefix}/video-edit`, operations: EDIT, resolutions, slots: { image, video: 1, audio } },
    { id: `${prefix}/video-extend`, operations: EXTEND, resolutions, slots: { video: 1 } },
  ];
}

function falEndpoints(prefix: string, resolutions: readonly string[], references: typeof PRO_REFERENCES): Endpoint[] {
  return [
    { id: `${prefix}/text-to-video`, operations: TEXT, resolutions, slots: {} },
    { id: `${prefix}/image-to-video`, operations: FRAMES, resolutions, slots: FRAME_SLOTS },
    { id: `${prefix}/reference-to-video`, operations: REFERENCE_EDIT_EXTEND, resolutions, slots: references },
  ];
}

const ENDPOINTS: readonly Endpoint[] = [
  ...falEndpoints("fal:bytedance/seedance-2.6", UHD, PRO_REFERENCES),
  ...falEndpoints("fal:bytedance/seedance-2.6/flash", HD, FLASH_REFERENCES),
  ...wavespeedEndpoints("wavespeed:bytedance/seedance-2.6", UHD, PRO_REFERENCES),
  ...wavespeedEndpoints("wavespeed:bytedance/seedance-2.6-flash", HD, FLASH_REFERENCES),
  { id: "kie:bytedance/seedance-2-6", operations: [...TEXT_FRAMES_REFERENCES, ...EDIT, ...EXTEND], resolutions: UHD, slots: { ...FRAME_SLOTS, ...PRO_REFERENCES } },
  { id: "kie:bytedance/seedance-2-6-flash", operations: [...TEXT_FRAMES_REFERENCES, ...EDIT, ...EXTEND], resolutions: HD, slots: { ...FRAME_SLOTS, ...FLASH_REFERENCES } },
  { id: "nunchux:dreamina-seedance-2-6-261215", operations: TEXT_FRAMES_REFERENCES, resolutions: UHD, slots: { ...FRAME_SLOTS, ...PRO_REFERENCES } },
  { id: "nunchux:dreamina-seedance-2-6-flash-261215", operations: TEXT_FRAMES_REFERENCES, resolutions: HD, slots: { ...FRAME_SLOTS, ...FLASH_REFERENCES } },
  { id: "machgen:Seedance-2.6", operations: TEXT_FRAMES_REFERENCES, resolutions: [...HD, "2160p"], slots: { ...FRAME_SLOTS, ...PRO_REFERENCES } },
];

const KIE_IDS = ["kie:bytedance/seedance-2-6", "kie:bytedance/seedance-2-6-flash"] as const;
const FAL_REFERENCE_IDS = ["fal:bytedance/seedance-2.6/reference-to-video", "fal:bytedance/seedance-2.6/flash/reference-to-video"] as const;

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

async function quote(id: string, call: Partial<WireRequestInput>, hints: CostHints = {}) {
  const result = await estimateGeneration(resolveModel(id), { prompt: PROMPT, ...call }, hints);
  if (!result.ok) throw new Error(`${id}: ${result.error}`);
  return result.estimate;
}

function providerSchema(id: string): ZodType {
  const { provider, apiId } = resolveModel(id);
  if (provider === "fal") return (FAL_ENDPOINT_REQUEST_SCHEMAS as unknown as Record<string, ZodType>)[apiId]!;
  if (provider === "kie") return MediaGenerationRequestSchema;
  if (provider === "nunchux") return NunchuxBytedanceV2GenerationTasksRequestSchema;
  return provider === "machgen" ? MachGenGenerateRequestSchema : wavespeedWire(apiId)!.request;
}

function many(url: string, count: number): string[] {
  return Array.from({ length: count }, () => url);
}

function refsForMode(id: string, modeId: string): MediaRefs {
  const model = resolveModel(id);
  const roles = model.modes.find((mode) => mode.id === modeId)!.roles;
  const urls = { image: IMAGE, first_frame: IMAGE, last_frame: LAST, video: VIDEO, audio: AUDIO, loop: IMAGE, keyframe: IMAGE };
  return Object.fromEntries(model.slots.filter((slot) => roles.includes(slot.role)).map((slot) => [slot.role, [urls[slot.role]]]));
}

describe("apicity 0.33.14 Seedance 2.6 adoption", () => {
  let restoreFal: () => void;

  beforeAll(() => {
    restoreFal = installFalDynamicEstimator(null);
  });

  afterAll(() => {
    restoreFal();
  });

  it("lists exactly the 21 Seedance 2.6 endpoints and none of the routes Api City leaves out", () => {
    const listed = listModels().map((model) => model.id).filter((id) => /seedance-2[.-]6/iu.test(id));
    expect(ENDPOINTS).toHaveLength(21);
    expect(listed.sort()).toEqual(ENDPOINTS.map(({ id }) => id).sort());
    expect(MODEL_ENTRIES.filter((entry) => /seedance-2[.-]6.*(?:draft|motion|avatar)/iu.test(entry.id))).toEqual([]);
  });

  it.each(ENDPOINTS)("$id carries its operations, inputs and options, with no 480p, no draft and a 1080p default", ({ id, operations, resolutions, slots }) => {
    const model = resolveModel(id);
    const title = /flash/iu.test(id) ? "Seedance 2.6 Flash" : "Seedance 2.6";
    expect(modelFamily(model).family).toEqual({ id: `video:${title.toLowerCase().replaceAll(/[ .]/gu, "-")}`, title });
    expect(model.entry).toMatchObject({ media: "video", guide: "seedance25" });
    expect(model.entry.hidden).toBeUndefined();
    expect(model.entry.operations).toEqual(operations);
    expect(Object.fromEntries(model.slots.map((slot) => [slot.role, slot.max]))).toEqual(slots);
    expect(option(id, "resolution")).toMatchObject({ enumValues: resolutions, defaultValue: "1080p" });
    expect(option(id, "draft")).toBeUndefined();
    for (const lacking of ["480p", ...(resolutions.length === 2 ? ["4k", "2160p"] : [])]) {
      expect(refusal(id, { mode: model.modes.at(-1)!.id, refUrls: refsForMode(id, model.modes.at(-1)!.id), options: { resolution: lacking } }), lacking).toContain("Resolution");
    }
  });

  it.each(ENDPOINTS)("$id submits a request the provider schema accepts in every mode", ({ id }) => {
    for (const mode of resolveModel(id).modes) {
      const request = wire(id, { mode: mode.id, refUrls: refsForMode(id, mode.id) });
      expect(providerSchema(id).safeParse(request).success, mode.id).toBe(true);
    }
  });

  it.each(ENDPOINTS.filter(({ operations }) => operations !== EDIT))("$id takes 4 to 30 seconds", ({ id }) => {
    const mode = resolveModel(id).modes[0]!.id;
    const refUrls = refsForMode(id, mode);
    const seconds = (value: number) => id.startsWith("fal:") ? String(value) : value;
    for (const duration of [4, 30]) expect(build(id, { mode, refUrls, options: { duration: seconds(duration) } }).ok, String(duration)).toBe(true);
    for (const duration of [3, 31]) expect(refusal(id, { mode, refUrls, options: { duration: seconds(duration) } }), String(duration)).toContain("Duration");
  });

  it("keeps every Seedance 2.5 default in place", () => {
    expect(option("kie:bytedance/seedance-2-5", "resolution")).toMatchObject({ enumValues: ["480p", ...UHD], defaultValue: "1080p" });
    expect(option("wavespeed:bytedance/seedance-2.5/text-to-video", "resolution")?.defaultValue).toBe("4k");
    expect(option("nunchux:dreamina-seedance-2-5-260628", "resolution")?.defaultValue).toBe("720p");
    expect(option("machgen:Seedance-2.5", "resolution")?.defaultValue).toBe("2160p");
  });

  it("ranks Seedance 2.6 on the 2026-12-24 video boards and keeps Seedance 2.6 Flash unranked", () => {
    const boards = (id: string) => modelFrontierRankings(id).map(({ type, rank }) => [type, rank]);
    expect(boards("kie:bytedance/seedance-2-6")).toEqual([["t2v", 3], ["i2v", 2], ["v2v", 3], ["r2v", 3]]);
    expect(boards("machgen:Seedance-2.6")).toEqual([["t2v", 3], ["i2v", 2], ["v2v", 3], ["r2v", 3]]);
    expect(boards("nunchux:dreamina-seedance-2-6-261215")).toEqual([["t2v", 3], ["i2v", 2], ["r2v", 3]]);
    expect(boards("kie:bytedance/seedance-2-6-flash")).toEqual([]);
    expect(boards("nunchux:dreamina-seedance-2-6-flash-261215")).toEqual([]);
  });

  describe("KIE", () => {
    it.each(KIE_IDS)("%s builds text, frames, references, edit and extend tasks", (id) => {
      const input = (call: Partial<WireRequestInput>) => wire(id, call).input;
      const shared = { prompt: PROMPT, resolution: "1080p", generate_audio: true, output_format: "mp4", return_last_frame: false, nsfw_checker: false };
      expect(wire(id, { mode: "t2v" })).toEqual({ model: resolveModel(id).apiId, input: { ...shared, aspect_ratio: "9:16", duration: 12 } });
      expect(input({ mode: "i2v", refUrls: { first_frame: [IMAGE], last_frame: [LAST] } }))
        .toEqual({ ...shared, first_frame_url: IMAGE, last_frame_url: LAST, aspect_ratio: "adaptive", duration: 12 });
      expect(input({ mode: "r2v", refUrls: { image: [IMAGE], video: [VIDEO], audio: [AUDIO] } })).toEqual({
        ...shared, reference_image_urls: [IMAGE], reference_video_urls: [VIDEO], reference_audio_urls: [AUDIO],
        omni_reference_task_type: "reference", aspect_ratio: "9:16", duration: 12,
      });
      expect(input({ mode: "v2v", refUrls: { video: [VIDEO], image: [IMAGE] } })).toEqual({
        ...shared, reference_video_urls: [VIDEO], reference_image_urls: [IMAGE], omni_reference_task_type: "edit", aspect_ratio: "adaptive", duration: -1,
      });
      expect(input({ mode: "extend", refUrls: { video: [VIDEO] }, options: { duration: 8 } })).toEqual({
        ...shared, reference_video_urls: [VIDEO], omni_reference_task_type: "extend", aspect_ratio: "adaptive", duration: 8,
      });
    });

    it.each(KIE_IDS)("%s keeps an edit and an extend valid when a cell carries its own settings", (id) => {
      const options = { aspect_ratio: "16:9", duration: 9, omni_reference_task_type: "reference" };
      const refs = { video: [VIDEO] };
      expect(wire(id, { mode: "v2v", refUrls: refs, options }).input).toMatchObject({ omni_reference_task_type: "edit", aspect_ratio: "adaptive", duration: -1 });
      expect(wire(id, { mode: "extend", refUrls: refs, options }).input).toMatchObject({ omni_reference_task_type: "extend", aspect_ratio: "adaptive", duration: 9 });
      expect(wire(id, { mode: "r2v", refUrls: refs, options }).input).toMatchObject(options);
      const preview = previewGeneration({ model: id, prompt: PROMPT, mode: "v2v", refs, options });
      expect(preview.ok && preview.preview.payload).toEqual(wire(id, { mode: "v2v", refUrls: refs, options }));
    });

    it.each(KIE_IDS)("%s lets a frame request choose its aspect ratio, which 2.5 does not", (id) => {
      const frames = { mode: "i2v", refUrls: { first_frame: [IMAGE] }, options: { aspect_ratio: "16:9" } };
      expect(wire(id, frames).input).toMatchObject({ aspect_ratio: "16:9" });
      expect(wire("kie:bytedance/seedance-2-5", frames).input).toMatchObject({ aspect_ratio: "adaptive" });
    });

    it.each(KIE_IDS)("%s refuses what KIE refuses", (id) => {
      expect(build(id, { prompt: "a".repeat(20_480) }).ok).toBe(true);
      expect(refusal(id, { prompt: "a".repeat(20_481) })).toContain("Prompt");
      expect(build("kie:bytedance/seedance-2-5", { prompt: "a".repeat(20_481) }).ok).toBe(true);
      expect(refusal(id, { mode: "i2v", refUrls: { last_frame: [LAST] } })).toContain("last_frame_url requires first_frame_url");
      expect(refusal(id, { mode: "v2v", refUrls: { video: [VIDEO, VIDEO] } })).toContain("exactly one source video");
      expect(refusal(id, { mode: "extend", refUrls: { image: [IMAGE] } })).not.toBe("");
      expect(refusal(id, { mode: "t2v", options: { omni_reference_task_type: "edit" } })).not.toBe("");
      const { max } = resolveModel(id).slots.find((slot) => slot.role === "image")!;
      expect(build(id, { mode: "r2v", refUrls: { image: many(IMAGE, max!) } }).ok).toBe(true);
      expect(build(id, { mode: "r2v", refUrls: { image: many(IMAGE, max! + 1) } }).ok).toBe(false);
      const window = { minimum: 2_000, maximum: 30_000, maximumTotal: 30_000 };
      expect(resolveModel(id).entry.rules).toEqual({ refDurationMs: { video: window, audio: window } });
    });

    it("prices output seconds, and input plus output seconds with a reference video", async () => {
      const rates = [
        [KIE_IDS[0], { "720p": [0.3325, 0.2025], "1080p": [0.8375, 0.5025], "4k": [1.335, 0.8275] }],
        [KIE_IDS[1], { "720p": [0.11, 0.066], "1080p": [0.226, 0.136] }],
      ] as const;
      for (const [id, byResolution] of rates) {
        for (const [resolution, [plain, withVideo]] of Object.entries(byResolution)) {
          const options = { resolution, duration: 5 };
          expect((await quote(id, { mode: "t2v", options })).usd).toBeCloseTo(5 * plain, 9);
          expect((await quote(id, { mode: "extend", refUrls: { video: [VIDEO] }, options }, { inputDurationSeconds: 7 })).usd).toBeCloseTo(12 * withVideo, 9);
          const edit = await quote(id, { mode: "v2v", refUrls: { video: [VIDEO] }, options }, { inputDurationSeconds: 7 });
          expect(edit.usd).toBeCloseTo(14 * withVideo, 9);
          expect(edit.warnings).toEqual([]);
        }
      }
    });

    it.each(KIE_IDS)("%s explains its edit and extend modes", (id) => {
      expect(isSeedanceEdit(id, "v2v")).toBe(true);
      expect(isSeedanceEdit(id, "extend")).toBe(false);
      expect(seedanceModeDescription(id, "v2v")).toContain("Connect one 4–30 second video");
      expect(seedanceModeDescription(id, "extend")).toContain("follows the source aspect ratio");
      expect(seedanceModeDescription(id, "r2v")).toBeUndefined();
      expect(seedanceEditFailure(id, "your task is video editing")).toContain("Select Edit video (mode v2v)");
    });
  });

  describe("fal", () => {
    it.each(FAL_REFERENCE_IDS)("%s runs references, edits and extensions, and offers no unpriced auto task", async (id) => {
      expect(option(id, "task")?.enumValues).toEqual(["reference", "editing", "extension"]);
      expect(refusal(id, { mode: "r2v", refUrls: { image: [IMAGE] }, options: { task: "auto" } })).toContain("Task");
      const options = { task: "reference", aspect_ratio: "9:16", duration: "8" };
      expect(wire(id, { mode: "r2v", refUrls: { image: [IMAGE], video: [VIDEO], audio: [AUDIO] }, options }))
        .toMatchObject({ ...options, image_urls: [IMAGE], video_urls: [VIDEO], audio_urls: [AUDIO], resolution: "1080p" });
      expect(wire(id, { mode: "v2v", refUrls: { video: [VIDEO] }, options })).toMatchObject({ task: "editing", aspect_ratio: "auto", duration: "auto", video_urls: [VIDEO] });
      expect(wire(id, { mode: "extend", refUrls: { video: [VIDEO] }, options })).toMatchObject({ task: "extension", aspect_ratio: "auto", duration: "8", video_urls: [VIDEO] });
      for (const mode of ["v2v", "extend"]) {
        const unpriced = await quote(id, { mode, refUrls: { video: [VIDEO] } }, { inputDurationSeconds: 5 });
        expect(unpriced.usd, mode).toBe(0);
        expect(unpriced.warnings.join(" "), mode).toContain("is not priced");
      }
    });

    it("prices tokens at the 2.6 and 2.6 Flash rates, lower with a reference video", async () => {
      const tokens = (seconds: number) => 1080 * 1920 * seconds * 24 / 1024;
      for (const [id, plain, withVideo] of [
        [FAL_REFERENCE_IDS[0], 0.0256, 0.0154],
        [FAL_REFERENCE_IDS[1], 0.0084, 0.005],
      ] as const) {
        const options = { duration: "10" };
        expect((await quote(id, { mode: "r2v", refUrls: { image: [IMAGE] }, options })).usd / (tokens(10) / 1000 * plain)).toBeCloseTo(1, 1);
        expect((await quote(id, { mode: "r2v", refUrls: { video: [VIDEO] }, options }, { inputDurationSeconds: 10 })).usd / (tokens(20) / 1000 * withVideo)).toBeCloseTo(1, 1);
      }
    });

    it("sends frames without a seed or an aspect choice and says why they have no estimate", async () => {
      for (const id of ["fal:bytedance/seedance-2.6/image-to-video", "fal:bytedance/seedance-2.6/flash/image-to-video"]) {
        expect(wire(id, { refUrls: { first_frame: [IMAGE], last_frame: [LAST] } })).toMatchObject({ image_url: IMAGE, end_image_url: LAST, aspect_ratio: "auto", duration: "12" });
        expect(option(id, "seed")).toBeUndefined();
        const unpriced = await quote(id, { refUrls: { first_frame: [IMAGE] } });
        expect(unpriced.usd).toBe(0);
        expect(unpriced.warnings.join(" ")).toContain("follows the input image");
      }
    });
  });

  describe("WaveSpeed", () => {
    it.each(["seedance-2.6", "seedance-2.6-flash"])("%s sends each route its own fields", (family) => {
      const id = (route: string) => `wavespeed:bytedance/${family}/${route}`;
      expect(wire(id("text-to-video"))).toEqual({ prompt: PROMPT, aspect_ratio: "9:16", resolution: "1080p", duration: 12 });
      expect(wire(id("image-to-video"), { refUrls: { first_frame: [IMAGE], last_frame: [LAST] } }))
        .toEqual({ prompt: PROMPT, image: IMAGE, last_image: LAST, resolution: "1080p", duration: 12 });
      expect(wire(id("reference-to-video"), { refUrls: { image: [IMAGE], video: [VIDEO], audio: [AUDIO] } }))
        .toEqual({ prompt: PROMPT, reference_images: [IMAGE], reference_videos: [VIDEO], reference_audios: [AUDIO], aspect_ratio: "9:16", resolution: "1080p", duration: 12 });
      expect(refusal(id("reference-to-video"), {})).not.toBe("");
      expect(wire(id("video-edit"), { refUrls: { video: [VIDEO], image: [IMAGE], audio: [AUDIO] } }))
        .toEqual({ prompt: PROMPT, video: VIDEO, reference_images: [IMAGE], reference_audios: [AUDIO], resolution: "1080p" });
      expect(wire(id("video-extend"), { refUrls: { video: [VIDEO] }, options: { duration: 6, generate_audio: false } }))
        .toEqual({ prompt: PROMPT, video: VIDEO, resolution: "1080p", duration: 6, generate_audio: false });
      for (const route of ["text-to-video", "reference-to-video"]) {
        const window = { minimum: 0, maximum: 30_000, maximumTotal: 30_000 };
        expect(resolveModel(id(route)).entry.rules, route).toEqual({ refDurationMs: { video: window, audio: window } });
      }
    });

    it("names references with a space on reference-to-video, as the provider asks", () => {
      const refs = { image: [IMG_ID], video: [VID_ID], audio: [AUD_ID] };
      const spoken = `@${IMG_ID} enters @${VID_ID} with @${AUD_ID}`;
      for (const family of ["seedance-2.6", "seedance-2.6-flash"]) {
        expect(applyPromptDialect(resolveModel(`wavespeed:bytedance/${family}/reference-to-video`).entry.dialect, spoken, refs)).toBe("@Image 1 enters @Video 1 with @Audio 1");
        expect(applyPromptDialect(resolveModel(`wavespeed:bytedance/${family}/text-to-video`).entry.dialect, spoken, refs)).toBe("@Image1 enters @Video1 with @Audio1");
      }
    });

    it("takes MOV output at 1080p, which 2.5 Flash refuses", () => {
      const mov = { options: { output_format: "mov", resolution: "1080p" }, refUrls: { image: [IMAGE] } };
      expect(build("wavespeed:bytedance/seedance-2.6-flash/reference-to-video", mov).ok).toBe(true);
      expect(refusal("wavespeed:bytedance/seedance-2.5-flash/reference-to-video", mov)).toContain("MOV requires 480p or 720p");
    });

    it("prices each route by its own rate", async () => {
      const video = { video: [VIDEO] };
      for (const [family, plain, edit, extend] of [["seedance-2.6", 0.95, 1.15, 0.575], ["seedance-2.6-flash", 0.32, 0.38, 0.19]] as const) {
        const id = (route: string) => `wavespeed:bytedance/${family}/${route}`;
        expect((await quote(id("text-to-video"), { options: { duration: 10 } })).usd).toBeCloseTo(10 * plain, 9);
        expect((await quote(id("image-to-video"), { refUrls: { first_frame: [IMAGE] }, options: { duration: 10 } })).usd).toBeCloseTo(10 * plain, 9);
        expect((await quote(id("reference-to-video"), { refUrls: video, options: { duration: 5 } }, { inputDurationSeconds: 2 })).usd).toBeCloseTo(9 * extend, 9);
        expect((await quote(id("video-edit"), { refUrls: video }, { inputDurationSeconds: 8.04 })).usd).toBeCloseTo(9 * edit, 9);
        expect((await quote(id("video-extend"), { refUrls: video, options: { duration: 10 } }, { inputDurationSeconds: 40 })).usd).toBeCloseTo(40 * extend, 9);
      }
    });
  });

  describe("Nunchux", () => {
    it.each(["dreamina-seedance-2-6-261215", "dreamina-seedance-2-6-flash-261215"])("%s submits v2 tasks only", async (apiId) => {
      const id = `nunchux:${apiId}`;
      const text = wire(id, { options: { duration: 5 } });
      expect(text).toEqual({ model: apiId, content: [{ type: "text", text: PROMPT }], duration: 5, resolution: "1080p", generate_audio: true });
      expect(NunchuxBytedanceGenerationTasksRequestSchema.safeParse(text).success).toBe(false);
      expect(wire(id, { mode: "i2v", refUrls: { first_frame: [IMAGE], last_frame: [LAST] } }).content).toEqual([
        { type: "text", text: PROMPT },
        { type: "image_url", role: "first_frame", image_url: { url: IMAGE } },
        { type: "image_url", role: "last_frame", image_url: { url: LAST } },
      ]);
      expect(wire(id, { mode: "r2v", refUrls: { image: [IMAGE], video: [VIDEO], audio: [AUDIO] } }).content).toEqual([
        { type: "text", text: PROMPT },
        { type: "image_url", role: "reference_image", image_url: { url: IMAGE } },
        { type: "video_url", role: "reference_video", video_url: { url: VIDEO } },
        { type: "audio_url", role: "reference_audio", audio_url: { url: AUDIO } },
      ]);
      const preview = previewGeneration({ model: id, prompt: PROMPT });
      expect(preview.ok && preview.preview.providerPath).toBe("nunchux.v2.bytedance.contents.generations.tasks(request)");
      expect((await quote(id, { options: { duration: 5 } }, { aspectRatio: "16:9" })).usd).toBeGreaterThan(0);
      expect((await quote(id, { mode: "i2v", refUrls: { first_frame: [IMAGE] } })).warnings.join(" ")).toContain("follows the input frame");
    });
  });

  describe("MachGen", () => {
    const id = "machgen:Seedance-2.6";

    it("submits text, frames and references, and an edit or extend with the adaptive ratio", () => {
      const config = { height: 1080, duration_secs: 12, audio: true };
      expect(wire(id)).toEqual({ model: "Seedance-2.6", task_type: "T2V", prompt: PROMPT, video_config: { ...config, aspect_ratio: "9:16" } });
      expect(wire(id, { mode: "i2v", refUrls: { first_frame: [IMAGE], last_frame: [LAST] } }))
        .toMatchObject({ task_type: "I2V", src_image_urls: [IMAGE, LAST], video_config: { ...config, aspect_ratio: "adaptive" } });
      const references = { image: many(IMAGE, 30), video: many(VIDEO, 10), audio: many(AUDIO, 10) };
      expect(wire(id, { mode: "r2v", refUrls: references }))
        .toMatchObject({ task_type: "R2V", src_image_urls: references.image, src_video_urls: references.video, src_audio_urls: references.audio });
      for (const operation of ["edit", "extend"]) {
        const call = { mode: "r2v", refUrls: { video: [VIDEO] }, options: { reference_video_operation: operation } };
        expect(refusal(id, call)).toContain(`${operation} needs the adaptive aspect ratio`);
        expect(wire(id, { ...call, options: { ...call.options, aspect_ratio: "adaptive", duration: -1 } }))
          .toMatchObject({ reference_video_operation: operation, video_config: { duration_secs: -1, aspect_ratio: "adaptive" } });
      }
      expect(refusal(id, { prompt: "a".repeat(25_001) })).toContain("Prompt");
    });

    it("prices each height with and without a reference video", async () => {
      for (const [resolution, plain, withVideo] of [["720p", 0.25272, 0.1512], ["1080p", 0.62208, 0.37422], ["2160p", 1.01088, 0.62208]] as const) {
        const options = { resolution, duration: 10 };
        expect((await quote(id, { options })).usd).toBeCloseTo(10 * plain, 6);
        expect((await quote(id, { mode: "r2v", refUrls: { video: [VIDEO] }, options }, { inputDurationSeconds: 10 })).usd).toBeCloseTo(20 * withVideo, 6);
      }
    });

    it("still stops the other models at the three audio references MachGen documents", () => {
      for (const model of ["machgen:Seedance-2.5", "machgen:Seedance-2.5-Flash", "machgen:MiniMax-H3"]) {
        expect(resolveModel(model).slots.find((slot) => slot.role === "audio")?.max, model).toBe(3);
        expect(refusal(model, { mode: "r2v", refUrls: { audio: many(AUDIO, 4) } }), model).not.toBe("");
      }
    });
  });

  it("declares the options a mode fixes once, for the request and for the review sheet", () => {
    expect(fixedModeOptions("kie:bytedance/seedance-2-5", "v2v")).toEqual({ aspect_ratio: "adaptive", duration: -1 });
    expect(fixedModeOptions("kie:bytedance/seedance-2-5", "r2v")).toBeUndefined();
    expect(fixedModeOptions("kie:not-a-model", "v2v")).toBeUndefined();
  });
});
