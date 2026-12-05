import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { createEngine } from "videobook-engine";
import type { Engine } from "videobook-engine";
import { getApiKey } from "../api-key.js";
import { IMAGE_EDIT_ADAPTERS } from "./_image-edit-adapter.js";

async function makeEngine(): Promise<{ engine: Engine; dispose: () => Promise<void> }> {
  const tempDir = await mkdtemp(join(tmpdir(), "videobook-image-edit-live-"));
  const engine = createEngine({
    rootDir: tempDir,
    initialBookName: "image-edit-live",
  });
  return {
    engine,
    dispose: async () => {
      engine.close();
      await rm(tempDir, { recursive: true, force: true });
    },
  };
}

async function makeSourceArtifact(engine: Engine): Promise<string> {
  const source = await engine.artifacts.create({ kind: "image", label: "Live source" });
  if (!source.ok) throw new Error(source.error.message);
  const png = await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 30, b: 30 } },
  }).png().toBuffer();
  const written = await engine.files.write(source.value.artifactId, "source.png", png);
  if (!written.ok) throw new Error(written.error.message);
  return source.value.artifactId;
}

const LIVE_ADAPTERS = IMAGE_EDIT_ADAPTERS.filter((adapter) => getApiKey(adapter.envKey));
if (LIVE_ADAPTERS.length === 0) {
  throw new Error(`Set at least one provider key: ${[...new Set(IMAGE_EDIT_ADAPTERS.map((adapter) => adapter.envKey))].join(", ")}`);
}

for (const adapter of LIVE_ADAPTERS) {
  describe(`image edit adapter live: ${adapter.id}`, () => {
    it("submits a semantic edit and returns a normalized image buffer", async () => {
      const { engine, dispose } = await makeEngine();
      try {
        const sourceArtifactId = await makeSourceArtifact(engine);
        const output = await engine.artifacts.create({ kind: "image", label: "Live edit output" });
        if (!output.ok) throw new Error(output.error.message);

        const url = await adapter.uploadAsset(engine, sourceArtifactId, "source.png");
        const request = adapter.buildSemanticRequest({
          imageUrls: [url],
          prompt: "Make the entire image solid deep blue",
          width: 64,
          height: 64,
        });
        const signal = new AbortController().signal;
        const submitted = await adapter.submit(engine, output.value.artifactId, request, signal);
        expect(submitted.taskId).toBeTruthy();

        const images = submitted.kind === "done"
          ? submitted.images
          : await adapter.awaitResult(submitted.taskId, signal);
        expect(images.length).toBeGreaterThan(0);
        const metadata = await sharp(images[0]!).metadata();
        expect(metadata.format).toBe("png");
        expect(metadata.width).toBeGreaterThan(0);
      } finally {
        await dispose();
      }
    });
  });
}
