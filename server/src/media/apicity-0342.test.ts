import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FRONTIER, PRICING, frontier, type CostHints } from "@apicity/cost";
import { createWaveSpeed } from "@apicity/wavespeed";
import { usageModelMeta } from "../apicity-rates.js";
import { MODEL_ENTRIES } from "./catalog.js";
import { estimateGeneration, installFalDynamicEstimator } from "./cost.js";
import { resolveModel } from "./descriptor.js";
import { modelFrontierRankings } from "./frontier.js";
import { listModels } from "./listing.js";
import { buildWireRequest, type WireRequestInput } from "./request.js";

const PROMPT = "A red lantern drifts across a twilight harbor";
const IMAGE = "https://example.test/lantern.png";
const VIDEO = "https://example.test/harbor.mp4";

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

async function quote(id: string, call: Partial<WireRequestInput> = {}, hints: CostHints = {}) {
  const result = await estimateGeneration(resolveModel(id), { prompt: PROMPT, ...call }, hints);
  if (!result.ok) throw new Error(`${id}: ${result.error}`);
  return result.estimate;
}

describe("apicity 0.34.2 adoption", () => {
  let restoreFal: () => void;

  beforeAll(() => {
    restoreFal = installFalDynamicEstimator(null);
  });

  afterAll(() => {
    restoreFal();
  });

  describe("inventory and limits", () => {
    it("sees WaveSpeed elevenlabs/scribe-v3 back in the SDK while keeping both Scribe routes out of the generation catalog", () => {
      const elevenlabs = createWaveSpeed({ apiKey: "offline" }).api.v3.elevenlabs as unknown as Record<string, unknown>;
      expect(typeof elevenlabs.scribeV3).toBe("function");
      expect(elevenlabs.scribeV2).toBeUndefined();
      expect(MODEL_ENTRIES.filter((entry) => /scribe/iu.test(entry.id))).toEqual([]);
    });

    it.each([
      ["wavespeed:elevenlabs/eleven-v4", 0.12],
      ["wavespeed:elevenlabs/eleven-v4-turbo", 0.06],
    ] as const)("%s still enforces the 5,000 code-point text limit in 0.34.2", async (id, perThousand) => {
      expect(wire(id, { prompt: "x".repeat(5_000) })).toMatchObject({ text: "x".repeat(5_000) });
      expect(refusal(id, { prompt: "x".repeat(5_001) })).toMatch(/^Text: .*5000 characters/u);
      expect((await quote(id, { prompt: "x".repeat(5_000) })).usd).toBeCloseTo(5 * perThousand, 9);
    });
  });

  describe("moved rates", () => {
    it("halves fal pixelcut/looping-video to 0.04 / 0.08 / 0.16 USD per second and reflects it in usage rates", async () => {
      for (const [resolution, rate] of [["480p", 0.04], ["768p", 0.08], ["1080p", 0.16]] as const) {
        const estimate = await quote("fal:pixelcut/looping-video", { refUrls: { image: [IMAGE] }, options: { resolution, duration: 5 } });
        expect(estimate.usd, resolution).toBeCloseTo(5 * rate, 9);
        expect(estimate.warnings, resolution).toEqual([]);
      }
      expect(usageModelMeta("fal", "pixelcut/looping-video").rate).toMatchObject({
        kind: "perUnit",
        unit: "seconds",
        minUsd: 0.04,
        maxUsd: 0.16,
      });
    });

    it("reads the updated KIE Seedance 2.6 Flash, V1 Pro and V1 Pro Fast live-feed rates", async () => {
      const id = "kie:bytedance/seedance-2-6-flash";
      for (const [resolution, plain, withVideo] of [["720p", 0.11, 0.066], ["1080p", 0.226, 0.136]] as const) {
        const options = { resolution, duration: 5 };
        expect((await quote(id, { mode: "t2v", options })).usd, `${resolution} plain`).toBeCloseTo(5 * plain, 9);
        expect((await quote(id, { mode: "extend", refUrls: { video: [VIDEO] }, options }, { inputDurationSeconds: 7 })).usd, `${resolution} video`)
          .toBeCloseTo(12 * withVideo, 9);
      }
      expect(usageModelMeta("kie", "bytedance/seedance-2-6-flash").rate).toMatchObject({
        kind: "perUnit",
        unit: "seconds",
        minUsd: 0.066,
        maxUsd: 0.226,
      });
      expect(PRICING.kie["bytedance/v1-pro-text-to-video"]).toMatchObject({
        rates: { "480p": 0.0231, "720p": 0.0513, "1080p": 0.1163 },
      });
      expect(PRICING.kie["bytedance/v1-pro-image-to-video"]).toMatchObject({
        rates: { "480p": 0.0231, "720p": 0.0513, "1080p": 0.1163 },
      });
      expect(PRICING.kie["bytedance/v1-pro-fast-image-to-video"]).toMatchObject({
        rates: { "5|720p": 0.1026, "10|720p": 0.2052, "5|1080p": 0.23255, "10|1080p": 0.4651 },
      });
    });
  });

  describe("frontier boards", () => {
    it("reads the 2026-12-24 image/video boards and 2026-12-25 speech boards", () => {
      for (const type of ["t2i", "t2v", "i2v", "v2v", "r2v", "s2s", "music-instrumental"] as const) {
        expect(FRONTIER[type].capturedOn, type).toBe("2026-12-24");
      }
      expect(FRONTIER.i2i.capturedOn).toBe("2026-12-23");
      for (const type of ["stt", "tts", "tts-clone"] as const) {
        expect(FRONTIER[type].capturedOn, type).toBe("2026-12-25");
      }
      expect(FRONTIER.stt.entries[0]).toMatchObject({ rank: 1, model: "Seed ASR 2.5" });
      expect(frontier("stt").some((row) => row.rank === 1)).toBe(false);
      expect(FRONTIER.stt.entries.some((entry) => entry.model === "Gemini Transcribe 1")).toBe(false);
    });

    it("ranks Dreamina Seedance 2.6 across the shipped routes and returns fal Seedance 2.5 US t2v to hidden", () => {
      const boards = (id: string) => modelFrontierRankings(id).map(({ type, rank }) => [type, rank]);
      expect(boards("kie:bytedance/seedance-2-6")).toEqual([["t2v", 3], ["i2v", 2], ["v2v", 3], ["r2v", 3]]);
      expect(boards("machgen:Seedance-2.6")).toEqual([["t2v", 3], ["i2v", 2], ["v2v", 3], ["r2v", 3]]);
      expect(boards("nunchux:dreamina-seedance-2-6-261215")).toEqual([["t2v", 3], ["i2v", 2], ["r2v", 3]]);
      expect(boards("fal:bytedance/seedance-2.6/text-to-video")).toEqual([["t2v", 3]]);
      expect(boards("wavespeed:bytedance/seedance-2.6/text-to-video")).toEqual([["t2v", 3]]);
      expect(listModels().some((model) => model.id === "fal:bytedance/seedance-2.5/us/text-to-video")).toBe(false);
      expect(listModels().some((model) => model.id === "fal:bytedance/seedance-2.5/us/image-to-video")).toBe(true);
    });
  });
});
