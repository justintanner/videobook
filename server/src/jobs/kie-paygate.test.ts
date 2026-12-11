import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { canonicalHash, parseOtp, verifyOtp } from "@apicity/cost";
import { createEngine } from "videobook-engine";
import { configureLoggerForTests, resetLoggerForTests } from "../logger.js";
import {
  authorizeKiePaygate,
  ensurePaygateSecret,
  KIE_PAYGATE_DOT_PATH,
  mintKieOtp,
} from "./kie-paygate.js";
import { assessKieRequestEstimate } from "./cost-estimate-assessment.js";
import { resolveModel } from "../media/descriptor.js";
import { buildWireRequest } from "../media/request.js";
import { seedreamLayerDecompositionRequest } from "./image-subjects.js";

describe("kie paygate", () => {
  let tempDir: string;
  let previousSecret: string | undefined;
  let previousSecretPath: string | undefined;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videocity-kie-paygate-test-"));
    previousSecret = process.env.APICITY_PAYGATE_SECRET;
    previousSecretPath = process.env.APICITY_PAYGATE_SECRET_PATH;
    delete process.env.APICITY_PAYGATE_SECRET;
    delete process.env.APICITY_PAYGATE_SECRET_PATH;
  });

  afterEach(async () => {
    if (previousSecret === undefined) delete process.env.APICITY_PAYGATE_SECRET;
    else process.env.APICITY_PAYGATE_SECRET = previousSecret;
    if (previousSecretPath === undefined) delete process.env.APICITY_PAYGATE_SECRET_PATH;
    else process.env.APICITY_PAYGATE_SECRET_PATH = previousSecretPath;
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("creates a configured secret and mints a request-bound OTP", async () => {
    const secretPath = join(tempDir, "paygate-secret");
    process.env.APICITY_PAYGATE_SECRET_PATH = secretPath;

    const secret = ensurePaygateSecret();
    const persistedSecret = await readFile(secretPath, "utf8");
    expect(persistedSecret.trim()).toBe(secret);
    expect(process.env.APICITY_PAYGATE_SECRET_PATH).toBe(secretPath);

    const request = {
      model: "grok-imagine/text-to-image" as const,
      input: { prompt: "paygate test" },
    };
    const otp = mintKieOtp(request, 60);
    const parsed = parseOtp(otp);
    const result = verifyOtp({
      nowSeconds: Math.floor(Date.now() / 1000),
      secret,
      expected: {
        provider: "kie",
        method: "POST",
        dotPath: KIE_PAYGATE_DOT_PATH,
      },
      payloadHash: canonicalHash(request),
      otp,
      isJtiConsumed: () => false,
    });

    expect(result.ok).toBe(true);
    expect(parsed.payload).toMatchObject({
      v: 1,
      provider: "kie",
      method: "POST",
      dotPath: KIE_PAYGATE_DOT_PATH,
      requestHash: canonicalHash(request),
    });
    expect(parsed.payload.exp - parsed.payload.iat).toBe(60);
  });

  it("mints a bounded OTP for a bare Grok text-to-video payload", () => {
    process.env.APICITY_PAYGATE_SECRET = "test-secret";
    const built = buildWireRequest(resolveModel("kie:grok-imagine/text-to-video"), {
      prompt: "a quiet skyline",
    });
    if (!built.ok) throw new Error(built.error);
    const request = built.request as { model: "grok-imagine/text-to-video"; input: { prompt: string } };

    expect(assessKieRequestEstimate(request).available).toBe(true);
    expect(() => mintKieOtp(request, 60)).not.toThrow();
  });

  it("mints a bounded OTP for a layer-decomposition request with an explicit size tier", () => {
    process.env.APICITY_PAYGATE_SECRET = "test-secret";
    // The rate table prices size 1K/1.5K/2K only; the upstream default "auto"
    // selects no rate, so request builders must always send a concrete tier.
    const request = seedreamLayerDecompositionRequest(
      "https://example.test/source.jpg",
      1920,
      1080,
    );
    expect(request.input.size).toBe("2K");
    expect(() => mintKieOtp(request, 60)).not.toThrow();

    const unbounded = {
      model: "seedream/5-pro-layer-decomposition" as const,
      input: {
        image_url: "https://example.test/source.jpg",
        size: "auto" as const,
      },
    };
    expect(() => mintKieOtp(unbounded, 60)).not.toThrow();
  });

  it("mints a bounded OTP for a happyhorse/video-edit request with an out-of-band duration hint", async () => {
    process.env.APICITY_PAYGATE_SECRET = "test-secret";

    // The wire payload carries only documented fields — no top-level duration.
    const request = {
      model: "happyhorse/video-edit" as const,
      input: {
        prompt: "swap the characters",
        video_url: "https://kie.example/source.mp4",
        resolution: "1080p" as const,
      },
    };
    // The duration hint flows only to computeEstimate; the OTP-hashed request
    // is the documented payload verbatim, so the wire request hash matches.
    const otp = mintKieOtp(request, 60, KIE_PAYGATE_DOT_PATH, { duration: 9.97 });
    const parsed = parseOtp(otp);

    expect(parsed.payload.requestHash).toBe(canonicalHash(request));
    expect(parsed.payload.requestHash).not.toBe(canonicalHash({ ...request, duration: 9.97 }));
  });
});

