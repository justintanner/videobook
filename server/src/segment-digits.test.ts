import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { segmentText } from "./segment-digits.js";

const HEIGHT = 21;

async function litPixels(text: string): Promise<number> {
  const drawn = segmentText(text, { x: 2, y: 2, height: HEIGHT, fill: "#ffffff" });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${drawn.width + 4}" height="${drawn.height + 4}"><rect width="100%" height="100%" fill="#000000"/>${drawn.svg}</svg>`;
  const { data } = await sharp(Buffer.from(svg)).greyscale().raw().toBuffer({ resolveWithObject: true });
  return data.filter((value) => value > 127).length;
}

function rectCount(text: string): number {
  return segmentText(text, { x: 0, y: 0, height: HEIGHT, fill: "#ffffff" }).svg.split("<rect").length - 1;
}

describe("segmentText", () => {
  it("draws each digit with its seven-segment bars", () => {
    expect(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"].map(rectCount)).toEqual([6, 2, 5, 5, 4, 5, 6, 3, 7, 6]);
    expect(rectCount("-")).toBe(1);
    expect(rectCount(".")).toBe(1);
    expect(rectCount(":")).toBe(2);
    expect(rectCount(" ")).toBe(0);
  });

  it("renders without a font: more bars light more pixels", async () => {
    const [one, seven, eight] = await Promise.all([litPixels("1"), litPixels("7"), litPixels("8")]);
    expect(one).toBeGreaterThan(0);
    expect(seven).toBeGreaterThan(one);
    expect(eight).toBeGreaterThan(seven);
  });

  it("reports the size it drew, wider for longer text", () => {
    const short = segmentText("7", { x: 0, y: 0, height: HEIGHT, fill: "#ffffff" });
    const long = segmentText("12.34", { x: 0, y: 0, height: HEIGHT, fill: "#ffffff" });
    expect(short.height).toBeLessThanOrEqual(HEIGHT);
    expect(long.height).toBe(short.height);
    expect(long.width).toBeGreaterThan(short.width * 3);
    expect(segmentText("", { x: 0, y: 0, height: HEIGHT, fill: "#ffffff" }).width).toBe(0);
  });

  it("says which characters it can draw when given another", () => {
    expect(() => segmentText("4s", { x: 0, y: 0, height: HEIGHT, fill: "#ffffff" })).toThrow('cannot draw "s"');
    expect(() => segmentText("1", { x: 0, y: 0, height: 3, fill: "#ffffff" })).toThrow("at least 7 pixels");
  });
});
