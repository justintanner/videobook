import { it, expect } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getApiKey } from "./api-key.js";
import { closeEngineForTest, createEngineForTest } from "./engine.js";
import { rewriteChatGenerationPrompt } from "./chat-prompt-rewrite.js";

const IMAGE_MENTION = "@0199f0e4-9332-7383-b1a9-eb016abd4fdb";
const VIDEO_MENTION = "@0199f0e6-4373-70f0-a5ed-a2f2c64ffccb";
const SPOKEN_PROMPT =
  `Make a sea dance video with the kittens in ${IMAGE_MENTION} `
  + `dancing like the video in ${VIDEO_MENTION}`;

it("keeps the references and drops the spoken model name in a live rewrite", async () => {
  if (!getApiKey("OPENAI_API_KEY")) throw new Error("The live prompt rewrite check requires OPENAI_API_KEY");
  const tempDir = await mkdtemp(join(tmpdir(), "videobook-rewrite-live-"));
  const engine = createEngineForTest(tempDir);
  try {
    const rewritten = await rewriteChatGenerationPrompt(engine, {
      bookId: engine.book.get().bookId,
      model: "kie:bytedance/seedance-2-5",
      prompt: SPOKEN_PROMPT,
    });
    expect(rewritten).not.toBe(SPOKEN_PROMPT);
    expect(rewritten).toContain(IMAGE_MENTION);
    expect(rewritten).toContain(VIDEO_MENTION);
    expect(rewritten.toLowerCase()).not.toContain("sea dance");
    expect(rewritten.toLowerCase()).not.toContain("seedance");
  } finally {
    closeEngineForTest(tempDir, engine);
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  }
});
