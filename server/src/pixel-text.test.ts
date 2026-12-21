import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { pixelText } from "./pixel-text.js";

const HEIGHT = 14;

async function litPixels(text: string): Promise<number> {
  const drawn = pixelText(text, { x: 2, y: 2, height: HEIGHT, fill: "#ffffff" });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${drawn.width + 4}" height="${drawn.height + 4}"><rect width="100%" height="100%" fill="#000000"/>${drawn.svg}</svg>`;
  const { data } = await sharp(Buffer.from(svg)).greyscale().raw().toBuffer({ resolveWithObject: true });
  return data.filter((value) => value > 127).length;
}

describe("pixelText", () => {
  it("draws letters in both cases, digits and the punctuation of an id and a time without a font", async () => {
    const [dot, one, s, upperS, id] = await Promise.all([litPixels("."), litPixels("1"), litPixels("s"), litPixels("S"), litPixels("s001_b-2 1:50")]);
    expect(dot).toBe(4 * 4);
    expect(one).toBeGreaterThan(dot);
    expect(s).toBeGreaterThan(0);
    expect(upperS).toBeGreaterThan(s);
    expect(id).toBeGreaterThan(upperS * 4);
    expect(await litPixels(" ")).toBe(0);
  });

  it("scales whole pixels to the height and reports the size it drew", () => {
    const small = pixelText("s1", { x: 0, y: 0, height: 7, fill: "#ffffff" });
    const large = pixelText("s1", { x: 0, y: 0, height: 22, fill: "#ffffff" });
    expect([small.width, small.height]).toEqual([11, 7]);
    expect([large.width, large.height]).toEqual([33, 21]);
    expect(pixelText("", { x: 0, y: 0, height: HEIGHT, fill: "#ffffff" }).width).toBe(0);
  });

  it("says which characters it can draw when given another", () => {
    expect(() => pixelText("s/1", { x: 0, y: 0, height: HEIGHT, fill: "#ffffff" })).toThrow('cannot draw "/"');
    expect(() => pixelText("é", { x: 0, y: 0, height: HEIGHT, fill: "#ffffff" })).toThrow('cannot draw "é"');
    expect(() => pixelText("1", { x: 0, y: 0, height: 6, fill: "#ffffff" })).toThrow("at least 7 pixels");
  });
});