describe("kie paygate advisory authorization", () => {
  let previousSecret: string | undefined;
  let previousSecretPath: string | undefined;
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "videobook-kie-authorize-"));
    previousSecret = process.env.APICITY_PAYGATE_SECRET;
    previousSecretPath = process.env.APICITY_PAYGATE_SECRET_PATH;
    process.env.APICITY_PAYGATE_SECRET = "test-secret";
    delete process.env.APICITY_PAYGATE_SECRET_PATH;
  });

  afterEach(async () => {
    resetLoggerForTests();
    if (previousSecret === undefined) delete process.env.APICITY_PAYGATE_SECRET;
    else process.env.APICITY_PAYGATE_SECRET = previousSecret;
    if (previousSecretPath === undefined) delete process.env.APICITY_PAYGATE_SECRET_PATH;
    else process.env.APICITY_PAYGATE_SECRET_PATH = previousSecretPath;
    await rm(rootDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("authorizes an unbounded Kling transformation and logs a sanitized warning", async () => {
    const engine = createEngine({ durableWrites: false, rootDir, initialBookName: "paygate" });
    await engine.ready;
    const warnings: string[] = [];
    configureLoggerForTests({
      level: "warn",
      sink: {
        error: () => undefined,
        warn: (...args: unknown[]) => {
          warnings.push(args.map(String).join(" "));
        },
        info: () => undefined,
        debug: () => undefined,
      },
    });
    const secretOtp = "otp_should_never_appear";
    const prompt = "restyle the source clip as watercolor";
    const mediaUrl = "https://kie.example/source.mp4";
    const request = {
      model: "kling-3.0-omni/transformation" as const,
      input: {
        prompt,
        image_urls: ["https://kie.example/style.png"],
        video_urls: [mediaUrl],
        aspect_ratio: "9:16" as const,
      },
    };
    try {
      const authorized = await authorizeKiePaygate(request, {
        engine,
        correlation: {
          bookId: engine.book.get().bookId,
          artifactId: "01900000-0000-7000-8000-000000000013",
          runId: "run-kling-omni",
          jobId: "job-kling-omni",
          tool: "kling30_omni_video",
          stage: "submit-kie",
        },
      });
      expect(authorized.assessment.available).toBe(false);
      expect(authorized.otp).toEqual(expect.any(String));
      expect(authorized.otp).not.toContain(secretOtp);
      expect(parseOtp(authorized.otp).payload.requestHash).toBe(canonicalHash(request));
      const combined = [
        ...warnings,
        ...engine.logs.read("generation-cost-estimate").map((line) => JSON.stringify(line)),
      ].join("\n");
      expect(combined).toContain("generation-cost-estimate");
      expect(combined).toContain("01900000-0000-7000-8000-000000000013");
      expect(combined).not.toContain("run-kling-omni");
      expect(combined).not.toContain("job-kling-omni");
      expect(combined).toContain("submit-kie");
      expect(combined).not.toContain(prompt);
      expect(combined).not.toContain(mediaUrl);
      expect(combined).not.toContain(authorized.otp);
      expect(combined).not.toContain("APICITY_PAYGATE_SECRET");
      expect(combined).not.toContain("test-secret");
    } finally {
      engine.close();
    }
  });
});
