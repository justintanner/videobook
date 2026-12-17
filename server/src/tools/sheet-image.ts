import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolImage } from "./tool-def.js";

export async function withSheetScratch<T>(prefix: string, run: (scratchDir: string) => Promise<T>): Promise<T> {
  const scratchDir = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await run(scratchDir);
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

export async function sheetImage(sheetPath: string): Promise<ToolImage> {
  return { data: (await readFile(sheetPath)).toString("base64"), mimeType: "image/jpeg" };
}
