import { describe, expect, it } from "vitest";
import {
  derivedLabel,
  dubLabel,
  generationLabel,
  promptSummary,
  renderLabel,
  sanitizeArtifactLabel,
} from "./artifact-label.js";

describe("promptSummary", () => {
  it("collapses whitespace and trims", () => {
    expect(promptSummary("  a  cat\n dancing ")).toBe("a cat dancing");
  });

  it("returns an empty string for missing or blank prompts", () => {
    expect(promptSummary(undefined)).toBe("");
    expect(promptSummary("   ")).toBe("");
  });

  it("truncates long prompts on a word boundary", () => {
    const summary = promptSummary(
      "a cat dancing in the rain while the whole city watches from balconies",
    );
    expect(summary.endsWith("…")).toBe(true);
    expect(summary.length).toBeLessThanOrEqual(61);
    expect(summary).not.toContain("  ");
    expect(summary.startsWith("a cat dancing in the rain")).toBe(true);
  });

  it("keeps prompts at the limit intact", () => {
    const exact = "x".repeat(60);
    expect(promptSummary(exact)).toBe(exact);
  });

  it("hard-clips a single unbroken token", () => {
    const summary = promptSummary("y".repeat(120));
    expect(summary).toBe(`${"y".repeat(60)}…`);
  });
});

describe("generationLabel", () => {
  it("reads as prose rather than a slug", () => {
    expect(generationLabel("kling-3.0/video", "a cat dancing in the rain"))
      .toBe("kling-3.0/video — a cat dancing in the rain");
  });

  it("falls back to the model alone without a prompt", () => {
    expect(generationLabel("nano-banana-pro")).toBe("nano-banana-pro");
    expect(generationLabel("nano-banana-pro", "  ")).toBe("nano-banana-pro");
  });
});

describe("derivedLabel", () => {
  it("names the operation and its source", () => {
    expect(derivedLabel("upscaled", "beach sunset")).toBe("upscaled — beach sunset");
  });

  it("falls back to the operation when the source is unlabeled", () => {
    expect(derivedLabel("upscaled", undefined)).toBe("upscaled");
    expect(derivedLabel("upscaled", "")).toBe("upscaled");
  });
});

describe("dubLabel", () => {
  it("formats source label and target language with a middle dot", () => {
    expect(dubLabel("Opening hook", "Thai (Thailand)")).toBe("Opening hook · Thai (Thailand) dub");
  });

  it("falls back to the language dub when the source is unlabeled", () => {
    expect(dubLabel(undefined, "Japanese")).toBe("Japanese dub");
    expect(dubLabel("   ", "Spanish")).toBe("Spanish dub");
  });
});

describe("raw artifact UUID sanitization", () => {
  const uuid = "01a22f4f-a945-7515-a52e-a5a86f9f80c0";

  it("strips raw artifact UUIDs from prompt summaries and generation labels", () => {
    expect(promptSummary(`exactly like @${uuid} with cats`)).toBe("exactly like with cats");
    expect(generationLabel("MiniMax H3", `exactly like @${uuid}`)).toBe("MiniMax H3 — exactly like");
    expect(generationLabel("MiniMax H3", `@${uuid}`)).toBe("MiniMax H3");
  });

  it("drops UUID-polluted prompt fragments when building derived render labels", () => {
    expect(sanitizeArtifactLabel(`MiniMax H3 — exactly like @${uuid}`)).toBe("MiniMax H3");
    expect(sanitizeArtifactLabel("MiniMax H3 — exactly like @01a22f4f-…")).toBe("MiniMax H3");
    expect(sanitizeArtifactLabel(`MiniMax H3 — exactly like @${uuid} — Subtitles`)).toBe("MiniMax H3 — Subtitles");
    expect(renderLabel(`MiniMax H3 — exactly like @${uuid}`, "Subtitles")).toBe("MiniMax H3 — Subtitles");
    expect(renderLabel("MiniMax H3 — exactly like @01a22f4f-… — Subtitles", "Graphics")).toBe("MiniMax H3 — Subtitles — Graphics");
    expect(renderLabel(uuid, "Graphics")).toBe("Video — Graphics");
    expect(renderLabel("Street", "Graphics")).toBe("Street — Graphics");
    expect(renderLabel(null, "Subtitles")).toBe("Video — Subtitles");
  });
});
