import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileArgs } from "./file-args.js";

describe("readFileArgs", () => {
  let dir = "";

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "videobook-file-args-"));
    await writeFile(join(dir, "zooms.json"), `${JSON.stringify([{ start_seconds: 1.5, scale: 1.5 }], null, 2)}\n`);
    await writeFile(join(dir, "caption.txt"), "first line\nsecond line #fyp\n");
    await writeFile(join(dir, "number.txt"), "42\n");
    await writeFile(join(dir, "pixels.bin"), Buffer.from([0, 255, 16, 32, 10]));
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  it("reads JSON as its value and other text as written, without the final newline", async () => {
    expect(await readFileArgs([
      { key: "zooms", path: "zooms.json", encoding: "text" },
      { key: "text", path: join(dir, "caption.txt"), encoding: "text" },
      { key: "count", path: "number.txt", encoding: "text" },
    ], dir)).toEqual({
      zooms: [{ start_seconds: 1.5, scale: 1.5 }],
      text: "first line\nsecond line #fyp",
      count: 42,
    });
  });

  it("reads bytes as base64, final newline byte included", async () => {
    expect(await readFileArgs([{ key: "data", path: "pixels.bin", encoding: "base64" }], dir)).toEqual({ data: "AP8QIAo=" });
  });

  it("returns nothing for no file arguments", async () => {
    expect(await readFileArgs([], dir)).toEqual({});
  });

  it("names the file, the argument and the reason when a file cannot be read", async () => {
    await expect(readFileArgs([{ key: "data", path: "missing.jpg", encoding: "base64" }], dir))
      .rejects.toThrow(`Cannot read ${join(dir, "missing.jpg")} for the argument "data": no such file`);
    await expect(readFileArgs([{ key: "document", path: ".", encoding: "text" }], dir))
      .rejects.toThrow('for the argument "document": it is a directory');
  });
});
