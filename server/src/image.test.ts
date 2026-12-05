import { describe, it, expect } from "vitest";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { probeImage, cropToFill, cropRegion, decodeHeicToPng } from "./image.js";

async function createTestPng(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 255, g: 0, b: 0, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

describe("image utilities", () => {
  it("probeImage returns correct dimensions", async () => {
    const buf = await createTestPng(10, 20);
    const result = await probeImage(buf);
    expect(result.width).toBe(10);
    expect(result.height).toBe(20);
  });

  it.each([
    [100, 200, 50, 50],
    [80, 60, 30, 20],
    [10, 10, 50, 30],
  ])("crops %ix%i to a %ix%i JPEG", async (width, height, targetWidth, targetHeight) => {
    const cropped = await cropToFill(await createTestPng(width, height), targetWidth, targetHeight);
    expect(Buffer.isBuffer(cropped)).toBe(true);
    expect(await sharp(cropped).metadata()).toMatchObject({ format: "jpeg", width: targetWidth, height: targetHeight });
  });

  it("decodes the HEIC portrait to PNG and rejects corrupt input", async () => {
    const file = await readFile(new URL("../../tests/fixtures/images/portrait.heic", import.meta.url));
    const png = await decodeHeicToPng(file);
    expect(await sharp(png).metadata()).toMatchObject({ format: "png", width: 64, height: 96 });
    const pixels = await sharp(png).removeAlpha().raw().toBuffer();
    expect(pixels[0]).toBeGreaterThan(240);
    expect(pixels[2]).toBeLessThan(15);
    expect(pixels.at(-1)).toBeGreaterThan(240);
    await expect(decodeHeicToPng(Buffer.from("broken HEIC"))).rejects.toThrow();
  });

  it("cropRegion extracts normalized rect and resizes to target", async () => {
    const buf = await createTestPng(200, 100);
    // Centre half of the image (100x50) → 1920x1080
    const cropped = await cropRegion(buf, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, 1920, 1080);
    const result = await probeImage(cropped);
    expect(result.width).toBe(1920);
    expect(result.height).toBe(1080);
  });

  it("cropRegion clamps out-of-bounds pixel boxes", async () => {
    const buf = await createTestPng(100, 100);
    const cropped = await cropRegion(buf, { x: 0.8, y: 0.8, w: 0.5, h: 0.5 }, 50, 50);
    const result = await probeImage(cropped);
    expect(result.width).toBe(50);
    expect(result.height).toBe(50);
  });
});
