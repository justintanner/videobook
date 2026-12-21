import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fontCodePoints } from "./font-coverage.js";
import { LYRIC_ENGINE_DIR } from "./vendored-engine.js";

const VIDEOBOOK_FONTS_DIR = fileURLToPath(new URL("../remotion/public/fonts", import.meta.url));

function covers(points: ReadonlySet<number>, text: string): boolean {
  return [...text].every((char) => points.has(char.codePointAt(0)!));
}

describe("fontCodePoints", () => {
  it("reads the characters of a TrueType face", async () => {
    const points = fontCodePoints(await readFile(join(LYRIC_ENGINE_DIR, "fonts", "SpaceGrotesk-Variable.ttf")));

    expect(covers(points, "Hello slop world! 0123456789")).toBe(true);
    expect(covers(points, "Việt")).toBe(true);
    expect(covers(points, "ก")).toBe(false);
    expect(covers(points, "Ж")).toBe(false);
  });

  it("reads the characters of WOFF2 subsets", async () => {
    const thai = fontCodePoints(await readFile(join(VIDEOBOOK_FONTS_DIR, "noto-sans-thai-500-thai.woff2")));
    const latin = fontCodePoints(await readFile(join(VIDEOBOOK_FONTS_DIR, "noto-sans-thai-500-latin.woff2")));

    expect(covers(thai, "สวัสดีชาวโลก")).toBe(true);
    expect(covers(thai, "A")).toBe(false);
    expect(covers(latin, "Hello")).toBe(true);
    expect(covers(latin, "ก")).toBe(false);
  });

  it("refuses a file that is not a font", () => {
    expect(() => fontCodePoints(Buffer.from("window.ENGINE_FONTS = {};"))).toThrow("not a TrueType, OpenType or WOFF2 font");
  });
});
