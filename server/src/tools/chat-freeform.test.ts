import { createEngineForTest } from "../engine.js";
/**
 * Freeform chat command tests — exercises the chat tool's pre-routing pipeline
 * with many different natural language inputs.
 *
 * Tests cover: slot expansion, asset resolution, error handling, and edge cases
 * for inputs that users might type as freeform commands.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createTestClient } from "../test-client.js";
import type { Client } from "@modelcontextprotocol/client";

type TextContent = Array<{ type: string; text: string }>;

function resultText(result: { content?: unknown; toolResult?: unknown }): string {
  if (result.content) {
    return (result.content as TextContent)[0].text;
  }
  // Handle error results that have toolResult instead of content
  const toolResult = result.toolResult as { content?: TextContent } | undefined;
  if (toolResult?.content) {
    return toolResult.content[0].text;
  }
  return "";
}

// Single shared client/project across the suite. Per-test `beforeEach` setup
// (mkdtemp + createTestClient + create_project) was timing out the 60s hook
// budget under parallel load — every createTestClient call stomps the queue's
// global projectsDir, so concurrent suites can race each other into ENOENT.
// Pinning everything to `beforeAll` removes that contention.
describe("freeform chat commands", () => {
  let client: Client;
  let tempDir: string;
  const origKey = process.env.OPENAI_API_KEY;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videocity-freeform-chat-"));
    client = await createTestClient(tempDir);
    await client.callTool({
      name: "create_project",
      arguments: { book_id: "test-proj" },
    });
    // Clear API key so we can test up to the routing boundary
    delete process.env.OPENAI_API_KEY;
  });

  afterAll(async () => {
    if (origKey) process.env.OPENAI_API_KEY = origKey;
    else delete process.env.OPENAI_API_KEY;
    await client?.close();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  // -----------------------------------------------------------------------
  // Freeform prompts without @tags — should reach API key check
  // -----------------------------------------------------------------------

  describe("plain freeform prompts (no @tags)", () => {
    const prompts = [
      "download https://youtube.com/watch?v=abc123",
      "trim the first 10 seconds",
    ];

    for (const prompt of prompts) {
      it(`routes "${prompt}" past asset resolution to API key check`, async () => {
        const result = await client.callTool({
          name: "chat",
          arguments: { prompt, book_id: "test-proj" },
        });
        // No @tags to resolve, so should reach the API key check
        expect(result.isError).toBe(true);
        expect(resultText(result)).toContain("OPENAI_API_KEY");
      });
    }
  });

  // -----------------------------------------------------------------------
  // Freeform prompts with valid @tags — should resolve then hit API check
  // -----------------------------------------------------------------------

  describe("freeform prompts with valid @asset tags", () => {
    let assetId: string;

    beforeAll(async () => {
      const data = Buffer.from("fake-png-data").toString("base64");
      const upload = await client.callTool({
        name: "upload_file",
        arguments: { book_id: "test-proj", filename: "sunset.png", data },
      });
      const parsed = JSON.parse(resultText(upload));
      assetId = parsed.assetId;
    });

    it("resolves @tag in 'trim @img-sunset from 0 to 5'", async () => {
      const result = await client.callTool({
        name: "chat",
        arguments: {
          prompt: `trim @${assetId} from 0 to 5`,
          book_id: "test-proj",
        },
      });
      // Asset resolved successfully, hits API key check
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("OPENAI_API_KEY");
      expect(resultText(result)).not.toContain("Asset not found");
    });
  });

  // -----------------------------------------------------------------------
  // Freeform prompts with invalid @tags — should error with "Asset not found"
  // -----------------------------------------------------------------------

  describe("freeform prompts with invalid @tags", () => {
    it("errors for 'trim @nonexistent-video from 5 to 10'", async () => {
      const result = await client.callTool({
        name: "chat",
        arguments: {
          prompt: "trim @019fcc00-0000-7000-8000-00000000aa01 from 5 to 10",
          book_id: "test-proj",
        },
      });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("Asset not found");
      expect(resultText(result)).toContain("@019fcc00-0000-7000-8000-00000000aa01");
    });

    it("errors when both artifact id references are unknown", async () => {
      const result = await client.callTool({
        name: "chat",
        arguments: {
          prompt: "combine @019fcc00-0000-7000-8000-00000000aa01 and @019fcc00-0000-7000-8000-00000000aa02",
          book_id: "test-proj",
        },
      });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("@019fcc00-0000-7000-8000-00000000aa01");
      expect(resultText(result)).toContain("@019fcc00-0000-7000-8000-00000000aa02");
    });

    it("errors when one of a valid and an unknown reference is unknown", async () => {
      const data = Buffer.from("fake-png-data").toString("base64");
      const upload = await client.callTool({
        name: "upload_file",
        arguments: { book_id: "test-proj", filename: "real.png", data },
      });
      const parsed = JSON.parse(resultText(upload));

      const result = await client.callTool({
        name: "chat",
        arguments: {
          prompt: `merge @${parsed.assetId} and @019fcc00-0000-7000-8000-00000000aa01`,
          book_id: "test-proj",
        },
      });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("Asset not found");
      expect(resultText(result)).toContain("@019fcc00-0000-7000-8000-00000000aa01");
    });
  });

  // -----------------------------------------------------------------------
  // Slot reference expansion in freeform prompts
  // -----------------------------------------------------------------------

  describe("slot ref expansion in freeform prompts", () => {
    let assetId: string;

    // beforeEach (not All) — set_timeline mutates project state and the
    // "@s02 unassigned" test wants a clean baseline.
    beforeEach(async () => {
      const data = Buffer.from("fake-png-data").toString("base64");
      const upload = await client.callTool({
        name: "upload_file",
        arguments: { book_id: "test-proj", filename: "clip.png", data },
      });
      assetId = JSON.parse(resultText(upload)).assetId;

      await client.callTool({
        name: "set_timeline",
        arguments: { book_id: "test-proj", render: "landscape", slots: [{ artifact_id: assetId }] },
      });
    });

    it("expands @s01 and resolves the underlying asset", async () => {
      const result = await client.callTool({
        name: "chat",
        arguments: {
          prompt: "trim @s01 from 5 to 10",
          book_id: "test-proj",
        },
      });
      // @s01 → @asset-id → resolves → hits API check
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("OPENAI_API_KEY");
      expect(resultText(result)).not.toContain("Asset not found");
    });

    it("errors for @s02 when only 1 slot is assigned", async () => {
      const result = await client.callTool({
        name: "chat",
        arguments: {
          prompt: "trim @s02 from 0 to 5",
          book_id: "test-proj",
        },
      });
      // @s02 stays as @s02 (no slot at index 2), asset resolver may or may not find it
      // The slot has no asset, so @s02 might remain unexpanded
      // s02 doesn't match the TAG_PATTERN /@([a-zA-Z0-9]+-[a-zA-Z0-9_-]+)/g
      // because "s02" has no hyphen. So it passes through with no assets to resolve.
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("OPENAI_API_KEY");
    });
  });

  // -----------------------------------------------------------------------
  // Edge cases and special characters
  // -----------------------------------------------------------------------

  describe("edge cases", () => {
    it("handles empty-ish prompt (whitespace only)", async () => {
      const result = await client.callTool({
        name: "chat",
        arguments: { prompt: "   ", book_id: "test-proj" },
      });
      // Empty prompt should still reach API key check (no assets to resolve)
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("OPENAI_API_KEY");
    });

    it("handles @-sign without valid tag pattern (e.g. email)", async () => {
      const result = await client.callTool({
        name: "chat",
        arguments: {
          prompt: "send to user@example.com",
          book_id: "test-proj",
        },
      });
      // "@example" doesn't match TAG_PATTERN /@([a-zA-Z0-9]+-[a-zA-Z0-9_-]+)/
      // because "example.com" has a dot, not matching the pattern
      // Should pass through to API key check
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("OPENAI_API_KEY");
    });

    it("handles single-word @tag that has no hyphen (ignored by resolver)", async () => {
      const result = await client.callTool({
        name: "chat",
        arguments: {
          prompt: "use @singleword in the video",
          book_id: "test-proj",
        },
      });
      // TAG_PATTERN requires a hyphen: /@([a-zA-Z0-9]+-[a-zA-Z0-9_-]+)/
      // "@singleword" has no hyphen, so it's not parsed as a tag
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("OPENAI_API_KEY");
    });
  });

  // -----------------------------------------------------------------------
  // Multiple assets in a single freeform prompt
  // -----------------------------------------------------------------------

  describe("multiple assets in freeform prompts", () => {
    let asset1: string;
    let asset2: string;

    beforeAll(async () => {
      const data = Buffer.from("fake-data").toString("base64");
      const u1 = await client.callTool({
        name: "upload_file",
        arguments: { book_id: "test-proj", filename: "clip-a.png", data },
      });
      const u2 = await client.callTool({
        name: "upload_file",
        arguments: { book_id: "test-proj", filename: "clip-b.png", data },
      });
      asset1 = JSON.parse(resultText(u1)).assetId;
      asset2 = JSON.parse(resultText(u2)).assetId;
    });

    it("resolves two @tags in one prompt", async () => {
      const result = await client.callTool({
        name: "chat",
        arguments: {
          prompt: `combine @${asset1} and @${asset2}`,
          book_id: "test-proj",
        },
      });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("OPENAI_API_KEY");
      expect(resultText(result)).not.toContain("Asset not found");
    });

    it("errors when one of two @tags is invalid", async () => {
      const result = await client.callTool({
        name: "chat",
        arguments: {
          prompt: `merge @${asset1} with @019fcc00-0000-7000-8000-00000000aa01`,
          book_id: "test-proj",
        },
      });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("Asset not found");
      expect(resultText(result)).toContain("@019fcc00-0000-7000-8000-00000000aa01");
    });
  });

  // -----------------------------------------------------------------------
  // Script asset handling in freeform prompts
  // -----------------------------------------------------------------------

  describe("script asset in freeform prompts", () => {
    it("resolves @script-tag for generation prompts", async () => {
      const fs = createEngineForTest(tempDir);
      const scriptResult = await fs.artifacts.create("script", "my-scene");
      if (!scriptResult.ok) throw new Error("Failed to create script asset");
      await fs.files.write(scriptResult.value.artifactId, "original.md", "A beautiful sunset over the ocean");

      const result = await client.callTool({
        name: "chat",
        arguments: {
          prompt: `generate a video from @${scriptResult.value.artifactId}`,
          book_id: "test-proj",
        },
      });
      // Script resolved, hits API key check
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("OPENAI_API_KEY");
      expect(resultText(result)).not.toContain("Asset not found");
    });
  });
});
