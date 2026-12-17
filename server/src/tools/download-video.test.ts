import { describe, it, expect, afterEach, beforeEach, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createTestClient } from "../test-client.js";
import { queue, registerJobHandler, waitForJob } from "../queue.js";
import type { Client } from "@modelcontextprotocol/client";
import { testBudget } from "../test-budget.js";

type TextContent = Array<{ type: string; text: string }>;

describe("download_video tool", () => {
  let client: Client;
  let tempDir: string;

  beforeAll(async () => {
    await queue.start();
  });

  afterAll(async () => {
    await queue.stop();
  }, testBudget(30_000));

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videocity-download-video-test-"));
    client = await createTestClient(tempDir);
    // Stub the real handler: these tests cover the tool's enqueue-time
    // validation, not the download. The real handler shells out to yt-dlp,
    // which won't return for a fake URL — and runner.stop() in the next
    // test's setEngineRoot blocks until in-flight jobs drain, blowing the
    // beforeEach hook timeout.
    registerJobHandler("download_video", async () => ({ stubbed: true }));
    await client.callTool({
      name: "create_project",
      arguments: { book_id: "test-proj" },
    });
  });

  afterEach(async () => {
    await client?.close();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("returns error for invalid timestamp", async () => {
    const result = await client.callTool({
      name: "download_video",
      arguments: {
        url: "https://example.com/video",
        book_id: "test-proj",
        start_time: "not-a-time",
      },
    });

    expect(result.isError).toBe(true);
    const content = result.content as TextContent;
    expect(content[0].text).toContain("Cannot parse timestamp");
  });

  it("accepts full=true with start_time", async () => {
    const result = await client.callTool({
      name: "download_video",
      arguments: {
        url: "https://example.com/video",
        book_id: "test-proj",
        start_time: "30",
        full: true,
      },
    });

    expect(result.isError).toBeFalsy();
    const content = result.content as TextContent;
    expect(JSON.parse(content[0].text).status).toBe("enqueued");
  });

  it("always enqueues original.mp4 without download sections", async () => {
    const captured = { payload: null as Record<string, unknown> | null };
    registerJobHandler("download_video", async (payload) => {
      captured.payload = payload;
      return { stubbed: true };
    });

    const result = await client.callTool({
      name: "download_video",
      arguments: {
        url: "https://example.com/video",
        book_id: "test-proj",
        start_time: "10",
        end_time: "30",
      },
    });

    expect(result.isError).toBeFalsy();
    const content = result.content as TextContent;
    const parsed = JSON.parse(content[0].text) as { job_id: string };
    await waitForJob(parsed.job_id);

    const payload = captured.payload;
    if (!payload) throw new Error("download job payload was not captured");
    expect(String(payload.outputPath)).toMatch(/original\.mp4$/);
    expect(payload).not.toHaveProperty("downloadSections");
    expect(payload.requestedRange).toEqual({ start: 10, end: 30 });
    expect(payload.full).toBe(true);
  });

  it("sends a TikTok download through the configured Chrome profile when asked", async () => {
    const profile = await mkdtemp(join(tmpdir(), "videobook-chrome-profile-"));
    await writeFile(join(profile, "Preferences"), "{}");
    const saved = process.env.VIDEOBOOK_YTDLP_CHROME_PROFILE;
    process.env.VIDEOBOOK_YTDLP_CHROME_PROFILE = profile;
    const captured = { payloads: [] as Array<Record<string, unknown>> };
    registerJobHandler("download_video", async (payload) => {
      captured.payloads.push(payload);
      return { stubbed: true };
    });
    try {
      const asked = await client.callTool({
        name: "download_video",
        arguments: { url: "https://www.tiktok.com/@someone/video/7400000000000000001", book_id: "test-proj", use_chrome_profile: true },
      });
      expect(asked.isError).toBeFalsy();
      await waitForJob((JSON.parse((asked.content as TextContent)[0].text) as { job_id: string }).job_id);
      const plain = await client.callTool({
        name: "download_video",
        arguments: { url: "https://www.tiktok.com/@someone/video/7400000000000000002", book_id: "test-proj" },
      });
      expect(plain.isError).toBeFalsy();
      await waitForJob((JSON.parse((plain.content as TextContent)[0].text) as { job_id: string }).job_id);
      expect(captured.payloads).toHaveLength(2);
      expect(captured.payloads[0]).toMatchObject({ useChromeProfile: true, userAddedLink: true });
      expect(captured.payloads[1]).not.toHaveProperty("useChromeProfile");

      const elsewhere = await client.callTool({
        name: "download_video",
        arguments: { url: "https://example.com/video", book_id: "test-proj", use_chrome_profile: true },
      });
      expect(elsewhere.isError).toBe(true);
      expect((elsewhere.content as TextContent)[0].text).toBe("Downloading with Chrome needs a TikTok URL and a configured Chrome profile (VIDEOBOOK_YTDLP_CHROME_PROFILE).");
    } finally {
      if (saved === undefined) delete process.env.VIDEOBOOK_YTDLP_CHROME_PROFILE;
      else process.env.VIDEOBOOK_YTDLP_CHROME_PROFILE = saved;
      await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  it("refuses a Chrome download when no profile is configured, and creates no asset", async () => {
    const saved = process.env.VIDEOBOOK_YTDLP_CHROME_PROFILE;
    delete process.env.VIDEOBOOK_YTDLP_CHROME_PROFILE;
    try {
      const before = await client.callTool({ name: "list_assets", arguments: { book_id: "test-proj" } });
      const result = await client.callTool({
        name: "download_video",
        arguments: { url: "https://www.tiktok.com/@someone/video/7400000000000000003", book_id: "test-proj", use_chrome_profile: true },
      });
      expect(result.isError).toBe(true);
      expect((result.content as TextContent)[0].text).toContain("configured Chrome profile");
      const after = await client.callTool({ name: "list_assets", arguments: { book_id: "test-proj" } });
      expect((after.content as TextContent)[0].text).toBe((before.content as TextContent)[0].text);
    } finally {
      if (saved !== undefined) process.env.VIDEOBOOK_YTDLP_CHROME_PROFILE = saved;
    }
  });

  it("returns error when start_time >= end_time", async () => {
    const result = await client.callTool({
      name: "download_video",
      arguments: {
        url: "https://example.com/video",
        book_id: "test-proj",
        start_time: "60",
        end_time: "30",
      },
    });

    expect(result.isError).toBe(true);
    const content = result.content as TextContent;
    expect(content[0].text).toContain("must be less");
  });

  it("enqueues job for any URL without waiting on metadata", async () => {
    const result = await client.callTool({
      name: "download_video",
      arguments: {
        url: "http://127.0.0.1:9/not-a-real-video-url-12345",
        book_id: "test-proj",
      },
    });

    expect(result.isError).toBeFalsy();
    const content = result.content as TextContent;
    const parsed = JSON.parse(content[0].text) as {
      artifact_id: string;
      assetId: string;
      job_id: string;
      status: string;
    };
    expect(parsed.artifact_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(parsed.assetId).toBeDefined();
    expect(parsed.job_id).toBeDefined();
    expect(parsed.status).toBe("enqueued");
  });

  it("returns error when start_time equals end_time", async () => {
    const result = await client.callTool({
      name: "download_video",
      arguments: {
        url: "https://example.com/video",
        book_id: "test-proj",
        start_time: "30",
        end_time: "30",
      },
    });

    expect(result.isError).toBe(true);
    const content = result.content as TextContent;
    expect(content[0].text).toContain("must be less");
  });

  it("accepts full=true with end_time", async () => {
    const result = await client.callTool({
      name: "download_video",
      arguments: {
        url: "https://example.com/video",
        book_id: "test-proj",
        end_time: "60",
        full: true,
      },
    });

    expect(result.isError).toBeFalsy();
    const content = result.content as TextContent;
    expect(JSON.parse(content[0].text).status).toBe("enqueued");
  });
});
