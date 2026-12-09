import { expect, it } from "vitest";
import { getApiKey } from "./api-key.js";
import { notebookGroupFacts } from "./notebook-group-facts.js";
import { writeNotebookGroupHeaders } from "./notebook-group-headers.js";
import { buildIntelligenceResponses } from "./openai-intelligence.js";
import { testBudget } from "./test-budget.js";

it("writes a short what and why for every group in a live call", async () => {
  const apiKey = getApiKey("OPENAI_API_KEY");
  if (!apiKey) throw new Error("The live group header check requires OPENAI_API_KEY");
  const facts = notebookGroupFacts({
    cells: [
      { id: "man", type: "image", slot: { row: 0, column: 0 } },
      { id: "trim", type: "video", slot: { row: 0, column: 1 } },
      {
        id: "swap",
        type: "generate_video",
        slot: { row: 1, column: 0 },
        model: "seedance-2.5",
        prompt: "exactly same as @video1 but replace woman with @image1",
      },
      { id: "019af000-0001-7000-8000-000000000001", type: "video", slot: { row: 1, column: 1 }, inputs: { producerCellId: "swap" } },
      {
        id: "place",
        type: "generate_image",
        slot: { row: 2, column: 0 },
        prompt: "Replace only the standing woman trying the pale-green lolly with the man from @image2",
      },
    ],
    edges: [
      { id: "e1", source: "trim", target: "swap", targetInput: "reference-video" },
      { id: "e2", source: "man", target: "swap", targetInput: "reference-image" },
      { id: "e3", source: "swap", target: "019af000-0001-7000-8000-000000000001", targetInput: "media" },
      { id: "e4", source: "man", target: "place", targetInput: "reference-image" },
    ],
  });
  const headers = await writeNotebookGroupHeaders(facts, buildIntelligenceResponses(apiKey, { timeout: testBudget(120_000) }));

  expect(Object.keys(headers).sort()).toEqual(["place", "swap"]);
  for (const header of Object.values(headers)) {
    expect(header.what).toBeDefined();
    expect(header.why).toBeDefined();
    if (header.what === undefined || header.why === undefined) {
      throw new Error("Expected group header to define what and why");
    }
    expect(header.what.split(" ").length).toBeLessThanOrEqual(6);
    expect(header.why.length).toBeGreaterThan(0);
    expect(header.why.endsWith(".")).toBe(false);
  }
});
